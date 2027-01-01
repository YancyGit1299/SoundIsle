#!/usr/bin/env node
// Phase 3 relay PoC probe (test-only, loopback only).
//
// Validates, with the five-client harness + real local SFU:
//   1. WS/SDP/ICE candidate rewrite selects relay endpoints on the REAL
//      getStats candidate pairs for both PeerConnections of all 5 clients;
//   2. relay datagrams are actually forwarded in both media directions;
//   3. a short fixed-seed delay+jitter+reorder impairment on T1:up (uplink)
//      and Q3:down (downlink) produces real delayed/reordered counts while
//      all connections stay up and non-target links are untouched;
//   4. clearing the impairment stops new delay/reorder and traffic continues;
//   5. cleanup closes relay sockets, frees relay ports, and leaves no
//      Chrome/SFU processes behind.
//
// Writes a unified schema-v1 result under tests/browser/results/phase3/poc/.
// Usage: node scripts/e2e/lib/relay-poc-probe.mjs [--out-dir <dir>]
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createE2EHarness, WORKSPACE, HostStarvedError } from './five-client-harness.mjs';
import { diffSnapshotCounters } from './udp-relay.mjs';
import { checkRelayPath, linkDelta, compactLinkDeltas, totalDelta } from '../scenarios/lib/relay-checks.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const outDir = path.resolve(WORKSPACE, arg('out-dir', 'tests/browser/results/phase3/poc'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const targets = [
  { clientId: 'T1', side: 'up', direction: 'uplink' },
  { clientId: 'Q3', side: 'down', direction: 'downlink' },
];
const TARGET_LINKS = ['T1:up', 'Q3:down'];
const TARGET_RULES = [{ linkId: 'T1:up', direction: 'uplink' }, { linkId: 'Q3:down', direction: 'downlink' }];

const env = createE2EHarness({
  scenarioId: 'RELAY-POC',
  title: 'Phase 3 relay PoC: WS/SDP/ICE candidate rewrite + loopback UDP hairpin relay + short delay/jitter/reorder smoke',
  tier: 'diagnostic',
  relay: { enabled: true, seed: 20270101, criteria: { probe: 'relay-poc-probe.mjs', impairment: '4 s delay+jitter+reorder on T1:up uplink + Q3:down downlink', targets } },
  outDir,
  faultInjection: [{ type: 'udp-relay-impairment', profile: 'delay-jitter-reorder', targets, durationSeconds: 4, note: 'PoC smoke, test-only loopback' }],
  unverified: [{ id: 'relay-poc-scope', area: '生产网络/真实时延/丢包与真实听感', reason: 'PoC 仅验证本地回环候选改写与用户态 relay 转发/延迟/重排；不代表真实网络损伤或听感验收。' }],
});

let fin = null;
try {
  await env.start();
  await env.check({
    id: 'POC-000', category: 'infrastructure', roundId: null, name: 'relay PoC 环境就绪：5 客户端 5 路远端路由、up/down 均 connected、relay 10 个 UDP socket 已绑定（回环临时端口）',
    ok: env.relay?.started === true && env.relay.linkList().length === 10,
    expected: { relayLinks: 10, clients: 5 }, actual: { relayLinks: env.relay.linkList().length, ports: env.relay.linkList().map(l => ({ id: l.id, port: l.port })), setup: env.relaySetup },
    evidence: ['environment.relay', 'environment.localSafety.relay'], severity: 'blocker', required: true,
  });
  await env.throwIfFailed();
  await sleep(1200);

  const snapBaseline = env.relay.counters();
  const pathEvidence = await checkRelayPath(env, { roundId: null, label: 'PoC baseline (relay on, no impairment)' });
  await env.throwIfFailed();

  // --- 1) real datagrams forwarded both directions before any impairment ---
  {
    const links = snapBaseline.links || {};
    const perLink = {};
    let ok = true;
    for (const [id, link] of Object.entries(links)) {
      const up = link.counters.uplink, down = link.counters.downlink;
      const isUp = link.side === 'up';
      const mediaOk = isUp ? up.forwarded > 0 : down.forwarded > 0;
      perLink[id] = {
        mediaDirection: isUp ? 'uplink' : 'downlink', forwarded: isUp ? up.forwarded : down.forwarded,
        repliesForwarded: isUp ? down.forwarded : up.forwarded,
        browserEndpointLearned: !!link.browserEndpoint?.learned, relayPort: link.port,
        loopbackSource: link.browserEndpoint?.loopback ?? null,
        bypass: { stun: up.bypassStun + down.bypassStun, dtls: up.bypassDtls + down.bypassDtls, rtcp: up.bypassRtcp + down.bypassRtcp },
      };
      if (!mediaOk) ok = false;
    }
    const total = totalDelta(diffSnapshotCounters({ aggregate: { uplink: {}, downlink: {} }, links: {} }, snapBaseline));
    await env.check({
      id: 'POC-001', category: 'rtp', roundId: null,
      name: 'relay 真实转发：10 个 client×PC 链路均在媒体方向转发了真实 UDP 包（up=uplink / down=downlink），并观测到浏览器端实际源端口；STUN/DTLS/RTCP 透传计数存在且不参与损伤',
      ok, expected: { links: 10, eachMediaDirectionForwarded: '>0', browserEndpointLearned: true },
      actual: { perLink, totals: total, candidateRewrite: pathEvidence.candidateRewrite },
      evidence: ['environment.relay.counters.links'], severity: 'blocker', required: true,
    });
    await env.throwIfFailed();
  }

  // --- 2) apply a short fixed-seed delay+jitter+reorder to T1:up + Q3:down ---
  const applied = env.relay.setImpairment({ targets, profile: 'delay-jitter-reorder', seed: 20270101 });
  const snapImpStart = env.relay.counters();
  await sleep(4000);
  const snapImpEnd = env.relay.counters();
  const impDelta = diffSnapshotCounters(snapImpStart, snapImpEnd);
  const connDuring = {};
  for (const id of env.clientIds) {
    const c = env.client(id);
    connDuring[id] = await env.eval(c, () => ({ up: up?.connectionState ?? null, down: down?.connectionState ?? null, routes: audioDiagnostics().activeRoutes, out: audioDiagnostics().output.state }));
  }
  {
    const target = {
      'T1:up/uplink': linkDelta(impDelta, 'T1:up', 'uplink'),
      'Q3:down/downlink': linkDelta(impDelta, 'Q3:down', 'downlink'),
    };
    const nonTarget = compactLinkDeltas(impDelta, { onlyLinks: Object.keys(impDelta.links || {}).filter(id => !TARGET_LINKS.includes(id)) });
    let nonTargetClean = true;
    for (const dirs of Object.values(nonTarget)) for (const c of Object.values(dirs)) if ((c.dropped || 0) + (c.delayed || 0) + (c.reordered || 0) > 0) nonTargetClean = false;
    const targetOk = TARGET_RULES.every(r => {
      const c = linkDelta(impDelta, r.linkId, r.direction);
      return c && c.delayed > 0 && c.reordered > 0 && c.dropped === 0;
    });
    const keptConnected = Object.values(connDuring).every(x => x.up === 'connected' && x.down === 'connected' && x.routes === 4 && x.out === 'running');
    await env.check({
      id: 'POC-002', category: 'rtp', roundId: null,
      name: '短时 delay+jitter+reorder 损伤：目标链路 T1:up uplink 与 Q3:down downlink 实际 delayed>0 且 reordered>0、dropped=0；非目标链路零注入；全部客户端 up/down 仍 connected、4 路由、输出 running',
      ok: targetOk && nonTargetClean && keptConnected,
      expected: { targets: { 'T1:up/uplink': 'delayed>0, reordered>0, dropped=0', 'Q3:down/downlink': 'delayed>0, reordered>0, dropped=0' }, nonTargetLinks: 'delayed/dropped/reordered=0', allClientsConnected: true, activeRoutes: 4 },
      actual: { applied, windowMs: 4000, target, nonTarget, connections: connDuring },
      evidence: ['environment.relay.counters.links'], severity: 'blocker', required: true,
    });
    await env.throwIfFailed();
  }

  // --- 3) clear impairment; confirm no further delay/reorder and traffic continues ---
  env.relay.clearImpairment();
  const snapClear = env.relay.counters();
  await sleep(1800);
  const snapRecovered = env.relay.counters();
  const recDelta = diffSnapshotCounters(snapClear, snapRecovered);
  {
    const nonZero = [];
    for (const [linkId, dirs] of Object.entries(recDelta.links || {})) for (const [dir, c] of Object.entries(dirs)) {
      if ((c.dropped || 0) + (c.delayed || 0) + (c.reordered || 0) > 0) nonZero.push(`${linkId}/${dir}`);
    }
    const mediaForwarded = {};
    let allContinue = true;
    for (const [id, link] of Object.entries(snapRecovered.links || {})) {
      const isUp = link.side === 'up';
      const c = recDelta.links?.[id];
      const f = isUp ? c?.uplink?.forwarded : c?.downlink?.forwarded;
      mediaForwarded[id] = f || 0;
      if (!(f > 0)) allContinue = false;
    }
    const connAfter = {};
    for (const id of env.clientIds) {
      const c = env.client(id);
      connAfter[id] = await env.eval(c, () => ({ up: up?.connectionState ?? null, down: down?.connectionState ?? null }));
    }
    await env.check({
      id: 'POC-003', category: 'rtp', roundId: null,
      name: '解除损伤后：relay 无新增 drop/delay/reorder；全部 10 条链路媒体方向继续转发真实包；up/down 保持 connected',
      ok: nonZero.length === 0 && allContinue && Object.values(connAfter).every(x => x.up === 'connected' && x.down === 'connected'),
      expected: { newImpairmentCounters: 0, mediaForwardedContinues: true, connected: true },
      actual: { recoveryWindowMs: 1800, nonZeroLinks: nonZero, mediaForwarded, connections: connAfter, aggregate: recDelta.aggregate },
      evidence: ['environment.relay.counters.links'], severity: 'blocker', required: true,
    });
    await env.throwIfFailed();
  }

  // --- 4) leave + GC so the same release/cleanup path as scenarios is exercised ---
  const leave = await env.leaveAll();
  const gc = await env.gcAudit({ label: 'relay-poc after leave' });
  await env.check({
    id: 'POC-004', category: 'release', roundId: null, name: 'relay PoC 结束时全员真实 leave 并完成 GC 审计（不替代 08/09/10 的 WebAudio 释放断言，仅验证 relay 场景清理链）',
    ok: leave.allLeft === true && !!gc, expected: { allLeft: true, gcAudit: true }, actual: { leftCount: leave.leftCount, allLeft: leave.allLeft, gcCollected: gc?.allCollected ?? null },
    evidence: ['cleanup'], severity: 'blocker', required: true,
  });
  await env.throwIfFailed();
} catch (e) {
  if (e instanceof HostStarvedError || e?.name === 'HostStarvedError') {
    console.error(`RELAY-POC host starved before start: ${e.message}`);
    process.exitCode = 2;
  } else if (e?.name === 'AbortScenario') {
    console.error('RELAY-POC aborted after a recorded assertion failure; evidence captured before cleanup');
  } else {
    env.error = e;
    console.error('RELAY-POC ERROR:', env.sanitize(e?.stack || e?.message || e));
  }
} finally {
  if (env.started || env.relay || env.sfu) {
    try {
      fin = await env.finish({ status: env.error ? 'error' : undefined });
      const r = fin.result;
      console.log(`RELAY-POC: ${fin.status.toUpperCase()} assertions ${r.summary.assertionsPassed}/${r.summary.assertionsTotal} failed=${r.summary.assertionsFailed} skipped=${r.summary.assertionsSkipped}; file=${fin.file}; relayCleanup=${JSON.stringify(r.cleanup?.relay || null)}`);
      if (!process.exitCode) process.exitCode = fin.exitCode;
    } catch (e) {
      console.error('RELAY-POC finish error:', env.sanitize(e?.stack || e?.message || e));
      process.exitCode = 2;
    }
  }
}
