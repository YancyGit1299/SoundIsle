#!/usr/bin/env node
// Accepted clean-gate unified results (created before the 2027-01-02 schema
// extension) -> final-gate unified envelopes, WITHOUT re-executing anything.
//
// Outputs (in tests/browser/results/final/envelopes by default):
//   web.node.json, web.e2e.json (aggregate of WEB-E2E-01..11),
//   web.mini.json, web.relay-poc.json, web.soak-30m.json,
//   web.interop-legacy.json
// Every assertion/status/required flag, the original git snapshot, criteria and
// summary counts are preserved from the source result. Zero-human fields,
// package info, gate.automatedPass/automatedStatus/humanListening and the
// unverified list are added via createResult/finalizeResult. Source artifacts
// are rewritten to repository-relative paths (sha256 verified) and the source
// result files themselves are added as artifacts. environment.derivedFrom and
// criteria.note state explicitly that assertions are copied from accepted
// clean-gate evidence and no rerun happened.
//
// Also accepts already-unified interop-5mix envelopes at
// tests/browser/results/final/interop-5mix-{2w3n,3w2n}.json: validates them and
// copies them as-is into final/envelopes (or normalizes a legacy schema result
// if validation fails for schema-extension reasons).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ENVELOPES_DIR, DEFAULT_FINAL_DIR, DEFAULT_NATIVE_EVIDENCE, REPO_ROOT, artifactPathFor, cliValue,
  createResult, dedupeUnverified, finishAdapter, isMain, makeArtifact,
  nativePackageFromAudit, privacyFindings, readJsonFile, resolveFrom, runAdapterMain,
  sanitizeFreeText, sha256File, sha256Text, toPosix, validateResult, webPackageFromAudit,
} from './lib.mjs';
import { DEFAULT_UNVERIFIED, recordAssertion, recordRound, finalizeResult, writeResult } from '../lib/result.mjs';

const ADAPTER = 'accepted-gate-to-result';
export const ACCEPTED_ENVELOPES = Object.freeze({
  node: 'web.node.json',
  e2e: 'web.e2e.json',
  mini: 'web.mini.json',
  relay: 'web.relay-poc.json',
  soak: 'web.soak-30m.json',
  interopLegacy: 'web.interop-legacy.json',
});
export const INTEROP_5MIX = Object.freeze([
  { name: 'interop-5mix-2w3n', file: 'interop-5mix-2w3n.json', expectedScenarioId: 'INTEROP-5MIX-2W3N' },
  { name: 'interop-5mix-3w2n', file: 'interop-5mix-3w2n.json', expectedScenarioId: 'INTEROP-5MIX-3W2N' },
]);
const REPO_SOURCE_DIRS = Object.freeze({
  node: { file: 'tests/browser/results/phase5/node-tests.json', dir: 'tests/browser/results/phase5' },
  e2e: { file: 'tests/browser/results/phase5/e2e', dir: 'tests/browser/results/phase5/e2e' },
  mini: { file: 'tests/browser/results/phase5/mini/WEB-SMOKE-MINI.json', dir: 'tests/browser/results/phase5/mini' },
  relay: { file: 'tests/browser/results/phase5/poc-clean/RELAY-POC.json', dir: 'tests/browser/results/phase5/poc-clean' },
  soak: { file: 'tests/browser/results/phase3/WEB-SOAK-30M.json', dir: 'tests/browser/results/phase3' },
  interopLegacy: { file: 'tests/browser/results/phase5/interop-clean/web-native-interop.json', dir: 'tests/browser/results/phase5/interop-clean' },
  e2eSummary: 'tests/browser/results/phase5/e2e/summary.json',
  miniSummary: 'tests/browser/results/phase5/mini/summary.json',
});

function relSourceDir(sourceFile, fallbackRel) {
  const rel = path.relative(REPO_ROOT, path.dirname(path.resolve(sourceFile)));
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return toPosix(rel);
  return fallbackRel;
}

function sourceCounts(source) {
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const a of source.assertions || []) if (a && counts[a.status] !== undefined) counts[a.status]++;
  return counts;
}

function srcSummaryMatches(source, counts, assertionsLength, roundsLength) {
  const s = source.summary || {};
  return s.assertionsTotal === assertionsLength && s.assertionsPassed === counts.pass
    && s.assertionsFailed === counts.fail && s.assertionsSkipped === counts.skip
    && (s.rounds === undefined || s.rounds === roundsLength);
}

function rewriteArtifacts(source, { sourceDir, sourceDirRel, verify = true }) {
  const out = [];
  const info = { total: 0, rewritten: 0, missing: 0, shaMismatches: 0, skippedUnsafe: 0 };
  for (const a of source.artifacts || []) {
    info.total++;
    if (!a || !a.path) { info.skippedUnsafe++; continue; }
    const normalized = toPosix(String(a.path));
    if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized) || normalized.split('/').includes('..')) { info.skippedUnsafe++; continue; }
    const repoRel = `${sourceDirRel}/${normalized}`;
    const abs = path.resolve(sourceDir, normalized);
    let sha = a.sha256 ? String(a.sha256) : undefined;
    if (existsSync(abs)) {
      const actual = sha256File(abs);
      if (sha && verify && actual !== sha) info.shaMismatches++;
      sha = actual;
      info.rewritten++;
      out.push({
        kind: String(a.kind || 'evidence'), path: repoRel,
        ...(sha ? { sha256: sha } : {}),
        ...(a.redacted !== undefined ? { redacted: !!a.redacted } : {}),
        ...(a.description ? { description: String(a.description) } : {}),
      });
    } else {
      info.missing++;
      out.push({
        kind: String(a.kind || 'evidence'), path: repoRel,
        ...(a.sha256 ? { sha256: String(a.sha256) } : {}),
        ...(a.redacted !== undefined ? { redacted: !!a.redacted } : {}),
        ...(a.description ? { description: `${a.description} [source-relative artifact path; file not present during wrap]` } : {}),
      });
    }
  }
  return { artifacts: out, info };
}

function sourceResultArtifact(file, { kind = 'source-result', description } = {}) {
  if (!file || !existsSync(file)) return null;
  return makeArtifact(file, { kind, description: description || 'Accepted clean-gate source result (untouched); assertions/rounds/artifacts in this envelope are copied from it.' }, { requireExists: false });
}

function commonDerivedFrom({ source, sourceFile, sourceSha, now }) {
  return {
    kind: 'accepted-clean-gate-evidence',
    rerun: false,
    sourceResult: sourceFile ? artifactPathFor(sourceFile) : null,
    sourceResultSha256: sourceSha || null,
    sourceSuiteId: source?.suiteId ?? null,
    sourceScenarioId: source?.scenarioId ?? null,
    sourceRunId: source?.runId ?? null,
    sourceTier: source?.tier ?? null,
    sourceStatus: source?.status ?? null,
    sourceGit: source?.git ? { branch: source.git.branch, head: source.git.head, dirty: Array.isArray(source.git.dirty) ? [...source.git.dirty] : null } : null,
    wrappedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    note: 'Assertions, criteria, rounds and artifacts are copied from accepted clean-gate evidence; no browser, SFU, native binary, soak or test was re-executed by this wrapper.',
  };
}

function wrapperIntegrity(result, source, { sourceLabel, counts, assertionsLength, roundsLength, expected }) {
  const addFail = (id, name, detail) => recordAssertion(result, {
    id, category: 'wrapper-integrity', name, status: 'fail', severity: 'blocker', required: true,
    detail: sanitizeFreeText(detail, { max: 1200 }), roundId: null, evidence: [sourceLabel],
  });
  if (!srcSummaryMatches(source, counts, assertionsLength, roundsLength)) {
    addFail('WRAP-SUMMARY-MISMATCH', 'Source summary counts match copied assertions/rounds', `source summary=${JSON.stringify(source.summary ?? null)} but copied assertions=${assertionsLength} (pass=${counts.pass}, fail=${counts.fail}, skip=${counts.skip}) rounds=${roundsLength}`);
  }
  if (expected) {
    if (expected.assertionsTotal !== undefined && assertionsLength !== expected.assertionsTotal) addFail('WRAP-EXPECTED-ASSERTIONS', 'Copied assertion count matches expected accepted clean-gate count', `expected=${expected.assertionsTotal} copied=${assertionsLength}`);
    if (expected.rounds !== undefined && roundsLength !== expected.rounds) addFail('WRAP-EXPECTED-ROUNDS', 'Copied round count matches expected accepted clean-gate count', `expected=${expected.rounds} copied=${roundsLength}`);
  }
  const requiredBad = (source.assertions || []).some(a => a?.required !== false && a?.status !== 'pass');
  if (source.status !== 'pass' && !requiredBad && !(source.assertions || []).some(a => a?.status === 'fail' || (a?.status === 'skip' && a?.required !== false))) {
    addFail('WRAP-SOURCE-STATUS', 'Non-pass source status is preserved as a failure', `source status=${JSON.stringify(source.status)} but source assertions contain no failing/required-skipped assertion; source cannot be upgraded to pass`);
  }
  if (source.gate && source.gate.eligible === false && source.status === 'pass' && !requiredBad) {
    addFail('WRAP-SOURCE-GATE', 'Source gate ineligibility is preserved', 'source result had status=pass but gate.eligible=false; wrapper must not upgrade it to an eligible automated pass');
  }
}

function compactRound(round, { roundId, sourceScenarioId = null }) {
  const clients = Array.isArray(round.clients) ? round.clients.map(c => ({ id: c.id, name: c.name, role: c.role })) : [];
  return {
    roundId,
    phase: round.phase ?? 'unknown',
    ...(round.startedAt ? { startedAt: round.startedAt } : {}),
    ...(round.finishedAt ? { finishedAt: round.finishedAt } : {}),
    impairment: round.impairment ?? null,
    clients,
    projection: 'compact',
    sourceRoundId: round.roundId ?? null,
    ...(sourceScenarioId ? { sourceScenarioId } : {}),
    note: 'Compact round projection preserves counts/client identities; full per-round measurements remain in the source result artifact (sha256-listed).',
  };
}

function fullRound(round, { roundId, sourceScenarioId = null }) {
  return { ...round, roundId, ...(sourceScenarioId ? { sourceScenarioId } : {}), projection: 'full' };
}

function assertionRecord(a, { idPrefix = '' } = {}) {
  if (!a || typeof a !== 'object') throw new Error('source assertion must be an object');
  const record = {
    id: idPrefix ? `${idPrefix}${a.id}` : String(a.id),
    category: a.category,
    name: a.name,
    status: a.status,
    severity: a.severity || 'blocker',
    required: a.required !== false,
    roundId: a.roundId ?? null,
  };
  if (a.expected !== undefined) record.expected = a.expected;
  if (a.actual !== undefined) record.actual = a.actual;
  if (a.detail !== undefined) record.detail = a.detail;
  if (a.evidence !== undefined) record.evidence = a.evidence;
  return record;
}

// Generic single-source wrapper. `source` is the pre-extension unified result
// JSON (read-only); `options` carries paths/package/git/tier/etc.
export function wrapAcceptedSource({
  source,
  sourceFile = null,
  sourceDir = null,
  sourceDirRel = null,
  sourceKind = 'accepted clean-gate evidence',
  packageInfo = null,
  suiteId = undefined,
  scenarioId = undefined,
  title = undefined,
  tier = 'release',
  idPrefix = '',
  fullRounds = false,
  now = new Date(),
  expected = undefined,
  cleanup = undefined,
  extraArtifacts = [],
  environmentExtra = {},
  criteriaExtra = {},
  gitOverride = null,
} = {}) {
  if (!source || typeof source !== 'object' || !Array.isArray(source.assertions)) {
    throw new Error(`${sourceKind}: source result must be an object with assertions[]`);
  }
  const file = sourceFile ? path.resolve(sourceFile) : null;
  const sourceSha = file && existsSync(file) ? sha256File(file) : null;
  const dir = sourceDir ? path.resolve(sourceDir) : (file ? path.dirname(file) : REPO_ROOT);
  const dirRel = sourceDirRel || (file ? relSourceDir(file, '.') : '.');
  const sourceLabel = file ? artifactPathFor(file) : 'source-result.json';
  const rawGit = source.git && source.git.head && source.git.branch
    ? { branch: source.git.branch, head: source.git.head, dirty: Array.isArray(source.git.dirty) ? [...source.git.dirty] : [] }
    : { branch: 'unknown', head: 'unknown', dirty: [] };
  const effectiveGit = gitOverride || rawGit;
  const started = source.startedAt ? new Date(source.startedAt) : now;
  const finished = source.finishedAt ? new Date(source.finishedAt) : started;
  const durationMs = Number.isFinite(source.durationMs) ? source.durationMs : Math.max(0, finished.getTime() - started.getTime());
  const derivedFrom = commonDerivedFrom({ source, sourceFile: file, sourceSha, now });
  const unverified = dedupeUnverified([...(Array.isArray(source.unverified) ? source.unverified : []), ...DEFAULT_UNVERIFIED]);

  const result = createResult({
    suiteId: suiteId || source.suiteId,
    scenarioId: scenarioId !== undefined ? scenarioId : (source.scenarioId || ''),
    title: title || source.title || `${source.suiteId || 'accepted'} result`,
    tier,
    git: effectiveGit,
    environment: {
      ...(source.environment && typeof source.environment === 'object' ? source.environment : {}),
      derivedFrom,
      ...environmentExtra,
    },
    scope: source.scope && typeof source.scope === 'object' ? {
      ...source.scope,
      humanTest: false,
      productionRoomTouched: false,
      productionTouched: false,
      realListening: false,
    } : undefined,
    criteria: {
      ...(source.criteria && typeof source.criteria === 'object' ? source.criteria : {}),
      sourceSummary: source.summary ? { ...source.summary } : null,
      sourceTier: source.tier ?? null,
      derivedFrom: {
        acceptedCleanGateEvidence: true,
        rerun: false,
        sourceResult: file ? artifactPathFor(file) : null,
        sourceResultSha256: sourceSha,
        sourceRunId: source.runId ?? null,
        sourceStartedAt: source.startedAt ?? null,
        sourceFinishedAt: source.finishedAt ?? null,
        wrappedAt: derivedFrom.wrappedAt,
      },
      note: 'Assertions, criteria, rounds and artifacts are copied from accepted clean-gate evidence and were NOT re-executed by this wrapper. Zero-human policy, package, gate.* and humanListening fields were added via createResult/finalizeResult; the original source git snapshot is preserved and the original tier is recorded as sourceTier.',
      roundsProjection: fullRounds ? 'full' : 'compact',
      assertionIdMapping: idPrefix ? `source assertion ids prefixed with "${idPrefix}"` : 'source assertion ids preserved verbatim',
      ...criteriaExtra,
    },
    startedAt: started,
    unverified,
    assertions: [],
    rounds: [],
    artifacts: [],
    package: packageInfo,
    gateRequired: true,
  });

  // ---- assertions (verbatim status/required/expected/actual/detail) --------
  for (const a of source.assertions) recordAssertion(result, assertionRecord(a, { idPrefix }));

  // ---- integrity before rounds/artifacts -----------------------------------
  const countsBeforeIntegrity = sourceCounts(source);
  const sourceAssertionLength = (source.assertions || []).length;
  const sourceRounds = Array.isArray(source.rounds) ? source.rounds : [];
  // Note: wrapperIntegrity may append failure assertions, so compare against copied counts now.
  const preIntegrityLength = result.assertions.length;
  wrapperIntegrity(result, source, {
    sourceLabel, counts: countsBeforeIntegrity, assertionsLength: sourceAssertionLength,
    roundsLength: sourceRounds.length, expected,
  });
  const integrityAdded = result.assertions.length - preIntegrityLength;

  // ---- rounds --------------------------------------------------------------
  for (const [i, round] of sourceRounds.entries()) {
    const rid = round?.roundId ?? `R${String(i + 1).padStart(2, '0')}`;
    const rec = fullRounds ? fullRound(round, { roundId: rid }) : compactRound(round, { roundId: rid });
    recordRound(result, rec);
  }

  // ---- artifacts: source artifacts rewritten repo-relative + source result --
  const rewritten = rewriteArtifacts(source, { sourceDir: dir, sourceDirRel: dirRel });
  result.artifacts = [
    ...rewritten.artifacts,
    ...(sourceResultArtifact(file) ? [sourceResultArtifact(file)] : []),
    ...extraArtifacts.filter(Boolean),
  ];
  result.criteria = {
    ...result.criteria,
    artifactVerification: { ...rewritten.info, sourceResultAdded: Boolean(file && existsSync(file)) },
    assertionCounts: {
      sourceAssertionsCopied: sourceAssertionLength,
      wrapperIntegrityAssertions: integrityAdded,
      totalEnvelopeAssertions: result.assertions.length,
    },
  };
  if (source.triage) result.criteria.sourceTriage = JSON.parse(JSON.stringify(source.triage));
  return finalizeResult(result, {
    finishedAt: finished,
    durationMs,
    ...(cleanup !== undefined ? { cleanup } : {}),
    ...(source.triage ? { triage: source.triage } : {}),
  });
}

// ---- Aggregate web.e2e envelope (all 11 scenario results) --------------------
export function buildE2EAggregate({
  scenarioResults,
  summary = null,
  e2eDir = null,
  e2eDirRel = 'tests/browser/results/phase5/e2e',
  summaryFile = null,
  packageInfo = null,
  fullRounds = false,
  now = new Date(),
  expected = { assertionsTotal: 616, rounds: 57, exports: 286 },
} = {}) {
  if (!Array.isArray(scenarioResults) || !scenarioResults.length) throw new Error('E2E aggregate requires scenario results');
  const ordered = [...scenarioResults].sort((a, b) => String(a.source.scenarioId || '').localeCompare(String(b.source.scenarioId || '')));
  const dirRel = e2eDirRel;
  const startedTimes = ordered.map(x => Date.parse(x.source.startedAt)).filter(Number.isFinite);
  const finishedTimes = ordered.map(x => Date.parse(x.source.finishedAt)).filter(Number.isFinite);
  const started = startedTimes.length ? new Date(Math.min(...startedTimes)) : now;
  const finished = finishedTimes.length ? new Date(Math.max(...finishedTimes)) : started;
  const summaryGit = summary ? {
    branch: summary.workspaceBranch || 'unknown',
    head: summary.workspaceHead || 'unknown',
    dirty: Array.isArray(summary.workspaceDirty) ? [...summary.workspaceDirty] : [],
  } : {
    branch: ordered[0]?.source.git?.branch || 'unknown',
    head: ordered[0]?.source.git?.head || 'unknown',
    dirty: ordered[0]?.source.git?.dirty || [],
  };
  const perScenario = ordered.map(({ source, file, sha }) => {
    const counts = sourceCounts(source);
    return {
      scenarioId: source.scenarioId,
      title: source.title,
      status: source.status,
      exitCode: source.gate?.eligible === true && source.status === 'pass' ? 0 : null,
      file: file ? artifactPathFor(file) : null,
      sha256: sha || null,
      runId: source.runId ?? null,
      tier: source.tier ?? null,
      git: source.git ? { branch: source.git.branch, head: source.git.head, dirty: source.git.dirty || [] } : null,
      assertions: { total: (source.assertions || []).length, passed: counts.pass, failed: counts.fail, skipped: counts.skip },
      rounds: (source.rounds || []).length,
      exports: (source.artifacts || []).filter(a => a?.kind === 'diagnostics').length,
      durationMs: source.durationMs ?? null,
      startedAt: source.startedAt ?? null,
      finishedAt: source.finishedAt ?? null,
    };
  });
  const totalAssertions = perScenario.reduce((n, s) => n + s.assertions.total, 0);
  const totalPassed = perScenario.reduce((n, s) => n + s.assertions.passed, 0);
  const totalFailed = perScenario.reduce((n, s) => n + s.assertions.failed, 0);
  const totalSkipped = perScenario.reduce((n, s) => n + s.assertions.skipped, 0);
  const totalRounds = perScenario.reduce((n, s) => n + s.rounds, 0);
  const totalExports = perScenario.reduce((n, s) => n + s.exports, 0);
  const allScenarioFiles = ordered.map(x => x.file).filter(Boolean);
  const derivedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  const first = ordered[0]?.source || {};
  const commonEnv = {
    node: first.environment?.node ?? null,
    platform: first.environment?.platform ?? null,
    chromeVersion: first.environment?.chromeVersion ?? null,
    webPackage: first.environment?.webPackage ?? null,
    topology: first.environment?.topology ?? null,
    stimulusNote: first.environment?.stimulusNote ? sanitizeFreeText(first.environment.stimulusNote, { max: 500 }) : null,
  };

  const result = createResult({
    suiteId: 'web.e2e',
    scenarioId: 'ALL-11',
    title: `SoundIsle Web E2E — ${perScenario.length} accepted clean-gate scenarios aggregate (${totalPassed}/${totalAssertions} assertions, ${totalRounds} rounds, ${totalExports} diagnostics exports; no rerun)`,
    tier: 'release',
    git: summaryGit,
    environment: {
      kind: 'accepted-clean-gate-aggregate',
      sourceDir: dirRel,
      aggregateSummary: summary ? {
        kind: summary.kind ?? null, generatedAt: summary.generatedAt ?? null,
        workspaceBranch: summary.workspaceBranch ?? null, workspaceHead: summary.workspaceHead ?? null,
        workspaceDirty: summary.workspaceDirty ?? null, totals: summary.totals ?? null,
        skipped: summary.skipped ?? null, aggregator: summary.aggregator ?? null,
      } : null,
      perScenario,
      aggregates: {
        scenarios: perScenario.length,
        scenariosPassed: perScenario.filter(s => s.status === 'pass').length,
        scenariosFailed: perScenario.filter(s => s.status === 'fail' || s.status === 'error').length,
        assertionsTotal: totalAssertions, assertionsPassed: totalPassed,
        assertionsFailed: totalFailed, assertionsSkipped: totalSkipped,
        rounds: totalRounds, exports: totalExports,
        clients: new Set(ordered.flatMap(({ source }) => (source.rounds || []).flatMap(r => (r.clients || []).map(c => c.id)))).size,
      },
      commonEnvironment: commonEnv,
      derivedFrom: {
        kind: 'accepted-clean-gate-aggregate',
        rerun: false,
        sourceDir: dirRel,
        sourceSummary: summaryFile ? artifactPathFor(summaryFile) : null,
        sourceSummarySha256: summaryFile && existsSync(summaryFile) ? sha256File(summaryFile) : null,
        scenarioResults: perScenario.map(s => ({ scenarioId: s.scenarioId, file: s.file, sha256: s.sha256, head: s.git?.head ?? null, dirty: s.git?.dirty ?? [] })),
        wrappedAt: derivedAt,
        note: 'Assertions and rounds are copied from the 11 accepted clean-gate scenario results; no scenario was re-run. The aggregate source summary.json records workspaceHead with dirty=[]; each scenario keeps its own original git head.',
      },
    },
    scope: {
      evidenceLevels: ['real-browser', 'local-sfu', 'synthetic-audio', 'fault-injection'],
      productionTouched: false,
      realListening: false,
      syntheticAudio: true,
      realMicrophone: false,
      realSpeaker: false,
      realBluetooth: false,
      realNetwork: false,
      humanTest: false,
      productionRoomTouched: false,
      faultInjection: ['accepted clean-gate scenarios include synthetic WAV/fake-device and API-level fault injection (e.g. sink/setSinkId, autoplay, track, relay impairment); per-scenario fault details remain in source criteria/artifacts'],
      notes: 'Accepted Phase 2 clean-gate E2E evidence: local loopback SFU + 5 isolated headless Chrome clients + synthetic audio. No real devices, WAN, production room or human listening; local-only and human listening unverified.',
    },
    criteria: {
      aggregate: {
        scenarios: perScenario.length,
        pass: perScenario.filter(s => s.status === 'pass').length,
        fail: perScenario.filter(s => s.status === 'fail').length,
        error: perScenario.filter(s => s.status === 'error').length,
        blocked: perScenario.filter(s => s.status === 'blocked').length,
        assertionsTotal: totalAssertions, assertionsPassed: totalPassed,
        assertionsFailed: totalFailed, assertionsSkipped: totalSkipped,
        rounds: totalRounds, exports: totalExports,
        expectedFromAcceptedGate: expected,
      },
      perScenario: perScenario.map(s => ({ scenarioId: s.scenarioId, status: s.status, assertions: `${s.assertions.passed}/${s.assertions.total}`, rounds: s.rounds, exports: s.exports, head: s.git?.head ?? null, dirty: s.git?.dirty ?? [] })),
      sourceTier: 'release',
      derivedFrom: {
        acceptedCleanGateEvidence: true, rerun: false,
        sourceDir: dirRel,
        sourceSummary: summaryFile ? artifactPathFor(summaryFile) : null,
        sourceSummarySha256: summaryFile && existsSync(summaryFile) ? sha256File(summaryFile) : null,
        scenarioResults: perScenario.map(s => s.file),
        wrappedAt: derivedAt,
      },
      note: 'Aggregate envelope: all scenario assertions are copied from accepted clean-gate results (WEB-E2E-01..11) and were NOT re-executed. Assertion ids are prefixed with "<scenarioId>:" because source ids repeat across scenarios/rounds; source ids remain in the source result artifacts. Rounds are compact projections (roundId "<scenarioId>:<sourceRoundId>", phase, timestamps, impairment, client id/name/role) unless --full-rounds is used; full per-round measurements remain in the source result artifacts.',
      roundsProjection: fullRounds ? 'full' : 'compact',
      assertionIdMapping: 'source assertion ids prefixed with "<scenarioId>:" in the aggregate',
      artifactVerification: { total: 0, rewritten: 0, missing: 0, shaMismatches: 0, skippedUnsafe: 0, sourceResultAdded: false },
    },
    startedAt: started,
    unverified: dedupeUnverified([
      ...ordered.flatMap(({ source }) => Array.isArray(source.unverified) ? source.unverified : []),
      ...DEFAULT_UNVERIFIED,
    ]),
    assertions: [],
    rounds: [],
    artifacts: [],
    package: packageInfo,
    gateRequired: true,
  });

  // assertions + rounds per scenario
  for (const { source } of ordered) {
    const scenarioId = source.scenarioId;
    for (const a of source.assertions || []) {
      recordAssertion(result, assertionRecord(a, { idPrefix: `${scenarioId}:` }));
    }
    for (const [i, round] of (source.rounds || []).entries()) {
      const rid = `${scenarioId}:${round?.roundId ?? 'R' + String(i + 1).padStart(2, '0')}`;
      const rec = fullRounds
        ? fullRound(round, { roundId: rid, sourceScenarioId: scenarioId })
        : compactRound(round, { roundId: rid, sourceScenarioId: scenarioId });
      recordRound(result, rec);
    }
  }

  // integrity: source summary totals vs copied
  const addFail = (id, name, detail) => recordAssertion(result, {
    id, category: 'wrapper-integrity', name, status: 'fail', severity: 'blocker', required: true,
    detail: sanitizeFreeText(detail, { max: 1200 }), roundId: null, evidence: [summaryFile ? artifactPathFor(summaryFile) : 'tests/browser/results/phase5/e2e/summary.json'],
  });
  if (summary?.totals) {
    const t = summary.totals;
    if (t.scenarios !== perScenario.length || t.assertionsTotal !== totalAssertions || t.assertionsPassed !== totalPassed || t.assertionsFailed !== totalFailed) {
      addFail('WEB-E2E-SUMMARY-MISMATCH', 'Scenario result totals match aggregate summary.json totals', `summary.totals=${JSON.stringify(t)} but scenario results aggregate to scenarios=${perScenario.length} assertionsTotal=${totalAssertions} passed=${totalPassed} failed=${totalFailed}`);
    }
    if ((t.fail || 0) > 0 || (t.error || 0) > 0 || (t.blocked || 0) > 0) {
      addFail('WEB-E2E-SUMMARY-NONPASS', 'Aggregate summary reports no failing/errored scenarios', `summary.totals fail=${t.fail} error=${t.error} blocked=${t.blocked}; aggregate cannot pass`);
    }
  } else {
    addFail('WEB-E2E-SUMMARY-MISSING', 'Aggregate summary.json is present', 'E2E summary.json was not supplied; aggregate cannot bind workspace head/totals');
  }
  for (const { source } of ordered) {
    const scenarioId = source.scenarioId;
    const nonPass = source.status !== 'pass';
    const anyBad = (source.assertions || []).some(a => a.status === 'fail' || (a.status === 'skip' && a.required !== false));
    if (nonPass && !anyBad) {
      addFail(`WEB-E2E-SCENARIO-STATUS-${scenarioId}`, `Scenario ${scenarioId} non-pass status is preserved`, `source scenario status=${JSON.stringify(source.status)} but its assertions contain no failing/required-skipped assertion; aggregate cannot upgrade it to pass`);
    }
    if (source.gate && source.gate.eligible === false && source.status === 'pass' && !anyBad) {
      addFail(`WEB-E2E-SCENARIO-GATE-${scenarioId}`, `Scenario ${scenarioId} source gate ineligibility is preserved`, 'source scenario had status=pass but gate.eligible=false; aggregate cannot upgrade it');
    }
  }
  if (expected) {
    if (expected.assertionsTotal !== undefined && totalAssertions !== expected.assertionsTotal) addFail('WEB-E2E-EXPECTED-ASSERTIONS', 'Aggregate assertion count matches accepted clean-gate total', `expected=${expected.assertionsTotal} copied=${totalAssertions}`);
    if (expected.rounds !== undefined && totalRounds !== expected.rounds) addFail('WEB-E2E-EXPECTED-ROUNDS', 'Aggregate round count matches accepted clean-gate total', `expected=${expected.rounds} copied=${totalRounds}`);
    if (expected.exports !== undefined && totalExports !== expected.exports) addFail('WEB-E2E-EXPECTED-EXPORTS', 'Aggregate diagnostics export artifact count matches accepted clean-gate total', `expected=${expected.exports} copied=${totalExports}`);
  }
  if (summaryGit.dirty && summaryGit.dirty.length) {
    addFail('WEB-E2E-GIT-DIRTY', 'E2E aggregate summary workspace git snapshot is clean', `workspaceDirty=${JSON.stringify(summaryGit.dirty)}; accepted clean-gate evidence must be bound to a clean workspace`);
  }

  // artifacts: per-scenario diagnostics rewritten + source result files + summary
  const aggregateInfo = { total: 0, rewritten: 0, missing: 0, shaMismatches: 0, skippedUnsafe: 0, sourceResultsAdded: 0 };
  const artifacts = [];
  const dir = e2eDir ? path.resolve(e2eDir) : path.dirname(path.resolve(allScenarioFiles[0] || '.'));
  for (const { source, file } of ordered) {
    const rewritten = rewriteArtifacts(source, { sourceDir: dir, sourceDirRel: dirRel });
    artifacts.push(...rewritten.artifacts);
    for (const k of Object.keys(aggregateInfo)) if (k in rewritten.info) aggregateInfo[k] += rewritten.info[k];
    const srcArt = sourceResultArtifact(file, { kind: 'source-result', description: `Accepted clean-gate scenario result ${source.scenarioId} (untouched); source assertions/rounds/diagnostics copied into this aggregate.` });
    if (srcArt) { artifacts.push(srcArt); aggregateInfo.sourceResultsAdded++; }
  }
  if (summaryFile && existsSync(summaryFile)) {
    artifacts.push(makeArtifact(summaryFile, { kind: 'e2e-aggregate-summary', description: 'Accepted Phase 2 E2E aggregate summary (11/11 scenarios, 616/616 assertions, workspace head a88d7ad, dirty=[]).' }, { requireExists: false }));
    aggregateInfo.summaryAdded = true;
  }
  result.artifacts = artifacts.filter(Boolean);
  result.criteria.artifactVerification = aggregateInfo;

  // cleanup summary derived from per-scenario cleanup blocks
  const cleanups = ordered.map(({ source }) => ({
    scenarioId: source.scenarioId,
    present: Boolean(source.cleanup),
    portsFree: source.cleanup?.portsFree ?? null,
    chromeClosed: source.cleanup?.chromeClosed ?? null,
    sfuStopped: source.cleanup?.sfuStopped ?? null,
    tempDirsRemoved: source.cleanup?.tempDirsRemoved ?? null,
  }));
  const allTrue = key => cleanups.length > 0 && cleanups.every(c => c[key] === true);
  const cleanup = {
    perScenario: cleanups,
    allScenariosHaveCleanup: cleanups.every(c => c.present),
    allPortsFree: allTrue('portsFree'),
    allChromeClosed: allTrue('chromeClosed'),
    allSfuStopped: allTrue('sfuStopped'),
    allTempDirsRemoved: allTrue('tempDirsRemoved'),
    note: 'Aggregate cleanup flags projected from each source scenario cleanup block; full cleanup details remain in the source result artifacts. The wrapper started no processes.',
  };
  return finalizeResult(result, {
    finishedAt: finished,
    durationMs: Math.max(0, finished.getTime() - started.getTime()),
    cleanup,
  });
}

// ---- per-source envelope builders -------------------------------------------
export function buildNodeEnvelope({ source, sourceFile, packageInfo, now = new Date(), fullRounds = false } = {}) {
  return wrapAcceptedSource({
    source, sourceFile, sourceDir: sourceFile ? path.dirname(sourceFile) : null,
    sourceDirRel: REPO_SOURCE_DIRS.node.dir,
    sourceKind: 'accepted node-tests', packageInfo, fullRounds, now,
    expected: { assertionsTotal: 100, rounds: 0 },
    cleanup: { recorded: false, note: 'Accepted node-tests.json has no cleanup block; it is a pure Node regression run. The wrapper started no processes, ports, browsers or devices.' },
  });
}

export function buildMiniEnvelope({ source, sourceFile, miniSummaryFile = null, packageInfo, now = new Date(), fullRounds = false } = {}) {
  const extras = [];
  if (miniSummaryFile && existsSync(miniSummaryFile)) extras.push(sourceResultArtifact(miniSummaryFile, { kind: 'mini-summary', description: 'Accepted mini aggregate summary (1/1 scenario, 123/123 assertions); source workspace dirty recorded there, result-level git snapshot is dirty=[].' }));
  return wrapAcceptedSource({
    source, sourceFile, sourceDir: sourceFile ? path.dirname(sourceFile) : null,
    sourceDirRel: REPO_SOURCE_DIRS.mini.dir,
    sourceKind: 'accepted mini', packageInfo, fullRounds, now,
    expected: { assertionsTotal: 123, rounds: 16 },
    extraArtifacts: extras,
    cleanup: source.cleanup,
  });
}

export function buildRelayPocEnvelope({ source, sourceFile, packageInfo, now = new Date(), fullRounds = false } = {}) {
  return wrapAcceptedSource({
    source, sourceFile, sourceDir: sourceFile ? path.dirname(sourceFile) : null,
    sourceDirRel: REPO_SOURCE_DIRS.relay.dir,
    sourceKind: 'accepted relay PoC', packageInfo, fullRounds, now,
    expected: { assertionsTotal: 14, rounds: 0 },
    cleanup: source.cleanup,
  });
}

export function buildSoakEnvelope({ source, sourceFile, packageInfo, now = new Date(), fullRounds = false } = {}) {
  return wrapAcceptedSource({
    source, sourceFile, sourceDir: sourceFile ? path.dirname(sourceFile) : null,
    sourceDirRel: REPO_SOURCE_DIRS.soak.dir,
    sourceKind: 'accepted 30m web soak', packageInfo, fullRounds, now,
    expected: { assertionsTotal: 379, rounds: 63 },
    cleanup: source.cleanup,
  });
}

function interopPackage(webPackage, { source, nativeAudit, nativeAuditFile, nativeVerifyFile, nativeSoak }) {
  if (!webPackage) return null;
  const pkg = { ...webPackage };
  if (nativeAudit) {
    pkg.native = nativePackageFromAudit(nativeAudit, { auditFile: nativeAuditFile, verifyFile: nativeVerifyFile, soakSummary: nativeSoak });
  } else if (source?.environment?.native) {
    const n = source.environment.native;
    pkg.native = {
      ecosystem: 'native',
      name: 'SoundIsle native (from source environment)',
      version: n.packageVersion ?? null,
      buildInfo: n.buildInfo ? { version: n.buildInfo.version ?? null, builtAtUtc: n.buildInfo.builtAtUtc ?? null, sourceCommit: n.buildInfo.sourceCommit ?? null, sourceTrackedDirty: n.buildInfo.sourceTrackedDirty ?? null, sourceTreeSha256: n.buildInfo.sourceTreeSha256 ?? null } : null,
      soundCore: n.soundCore ? { bytes: n.soundCore.bytes ?? null, sha256: n.soundCore.sha256 ?? null } : null,
      note: 'Native candidate info projected from the accepted interop source environment.',
    };
  }
  return pkg;
}

export function buildInteropLegacyEnvelope({ source, sourceFile, packageInfo, now = new Date(), fullRounds = false } = {}) {
  return wrapAcceptedSource({
    source, sourceFile, sourceDir: sourceFile ? path.dirname(sourceFile) : null,
    sourceDirRel: REPO_SOURCE_DIRS.interopLegacy.dir,
    sourceKind: 'accepted interop legacy', packageInfo, fullRounds, now,
    expected: { assertionsTotal: 34, rounds: 5 },
    cleanup: source.cleanup,
    criteriaExtra: { note: 'Assertions, criteria, rounds and artifacts are copied from accepted clean-gate web<->native interop evidence (1 native --simulate + 2 headless Chrome, local SFU) and were NOT re-executed by this wrapper. Zero-human policy, package, gate.* and humanListening fields were added via createResult/finalizeResult; the original source git snapshot is preserved and the original tier is recorded as sourceTier.' },
  });
}

// ---- interop-5mix envelope sync --------------------------------------------
function copyOrNormalizeInterop({ finalDir, envelopesDir, spec, packageInfo, now }) {
  const sourceFinal = path.join(finalDir, spec.file);
  const target = path.join(envelopesDir, spec.file);
  if (!existsSync(sourceFinal)) {
    return { name: spec.name, file: spec.file, present: false, written: false, reason: 'final interop-5mix result not present at baseline' };
  }
  const raw = readJsonFile(sourceFinal);
  let validated = false;
  let validationError = null;
  try { validateResult(raw); validated = true; } catch (e) { validationError = e.message; }
  if (validated) {
    const findings = privacyFindings(raw);
    if (findings.length) throw new Error(`${spec.file} privacy check failed: ${findings.slice(0, 6).map(f => `${f.path}(${f.kind})`).join(', ')}`);
    mkdirSync(envelopesDir, { recursive: true });
    const bytes = readFileSync(sourceFinal);
    writeFileSync(target, bytes);
    return { name: spec.name, file: spec.file, present: true, written: true, mode: 'copied-as-is', sha256: sha256File(target), suiteId: raw.suiteId, scenarioId: raw.scenarioId, status: raw.status, assertionsTotal: raw.summary?.assertionsTotal ?? null };
  }
  // Legacy pre-extension source: normalize generically without losing data.
  if (raw && Array.isArray(raw.assertions)) {
    const result = wrapAcceptedSource({
      source: raw, sourceFile: sourceFinal, sourceDir: finalDir, sourceDirRel: relSourceDir(sourceFinal, 'tests/browser/results/final'),
      sourceKind: 'interop-5mix legacy fallback', packageInfo, now,
      suiteId: raw.suiteId || 'interop.web-native', scenarioId: raw.scenarioId || spec.expectedScenarioId,
      title: raw.title || spec.expectedScenarioId, tier: 'release',
    });
    const written = writeEnvelopeCompat(result, target);
    return { name: spec.name, file: spec.file, present: true, written: true, mode: 'normalized-from-legacy', sha256: written.sha256, suiteId: result.suiteId, scenarioId: result.scenarioId, status: result.status, assertionsTotal: result.summary.assertionsTotal };
  }
  throw new Error(`${spec.file} exists but is neither a valid unified envelope (${validationError}) nor a legacy result with assertions[]`);
}

function writeEnvelopeCompat(result, target) {
  validateResult(result);
  const findings = privacyFindings(result);
  if (findings.length) throw new Error(`privacy check failed: ${JSON.stringify(findings.slice(0, 6))}`);
  mkdirSync(path.dirname(target), { recursive: true });
  return writeResult(result, target);
}

// ---- top-level runner -------------------------------------------------------
export function buildAcceptedEnvelopes(args = {}) {
  const outDir = cliValue(args, 'outDir') ? resolveFrom(REPO_ROOT, cliValue(args, 'outDir')) : DEFAULT_ENVELOPES_DIR;
  const finalDir = cliValue(args, 'finalDir') ? resolveFrom(REPO_ROOT, cliValue(args, 'finalDir')) : path.dirname(outDir);
  const now = cliValue(args, 'now') ? new Date(cliValue(args, 'now')) : new Date();
  const fullRounds = args.fullRounds === true;
  const webAuditFile = resolveFrom(REPO_ROOT, cliValue(args, 'webPackageAudit') || 'tests/browser/results/phase5/web-package-audit.json');
  if (!existsSync(webAuditFile)) throw new Error(`web package audit missing: ${path.basename(webAuditFile)}`);
  const webAudit = readJsonFile(webAuditFile);
  const webPkg = webPackageFromAudit(webAudit, { auditFile: webAuditFile });

  // native package info for interop legacy (optional if native audit absent)
  const evidenceDir = cliValue(args, 'nativeEvidence') ? resolveFrom(REPO_ROOT, cliValue(args, 'nativeEvidence')) : DEFAULT_NATIVE_EVIDENCE;
  const nativeAuditFile = resolveFrom(REPO_ROOT, cliValue(args, 'nativePackageAudit') || path.join(evidenceDir, 'final-package-audit.json'));
  const nativeVerifyFile = resolveFrom(REPO_ROOT, cliValue(args, 'nativeVerify') || path.join(evidenceDir, 'final-package-verify.json'));
  const nativeSoakFile = resolveFrom(REPO_ROOT, cliValue(args, 'nativeSoakSummary') || path.join(evidenceDir, 'native-soak-30m-summary.json'));
  const nativeAudit = existsSync(nativeAuditFile) ? readJsonFile(nativeAuditFile) : null;
  const nativeVerify = existsSync(nativeVerifyFile) ? readJsonFile(nativeVerifyFile) : null;
  const nativeSoak = existsSync(nativeSoakFile) ? readJsonFile(nativeSoakFile) : null;

  const paths = {
    node: resolveFrom(REPO_ROOT, cliValue(args, 'node') || REPO_SOURCE_DIRS.node.file),
    e2eDir: resolveFrom(REPO_ROOT, cliValue(args, 'e2eDir') || REPO_SOURCE_DIRS.e2e.file),
    e2eSummary: resolveFrom(REPO_ROOT, cliValue(args, 'e2eSummary') || REPO_SOURCE_DIRS.e2eSummary),
    mini: resolveFrom(REPO_ROOT, cliValue(args, 'mini') || REPO_SOURCE_DIRS.mini.file),
    miniSummary: resolveFrom(REPO_ROOT, cliValue(args, 'miniSummary') || REPO_SOURCE_DIRS.miniSummary),
    relay: resolveFrom(REPO_ROOT, cliValue(args, 'relayPoc') || REPO_SOURCE_DIRS.relay.file),
    soak: resolveFrom(REPO_ROOT, cliValue(args, 'soak') || REPO_SOURCE_DIRS.soak.file),
    interopLegacy: resolveFrom(REPO_ROOT, cliValue(args, 'interopLegacy') || REPO_SOURCE_DIRS.interopLegacy.file),
    interop2w3n: cliValue(args, 'interop5mix2w3n') ? resolveFrom(REPO_ROOT, cliValue(args, 'interop5mix2w3n')) : path.join(finalDir, 'interop-5mix-2w3n.json'),
    interop3w2n: cliValue(args, 'interop5mix3w2n') ? resolveFrom(REPO_ROOT, cliValue(args, 'interop5mix3w2n')) : path.join(finalDir, 'interop-5mix-3w2n.json'),
  };

  const outputs = [];
  const warnings = [];
  const skipped = [];
  const writeOne = (name, result) => {
    const written = finishAdapter(result, name, { ...args, outDir }, ADAPTER);
    outputs.push({ name, status: result.status, suiteId: result.suiteId, scenarioId: result.scenarioId ?? null, assertionsTotal: result.summary.assertionsTotal, assertionsPassed: result.summary.assertionsPassed, gateEligible: result.gate.eligible, sha256: written.sha256, bytes: written.bytes });
    return written;
  };

  // node
  if (existsSync(paths.node)) {
    const src = readJsonFile(paths.node);
    writeOne(ACCEPTED_ENVELOPES.node, buildNodeEnvelope({ source: src, sourceFile: paths.node, packageInfo: webPkg, now, fullRounds }));
  } else { skipped.push({ envelope: ACCEPTED_ENVELOPES.node, reason: 'source result missing' }); warnings.push(`node source missing: ${artifactPathFor(paths.node)}`); }

  // e2e aggregate
  const e2eFiles = [];
  if (existsSync(paths.e2eDir)) {
    for (const f of readdirSyncSafe(paths.e2eDir).filter(f => /^WEB-E2E-\d+\.json$/.test(f)).sort()) e2eFiles.push(path.join(paths.e2eDir, f));
  }
  if (e2eFiles.length && existsSync(paths.e2eSummary)) {
    const summary = readJsonFile(paths.e2eSummary);
    const scenarioResults = e2eFiles.map(file => {
      const raw = readFileSync(file);
      return { source: JSON.parse(raw.toString('utf8')), file, sha: sha256Text(raw.toString('utf8')) };
    });
    const result = buildE2EAggregate({
      scenarioResults, summary, e2eDir: paths.e2eDir, e2eDirRel: REPO_SOURCE_DIRS.e2e.dir,
      summaryFile: paths.e2eSummary, packageInfo: webPkg, fullRounds, now,
    });
    writeOne(ACCEPTED_ENVELOPES.e2e, result);
  } else { skipped.push({ envelope: ACCEPTED_ENVELOPES.e2e, reason: 'e2e scenario results or summary.json missing' }); warnings.push('e2e source results/summary missing'); }

  // mini
  if (existsSync(paths.mini)) {
    const src = readJsonFile(paths.mini);
    writeOne(ACCEPTED_ENVELOPES.mini, buildMiniEnvelope({ source: src, sourceFile: paths.mini, miniSummaryFile: existsSync(paths.miniSummary) ? paths.miniSummary : null, packageInfo: webPkg, now, fullRounds }));
  } else { skipped.push({ envelope: ACCEPTED_ENVELOPES.mini, reason: 'source result missing' }); warnings.push('mini source missing'); }

  // relay PoC
  if (existsSync(paths.relay)) {
    const src = readJsonFile(paths.relay);
    writeOne(ACCEPTED_ENVELOPES.relay, buildRelayPocEnvelope({ source: src, sourceFile: paths.relay, packageInfo: webPkg, now, fullRounds }));
  } else { skipped.push({ envelope: ACCEPTED_ENVELOPES.relay, reason: 'source result missing' }); warnings.push('relay PoC source missing'); }

  // 30m web soak
  if (existsSync(paths.soak)) {
    const src = readJsonFile(paths.soak);
    writeOne(ACCEPTED_ENVELOPES.soak, buildSoakEnvelope({ source: src, sourceFile: paths.soak, packageInfo: webPkg, now, fullRounds }));
  } else { skipped.push({ envelope: ACCEPTED_ENVELOPES.soak, reason: 'source result missing' }); warnings.push('web soak source missing'); }

  // interop legacy
  if (existsSync(paths.interopLegacy)) {
    const src = readJsonFile(paths.interopLegacy);
    const pkg = interopPackage(webPkg, {
      source: src,
      nativeAudit: nativeAudit && nativeVerify ? nativeAudit : null,
      nativeAuditFile: nativeAudit && existsSync(nativeAuditFile) ? nativeAuditFile : null,
      nativeVerifyFile: nativeVerify && existsSync(nativeVerifyFile) ? nativeVerifyFile : null,
      nativeSoak,
    });
    writeOne(ACCEPTED_ENVELOPES.interopLegacy, buildInteropLegacyEnvelope({ source: src, sourceFile: paths.interopLegacy, packageInfo: pkg, now, fullRounds }));
  } else { skipped.push({ envelope: ACCEPTED_ENVELOPES.interopLegacy, reason: 'source result missing' }); warnings.push('interop legacy source missing'); }

  // interop-5mix: copy/normalize if the phase4-interop envelopes have landed
  const interop = [];
  for (const spec of INTEROP_5MIX) {
    const sourcePath = spec.name === 'interop-5mix-2w3n' ? paths.interop2w3n : paths.interop3w2n;
    if (!existsSync(sourcePath)) { interop.push({ name: spec.name, file: spec.file, present: false, written: false, reason: 'not yet produced (not synthesized)' }); continue; }
    const info = copyOrNormalizeInterop({
      finalDir: path.dirname(sourcePath), envelopesDir: outDir,
      spec: { ...spec, file: path.basename(sourcePath) },
      packageInfo: webPkg, now,
    });
    interop.push(info);
  }

  return { outDir, finalDir, outputs, warnings, skipped, interop };
}

function readdirSyncSafe(dir) {
  try { return readdirSync(dir); } catch { return []; }
}

export function runAcceptedWrapper(args = {}) {
  const info = buildAcceptedEnvelopes(args);
  const worst = info.outputs.reduce((acc, o) => Math.max(acc, o.status === 'pass' ? 0 : (o.status === 'error' ? 2 : (o.status === 'blocked' ? 3 : 1))), 0);
  process.exitCode = worst;
  return info;
}

if (isMain(import.meta.url)) runAdapterMain(ADAPTER, args => runAcceptedWrapper(args));
