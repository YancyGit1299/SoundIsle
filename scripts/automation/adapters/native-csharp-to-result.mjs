#!/usr/bin/env node
// Native C# pure-rules test evidence -> unified result envelope (native.csharp.json).
//
// Raw evidence: csharp-volume-routing.json (120 checks, 0 failures, exit_code 0)
// and csharp-device-routing.json (39 checks, 0 failures, exit_code 0). The raw
// JSON only records aggregate counts, so this adapter emits ONE assertion per
// counted check and states where names came from:
//   - source-derived: parsed from native-app/qa/VolumeRoutingTests.cs /
//     DeviceRoutingTests.cs Check(...) calls ONLY when the parsed name count
//     exactly equals the raw count (and expected 120/39) and raw evidence says
//     failures=0 / exit_code=0;
//   - aggregate-derived: ordinal names, clearly labelled as such, whenever
//     names cannot be matched or the raw aggregate is not a clean pass.
// Nothing here recompiles or runs the C# tests; the adapter never invents counts.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_NATIVE_EVIDENCE, REPO_ROOT, artifactPathFor, cliValue, createResult, dedupeUnverified,
  finishAdapter, gitSnapshotFromArgs, isMain, makeArtifact, nativePackageFromAudit, nativePackageFromSoak,
  nativeUnverified, padNumber, readJsonFile, resolveFrom, runAdapterMain, sanitizeFreeText,
} from './lib.mjs';
import { DEFAULT_UNVERIFIED, recordAssertion, finalizeResult } from '../lib/result.mjs';

const ADAPTER = 'native-csharp-to-result';
export const CSHARP_ENVELOPE = 'native.csharp.json';
export const DEFAULT_EXPECTED_CHECKS = Object.freeze({ volume: 120, device: 39 });

// Parse `Check(<condition>, "<name>");` calls from the C# test sources. The
// source count is cross-checked against the raw JSON count; any parse/null
// mismatch rejects source-derived names entirely.
export function parseCSharpCheckNames(sourceText) {
  const text = String(sourceText ?? '');
  const names = [];
  const callRe = /^\s*Check\(/gm;
  let match;
  while ((match = callRe.exec(text))) {
    const start = match.index + match[0].length;
    let i = start, depth = 1, inString = false, inChar = false, escape = false, commaIdx = -1;
    for (; i < text.length && depth > 0; i++) {
      const ch = text[i];
      if (inString) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (inChar) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === "'") inChar = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === "'") { inChar = true; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0) break; }
      else if (ch === ',' && depth === 1 && commaIdx < 0) commaIdx = i;
    }
    if (commaIdx < 0) { names.push(null); continue; }
    let j = commaIdx + 1;
    while (j < i && /\s/.test(text[j])) j++;
    if (text[j] !== '"') { names.push(null); continue; }
    let out = '';
    let k = j + 1;
    let esc = false;
    let closed = false;
    for (; k < i; k++) {
      const ch = text[k];
      if (esc) {
        out += ({ n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' }[ch] ?? ch);
        esc = false;
        continue;
      }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') { closed = true; break; }
      out += ch;
    }
    names.push(closed ? out : null);
    callRe.lastIndex = Math.max(callRe.lastIndex, i + 1);
  }
  return names;
}

function csharpUnverified(postGate, audit) {
  const ids = ['real-winforms-ui', 'real-devices-and-hardware', 'real-system-sound-capture', 'production-deployment'];
  const base = [...DEFAULT_UNVERIFIED, ...nativeUnverified(ids)];
  if (postGate?.sfuSmoke?.explicitSkip === 1) {
    base.push({
      id: 'csharp-no-audio-path',
      area: 'C# 测试不经过音频/系统声音路径',
      reason: 'C# 规则测试只补充播放/设备规则逻辑，不启动 SoundCore、不捕获系统声音、不打开音频设备；系统声音捕获的跳过记录见 native.sfu-smoke envelope。',
    });
  }
  return dedupeUnverified(base);
}

function compileNote(raw) {
  return raw && typeof raw.note === 'string' ? sanitizeFreeText(raw.note, { max: 300 }) : null;
}

function rawProjection(raw) {
  if (!raw || typeof raw !== 'object') return { present: false };
  return {
    present: true,
    checks: raw.checks ?? null,
    failures: raw.failures ?? null,
    exitCode: raw.exit_code ?? raw.exitCode ?? null,
    note: compileNote(raw),
  };
}

function namesForSuite({ key, raw, sourceText, sourceLabel, expectedChecks }) {
  const rawCount = Number.isInteger(raw?.checks) ? raw.checks : null;
  const rawPass = raw?.failures === 0 && (raw?.exit_code ?? raw?.exitCode) === 0;
  const parsed = typeof sourceText === 'string' ? parseCSharpCheckNames(sourceText) : null;
  const parsedCount = parsed ? parsed.length : 0;
  const cleanCount = parsed ? parsed.filter(n => typeof n === 'string' && n.length > 0).length : 0;
  const expectedMatches = expectedChecks === undefined || expectedChecks === null || rawCount === expectedChecks;
  const canUseSource = Boolean(parsed) && rawCount !== null && cleanCount === rawCount && parsedCount === rawCount && expectedMatches && rawPass;
  if (canUseSource) {
    return {
      names: parsed,
      namesSource: 'source-derived',
      provenance: `names parsed from ${sourceLabel}; parsed Check() count ${cleanCount} exactly matched raw checks=${rawCount} and expected=${expectedChecks ?? rawCount}; raw failures=0 / exit_code=0`,
      parsedCount,
      cleanCount,
      sourceLabel,
    };
  }
  let why;
  if (!parsed) why = 'no C# test source supplied for name extraction';
  else if (rawCount === null) why = 'raw checks count is not a valid integer';
  else if (parsedCount !== rawCount || cleanCount !== rawCount) why = `parsed Check() names ${cleanCount}/${parsedCount} did not exactly match raw checks=${rawCount}`;
  else if (!expectedMatches) why = `raw checks=${rawCount} did not match expected=${expectedChecks}`;
  else why = 'raw aggregate is not a clean pass (failures=0 and exit_code=0 required for source-derived pass names)';
  return {
    names: null,
    namesSource: 'aggregate-derived',
    provenance: `ordinal aggregate names; ${why}`,
    parsedCount,
    cleanCount,
    sourceLabel: parsed ? sourceLabel : null,
  };
}

function suiteAssertions({
  key, raw, rawFileLabel, expectedChecks, sourceText, sourceLabel, category,
}) {
  const label = key === 'volume' ? 'volume-routing' : 'device-routing';
  const prefix = key === 'volume' ? 'CS-VOL' : 'CS-DEV';
  const out = [];
  const rawCount = raw?.checks;
  const rawFailures = raw?.failures;
  const rawExit = raw?.exit_code ?? raw?.exitCode;
  const validChecks = Number.isInteger(rawCount) && rawCount >= 0;
  const validFailures = Number.isInteger(rawFailures) && rawFailures >= 0;
  const validExit = Number.isInteger(rawExit);
  const validRaw = validChecks && validFailures && validExit;
  const rawPass = validRaw && rawFailures === 0 && rawExit === 0;
  const expectedMismatch = validChecks && expectedChecks !== undefined && expectedChecks !== null && rawCount !== expectedChecks;
  const names = namesForSuite({ key, raw, sourceText, sourceLabel, expectedChecks });
  const baseEvidence = [`raw counts from ${rawFileLabel}`, names.namesSource === 'source-derived'
    ? `names parsed from ${sourceLabel}, counts matched (${rawCount}/${rawCount})`
    : 'names aggregate-derived (ordinal); per-check names not present in raw counts JSON'];

  if (!validChecks) {
    out.push({
      id: `${prefix}-RAW-INVALID`, category: `${category}-integrity`,
      name: `${label}: raw evidence must contain an integer checks count`,
      status: 'fail', severity: 'blocker', required: true,
      detail: `raw evidence ${rawFileLabel} checks=${JSON.stringify(rawCount)} is not a non-negative integer; no per-check assertions can be derived and this suite cannot pass.`,
      roundId: null, evidence: [rawFileLabel],
    });
    return out;
  }

  // One assertion per counted check.
  for (let i = 0; i < rawCount; i++) {
    const ordinal = padNumber(i + 1, 3);
    let status;
    let required = true;
    let severity = 'blocker';
    let detail;
    if (!validRaw) {
      status = 'skip'; required = false; severity = 'info';
      detail = `raw aggregate is incomplete/invalid (checks=${JSON.stringify(rawCount)} failures=${JSON.stringify(rawFailures)} exit_code=${JSON.stringify(rawExit)}); individual result cannot be claimed pass`;
    } else if (rawFailures > 0) {
      status = 'skip'; required = false; severity = 'info';
      detail = `raw aggregate reports failures=${rawFailures} of checks=${rawCount} but does not identify which checks failed; individual pass cannot be claimed (see ${prefix}-AGGREGATE fail assertion)`;
    } else if (rawExit !== 0) {
      status = 'pass'; // 0 check failures recorded; the non-zero process exit is recorded as an aggregate failure.
      detail = `raw aggregate reports checks=${rawCount} failures=0; process exit_code=${rawExit} is non-zero and is recorded separately as ${prefix}-AGGREGATE failure`;
    } else {
      status = 'pass';
      detail = `raw aggregate reports checks=${rawCount} failures=0 exit_code=0; namesSource=${names.namesSource}`;
    }
    const name = names.namesSource === 'source-derived'
      ? sanitizeFreeText(names.names[i], { max: 300 })
      : `${label} check ${ordinal} (aggregate-derived; raw evidence only has checks=${rawCount}, failures=${JSON.stringify(rawFailures)}, exit_code=${JSON.stringify(rawExit)})`;
    out.push({
      id: `${prefix}-${ordinal}`,
      category,
      name,
      status,
      severity,
      required,
      ...(detail ? { detail } : {}),
      roundId: null,
      evidence: [...baseEvidence],
    });
  }

  // Integrity / aggregate failure assertions.
  if (expectedMismatch) {
    out.push({
      id: `${prefix}-COUNT-MISMATCH`, category: `${category}-integrity`,
      name: `${label}: raw checks count matches expected clean-gate count`,
      status: 'fail', severity: 'blocker', required: true,
      detail: `raw ${rawFileLabel} checks=${rawCount} but expected=${expectedChecks}; raw count and expected count must match exactly. Counts were not rewritten.`,
      roundId: null, evidence: [rawFileLabel],
    });
  }
  if (!validFailures || !validExit) {
    out.push({
      id: `${prefix}-AGGREGATE`, category: `${category}-integrity`,
      name: `${label}: raw aggregate reports failures=0 and exit_code=0`,
      status: 'fail', severity: 'blocker', required: true,
      detail: `raw ${rawFileLabel} failures=${JSON.stringify(rawFailures)} exit_code=${JSON.stringify(rawExit)} is invalid/incomplete; the suite cannot pass.`,
      roundId: null, evidence: [rawFileLabel],
    });
  } else if (rawFailures > 0 || rawExit !== 0) {
    out.push({
      id: `${prefix}-AGGREGATE`, category: `${category}-integrity`,
      name: `${label}: raw aggregate failed (failures>0 or non-zero exit_code)`,
      status: 'fail', severity: 'blocker', required: true,
      detail: `raw ${rawFileLabel}: checks=${rawCount} failures=${rawFailures} exit_code=${rawExit}. The raw aggregate does not identify failing check names; per-check assertions are not upgraded to pass and this aggregate failure blocks the gate.`,
      roundId: null, evidence: [rawFileLabel],
    });
  }
  return out;
}

function buildCSharpArtifacts({
  volumeFile, deviceFile, volumeLogFile, deviceLogFile, regressionsFile, volumeSourceFile, deviceSourceFile,
  postGateFile, packageAuditFile, soakSummaryFile,
}) {
  const entries = [];
  if (volumeFile) entries.push([volumeFile, { kind: 'csharp-raw-json', description: 'Raw C# volume-routing aggregate evidence (checks/failures/exit_code).' }]);
  if (deviceFile) entries.push([deviceFile, { kind: 'csharp-raw-json', description: 'Raw C# device-routing aggregate evidence (checks/failures/exit_code).' }]);
  if (volumeLogFile && existsSync(volumeLogFile)) entries.push([volumeLogFile, { kind: 'csharp-log', description: 'Raw volume-routing console output (JSON summary line).' }]);
  if (deviceLogFile && existsSync(deviceLogFile)) entries.push([deviceLogFile, { kind: 'csharp-log', description: 'Raw device-routing console output (JSON summary line).' }]);
  if (regressionsFile && existsSync(regressionsFile)) entries.push([regressionsFile, { kind: 'csharp-regressions', description: 'Combined C# regression summary (volume_routing + device_routing).' }]);
  if (volumeSourceFile && existsSync(volumeSourceFile)) entries.push([volumeSourceFile, { kind: 'csharp-test-source', description: 'C# volume-routing test source; per-check names parsed from Check(...) calls when counts matched raw evidence.' }]);
  if (deviceSourceFile && existsSync(deviceSourceFile)) entries.push([deviceSourceFile, { kind: 'csharp-test-source', description: 'C# device-routing test source; per-check names parsed from Check(...) calls when counts matched raw evidence.' }]);
  if (postGateFile && existsSync(postGateFile)) entries.push([postGateFile, { kind: 'clean-post-gate-summary', description: 'Native clean post-gate summary (csharp steps, ports, clean tree).' }]);
  if (packageAuditFile && existsSync(packageAuditFile)) entries.push([packageAuditFile, { kind: 'native-package-audit', description: 'Final rc.15 native package audit.' }]);
  if (soakSummaryFile && existsSync(soakSummaryFile)) entries.push([soakSummaryFile, { kind: 'native-soak-summary', description: 'Native 30m soak summary used for server/soak binary hashes.' }]);
  return entries.map(([file, meta]) => makeArtifact(file, meta, { requireExists: false })).filter(Boolean);
}

function csharpCleanup(postGate) {
  return {
    applicable: false,
    note: 'C# checks compile and run a short pure-rules console process: no WinForms window, audio device, network, server or persistent process is created by the adapter or the C# tests.',
    portsAfterCsharpTests: postGate?.portsAfterEach?.csharp_tests ?? null,
    statusPorcelainBefore: postGate?.statusPorcelainBefore ?? null,
    statusPorcelainAfter: postGate?.statusPorcelainAfter ?? null,
  };
}

function collectDirty(postGate) {
  if (!postGate) return [];
  const blocks = [postGate.statusPorcelainBefore, postGate.statusPorcelainAfter].filter(x => typeof x === 'string' && x.trim());
  const dirty = [];
  for (const block of blocks) for (const line of block.split(/\r?\n/)) if (line.trim()) dirty.push(line.trim().slice(3));
  return [...new Set(dirty)];
}

export function buildCSharpResult({
  volumeRaw,
  deviceRaw,
  volumeFile = null,
  deviceFile = null,
  volumeLogFile = null,
  deviceLogFile = null,
  regressionsFile = null,
  volumeSourceText = null,
  deviceSourceText = null,
  volumeSourceFile = null,
  deviceSourceFile = null,
  postGateFile = null,
  packageAuditFile = null,
  soakSummaryFile = null,
  postGate = null,
  packageAudit = null,
  soakSummary = null,
  git = null,
  expectedVolumeChecks = DEFAULT_EXPECTED_CHECKS.volume,
  expectedDeviceChecks = DEFAULT_EXPECTED_CHECKS.device,
  startedAt = null,
  finishedAt = null,
} = {}) {
  if (!volumeRaw || typeof volumeRaw !== 'object') throw new Error('volume routing raw JSON is required');
  if (!deviceRaw || typeof deviceRaw !== 'object') throw new Error('device routing raw JSON is required');
  const fallbackGit = {
    branch: git?.branch || 'unknown',
    head: git?.head || postGate?.head || packageAudit?.build?.sourceCommit || 'unknown',
    dirty: Array.isArray(git?.dirty) ? git.dirty : collectDirty(postGate),
  };
  const effectiveGit = git || fallbackGit;
  const started = startedAt || new Date();
  const finished = finishedAt || started;
  const volumeSourceLabel = volumeSourceFile ? artifactPathFor(volumeSourceFile) : 'VolumeRoutingTests.cs';
  const deviceSourceLabel = deviceSourceFile ? artifactPathFor(deviceSourceFile) : 'DeviceRoutingTests.cs';
  const volumeRawLabel = volumeFile ? artifactPathFor(volumeFile) : 'csharp-volume-routing.json';
  const deviceRawLabel = deviceFile ? artifactPathFor(deviceFile) : 'csharp-device-routing.json';

  const volumeNamesProbe = namesForSuite({
    key: 'volume', raw: volumeRaw, sourceText: volumeSourceText, sourceLabel: volumeSourceLabel, expectedChecks: expectedVolumeChecks,
  });
  const deviceNamesProbe = namesForSuite({
    key: 'device', raw: deviceRaw, sourceText: deviceSourceText, sourceLabel: deviceSourceLabel, expectedChecks: expectedDeviceChecks,
  });
  const totalChecks = (Number.isInteger(volumeRaw.checks) ? volumeRaw.checks : 0) + (Number.isInteger(deviceRaw.checks) ? deviceRaw.checks : 0);

  const result = createResult({
    suiteId: 'native.csharp',
    title: `SoundIsle Native C# pure-rules tests — volume routing ${volumeRaw.checks} checks + device routing ${deviceRaw.checks} checks (aggregate evidence mapped per check)`,
    tier: 'release',
    git: effectiveGit,
    environment: {
      language: 'C# (.NET Framework 4.x, csc compiled console tests)',
      compilerNote: compileNote(volumeRaw) || compileNote(deviceRaw),
      rawEvidence: {
        volume: { file: volumeRawLabel, ...rawProjection(volumeRaw) },
        device: { file: deviceRawLabel, ...rawProjection(deviceRaw) },
      },
      namesProvenance: {
        volume: { namesSource: volumeNamesProbe.namesSource, parsedCheckCalls: volumeNamesProbe.parsedCount, cleanNames: volumeNamesProbe.cleanCount, rawChecks: volumeRaw.checks ?? null, expectedChecks: expectedVolumeChecks, detail: volumeNamesProbe.provenance },
        device: { namesSource: deviceNamesProbe.namesSource, parsedCheckCalls: deviceNamesProbe.parsedCount, cleanNames: deviceNamesProbe.cleanCount, rawChecks: deviceRaw.checks ?? null, expectedChecks: expectedDeviceChecks, detail: deviceNamesProbe.provenance },
      },
      postGate: postGate ? {
        head: postGate.head ?? null,
        ok: postGate.ok === true,
        portsAfterCsharpTests: postGate.portsAfterEach?.csharp_tests ?? null,
      } : null,
    },
    scope: {
      evidenceLevels: ['unit', 'real-native'],
      productionTouched: false,
      realListening: false,
      syntheticAudio: false,
      realMicrophone: false,
      realSpeaker: false,
      realBluetooth: false,
      realNetwork: false,
      humanTest: false,
      productionRoomTouched: false,
      faultInjection: [],
      notes: 'C# pure playback-volume/shared-sound and device-routing rule tests compiled with csc and executed as a console process. No WinForms window, audio device, real hardware, network, SFU or human listening is exercised.',
    },
    criteria: {
      rawEvidence: {
        volume: { file: volumeRawLabel, ...rawProjection(volumeRaw) },
        device: { file: deviceRawLabel, ...rawProjection(deviceRaw) },
      },
      expectedCounts: { volume: expectedVolumeChecks, device: expectedDeviceChecks },
      countsMatchRaw: {
        volume: volumeRaw.checks === expectedVolumeChecks,
        device: deviceRaw.checks === expectedDeviceChecks,
      },
      namesProvenance: {
        volume: { namesSource: volumeNamesProbe.namesSource, provenance: volumeNamesProbe.provenance, rawFile: volumeRawLabel, source: volumeNamesProbe.sourceLabel },
        device: { namesSource: deviceNamesProbe.namesSource, provenance: deviceNamesProbe.provenance, rawFile: deviceRawLabel, source: deviceNamesProbe.sourceLabel },
      },
      mapping: 'one envelope assertion per raw counted check (120 volume + 39 device = 159 on clean evidence). Aggregate pass (failures=0, exit_code=0) means every counted check passed; a non-zero aggregate failure is mapped to a required fail assertion, and per-check assertions are never upgraded to pass when the raw aggregate reports failures. C# Check() names are source-derived only when parsed count exactly matches raw checks and expected counts and raw failures=0/exit_code=0; otherwise ordinal aggregate-derived names are used and marked.',
      rawTimestampRecorded: false,
      note: 'Derived from raw C# aggregate JSON evidence plus optional Check() names parsed from the C# test sources. No C# test was recompiled or rerun by the adapter; no count or name was invented.',
    },
    startedAt: started,
    unverified: csharpUnverified(postGate, packageAudit),
    assertions: [],
    rounds: [],
    artifacts: [],
    package: packageAudit
      ? nativePackageFromAudit(packageAudit, { auditFile: packageAuditFile, verifyFile: null, soakSummary })
      : nativePackageFromSoak(soakSummary),
    gateRequired: true,
  });

  const assertions = [
    ...suiteAssertions({
      key: 'volume', raw: volumeRaw, rawFileLabel: volumeRawLabel, expectedChecks: expectedVolumeChecks,
      sourceText: volumeSourceText, sourceLabel: volumeSourceLabel, category: 'csharp-volume-routing',
    }),
    ...suiteAssertions({
      key: 'device', raw: deviceRaw, rawFileLabel: deviceRawLabel, expectedChecks: expectedDeviceChecks,
      sourceText: deviceSourceText, sourceLabel: deviceSourceLabel, category: 'csharp-device-routing',
    }),
  ];
  for (const assertion of assertions) recordAssertion(result, assertion);

  result.criteria = {
    ...result.criteria,
    assertionCounts: {
      volumeChecks: Number.isInteger(volumeRaw.checks) ? volumeRaw.checks : 0,
      deviceChecks: Number.isInteger(deviceRaw.checks) ? deviceRaw.checks : 0,
      rawChecksTotal: totalChecks,
      envelopeAssertions: result.assertions.length,
    },
  };
  result.artifacts = buildCSharpArtifacts({
    volumeFile, deviceFile, volumeLogFile, deviceLogFile, regressionsFile, volumeSourceFile, deviceSourceFile,
    postGateFile, packageAuditFile, soakSummaryFile,
  });
  return finalizeResult(result, { finishedAt: finished, cleanup: csharpCleanup(postGate) });
}

export function runCSharpAdapter(args = {}) {
  const evidenceDir = cliValue(args, 'nativeEvidence') ? resolveFrom(REPO_ROOT, cliValue(args, 'nativeEvidence')) : DEFAULT_NATIVE_EVIDENCE;
  const volumeFile = resolveFrom(REPO_ROOT, cliValue(args, 'volume') || path.join(evidenceDir, 'csharp-volume-routing.json'));
  const deviceFile = resolveFrom(REPO_ROOT, cliValue(args, 'device') || path.join(evidenceDir, 'csharp-device-routing.json'));
  const volumeLogFile = resolveFrom(REPO_ROOT, cliValue(args, 'volumeLog') || path.join(evidenceDir, 'csharp-volume-routing.log'));
  const deviceLogFile = resolveFrom(REPO_ROOT, cliValue(args, 'deviceLog') || path.join(evidenceDir, 'csharp-device-routing.log'));
  const regressionsFile = resolveFrom(REPO_ROOT, cliValue(args, 'regressions') || path.join(evidenceDir, 'csharp-regressions.txt'));
  const defaultNativeRepo = path.join(path.dirname(evidenceDir), '..', '..');
  const volumeSourceFile = cliValue(args, 'volumeSource')
    ? resolveFrom(REPO_ROOT, cliValue(args, 'volumeSource'))
    : path.join(path.resolve(defaultNativeRepo), 'qa', 'VolumeRoutingTests.cs');
  const deviceSourceFile = cliValue(args, 'deviceSource')
    ? resolveFrom(REPO_ROOT, cliValue(args, 'deviceSource'))
    : path.join(path.resolve(defaultNativeRepo), 'qa', 'DeviceRoutingTests.cs');
  const postGateFile = resolveFrom(REPO_ROOT, cliValue(args, 'postGate') || path.join(evidenceDir, 'clean-post-gate-summary.json'));
  const packageAuditFile = resolveFrom(REPO_ROOT, cliValue(args, 'packageAudit') || path.join(evidenceDir, 'final-package-audit.json'));
  const soakSummaryFile = resolveFrom(REPO_ROOT, cliValue(args, 'soakSummary') || path.join(evidenceDir, 'native-soak-30m-summary.json'));

  if (!existsSync(volumeFile)) throw new Error(`C# raw evidence missing: ${path.basename(volumeFile)}`);
  if (!existsSync(deviceFile)) throw new Error(`C# raw evidence missing: ${path.basename(deviceFile)}`);
  const volumeRaw = readJsonFile(volumeFile);
  const deviceRaw = readJsonFile(deviceFile);
  const postGate = existsSync(postGateFile) ? readJsonFile(postGateFile) : null;
  const packageAudit = existsSync(packageAuditFile) ? readJsonFile(packageAuditFile) : null;
  const soakSummary = existsSync(soakSummaryFile) ? readJsonFile(soakSummaryFile) : null;

  const explicitGit = ['nativeHead', 'nativeBranch', 'nativeDirty', 'head', 'branch', 'dirty'].some(k => args[k] !== undefined);
  const git = explicitGit ? gitSnapshotFromArgs(args, {
    prefix: 'native',
    fallback: { branch: 'unknown', head: postGate?.head || packageAudit?.build?.sourceCommit || 'unknown', dirty: collectDirty(postGate) },
  }) : null;
  const expectedVolumeChecks = cliValue(args, 'expectVolumeChecks') !== undefined ? Number(cliValue(args, 'expectVolumeChecks')) : DEFAULT_EXPECTED_CHECKS.volume;
  const expectedDeviceChecks = cliValue(args, 'expectDeviceChecks') !== undefined ? Number(cliValue(args, 'expectDeviceChecks')) : DEFAULT_EXPECTED_CHECKS.device;
  const startedArg = cliValue(args, 'startedAt');
  const finishedArg = cliValue(args, 'finishedAt');
  const result = buildCSharpResult({
    volumeRaw, deviceRaw, volumeFile, deviceFile,
    volumeLogFile: existsSync(volumeLogFile) ? volumeLogFile : null,
    deviceLogFile: existsSync(deviceLogFile) ? deviceLogFile : null,
    regressionsFile: existsSync(regressionsFile) ? regressionsFile : null,
    volumeSourceText: existsSync(volumeSourceFile) ? readFileSync(volumeSourceFile, 'utf8') : null,
    deviceSourceText: existsSync(deviceSourceFile) ? readFileSync(deviceSourceFile, 'utf8') : null,
    volumeSourceFile: existsSync(volumeSourceFile) ? volumeSourceFile : null,
    deviceSourceFile: existsSync(deviceSourceFile) ? deviceSourceFile : null,
    postGateFile: existsSync(postGateFile) ? postGateFile : null,
    packageAuditFile: existsSync(packageAuditFile) ? packageAuditFile : null,
    soakSummaryFile: existsSync(soakSummaryFile) ? soakSummaryFile : null,
    postGate, packageAudit, soakSummary, git,
    expectedVolumeChecks, expectedDeviceChecks,
    startedAt: startedArg ? new Date(startedArg) : null,
    finishedAt: finishedArg ? new Date(finishedArg) : null,
  });
  return { result, written: finishAdapter(result, CSHARP_ENVELOPE, args, ADAPTER) };
}

if (isMain(import.meta.url)) runAdapterMain(ADAPTER, args => runCSharpAdapter(args));
