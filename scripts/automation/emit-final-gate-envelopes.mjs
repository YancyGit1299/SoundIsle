#!/usr/bin/env node
// Emit all unified final-gate result envelopes (and the final release-gate
// summary) from existing clean-gate evidence. No tests/browsers/SFU/native
// binaries/soaks are executed here: this CLI only converts and validates
// already recorded evidence.
//
// Usage (from the web repo; all paths below are defaults):
//   node scripts/automation/emit-final-gate-envelopes.mjs \
//     --native-branch test/native-audio-rc14 \
//     [--go-json <clean-clone>/go-test.json] \
//     [--native-head <sha>] [--native-dirty ""] \
//     [--strict] [--aggregate-only] [--no-aggregate]
//
// Outputs:
//   tests/browser/results/final/envelopes/*.json
//   tests/browser/results/final/release-gate-summary.json
//
// Exit codes: 0 = envelopes/summary emitted (even if some gate is blocked/fail;
// read overall.status in the summary), 1 = strict mode and overall fail,
// 2 = emission/integrity error, 3 = strict mode and overall blocked.
import path from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import {
  DEFAULT_ENVELOPES_DIR, DEFAULT_FINAL_DIR, DEFAULT_NATIVE_EVIDENCE, REPO_ROOT, artifactPathFor, cliValue,
  parseArgs, privacyFindings, readJsonFile, resolveFrom, validateResult, sha256File,
} from './adapters/lib.mjs';
import { runChromeAdapter } from './adapters/chrome-to-result.mjs';
import { runGoAdapter } from './adapters/native-go-to-result.mjs';
import { runCSharpAdapter } from './adapters/native-csharp-to-result.mjs';
import { runSoakAdapter } from './adapters/native-soak-to-result.mjs';
import { runSfuSmokeAdapter } from './adapters/native-sfu-smoke-to-result.mjs';
import { runPackageAuditAdapter } from './adapters/package-audit-to-result.mjs';
import { runAcceptedWrapper } from './adapters/accepted-gate-to-result.mjs';
import { aggregatorExitCode, runAggregator } from './adapters/release-gate-summary.mjs';

const EXPECTED_ENVELOPES = [
  'web.chrome.json', 'native.go.json', 'native.csharp.json', 'native.soak.json', 'native.sfu-smoke.json',
  'web.package-audit.json', 'native.package-audit.json',
  'web.node.json', 'web.e2e.json', 'web.mini.json', 'web.relay-poc.json', 'web.soak-30m.json', 'web.interop-legacy.json',
];

function verifyEnvelope(file) {
  if (!existsSync(file)) throw new Error(`expected envelope missing after adapter run: ${artifactPathFor(file)}`);
  const raw = readJsonFile(file);
  validateResult(raw);
  const findings = privacyFindings(raw);
  if (findings.length) throw new Error(`envelope privacy check failed for ${artifactPathFor(file)}: ${findings.slice(0, 8).map(f => `${f.path}(${f.kind})`).join(', ')}`);
  return { file: artifactPathFor(file), status: raw.status, assertions: `${raw.summary.assertionsPassed}/${raw.summary.assertionsTotal}`, gateEligible: raw.gate.eligible, automatedPass: raw.gate.automatedPass, humanListening: raw.gate.humanListening, sha256: sha256File(file), bytes: raw ? undefined : undefined };
}

function collectOptions(args) {
  const outDir = cliValue(args, 'outDir') ? resolveFrom(REPO_ROOT, cliValue(args, 'outDir')) : DEFAULT_ENVELOPES_DIR;
  const finalDir = cliValue(args, 'finalDir') ? resolveFrom(REPO_ROOT, cliValue(args, 'finalDir')) : DEFAULT_FINAL_DIR;
  const nativeEvidence = cliValue(args, 'nativeEvidence') ? resolveFrom(REPO_ROOT, cliValue(args, 'nativeEvidence')) : DEFAULT_NATIVE_EVIDENCE;
  const base = {
    outDir, finalDir, nativeEvidence,
    nativeHead: cliValue(args, 'nativeHead'),
    nativeBranch: cliValue(args, 'nativeBranch'),
    nativeDirty: cliValue(args, 'nativeDirty'),
    now: cliValue(args, 'now'),
  };
  // strip undefined so adapters use evidence defaults
  for (const k of Object.keys(base)) if (base[k] === undefined) delete base[k];
  return base;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const opts = collectOptions(args);
  const outDir = opts.outDir;
  const finalDir = opts.finalDir;
  const nativeEvidence = opts.nativeEvidence;

  const common = {
    ...opts,
    ...(cliValue(args, 'packageAudit') ? { packageAudit: resolveFrom(REPO_ROOT, cliValue(args, 'packageAudit')) } : {}),
    ...(cliValue(args, 'postGate') ? { postGate: resolveFrom(REPO_ROOT, cliValue(args, 'postGate')) } : {}),
    ...(cliValue(args, 'soakSummary') ? { soakSummary: resolveFrom(REPO_ROOT, cliValue(args, 'soakSummary')) } : {}),
  };
  const chromeArgs = {
    ...common,
    ...(cliValue(args, 'summary') ? { summary: resolveFrom(REPO_ROOT, cliValue(args, 'summary')) } : {}),
    ...(cliValue(args, 'summaryMd') ? { summaryMd: resolveFrom(REPO_ROOT, cliValue(args, 'summaryMd')) } : {}),
    ...(cliValue(args, 'webPackageAudit') ? { webPackageAudit: resolveFrom(REPO_ROOT, cliValue(args, 'webPackageAudit')) } : {}),
    ...(cliValue(args, 'chromeHead') ? { chromeHead: cliValue(args, 'chromeHead') } : {}),
    ...(cliValue(args, 'chromeBranch') ? { chromeBranch: cliValue(args, 'chromeBranch') } : {}),
    ...(args.chromeDirty !== undefined ? { chromeDirty: cliValue(args, 'chromeDirty') } : {}),
  };
  const goArgs = {
    ...common,
    ...(cliValue(args, 'goJson') ? { goJson: resolveFrom(REPO_ROOT, cliValue(args, 'goJson')) } : {}),
    ...(cliValue(args, 'goLog') ? { goLog: resolveFrom(REPO_ROOT, cliValue(args, 'goLog')) } : {}),
    ...(cliValue(args, 'goList') ? { goList: resolveFrom(REPO_ROOT, cliValue(args, 'goList')) } : {}),
    ...(cliValue(args, 'expectTopLevelTests') ? { expectTopLevelTests: cliValue(args, 'expectTopLevelTests') } : {}),
    ...(args.noEnforcePostGateCount === true ? { noEnforcePostGateCount: true } : {}),
  };
  const csharpArgs = {
    ...common,
    ...(cliValue(args, 'volume') ? { volume: resolveFrom(REPO_ROOT, cliValue(args, 'volume')) } : {}),
    ...(cliValue(args, 'device') ? { device: resolveFrom(REPO_ROOT, cliValue(args, 'device')) } : {}),
    ...(cliValue(args, 'volumeSource') ? { volumeSource: resolveFrom(REPO_ROOT, cliValue(args, 'volumeSource')) } : {}),
    ...(cliValue(args, 'deviceSource') ? { deviceSource: resolveFrom(REPO_ROOT, cliValue(args, 'deviceSource')) } : {}),
    ...(cliValue(args, 'expectVolumeChecks') ? { expectVolumeChecks: cliValue(args, 'expectVolumeChecks') } : {}),
    ...(cliValue(args, 'expectDeviceChecks') ? { expectDeviceChecks: cliValue(args, 'expectDeviceChecks') } : {}),
  };
  const soakArgs = {
    ...common,
    ...(cliValue(args, 'soakFile') ? { summary: resolveFrom(REPO_ROOT, cliValue(args, 'soakFile')) } : {}),
    ...(cliValue(args, 'telemetry') ? { telemetry: resolveFrom(REPO_ROOT, cliValue(args, 'telemetry')) } : {}),
    ...(cliValue(args, 'expectChecks') ? { expectChecks: cliValue(args, 'expectChecks') } : {}),
    ...(cliValue(args, 'expectFaults') ? { expectFaults: cliValue(args, 'expectFaults') } : {}),
  };
  const smokeArgs = {
    ...common,
    ...(cliValue(args, 'smoke') ? { smoke: resolveFrom(REPO_ROOT, cliValue(args, 'smoke')) } : {}),
    ...(cliValue(args, 'expectFunctionalPass') ? { expectFunctionalPass: cliValue(args, 'expectFunctionalPass') } : {}),
    ...(cliValue(args, 'expectExplicitSkip') ? { expectExplicitSkip: cliValue(args, 'expectExplicitSkip') } : {}),
  };
  const packageArgs = {
    ...common,
    ...(cliValue(args, 'webAudit') ? { webAudit: resolveFrom(REPO_ROOT, cliValue(args, 'webAudit')) } : {}),
    ...(cliValue(args, 'nativeAudit') ? { nativeAudit: resolveFrom(REPO_ROOT, cliValue(args, 'nativeAudit')) } : {}),
    ...(cliValue(args, 'nativeVerify') ? { nativeVerify: resolveFrom(REPO_ROOT, cliValue(args, 'nativeVerify')) } : {}),
    ...(cliValue(args, 'expectZipSha256') ? { expectZipSha256: cliValue(args, 'expectZipSha256') } : {}),
    ...(cliValue(args, 'expectSoundCoreSha256') ? { expectSoundCoreSha256: cliValue(args, 'expectSoundCoreSha256') } : {}),
    ...(cliValue(args, 'webHead') ? { webHead: cliValue(args, 'webHead') } : {}),
    ...(cliValue(args, 'webBranch') ? { webBranch: cliValue(args, 'webBranch') } : {}),
    ...(args.webDirty !== undefined ? { webDirty: cliValue(args, 'webDirty') } : {}),
  };
  const acceptedArgs = {
    ...common,
    ...(cliValue(args, 'webPackageAudit') ? { webPackageAudit: resolveFrom(REPO_ROOT, cliValue(args, 'webPackageAudit')) } : {}),
    ...(cliValue(args, 'node') ? { node: resolveFrom(REPO_ROOT, cliValue(args, 'node')) } : {}),
    ...(cliValue(args, 'e2eDir') ? { e2eDir: resolveFrom(REPO_ROOT, cliValue(args, 'e2eDir')) } : {}),
    ...(cliValue(args, 'mini') ? { mini: resolveFrom(REPO_ROOT, cliValue(args, 'mini')) } : {}),
    ...(cliValue(args, 'relayPoc') ? { relayPoc: resolveFrom(REPO_ROOT, cliValue(args, 'relayPoc')) } : {}),
    ...(cliValue(args, 'soakAccepted') ? { soak: resolveFrom(REPO_ROOT, cliValue(args, 'soakAccepted')) } : {}),
    ...(cliValue(args, 'interopLegacy') ? { interopLegacy: resolveFrom(REPO_ROOT, cliValue(args, 'interopLegacy')) } : {}),
    ...(cliValue(args, 'interop5mix2w3n') ? { interop5mix2w3n: resolveFrom(REPO_ROOT, cliValue(args, 'interop5mix2w3n')) } : {}),
    ...(cliValue(args, 'interop5mix3w2n') ? { interop5mix3w2n: resolveFrom(REPO_ROOT, cliValue(args, 'interop5mix3w2n')) } : {}),
    ...(args.fullRounds === true ? { fullRounds: true } : {}),
    ...(cliValue(args, 'now') ? { now: cliValue(args, 'now') } : {}),
    ...(cliValue(args, 'nativeHead') ? { nativeHead: cliValue(args, 'nativeHead') } : {}),
    ...(cliValue(args, 'nativeBranch') ? { nativeBranch: cliValue(args, 'nativeBranch') } : {}),
  };
  const aggregateArgs = {
    ...common,
    ...(cliValue(args, 'privacyScan') ? { privacyScan: resolveFrom(REPO_ROOT, cliValue(args, 'privacyScan')) } : {}),
    ...(cliValue(args, 'interopPrivacyScan') ? { interopPrivacyScan: resolveFrom(REPO_ROOT, cliValue(args, 'interopPrivacyScan')) } : {}),
    ...(cliValue(args, 'phase5Summary') ? { phase5Summary: resolveFrom(REPO_ROOT, cliValue(args, 'phase5Summary')) } : {}),
    ...(cliValue(args, 'now') ? { now: cliValue(args, 'now') } : {}),
  };

  const started = Date.now();
  const results = [];
  const log = (name, result) => {
    results.push({ adapter: name, suiteId: result.suiteId, status: result.status, assertions: `${result.summary.assertionsPassed}/${result.summary.assertionsTotal}`, gateEligible: result.gate.eligible, automatedPass: result.gate.automatedPass });
  };

  if (args.aggregateOnly !== true) {
    console.log('== adapters: Chrome / native Go / native C# / native soak / SFU smoke / package audits ==');
    log('chrome-to-result', runChromeAdapter(chromeArgs).result);
    const go = runGoAdapter(goArgs);
    log('native-go-to-result', go.result);
    if (go.result.status === 'blocked') console.log('[emit] native.go is BLOCKED (not pass): structured go test -json evidence missing. Provide --go-json from the clean isolated native clone to regenerate.');
    log('native-csharp-to-result', runCSharpAdapter(csharpArgs).result);
    log('native-soak-to-result', runSoakAdapter(soakArgs).result);
    log('native-sfu-smoke-to-result', runSfuSmokeAdapter(smokeArgs).result);
    const pkg = runPackageAuditAdapter(packageArgs);
    log('package-audit-to-result(web)', pkg.web.result);
    log('package-audit-to-result(native)', pkg.native.result);

    console.log('== accepted clean-gate wrapper: web.node / web.e2e / web.mini / web.relay-poc / web.soak-30m / web.interop-legacy ==');
    const accepted = runAcceptedWrapper(acceptedArgs);
    for (const o of accepted.outputs) console.log(`[emit] ${o.name}: status=${o.status} assertions=${o.assertionsPassed}/${o.assertionsTotal} gate.eligible=${o.gateEligible} sha256=${o.sha256.slice(0, 12)}…`);
    for (const w of accepted.warnings) console.log(`[emit] WARN: ${w}`);
    for (const i of accepted.interop) console.log(`[emit] interop-5mix ${i.name}: ${i.present ? `${i.mode || 'present'}${i.written ? ' -> written' : ''}` : `not present (${i.reason || 'not yet produced'})`}`);
  }

  console.log('== verify emitted envelopes (validateResult + privacyFindings=0) ==');
  const emitted = [];
  if (existsSync(outDir)) {
    for (const f of readdirSync(outDir).filter(f => /\.json$/i.test(f)).sort()) {
      const info = verifyEnvelope(path.join(outDir, f));
      emitted.push(info);
      console.log(`[emit] ${info.file}: status=${info.status} assertions=${info.assertions} automatedPass=${info.automatedPass} humanListening=${info.humanListening} sha256=${info.sha256.slice(0, 12)}…`);
    }
  }
  for (const name of EXPECTED_ENVELOPES) {
    if (!existsSync(path.join(outDir, name))) console.log(`[emit] WARN: expected envelope not present: ${artifactPathFor(path.join(outDir, name))}`);
  }

  let aggregate = null;
  if (args.noAggregate !== true) {
    console.log('== final aggregator: release-gate-summary.json ==');
    aggregate = runAggregator(aggregateArgs);
    console.log(`[emit] overall=${aggregate.overall.status} automatedStatus=${aggregate.overall.automatedStatus} gatesPassed=${aggregate.overall.gatesPassed}/${aggregate.overall.requiredGates}`);
    for (const b of aggregate.overall.blockers) console.log(`[emit] NOT PASS: ${b}`);
    for (const gap of aggregate.evidenceGaps) console.log(`[emit] evidence gap${gap.blocking ? ' (blocking)' : ''}: ${gap.id} — ${gap.detail}`);
  }
  console.log(`[emit] done in ${Date.now() - started}ms; envelope dir=${artifactPathFor(outDir)}`);
  if (args.strict === true && aggregate) process.exitCode = aggregatorExitCode(aggregate);
  else process.exitCode = 0;
  return { results, emitted, aggregate };
}

main().catch(error => {
  console.error(`[emit-final-gate-envelopes] ERROR: ${error?.stack || error}`);
  process.exitCode = 2;
});
