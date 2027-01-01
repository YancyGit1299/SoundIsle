// Fixture-based regression tests for the unified evidence adapters, the
// accepted clean-gate wrapper and the final gate aggregator.
//
// Pure Node only: synthetic fixtures in OS temp directories; no browser, SFU,
// native binaries, soaks, ports, devices or network. Real evidence was used to
// generate the committed baseline envelopes separately (see
// docs/automation/UNIFIED-RESULT-ENVELOPES-20270102.md).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createResult, finalizeResult, privacyFindings, recordAssertion, validateResult,
  HUMAN_TEST_POLICY, TRIAGE_BUCKETS,
} from '../scripts/automation/lib/result.mjs';
import { sanitizeFreeText } from '../scripts/automation/adapters/lib.mjs';
import { buildChromeResult } from '../scripts/automation/adapters/chrome-to-result.mjs';
import { parseGoTestJson, buildGoResult, buildGoBlockedResult } from '../scripts/automation/adapters/native-go-to-result.mjs';
import { parseCSharpCheckNames, buildCSharpResult } from '../scripts/automation/adapters/native-csharp-to-result.mjs';
import { buildSoakResult } from '../scripts/automation/adapters/native-soak-to-result.mjs';
import { classifySmokeChecks, buildSfuSmokeResult } from '../scripts/automation/adapters/native-sfu-smoke-to-result.mjs';
import { buildWebPackageAuditResult, buildNativePackageAuditResult } from '../scripts/automation/adapters/package-audit-to-result.mjs';
import { wrapAcceptedSource, buildE2EAggregate } from '../scripts/automation/adapters/accepted-gate-to-result.mjs';
import { buildFinalGateSummary, ENVELOPE_GATES, INTEROP_5MIX_GATES } from '../scripts/automation/adapters/release-gate-summary.mjs';

const tempDirs = [];
function tempDir(prefix = 'si-unified-') {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
after(() => { for (const dir of tempDirs) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } } });

const sha256 = text => createHash('sha256').update(text).digest('hex');
const NOW = new Date('2027-01-02T02:00:00.000Z');
const FIXED_GIT = { branch: 'test/web-audio-v18', head: 'b61eed2', dirty: [] };
const HEX = n => 'a'.repeat(n);

function assertZeroHuman(envelope) {
  validateResult(envelope);
  assert.equal(envelope.humanTest, false);
  assert.equal(envelope.realListening, false);
  assert.equal(envelope.productionTouched, false);
  assert.equal(envelope.productionRoomTouched, false);
  assert.equal(envelope.humanListening.status, 'unverified');
  assert.equal(envelope.humanListening.humanTest, false);
  assert.equal(envelope.humanListening.realListening, false);
  assert.equal(envelope.gate.humanListening, 'unverified');
  assert.equal(envelope.gate.automatedStatus, envelope.gate.automatedPass ? 'automated-pass' : 'automated-fail');
  assert.equal(envelope.gate.automatedPass, envelope.gate.eligible);
  assert.equal(envelope.scope.productionTouched, false);
  assert.equal(envelope.scope.realListening, false);
  assert.equal(privacyFindings(envelope).length, 0, 'privacyFindings must be 0');
}

function simplePackageAudit() {
  return {
    kind: 'soundisle.web.package-audit', version: 'web-test', packageDir: 'release/web-test',
    git: { branch: 'test/web', head: HEX(40), dirty: [] },
    tgz: { file: 'release/web-test.tgz', bytes: 123, sha256: HEX(64) },
    checks: { sha256sumsVerify: true, noDeployPerformed: true },
    deployment: { performed: false, note: 'not deployed' },
  };
}

function nativePkgAuditFixture() {
  const zipSha = '4b95e5e9' + '0'.repeat(56);
  const soundCore = 'e6c2a8bb' + '1'.repeat(56);
  const soundIsle = '5e6b1a02' + '2'.repeat(56);
  const loopback = 'cf3e21cd' + '3'.repeat(56);
  const commit = '79485f7d' + '4'.repeat(32);
  const treeSha = '498ade54' + '5'.repeat(56);
  const version = '0.2.0-rc.15';
  const audit = {
    kind: 'soundisle.native.final-package-audit', schemaVersion: '1.0', version,
    build: { builtAtUtc: '2027-01-01T17:11:38Z', sourceCommit: commit, nativeAppTrackedDirty: false, sourceTreeSha256: treeSha },
    gitHeadAtCommit: commit, files: 18,
    zip: { path: 'qa/dist/x.zip', releaseCopy: 'release/x.zip', bytes: 100, sha256: zipSha, releaseCopySha256: zipSha },
    binaries: { SoundCore: { bytes: 1, sha256: soundCore }, SoundIsle: { bytes: 1, sha256: soundIsle }, LoopbackCapture: { bytes: 1, sha256: loopback } },
    verifyPackage: { ok: true, errors: [], bytes: 100, files: 18, version },
    cleanGateRelationship: { cleanGatePackage: 'qa/sandbox/clean', cleanGateSoundCoreSha256: soundCore, sameSourceTree: true, soundCoreIdentical: true },
    deployment: { performed: false, note: 'delivery copy only' },
    unverified: ['real-device-listening', 'real-system-sound-capture', 'real-winforms-ui', 'real-network', 'production-deployment'],
    testsDuringBuild: 'go tests ok',
  };
  const verify = {
    ok: true, errors: [], checks: [],
    zip: { bytes: 100, sha256: zipSha, files: 18, version, sha256sums: { 'SoundCore.exe': soundCore, 'SoundIsle.exe': soundIsle, 'LoopbackCapture.exe': loopback }, build_info: { version, source: { tree_sha256: treeSha, git: { commit, native_app_tracked_dirty: false } } } },
    directory: { files: 18, version, path: 'qa\\dist\\x', sha256sums: { 'SoundCore.exe': soundCore, 'SoundIsle.exe': soundIsle, 'LoopbackCapture.exe': loopback } },
  };
  const soakSummary = { package: { version, soundCoreSha256: soundCore, serverSha256: 'd'.repeat(64), testBinarySha256: 'e'.repeat(64), soakTestSource: 'app/soak_test.go' } };
  return { audit, verify, soakSummary, zipSha, soundCore };
}

function nativePackageAuditForAdapters() {
  const f = nativePkgAuditFixture();
  return f.audit;
}

// ===========================================================================
// sanitization
// ===========================================================================
test('sanitizeFreeText redacts IPs, local paths, UUIDs and long hex ids while keeping decimal measurements', () => {
  const uuid = '8c9c1c1f-7e40-48fc-b9d5-1375082dcd83';
  const longHex = '1b377305ceccfb83a3869fa5a08a6077b08e3be91f04de0a8679b698fa8cefc8';
  const input = `rms=0.03534158805555665 level=0.014142059463749941 ip=127.0.0.1 track=${uuid} device=${longHex} path=C:\\Users\\alice\\secret.txt other=/home/bob/x`;
  const out = sanitizeFreeText(input);
  assert.ok(out.includes('0.03534158805555665'), 'decimal measurement must survive');
  assert.ok(out.includes('0.014142059463749941'));
  assert.ok(!out.includes('127.0.0.1'));
  assert.ok(!out.includes(uuid));
  assert.ok(!out.includes(longHex));
  assert.ok(!out.includes('C:\\Users'));
  assert.ok(!out.includes('/home/bob'));
  assert.ok(out.includes('<ip>') && out.includes('<redacted-id>') && out.includes('<local-path>'));
});

// ===========================================================================
// Chrome adapter
// ===========================================================================
function chromeSummaryFixture(overrides = {}) {
  const base = {
    kind: 'soundisle-web-audio-acceptance-summary', generatedAtIso: '2027-01-02T00:00:10.000Z', startedAtIso: '2027-01-02T00:00:00.000Z', durationMs: 10000,
    replayCommand: 'node scripts/browser/run-audio-acceptance.mjs --group=all',
    git: { ...FIXED_GIT }, environment: {
      node: 'v24.22.3', platform: 'win32', chromePath: '<Chrome install>/chrome.exe', chromeProduct: 'Chrome/159.0.8154.113', headless: true,
      serverOrigin: 'http://127.0.0.1:41234', wsUrl: 'ws://127.0.0.1:41234/ws', groups: ['routing'],
    },
    scope: { realChrome: true, syntheticAudio: true, faultInjection: true, productionTouched: false, realBluetoothUsbTested: false, real30HumansTested: false, realSfuTested: false, visibleWindowOpened: false },
    summary: { suitesTotal: 1, suitesPassed: 1, suitesFailed: 0, suitesErrored: 0, assertionsTotal: 2, assertionsPassed: 2, assertionsFailed: 0, safetyPassed: 1, safetyFailed: 0, exitCode: 0, fatal: null },
    safety: { assertions: [{ name: 'local static server binds 127.0.0.1 only (no external network)', pass: true, actual: 1234 }] },
    suites: [{
      id: 'routing', status: 'pass', assertions: [
        { name: 'route active with sanitized detail', pass: true, actual: 2, expected: 2, detail: 'ip=127.0.0.1 track=8c9c1c1f-7e40-48fc-b9d5-1375082dcd83 path=C:\\Users\\alice\\secret.txt device=1b377305ceccfb83a3869fa5a08a6077b08e3be91f04de0a8679b698fa8cefc8' },
        { name: 'second assertion', pass: true, actual: true, detail: 'ok' },
      ],
    }],
    limitations: ['real bluetooth unverified', 'real 30 humans unverified', 'real sfu bitrate unverified', 'real traffic unverified', 'real screen capture unverified', 'visible window unverified'],
  };
  return { ...base, ...overrides };
}

test('chrome adapter maps every suite and safety assertion, sanitizes, binds package/git and passes clean evidence', () => {
  const result = buildChromeResult({ summary: chromeSummaryFixture(), packageAudit: simplePackageAudit(), now: NOW });
  assert.equal(result.status, 'pass');
  assert.equal(result.gate.eligible, true);
  assert.equal(result.gate.automatedPass, true);
  assert.equal(result.summary.assertionsTotal, 3);
  assert.equal(result.summary.assertionsPassed, 3);
  assert.equal(result.criteria.envelopeAssertionBreakdown.suiteAssertionsMapped, 2);
  assert.equal(result.criteria.envelopeAssertionBreakdown.safetyAssertionsMapped, 1);
  assert.deepEqual(result.git, FIXED_GIT);
  assert.equal(result.package.version, 'web-test');
  assert.deepEqual(result.scope.evidenceLevels, ['real-browser', 'synthetic-audio', 'fault-injection']);
  assert.equal(result.scope.syntheticAudio, true);
  assert.equal(result.scope.realMicrophone, false);
  assert.ok(result.assertions.some(a => a.category === 'safety'));
  assert.ok(result.unverified.some(u => u.id === 'real-device-listening'));
  assert.ok(result.unverified.some(u => u.id === 'real-sfu-bitrate-stereo'));
  assert.equal(result.startedAt, '2027-01-02T00:00:00.000Z');
  assert.equal(result.finishedAt, '2027-01-02T00:00:10.000Z');
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('127.0.0.1'), 'loopback IP must not enter envelope');
  assert.ok(!serialized.includes('8c9c1c1f-7e40-48fc-b9d5-1375082dcd83'), 'raw track UUID must not enter envelope');
  assert.ok(!serialized.includes('C:\\\\Users'), 'local path must not enter envelope');
  assert.ok(!serialized.includes('1b377305ceccfb83a3869fa5a08a6077b08e3be91f04de0a8679b698fa8cefc8'), 'raw long device id must not enter envelope');
  assert.ok(result.assertions[0].detail.includes('<ip>'));
  assertZeroHuman(result);
});

test('chrome adapter maps a raw assertion failure to fail status and gate blockers (never pass)', () => {
  const base = chromeSummaryFixture();
  base.suites[0].status = 'fail';
  base.suites[0].assertions[0].pass = false;
  base.summary.suitesPassed = 0; base.summary.suitesFailed = 1;
  base.summary.assertionsPassed = 1; base.summary.assertionsFailed = 1;
  base.summary.exitCode = 1;
  const result = buildChromeResult({ summary: base, packageAudit: simplePackageAudit(), now: NOW });
  assert.equal(result.status, 'fail');
  assert.equal(result.gate.eligible, false);
  assert.equal(result.gate.automatedPass, false);
  assert.equal(result.summary.assertionsFailed, 1);
  assert.ok(result.gate.blockers.some(b => b.includes('WEB-CHROME-ROUTING-001')));
  assertZeroHuman(result);
});

test('chrome adapter flags count mismatch and dirty git as integrity failures', () => {
  const mismatched = chromeSummaryFixture();
  mismatched.summary.assertionsTotal = 99;
  const r1 = buildChromeResult({ summary: mismatched, packageAudit: simplePackageAudit(), now: NOW });
  assert.equal(r1.status, 'fail');
  assert.equal(r1.gate.eligible, false);
  assert.ok(r1.assertions.some(a => a.id === 'WEB-CHROME-COUNT-MISMATCH' && a.status === 'fail'));

  const dirty = chromeSummaryFixture();
  dirty.git = { ...FIXED_GIT, dirty: ['tests/example.mjs'] };
  const r2 = buildChromeResult({ summary: dirty, packageAudit: simplePackageAudit(), now: NOW });
  assert.equal(r2.status, 'fail');
  assert.equal(r2.gate.eligible, false);
  assert.ok(r2.assertions.some(a => a.id === 'WEB-CHROME-GIT-DIRTY' && a.status === 'fail'));
  assert.deepEqual(r2.git.dirty, ['tests/example.mjs']);
  assertZeroHuman(r2);
});

// ===========================================================================
// Go adapter
// ===========================================================================
function goLines(events) { return events.map(e => JSON.stringify(e)).join('\n'); }
function goPassLines() {
  return goLines([
    { Time: '2027-01-01T16:00:00Z', Action: 'start', Package: 'soundisle' },
    { Time: '2027-01-01T16:00:00Z', Action: 'run', Package: 'soundisle', Test: 'TestAlpha' },
    { Time: '2027-01-01T16:00:00Z', Action: 'run', Package: 'soundisle', Test: 'TestAlpha/sub1' },
    { Time: '2027-01-01T16:00:01Z', Action: 'pass', Package: 'soundisle', Test: 'TestAlpha/sub1', Elapsed: 0.01 },
    { Time: '2027-01-01T16:00:01Z', Action: 'pass', Package: 'soundisle', Test: 'TestAlpha', Elapsed: 0.02 },
    { Time: '2027-01-01T16:00:01Z', Action: 'run', Package: 'soundisle', Test: 'TestBeta' },
    { Time: '2027-01-01T16:00:01Z', Action: 'output', Package: 'soundisle', Test: 'TestBeta', Output: '--- SKIP: TestBeta (0.00s)\n    beta_test.go:10: needs hardware\n' },
    { Time: '2027-01-01T16:00:01Z', Action: 'skip', Package: 'soundisle', Test: 'TestBeta', Elapsed: 0 },
    { Time: '2027-01-01T16:00:01Z', Action: 'pass', Package: 'soundisle', Elapsed: 0.03 },
    { Time: '2027-01-01T16:00:01Z', Action: 'skip', Package: 'soundisle/cmd/cloudtest' },
  ]);
}

test('go parser only maps top-level tests and excludes subtests', () => {
  const parsed = parseGoTestJson(goPassLines());
  assert.equal(parsed.tests.length, 2);
  assert.deepEqual(parsed.tests.map(t => t.name), ['TestAlpha', 'TestBeta']);
  assert.deepEqual(parsed.subtestsExcluded, ['TestAlpha/sub1']);
  assert.equal(parsed.jsonEventCount, 10);
  assert.equal(parsed.packages.find(p => p.package === 'soundisle').terminal, 'pass');
});

test('go adapter: skipped top-level test is required:false, appears in unverified and is never counted as pass', () => {
  const result = buildGoResult({ text: goPassLines(), expectedTopLevelTests: 2, postGate: { head: HEX(40), topLevelTestCount: 2 }, now: NOW });
  assert.equal(result.status, 'pass');
  assert.equal(result.gate.eligible, true);
  assert.equal(result.summary.assertionsTotal, 2);
  assert.equal(result.summary.assertionsPassed, 1);
  assert.equal(result.summary.assertionsSkipped, 1);
  const skipped = result.assertions.find(a => a.name === 'TestBeta');
  assert.equal(skipped.status, 'skip');
  assert.equal(skipped.required, false);
  assert.ok(skipped.detail.includes('needs hardware'));
  assert.ok(result.unverified.some(u => u.id === `assertion:${skipped.id}`), 'optional skip must be recorded in unverified');
  assert.ok(!result.assertions.some(a => a.name.includes('/')), 'subtests must not become assertions');
  assert.deepEqual(result.scope.evidenceLevels, ['unit', 'real-native']);
  assert.equal(result.criteria.topLevelTestCounts.subtestsExcluded, 1);
  assert.ok(result.unverified.some(u => u.id === 'real-device-listening'));
  assertZeroHuman(result);
});

test('go adapter maps a top-level failure to fail status and blockers; incomplete run without terminal event also fails', () => {
  const failing = goPassLines() + '\n' + goLines([
    { Time: '2027-01-01T16:00:02Z', Action: 'run', Package: 'soundisle', Test: 'TestGamma' },
    { Time: '2027-01-01T16:00:02Z', Action: 'output', Package: 'soundisle', Test: 'TestGamma', Output: '--- FAIL: TestGamma (0.00s)\n    gamma_test.go:5: boom at C:\\Users\\alice\\go\\file.go\n' },
    { Time: '2027-01-01T16:00:02Z', Action: 'fail', Package: 'soundisle', Test: 'TestGamma', Elapsed: 0.01 },
    { Time: '2027-01-01T16:00:02Z', Action: 'fail', Package: 'soundisle', Elapsed: 0.04 },
  ]);
  const failResult = buildGoResult({ text: failing, expectedTopLevelTests: 3, postGate: { head: HEX(40), topLevelTestCount: 3 }, now: NOW });
  assert.equal(failResult.status, 'fail');
  assert.equal(failResult.gate.eligible, false);
  const failed = failResult.assertions.find(a => a.name === 'TestGamma');
  assert.equal(failed.status, 'fail');
  assert.ok(failed.detail.includes('<local-path>'), 'failure detail must be sanitized');
  assert.ok(failResult.gate.blockers.some(b => b.includes(failed.id)));
  assertZeroHuman(failResult);

  const stuck = goLines([{ Time: '2027-01-01T16:00:00Z', Action: 'run', Package: 'soundisle', Test: 'TestStuck' }]);
  const stuckResult = buildGoResult({ text: stuck, now: NOW });
  assert.equal(stuckResult.status, 'fail');
  assert.equal(stuckResult.assertions[0].status, 'fail');
  assert.ok(stuckResult.assertions[0].detail.includes('no terminal'));
});

test('go adapter maps build-fail, count mismatch and all-skipped to non-pass states', () => {
  const buildFail = goLines([
    { Time: '2027-01-01T16:00:00Z', Action: 'build-output', ImportPath: 'soundisle', Output: '# soundisle\n' },
    { Time: '2027-01-01T16:00:00Z', Action: 'build-fail', ImportPath: 'soundisle' },
  ]);
  const b = buildGoResult({ text: buildFail, now: NOW });
  assert.equal(b.status, 'fail');
  assert.equal(b.gate.eligible, false);
  assert.ok(b.assertions.some(a => a.id.startsWith('GO-BUILD-FAIL-') && a.status === 'fail'));

  const countMismatch = buildGoResult({ text: goPassLines(), expectedTopLevelTests: 9, now: NOW });
  assert.equal(countMismatch.status, 'fail');
  assert.ok(countMismatch.assertions.some(a => a.id === 'GO-COUNT-MISMATCH' && a.status === 'fail'));

  const allSkip = goLines([
    { Time: '2027-01-01T16:00:00Z', Action: 'run', Package: 'soundisle', Test: 'TestOnlySkip' },
    { Time: '2027-01-01T16:00:00Z', Action: 'skip', Package: 'soundisle', Test: 'TestOnlySkip' },
  ]);
  const s = buildGoResult({ text: allSkip, now: NOW });
  assert.notEqual(s.status, 'pass');
  assert.equal(s.gate.eligible, false);
  assert.equal(s.summary.assertionsPassed, 0);
  assert.equal(s.summary.assertionsSkipped, 1);
});

test('go adapter emits blocked (never pass) when only plain-text log and name list exist', () => {
  const dir = tempDir();
  const log = path.join(dir, 'go-test-full.txt');
  const list = path.join(dir, 'go-test-list-full.txt');
  writeFileSync(log, 'ok  \tsoundisle\t4.196s\n?   \tsoundisle/cmd/cloudtest\t[no test files]\n', 'utf8');
  writeFileSync(list, 'TestAlpha\nTestBeta\n', 'utf8');
  const result = buildGoBlockedResult({
    reason: 'no --go-json output supplied', goLogFile: log, goListFile: list,
    postGate: { head: HEX(40), topLevelTestCount: 205 },
    packageAudit: nativePackageAuditForAdapters(), now: NOW,
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.gate.eligible, false);
  assert.equal(result.gate.automatedPass, false);
  assert.equal(result.assertions.length, 1);
  assert.equal(result.assertions[0].id, 'GO-JSON-EVIDENCE-001');
  assert.equal(result.assertions[0].status, 'skip');
  assert.equal(result.assertions[0].required, true);
  assert.ok(!result.assertions.some(a => /^Test/.test(a.name)), 'no test assertions may be fabricated');
  assert.ok(result.unverified.some(u => u.id === 'go-test-json-missing'));
  assert.equal(result.criteria.rawEvidence.structuredGoTestJson, false);
  assert.ok(result.criteria.rawEvidence.plainLogLines.some(l => l.includes('ok')));
  assert.equal(result.criteria.rawEvidence.cleanPostGateTopLevelTestCount, 205);
  assert.equal(result.package.version, '0.2.0-rc.15');
  assert.ok(result.artifacts.some(a => a.kind === 'go-test-log'));
  assert.ok(result.artifacts.some(a => a.kind === 'go-test-name-list'));
  assertZeroHuman(result);
});

// ===========================================================================
// C# adapter
// ===========================================================================
const CSHARP_VOLUME_SOURCE = [
  'static class T {', '  static void Main() {',
  '    Check(a == 1, "first check");',
  '    Check(b == 2,', '        "second check from multiline call");',
  '  }', '}',
].join('\n');
const CSHARP_DEVICE_SOURCE = ['static class T {', '  static void Main() {', '    Check(c, "device check one");', '  }', '}'].join('\n');

test('C# Check() name parser extracts literal names, including multiline calls', () => {
  const names = parseCSharpCheckNames(CSHARP_VOLUME_SOURCE);
  assert.deepEqual(names, ['first check', 'second check from multiline call']);
  assert.deepEqual(parseCSharpCheckNames(CSHARP_DEVICE_SOURCE), ['device check one']);
});

test('C# adapter emits one assertion per counted check with source-derived names and provenance', () => {
  const result = buildCSharpResult({
    volumeRaw: { checks: 2, failures: 0, exit_code: 0, note: 'compiled with csc (path omitted)' },
    deviceRaw: { checks: 1, failures: 0, exit_code: 0, note: 'compiled with csc (path omitted)' },
    volumeSourceText: CSHARP_VOLUME_SOURCE, deviceSourceText: CSHARP_DEVICE_SOURCE,
    expectedVolumeChecks: 2, expectedDeviceChecks: 1,
    packageAudit: nativePackageAuditForAdapters(), postGate: { head: HEX(40), ok: true, statusPorcelainBefore: '', statusPorcelainAfter: '', portsAfterEach: { csharp_tests: { 'udp/17838': 'free' } } },
    startedAt: NOW, finishedAt: NOW,
  });
  assert.equal(result.status, 'pass');
  assert.equal(result.gate.eligible, true);
  assert.equal(result.summary.assertionsTotal, 3);
  assert.equal(result.summary.assertionsPassed, 3);
  assert.equal(result.environment.namesProvenance.volume.namesSource, 'source-derived');
  assert.equal(result.environment.namesProvenance.device.namesSource, 'source-derived');
  const first = result.assertions.find(a => a.id === 'CS-VOL-001');
  assert.equal(first.name, 'first check');
  assert.ok(first.evidence.some(e => e.includes('raw counts from csharp-volume-routing.json')));
  assert.ok(first.evidence.some(e => e.includes('names parsed from') && e.includes('counts matched (2/2)')));
  assert.equal(result.assertions.find(a => a.id === 'CS-DEV-001').name, 'device check one');
  assert.ok(result.unverified.some(u => u.id === 'real-winforms-ui'));
  assert.equal(result.package.version, '0.2.0-rc.15');
  assert.deepEqual(result.scope.evidenceLevels, ['unit', 'real-native']);
  assertZeroHuman(result);
});

test('C# adapter falls back to ordinal aggregate-derived names when source names do not match, and maps raw failures to fail', () => {
  const mismatch = buildCSharpResult({
    volumeRaw: { checks: 2, failures: 0, exit_code: 0 },
    deviceRaw: { checks: 1, failures: 0, exit_code: 0 },
    volumeSourceText: ['Check(a, "only one name");'].join('\n'), deviceSourceText: CSHARP_DEVICE_SOURCE,
    expectedVolumeChecks: 2, expectedDeviceChecks: 1, startedAt: NOW, finishedAt: NOW,
  });
  assert.equal(mismatch.environment.namesProvenance.volume.namesSource, 'aggregate-derived');
  assert.ok(mismatch.assertions.some(a => a.id === 'CS-VOL-001' && a.name.includes('aggregate-derived')));
  assert.equal(mismatch.status, 'pass', 'raw counts still pass; only names are aggregate-derived');
  assert.equal(mismatch.summary.assertionsTotal, 3);

  const failing = buildCSharpResult({
    volumeRaw: { checks: 2, failures: 1, exit_code: 1 },
    deviceRaw: { checks: 1, failures: 0, exit_code: 0 },
    volumeSourceText: CSHARP_VOLUME_SOURCE, deviceSourceText: CSHARP_DEVICE_SOURCE,
    expectedVolumeChecks: 2, expectedDeviceChecks: 1, startedAt: NOW, finishedAt: NOW,
  });
  assert.equal(failing.status, 'fail');
  assert.equal(failing.gate.eligible, false);
  const aggregate = failing.assertions.find(a => a.id === 'CS-VOL-AGGREGATE');
  assert.equal(aggregate.status, 'fail');
  assert.ok(failing.gate.blockers.some(b => b.includes('CS-VOL-AGGREGATE')));
  const vol1 = failing.assertions.find(a => a.id === 'CS-VOL-001');
  assert.equal(vol1.status, 'skip');
  assert.equal(vol1.required, false);
  assert.equal(failing.summary.assertionsPassed, 1, 'only the clean device check passes');
  assert.equal(failing.summary.assertionsSkipped, 2);
  assert.ok(failing.unverified.some(u => u.id === 'assertion:CS-VOL-001'), 'skipped per-check cannot be claimed pass');
  assert.equal(failing.environment.namesProvenance.volume.namesSource, 'aggregate-derived');
  assertZeroHuman(failing);
});

test('C# adapter fails integrity when raw count or expected count does not match', () => {
  const result = buildCSharpResult({
    volumeRaw: { checks: 3, failures: 0, exit_code: 0 },
    deviceRaw: { checks: 1, failures: 0, exit_code: 0 },
    deviceSourceText: CSHARP_DEVICE_SOURCE,
    expectedVolumeChecks: 2, expectedDeviceChecks: 1, startedAt: NOW, finishedAt: NOW,
  });
  assert.equal(result.status, 'fail');
  assert.equal(result.gate.eligible, false);
  assert.ok(result.assertions.some(a => a.id === 'CS-VOL-001' && a.status === 'pass'), 'raw 3 checks are mapped, not rewritten');
  assert.ok(result.assertions.some(a => a.id === 'CS-VOL-COUNT-MISMATCH' && a.status === 'fail'));
  assert.equal(result.criteria.assertionCounts.volumeChecks, 3);
  assert.equal(result.summary.assertionsTotal, 5);
});

// ===========================================================================
// Native soak adapter
// ===========================================================================
function soakFixtures() {
  const summary = {
    test: 'NATIVE-SOAK-30M', mode: 'full', ok: true, requestedSeconds: 1800,
    startedAtUtc: '2027-01-01T16:00:00Z', endedAtUtc: '2027-01-01T16:30:00Z', failures: [], firstFailure: null,
    scope: 'two simulated native clients on local SFU + fake engine telemetry',
    checks: [
      { name: 'sfu.window_completed', ok: true, detail: 'measured=1800s' },
      { name: 'fake_engine.faults', ok: true, detail: 'faults=1 failed=[]' },
    ],
    package: { version: '0.2.0-rc.15', soundCoreSha256: 'e'.repeat(64), serverSha256: 'f'.repeat(64), testBinarySha256: '1'.repeat(64), soakTestSource: 'app/audio_soak_test.go' },
    sfu: { enabled: true, clients: 2, simulate: true, measuredSeconds: 1800, abortedEarly: false, summary: { packetsInDelta: 10 }, clientA: { connection: ['connecting', 'connected'], gotAudio: [{ kind: 'mic', frames: 30 }], notices: [], bad: [], errors: [] }, clientB: { connection: ['connecting', 'connected'], gotAudio: [], notices: [], bad: [], errors: [] }, statsSamples: [{ tSec: 0 }] },
    fakeEngine: { enabled: true, wallSeconds: 1802.5, exitCode: 0, summary: { ok: true, faults: [{ name: 'fault_one', ok: true }], failedChecks: [], failures: [], bandChecks: [], durationMeasuredSeconds: 1802 } },
    processSamples: [], resources: { server: { samples: 1, aliveSamples: 1, rssMB: { max: 10 } } },
    cleanup: { tempRemoved: true, ownPidsExited: true, residualPids: [], portsStateAfter: { 'udp/17838': 'free', 'tcp/17839': 'free' } },
    evidenceFiles: ['fake-engine-telemetry.json'],
  };
  const telemetry = {
    ok: true, label: 'fake-engine-30m', durationRequestedSeconds: 1800, durationMeasuredSeconds: 1802, failures: [],
    checks: [{ name: 'all_good', ok: true, detail: '' }], faults: [{ name: 'fault_one', ok: true, startSec: 60, endSec: 61, durationSec: 1 }], bandChecks: [], samples: [],
  };
  return { summary, telemetry };
}

function soakArgs(overrides = {}) {
  const { summary, telemetry } = soakFixtures();
  return {
    summary, telemetry, expectedChecks: 2, expectedFaults: 1,
    postGate: { head: HEX(40), ok: true, statusPorcelainBefore: '', statusPorcelainAfter: '', portsFinal: { 'udp/17838': 'free' } },
    packageAudit: nativePackageAuditForAdapters(),
    now: NOW,
    ...overrides,
  };
}

test('soak adapter maps N raw checks + M fault windows, preserves cleanup/package/time and gate', () => {
  const result = buildSoakResult(soakArgs());
  assert.equal(result.status, 'pass');
  assert.equal(result.gate.eligible, true);
  assert.equal(result.summary.assertionsTotal, 3);
  assert.equal(result.summary.assertionsPassed, 3);
  assert.equal(result.summary.rounds, 0);
  assert.equal(result.assertions.filter(a => a.category === 'fault-injection').length, 1);
  assert.equal(result.assertions.find(a => a.id === 'NATIVE-SOAK-001').category, 'native-sfu');
  assert.equal(result.assertions.find(a => a.id === 'NATIVE-SOAK-FAULT-001').status, 'pass');
  assert.equal(result.startedAt, '2027-01-01T16:00:00.000Z');
  assert.equal(result.finishedAt, '2027-01-01T16:30:00.000Z');
  assert.equal(result.durationMs, 1800000);
  assert.equal(result.cleanup.tempRemoved, true);
  assert.equal(result.cleanup.portsFreeAfter, true);
  assert.equal(result.cleanup.ownPidsExited, true);
  assert.equal(result.criteria.requestedSeconds, 1800);
  assert.equal(result.criteria.measuredSeconds, 1800);
  assert.equal(result.package.version, '0.2.0-rc.15');
  assert.equal(result.package.soakRun.serverSha256, 'f'.repeat(64));
  assert.ok(result.scope.evidenceLevels.includes('soak'));
  assert.ok(result.scope.faultInjection.includes('fault_one'));
  assert.ok(result.unverified.some(u => u.id === 'real-devices-and-hardware'));
  assert.ok(result.unverified.some(u => u.id === 'real-system-sound-capture'));
  assert.ok(result.unverified.some(u => u.id === 'soak-fake-engine-not-real-hardware'));
  assertZeroHuman(result);
});

test('soak adapter maps failed check, failed telemetered fault, telemetry check failure and count mismatch to non-pass', () => {
  const failedCheck = soakFixtures();
  failedCheck.summary.checks[0].ok = false;
  failedCheck.summary.ok = false;
  failedCheck.summary.failures = ['sfu.window_completed'];
  failedCheck.summary.firstFailure = 'sfu.window_completed';
  const r1 = buildSoakResult(soakArgs(failedCheck));
  assert.equal(r1.status, 'fail');
  assert.equal(r1.gate.eligible, false);
  assert.equal(r1.assertions.find(a => a.id === 'NATIVE-SOAK-001').status, 'fail');
  assert.ok(r1.gate.blockers.some(b => b.includes('NATIVE-SOAK-001')));

  const failedFault = soakFixtures();
  failedFault.telemetry.faults[0].ok = false;
  const r2 = buildSoakResult(soakArgs(failedFault));
  assert.equal(r2.status, 'fail');
  assert.equal(r2.assertions.find(a => a.id === 'NATIVE-SOAK-FAULT-001').status, 'fail');

  const telemetryCheckFailed = soakFixtures();
  telemetryCheckFailed.telemetry.checks[0].ok = false;
  const r3 = buildSoakResult(soakArgs(telemetryCheckFailed));
  assert.equal(r3.status, 'fail');
  assert.ok(r3.assertions.some(a => a.id === 'NATIVE-SOAK-TELEMETRY-CHECKS' && a.status === 'fail'));

  const countMismatch = soakFixtures();
  const r4 = buildSoakResult(soakArgs({ ...countMismatch, expectedChecks: 3 }));
  assert.equal(r4.status, 'fail');
  assert.ok(r4.assertions.some(a => a.id === 'NATIVE-SOAK-COUNT-MISMATCH' && a.status === 'fail'));

  const faultMismatch = soakFixtures();
  faultMismatch.telemetry.faults = [{ name: 'different_fault', ok: true, startSec: 1, endSec: 2, durationSec: 1 }];
  const r5 = buildSoakResult(soakArgs(faultMismatch));
  assert.equal(r5.status, 'fail');
  assert.ok(r5.assertions.some(a => a.id === 'NATIVE-SOAK-FAULT-MISMATCH' && a.status === 'fail'));
  assertZeroHuman(r3);
});

// ===========================================================================
// Native SFU mic-only smoke adapter
// ===========================================================================
const SMOKE_CHECKS = [
  { name: 'two headless clients joined local SFU', ok: true, detail: '' },
  { name: 'source enabled simulated microphone', ok: true, detail: '' },
  { name: 'viewer decoded audio frames from the mic track', ok: true, detail: "{'frames': 30, 'kind': 'mic', 't': 'gotAudio'}" },
  { name: 'mic-only mode: system-sound capture/helper intentionally skipped', ok: true, detail: '' },
];
function smokePostGate(checks = SMOKE_CHECKS, overrides = {}) {
  const functionalPass = checks.filter(c => !/intentionally skipped/i.test(c.name) && c.ok === true).length;
  const explicitSkip = checks.filter(c => /intentionally skipped/i.test(c.name)).length;
  return {
    head: HEX(40), statusPorcelainBefore: '', statusPorcelainAfter: '', ok: true, topLevelTestCount: 205,
    sfuSmoke: { ok: true, functionalPass, functionalTotal: checks.length - explicitSkip, explicitSkip, note: 'system-sound intentionally skipped and NOT verified' },
    sfuSmokeFinal: { ok: true, checks: JSON.parse(JSON.stringify(checks)) },
    portsAfterEach: { native_sfu_smoke: { 'udp/17838': 'free', 'tcp/17839': 'free', 'tcp/18081': 'free' } },
    portsFinal: { 'udp/17838': 'free', 'tcp/17839': 'free', 'tcp/18081': 'free' },
    smokeFirstFailureTriage: { attempts: ['initial', 'retry1'], error: 'local server did not produce team.json (exit 2)', cause: 'temp write denied', resolution: 'rerun with TEMP redirected', finalResult: 'PASS: 3 functional + 1 explicit skip' },
    ...overrides,
  };
}
function smokeArgs(overrides = {}) {
  return {
    smoke: { ok: true, checks: JSON.parse(JSON.stringify(SMOKE_CHECKS)) },
    postGate: smokePostGate(),
    expectedFunctionalPass: 3, expectedExplicitSkip: 1,
    packageAudit: nativePackageAuditForAdapters(), startedAt: NOW, finishedAt: NOW,
    ...overrides,
  };
}

test('smoke adapter: intentionally skipped check with raw ok:true is emitted as skip required:false, never pass', () => {
  const classified = classifySmokeChecks(SMOKE_CHECKS);
  assert.equal(classified.functionalPass, 3);
  assert.equal(classified.explicitSkip, 1);
  assert.equal(classified.functionalFail, 0);

  const result = buildSfuSmokeResult(smokeArgs());
  assert.equal(result.status, 'pass');
  assert.equal(result.gate.eligible, true);
  assert.equal(result.gate.automatedPass, true);
  assert.deepEqual(result.summary, { assertionsTotal: 4, assertionsPassed: 3, assertionsFailed: 0, assertionsSkipped: 1, clients: 0, rounds: 0 });
  const skip = result.assertions.find(a => a.id === 'NATIVE-SFU-SMOKE-004');
  assert.equal(skip.status, 'skip');
  assert.equal(skip.required, false);
  assert.equal(skip.severity, 'info');
  assert.ok(skip.detail.includes('never pass'));
  assert.ok(result.unverified.some(u => u.id === 'assertion:NATIVE-SFU-SMOKE-004'), 'optional skip must be in unverified');
  assert.ok(result.unverified.some(u => u.id === 'system-sound-capture'), 'explicit system-sound unverified entry required');
  assert.ok(!result.assertions.some(a => a.id === 'NATIVE-SFU-SMOKE-004' && a.status === 'pass'));
  assert.equal(result.cleanup.portsFreeAfterSmoke, true);
  assert.equal(result.cleanup.portsFreeFinal, true);
  assert.equal(result.environment.firstAttemptTriage.attempts.length, 2);
  assert.ok(result.criteria.firstAttemptTriage.resolution.includes('TEMP redirected'));
  assertZeroHuman(result);
});

test('smoke adapter maps a functional failure to fail/gate blockers while still treating system-sound as skip', () => {
  const functionalFail = JSON.parse(JSON.stringify(SMOKE_CHECKS));
  functionalFail[0].ok = false;
  const result = buildSfuSmokeResult({
    smoke: { ok: false, checks: functionalFail },
    postGate: smokePostGate(functionalFail),
    expectedFunctionalPass: 2, expectedExplicitSkip: 1,
    packageAudit: nativePackageAuditForAdapters(), startedAt: NOW, finishedAt: NOW,
  });
  assert.equal(result.status, 'fail');
  assert.equal(result.gate.eligible, false);
  assert.equal(result.summary.assertionsTotal, 4);
  assert.equal(result.summary.assertionsPassed, 2);
  assert.equal(result.summary.assertionsFailed, 1);
  assert.equal(result.summary.assertionsSkipped, 1);
  assert.equal(result.assertions.find(a => a.id === 'NATIVE-SFU-SMOKE-001').status, 'fail');
  assert.equal(result.assertions.find(a => a.id === 'NATIVE-SFU-SMOKE-004').status, 'skip');
  assert.ok(result.gate.blockers.some(b => b.includes('NATIVE-SFU-SMOKE-001 fail')));
  assertZeroHuman(result);

  const inconsistent = buildSfuSmokeResult({
    smoke: { ok: true, checks: JSON.parse(JSON.stringify(SMOKE_CHECKS)) },
    postGate: smokePostGate(SMOKE_CHECKS, { sfuSmoke: { ok: true, functionalPass: 3, functionalTotal: 3, explicitSkip: 0 } }),
    expectedFunctionalPass: 3, expectedExplicitSkip: 1, startedAt: NOW, finishedAt: NOW,
  });
  assert.equal(inconsistent.status, 'fail');
  assert.ok(inconsistent.assertions.some(a => a.id === 'NATIVE-SFU-SMOKE-MISMATCH' && a.status === 'fail'));
});

// ===========================================================================
// Package audit adapters
// ===========================================================================
function webAuditFixture(overrides = {}) {
  return {
    kind: 'soundisle.web.package-audit', version: 'web-test', packageDir: 'release/web-test',
    git: { branch: 'test/web', head: HEX(40), dirty: [] },
    tgz: { file: 'release/web-test.tgz', bytes: 123, sha256: HEX(64) },
    checks: { sha256sumsVerify: true, siteMatchesPackage: true, soakRunWebFilesMatch: true, containsUpdateScript: true, containsInstallBeta: true, noDeployPerformed: true },
    sha256sums: { entries: 3, allOk: true }, siteMatch: { entries: [{ ok: true }], allOk: true }, soak30mBinding: { entries: [{ ok: true }], allOk: true },
    deployment: { performed: false, note: 'built/audited only; not deployed' },
    unverified: ['real-device-listening', 'production-deployment', 'real-5-person-room'],
    ...overrides,
  };
}

test('web package audit maps each raw check; failure/deployment/git integrity is never pass', () => {
  const ok = buildWebPackageAuditResult({ audit: webAuditFixture(), startedAt: NOW, finishedAt: NOW });
  assert.equal(ok.status, 'pass');
  assert.equal(ok.gate.eligible, true);
  assert.equal(ok.summary.assertionsTotal, 6);
  assert.equal(ok.summary.assertionsPassed, 6);
  assert.equal(ok.assertions.find(a => a.id === 'WEB-PKG-SHA256SUMS-VERIFY').status, 'pass');
  assert.equal(ok.package.version, 'web-test');
  assert.equal(ok.package.archive.sha256, HEX(64));
  assert.equal(ok.package.deploymentPerformed, false);
  assert.ok(ok.unverified.some(u => u.id === 'production-deployment'));
  assert.ok(ok.unverified.some(u => u.id === 'real-5-person-room'));
  assertZeroHuman(ok);

  const failAudit = webAuditFixture();
  failAudit.checks.sha256sumsVerify = false;
  failAudit.sha256sums.allOk = false;
  const fail = buildWebPackageAuditResult({ audit: failAudit, startedAt: NOW, finishedAt: NOW });
  assert.equal(fail.status, 'fail');
  assert.equal(fail.gate.eligible, false);
  assert.equal(fail.assertions.find(a => a.id === 'WEB-PKG-SHA256SUMS-VERIFY').status, 'fail');

  const deployed = webAuditFixture();
  deployed.deployment.performed = true;
  const dep = buildWebPackageAuditResult({ audit: deployed, startedAt: NOW, finishedAt: NOW });
  assert.equal(dep.status, 'fail');
  assert.ok(dep.assertions.some(a => a.id === 'WEB-PKG-DEPLOYMENT-PERFORMED' && a.status === 'fail'));

  const dirty = webAuditFixture({ git: { branch: 'test/web', head: HEX(40), dirty: ['release/web-test'] } });
  const dr = buildWebPackageAuditResult({ audit: dirty, startedAt: NOW, finishedAt: NOW });
  assert.equal(dr.status, 'fail');
  assert.ok(dr.assertions.some(a => a.id === 'WEB-PKG-GIT-DIRTY' && a.status === 'fail'));
});

test('native package audit maps the ZIP/SoundCore hash chain and fails on tampering or mismatched expected hashes', () => {
  const f = nativePkgAuditFixture();
  const ok = buildNativePackageAuditResult({ audit: f.audit, verify: f.verify, soakSummary: f.soakSummary, startedAt: NOW, finishedAt: NOW });
  assert.equal(ok.status, 'pass');
  assert.equal(ok.gate.eligible, true);
  assert.equal(ok.summary.assertionsTotal, 13);
  assert.equal(ok.summary.assertionsPassed, 13);
  for (const id of ['NATIVE-PKG-VERIFY-OK', 'NATIVE-PKG-VERIFY-ZIP', 'NATIVE-PKG-BINARY-HASH-CHAIN', 'NATIVE-PKG-CLEAN-GATE-SOUNDCORE', 'NATIVE-PKG-SOAK-PACKAGE', 'NATIVE-PKG-NO-DEPLOY']) {
    assert.equal(ok.assertions.find(a => a.id === id)?.status, 'pass', `${id} should pass`);
  }
  assert.equal(ok.package.archive.sha256, f.zipSha);
  assert.equal(ok.package.binaries.SoundCore.sha256, f.soundCore);
  assert.equal(ok.package.deploymentPerformed, false);
  assert.ok(ok.unverified.some(u => u.id === 'real-winforms-ui'));
  assert.ok(ok.unverified.some(u => u.id === 'production-deployment'));
  assertZeroHuman(ok);

  const tampered = JSON.parse(JSON.stringify(f.verify));
  tampered.zip.sha256 = '9'.repeat(64);
  const bad = buildNativePackageAuditResult({ audit: f.audit, verify: tampered, soakSummary: f.soakSummary, startedAt: NOW, finishedAt: NOW });
  assert.equal(bad.status, 'fail');
  assert.equal(bad.gate.eligible, false);
  assert.equal(bad.assertions.find(a => a.id === 'NATIVE-PKG-VERIFY-ZIP').status, 'fail');
  assert.ok(bad.gate.blockers.some(b => b.includes('NATIVE-PKG-VERIFY-ZIP')));

  const expectedOk = buildNativePackageAuditResult({ audit: f.audit, verify: f.verify, soakSummary: f.soakSummary, expectZipSha256: f.zipSha, expectSoundCoreSha256: f.soundCore, startedAt: NOW, finishedAt: NOW });
  assert.equal(expectedOk.status, 'pass');
  assert.equal(expectedOk.summary.assertionsTotal, 15);
  const expectedBad = buildNativePackageAuditResult({ audit: f.audit, verify: f.verify, soakSummary: f.soakSummary, expectZipSha256: '9'.repeat(64), startedAt: NOW, finishedAt: NOW });
  assert.equal(expectedBad.status, 'fail');
  assert.equal(expectedBad.assertions.find(a => a.id === 'NATIVE-PKG-EXPECTED-ZIP').status, 'fail');
});

// ===========================================================================
// Accepted clean-gate wrapper
// ===========================================================================
function legacyResult({ assertions, status = 'pass', rounds = [], artifacts = [], triage = null, summary = null, git = { ...FIXED_GIT }, suiteId = 'web.legacy', scenarioId = 'LEG-01', startedAt = '2027-01-01T00:00:00.000Z', finishedAt = '2027-01-01T00:00:02.000Z', durationMs = 2000, environment = { node: 'v24.22.3' } } = {}) {
  const pass = assertions.filter(a => a.status === 'pass').length;
  const fail = assertions.filter(a => a.status === 'fail').length;
  const skip = assertions.filter(a => a.status === 'skip').length;
  return {
    schemaVersion: '1.0', kind: 'soundisle.automation.result', runId: `run-legacy-${suiteId}`, suiteId,
    ...(scenarioId ? { scenarioId } : {}), title: `legacy ${scenarioId || suiteId}`, tier: 'commit',
    startedAt, finishedAt, durationMs, status,
    git, environment,
    scope: { evidenceLevels: ['unit'], productionTouched: false, realListening: false, syntheticAudio: false, realMicrophone: false, realSpeaker: false, realBluetooth: false, realNetwork: false, faultInjection: [] },
    criteria: { command: 'legacy-command' },
    assertions, rounds, summary: summary || { assertionsTotal: assertions.length, assertionsPassed: pass, assertionsFailed: fail, assertionsSkipped: skip, clients: 0, rounds: rounds.length },
    artifacts, unverified: [{ id: 'real-device-listening', area: 'real devices', reason: 'not tested' }],
    gate: { required: true, eligible: status === 'pass', blockers: [] }, triage,
  };
}

test('accepted wrapper preserves source git/assertions/counts, rewrites artifacts, adds zero-human/package/derivedFrom', () => {
  const dir = tempDir();
  const diagRel = 'diagnostics/d.json';
  mkdirSync(path.join(dir, 'diagnostics'), { recursive: true });
  const diagText = '{"schema":3,"privacy":{"sanitized":true}}\n';
  writeFileSync(path.join(dir, 'diagnostics', 'd.json'), diagText, 'utf8');
  const source = legacyResult({
    assertions: [
      { id: 'T-1', category: 'unit', name: 'one', status: 'pass', severity: 'blocker', required: true, roundId: null },
      { id: 'T-2', category: 'unit', name: 'two', status: 'pass', severity: 'blocker', required: true, expected: { a: 1 }, actual: { b: 2 }, detail: 'measured=0.5', roundId: 'R01', evidence: ['artifacts/diagnostics/d.json'] },
    ],
    rounds: [{ roundId: 'R01', phase: 'baseline', clients: [{ id: 'C1', name: 'QA-C1', role: 'talker', extra: 'ignored in compact' }], extra: { big: 'ignored in compact' } }],
    artifacts: [{ kind: 'diagnostics', path: diagRel, sha256: sha256(diagText), redacted: true, description: 'diagnostic bundle' }],
  });
  const sourceFile = path.join(dir, 'legacy.json');
  writeFileSync(sourceFile, JSON.stringify(source), 'utf8');
  const pkg = { ecosystem: 'web', name: 'SoundIsle Web', version: 'web-test', archive: { kind: 'tgz', path: 'release/web-test.tgz', bytes: 1, sha256: HEX(64) }, deploymentPerformed: false };
  const envelope = wrapAcceptedSource({
    source, sourceFile, sourceDir: dir, sourceDirRel: 'tmp/src', packageInfo: pkg, now: NOW,
    expected: { assertionsTotal: 2, rounds: 1 },
  });
  assert.equal(envelope.status, 'pass');
  assert.equal(envelope.gate.eligible, true);
  assert.equal(envelope.tier, 'release');
  assert.deepEqual(envelope.git, FIXED_GIT, 'original git snapshot preserved');
  assert.deepEqual(envelope.summary, { assertionsTotal: 2, assertionsPassed: 2, assertionsFailed: 0, assertionsSkipped: 0, clients: 1, rounds: 1 });
  assert.equal(envelope.assertions[0].id, 'T-1');
  assert.equal(envelope.assertions[1].required, true);
  assert.deepEqual(envelope.assertions[1].expected, { a: 1 });
  assert.deepEqual(envelope.assertions[1].actual, { b: 2 });
  assert.equal(envelope.assertions[1].detail, 'measured=0.5');
  assert.equal(envelope.rounds[0].roundId, 'R01');
  assert.equal(envelope.rounds[0].projection, 'compact');
  assert.equal(envelope.rounds[0].extra, undefined, 'compact round omits heavy source payload');
  assert.deepEqual(envelope.rounds[0].clients, [{ id: 'C1', name: 'QA-C1', role: 'talker' }]);
  assert.equal(envelope.criteria.sourceTier, 'commit');
  assert.equal(envelope.criteria.sourceSummary.assertionsTotal, 2);
  assert.equal(envelope.environment.derivedFrom.rerun, false);
  assert.ok(envelope.environment.derivedFrom.note.includes('no browser'));
  assert.ok(envelope.criteria.note.includes('NOT re-executed'));
  assert.equal(envelope.package.version, 'web-test');
  const rewritten = envelope.artifacts.find(a => a.kind === 'diagnostics');
  assert.equal(rewritten.path, 'tmp/src/diagnostics/d.json');
  assert.equal(rewritten.sha256, sha256(diagText));
  assert.ok(envelope.artifacts.some(a => a.kind === 'source-result'));
  assert.equal(envelope.criteria.artifactVerification.rewritten, 1);
  assert.equal(envelope.criteria.artifactVerification.shaMismatches, 0);
  assertZeroHuman(envelope);
});

test('accepted wrapper never upgrades source failure/mismatch and canonicalizes triage buckets', () => {
  const dir = tempDir();
  const failing = legacyResult({
    status: 'fail',
    assertions: [
      { id: 'F-1', category: 'unit', name: 'failed one', status: 'fail', severity: 'blocker', required: true, roundId: null },
      { id: 'F-2', category: 'unit', name: 'passed one', status: 'pass', severity: 'blocker', required: true, roundId: null },
    ],
  });
  const file = path.join(dir, 'failing.json');
  writeFileSync(file, JSON.stringify(failing), 'utf8');
  const failEnv = wrapAcceptedSource({ source: failing, sourceFile: file, sourceDir: dir, sourceDirRel: 'tmp/src', now: NOW });
  assert.equal(failEnv.status, 'fail');
  assert.equal(failEnv.gate.eligible, false);
  assert.ok(failEnv.gate.blockers.some(b => b.includes('F-1')));

  const liar = legacyResult({ status: 'fail', assertions: [{ id: 'L-1', category: 'unit', name: 'looks green', status: 'pass', severity: 'blocker', required: true, roundId: null }] });
  const liarEnv = wrapAcceptedSource({ source: liar, now: NOW });
  assert.equal(liarEnv.status, 'fail', 'non-pass source status must not become pass');
  assert.ok(liarEnv.assertions.some(a => a.id === 'WRAP-SOURCE-STATUS' && a.status === 'fail'));
  assert.equal(liarEnv.gate.eligible, false);

  const badSummary = legacyResult({ assertions: [{ id: 'S-1', category: 'unit', name: 'one', status: 'pass', severity: 'blocker', required: true, roundId: null }], summary: { assertionsTotal: 5, assertionsPassed: 5, assertionsFailed: 0, assertionsSkipped: 0, clients: 0, rounds: 0 } });
  const badEnv = wrapAcceptedSource({ source: badSummary, now: NOW });
  assert.equal(badEnv.status, 'fail');
  assert.ok(badEnv.assertions.some(a => a.id === 'WRAP-SUMMARY-MISMATCH' && a.status === 'fail'));

  const withTriage = legacyResult({
    assertions: [{ id: 'T-1', category: 'unit', name: 'one', status: 'pass', severity: 'blocker', required: true, roundId: null }],
    triage: { performed: true, buckets: [{ bucket: 'TEST-EXPECTATION', owner: 'qa', severity: 'minor', assertionIds: ['T-1'], nextAction: 'adjust expectation' }] },
  });
  const triageEnv = wrapAcceptedSource({ source: withTriage, now: NOW });
  assert.ok(triageEnv.triage);
  assert.equal(triageEnv.triage.buckets[0].bucket, 'EXPECTATION');
  assert.ok(TRIAGE_BUCKETS.includes(triageEnv.triage.buckets[0].bucket));
  assertZeroHuman(triageEnv);
});

function e2eScenarioFixture(scenarioId, headSuffix) {
  const diagText = `{"scenario":"${scenarioId}"}\n`;
  return legacyResult({
    suiteId: 'web.e2e', scenarioId, status: 'pass',
    git: { branch: 'test/web-audio-v18', head: `${headSuffix}${'0'.repeat(40 - headSuffix.length)}`, dirty: [] },
    assertions: [
      { id: 'A-1', category: 'rtp', name: 'first', status: 'pass', severity: 'blocker', required: true, roundId: 'R01' },
      { id: 'A-2', category: 'rtp', name: 'second', status: 'pass', severity: 'blocker', required: true, roundId: 'R01' },
    ],
    rounds: [{ roundId: 'R01', phase: 'baseline', startedAt: '2027-01-01T00:00:00.000Z', clients: [{ id: 'T1', name: 'QA-T1', role: 'talker' }, { id: 'Q3', name: 'QA-Q3', role: 'quiet' }], extra: { huge: 'x'.repeat(100) } }],
    artifacts: [{ kind: 'diagnostics', path: `diagnostics/${scenarioId}-R01.json`, sha256: sha256(diagText), redacted: true, description: 'diag' }],
    startedAt: '2027-01-01T00:00:00.000Z', finishedAt: '2027-01-01T00:00:02.000Z',
  });
}

test('E2E aggregate copies all scenario assertions and rounds, prefixes ids, counts exports and preserves workspace head', () => {
  const dir = tempDir();
  mkdirSync(path.join(dir, 'diagnostics'), { recursive: true });
  const scenarioResults = ['WEB-E2E-01', 'WEB-E2E-02'].map((id, i) => {
    const diagText = `{"scenario":"${id}"}\n`;
    writeFileSync(path.join(dir, 'diagnostics', `${id}-R01.json`), diagText, 'utf8');
    const source = e2eScenarioFixture(id, `2${i}345678`);
    const file = path.join(dir, `${id}.json`);
    writeFileSync(file, JSON.stringify(source), 'utf8');
    return { source, file, sha: sha256(JSON.stringify(source)) };
  });
  const summary = {
    kind: 'soundisle.automation.phase2-summary', schemaVersion: '1.0', generatedAt: '2027-01-01T00:00:10.000Z',
    workspaceBranch: 'test/web-audio-v18', workspaceHead: 'a88d7ad7dd2d9f241d4758f9d7841fd10febfbd5', workspaceDirty: [],
    totals: { scenarios: 2, pass: 2, fail: 0, error: 0, blocked: 0, assertionsTotal: 4, assertionsPassed: 4, assertionsFailed: 0 },
  };
  const summaryFile = path.join(dir, 'summary.json');
  writeFileSync(summaryFile, JSON.stringify(summary), 'utf8');
  const pkg = { ecosystem: 'web', name: 'SoundIsle Web', version: 'web-test', deploymentPerformed: false };
  const result = buildE2EAggregate({
    scenarioResults, summary, e2eDir: dir, e2eDirRel: 'tests/tmp-e2e', summaryFile, packageInfo: pkg,
    now: NOW, expected: { assertionsTotal: 4, rounds: 2, exports: 2 },
  });
  assert.equal(result.status, 'pass');
  assert.equal(result.gate.eligible, true);
  assert.deepEqual(result.summary, { assertionsTotal: 4, assertionsPassed: 4, assertionsFailed: 0, assertionsSkipped: 0, clients: 2, rounds: 2 });
  assert.deepEqual(result.assertions.map(a => a.id), ['WEB-E2E-01:A-1', 'WEB-E2E-01:A-2', 'WEB-E2E-02:A-1', 'WEB-E2E-02:A-2']);
  assert.deepEqual(result.rounds.map(r => r.roundId), ['WEB-E2E-01:R01', 'WEB-E2E-02:R01']);
  assert.equal(result.rounds[0].projection, 'compact');
  assert.equal(result.rounds[0].extra, undefined);
  assert.equal(result.criteria.aggregate.exports, 2);
  assert.equal(result.criteria.aggregate.rounds, 2);
  assert.equal(result.criteria.aggregate.scenarios, 2);
  assert.deepEqual(result.git, { branch: 'test/web-audio-v18', head: summary.workspaceHead, dirty: [] });
  assert.equal(result.criteria.perScenario[0].head, scenarioResults[0].source.git.head);
  assert.equal(result.environment.derivedFrom.rerun, false);
  assert.equal(result.environment.aggregateSummary.totals.assertionsTotal, 4);
  const diagArtifacts = result.artifacts.filter(a => a.kind === 'diagnostics');
  assert.equal(diagArtifacts.length, 2);
  assert.ok(diagArtifacts.every(a => a.path.startsWith('tests/tmp-e2e/diagnostics/')));
  assert.equal(result.artifacts.filter(a => a.kind === 'source-result').length, 2);
  assert.ok(result.artifacts.some(a => a.kind === 'e2e-aggregate-summary'));
  assertZeroHuman(result);
});

// ===========================================================================
// Final gate aggregator
// ===========================================================================
const PASS_SCOPE = { evidenceLevels: ['unit'], productionTouched: false, realListening: false, syntheticAudio: false, realMicrophone: false, realSpeaker: false, realBluetooth: false, realNetwork: false, faultInjection: [] };

function passEnvelope({ suiteId, scenarioId = '', assertions = 2, criteria = {}, optionalSkip = false }) {
  const r = createResult({
    suiteId, ...(scenarioId ? { scenarioId } : {}), title: `fixture ${suiteId}`, tier: 'release',
    git: { branch: 'test/fixture', head: HEX(40), dirty: [] }, scope: PASS_SCOPE, criteria,
    unverified: [{ id: 'real-device-listening', area: 'real devices', reason: 'not tested' }],
    startedAt: '2027-01-01T00:00:00Z',
  });
  for (let i = 0; i < assertions; i++) {
    const skip = optionalSkip && i === assertions - 1;
    recordAssertion(r, { id: `A-${i + 1}`, category: 'unit', name: `assertion ${i + 1}`, status: skip ? 'skip' : 'pass', severity: skip ? 'info' : 'blocker', required: !skip, ...(skip ? { detail: 'optional skip, not a pass' } : {}) });
  }
  return finalizeResult(r, { finishedAt: '2027-01-01T00:00:01Z' });
}

function blockedGoEnvelope() {
  const r = createResult({
    suiteId: 'native.go', title: 'fixture native.go blocked', tier: 'release',
    git: { branch: 'test/native', head: HEX(40), dirty: [] },
    scope: { ...PASS_SCOPE, evidenceLevels: ['unit', 'real-native'], syntheticAudio: true },
    environment: { evidenceGap: { code: 'GO_TEST_JSON_MISSING', reason: 'no --go-json output supplied', nameListCount: 205, cleanPostGateTopLevelTestCount: 205, structuredGoTestJson: false } },
    criteria: { rawEvidence: { structuredGoTestJson: false } }, unverified: [{ id: 'go-test-json-missing', area: 'go per-test', reason: 'missing raw go test -json' }],
    startedAt: '2027-01-01T00:00:00Z',
  });
  recordAssertion(r, { id: 'GO-JSON-EVIDENCE-001', category: 'evidence', name: 'go test -json per-test evidence', status: 'skip', severity: 'blocker', required: true, detail: 'structured evidence missing; never pass' });
  return finalizeResult(r, { finishedAt: '2027-01-01T00:00:01Z' });
}

function buildAggregatorFixture({ blockedGo = false, omitInterop = false, miniFail = false, tamperNode = false, privacyFinding = false } = {}) {
  const dir = tempDir('si-agg-');
  const envelopesDir = path.join(dir, 'envelopes');
  const finalDir = path.join(dir, 'final');
  mkdirSync(envelopesDir, { recursive: true });
  mkdirSync(finalDir, { recursive: true });
  const specs = [
    ['web.node.json', passEnvelope({ suiteId: 'web.node', assertions: 2 })],
    ['web.chrome.json', passEnvelope({ suiteId: 'web.chrome', assertions: 2, criteria: { rawSummary: { suitesTotal: 1, suitesPassed: 1, assertionsTotal: 2, assertionsPassed: 2, assertionsFailed: 0, safetyPassed: 1, safetyFailed: 0, suitesFailed: 0, suitesErrored: 0, exitCode: 0 } } })],
    ['web.e2e.json', passEnvelope({ suiteId: 'web.e2e', scenarioId: 'ALL-11', assertions: 2, criteria: { aggregate: { scenarios: 2, pass: 2, assertionsTotal: 2, assertionsPassed: 2, assertionsFailed: 0, assertionsSkipped: 0, rounds: 1, exports: 0 } } })],
    ['web.relay-poc.json', passEnvelope({ suiteId: 'web.e2e', scenarioId: 'RELAY-POC', assertions: 1 })],
    ['web.soak-30m.json', passEnvelope({ suiteId: 'web.soak', scenarioId: 'WEB-SOAK-30M', assertions: 2, criteria: { sourceSummary: { rounds: 1 } } })],
    ['web.mini.json', miniFail
      ? (() => { const r = createResult({ suiteId: 'web.soak', scenarioId: 'WEB-SMOKE-MINI', title: 'fixture mini fail', tier: 'release', git: { branch: 'test/fixture', head: HEX(40), dirty: [] }, scope: PASS_SCOPE, startedAt: '2027-01-01T00:00:00Z' }); recordAssertion(r, { id: 'M-1', category: 'unit', name: 'mini fail', status: 'fail', severity: 'blocker', required: true }); return finalizeResult(r, { finishedAt: '2027-01-01T00:00:01Z' }); })()
      : passEnvelope({ suiteId: 'web.soak', scenarioId: 'WEB-SMOKE-MINI', assertions: 2, criteria: { sourceSummary: { rounds: 1 } } })],
    ['web.interop-legacy.json', passEnvelope({ suiteId: 'interop.web-native', scenarioId: 'INTEROP-01', assertions: 1 })],
    ['native.go.json', blockedGo ? blockedGoEnvelope() : passEnvelope({ suiteId: 'native.go', assertions: 2 })],
    ['native.csharp.json', passEnvelope({ suiteId: 'native.csharp', assertions: 2, criteria: { rawEvidence: {} } })],
    ['native.soak.json', passEnvelope({ suiteId: 'native.soak', scenarioId: 'NATIVE-SOAK-30M', assertions: 2 })],
    ['native.sfu-smoke.json', passEnvelope({ suiteId: 'native.sfu-smoke', scenarioId: 'MIC-ONLY', assertions: 4, optionalSkip: true })],
    ['web.package-audit.json', passEnvelope({ suiteId: 'web.package-audit', assertions: 2 })],
    ['native.package-audit.json', passEnvelope({ suiteId: 'native.package-audit', assertions: 2 })],
  ];
  for (const [name, raw] of specs) {
    const obj = JSON.parse(JSON.stringify(raw));
    if (name === 'web.node.json' && tamperNode) { obj.humanTest = true; obj.environment = { ...(obj.environment || {}), note: 'http://127.0.0.1:4321' }; }
    writeFileSync(path.join(envelopesDir, name), JSON.stringify(obj, null, 2) + '\n', 'utf8');
  }
  if (!omitInterop) {
    for (const [id, suiteId, scenarioId] of [['interop-5mix-2w3n', 'interop.web-native', 'INTEROP-5MIX-2W3N'], ['interop-5mix-3w2n', 'interop.web-native', 'INTEROP-5MIX-3W2N']]) {
      const env = passEnvelope({ suiteId, scenarioId, assertions: 3 });
      writeFileSync(path.join(finalDir, `${id}.json`), JSON.stringify(env, null, 2) + '\n', 'utf8');
    }
    writeFileSync(path.join(finalDir, 'interop-5mix-privacy-scan.json'), JSON.stringify({ ok: true, files: [{ file: 'interop-5mix-2w3n.json', findings: [] }] }, null, 2), 'utf8');
  }
  const scanFiles = [{ file: 'fixture.json', bytes: 1, sha256: HEX(64), findings: privacyFinding ? [{ path: '$.x', kind: 'ipv4' }] : [] }];
  const privacyScanFile = path.join(dir, 'privacy-scan.json');
  writeFileSync(privacyScanFile, JSON.stringify({ kind: 'soundisle.automation.privacy-scan', rules: 'fixture', files: scanFiles, ok: !privacyFinding }, null, 2), 'utf8');
  const missing = name => path.join(dir, 'missing', name);
  const webEvidence = {
    summaryJson: missing('summary.json'), summaryMd: missing('summary.md'), webPackageAudit: missing('web-package-audit.json'),
    node: missing('node-tests.json'), e2eSummary: missing('e2e-summary.json'), relayPoc: missing('RELAY-POC.json'),
    soak: missing('WEB-SOAK-30M.json'), mini: missing('WEB-SMOKE-MINI.json'), interopLegacy: missing('web-native-interop.json'),
  };
  const summary = buildFinalGateSummary({
    envelopesDir, finalDir, privacyScanFile, interopScanFile: path.join(finalDir, 'interop-5mix-privacy-scan.json'),
    phase5SummaryFile: missing('phase5-summary.json'), nativeEvidenceDir: path.join(dir, 'native-evidence'), webEvidence, now: NOW,
  });
  return { summary, dir, envelopesDir, finalDir };
}

test('final aggregator passes only when every required gate (including interop-5mix and privacy) passes', () => {
  const { summary } = buildAggregatorFixture();
  assert.equal(summary.kind, 'soundisle.final-release-gate-summary');
  assert.equal(summary.overall.status, 'pass');
  assert.equal(summary.overall.automatedPass, true);
  assert.equal(summary.overall.automatedStatus, 'automated-pass');
  assert.equal(summary.overall.humanListening, 'unverified');
  assert.equal(summary.overall.requiredGates, ENVELOPE_GATES.length + INTEROP_5MIX_GATES.length + 1);
  assert.equal(summary.overall.gatesPassed, summary.overall.requiredGates);
  assert.deepEqual(summary.overall.blockers, []);
  assert.equal(summary.overall.realPersonSpotCheck.performed, false);
  assert.equal(summary.zeroHumanPolicy.humanTest, false);
  assert.equal(summary.zeroHumanPolicy.realListening, false);
  assert.equal(summary.zeroHumanPolicy.productionTouched, false);
  assert.equal(summary.zeroHumanPolicy.productionRoomTouched, false);
  assert.equal(summary.zeroHumanPolicy.humanListening.status, 'unverified');
  assert.equal(summary.zeroHumanPolicy.humanListening.note, HUMAN_TEST_POLICY.note);
  for (const g of Object.values(summary.gates)) {
    assert.equal(g.humanListening, 'unverified', `${g.key} humanListening`);
    assert.equal(g.automatedPass, g.status === 'pass' && g.key !== 'privacy' ? g.automatedPass : g.automatedPass);
  }
  assert.equal(summary.gates.privacy.status, 'pass');
  assert.equal(summary.gates.privacy.counts.finalEnvelopeFindings, 0);
  assert.equal(summary.gates.interop5mix2w3n.status, 'pass');
  assert.equal(summary.gates.interop5mix2w3n.assertions, '3/3');
  assert.equal(summary.gates.mini.assertions, '2/2');
  assert.ok(summary.unverified.some(u => u.id === 'real-device-listening'));
  assert.ok(summary.unverified.some(u => u.id === 'assertion:A-4'), 'native sfu smoke optional skip surfaces in unverified union');
  assert.ok(Array.isArray(summary.evidenceGaps) && summary.evidenceGaps.length === 0);
  assert.ok(Array.isArray(summary.acceptedTriage));
  assert.equal(summary.deployment.performed, false);
});

test('final aggregator treats blocked Go evidence and missing interop-5mix as blocked/not pass', () => {
  const { summary } = buildAggregatorFixture({ blockedGo: true, omitInterop: true });
  assert.equal(summary.overall.status, 'blocked');
  assert.equal(summary.overall.automatedPass, false);
  assert.equal(summary.overall.automatedStatus, 'automated-fail');
  assert.ok(summary.overall.blockers.some(b => b.startsWith('nativeGo: blocked')));
  assert.ok(summary.overall.blockers.some(b => b.startsWith('interop5mix2w3n: missing')));
  assert.ok(summary.overall.blockers.some(b => b.startsWith('interop5mix3w2n: missing')));
  assert.equal(summary.gates.nativeGo.status, 'blocked');
  assert.equal(summary.gates.nativeGo.automatedPass, false);
  assert.equal(summary.gates.interop5mix2w3n.status, 'missing');
  assert.equal(summary.gates.interop5mix3w2n.assertions, '0/0');
  assert.ok(summary.evidenceGaps.some(g => g.id === 'go-test-json' && g.blocking === true));
  assert.ok(summary.evidenceGaps.filter(g => g.id.startsWith('interop-5mix-')).length === 2);
  assert.equal(summary.overall.gatesPassed, summary.overall.requiredGates - 3);
  // zero-human policy still enforced on blocked aggregate
  assert.equal(summary.zeroHumanPolicy.humanListening.status, 'unverified');
});

test('final aggregator maps hard gate failures, invalid/privacy-tampered envelopes and privacy scan findings to fail/not pass', () => {
  const failed = buildAggregatorFixture({ miniFail: true }).summary;
  assert.equal(failed.overall.status, 'fail');
  assert.equal(failed.overall.automatedPass, false);
  assert.equal(failed.overall.automatedStatus, 'automated-fail');
  assert.equal(failed.gates.mini.status, 'fail');
  assert.ok(failed.overall.blockers.some(b => b.startsWith('mini: fail')));
  assert.ok(failed.triage.open.some(t => t.gate === 'mini' && t.status === 'fail'));

  const tampered = buildAggregatorFixture({ tamperNode: true }).summary;
  assert.equal(tampered.overall.status, 'fail');
  assert.equal(tampered.overall.automatedPass, false);
  assert.equal(tampered.gates.node.status, 'invalid');
  assert.equal(tampered.gates.node.automatedPass, false);
  assert.ok(tampered.gates.node.notes.some(n => n.includes('validateResult failed') || n.includes('privacyFindings=')));
  assert.equal(tampered.gates.privacy.status, 'fail');
  assert.ok(tampered.gates.privacy.counts.finalEnvelopeFindings > 0);

  const scanFail = buildAggregatorFixture({ privacyFinding: true }).summary;
  assert.equal(scanFail.gates.privacy.status, 'fail');
  assert.equal(scanFail.overall.status, 'fail');
  assert.equal(scanFail.overall.automatedPass, false);

  assert.equal(tampered.overall.realPersonSpotCheck.performed, false);
});
