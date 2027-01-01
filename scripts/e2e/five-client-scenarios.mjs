#!/usr/bin/env node
// Phase 2 five-client local-SFU scenario runner.
//
// Scenarios are auto-discovered from scripts/e2e/scenarios/WEB-E2E-*.mjs
// (default export { id, title, tier?, criteria?, faultInjection?, run(env) }).
// Each scenario gets a fresh isolated harness (local SFU + loopback front door
// + 5 isolated headless Chrome clients), runs `scenario.run(env)`, and ALWAYS
// finishes with env.finish() which writes the unified result schema v1 file to
// tests/browser/results/phase2/<scenarioId>.json and cleans everything up.
//
// Usage:
//   node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-01
//   node scripts/e2e/five-client-scenarios.mjs --all
//   node scripts/e2e/five-client-scenarios.mjs --list
// Options: --server <local-sfu.exe> --web-dir <dir> --out-dir <dir> --tier <commit|release|diagnostic>
//          --chrome <chrome.exe> --keep-temp --summary-out <file>
//          --min-free-mem-mb <n> (default 900) --max-cpu-pct <n> (default 85) --no-host-gate
//          Host gate: before any temp/Chrome/SFU work, start() snapshots host free RAM/CPU;
//          if free RAM < --min-free-mem-mb or CPU > --max-cpu-pct the scenario is recorded as
//          status=error INFRA/HOST-LOAD in summary.json with NO result-file overwrite and no
//          Chrome/SFU started (shared dev host starvation makes audio silent; do not loosen
//          audio assertions for it). Rerun when the host is quiet.
// Exit code: 0 all selected scenarios pass; 1 product assertion failure; 2 infra/runner/load error.
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { createE2EHarness, AbortScenario, HostStarvedError, WORKSPACE, sanitizeEvidenceDeep } from './lib/five-client-harness.mjs';
import { privacyFindings, gitSnapshot, exitCodeForStatus } from '../automation/lib/result.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const has = name => argv.includes(`--${name}`);
const scenarioArgs = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--scenario' && argv[i + 1] && !argv[i + 1].startsWith('--')) {
    for (const part of argv[i + 1].split(',')) if (part.trim()) scenarioArgs.push(part.trim());
  }
}
const listOnly = has('list');
const runAll = has('all');
const outDir = path.resolve(WORKSPACE, arg('out-dir', 'tests/browser/results/phase2'));
const summaryOut = path.resolve(WORKSPACE, arg('summary-out', path.relative(WORKSPACE, path.join(outDir, 'summary.json'))));
const serverPath = path.resolve(arg('server', path.join(tmpdir(), 'SoundIsle-v18-e2e-server.exe')));
const webDir = path.resolve(WORKSPACE, arg('web-dir', 'site'));
const chromePath = arg('chrome', undefined);
const tierOverride = arg('tier', '');
const keepTemp = has('keep-temp');
const hostGate = !has('no-host-gate');
const minFreeMemMB = arg('min-free-mem-mb', '') !== '' ? Number(arg('min-free-mem-mb', '')) : undefined;
const maxCpuLoadPct = arg('max-cpu-pct', '') !== '' ? Number(arg('max-cpu-pct', '')) : undefined;
const username = (() => { try { return userInfo().username || ''; } catch { return ''; } })();
const ts = () => new Date().toISOString().slice(11, 19);
const log = (...parts) => console.log(`[${ts()}]`, ...parts);

// ---- auto-discover scenarios: add scripts/e2e/scenarios/WEB-E2E-02.mjs .. 06.mjs, no registry edits ----
// Phase 3 soak entry points (WEB-SMOKE-MINI / WEB-SOAK-30M) are also discovered.
const scenariosDir = path.join(here, 'scenarios');
const files = existsSync(scenariosDir) ? readdirSync(scenariosDir).filter(f => /^(?:WEB-E2E-\d+|WEB-SMOKE-MINI|WEB-SOAK-30M)\.mjs$/.test(f)).sort() : [];
const loads = [];
const loadErrors = [];
for (const file of files) {
  try {
    const mod = await import(pathToFileURL(path.join(scenariosDir, file)).href);
    const s = mod.default;
    if (!s || !s.id || typeof s.run !== 'function') throw new Error('scenario default export must provide { id, title, run(env) }');
    loads.push({ ...s, __file: `scripts/e2e/scenarios/${file}` });
  } catch (e) {
    loadErrors.push({ file: `scripts/e2e/scenarios/${file}`, error: String(e?.message || e) });
  }
}
loads.sort((a, b) => String(a.id).localeCompare(String(b.id)));

const listText = () => {
  console.log(`Available scenarios (${loads.length}):`);
  for (const s of loads) console.log(`  ${s.id}  ${s.tier || 'commit'}  ${s.title}`);
  if (loadErrors.length) {
    console.log(`Scenario load errors (${loadErrors.length}):`);
    for (const e of loadErrors) console.log(`  ${e.file}: ${e.error}`);
  }
};
if (listOnly) { listText(); process.exitCode = 0; }
else {
  const missing = [];
  let selected = [];
  if (runAll) selected = loads.slice();
  else if (scenarioArgs.length) {
    for (const want of scenarioArgs) {
      const norm = want.replace(/^WEB-E2E-0*/, '');
      const found = loads.find(s => s.id === want || s.id === `WEB-E2E-${String(want).replace(/^WEB-E2E-/, '').padStart(2, '0')}` || s.id === `WEB-E2E-${norm.padStart(2, '0')}` || s.id.endsWith(`-${norm}`));
      if (found) selected.push(found); else missing.push(want);
    }
  } else {
    console.error('usage: node scripts/e2e/five-client-scenarios.mjs [--scenario WEB-E2E-01[,WEB-E2E-07]] [--all] [--list]');
    console.error('       [--server <local-sfu.exe>] [--web-dir <dir>] [--out-dir <dir>] [--tier commit|release|diagnostic] [--chrome <chrome.exe>] [--keep-temp]');
    console.error('       [--min-free-mem-mb 900] [--max-cpu-pct 85] [--no-host-gate]  (host gate: skip starved runs without overwriting results)');
    process.exitCode = 2;
  }
  if (!listOnly && (selected.length || missing.length || runAll)) {
    if (!existsSync(serverPath)) {
      console.error(`local SFU binary not found: ${serverPath} (pass --server <path>; expected prebuilt SoundIsle-v18-e2e-server.exe)`);
      process.exitCode = 2;
    } else if (!existsSync(path.join(webDir, 'app.js'))) {
      console.error(`web dir does not look like the web candidate: ${webDir}`);
      process.exitCode = 2;
    } else if (!selected.length && !runAll) {
      for (const m of missing) console.error(`scenario not found: ${m}`);
      if (loadErrors.length) for (const e of loadErrors) console.error(`  load error: ${e.file}: ${e.error}`);
      process.exitCode = 2;
    } else {
      listText();
      if (missing.length) console.error(`WARNING: requested scenario(s) not found: ${missing.join(', ')}`);
      await mkdir(outDir, { recursive: true });
      const startedAll = Date.now();
      const summary = {
        kind: 'soundisle.automation.phase2-summary', schemaVersion: '1.0', generatedAt: new Date().toISOString(),
        workspaceBranch: null, workspaceHead: null, workspaceDirty: [],
        command: ['node', 'scripts/e2e/five-client-scenarios.mjs', ...argv],
        availableScenarios: loads.map(s => ({ id: s.id, title: s.title, tier: s.tier || 'commit', file: s.__file })),
        loadErrors, selected: [...selected.map(s => s.id), ...missing],
        results: [], totals: null, summaryFile: path.relative(WORKSPACE, summaryOut).replace(/\\/g, '/'),
      };
      let anyError = false;
      for (const scenario of selected) {
        const scenarioStarted = Date.now();
        log(`=== ${scenario.id} === ${scenario.title}`);
        let env = null;
        let scenarioError = null;
        let hostStarved = false;
        let fin = null;
        try {
          env = createE2EHarness({
            ...scenario,
            scenarioId: scenario.id,
            title: scenario.title,
            server: serverPath,
            webDir,
            outDir,
            keepTemp,
            chromePath,
            hostGate,
            ...(Number.isFinite(minFreeMemMB) ? { minFreeMemMB } : {}),
            ...(Number.isFinite(maxCpuLoadPct) ? { maxCpuLoadPct } : {}),
            tier: tierOverride || scenario.tier || 'commit',
          });
          try {
            await env.start();
            await scenario.run(env);
            await env.throwIfFailed();
          } catch (e) {
            if (e instanceof AbortScenario || e?.name === 'AbortScenario') {
              log(`[${scenario.id}] aborted after a recorded assertion failure; capturing evidence + cleaning up`);
            } else if (e instanceof HostStarvedError || e?.name === 'HostStarvedError') {
              hostStarved = true;
              log(`[${scenario.id}] HOST-STARVED before start: ${env.hostStarved ? JSON.stringify(env.hostStarved) : String(e?.message || e)}; skipping run (no result overwrite, no cleanup needed)`);
            } else {
              scenarioError = e;
              env.error = e;
              console.error(`[${scenario.id}] ERROR: ${env.sanitize(e?.stack || e?.message || e)}`);
            }
          }
          if (hostStarved) {
            anyError = true;
            summary.results.push({
              scenarioId: scenario.id, title: scenario.title, status: 'error', exitCode: 2, runId: null, file: null,
              error: `HOST-STARVED before start: ${env.hostStarved ? JSON.stringify(env.hostStarved) : 'host resource gate'}`,
              hostStarved: env.hostStarved || null, durationMs: Date.now() - scenarioStarted, resultDurationMs: null,
              assertions: { total: 0, passed: 0, failed: 0, skipped: 0 }, rounds: 0, clients: 0,
              gate: { eligible: false, blockers: ['host resource gate (INFRA/HOST-LOAD)'] }, triageBuckets: [{ bucket: 'TRIAGE-INFRA', assertionIds: ['SAFE-HOST-001'] }],
              failureEvidence: null, artifacts: { diagnostics: 0, failure: 0 }, fallback: false, hostStarvedRun: true,
            });
            console.error(`[${scenario.id}] host starvation gate failed; no scenario result written (existing result file left untouched). Wait for host free RAM >= ${minFreeMemMB ?? 900} MB and CPU <= ${maxCpuLoadPct ?? 85}%.`);
            continue;
          }
          fin = await env.finish({ status: scenarioError ? 'error' : undefined });
        } catch (e) {
          anyError = true;
          const msg = env ? env.sanitize(e?.stack || e?.message || e) : String(e?.message || e);
          console.error(`[${scenario.id}] RUNNER ERROR: ${msg}`);
          summary.results.push({ scenarioId: scenario.id, title: scenario.title, status: 'error', file: null, error: msg.slice(0, 800), durationMs: Date.now() - scenarioStarted });
          continue;
        }
        const result = fin.result;
        const relFile = path.relative(outDir, fin.file).replace(/\\/g, '/');
        const entry = {
          scenarioId: scenario.id, title: scenario.title, status: fin.status, exitCode: fin.exitCode,
          runId: result.runId, file: relFile, bytes: fin.written?.bytes ?? null, sha256: fin.written?.sha256 ?? null,
          durationMs: Date.now() - scenarioStarted, resultDurationMs: result.durationMs,
          assertions: { total: result.summary.assertionsTotal, passed: result.summary.assertionsPassed, failed: result.summary.assertionsFailed, skipped: result.summary.assertionsSkipped },
          rounds: result.summary.rounds, clients: result.summary.clients,
          git: { head: result.git.head, branch: result.git.branch, dirtyCount: (result.git.dirty || []).length },
          gate: { eligible: result.gate?.eligible === true, blockers: (result.gate?.blockers || []).slice(0, 12) },
          triageBuckets: (result.triage?.buckets || []).map(b => ({ bucket: b.bucket, assertionIds: b.assertionIds })),
          failureEvidence: result.failureEvidence || null,
          artifacts: { diagnostics: (result.artifacts || []).filter(a => a.kind === 'diagnostics').length, failure: (result.artifacts || []).filter(a => String(a.kind).startsWith('failure')).length },
          fallback: fin.fallback === true, error: scenarioError ? env.sanitize(scenarioError.message || scenarioError).slice(0, 600) : null,
        };
        summary.results.push(entry);
        const failedIds = result.assertions.filter(a => a.status === 'fail').map(a => a.id);
        const failedUnique = [...new Set(failedIds)];
        log(`${scenario.id}: ${fin.status.toUpperCase()} — assertions ${entry.assertions.passed}/${entry.assertions.total} passed, ${entry.assertions.failed} failed, ${entry.assertions.skipped} skipped; rounds=${entry.rounds}; exports=${entry.artifacts.diagnostics}; runtime ${(entry.durationMs / 1000).toFixed(1)}s -> ${relFile}`);
        if (failedUnique.length) log(`  failed assertions: ${failedUnique.join(', ')}`);
        if (fin.status !== 'pass') console.error(`  status=${fin.status}; gate.eligible=${entry.gate.eligible}; triage=${entry.triageBuckets.map(b => b.bucket).join(',') || 'none'}`);
        if (fin.status === 'error') anyError = true;
      }
      const git = gitSnapshot(WORKSPACE);
      summary.workspaceBranch = git.branch; summary.workspaceHead = git.head; summary.workspaceDirty = git.dirty;
      summary.totals = {
        scenarios: summary.results.length,
        pass: summary.results.filter(r => r.status === 'pass').length,
        fail: summary.results.filter(r => r.status === 'fail').length,
        error: summary.results.filter(r => r.status === 'error').length,
        blocked: summary.results.filter(r => r.status === 'blocked').length,
        assertionsTotal: summary.results.reduce((n, r) => n + (r.assertions?.total || 0), 0),
        assertionsPassed: summary.results.reduce((n, r) => n + (r.assertions?.passed || 0), 0),
        assertionsFailed: summary.results.reduce((n, r) => n + (r.assertions?.failed || 0), 0),
        runtimeMs: Date.now() - startedAll,
      };
      // Unrelated scenario files may be mid-edit in parallel; only fail an explicit
      // --scenario run for load errors when the requested scenario is actually missing
      // (--all or a missing selection always fails on load errors).
      const loadErrorsFatal = runAll || missing.length > 0 || (scenarioArgs.length > 0 && selected.length === 0);
      if ((loadErrorsFatal && loadErrors.length) || missing.length) anyError = true;
      // Privacy-safe aggregate (no absolute paths, IPs, local account names).
      const ctx = { workspace: WORKSPACE, tempDir: '', username };
      let cleanSummary = sanitizeEvidenceDeep(summary, ctx);
      const findings = privacyFindings(cleanSummary);
      if (findings.length) {
        // Drop anything that still looks private rather than committing it.
        cleanSummary = { kind: summary.kind, schemaVersion: summary.schemaVersion, generatedAt: summary.generatedAt, note: 'summary privacy findings prevented full aggregate write', findingKinds: [...new Set(findings.map(f => f.kind))], results: summary.results.map(r => ({ scenarioId: r.scenarioId, status: r.status, file: r.file, assertions: r.assertions })) };
      }
      cleanSummary.totals = summary.totals;
      cleanSummary.availableScenarios = summary.availableScenarios;
      cleanSummary.loadErrors = summary.loadErrors;
      await writeFile(summaryOut, JSON.stringify(cleanSummary, null, 2) + '\n', 'utf8');
      log(`summary: ${path.relative(WORKSPACE, summaryOut).replace(/\\/g, '/')} — ${JSON.stringify(summary.totals)}`);
      const failed = summary.results.some(r => r.status === 'fail');
      const errored = anyError || summary.results.some(r => r.status === 'error') || (loadErrorsFatal && loadErrors.length > 0) || missing.length > 0;
      process.exitCode = errored ? exitCodeForStatus('error') : failed ? exitCodeForStatus('fail') : 0;
      if (process.exitCode === 2) console.error('one or more scenarios errored or failed to load; see summary and first-failure evidence.');
    }
  }
}
