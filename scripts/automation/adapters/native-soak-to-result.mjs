#!/usr/bin/env node
// Native 30-minute soak evidence -> unified result envelope (native.soak.json).
//
// Raw evidence:
//   native-soak-30m-summary.json : 46 raw checks (ok/detail), fakeEngine 14 faults,
//                                  cleanup, package server/soak binary hashes,
//                                  startedAtUtc/endedAtUtc, stats/process samples.
//   fake-engine-telemetry.json   : raw 14 fault windows (startSec/endSec/durationSec),
//                                  57 telemetry checks, band checks, counters.
// Mapping: 46 summary checks + 14 fault checks = 60 assertions. Telemetry checks
// are NOT double-counted as assertions; any telemetry failure without a mapped
// failing assertion becomes an explicit required failure. The adapter never
// reruns the 30m soak and never creates or touches devices/ports/processes.
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_NATIVE_EVIDENCE, REPO_ROOT, artifactPathFor, cliValue, createResult, dedupeUnverified,
  finishAdapter, gitSnapshotFromArgs, isMain, makeArtifact, nativePackageFromAudit, nativePackageFromSoak,
  nativeUnverified, padNumber, readJsonFile, resolveFrom, runAdapterMain, sanitizeFreeText,
} from './lib.mjs';
import { DEFAULT_UNVERIFIED, recordAssertion, finalizeResult } from '../lib/result.mjs';

const ADAPTER = 'native-soak-to-result';
export const SOAK_ENVELOPE = 'native.soak.json';
export const DEFAULT_EXPECTED_COUNTS = Object.freeze({ checks: 46, faults: 14 });

function categoryForCheck(name) {
  const n = String(name || '');
  if (n.startsWith('sfu.')) return 'native-sfu';
  if (n.startsWith('fake_engine.') || n.startsWith('soak.')) return 'native-fake-engine';
  if (n.startsWith('resources.')) return 'resources';
  if (n.startsWith('cleanup.')) return 'cleanup';
  return 'native-soak';
}

function soakUnverified() {
  const base = [
    ...DEFAULT_UNVERIFIED,
    ...nativeUnverified(['real-devices-and-hardware', 'real-system-sound-capture', 'real-network-wan']),
    {
      id: 'soak-fake-engine-not-real-hardware',
      area: '真实设备故障/欠载/路由时序',
      reason: '30 分钟长稳中的设备故障、欠载、预缓冲、路由切换与回退由 test-only fake engine 注入；真实声卡/蓝牙/USB 热插拔、真实系统声音采集与真实硬件时序未验证。',
    },
    {
      id: 'soak-simulated-native-clients',
      area: '原生客户端真实音频链路',
      reason: '两个原生客户端以 SoundCore.exe --simulate 运行（仅模拟麦克风、不启动真实 LoopbackCapture、跳过真实混音器）；真实麦克风/扬声器/系统声音与真实听感未验证。',
    },
  ];
  return dedupeUnverified(base);
}

function summarizeResources(resources) {
  if (!resources || typeof resources !== 'object') return null;
  const out = {};
  for (const [name, r] of Object.entries(resources)) {
    if (!r || typeof r !== 'object') continue;
    out[name] = {
      samples: r.samples ?? null,
      aliveSamples: r.aliveSamples ?? null,
      rssMB: r.rssMB ? { ...r.rssMB } : null,
      privateMB: r.privateMB ? { ...r.privateMB } : null,
      handles: r.handles ? { ...r.handles } : null,
      cpuPercent: r.cpuPercent ? { ...r.cpuPercent } : null,
    };
  }
  return out;
}

function summarizeSfu(sfu) {
  if (!sfu || typeof sfu !== 'object') return null;
  const clientProj = c => c ? {
    connection: Array.isArray(c.connection) ? [...c.connection] : null,
    connectedCount: c.connectedCount ?? null,
    gotAudio: c.gotAudio ?? null,
    notices: c.notices ?? null,
    bad: c.bad ?? null,
    errors: c.errors ?? null,
    counts: c.counts ?? null,
  } : null;
  return {
    enabled: sfu.enabled === true,
    clients: sfu.clients ?? null,
    simulate: sfu.simulate === true,
    measuredSeconds: sfu.measuredSeconds ?? null,
    abortedEarly: sfu.abortedEarly ?? null,
    summary: sfu.summary ?? null,
    clientA: clientProj(sfu.clientA),
    clientB: clientProj(sfu.clientB),
    statsSamplesCount: Array.isArray(sfu.statsSamples) ? sfu.statsSamples.length : 0,
  };
}

function summarizeFakeEngine(fakeEngine, telemetry) {
  const s = fakeEngine?.summary || {};
  return {
    enabled: fakeEngine?.enabled === true,
    wallSeconds: fakeEngine?.wallSeconds ?? null,
    exitCode: fakeEngine?.exitCode ?? null,
    durationRequestedSeconds: s.durationRequestedSeconds ?? telemetry?.durationRequestedSeconds ?? null,
    durationMeasuredSeconds: s.durationMeasuredSeconds ?? telemetry?.durationMeasuredSeconds ?? null,
    shortMode: s.shortMode ?? telemetry?.shortMode ?? null,
    ok: s.ok ?? telemetry?.ok ?? null,
    failures: Array.isArray(s.failures) ? [...s.failures] : (Array.isArray(telemetry?.failures) ? [...telemetry.failures] : []),
    failedChecks: Array.isArray(s.failedChecks) ? [...s.failedChecks] : [],
    faultsExecuted: Array.isArray(s.faults) ? s.faults.length : (Array.isArray(telemetry?.faults) ? telemetry.faults.length : 0),
    faultsPassed: (Array.isArray(s.faults) ? s.faults : (Array.isArray(telemetry?.faults) ? telemetry.faults : [])).filter(f => f?.ok === true).length,
    bandChecks: Array.isArray(s.bandChecks) ? s.bandChecks.length : (Array.isArray(telemetry?.bandChecks) ? telemetry.bandChecks.length : 0),
    telemetryChecks: Array.isArray(telemetry?.checks) ? telemetry.checks.length : 0,
    telemetryChecksPassed: Array.isArray(telemetry?.checks) ? telemetry.checks.filter(c => c?.ok === true).length : 0,
    runtime: s.runtime ? { ...s.runtime } : null,
    bus: s.bus ? { ...s.bus } : null,
    sink: s.sink ? { ...s.sink } : null,
    outputCounters: s.outputCounters ? { ...s.outputCounters } : null,
    inputCounters: s.inputCounters ? { ...s.inputCounters } : null,
  };
}

function soakCleanup(summary) {
  const c = summary.cleanup || {};
  const ports = c.portsStateAfter && typeof c.portsStateAfter === 'object' ? { ...c.portsStateAfter } : null;
  const portsFree = ports ? Object.values(ports).every(v => v === 'free') : null;
  return {
    tempRemoved: c.tempRemoved === true,
    ownPidsExited: c.ownPidsExited === true,
    residualPids: Array.isArray(c.residualPids) ? [...c.residualPids] : null,
    portsStateAfter: ports,
    portsFreeAfter: portsFree,
    fakeEngineExitCode: summary.fakeEngine?.exitCode ?? null,
    note: 'cleanup block copied from native-soak-30m-summary.json; the adapter itself started no process/device/port and did not rerun the soak.',
  };
}

function buildSoakArtifacts({
  summaryFile, telemetryFile, driverLogFile, summaryMdFile, postGateFile, packageAuditFile,
}) {
  const entries = [];
  if (summaryFile) entries.push([summaryFile, { kind: 'native-soak-summary', description: 'Raw NATIVE-SOAK-30M summary: 46 checks, fakeEngine 14 faults, cleanup, package hashes, stats/process samples.' }]);
  if (telemetryFile) entries.push([telemetryFile, { kind: 'fake-engine-telemetry', description: 'Raw fake-engine telemetry: 14 fault windows (startSec/endSec/durationSec), 57 telemetry checks, band checks, counters, samples.' }]);
  if (driverLogFile && existsSync(driverLogFile)) entries.push([driverLogFile, { kind: 'soak-driver-log', description: 'Soak driver console log (raw run diagnostics; may contain local paths).' }]);
  if (summaryMdFile && existsSync(summaryMdFile)) entries.push([summaryMdFile, { kind: 'soak-report', description: 'Native soak evidence summary document.' }]);
  if (postGateFile && existsSync(postGateFile)) entries.push([postGateFile, { kind: 'clean-post-gate-summary', description: 'Native clean post-gate summary.' }]);
  if (packageAuditFile && existsSync(packageAuditFile)) entries.push([packageAuditFile, { kind: 'native-package-audit', description: 'Final rc.15 native package audit (ZIP/SoundCore hashes, clean source relationship).' }]);
  return entries.map(([file, meta]) => makeArtifact(file, meta, { requireExists: false })).filter(Boolean);
}

function collectDirty(postGate) {
  if (!postGate) return [];
  const blocks = [postGate.statusPorcelainBefore, postGate.statusPorcelainAfter].filter(x => typeof x === 'string' && x.trim());
  const dirty = [];
  for (const block of blocks) for (const line of block.split(/\r?\n/)) if (line.trim()) dirty.push(line.trim().slice(3));
  return [...new Set(dirty)];
}

export function buildSoakResult({
  summary,
  telemetry,
  summaryFile = null,
  telemetryFile = null,
  driverLogFile = null,
  summaryMdFile = null,
  postGateFile = null,
  packageAuditFile = null,
  postGate = null,
  packageAudit = null,
  git = null,
  expectedChecks = DEFAULT_EXPECTED_COUNTS.checks,
  expectedFaults = DEFAULT_EXPECTED_COUNTS.faults,
  startedAt = null,
  finishedAt = null,
} = {}) {
  if (!summary || typeof summary !== 'object') throw new Error('native soak summary is required');
  if (!telemetry || typeof telemetry !== 'object') throw new Error('fake-engine telemetry is required');
  const rawChecks = Array.isArray(summary.checks) ? summary.checks : null;
  if (!rawChecks) throw new Error('native soak summary.checks[] is required');
  const rawFaults = Array.isArray(telemetry.faults) ? telemetry.faults : null;
  if (!rawFaults) throw new Error('fake-engine telemetry.faults[] is required');
  const embeddedFaults = summary.fakeEngine?.summary?.faults;
  const telemetryChecks = Array.isArray(telemetry.checks) ? telemetry.checks : [];

  const fallbackGit = {
    branch: git?.branch || 'unknown',
    head: git?.head || postGate?.head || packageAudit?.build?.sourceCommit || 'unknown',
    dirty: Array.isArray(git?.dirty) ? git.dirty : collectDirty(postGate),
  };
  const effectiveGit = git || fallbackGit;
  const started = startedAt || (summary.startedAtUtc ? new Date(summary.startedAtUtc) : new Date());
  const finished = finishedAt || (summary.endedAtUtc ? new Date(summary.endedAtUtc) : started);
  const measuredSeconds = summary.sfu?.measuredSeconds ?? null;

  const result = createResult({
    suiteId: 'native.soak',
    scenarioId: 'NATIVE-SOAK-30M',
    title: `SoundIsle Native Soak 30m (NATIVE-SOAK-30M) — ${rawChecks.length} checks + ${rawFaults.length} fake-engine fault checks`,
    tier: 'release',
    git: effectiveGit,
    environment: {
      evidenceKind: 'native 30-minute soak (real-time, local SFU + fake engine / --simulate native clients)',
      test: summary.test ?? 'NATIVE-SOAK-30M',
      mode: summary.mode ?? null,
      startedAtUtc: summary.startedAtUtc ?? null,
      endedAtUtc: summary.endedAtUtc ?? null,
      requestedSeconds: summary.requestedSeconds ?? null,
      measuredSeconds,
      scopeText: sanitizeFreeText(summary.scope ?? '', { max: 1000 }),
      sfu: summarizeSfu(summary.sfu),
      fakeEngine: summarizeFakeEngine(summary.fakeEngine, telemetry),
      resources: summarizeResources(summary.resources),
      cleanupEvidence: soakCleanupProjection(summary),
      packageAtRun: summary.package ? { ...summary.package } : null,
      postGate: postGate ? { head: postGate.head ?? null, ok: postGate.ok === true, portsFinal: postGate.portsFinal ?? null } : null,
    },
    scope: {
      evidenceLevels: ['real-native', 'local-sfu', 'synthetic-audio', 'soak', 'fault-injection'],
      productionTouched: false,
      realListening: false,
      syntheticAudio: true,
      realMicrophone: false,
      realSpeaker: false,
      realBluetooth: false,
      realNetwork: false,
      humanTest: false,
      productionRoomTouched: false,
      faultInjection: rawFaults.map(f => sanitizeFreeText(f?.name ?? 'unnamed-fault', { max: 120 })),
      notes: '2× real SoundCore.exe --simulate native clients on local loopback SFU (signaling/RTP/Opus, no real mixer) + test-only fake engine driving real audioMix/outputEngine/inputEngine/micChain/Opus paths. Local only; no real devices, system-sound capture, WAN, production room or human listening.',
    },
    criteria: {
      rawEvidence: {
        summary: { file: summaryFile ? artifactPathFor(summaryFile) : 'native-soak-30m-summary.json', checks: rawChecks.length, ok: summary.ok === true, failures: Array.isArray(summary.failures) ? summary.failures.length : null, firstFailure: summary.firstFailure ?? null },
        telemetry: { file: telemetryFile ? artifactPathFor(telemetryFile) : 'fake-engine-telemetry.json', faults: rawFaults.length, telemetryChecks: telemetryChecks.length, telemetryChecksPassed: telemetryChecks.filter(c => c?.ok === true).length, failedChecks: Array.isArray(summary.fakeEngine?.summary?.failedChecks) ? summary.fakeEngine.summary.failedChecks.length : null, faultsInSummary: Array.isArray(embeddedFaults) ? embeddedFaults.length : null, ok: telemetry.ok === true, failures: Array.isArray(telemetry.failures) ? telemetry.failures.length : null },
      },
      expectedCounts: { checks: expectedChecks, faults: expectedFaults },
      startedAtUtc: summary.startedAtUtc ?? null,
      endedAtUtc: summary.endedAtUtc ?? null,
      requestedSeconds: summary.requestedSeconds ?? null,
      measuredSeconds,
      fakeEngineWallSeconds: summary.fakeEngine?.wallSeconds ?? null,
      mapping: 'assertions = one per raw summary check (46) + one per raw telemetry fault window (14) = 60 on clean evidence. Telemetry checks (57) are NOT mapped as assertions to avoid double counting; any telemetry failure without a mapped failing assertion is added as an explicit required failure. Rounds are intentionally left [] in the envelope; 181 stats samples and 181 process samples remain in the raw summary/telemetry artifacts.',
      roundsPolicy: 'rounds=[] (compact raw samples stay in artifacts; no round data is invented)',
      cleanup: soakCleanup(summary),
      note: 'Derived from native soak summary + fake-engine telemetry. The adapter did not rerun the 30-minute soak, start processes, bind ports or touch audio devices. Human listening and real devices remain unverified.',
    },
    startedAt: started,
    unverified: soakUnverified(),
    assertions: [],
    rounds: [],
    artifacts: [],
    package: packageAudit
      ? nativePackageFromAudit(packageAudit, { auditFile: packageAuditFile, verifyFile: null, soakSummary: summary })
      : nativePackageFromSoak(summary),
    gateRequired: true,
  });

  // ---- 46 summary checks ---------------------------------------------------
  for (const [i, check] of rawChecks.entries()) {
    const ok = check?.ok === true;
    const name = sanitizeFreeText(check?.name ?? `soak check ${i + 1}`, { max: 300 });
    const detail = check?.detail !== undefined && check?.detail !== '' ? sanitizeFreeText(check.detail, { max: 1200 }) : '';
    recordAssertion(result, {
      id: `NATIVE-SOAK-${padNumber(i + 1, 3)}`,
      category: categoryForCheck(check?.name),
      name,
      status: ok ? 'pass' : 'fail',
      severity: 'blocker',
      required: true,
      ...(detail ? { detail } : {}),
      roundId: null,
      evidence: [`${summaryFile ? artifactPathFor(summaryFile) : 'native-soak-30m-summary.json'}#checks.${i}`],
    });
  }

  // ---- 14 fake-engine fault checks ----------------------------------------
  for (const [i, fault] of rawFaults.entries()) {
    const ok = fault?.ok === true;
    const parts = [];
    if (typeof fault?.startSec === 'number') parts.push(`startSec=${fault.startSec}`);
    if (typeof fault?.endSec === 'number') parts.push(`endSec=${fault.endSec}`);
    if (typeof fault?.durationSec === 'number') parts.push(`durationSec=${fault.durationSec}`);
    recordAssertion(result, {
      id: `NATIVE-SOAK-FAULT-${padNumber(i + 1, 3)}`,
      category: 'fault-injection',
      name: `fault: ${sanitizeFreeText(fault?.name ?? `unnamed-fault-${i + 1}`, { max: 200 })}`,
      status: ok ? 'pass' : 'fail',
      severity: 'blocker',
      required: true,
      detail: `fake-engine injected fault window${parts.length ? ` ${parts.join(' ')}` : ''}; raw telemetry ok=${JSON.stringify(fault?.ok)}`,
      roundId: null,
      evidence: [`${telemetryFile ? artifactPathFor(telemetryFile) : 'fake-engine-telemetry.json'}#faults.${i}`],
    });
  }

  // ---- integrity checks ----------------------------------------------------
  const addFail = (id, category, name, detail) => recordAssertion(result, {
    id, category, name, status: 'fail', severity: 'blocker', required: true,
    detail: sanitizeFreeText(detail, { max: 1200 }), roundId: null,
    evidence: ['native-soak-30m-summary.json', 'fake-engine-telemetry.json'],
  });
  const failedChecks = rawChecks.filter(c => c?.ok !== true).length;
  const failedFaults = rawFaults.filter(f => f?.ok !== true).length;
  const failedTelemetryChecks = telemetryChecks.filter(c => c?.ok !== true);
  const rawSummaryFailure = summary.ok !== true || (Array.isArray(summary.failures) && summary.failures.length > 0) || summary.firstFailure != null;
  if (rawSummaryFailure && failedChecks === 0) {
    addFail('NATIVE-SOAK-SUMMARY-FAILED', 'integrity', 'Raw soak summary reports failure and no mapped check failure exists', `summary.ok=${JSON.stringify(summary.ok)} failures=${JSON.stringify(summary.failures ?? null)} firstFailure=${JSON.stringify(summary.firstFailure ?? null)}; raw summary cannot be upgraded to pass`);
  }
  const rawTelemetryFailure = telemetry.ok !== true || (Array.isArray(telemetry.failures) && telemetry.failures.length > 0) || (summary.fakeEngine?.exitCode !== undefined && summary.fakeEngine.exitCode !== 0);
  if (rawTelemetryFailure && failedFaults === 0 && failedChecks === 0) {
    addFail('NATIVE-SOAK-TELEMETRY-FAILED', 'integrity', 'Raw fake-engine telemetry reports failure and no mapped fault/check failure exists', `telemetry.ok=${JSON.stringify(telemetry.ok)} failures=${JSON.stringify(telemetry.failures ?? null)} fakeEngine.exitCode=${JSON.stringify(summary.fakeEngine?.exitCode ?? null)}; raw telemetry cannot be upgraded to pass`);
  }
  if (failedTelemetryChecks.length) {
    // Telemetry checks are not individually mapped as assertions; surface any failure explicitly.
    recordAssertion(result, {
      id: 'NATIVE-SOAK-TELEMETRY-CHECKS', category: 'integrity',
      name: 'All raw fake-engine telemetry checks passed',
      status: 'fail', severity: 'blocker', required: true,
      detail: `raw telemetry.checks contains ${failedTelemetryChecks.length} failed of ${telemetryChecks.length}: ${failedTelemetryChecks.map(c => sanitizeFreeText(c?.name ?? '?', { max: 120 })).join(', ')}. These checks are not individually mapped (the envelope maps the 46 summary checks + 14 fault checks) and are surfaced as this required failure.`,
      roundId: null, evidence: [telemetryFile ? artifactPathFor(telemetryFile) : 'fake-engine-telemetry.json'],
    });
  }
  if (Array.isArray(embeddedFaults)) {
    const embeddedNames = embeddedFaults.map(f => f?.name).filter(Boolean);
    const rawNames = rawFaults.map(f => f?.name).filter(Boolean);
    if (embeddedFaults.length !== rawFaults.length || embeddedNames.join('|') !== rawNames.join('|')) {
      addFail('NATIVE-SOAK-FAULT-MISMATCH', 'integrity', 'Summary embedded fakeEngine faults match telemetry fault windows', `summary.fakeEngine.summary.faults=${embeddedFaults.length} [${embeddedNames.join(', ')}] but telemetry.faults=${rawFaults.length} [${rawNames.join(', ')}]; fault evidence chain mismatch`);
    }
  }
  if (expectedChecks !== undefined && expectedChecks !== null && rawChecks.length !== expectedChecks) {
    addFail('NATIVE-SOAK-COUNT-MISMATCH', 'integrity', 'Raw soak summary check count matches expected', `expectedChecks=${expectedChecks} but summary.checks has ${rawChecks.length}; counts were not rewritten`);
  }
  if (expectedFaults !== undefined && expectedFaults !== null && rawFaults.length !== expectedFaults) {
    addFail('NATIVE-SOAK-FAULT-COUNT-MISMATCH', 'integrity', 'Raw fake-engine fault count matches expected', `expectedFaults=${expectedFaults} but telemetry.faults has ${rawFaults.length}; counts were not rewritten`);
  }
  if (effectiveGit.dirty && effectiveGit.dirty.length) {
    addFail('NATIVE-SOAK-GIT-DIRTY', 'integrity', 'Native soak evidence git snapshot is clean', `effective git.dirty=${JSON.stringify(effectiveGit.dirty)}; clean-gate soak evidence must be bound to a clean tree`);
  }

  result.criteria = {
    ...result.criteria,
    assertionBreakdown: {
      summaryChecks: rawChecks.length,
      faultChecks: rawFaults.length,
      faultChecksPassed: rawFaults.length - failedFaults,
      telemetryChecksNotMapped: telemetryChecks.length,
      telemetryChecksFailed: failedTelemetryChecks.length,
      integrityAssertions: result.assertions.length - rawChecks.length - rawFaults.length,
      totalEnvelopeAssertions: result.assertions.length,
    },
  };
  result.artifacts = buildSoakArtifacts({
    summaryFile, telemetryFile, driverLogFile, summaryMdFile, postGateFile, packageAuditFile,
  });
  return finalizeResult(result, { finishedAt: finished, cleanup: soakCleanup(summary) });
}

function soakCleanupProjection(summary) {
  const c = summary.cleanup || {};
  return {
    tempRemoved: c.tempRemoved === true,
    ownPidsExited: c.ownPidsExited === true,
    residualPids: Array.isArray(c.residualPids) ? c.residualPids.length : null,
    portsStateAfter: c.portsStateAfter ?? null,
  };
}

export function runSoakAdapter(args = {}) {
  const evidenceDir = cliValue(args, 'nativeEvidence') ? resolveFrom(REPO_ROOT, cliValue(args, 'nativeEvidence')) : DEFAULT_NATIVE_EVIDENCE;
  const summaryFile = resolveFrom(REPO_ROOT, cliValue(args, 'summary') || path.join(evidenceDir, 'native-soak-30m-summary.json'));
  const telemetryFile = resolveFrom(REPO_ROOT, cliValue(args, 'telemetry') || path.join(evidenceDir, 'fake-engine-telemetry.json'));
  const driverLogFile = resolveFrom(REPO_ROOT, cliValue(args, 'driverLog') || path.join(evidenceDir, 'native-soak-30m-driver.txt'));
  const summaryMdFile = resolveFrom(REPO_ROOT, cliValue(args, 'summaryMd') || path.join(evidenceDir, 'summary.md'));
  const postGateFile = resolveFrom(REPO_ROOT, cliValue(args, 'postGate') || path.join(evidenceDir, 'clean-post-gate-summary.json'));
  const packageAuditFile = resolveFrom(REPO_ROOT, cliValue(args, 'packageAudit') || path.join(evidenceDir, 'final-package-audit.json'));
  if (!existsSync(summaryFile)) throw new Error(`native soak summary missing: ${path.basename(summaryFile)}`);
  if (!existsSync(telemetryFile)) throw new Error(`fake-engine telemetry missing: ${path.basename(telemetryFile)}`);
  const summary = readJsonFile(summaryFile);
  const telemetry = readJsonFile(telemetryFile);
  const postGate = existsSync(postGateFile) ? readJsonFile(postGateFile) : null;
  const packageAudit = existsSync(packageAuditFile) ? readJsonFile(packageAuditFile) : null;
  const explicitGit = ['nativeHead', 'nativeBranch', 'nativeDirty', 'head', 'branch', 'dirty'].some(k => args[k] !== undefined);
  const git = explicitGit ? gitSnapshotFromArgs(args, {
    prefix: 'native',
    fallback: { branch: 'unknown', head: postGate?.head || packageAudit?.build?.sourceCommit || 'unknown', dirty: collectDirty(postGate) },
  }) : null;
  const expectedChecks = cliValue(args, 'expectChecks') !== undefined ? Number(cliValue(args, 'expectChecks')) : DEFAULT_EXPECTED_COUNTS.checks;
  const expectedFaults = cliValue(args, 'expectFaults') !== undefined ? Number(cliValue(args, 'expectFaults')) : DEFAULT_EXPECTED_COUNTS.faults;
  const result = buildSoakResult({
    summary, telemetry, summaryFile, telemetryFile,
    driverLogFile: existsSync(driverLogFile) ? driverLogFile : null,
    summaryMdFile: existsSync(summaryMdFile) ? summaryMdFile : null,
    postGateFile: existsSync(postGateFile) ? postGateFile : null,
    packageAuditFile: existsSync(packageAuditFile) ? packageAuditFile : null,
    postGate, packageAudit, git,
    expectedChecks, expectedFaults,
  });
  return { result, written: finishAdapter(result, SOAK_ENVELOPE, args, ADAPTER) };
}

if (isMain(import.meta.url)) runAdapterMain(ADAPTER, args => runSoakAdapter(args));
