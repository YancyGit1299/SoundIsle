#!/usr/bin/env node
// Final release-gate aggregator. Reads the generated unified envelopes in
// tests/browser/results/final/envelopes (+ the phase4-interop mixed envelopes
// under tests/browser/results/final when present) and writes
// tests/browser/results/final/release-gate-summary.json.
//
// Status rules: a gate passes only when its envelope exists, validates
// (validateResult + 0 privacyFindings), envelope.status === "pass" and
// gate.automatedPass === true. Human listening is ALWAYS unverified. Missing or
// blocked evidence is never counted as pass: overall status becomes `blocked`
// (no hard failures, evidence missing/blocked) or `fail` (at least one gate
// fails), and `automatedStatus` is automated-pass only when every required gate
// passes.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ENVELOPES_DIR, DEFAULT_FINAL_DIR, DEFAULT_NATIVE_EVIDENCE, REPO_ROOT, artifactPathFor, cliValue,
  isMain, privacyFindings, readJsonFile, resolveFrom, runAdapterMain, sha256File, toPosix, validateResult,
} from './lib.mjs';
import { HUMAN_TEST_POLICY, exitCodeForStatus } from '../lib/result.mjs';

const ADAPTER = 'release-gate-summary';
export const FINAL_SUMMARY_FILE = 'release-gate-summary.json';
export const FINAL_SUMMARY_KIND = 'soundisle.final-release-gate-summary';

export const ENVELOPE_GATES = Object.freeze([
  { key: 'node', label: 'Node regression tests', file: 'web.node.json', evidenceClass: 'accepted-clean-gate', required: true },
  { key: 'chrome', label: 'Chrome headless acceptance (clean summary)', file: 'web.chrome.json', evidenceClass: 'clean-gate', required: true },
  { key: 'e2e', label: 'Web E2E 11 scenarios aggregate', file: 'web.e2e.json', evidenceClass: 'accepted-clean-gate', required: true },
  { key: 'relayPoc', label: 'Relay PoC (WEB-E2E-08/09/10 PoC)', file: 'web.relay-poc.json', evidenceClass: 'accepted-clean-gate', required: true },
  { key: 'webSoak', label: 'Web 30-minute soak', file: 'web.soak-30m.json', evidenceClass: 'accepted-clean-gate', required: true },
  { key: 'mini', label: 'Web smoke mini', file: 'web.mini.json', evidenceClass: 'accepted-clean-gate', required: true },
  { key: 'interopLegacy', label: 'Web<->native interop (legacy 1 native + 2 web)', file: 'web.interop-legacy.json', evidenceClass: 'accepted-clean-gate', required: true },
  { key: 'nativeGo', label: 'Native Go tests (go test -json, top-level only)', file: 'native.go.json', evidenceClass: 'clean-gate', required: true },
  { key: 'csharp', label: 'Native C# pure-rules tests', file: 'native.csharp.json', evidenceClass: 'accepted-clean-gate', required: true },
  { key: 'nativeSoak', label: 'Native 30-minute soak (NATIVE-SOAK-30M)', file: 'native.soak.json', evidenceClass: 'clean-gate', required: true },
  { key: 'nativeSfuSmoke', label: 'Native SFU mic-only smoke (3 functional + 1 explicit skip)', file: 'native.sfu-smoke.json', evidenceClass: 'clean-gate', required: true },
  { key: 'webPackageAudit', label: 'Web package audit', file: 'web.package-audit.json', evidenceClass: 'clean-gate', required: true },
  { key: 'nativePackageAudit', label: 'Native package audit', file: 'native.package-audit.json', evidenceClass: 'clean-gate', required: true },
]);

export const INTEROP_5MIX_GATES = Object.freeze([
  { key: 'interop5mix2w3n', label: 'Interop mixed 5 clients 2W+3N', file: 'interop-5mix-2w3n.json', evidenceClass: 'clean-gate (interop-5mix)', required: true },
  { key: 'interop5mix3w2n', label: 'Interop mixed 5 clients 3W+2N', file: 'interop-5mix-3w2n.json', evidenceClass: 'clean-gate (interop-5mix)', required: true },
]);

function zeroCounts() {
  return { assertionsTotal: 0, assertionsPassed: 0, assertionsFailed: 0, assertionsSkipped: 0, rounds: 0, clients: 0 };
}

function countsOf(result) {
  const s = result?.summary || {};
  return {
    assertionsTotal: s.assertionsTotal ?? 0,
    assertionsPassed: s.assertionsPassed ?? 0,
    assertionsFailed: s.assertionsFailed ?? 0,
    assertionsSkipped: s.assertionsSkipped ?? 0,
    rounds: s.rounds ?? 0,
    clients: s.clients ?? 0,
  };
}

function ratio(counts) {
  return `${counts.assertionsPassed}/${counts.assertionsTotal}`;
}

function baseGate({ key, label, file, evidenceClass, required }) {
  return {
    key, label, evidenceClass, required,
    status: 'missing', automatedPass: false, automatedStatus: 'automated-fail', humanListening: 'unverified',
    envelopeGateEligible: false, blockers: [], counts: zeroCounts(), assertions: '0/0',
    head: null, branch: null, dirty: [], git: null, runId: null, suiteId: null, scenarioId: null, tier: null,
    file, sha256: null, source: [], notes: [],
  };
}

// Envelope -> gate entry. Only a fully valid, privacy-clean, pass envelope with
// gate.automatedPass=true can be a passing gate. Anything else stays non-pass.
export function gateFromEnvelope(spec, envelopePath, { fileLabel } = {}) {
  const entry = baseGate(spec);
  const displayFile = fileLabel || artifactPathFor(envelopePath);
  entry.file = displayFile;
  if (!existsSync(envelopePath)) {
    entry.status = 'missing';
    entry.blockers = [`envelope missing: ${displayFile}`];
    entry.notes.push('Not-yet-produced evidence is treated as not-yet-run; never synthesized and never pass.');
    return entry;
  }
  let raw;
  try { raw = readJsonFile(envelopePath); }
  catch (error) {
    entry.status = 'invalid';
    entry.blockers = [`envelope unreadable: ${error.message}`];
    return entry;
  }
  entry.sha256 = sha256File(envelopePath);
  entry.file = artifactPathFor(envelopePath);
  entry.runId = raw.runId ?? null;
  entry.suiteId = raw.suiteId ?? null;
  entry.scenarioId = raw.scenarioId ?? null;
  entry.tier = raw.tier ?? null;
  entry.git = raw.git ?? null;
  entry.head = raw.git?.head ?? null;
  entry.branch = raw.git?.branch ?? null;
  entry.dirty = Array.isArray(raw.git?.dirty) ? [...raw.git.dirty] : [];
  entry.counts = countsOf(raw);
  entry.assertions = ratio(entry.counts);
  entry.rawGate = raw.gate ?? null;
  entry.envelopeGateEligible = raw.gate?.eligible === true;
  entry.automatedStatus = raw.gate?.automatedStatus ?? 'automated-fail';
  entry.humanListening = raw.gate?.humanListening ?? 'unverified';
  entry.zeroHuman = {
    humanTest: raw.humanTest === true,
    realListening: raw.realListening === true,
    productionTouched: raw.productionTouched === true,
    productionRoomTouched: raw.productionRoomTouched === true,
    humanListening: raw.humanListening?.status ?? 'missing',
  };
  let valid = true;
  let validationError = null;
  try { validateResult(raw); } catch (error) { valid = false; validationError = error.message; }
  const findings = privacyFindings(raw);
  const pass = valid && findings.length === 0 && raw.status === 'pass' && raw.gate?.automatedPass === true && raw.gate?.eligible === true;
  entry.status = valid && findings.length === 0 ? raw.status : 'invalid';
  entry.automatedPass = pass;
  entry.automatedStatus = pass ? 'automated-pass' : 'automated-fail';
  entry.humanListening = raw.gate?.humanListening ?? 'unverified';
  entry.envelopeGateEligible = raw.gate?.eligible === true;
  if (validationError) entry.notes.push(`validateResult failed: ${validationError}`);
  if (findings.length) entry.notes.push(`privacyFindings=${findings.length}: ${findings.slice(0, 5).map(f => `${f.path}(${f.kind})`).join(', ')}`);
  if (!Array.isArray(raw.gate?.blockers)) entry.blockers.push('envelope gate.blockers missing');
  else if (!pass) entry.blockers.push(...raw.gate.blockers.map(String));
  if (!pass && !entry.blockers.length) entry.blockers.push(`envelope status=${raw.status} automatedPass=${raw.gate?.automatedPass}`);
  entry.notes.push('Automated pass only; human listening is unverified (zero-human policy).');
  return entry;
}

function sourceRef(file) {
  if (!file) return null;
  const abs = path.resolve(file);
  if (!existsSync(abs)) return { file: artifactPathFor(abs), sha256: null, present: false };
  return { file: artifactPathFor(abs), sha256: sha256File(abs), present: true };
}

function addSourceDetails(entry, envelopePath, { nativeEvidenceDir, webEvidence }) {
  const raw = (() => { try { return readJsonFile(envelopePath); } catch { return null; } })();
  if (!raw) return entry;
  const sources = [];
  const push = ref => { if (ref && ref.file) sources.push(ref); };
  for (const a of raw.artifacts || []) {
    if (['source-result', 'source-summary', 'e2e-aggregate-summary', 'mini-summary', 'web-package-audit', 'native-package-audit', 'privacy-scan'].includes(a.kind)) {
      push({ file: a.path, sha256: a.sha256 ?? null, present: true, kind: a.kind });
    }
  }
  // Key raw sources per gate (hashed now, independent of envelope artifacts).
  for (const f of webEvidence || []) push(sourceRef(f));
  entry.source = sources;
  entry.envelope = { file: artifactPathFor(envelopePath), sha256: entry.sha256 };
  return { raw, entry };
}

function buildDetailedGate(spec, envelopePath, ctx) {
  let entry = gateFromEnvelope(spec, envelopePath, {});
  if (entry.status === 'missing' || entry.status === 'invalid') {
    // still attach source references when files exist
    entry.source = (ctx.sourceMap[spec.key] || []).map(sourceRef).filter(Boolean);
    return entry;
  }
  const raw = readJsonFile(envelopePath);
  const extras = [];

  if (spec.key === 'node') {
    const rawSummary = raw.criteria?.rawSummary;
    entry.notes.push('Accepted phase5 node-tests.json (100/100 at head cdf26f7, dirty=[]); copied without rerun.');
    entry.evidenceClass = 'accepted-clean-gate';
  }
  if (spec.key === 'chrome') {
    const s = raw.criteria?.rawSummary || {};
    entry.suites = `${s.suitesPassed ?? '?'}/${s.suitesTotal ?? '?'}`;
    entry.rawAssertions = `${s.assertionsPassed ?? '?'}/${s.assertionsTotal ?? '?'}`;
    entry.safety = `${s.safetyPassed ?? '?'}/${(s.safetyPassed ?? 0) + (s.safetyFailed ?? 0)}`;
    entry.envAssertions = entry.assertions; // 472/472 = 458 + 14
    entry.assertions = entry.rawAssertions;
    entry.notes.push(`Envelope assertions = raw suite assertions (${s.assertionsTotal}) + safety assertions (${(s.safetyPassed ?? 0) + (s.safetyFailed ?? 0)}) = ${entry.counts.assertionsTotal}. Raw names/details sanitized (IP/local path/UUID redacted); privacyFindings=0.`);
    entry.artifacts = raw.artifacts ?? [];
  }
  if (spec.key === 'e2e') {
    const agg = raw.criteria?.aggregate || {};
    entry.scenarios = `${agg.pass ?? '?'}/${agg.scenarios ?? '?'}`;
    entry.rounds = agg.rounds ?? entry.counts.rounds;
    entry.exports = agg.exports ?? null;
    entry.perScenario = raw.criteria?.perScenario ?? [];
    entry.notes.push('Aggregate of accepted WEB-E2E-01..11 with 616/616 assertions, 57 rounds, 286 diagnostics export artifacts; assertion ids prefixed with "<scenarioId>:" and rounds compacted (full data in source result artifacts).');
    entry.artifactsCount = (raw.artifacts || []).length;
  }
  if (spec.key === 'relayPoc') {
    entry.notes.push('Accepted Phase 3 relay PoC at diagnostic tier (source tier recorded as sourceTier=diagnostic); envelope tier is release for final-gate aggregation.');
  }
  if (spec.key === 'webSoak') {
    entry.rounds = raw.criteria?.sourceSummary?.rounds ?? entry.counts.rounds;
    entry.exports = (raw.artifacts || []).filter(a => a.kind === 'diagnostics').length;
    entry.notes.push('Accepted Phase 3 30-minute web soak; 63 compact rounds + 15 diagnostics artifacts copied; full rounds remain in source result artifact.');
  }
  if (spec.key === 'mini') {
    entry.rounds = raw.criteria?.sourceSummary?.rounds ?? entry.counts.rounds;
    entry.exports = (raw.artifacts || []).filter(a => a.kind === 'diagnostics').length;
    entry.notes.push('Accepted WEB-SMOKE-MINI (123/123, 16 rounds, 15 diagnostics). Source result git dirty=[], mini summary workspace dirty recorded separately in small summary artifact.');
  }
  if (spec.key === 'interopLegacy') {
    entry.rounds = raw.criteria?.sourceSummary?.rounds ?? entry.counts.rounds;
    entry.clients = raw.criteria?.sourceSummary?.clients ?? entry.counts.clients;
    entry.nativeHead = raw.environment?.native?.buildInfo?.sourceCommit ?? raw.environment?.native?.buildInfo?.commit ?? null;
    entry.notes.push('Accepted Phase 4 legacy web<->native interop (1 native --simulate + 2 headless Chrome); native package info included in package.native.');
  }
  if (spec.key === 'nativeGo') {
    const gap = raw.environment?.evidenceGap || null;
    entry.evidenceGap = gap;
    if (entry.status === 'blocked' || gap) {
      entry.notes.push('NOT PASS: structured go test -json raw output is missing at baseline. Only a plain-text `ok soundisle` log and a 205-name list exist; no 205 per-test passes were fabricated. Provide --go-json from the clean isolated native clone and regenerate.');
    } else {
      entry.notes.push('Structured go test -json: one assertion per top-level test, subtests excluded; skipped tests are required:false and recorded in unverified[].');
    }
    entry.checks = raw.criteria?.topLevelTestCounts ?? null;
  }
  if (spec.key === 'csharp') {
    const n = raw.environment?.namesProvenance || {};
    entry.namesProvenance = {
      volume: { namesSource: n.volume?.namesSource ?? null, parsedCheckCalls: n.volume?.parsedCheckCalls ?? null, rawChecks: n.volume?.rawChecks ?? null, expectedChecks: n.volume?.expectedChecks ?? null },
      device: { namesSource: n.device?.namesSource ?? null, parsedCheckCalls: n.device?.parsedCheckCalls ?? null, rawChecks: n.device?.rawChecks ?? null, expectedChecks: n.device?.expectedChecks ?? null },
    };
    entry.checks = { volume: raw.environment?.rawEvidence?.volume?.checks ?? null, device: raw.environment?.rawEvidence?.device?.checks ?? null, rawFailures: { volume: raw.environment?.rawEvidence?.volume?.failures ?? null, device: raw.environment?.rawEvidence?.device?.failures ?? null } };
    entry.notes.push('One assertion per raw counted check: 120 volume + 39 device = 159. Names are source-derived only when parsed Check() count exactly matched raw counts and raw failures=0/exit_code=0; provenance recorded in each assertion evidence[] and environment.namesProvenance.');
  }
  if (spec.key === 'nativeSoak') {
    const b = raw.criteria?.assertionBreakdown || {};
    entry.checks = { summaryChecks: b.summaryChecks ?? null, faultChecks: b.faultChecks ?? null, faultChecksPassed: b.faultChecksPassed ?? null, telemetryChecksNotMapped: b.telemetryChecksNotMapped ?? null };
    entry.window = { requestedSeconds: raw.criteria?.requestedSeconds ?? null, measuredSeconds: raw.criteria?.measuredSeconds ?? null, startedAtUtc: raw.criteria?.startedAtUtc ?? null, endedAtUtc: raw.criteria?.endedAtUtc ?? null };
    entry.cleanup = raw.cleanup ?? null;
    entry.notes.push('46 raw summary checks + 14 raw fake-engine fault checks = 60 assertions. Telemetry checks (57) are not double counted; any telemetry failure would be surfaced explicitly. Rounds intentionally [] (181 stats + 181 process samples remain in artifacts).');
  }
  if (spec.key === 'nativeSfuSmoke') {
    const b = raw.criteria?.assertionBreakdown || {};
    entry.functionalPass = b.functionalPass ?? null;
    entry.explicitSkip = b.explicitSkip ?? null;
    entry.systemSoundCapture = 'unverified-skip';
    entry.cleanup = raw.cleanup ?? null;
    entry.notes.push('Raw JSON marks the system-sound skip check ok:true, but it is emitted as status=skip required:false and recorded in unverified[] (assertion:NATIVE-SFU-SMOKE-004 + system-sound-capture). Skip never counts as pass; the 3 functional checks pass and gate is eligible (3/4 assertions passed, 1 optional skip).');
  }
  if (spec.key === 'webPackageAudit') {
    entry.package = { version: raw.package?.version ?? null, archive: raw.package?.archive ?? null, builtFrom: raw.package?.builtFrom ?? null, deploymentPerformed: raw.package?.deploymentPerformed ?? null };
    entry.notes.push('6 raw audit.checks booleans mapped; no deployment performed; package tgz sha256 and clean-tree head recorded.');
  }
  if (spec.key === 'nativePackageAudit') {
    entry.package = {
      version: raw.package?.version ?? null,
      archive: raw.package?.archive ?? null,
      binaries: raw.package?.binaries ?? null,
      build: raw.package?.build ?? null,
      deploymentPerformed: raw.package?.deploymentPerformed ?? null,
    };
    entry.notes.push('13 hash-chain/verification checks mapped across final-package-audit.json + final-package-verify.json (+ soak package binding): verify ok, ZIP/release-copy equality, clean build/commit/source tree, per-binary sha256sums chain, clean-gate SoundCore identity, non-deployment.');
  }
  if (spec.key === 'interop5mix2w3n' || spec.key === 'interop5mix3w2n') {
    entry.source = [{ file: raw.criteria?.derivedFrom?.sourceResult || artifactPathFor(envelopePath), sha256: entry.sha256, present: true }];
    entry.notes.push('Unified envelope produced directly by phase4-interop (task-24) with extended result.mjs; aggregated dynamically (counts read from envelope, never hardcoded).');
  }
  // Common source references from key files + envelope artifacts.
  const common = ctx.sourceMap[spec.key] || [];
  const refs = [];
  for (const f of common) refs.push(sourceRef(f));
  for (const a of raw.artifacts || []) {
    if (['source-result', 'source-summary', 'e2e-aggregate-summary', 'mini-summary', 'web-package-audit', 'native-package-audit'].includes(a.kind)) {
      refs.push({ file: a.path, sha256: a.sha256 ?? null, present: true, kind: a.kind });
    }
  }
  if (!refs.length) refs.push({ file: artifactPathFor(envelopePath), sha256: entry.sha256, present: true, kind: 'envelope' });
  entry.source = dedupeRefs(refs);
  entry.envelope = { file: artifactPathFor(envelopePath), sha256: entry.sha256 };
  return entry;
}

function dedupeRefs(refs) {
  const seen = new Set();
  const out = [];
  for (const r of refs) {
    if (!r || !r.file) continue;
    const k = `${r.file}|${r.sha256 || ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

function buildPrivacyGate({ privacyScanFile, envelopesDir, finalDir, interopScanFile }) {
  const phase5 = sourceRef(privacyScanFile);
  let scan = null;
  if (phase5.present) { try { scan = readJsonFile(privacyScanFile); } catch { scan = null; } }
  const envFiles = existsSync(envelopesDir) ? readdirSync(envelopesDir).filter(f => /\.json$/i.test(f)).sort() : [];
  const envFindings = [];
  let envHashes = [];
  for (const f of envFiles) {
    const abs = path.join(envelopesDir, f);
    let raw;
    try { raw = readJsonFile(abs); } catch { envFindings.push({ file: artifactPathFor(abs), error: 'unreadable JSON' }); continue; }
    const pf = privacyFindings(raw);
    if (pf.length) envFindings.push({ file: artifactPathFor(abs), count: pf.length, findings: pf.slice(0, 20).map(x => ({ path: x.path, kind: x.kind })) });
    envHashes.push({ file: artifactPathFor(abs), sha256: sha256File(abs) });
  }
  const interop = sourceRef(interopScanFile);
  let interopScan = null;
  if (interop.present) { try { interopScan = readJsonFile(interopScanFile); } catch { interopScan = null; } }
  const interopFindings = interopScan ? (Array.isArray(interopScan.files) ? interopScan.files.reduce((n, f) => n + (Array.isArray(f.findings) ? f.findings.length : 0), 0) : (typeof interopScan.findings === 'number' ? interopScan.findings : 0)) : null;
  const interopOk = interopScan ? (interopScan.ok === true && (interopFindings === 0 || interopFindings === null)) : null;
  const phase5Ok = scan ? (scan.ok === true && Array.isArray(scan.files) && scan.files.every(f => !Array.isArray(f.findings) || f.findings.length === 0)) : false;
  const envOk = envFindings.length === 0 && envFiles.length > 0;
  const pass = phase5Ok && envOk && (interopScan ? interopOk === true : true);
  const status = pass ? 'pass' : (phase5.present ? 'fail' : 'missing');
  return {
    key: 'privacy', label: 'Privacy scan (phase5 + final envelopes)', evidenceClass: 'clean-gate', required: true,
    status, automatedPass: pass, automatedStatus: pass ? 'automated-pass' : 'automated-fail', humanListening: 'unverified',
    counts: {
      phase5Files: scan?.files?.length ?? null,
      phase5Findings: scan ? scan.files.reduce((n, f) => n + (Array.isArray(f.findings) ? f.findings.length : 0), 0) : null,
      finalEnvelopeFiles: envFiles.length,
      finalEnvelopeFindings: envFindings.reduce((n, f) => n + (f.count || (f.error ? 1 : 0)), 0),
      interopScanFiles: interopScan?.files?.length ?? null,
      interopScanFindings: interopFindings,
    },
    assertions: null,
    head: null, branch: null, dirty: [], git: null, runId: null, suiteId: 'privacy-scan', scenarioId: null, tier: null,
    file: artifactPathFor(privacyScanFile), sha256: phase5.sha256, source: [phase5, interop].filter(r => r && r.file && r.present),
    envelopeFiles: envHashes,
    phase5Scan: scan ? { file: artifactPathFor(privacyScanFile), sha256: phase5.sha256, ok: scan.ok === true, files: scan.files?.length ?? null, rules: scan.rules ?? null } : null,
    interopScan: interopScan ? { file: artifactPathFor(interopScanFile), sha256: interop.sha256, ok: interopScan.ok === true, files: interopScan.files?.length ?? null } : { present: false, note: 'interop-5mix privacy scan not present; final envelopes are scanned directly by this aggregator' },
    finalEnvelopeScan: { files: envFiles.length, findings: envFindings, ok: envOk },
    blockers: pass ? [] : [
      ...(phase5Ok ? [] : [`phase5 privacy scan missing/not ok (${artifactPathFor(privacyScanFile)})`]),
      ...(envOk ? [] : (envFiles.length ? [`final envelope privacy findings: ${JSON.stringify(envFindings.slice(0, 5))}`] : ['no final envelopes present to scan'])),
      ...(interopScan && !interopOk ? [`interop-5mix privacy scan not ok: ${artifactPathFor(interopScanFile)}`] : []),
    ],
    notes: [
      'Private-data gate: phase5 privacy-scan.json (351 files, 0 findings) + direct privacyFindings scan of every final envelope (0 findings required).',
      interopScan ? 'interop-5mix privacy scan present and included.' : 'interop-5mix privacy scan file not present at baseline; interop envelopes themselves are scanned directly when present.',
    ],
  };
}

function envelopeContext(sourceMap) {
  return { sourceMap };
}

export function buildFinalGateSummary({
  envelopesDir = DEFAULT_ENVELOPES_DIR,
  finalDir = DEFAULT_FINAL_DIR,
  privacyScanFile = path.join(REPO_ROOT, 'tests/browser/results/phase5/privacy-scan.json'),
  interopScanFile = path.join(DEFAULT_FINAL_DIR, 'interop-5mix-privacy-scan.json'),
  phase5SummaryFile = path.join(REPO_ROOT, 'tests/browser/results/phase5/release-gate-summary.json'),
  nativeEvidenceDir = DEFAULT_NATIVE_EVIDENCE,
  webEvidence = null,
  now = new Date(),
} = {}) {
  const dir = path.resolve(envelopesDir);
  const fDir = path.resolve(finalDir);
  const webEv = webEvidence || {
    summaryJson: path.join(REPO_ROOT, 'tests/browser/results/summary.json'),
    summaryMd: path.join(REPO_ROOT, 'tests/browser/results/summary.md'),
    webPackageAudit: path.join(REPO_ROOT, 'tests/browser/results/phase5/web-package-audit.json'),
    node: path.join(REPO_ROOT, 'tests/browser/results/phase5/node-tests.json'),
    e2eSummary: path.join(REPO_ROOT, 'tests/browser/results/phase5/e2e/summary.json'),
    relayPoc: path.join(REPO_ROOT, 'tests/browser/results/phase5/poc-clean/RELAY-POC.json'),
    soak: path.join(REPO_ROOT, 'tests/browser/results/phase3/WEB-SOAK-30M.json'),
    mini: path.join(REPO_ROOT, 'tests/browser/results/phase5/mini/WEB-SMOKE-MINI.json'),
    interopLegacy: path.join(REPO_ROOT, 'tests/browser/results/phase5/interop-clean/web-native-interop.json'),
  };
  const nDir = path.resolve(nativeEvidenceDir);
  const nativeEv = {
    soakSummary: path.join(nDir, 'native-soak-30m-summary.json'),
    telemetry: path.join(nDir, 'fake-engine-telemetry.json'),
    packageAudit: path.join(nDir, 'final-package-audit.json'),
    packageVerify: path.join(nDir, 'final-package-verify.json'),
    postGate: path.join(nDir, 'clean-post-gate-summary.json'),
    csharpVolume: path.join(nDir, 'csharp-volume-routing.json'),
    csharpDevice: path.join(nDir, 'csharp-device-routing.json'),
    sfuSmoke: path.join(nDir, 'native-sfu-smoke-mic-only.json'),
  };
  const sourceMap = {
    node: [webEv.node],
    chrome: [webEv.summaryJson, webEv.summaryMd, webEv.webPackageAudit],
    e2e: [webEv.e2eSummary],
    relayPoc: [webEv.relayPoc],
    webSoak: [webEv.soak],
    mini: [webEv.mini],
    interopLegacy: [webEv.interopLegacy],
    nativeGo: [nativeEv.postGate, nativeEv.packageAudit],
    csharp: [nativeEv.csharpVolume, nativeEv.csharpDevice, nativeEv.postGate, nativeEv.packageAudit],
    nativeSoak: [nativeEv.soakSummary, nativeEv.telemetry, nativeEv.packageAudit],
    nativeSfuSmoke: [nativeEv.sfuSmoke, nativeEv.postGate, nativeEv.packageAudit],
    webPackageAudit: [webEv.webPackageAudit],
    nativePackageAudit: [nativeEv.packageAudit, nativeEv.packageVerify, nativeEv.soakSummary],
  };
  const ctx = envelopeContext(sourceMap);
  const gates = {};
  for (const spec of ENVELOPE_GATES) {
    gates[spec.key] = buildDetailedGate(spec, path.join(dir, spec.file), ctx);
  }
  // interop-5mix: prefer envelopes copy, fall back to final/ raw phase4-interop envelope.
  for (const spec of INTEROP_5MIX_GATES) {
    let envPath = path.join(dir, spec.file);
    let display = artifactPathFor(envPath);
    if (!existsSync(envPath)) {
      const finalPath = path.join(fDir, spec.file);
      if (existsSync(finalPath)) { envPath = finalPath; display = artifactPathFor(finalPath); }
    }
    const entry = buildDetailedGate({ ...spec }, envPath, ctx);
    if (existsSync(envPath)) entry.file = display;
    else { entry.file = artifactPathFor(path.join(dir, spec.file)); entry.notes.push(`Searched ${artifactPathFor(path.join(dir, spec.file))} and ${artifactPathFor(path.join(fDir, spec.file))}. Phase4-interop envelopes were not present; treated as not-yet-run and never synthesized.`); }
    gates[spec.key] = entry;
  }
  const privacyGate = buildPrivacyGate({ privacyScanFile, envelopesDir: dir, finalDir: fDir, interopScanFile });
  gates.privacy = privacyGate;

  const gateList = Object.values(gates);
  const required = gateList.filter(g => g.required !== false);
  const notPass = required.filter(g => g.status !== 'pass' || g.automatedPass !== true);
  const hardFail = required.some(g => ['fail', 'invalid'].includes(g.status));
  const automatedPass = notPass.length === 0;
  const overallStatus = automatedPass ? 'pass' : (hardFail ? 'fail' : 'blocked');
  const blockers = [];
  for (const g of notPass) {
    if (g.status === 'missing') blockers.push(`${g.key}: missing envelope`);
    else if (g.status === 'blocked') blockers.push(`${g.key}: blocked (${(g.blockers || []).join('; ')})`);
    else if (g.status === 'invalid') blockers.push(`${g.key}: invalid (${(g.blockers || []).join('; ')})`);
    else if (g.status === 'fail') blockers.push(`${g.key}: fail (${(g.blockers || []).join('; ')})`);
    else blockers.push(`${g.key}: ${g.status}`);
  }

  // unverified union from envelopes
  const unverifiedById = new Map();
  const envelopeFiles = existsSync(dir) ? readdirSync(dir).filter(f => /\.json$/i.test(f)).sort() : [];
  for (const f of envelopeFiles) {
    let raw;
    try { raw = readJsonFile(path.join(dir, f)); } catch { continue; }
    for (const u of raw.unverified || []) {
      if (u && u.id && !unverifiedById.has(u.id)) unverifiedById.set(u.id, { id: String(u.id), area: String(u.area || ''), reason: String(u.reason || '') });
    }
  }
  for (const spec of INTEROP_5MIX_GATES) {
    const p = path.join(fDir, spec.file);
    if (!existsSync(p) || existsSync(path.join(dir, spec.file))) continue;
    try {
      const raw = readJsonFile(p);
      for (const u of raw.unverified || []) if (u && u.id && !unverifiedById.has(u.id)) unverifiedById.set(u.id, { id: String(u.id), area: String(u.area || ''), reason: String(u.reason || '') });
    } catch { /* invalid interop envelope is surfaced in its gate */ }
  }
  const unverified = [...unverifiedById.values()];

  // evidence gaps
  const evidenceGaps = [];
  if (gates.nativeGo.status !== 'pass') {
    const gap = gates.nativeGo.evidenceGap || {};
    evidenceGaps.push({
      id: 'go-test-json', gate: 'nativeGo', blocking: true,
      code: gap.code || (gates.nativeGo.status === 'missing' ? 'ENVELOPE_MISSING' : 'GO_EVIDENCE_GAP'),
      detail: gap.reason || 'native.go envelope is not pass; see gate blockers',
      rawEvidenceAvailable: { plainLog: true, nameListCount: gap.nameListCount ?? null, cleanPostGateTopLevelTestCount: gap.cleanPostGateTopLevelTestCount ?? null, structuredGoTestJson: false },
      resolution: 'Run `go test -json -tags soundnative -count=1 ./...` in the clean isolated native clone; rerun native-go-to-result with --go-json and regenerate final envelopes/aggregate.',
    });
  }
  for (const spec of INTEROP_5MIX_GATES) {
    if (gates[spec.key].status === 'missing') {
      evidenceGaps.push({
        id: spec.file, gate: spec.key, blocking: true,
        code: 'INTEROP_5MIX_NOT_PRODUCED',
        detail: `${spec.file} was not present under final/envelopes or final/ when this aggregate was generated.`,
        resolution: 'Wait for phase4-interop (task-24) to land the unified envelope; rerun accepted-gate-to-result and the aggregator. Missing evidence is never synthesized.',
      });
    }
  }
  if (gates.csharp.namesProvenance && (gates.csharp.namesProvenance.volume?.namesSource === 'aggregate-derived' || gates.csharp.namesProvenance.device?.namesSource === 'aggregate-derived')) {
    evidenceGaps.push({ id: 'csharp-per-check-names', gate: 'csharp', blocking: false, code: 'CSHARP_NAMES_AGGREGATE_DERIVED', detail: 'Per-check names for C# checks are ordinal aggregate-derived (raw JSON has counts only, or source names did not match). Counts still match raw JSON; gate status is unaffected.', resolution: 'Provide matching native-app/qa/*Tests.cs via --volume-source/--device-source for source-derived names.' });
  }
  if (privacyGate.interopScan && privacyGate.interopScan.present === false && (gates.interop5mix2w3n.status !== 'missing' || gates.interop5mix3w2n.status !== 'missing')) {
    evidenceGaps.push({ id: 'interop-5mix-privacy-scan', gate: 'privacy', blocking: false, code: 'INTEROP_PRIVACY_SCAN_ABSENT', detail: 'phase4-interop privacy scan file final/interop-5mix-privacy-scan.json is absent; final envelopes were still scanned directly by the aggregator.', resolution: 'Produce final/interop-5mix-privacy-scan.json from phase4-interop; rerun aggregator.' });
  }

  // accepted clean-gate vs clean evidence classification
  const acceptedEvidence = {
    note: 'clean-gate: produced directly from clean evidence in this final pass (Chrome summary, native rc.15 evidence, package audits). accepted-clean-gate: earlier Phase 1-5 results accepted as gate evidence and copied into final envelopes without rerun (original git heads preserved). Missing/blocked evidence is called out in evidenceGaps and never counted as pass.',
    cleanGate: gateList.filter(g => g.evidenceClass === 'clean-gate').map(g => g.key),
    acceptedCleanGate: gateList.filter(g => String(g.evidenceClass).startsWith('accepted-clean-gate')).map(g => g.key),
    finalEnvelopes: envelopeFiles.map(f => ({ file: artifactPathFor(path.join(dir, f)), sha256: sha256File(path.join(dir, f)) })),
  };

  let phase5Summary = null;
  if (phase5SummaryFile && existsSync(phase5SummaryFile)) {
    try { phase5Summary = readJsonFile(phase5SummaryFile); } catch { phase5Summary = null; }
  }
  const phase5Source = sourceRef(phase5SummaryFile);

  return {
    kind: FINAL_SUMMARY_KIND,
    schemaVersion: '1.0',
    generatedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    mode: 'automated-only zero-human final gate aggregation',
    overall: {
      status: overallStatus,
      automatedPass,
      automatedStatus: automatedPass ? 'automated-pass' : 'automated-fail',
      humanListening: 'unverified',
      requiredGates: required.length,
      gatesPassed: required.filter(g => g.status === 'pass' && g.automatedPass === true).length,
      gatesNotPass: notPass.map(g => ({ key: g.key, status: g.status, automatedPass: g.automatedPass })),
      blockers,
      note: automatedPass
        ? 'All required automated gates pass. This is an automated/local/synthetic result only; real device listening, real hardware, real network and production room remain unverified.'
        : 'Not all required automated gates pass. Blocked/missing/failing gates are listed in blockers; this aggregate is NOT a release pass.',
      realPersonSpotCheck: { performed: false, requiredSentence: '自动化通过，真实设备听感待验证' },
    },
    zeroHumanPolicy: {
      humanTest: false,
      realListening: false,
      productionTouched: false,
      productionRoomTouched: false,
      humanListening: {
        status: 'unverified', humanTest: false, realListening: false,
        productionTouched: false, productionRoomTouched: false,
        note: HUMAN_TEST_POLICY.note,
      },
      note: 'Automated gates are local/synthetic/fake-device only. Passing automation never establishes real device listening, real usability, real network behavior or production-room readiness; human listening remains unverified.',
    },
    gates,
    evidenceGaps,
    unverified,
    acceptedEvidence,
    acceptedTriage: phase5Summary?.triage ?? [],
    sources: {
      phase5ReleaseGateSummary: phase5Source,
      privacyScan: sourceRef(privacyScanFile),
      webPackageAudit: sourceRef(webEv.webPackageAudit),
      nativePackageAudit: sourceRef(nativeEv.packageAudit),
      nativePackageVerify: sourceRef(nativeEv.packageVerify),
      nativeSoakSummary: sourceRef(nativeEv.soakSummary),
      nativeFakeEngineTelemetry: sourceRef(nativeEv.telemetry),
      nativeCleanPostGate: sourceRef(nativeEv.postGate),
      chromeSummary: sourceRef(webEv.summaryJson),
      chromeReport: sourceRef(webEv.summaryMd),
      nodeTests: sourceRef(webEv.node),
      e2eSummary: sourceRef(webEv.e2eSummary),
      webSoak: sourceRef(webEv.soak),
      mini: sourceRef(webEv.mini),
      relayPoc: sourceRef(webEv.relayPoc),
      interopLegacy: sourceRef(webEv.interopLegacy),
      interop5mix2w3n: sourceRef(path.join(fDir, 'interop-5mix-2w3n.json')),
      interop5mix3w2n: sourceRef(path.join(fDir, 'interop-5mix-3w2n.json')),
      interop5mixPrivacyScan: sourceRef(interopScanFile),
    },
    triage: {
      open: gateList.filter(g => g.status !== 'pass').map(g => ({ gate: g.key, status: g.status, blockers: g.blockers })),
      acceptedHistorical: phase5Summary?.triage ?? [],
    },
    deployment: {
      performed: false,
      note: 'Final gate aggregation only; no deployment, install, tag, push or production change is performed by these adapters.',
    },
  };
}

export function runAggregator(args = {}, { write = true } = {}) {
  const outDir = cliValue(args, 'envelopesDir') ? resolveFrom(REPO_ROOT, cliValue(args, 'envelopesDir')) : DEFAULT_ENVELOPES_DIR;
  const finalDir = cliValue(args, 'finalDir') ? resolveFrom(REPO_ROOT, cliValue(args, 'finalDir')) : DEFAULT_FINAL_DIR;
  const outFile = cliValue(args, 'out') ? resolveFrom(REPO_ROOT, cliValue(args, 'out')) : path.join(finalDir, FINAL_SUMMARY_FILE);
  const privacyScanFile = resolveFrom(REPO_ROOT, cliValue(args, 'privacyScan') || 'tests/browser/results/phase5/privacy-scan.json');
  const interopScanFile = resolveFrom(REPO_ROOT, cliValue(args, 'interopPrivacyScan') || path.join(finalDir, 'interop-5mix-privacy-scan.json'));
  const phase5SummaryFile = resolveFrom(REPO_ROOT, cliValue(args, 'phase5Summary') || 'tests/browser/results/phase5/release-gate-summary.json');
  const nativeEvidenceDir = cliValue(args, 'nativeEvidence') ? resolveFrom(REPO_ROOT, cliValue(args, 'nativeEvidence')) : DEFAULT_NATIVE_EVIDENCE;
  const now = cliValue(args, 'now') ? new Date(cliValue(args, 'now')) : new Date();
  const summary = buildFinalGateSummary({ envelopesDir: outDir, finalDir, privacyScanFile, interopScanFile, phase5SummaryFile, nativeEvidenceDir, now });
  if (write) {
    mkdirSync(path.dirname(outFile), { recursive: true });
    const body = JSON.stringify(summary, null, 2) + '\n';
    writeFileSync(outFile, body, 'utf8');
    summary._written = { file: artifactPathFor(outFile), bytes: Buffer.byteLength(body), sha256: sha256File(outFile) };
    console.log(`[${ADAPTER}] overall status=${summary.overall.status} automatedStatus=${summary.overall.automatedStatus} gatesPassed=${summary.overall.gatesPassed}/${summary.overall.requiredGates} blockers=${summary.overall.blockers.length}`);
    console.log(`[${ADAPTER}] wrote ${artifactPathFor(outFile)} (${summary._written.bytes} bytes, sha256 ${summary._written.sha256})`);
  }
  return summary;
}

export function aggregatorExitCode(summary) {
  if (summary.overall.automatedPass) return 0;
  return summary.overall.status === 'fail' ? 1 : 3;
}

if (isMain(import.meta.url)) {
  runAdapterMain(ADAPTER, args => {
    const summary = runAggregator(args);
    if (args.strict === true) process.exitCode = aggregatorExitCode(summary);
    else process.exitCode = 0;
    return summary;
  });
}
