#!/usr/bin/env node
// SoundIsle v17 diagnostics web audio acceptance in a REAL isolated headless Chrome.
//
// Usage:
//   node scripts/browser/run-audio-acceptance.mjs [--group=all|architecture,routing,...]
//        [--chrome=<path>] [--json=<path>] [--report=<path>] [--timeout=<ms>] [--list]
//
// Exit codes: 0 all passed; 1 assertion/page failure; 2 infrastructure error.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, delay, DEFAULT_CHROME, closePage, navigate, openPage } from './lib/cdp.mjs';
import { startStaticServer, WsHub } from './lib/static-server.mjs';
import { createSignaling, QA_HELLO, QA_JOINED } from './lib/app-signaling.mjs';
import { Recorder, renderReport } from './lib/report.mjs';
import { openAppPage, openPlainPage, callPageFn, waitForPage, joinRoom, waitAppLoaded, getFacts, readRoutes, readState } from './lib/app-fixture.mjs';
import architecture from '../../tests/browser/suites/architecture.mjs';
import routing from '../../tests/browser/suites/routing.mjs';
import volume from '../../tests/browser/suites/volume.mjs';
import lifecycle from '../../tests/browser/suites/lifecycle.mjs';
import output from '../../tests/browser/suites/output.mjs';
import diagnostics from '../../tests/browser/suites/diagnostics.mjs';
import bitrate from '../../tests/browser/suites/bitrate.mjs';
import gate from '../../tests/browser/suites/gate.mjs';
import defaults from '../../tests/browser/suites/defaults.mjs';
import rejoin from '../../tests/browser/suites/rejoin.mjs';
import multiTalker from '../../tests/browser/suites/multi-talker.mjs';
import fiveMics from '../../tests/browser/suites/five-mics.mjs';
import buildFindings from '../../tests/browser/findings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '../..');
const siteDir = path.join(workspace, 'site');
const resultsDir = path.join(workspace, 'tests/browser/results');
const nodePath = process.execPath;
const replayCommand = `& "${nodePath}" scripts/browser/run-audio-acceptance.mjs --group=all`;

const SUITES = [architecture, routing, volume, lifecycle, output, diagnostics, bitrate, gate, defaults, rejoin, multiTalker, fiveMics];
const SAFETY_LABELS = ['真实 Chrome 中执行', '合成音频', '故障注入', '未验证'];

function parseArgs(argv) {
  const out = { group: 'all', chrome: undefined, json: undefined, report: undefined, timeout: 120000, list: false };
  for (const arg of argv) {
    if (arg === '--list') out.list = true;
    else if (arg === '--help' || arg === '-h') out.list = true;
    else if (arg.startsWith('--group=')) out.group = arg.slice('--group='.length);
    else if (arg.startsWith('--chrome=')) out.chrome = arg.slice('--chrome='.length);
    else if (arg.startsWith('--json=')) out.json = arg.slice('--json='.length);
    else if (arg.startsWith('--report=')) out.report = arg.slice('--report='.length);
    else if (arg.startsWith('--timeout=')) out.timeout = Number(arg.slice('--timeout='.length));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function gitInfo() {
  const run = args => {
    try {
      const r = spawnSync('git', args, { cwd: workspace, encoding: 'utf8', timeout: 10000 });
      return r.status === 0 ? r.stdout.trim() : '';
    } catch { return ''; }
  };
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD']);
  const head = run(['rev-parse', '--short', 'HEAD']);
  // Do not trim the porcelain output: the first line's leading status column is
  // significant (" M site/app.js" -> path is line.slice(3), not a trimmed slice).
  let status = '';
  try {
    const r = spawnSync('git', ['status', '--porcelain'], { cwd: workspace, encoding: 'utf8', timeout: 10000 });
    if (r.status === 0) status = r.stdout || '';
  } catch {}
  const dirty = status ? status.split(/\r?\n/).filter(Boolean).map(line => line.slice(3)) : [];
  return { branch, head, dirty };
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Suite timed out after ${ms}ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const args = parseArgs(process.argv.slice(2));
if (args.list) {
  console.log('Suites:');
  for (const suite of SUITES) console.log(`  ${suite.id.padEnd(14)} ${suite.title}`);
  console.log('\nUsage: node scripts/browser/run-audio-acceptance.mjs [--group=all|id,id] [--chrome=path] [--json=path] [--report=path] [--timeout=ms]');
  process.exit(0);
}

const requested = args.group === 'all' ? SUITES.map(s => s.id) : args.group.split(',').map(s => s.trim()).filter(Boolean);
const unknown = requested.filter(id => !SUITES.some(s => s.id === id));
if (unknown.length) {
  console.error(`Unknown suite id(s): ${unknown.join(', ')}. Use --list.`);
  process.exit(2);
}
const selected = SUITES.filter(s => requested.includes(s.id));
const startedAt = new Date();
const runStamp = stamp();
const jsonPath = path.resolve(workspace, args.json || path.join('tests/browser/results', `audio-acceptance-${runStamp}.json`));
const latestJsonPath = path.resolve(workspace, 'tests/browser/results/latest.json');
const reportPath = path.resolve(workspace, args.report || path.join('tests/browser/results', `report-${runStamp}.md`));
const latestReportPath = path.resolve(workspace, 'tests/browser/results/latest-report.md');
await mkdir(resultsDir, { recursive: true });

const auditPreload = await readFile(path.join(here, 'lib/audit-preload.js'), 'utf8');
const hub = new WsHub();
const server = await startStaticServer({ siteDir, hub });
const signaling = createSignaling(hub);
let chrome = null;
let exitCode = 0;
let fatal = null;
const suiteResults = [];
const allPages = [];
const networkRequests = [];
const safetyAssertions = [];
const addSafety = (name, pass, extra = {}) => {
  safetyAssertions.push({ name, pass: !!pass, ...extra });
  console.log(`  ${pass ? '✓' : '✗'} [safety] ${name}${pass ? '' : ' — ' + JSON.stringify(extra)}`);
};

const chromePath = args.chrome || process.env.CHROME_PATH || DEFAULT_CHROME;
const environment = {
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  chromePath,
  chromeProduct: null,
  chromeRevision: null,
  chromeArgs: null,
  userDataDir: null,
  serverOrigin: server.origin,
  wsUrl: server.wsUrl,
  groups: selected.map(s => s.id),
  headless: true,
};

function baseContext(recorder, suite, pages) {
  return {
    recorder,
    suite,
    chrome,
    server,
    signaling,
    auditPreload,
    env: environment,
    registerPage(page) {
      pages.push(page);
      allPages.push(page);
      return page;
    },
    async openPlainPage() {
      const page = await openPlainPage({ chrome, server });
      return this.registerPage(page);
    },
    async openAppPage(options = {}) {
      const page = await openAppPage({ chrome, server, preloadSource: options.audit === false ? undefined : auditPreload, join: options.join === true, audit: options.audit !== false, timeoutMs: options.timeoutMs });
      return this.registerPage(page);
    },
    callPageFn,
    waitForPage,
    joinRoom,
    waitAppLoaded,
    getFacts,
    readRoutes,
    readState,
    delay,
  };
}

try {
  console.log(`Starting isolated headless Chrome: ${chromePath}`);
  chrome = await launchChrome({ chromePath });
  environment.chromeProduct = chrome.version?.product || null;
  environment.chromeRevision = chrome.version?.revision || null;
  environment.chromeArgs = chrome.args;
  environment.userDataDir = chrome.userDataDir;
  environment.chromeProtocolVersion = chrome.version?.protocolVersion || null;
  console.log(`Chrome ${environment.chromeProduct} (headless, isolated profile ${chrome.userDataDir})`);
  console.log(`Local static server ${server.origin}; /ws signaling stub; no SFU; no production endpoints.`);

  // Safety checks are recorded as assertions (not counted as a suite).
  addSafety('Chrome 以 --headless=new 启动（无可见窗口）', chrome.args.includes('--headless=new'));
  addSafety('Chrome 使用 --mute-audio', chrome.args.includes('--mute-audio'));
  addSafety('Chrome 使用 --autoplay-policy=no-user-gesture-required', chrome.args.includes('--autoplay-policy=no-user-gesture-required'));
  addSafety('Chrome 使用 --use-fake-device-for-media-stream', chrome.args.includes('--use-fake-device-for-media-stream'));
  addSafety('Chrome 使用 --use-fake-ui-for-media-stream', chrome.args.includes('--use-fake-ui-for-media-stream'));
  addSafety('Chrome 使用 --remote-debugging-port=0（随机端口，不接用户现有调试端口）', chrome.args.includes('--remote-debugging-port=0'));
  addSafety('Chrome 使用隔离临时 --user-data-dir', chrome.args.some(a => a.startsWith('--user-data-dir=') && a.includes('soundisle-browser-qa-')) && chrome.userDataDir.startsWith(process.env.TEMP || process.env.TMP || '') === true, { actual: '<isolated OS temp profile, removed after run>' });
  addSafety('本地静态服务仅绑定 127.0.0.1 且端口不在 servers.js 桌面端口段 20000–47000', server.host === '127.0.0.1' && (server.port < 20000 || server.port >= 47000), { actual: server.port });
  addSafety('浏览器版本来自本次新启动的 Chrome 且强制 --headless=new', /Chrome\//.test(environment.chromeProduct || '') && chrome.args.includes('--headless=new'), { actual: environment.chromeProduct });

  for (const suite of selected) {
    const recorder = new Recorder(suite.id);
    const pages = [];
    const ctx = baseContext(recorder, suite, pages);
    console.log(`\n=== [${suite.id}] ${suite.title} ===`);
    const t0 = Date.now();
    let error = null;
    try {
      await withTimeout(suite.run(ctx), args.timeout, suite.id);
    } catch (e) {
      error = e;
      console.error(`  [suite error] ${e.message}`);
    } finally {
      // Stop synthetic tones and close pages to keep the next suite isolated.
      for (const page of pages) {
        try { await callPageFn(page, () => { try { window.__qa?.stopAllTones?.(); window.__qa?.releaseAllTaps?.(); } catch {} return true; }); } catch {}
        try { networkRequests.push(...page.requests.map(r => ({ url: r.url, suite: suite.id }))); } catch {}
        try { await closePage(page); } catch {}
      }
      await delay(120);
    }
    const durationMs = Date.now() - t0;
    const failed = recorder.failed;
    const status = error ? 'error' : failed.length ? 'fail' : recorder.assertions.length ? 'pass' : 'empty';
    const result = {
      id: suite.id,
      title: suite.title,
      status,
      durationMs,
      tags: suite.tags || [],
      assertions: recorder.assertions,
      notes: recorder.notes,
      evidence: recorder.evidence.data,
      error: error ? String(error.stack || error.message || error) : null,
      pageExceptions: pages.flatMap(p => p.exceptions).map(e => ({ text: e.text, description: (e.description || '').slice(0, 600), url: e.url })),
      auditErrors: pages.length ? undefined : undefined,
    };
    suiteResults.push(result);
    console.log(`  -> ${status.toUpperCase()} (${failed.length} failed / ${recorder.assertions.length} assertions, ${(durationMs / 1000).toFixed(1)}s)`);
    if (status !== 'pass') console.log(`     failed: ${failed.map(a => a.name).join(' | ') || (error ? error.message : 'no assertions')}`);
  }
} catch (e) {
  fatal = e;
  console.error(`\nHarness/infrastructure error: ${e.stack || e.message || e}`);
  exitCode = 2;
} finally {
  try {
    if (chrome) {
      addSafety('Chrome 页面无未捕获异常（所有测试组）', suiteResults.every(s => !(s.pageExceptions || []).some(e => /Uncaught|TypeError|ReferenceError/i.test(e.description || e.text || ''))), {
        actual: suiteResults.flatMap(s => (s.pageExceptions || []).map(e => `${s.id}: ${(e.description || e.text || '').split('\n')[0].slice(0, 160)}`)),
      });
    }
    const localUrl = url => url.startsWith(server.origin) || url.startsWith(`ws://127.0.0.1:${server.port}/`) || url.startsWith('blob:') || url.startsWith('data:');
    const external = networkRequests.filter(r => !localUrl(r.url));
    addSafety('页面未发起任何外部网络请求（仅 127.0.0.1 本地静态服务/WS 与页面内 blob/data）', external.length === 0, { actual: external });
    addSafety('页面未请求 /stats 或 /pc/*（本地服务拒绝记录为空）', server.blocked.length === 0 && !networkRequests.some(r => /\/stats|\/pc\//.test(r.url)), { actual: server.blocked });
    addSafety('页面未访问生产域名或用户现有 Chrome 调试端口', external.length === 0 && chrome?.port !== 9222, { actual: { chromePort: chrome?.port } });
    const appGroups = ['routing', 'volume', 'lifecycle', 'output', 'diagnostics', 'bitrate', 'defaults', 'rejoin', 'multi-talker', 'five-mics'];
    if (selected.some(s => appGroups.includes(s.id))) {
      addSafety('本地信令桩确实收到真实加入流程（join）+ offer', signaling.joinRequests > 0 && signaling.offers.length > 0, { actual: { joinRequests: signaling.joinRequests, offers: signaling.offers.length } });
    } else {
      addSafety('本组不含 app 加入流程（仅证据/门限组），无需 join/offer 信令', true, { actual: { joinRequests: signaling.joinRequests, offers: signaling.offers.length } });
    }
  } catch (e) {
    addSafety('安全收尾检查执行完成', false, { actual: String(e) });
    if (exitCode === 0) exitCode = 2;
    fatal = fatal || e;
  }
  try { await chrome?.close(); } catch {}
  try { await server.close(); } catch {}
}

const failedSuites = suiteResults.filter(s => s.status !== 'pass');
const allAssertions = suiteResults.flatMap(s => s.assertions);
const failedAssertions = suiteResults.flatMap(s => s.assertions.filter(a => !a.pass).map(a => `${s.id}: ${a.name}`));
const safetyFailed = safetyAssertions.filter(a => !a.pass);
if (!fatal && (failedSuites.length || safetyFailed.length)) exitCode = 1;
if (!fatal && !suiteResults.length) exitCode = 2;

const generatedAt = new Date();
const findings = buildFindings(suiteResults);
const summary = {
  suitesTotal: suiteResults.length,
  suitesPassed: suiteResults.filter(s => s.status === 'pass').length,
  suitesFailed: suiteResults.filter(s => s.status === 'fail').length,
  suitesErrored: suiteResults.filter(s => s.status === 'error').length,
  assertionsTotal: allAssertions.length,
  assertionsPassed: allAssertions.filter(a => a.pass).length,
  assertionsFailed: allAssertions.filter(a => !a.pass).length,
  failedAssertions,
  safetyPassed: safetyAssertions.filter(a => a.pass).length,
  safetyFailed: safetyFailed.map(a => a.name),
  exitCode,
  fatal: fatal ? String(fatal.stack || fatal.message || fatal) : null,
};
const meta = {
  schemaVersion: 1,
  kind: 'soundisle-web-audio-acceptance',
  generatedAt: generatedAt.getTime(),
  generatedAtIso: generatedAt.toISOString(),
  startedAtIso: startedAt.toISOString(),
  durationMs: generatedAt.getTime() - startedAt.getTime(),
  replayCommand,
  nodePath,
  jsonPath: path.relative(workspace, jsonPath).replace(/\\/g, '/'),
  latestJsonPath: path.relative(workspace, latestJsonPath).replace(/\\/g, '/'),
  reportPath: path.relative(workspace, reportPath).replace(/\\/g, '/'),
  latestReportPath: path.relative(workspace, latestReportPath).replace(/\\/g, '/'),
  git: gitInfo(),
  environment,
  command: [nodePath, 'scripts/browser/run-audio-acceptance.mjs', ...process.argv.slice(2)],
  scope: {
    realChrome: true,
    syntheticAudio: true,
    faultInjection: true,
    productionTouched: false,
    realBluetoothUsbTested: false,
    real30HumansTested: false,
    realSfuTested: false,
    visibleWindowOpened: false,
  },
  summary,
  safety: { assertions: safetyAssertions },
  suites: suiteResults,
  findings,
  limitations: [
    '真实蓝牙/USB/耳机设备与热插拔未验证；输出设备仅做 API 级故障注入与 Chrome Fake Audio Output。',
    '30 个远端成员为合成音轨 + 页面内 attach/removePerson；真人 30 人、真实 SFU 转发与真实网络未验证。',
    '共享声音 maxBitrate 在真实 RTCRtpSender 上验证，但真实 SFU 服务端是否执行 96000bps 与立体声协商未验证；未修改 SFU。',
    '共享声音/麦克风码率为发送端参数，实际编码码率受浏览器/网络影响；未测量线上流量。',
    '真实屏幕/系统声音采集未验证（如涉共享启动路径，使用故障注入的 getDisplayMedia 或直接调用 limit）。',
    '真实用户 Chrome 配置、真实声卡、可见窗口场景未验证；所有测试在 headless + 隔离 profile + Fake 设备下完成。',
  ],
};

await mkdir(resultsDir, { recursive: true });
const report = renderReport({ meta, suites: suiteResults, safety: { assertions: safetyAssertions }, findings });
await writeFile(jsonPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
await copyFile(jsonPath, latestJsonPath).catch(() => {});
await writeFile(reportPath, report + '\n', 'utf8');
await copyFile(reportPath, latestReportPath).catch(() => {});

// Sanitized summary (safe to commit): no local temp-profile path, no local user
// directory, no absolute Node path. Raw local artifacts stay in results/ and are
// ignored by tests/browser/results/.gitignore.
const sanitizedMeta = {
  ...meta,
  kind: 'soundisle-web-audio-acceptance-summary',
  jsonPath: 'tests/browser/results/summary.json',
  latestJsonPath: 'tests/browser/results/summary.json',
  reportPath: 'tests/browser/results/summary.md',
  latestReportPath: 'tests/browser/results/summary.md',
  replayCommand: 'node scripts/browser/run-audio-acceptance.mjs --group=all',
  nodePath: 'node',
  command: ['node', 'scripts/browser/run-audio-acceptance.mjs', ...process.argv.slice(2)],
  git: {
    branch: meta.git.branch,
    head: meta.git.head,
    dirty: meta.git.dirty.filter(f => /^(site\/|tests\/|scripts\/|docs\/)/.test(f) && !f.startsWith('tests/browser/results/')),
  },
  environment: {
    ...meta.environment,
    chromePath: '<Chrome install>/chrome.exe',
    userDataDir: '<isolated-temp-profile>/soundisle-browser-qa-XXXXXX (deleted after run)',
    chromeArgs: (meta.environment.chromeArgs || []).map(a => a.startsWith('--user-data-dir=') ? '--user-data-dir=<isolated-temp-profile>' : a),
    serverOrigin: 'http://127.0.0.1:<ephemeral-port>',
    wsUrl: 'ws://127.0.0.1:<ephemeral-port>/ws',
  },
  localRawArtifacts: {
    ignoredByGit: true,
    note: '原始本机结果（含临时 profile 路径）保存在 tests/browser/results/audio-acceptance-*.json 与 report-*.md，由 results/.gitignore 忽略；summary.json / summary.md 为脱敏摘要。',
  },
};
const summaryJsonPath = path.join(resultsDir, 'summary.json');
const summaryMdPath = path.join(resultsDir, 'summary.md');
const sanitizedReport = renderReport({ meta: sanitizedMeta, suites: suiteResults, safety: { assertions: safetyAssertions }, findings });
await writeFile(summaryJsonPath, JSON.stringify(sanitizedMeta, null, 2) + '\n', 'utf8');
await writeFile(summaryMdPath, sanitizedReport + '\n', 'utf8');

console.log('\n================ SUMMARY ================');
for (const s of suiteResults) console.log(`${s.status === 'pass' ? 'PASS' : s.status === 'fail' ? 'FAIL' : s.status === 'error' ? 'ERROR' : 'EMPTY'}  ${s.id.padEnd(14)} ${s.assertions.filter(a => a.pass).length}/${s.assertions.length} assertions  ${(s.durationMs / 1000).toFixed(1)}s`);
console.log(`Safety: ${summary.safetyPassed}/${safetyAssertions.length} passed`);
console.log(`Assertions: ${summary.assertionsPassed}/${summary.assertionsTotal} passed`);
if (failedAssertions.length) console.log('Failed assertions:\n  - ' + failedAssertions.join('\n  - '));
if (safetyFailed.length) console.log('Failed safety checks:\n  - ' + safetyFailed.map(a => a.name).join('\n  - '));
if (fatal) console.log(`Fatal: ${fatal.message || fatal}`);
console.log(`JSON:   ${jsonPath}`);
console.log(`Latest: ${latestJsonPath}`);
console.log(`Report: ${reportPath}`);
console.log(`Latest: ${latestReportPath}`);
console.log(`Sanitized summary: ${summaryJsonPath}`);
console.log(`Sanitized report:  ${summaryMdPath}`);
console.log(`Replay: ${replayCommand}`);
console.log(`Exit code: ${exitCode}`);
process.exit(exitCode);
