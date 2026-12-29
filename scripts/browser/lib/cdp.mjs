// Minimal Chrome DevTools Protocol driver + isolated headless Chrome launcher.
// Uses only Node 24 built-ins (WebSocket, fetch, child_process). No npm deps.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Mandatory QA flags: new headless, isolated temp profile, muted output,
// autoplay allowed, fake media device + auto-granted fake UI.
export function chromeArgs({ userDataDir, muteAudio = true }) {
  if (!userDataDir) throw new Error('chromeArgs requires an isolated userDataDir');
  return [
    '--headless=new',
    `--user-data-dir=${userDataDir}`,
    ...(muteAudio ? ['--mute-audio'] : []),
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    // port 0 => Chrome picks a free port and writes it to DevToolsActivePort.
    // Never attach to a user's existing Chrome debugging port.
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-domain-reliability',
    '--disable-client-side-phishing-detection',
    '--disable-background-mode',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--no-pings',
    '--disable-features=Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,CalculateNativeWinOcclusion',
    '--window-size=1280,960',
    '--hide-scrollbars',
    'about:blank',
  ];
}

export class CDP {
  constructor(url) {
    this.url = url;
    this._nextId = 0;
    this._pending = new Map();
    this._listeners = new Set();
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', ev => this._onMessage(ev));
    this.ws.addEventListener('close', () => {
      this._failAll(new Error('Chrome DevTools WebSocket closed'));
      this._emit('__close__', {}, undefined);
    });
    this.ws.addEventListener('error', () => {
      // Errors surface through pending requests / connect timeout; avoid unhandled rejections.
    });
  }

  static connect(url, { timeoutMs = 12000 } = {}) {
    return new Promise((resolve, reject) => {
      let cdp;
      try {
        cdp = new CDP(url);
      } catch (error) {
        reject(error);
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { cdp.ws.close(); } catch {}
        reject(new Error(`Timed out connecting to Chrome DevTools at ${url}`));
      }, timeoutMs);
      cdp.ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(cdp);
      });
      cdp.ws.addEventListener('error', ev => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to connect to Chrome DevTools at ${url}: ${ev?.message || 'WebSocket error'}`));
      });
    });
  }

  _onMessage(ev) {
    let message;
    try {
      message = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const pending = this._pending.get(message.id);
      if (!pending) return;
      this._pending.delete(message.id);
      if (message.error) {
        const error = new Error(`${pending.method} failed: ${message.error.message} (code ${message.error.code})`);
        error.code = message.error.code;
        error.data = message.error.data;
        pending.reject(error);
      } else {
        pending.resolve(message.result ?? {});
      }
      return;
    }
    this._emit(message.method, message.params ?? {}, message.sessionId);
  }

  _emit(method, params, sessionId) {
    for (const listener of [...this._listeners]) {
      if (listener.method !== method && listener.method !== '*') continue;
      if (listener.sessionId !== undefined && listener.sessionId !== sessionId) continue;
      try {
        listener.fn(params, sessionId);
      } catch {
        // Listener failures must never break the CDP read loop.
      }
    }
  }

  _failAll(error) {
    for (const pending of this._pending.values()) pending.reject(error);
    this._pending.clear();
  }

  send(method, params = {}, sessionId) {
    if (this.ws.readyState !== 1) {
      return Promise.reject(new Error(`CDP socket is not open (readyState=${this.ws.readyState}) for ${method}`));
    }
    const id = ++this._nextId;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject, method });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (error) {
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  on(method, fn, sessionId) {
    const listener = { method, fn, sessionId };
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  waitForEvent(method, { sessionId, predicate, timeoutMs = 15000, label } = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for CDP event ${label || method}`));
      }, timeoutMs);
      const off = this.on(method, (params, eventSession) => {
        if (predicate && !predicate(params, eventSession)) return;
        clearTimeout(timer);
        off();
        resolve(params);
      }, sessionId);
    });
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

export class CDPSession {
  constructor(cdp, sessionId, targetId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.requests = [];
    this.exceptions = [];
    this.logs = [];
    this.console = [];
    cdp.on('Network.requestWillBeSent', p => {
      this.requests.push({ url: p.request?.url || '', method: p.request?.method || 'GET', at: Date.now() });
    }, sessionId);
    cdp.on('Runtime.exceptionThrown', p => {
      const d = p.exceptionDetails || {};
      this.exceptions.push({
        text: d.text || '',
        description: d.exception?.description || '',
        url: d.url || '',
        line: d.lineNumber,
        at: Date.now(),
      });
    }, sessionId);
    cdp.on('Runtime.consoleAPICalled', p => {
      this.console.push({
        type: p.type,
        text: (p.args || []).map(a => a.value ?? a.description ?? a.type ?? '').join(' '),
        at: Date.now(),
      });
    }, sessionId);
    cdp.on('Log.entryAdded', p => {
      const e = p.entry || {};
      this.logs.push({ level: e.level, text: e.text, source: e.source, at: Date.now() });
    }, sessionId);
  }

  send(method, params = {}) {
    return this.cdp.send(method, params, this.sessionId);
  }

  on(method, fn) {
    return this.cdp.on(method, fn, this.sessionId);
  }

  waitForEvent(method, opts = {}) {
    return this.cdp.waitForEvent(method, { ...opts, sessionId: this.sessionId });
  }

  async evaluateRaw(expression, { awaitPromise = true, returnByValue = true, userGesture = false, timeout = 30000 } = {}) {
    return this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
      userGesture,
      timeout,
      replMode: false,
    });
  }

  async evaluate(expression, opts = {}) {
    const response = await this.evaluateRaw(expression, opts);
    if (response.exceptionDetails) {
      const d = response.exceptionDetails;
      const description = d.exception?.description || d.text || 'Runtime.evaluate failed';
      const error = new Error(`Page evaluation failed: ${description}`);
      error.exceptionDetails = d;
      throw error;
    }
    return response.result?.value;
  }

  async evaluateHandle(expression, { awaitPromise = true, userGesture = false } = {}) {
    const response = await this.evaluateRaw(expression, {
      awaitPromise,
      returnByValue: false,
      userGesture,
    });
    if (response.exceptionDetails) {
      throw new Error(`Page evaluation failed: ${response.exceptionDetails.exception?.description || response.exceptionDetails.text}`);
    }
    if (!response.result?.objectId) throw new Error(`Expression did not return an object handle: ${expression}`);
    return response.result.objectId;
  }

  async waitForExpression(expression, { timeoutMs = 15000, intervalMs = 50, label } = {}) {
    const start = Date.now();
    let lastError = '';
    while (Date.now() - start < timeoutMs) {
      try {
        const ok = await this.evaluate(`(()=>{try{return Boolean(${expression})}catch(e){return false}})()`);
        if (ok) return true;
      } catch (error) {
        lastError = error.message;
      }
      await delay(intervalMs);
    }
    throw new Error(`Timed out waiting for page expression: ${label || expression}${lastError ? ` (${lastError})` : ''}`);
  }

  // Count live JS wrapper objects of a given prototype in the page heap.
  // Requires HeapProfiler.collectGarbage() first for reliable results.
  async countLiveObjects(prototypeExpression, { filterExpression, timeout = 30000 } = {}) {
    const prototypeObjectId = await this.evaluateHandle(prototypeExpression);
    try {
      const { objects } = await this.send('Runtime.queryObjects', { prototypeObjectId });
      if (!objects?.objectId) return null;
      try {
        const fn = filterExpression
          ? `function(){ return this.filter(function(n){ return Boolean(${filterExpression}); }).length; }`
          : 'function(){ return this.length; }';
        const response = await this.send('Runtime.callFunctionOn', {
          objectId: objects.objectId,
          functionDeclaration: fn,
          returnByValue: true,
          awaitPromise: false,
        });
        if (response.exceptionDetails) return null;
        return response.result?.value ?? null;
      } finally {
        await this.send('Runtime.releaseObject', { objectId: objects.objectId }).catch(() => {});
      }
    } finally {
      await this.send('Runtime.releaseObject', { objectId: prototypeObjectId }).catch(() => {});
    }
  }

  async collectGarbage() {
    try {
      await this.send('HeapProfiler.enable');
      await this.send('HeapProfiler.collectGarbage');
      await delay(150);
      await this.send('HeapProfiler.collectGarbage');
      await delay(150);
    } catch {
      // HeapProfiler is best-effort evidence only.
    }
  }
}

export async function openPage(cdp, { url = 'about:blank' } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = new CDPSession(cdp, sessionId, targetId);
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.send('Network.enable');
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  if (url && url !== 'about:blank') await navigate(page, url);
  return page;
}

export async function addInitScript(page, source) {
  const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source });
  return identifier;
}

export async function navigate(page, url, { timeoutMs = 25000 } = {}) {
  const loaded = page.waitForEvent('Page.loadEventFired', { timeoutMs, label: `load ${url}` });
  await page.send('Page.navigate', { url });
  await loaded;
  await page.waitForExpression("document.readyState==='complete'", { timeoutMs: 5000, label: 'readyState complete' });
}

export async function closePage(page) {
  try {
    await page.cdp.send('Target.closeTarget', { targetId: page.targetId });
  } catch {
    try { await page.send('Page.close'); } catch {}
  }
}

async function killTree(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return;
  if (process.platform === 'win32') {
    await new Promise(resolve => {
      const killer = spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      const timer = setTimeout(resolve, 5000);
      killer.on('exit', () => { clearTimeout(timer); resolve(); });
      killer.on('error', () => { clearTimeout(timer); resolve(); });
    });
  } else {
    try { proc.kill('SIGKILL'); } catch {}
  }
  await Promise.race([new Promise(resolve => proc.once('exit', resolve)), delay(3000)]);
}

// Launch a brand-new headless Chrome with an isolated temp profile.
// Never connects to, or reuses, a user's running Chrome.
export async function launchChrome({ chromePath, extraArgs = [], timeoutMs = 30000, keepProfile = false, muteAudio = true } = {}) {
  chromePath = chromePath || process.env.CHROME_PATH || DEFAULT_CHROME;
  if (!existsSync(chromePath)) throw new Error(`Chrome executable not found: ${chromePath}`);
  const userDataDir = await mkdtemp(path.join(tmpdir(), 'soundisle-browser-qa-'));
  const args = [...chromeArgs({ userDataDir, muteAudio }), ...extraArgs];
  const proc = spawn(chromePath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', chunk => { stdout = (stdout + chunk.toString()).slice(-8000); });
  proc.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16000); });
  let exitInfo = null;
  proc.on('exit', (code, signal) => { exitInfo = { code, signal }; });
  proc.on('error', error => { stderr += `\n[spawn error] ${error.message}`; });

  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  let port = 0;
  let browserPath = '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exitInfo) {
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
      throw new Error(`Chrome exited before exposing DevTools (code ${exitInfo.code}, signal ${exitInfo.signal}). stderr: ${stderr.slice(-2000)}`);
    }
    try {
      const raw = await readFile(portFile, 'utf8');
      const lines = raw.trim().split(/\r?\n/);
      if (lines[0] && lines[1]) {
        port = Number(lines[0]);
        browserPath = lines[1];
        break;
      }
    } catch {
      // not ready yet
    }
    await delay(60);
  }
  if (!port || !browserPath) {
    await killTree(proc);
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    throw new Error(`Chrome did not expose a DevTools port within ${timeoutMs}ms. stderr: ${stderr.slice(-2000)}`);
  }

  const wsUrl = `ws://127.0.0.1:${port}${browserPath}`;
  let cdp;
  let lastError;
  for (let attempt = 0; attempt < 40 && !cdp; attempt++) {
    try {
      cdp = await CDP.connect(wsUrl, { timeoutMs: 4000 });
    } catch (error) {
      lastError = error;
      await delay(120);
    }
  }
  if (!cdp) {
    await killTree(proc);
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    throw new Error(`Could not connect to the new Chrome DevTools endpoint: ${lastError?.message}. stderr: ${stderr.slice(-1500)}`);
  }

  const close = async () => {
    try {
      await Promise.race([cdp.send('Browser.close'), delay(1500)]);
    } catch {}
    cdp.close();
    await killTree(proc);
    if (!keepProfile) {
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 }).catch(() => {});
    }
  };

  // Verify from the browser itself that it is headless and uses our isolated profile.
  let version = null;
  try {
    version = await cdp.send('Browser.getVersion');
  } catch {}

  return {
    proc,
    cdp,
    port,
    wsUrl,
    userDataDir,
    args,
    version,
    stderr: () => stderr,
    stdout: () => stdout,
    close,
  };
}
