#!/usr/bin/env node
// Minimal, non-app Chrome probe that explains the release/GC audit criterion for
// closed AudioWorklet-backed input AudioContexts:
//   * oscillator -> destination context, closed + refs dropped -> heap wrappers 0
//   * oscillator -> MediaStreamDestination context, closed -> heap wrappers 0
//   * AudioWorkletNode context, closed + refs dropped -> Chrome 159 still keeps
//     the closed AudioContext wrapper + AudioWorkletNode (+ destination/analyser)
//     alive in the heap after repeated HeapProfiler.collectGarbage.
// This is a browser behavior observation, not a product acceptance test. It
// launches its own isolated headless Chrome + a random loopback HTTP port and
// cleans both up; it never uses the SFU or the fixed harness ports.
//
// Usage: node scripts/e2e/chrome-audioworklet-gc-probe.mjs [--out <file>] [--chrome <chrome.exe>]
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage, delay } from '../browser/lib/cdp.mjs';
import { privacyFindings, gitSnapshot } from '../automation/lib/result.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '../..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const outPath = path.resolve(workspace, arg('out', 'tests/browser/results/phase2/chrome-audioworklet-gc-probe.json'));
const chromePath = arg('chrome', undefined);
const startedAt = new Date();

const CASES = [
  { id: 'oscillator-destination', mode: 'osc', expect: { appAudioContexts: 0, audioWorkletNodes: 0 } },
  { id: 'media-stream-destination', mode: 'dest', expect: { appAudioContexts: 0, mediaStreamDestinationNodes: 0 } },
  { id: 'audioworklet-node', mode: 'worklet', expect: { note: 'observed Chrome retention; not a failure' } },
];

const PROBE_FN = async (mode) => {
  const ctx = new AudioContext();
  await ctx.resume();
  let node = null, dst = null, an = null;
  if (mode === 'worklet') {
    const src = 'class P extends AudioWorkletProcessor { process(inputs, outputs) { return true; } } registerProcessor("p", P);';
    const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(url);
    node = new AudioWorkletNode(ctx, 'p', { numberOfInputs: 1, numberOfOutputs: 1 });
    dst = ctx.createMediaStreamDestination();
    node.connect(dst);
    an = ctx.createAnalyser();
    node.connect(an);
  } else if (mode === 'dest') {
    const o = ctx.createOscillator();
    dst = ctx.createMediaStreamDestination();
    o.connect(dst);
    o.start();
  } else {
    const o = ctx.createOscillator();
    o.connect(ctx.destination);
    o.start();
  }
  await new Promise(r => setTimeout(r, 320));
  await ctx.close();
  node = null; dst = null; an = null;
  return { closed: ctx.state === 'closed', mode };
};

const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('<!doctype html><html><head><meta charset="utf-8"><title>minimal audio gc probe</title></head><body>minimal non-app page</body></html>');
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const port = server.address().port;
let chrome = null;
const result = {
  kind: 'soundisle.chrome-audioworklet-gc-probe', schemaVersion: '1.0',
  startedAt: startedAt.toISOString(), finishedAt: null, durationMs: 0,
  git: gitSnapshot(workspace),
  purpose: 'Explain the Chrome 159 closed-AudioContext heap-retention observed in Phase 2 release GC audit; minimal page with NO app code, NO audit preload and NO SFU.',
  method: 'Each case runs in a fresh isolated headless Chrome page on a random loopback HTTP port: create AudioContext/nodes, wait 320 ms, await ctx.close(), drop all JS references, run CDP HeapProfiler.collectGarbage 4x, then Runtime.queryObjects(prototype) counts.',
  environment: { node: process.version, chrome: 'isolated headless (temp profile, random DevTools port)' },
  cases: [], conclusion: null,
};
try {
  chrome = await launchChrome({ chromePath });
  try { result.environment.chromeVersion = (await chrome.cdp.send('Browser.getVersion')).product || 'unknown'; } catch {}
  for (const c of CASES) {
    const page = await openPage(chrome.cdp);
    await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await page.waitForExpression("document.readyState==='complete'", { timeoutMs: 8000 });
    await delay(250);
    const created = await page.evaluate(`(${PROBE_FN.toString()})(${JSON.stringify(c.mode)})`);
    for (let i = 0; i < 4; i++) { await page.collectGarbage(); await delay(260); }
    const counts = {};
    for (const p of ['AudioContext.prototype', 'AudioWorkletNode.prototype', 'MediaStreamAudioDestinationNode.prototype', 'AnalyserNode.prototype', 'GainNode.prototype', 'OscillatorNode.prototype']) {
      counts[p.replace('.prototype', '')] = await page.countLiveObjects(p);
    }
    // Rename AudioContext count to the app-context vocabulary used in the main result.
    counts.afterGc = {
      appAudioContexts: counts.AudioContext,
      audioWorkletNodes: counts.AudioWorkletNode,
      mediaStreamDestinationNodes: counts.MediaStreamAudioDestinationNode,
      analyserNodes: counts.AnalyserNode,
      gainNodes: counts.GainNode,
      oscillatorNodes: counts.OscillatorNode,
    };
    delete counts.AudioContext; delete counts.AudioWorkletNode; delete counts.MediaStreamAudioDestinationNode; delete counts.AnalyserNode; delete counts.GainNode; delete counts.OscillatorNode;
    result.cases.push({ id: c.id, mode: c.mode, created, expect: c.expect, afterGc: counts.afterGc });
    await page.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
    await delay(120);
  }
  const byId = Object.fromEntries(result.cases.map(c => [c.id, c.afterGc]));
  result.conclusion = {
    plainContextsCollected: (byId['oscillator-destination']?.appAudioContexts === 0) && (byId['media-stream-destination']?.appAudioContexts === 0),
    workletContextRetained: (byId['audioworklet-node']?.appAudioContexts ?? 0) >= 1 && (byId['audioworklet-node']?.audioWorkletNodes ?? 0) >= 1,
    interpretation: 'Chrome 159 collects closed AudioContexts that never hosted an AudioWorkletNode (oscillator/destination cases -> 0). A closed context that hosted an AudioWorkletNode retains its AudioContext + AudioWorkletNode (+ destination/analyser) JS wrappers after repeated GC in a minimal non-app page. Therefore the Phase 2 release gate must require zero NON-CLOSED contexts and zero route/gain/output-chain/DOM/route residues, while allowing retained CLOSED worklet wrappers up to the number of input contexts created (Chrome behavior, not an app-reachable leak).',
  };
  result.consistentWithHarnessCriterion = result.conclusion.plainContextsCollected && result.conclusion.workletContextRetained;
} catch (e) {
  result.error = String(e?.message || e);
  result.consistentWithHarnessCriterion = false;
  console.error('probe error:', result.error);
} finally {
  if (chrome) await chrome.close().catch(() => {});
  await Promise.race([new Promise(resolve => server.close(() => resolve())), delay(2000)]);
  server.closeAllConnections?.();
}
result.finishedAt = new Date().toISOString();
result.durationMs = new Date(result.finishedAt) - startedAt;
result.outcome = result.consistentWithHarnessCriterion ? 'consistent' : 'unexpected';
const findings = privacyFindings(result);
if (findings.length) { result.privacyFindingsSuppressed = findings.map(f => f.kind); delete result.error; }
const body = JSON.stringify(result, null, 2) + '\n';
mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, body, 'utf8');
const sha = createHash('sha256').update(body).digest('hex');
console.log(`chrome worklet GC probe: ${result.outcome}; cases=${result.cases.map(c => `${c.id}:${c.afterGc.appAudioContexts}`).join(', ')}`);
console.log(`wrote ${path.relative(workspace, outPath).replace(/\\/g, '/')} (${Buffer.byteLength(body)} bytes, sha256 ${sha})`);
process.exitCode = findings.length ? 1 : 0;
