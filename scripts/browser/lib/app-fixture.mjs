// Page fixtures for driving the real app in an isolated headless Chrome.
import { openPage, addInitScript, navigate, delay } from './cdp.mjs';

// Calls a JS function inside the page. `fn` is serialized, so it may only use
// page globals (document, audioDiagnostics, peers, __qa, ...) and its arguments.
export function callPageFn(page, fn, ...args) {
  const argList = JSON.stringify(args.length ? args : []);
  return page.evaluate(`(${fn.toString()}).apply(null, ${argList})`, { awaitPromise: true, userGesture: false });
}

export async function waitForPage(page, fn, { timeoutMs = 12000, intervalMs = 50, label } = {}) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeoutMs) {
    try {
      if (await callPageFn(page, fn)) return true;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw new Error(`waitForPage timed out: ${label || fn.name || 'condition'}${lastError ? ` (${lastError.message})` : ''}`);
}

export async function joinRoom(page) {
  await page.waitForExpression("$('join') && $('join').disabled===false && $('join').hidden===false", { timeoutMs: 12000, label: 'join button enabled' });
  await page.evaluate("$('join').click()");
  await page.waitForExpression('!!room && !!self && !$(\'room\').hidden', { timeoutMs: 12000, label: 'room joined' });
  // No SFU answers the offer in this harness; disable the app's 15s media
  // watchdog so synthetic routes stay deterministic for longer suites.
  await page.evaluate(`(()=>{try{clearTimeout(watchdog);if(!window.__qaWatchdogGuard)window.__qaWatchdogGuard=setInterval(()=>{try{clearTimeout(watchdog)}catch{}},3000);return true}catch{return false}})()`);
  await delay(150);
}

export async function waitAppLoaded(page, { timeoutMs = 25000, join = false, audit = true } = {}) {
  try {
    await page.waitForExpression(
      "typeof audioDiagnostics==='function' && typeof audioRouteStats==='function' && typeof receive==='function' && typeof attach==='function' && typeof recoverOutputAudio==='function'",
      { timeoutMs, label: 'app.js audio APIs loaded' },
    );
    if (audit) await page.waitForExpression("typeof __qa==='object' && typeof __audit==='object'", { timeoutMs: 5000, label: 'QA audit preload installed' });
    await page.waitForExpression("typeof hello!=='undefined' && !!hello.id", { timeoutMs: 12000, label: 'WS hello received' });
    await page.waitForExpression("$('join') && $('join').disabled===false", { timeoutMs: 8000, label: 'join button enabled' });
    if (join) await joinRoom(page);
  } catch (error) {
    const errors = page.exceptions.slice(-5).map(e => e.description || e.text).filter(Boolean);
    const auditErrors = await page.evaluate('window.__audit ? __audit.errors.slice(-5) : []').catch(() => []);
    throw new Error(`${error.message}. Page exceptions: ${JSON.stringify(errors)}; audit errors: ${JSON.stringify(auditErrors)}`);
  }
}

// Opens the real index.html with the QA audit preload installed before app.js.
export async function openAppPage({ chrome, server, preloadSource, join = true, audit = true, timeoutMs = 25000 }) {
  const page = await openPage(chrome.cdp);
  if (preloadSource) await addInitScript(page, preloadSource);
  await navigate(page, server.origin + '/');
  await waitAppLoaded(page, { timeoutMs, join, audit });
  return page;
}

// Plain page (no app instrumentation) for AudioWorklet / architecture evidence.
export async function openPlainPage({ chrome, server }) {
  const page = await openPage(chrome.cdp);
  await navigate(page, server.origin + '/');
  await page.waitForExpression("document.readyState==='complete'", { timeoutMs: 5000, label: 'plain page loaded' });
  return page;
}

export function getFacts(page) {
  return callPageFn(page, () => {
    const diag = audioDiagnostics();
    const stats = audioRouteStats();
    return {
      diag,
      stats,
      audit: window.__qa ? __qa.snapshot() : null,
      elements: window.__qa ? __qa.audioElements() : null,
      toast: { text: document.getElementById('toast')?.textContent || '', visible: !document.getElementById('toast')?.hidden },
      unlock: { hidden: document.getElementById('unlock')?.hidden, required: diag.unlockRequired, armed: diag.unlockArmed },
      room: { joined: typeof room !== 'undefined' && !!room, peers: typeof peers !== 'undefined' ? peers.size : null },
    };
  });
}

export function readRoutes(page) {
  return callPageFn(page, () => [...peers.values()].filter(p => p !== self).flatMap(p =>
    Object.entries(p.tracks || {}).filter(([, t]) => t).map(([kind, t]) => ({
      peerId: p.id,
      peerName: p.name || '',
      kind,
      trackId: t.id,
      trackReadyState: t.readyState,
      hasAnchor: !!p.audios?.[kind],
      hasRoute: !!p.audioRoutes?.[kind],
      anchorPaused: p.audios?.[kind]?.paused ?? null,
      anchorCurrentTime: p.audios?.[kind]?.currentTime ?? null,
    }))));
}

export function readState(page) {
  return callPageFn(page, () => ({
    peers: peers.size,
    self: self ? { id: self.id, ch: self.ch } : null,
    room: room ? { title: room.title, code: room.code } : null,
  }));
}
