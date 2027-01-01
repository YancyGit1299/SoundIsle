#!/usr/bin/env node
// Native SFU mic-only smoke evidence -> unified result envelope
// (native.sfu-smoke.json).
//
// Raw evidence: native-sfu-smoke-mic-only.json (4 checks) +
// clean-post-gate-summary.json (final rerun: sfuSmoke/sfuSmokeFinal, ports).
// The raw JSON marks "mic-only mode: system-sound capture/helper intentionally
// skipped" as ok:true. That MUST NOT become a pass: it is emitted as
// status=skip, required:false and recorded in unverified[] (assertion:<id> plus
// system-sound-capture). The other 3 functional checks pass. Gate eligibility is
// true only because no required assertion failed or was skipped.
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_NATIVE_EVIDENCE, REPO_ROOT, artifactPathFor, cliValue, createResult, dedupeUnverified,
  finishAdapter, gitSnapshotFromArgs, isMain, makeArtifact, nativePackageFromAudit, nativePackageFromSoak,
  nativeUnverified, padNumber, readJsonFile, resolveFrom, runAdapterMain, sanitizeFreeText,
} from './lib.mjs';
import { DEFAULT_UNVERIFIED, recordAssertion, finalizeResult } from '../lib/result.mjs';

const ADAPTER = 'native-sfu-smoke-to-result';
export const SFU_SMOKE_ENVELOPE = 'native.sfu-smoke.json';
export const DEFAULT_EXPECTED_COUNTS = Object.freeze({ functionalPass: 3, explicitSkip: 1 });

export function isExplicitSkipCheck(check) {
  if (check?.skip === true || check?.skipped === true) return true;
  const name = String(check?.name || '');
  return /intentionally\s+skipped|skipped\s+intentionally|explicit(?:ly)?\s+skip/i.test(name);
}

export function classifySmokeChecks(checks) {
  const out = { functionalPass: 0, functionalFail: 0, explicitSkip: 0, entries: [] };
  for (const [i, check] of (checks || []).entries()) {
    const skip = isExplicitSkipCheck(check);
    const ok = check?.ok === true;
    let status;
    if (skip) { status = 'skip'; out.explicitSkip++; }
    else if (ok) { status = 'pass'; out.functionalPass++; }
    else { status = 'fail'; out.functionalFail++; }
    out.entries.push({
      index: i,
      name: check?.name ?? `smoke check ${i + 1}`,
      rawOk: check?.ok,
      status,
      skip,
      detail: check?.detail ?? '',
    });
  }
  return out;
}

function smokeUnverified() {
  return dedupeUnverified([
    ...DEFAULT_UNVERIFIED,
    ...nativeUnverified(['real-system-sound-capture', 'real-devices-and-hardware', 'real-network-wan']),
    {
      id: 'system-sound-capture',
      area: '真实系统声音捕获/helper',
      reason: 'mic-only 冒烟中 system-sound capture/helper 被明确跳过（raw JSON 的 ok:true 只表示该检查按计划跳过，不代表系统声音捕获通过）；真实系统声音捕获与回声排除未验证。',
    },
    {
      id: 'sfu-smoke-mic-only-scope',
      area: '原生 SFU 仅麦克风链路冒烟',
      reason: '该冒烟仅验证两个 headless 客户端加入本地 SFU、模拟麦克风源启用、viewer 从 mic 轨道解码 30 帧音频；未覆盖系统声音、screen、真实设备、真实网络或真实听感。',
    },
  ]);
}

function firstAttemptTriage(postGate) {
  const t = postGate?.smokeFirstFailureTriage;
  if (!t || typeof t !== 'object') return null;
  return {
    attempts: Array.isArray(t.attempts) ? [...t.attempts] : null,
    error: t.error ? sanitizeFreeText(t.error, { max: 300 }) : null,
    cause: t.cause ? sanitizeFreeText(t.cause, { max: 500 }) : null,
    resolution: t.resolution ? sanitizeFreeText(t.resolution, { max: 400 }) : null,
    finalResult: t.finalResult ? sanitizeFreeText(t.finalResult, { max: 500 }) : null,
    note: 'First smoke attempt failed on a temporary-directory write denial (test fixture/infra issue) and was rerun with TEMP redirected; the saved final smoke JSON + sfuSmokeFinal are the accepted evidence. This resolved attempt is recorded for triage and is not a final failure.',
  };
}

function smokeCleanup(postGate) {
  const after = postGate?.portsAfterEach?.native_sfu_smoke ?? null;
  const finalPorts = postGate?.portsFinal ?? null;
  const allFree = obj => obj && typeof obj === 'object' ? Object.values(obj).every(v => v === 'free') : null;
  return {
    portsAfterSmoke: after,
    portsFinal: finalPorts,
    portsFreeAfterSmoke: allFree(after),
    portsFreeFinal: allFree(finalPorts),
    nativeTreeCleanBefore: postGate?.statusPorcelainBefore ?? null,
    nativeTreeCleanAfter: postGate?.statusPorcelainAfter ?? null,
    note: 'Port/tree cleanup copied from clean-post-gate-summary.json (native_sfu_smoke + final ports). The adapter started no process, port or device and did not rerun the smoke.',
  };
}

function buildSmokeArtifacts({ smokeFile, smokeLogFile, postGateFile, packageAuditFile, soakSummaryFile }) {
  const entries = [];
  if (smokeFile) entries.push([smokeFile, { kind: 'sfu-smoke-json', description: 'Raw mic-only SFU smoke JSON (3 functional ok:true + 1 intentional-skip check whose raw ok is also true).' }]);
  if (smokeLogFile && existsSync(smokeLogFile)) entries.push([smokeLogFile, { kind: 'sfu-smoke-log', description: 'Raw smoke console output; the skip check is printed as PASS in the log, which is why the envelope treats it as skip by name semantics and never pass.' }]);
  if (postGateFile && existsSync(postGateFile)) entries.push([postGateFile, { kind: 'clean-post-gate-summary', description: 'Clean post-gate summary: final smoke rerun (3 functional + 1 explicit skip), ports free, first-attempt triage.' }]);
  if (packageAuditFile && existsSync(packageAuditFile)) entries.push([packageAuditFile, { kind: 'native-package-audit', description: 'Final rc.15 native package audit (ZIP/SoundCore hashes).' }]);
  if (soakSummaryFile && existsSync(soakSummaryFile)) entries.push([soakSummaryFile, { kind: 'native-soak-summary', description: 'Native 30m soak summary used for server/soak binary hashes.' }]);
  return entries.map(([file, meta]) => makeArtifact(file, meta, { requireExists: false })).filter(Boolean);
}

function collectDirty(postGate) {
  if (!postGate) return [];
  const blocks = [postGate.statusPorcelainBefore, postGate.statusPorcelainAfter].filter(x => typeof x === 'string' && x.trim());
  const dirty = [];
  for (const block of blocks) for (const line of block.split(/\r?\n/)) if (line.trim()) dirty.push(line.trim().slice(3));
  return [...new Set(dirty)];
}

export function buildSfuSmokeResult({
  smoke,
  smokeFile = null,
  smokeLogFile = null,
  postGateFile = null,
  packageAuditFile = null,
  soakSummaryFile = null,
  postGate = null,
  packageAudit = null,
  soakSummary = null,
  git = null,
  expectedFunctionalPass = DEFAULT_EXPECTED_COUNTS.functionalPass,
  expectedExplicitSkip = DEFAULT_EXPECTED_COUNTS.explicitSkip,
  startedAt = null,
  finishedAt = null,
} = {}) {
  if (!smoke || typeof smoke !== 'object' || !Array.isArray(smoke.checks)) {
    throw new Error('mic-only smoke JSON must be an object with checks[]');
  }
  const classified = classifySmokeChecks(smoke.checks);
  const fallbackGit = {
    branch: git?.branch || 'unknown',
    head: git?.head || postGate?.head || packageAudit?.build?.sourceCommit || 'unknown',
    dirty: Array.isArray(git?.dirty) ? git.dirty : collectDirty(postGate),
  };
  const effectiveGit = git || fallbackGit;
  const started = startedAt || new Date();
  const finished = finishedAt || started;
  const triage = firstAttemptTriage(postGate);

  const result = createResult({
    suiteId: 'native.sfu-smoke',
    scenarioId: 'MIC-ONLY',
    title: `SoundIsle Native SFU mic-only smoke — ${classified.functionalPass} functional PASS + ${classified.explicitSkip} explicit skip (system-sound capture NOT verified)`,
    tier: 'release',
    git: effectiveGit,
    environment: {
      evidenceKind: 'native SFU mic-only smoke (2 headless clients + local SFU + simulated mic)',
      rawSmokeOk: smoke.ok === true,
      rawCheckCount: smoke.checks.length,
      classified: {
        functionalPass: classified.functionalPass,
        functionalFail: classified.functionalFail,
        explicitSkip: classified.explicitSkip,
      },
      postGate: postGate ? {
        head: postGate.head ?? null,
        ok: postGate.ok === true,
        sfuSmoke: postGate.sfuSmoke ? {
          ok: postGate.sfuSmoke.ok === true,
          functionalPass: postGate.sfuSmoke.functionalPass ?? null,
          functionalTotal: postGate.sfuSmoke.functionalTotal ?? null,
          explicitSkip: postGate.sfuSmoke.explicitSkip ?? null,
          note: postGate.sfuSmoke.note ? sanitizeFreeText(postGate.sfuSmoke.note, { max: 300 }) : null,
        } : null,
        sfuSmokeFinal: postGate.sfuSmokeFinal ? {
          ok: postGate.sfuSmokeFinal.ok === true,
          checkCount: Array.isArray(postGate.sfuSmokeFinal.checks) ? postGate.sfuSmokeFinal.checks.length : null,
        } : null,
        portsFinal: postGate.portsFinal ?? null,
      } : null,
      firstAttemptTriage: triage,
    },
    scope: {
      evidenceLevels: ['real-native', 'local-sfu'],
      productionTouched: false,
      realListening: false,
      syntheticAudio: true,
      realMicrophone: false,
      realSpeaker: false,
      realBluetooth: false,
      realNetwork: false,
      humanTest: false,
      productionRoomTouched: false,
      faultInjection: [],
      notes: 'Two headless native clients joined a local loopback SFU; simulated microphone source enabled; viewer decoded 30 mic frames. system-sound capture/helper was intentionally skipped and is NOT verified. No real microphone/speaker/Bluetooth/USB, real system-sound capture, real network or production room.',
    },
    criteria: {
      rawEvidence: {
        smoke: { file: smokeFile ? artifactPathFor(smokeFile) : 'native-sfu-smoke-mic-only.json', ok: smoke.ok === true, checks: smoke.checks.length },
        cleanPostGate: postGate ? { head: postGate.head ?? null, ok: postGate.ok === true, sfuSmoke: postGate.sfuSmoke ?? null, sfuSmokeFinalOk: postGate.sfuSmokeFinal?.ok ?? null, portsFinal: postGate.portsFinal ?? null } : null,
      },
      expectedCounts: { functionalPass: expectedFunctionalPass, explicitSkip: expectedExplicitSkip },
      mappedCounts: { functionalPass: classified.functionalPass, functionalFail: classified.functionalFail, explicitSkip: classified.explicitSkip, totalAssertions: classified.entries.length },
      skipSemantics: 'A check whose name states "intentionally skipped" (raw ok:true) is emitted as status=skip, required:false. It is never counted as pass; finalizeResult adds unverified `assertion:<id>` and this adapter adds unverified `system-sound-capture`.',
      mapping: 'one assertion per raw smoke check. Functional checks: ok:true -> pass, otherwise fail (required:true). Intentional-skip check -> skip (required:false, unverified). Gate is eligible only when all required checks pass and no required check is skipped.',
      rawTimestampRecorded: false,
      firstAttemptTriage: triage,
      note: 'Derived from saved mic-only smoke JSON + clean-post-gate final rerun. The adapter did not rerun the smoke, start processes, bind ports or capture audio. System-sound capture is NOT verified.',
    },
    startedAt: started,
    unverified: smokeUnverified(),
    assertions: [],
    rounds: [],
    artifacts: [],
    package: packageAudit
      ? nativePackageFromAudit(packageAudit, { auditFile: packageAuditFile, verifyFile: null, soakSummary })
      : nativePackageFromSoak(soakSummary),
    gateRequired: true,
  });

  // ---- one assertion per raw smoke check -----------------------------------
  for (const entry of classified.entries) {
    let detail;
    if (entry.skip) {
      detail = `Raw check reports ok=${JSON.stringify(entry.rawOk)} but its name states the system-sound capture/helper was intentionally skipped; mapped to skip (required:false), never pass. Real system-sound capture is NOT verified.${entry.detail ? ` raw detail=${sanitizeFreeText(entry.detail, { max: 240 })}` : ''}`;
    } else if (entry.status === 'pass') {
      detail = `Raw functional smoke check ok:true${entry.detail ? `; detail=${sanitizeFreeText(entry.detail, { max: 300 })}` : ''}`;
    } else {
      detail = `Raw functional smoke check ok=${JSON.stringify(entry.rawOk)} -> fail${entry.detail ? `; detail=${sanitizeFreeText(entry.detail, { max: 300 })}` : ''}`;
    }
    recordAssertion(result, {
      id: `NATIVE-SFU-SMOKE-${padNumber(entry.index + 1, 3)}`,
      category: entry.skip ? 'explicit-skip' : 'smoke-functional',
      name: sanitizeFreeText(entry.name, { max: 300 }),
      status: entry.status,
      severity: entry.skip ? 'info' : 'blocker',
      required: !entry.skip,
      detail,
      roundId: null,
      evidence: [`${smokeFile ? artifactPathFor(smokeFile) : 'native-sfu-smoke-mic-only.json'}#checks.${entry.index}`],
    });
  }

  // ---- integrity: raw counts vs clean-post-gate final rerun ---------------
  const addFail = (id, name, detail) => recordAssertion(result, {
    id, category: 'integrity', name, status: 'fail', severity: 'blocker', required: true,
    detail: sanitizeFreeText(detail, { max: 1200 }), roundId: null,
    evidence: [smokeFile ? artifactPathFor(smokeFile) : 'native-sfu-smoke-mic-only.json', postGateFile ? artifactPathFor(postGateFile) : 'clean-post-gate-summary.json'],
  });
  if (smoke.ok !== true && classified.functionalFail === 0) {
    addFail('NATIVE-SFU-SMOKE-RAW-OK', 'Raw smoke top-level ok=true', `raw smoke ok=${JSON.stringify(smoke.ok)} but no functional check failed; raw failure cannot be upgraded to pass`);
  }
  if (expectedFunctionalPass !== undefined && expectedFunctionalPass !== null && classified.functionalPass !== expectedFunctionalPass) {
    addFail('NATIVE-SFU-SMOKE-COUNT-MISMATCH', 'Functional PASS count matches expected (3)', `expected functionalPass=${expectedFunctionalPass} but raw checks classify as ${classified.functionalPass} functional PASS (${classified.functionalFail} functional fail); counts were not rewritten`);
  }
  if (expectedExplicitSkip !== undefined && expectedExplicitSkip !== null && classified.explicitSkip !== expectedExplicitSkip) {
    addFail('NATIVE-SFU-SMOKE-SKIP-COUNT-MISMATCH', 'Explicit skip count matches expected (1)', `expected explicitSkip=${expectedExplicitSkip} but raw checks classify as ${classified.explicitSkip} explicit skip; skip is never counted as pass`);
  }
  const pg = postGate?.sfuSmoke;
  const pgFinal = postGate?.sfuSmokeFinal;
  if (postGate) {
    if (postGate.ok !== true || !pg || pg.ok !== true) {
      addFail('NATIVE-SFU-SMOKE-POST-GATE', 'Clean post-gate final smoke state is ok', `clean-post-gate ok=${JSON.stringify(postGate.ok)} sfuSmoke=${JSON.stringify(pg ?? null)}; final smoke evidence is not a clean pass`);
    }
    if (pg && (pg.functionalPass !== classified.functionalPass || pg.explicitSkip !== classified.explicitSkip || (pg.functionalTotal !== undefined && pg.functionalTotal !== classified.functionalPass + classified.functionalFail))) {
      addFail('NATIVE-SFU-SMOKE-MISMATCH', 'Clean post-gate functional/skip counts match raw smoke checks', `post-gate sfuSmoke functionalPass=${pg.functionalPass} functionalTotal=${pg.functionalTotal} explicitSkip=${pg.explicitSkip} but raw checks classify as functionalPass=${classified.functionalPass} functionalFail=${classified.functionalFail} explicitSkip=${classified.explicitSkip}`);
    }
    if (pgFinal) {
      if (pgFinal.ok !== true) addFail('NATIVE-SFU-SMOKE-FINAL-OK', 'Clean post-gate sfuSmokeFinal.ok is true', `sfuSmokeFinal.ok=${JSON.stringify(pgFinal.ok)}; final smoke rerun is not ok`);
      const finalChecks = Array.isArray(pgFinal.checks) ? pgFinal.checks : null;
      const rawEqual = finalChecks && finalChecks.length === smoke.checks.length && finalChecks.every((c, i) => c?.name === smoke.checks[i]?.name && c?.ok === smoke.checks[i]?.ok && (c?.detail ?? '') === (smoke.checks[i]?.detail ?? ''));
      if (!rawEqual) {
        addFail('NATIVE-SFU-SMOKE-FINAL-MISMATCH', 'Clean post-gate sfuSmokeFinal checks match saved raw smoke JSON', `sfuSmokeFinal.checks (${finalChecks ? finalChecks.length : 'absent'}) do not match native-sfu-smoke-mic-only.json checks (${smoke.checks.length}) in name/ok/detail; saved raw evidence and final rerun are inconsistent`);
      }
    }
    const portsFinal = postGate.portsFinal;
    const portsAfter = postGate.portsAfterEach?.native_sfu_smoke;
    const allFree = obj => obj && typeof obj === 'object' ? Object.values(obj).every(v => v === 'free') : true;
    if (!allFree(portsFinal) || !allFree(portsAfter)) {
      addFail('NATIVE-SFU-SMOKE-PORTS', 'Ports free after smoke (afterEach and final)', `portsAfterEach.native_sfu_smoke=${JSON.stringify(portsAfter ?? null)} portsFinal=${JSON.stringify(portsFinal ?? null)}; cleanup/ports are not clean`);
    }
  }
  if (effectiveGit.dirty && effectiveGit.dirty.length) {
    addFail('NATIVE-SFU-SMOKE-GIT-DIRTY', 'Native SFU smoke evidence git snapshot is clean', `effective git.dirty=${JSON.stringify(effectiveGit.dirty)}; clean-gate evidence must be bound to a clean tree`);
  }

  result.criteria = {
    ...result.criteria,
    assertionBreakdown: {
      total: result.assertions.length,
      functionalPass: classified.functionalPass,
      functionalFail: classified.functionalFail,
      explicitSkip: classified.explicitSkip,
      integrityAssertions: result.assertions.length - classified.entries.length,
    },
  };
  result.artifacts = buildSmokeArtifacts({
    smokeFile,
    smokeLogFile,
    postGateFile,
    packageAuditFile,
    soakSummaryFile,
  });
  return finalizeResult(result, { finishedAt: finished, cleanup: smokeCleanup(postGate) });
}

export function runSfuSmokeAdapter(args = {}) {
  const evidenceDir = cliValue(args, 'nativeEvidence') ? resolveFrom(REPO_ROOT, cliValue(args, 'nativeEvidence')) : DEFAULT_NATIVE_EVIDENCE;
  const smokeFile = resolveFrom(REPO_ROOT, cliValue(args, 'smoke') || path.join(evidenceDir, 'native-sfu-smoke-mic-only.json'));
  const smokeLogFile = resolveFrom(REPO_ROOT, cliValue(args, 'smokeLog') || path.join(evidenceDir, 'native-sfu-smoke-mic-only.log'));
  const postGateFile = resolveFrom(REPO_ROOT, cliValue(args, 'postGate') || path.join(evidenceDir, 'clean-post-gate-summary.json'));
  const packageAuditFile = resolveFrom(REPO_ROOT, cliValue(args, 'packageAudit') || path.join(evidenceDir, 'final-package-audit.json'));
  const soakSummaryFile = resolveFrom(REPO_ROOT, cliValue(args, 'soakSummary') || path.join(evidenceDir, 'native-soak-30m-summary.json'));
  if (!existsSync(smokeFile)) throw new Error(`mic-only smoke JSON missing: ${path.basename(smokeFile)}`);
  if (!existsSync(postGateFile)) throw new Error(`clean-post-gate summary missing: ${path.basename(postGateFile)}`);
  const smoke = readJsonFile(smokeFile);
  const postGate = readJsonFile(postGateFile);
  const packageAudit = existsSync(packageAuditFile) ? readJsonFile(packageAuditFile) : null;
  const soakSummary = existsSync(soakSummaryFile) ? readJsonFile(soakSummaryFile) : null;
  const explicitGit = ['nativeHead', 'nativeBranch', 'nativeDirty', 'head', 'branch', 'dirty'].some(k => args[k] !== undefined);
  const git = explicitGit ? gitSnapshotFromArgs(args, {
    prefix: 'native',
    fallback: { branch: 'unknown', head: postGate?.head || packageAudit?.build?.sourceCommit || 'unknown', dirty: collectDirty(postGate) },
  }) : null;
  const expectedFunctionalPass = cliValue(args, 'expectFunctionalPass') !== undefined ? Number(cliValue(args, 'expectFunctionalPass')) : DEFAULT_EXPECTED_COUNTS.functionalPass;
  const expectedExplicitSkip = cliValue(args, 'expectExplicitSkip') !== undefined ? Number(cliValue(args, 'expectExplicitSkip')) : DEFAULT_EXPECTED_COUNTS.explicitSkip;
  const startedArg = cliValue(args, 'startedAt');
  const finishedArg = cliValue(args, 'finishedAt');
  const result = buildSfuSmokeResult({
    smoke, smokeFile,
    smokeLogFile: existsSync(smokeLogFile) ? smokeLogFile : null,
    postGateFile, packageAuditFile: existsSync(packageAuditFile) ? packageAuditFile : null,
    soakSummaryFile: existsSync(soakSummaryFile) ? soakSummaryFile : null,
    postGate, packageAudit, soakSummary, git,
    expectedFunctionalPass, expectedExplicitSkip,
    startedAt: startedArg ? new Date(startedArg) : null,
    finishedAt: finishedArg ? new Date(finishedArg) : null,
  });
  return { result, written: finishAdapter(result, SFU_SMOKE_ENVELOPE, args, ADAPTER) };
}

if (isMain(import.meta.url)) runAdapterMain(ADAPTER, args => runSfuSmokeAdapter(args));
