#!/usr/bin/env node
// Aggregate every completed Phase 2 unified scenario result in a results
// directory into one privacy-safe summary.json (same shape as the runner's
// summary, but independent of which invocation produced the files). Useful when
// 01/07/11 and 02..06 were run in separate blocks.
//
// Usage: node scripts/e2e/aggregate-phase2-results.mjs [--dir tests/browser/results/phase2] [--out <summary.json>] [--only WEB-E2E-01,WEB-E2E-07]
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { privacyFindings, gitSnapshot, exitCodeForStatus } from '../automation/lib/result.mjs';
import { sanitizeEvidenceDeep, WORKSPACE } from './lib/five-client-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const dir = path.resolve(WORKSPACE, arg('dir', 'tests/browser/results/phase2'));
const outPath = path.resolve(WORKSPACE, arg('out', path.relative(WORKSPACE, path.join(dir, 'summary.json'))));
const only = String(arg('only', '')).split(',').map(s => s.trim()).filter(Boolean);
const files = existsSync(dir) ? readdirSync(dir).filter(f => /^WEB-E2E-\d+\.json$/.test(f)).sort() : [];
const results = [];
const skipped = [];
for (const file of files) {
  const abs = path.join(dir, file);
  let r;
  try { r = JSON.parse(readFileSync(abs, 'utf8')); } catch (e) { skipped.push({ file, reason: `invalid JSON: ${e.message}` }); continue; }
  if (!r || r.kind !== 'soundisle.automation.result' || !r.scenarioId) { skipped.push({ file, reason: 'not a unified scenario result' }); continue; }
  if (only.length && !only.includes(r.scenarioId)) { skipped.push({ file, reason: 'excluded by --only' }); continue; }
  const body = readFileSync(abs);
  const s = r.summary || {};
  results.push({
    scenarioId: r.scenarioId, title: r.title, status: r.status, exitCode: exitCodeForStatus(r.status),
    runId: r.runId, file, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex'),
    durationMs: r.durationMs, resultDurationMs: r.durationMs,
    assertions: { total: s.assertionsTotal ?? 0, passed: s.assertionsPassed ?? 0, failed: s.assertionsFailed ?? 0, skipped: s.assertionsSkipped ?? 0 },
    rounds: s.rounds ?? 0, clients: s.clients ?? 0,
    git: { head: r.git?.head || 'unknown', branch: r.git?.branch || 'unknown', dirtyCount: (r.git?.dirty || []).length },
    gate: { eligible: r.gate?.eligible === true, blockers: (r.gate?.blockers || []).slice(0, 12) },
    triageBuckets: (r.triage?.buckets || []).map(b => ({ bucket: b.bucket, assertionIds: b.assertionIds })),
    failureEvidence: r.failureEvidence || null,
    artifacts: { diagnostics: (r.artifacts || []).filter(a => a.kind === 'diagnostics').length, failure: (r.artifacts || []).filter(a => String(a.kind).startsWith('failure')).length },
    host: r.environment?.host ? { start: r.environment.host.start || null, highLoadObserved: r.environment.host.highLoadObserved ?? null } : null,
    error: null,
  });
}
const git = gitSnapshot(WORKSPACE);
const summary = {
  kind: 'soundisle.automation.phase2-summary', schemaVersion: '1.0', generatedAt: new Date().toISOString(),
  workspaceBranch: git.branch, workspaceHead: git.head, workspaceDirty: git.dirty,
  aggregator: 'scripts/e2e/aggregate-phase2-results.mjs',
  sourceDir: path.relative(WORKSPACE, dir).replace(/\\/g, '/'),
  results, skipped,
  totals: {
    scenarios: results.length,
    pass: results.filter(r => r.status === 'pass').length,
    fail: results.filter(r => r.status === 'fail').length,
    error: results.filter(r => r.status === 'error').length,
    blocked: results.filter(r => r.status === 'blocked').length,
    assertionsTotal: results.reduce((n, r) => n + r.assertions.total, 0),
    assertionsPassed: results.reduce((n, r) => n + r.assertions.passed, 0),
    assertionsFailed: results.reduce((n, r) => n + r.assertions.failed, 0),
  },
};
const sanitized = sanitizeEvidenceDeep(summary, { workspace: WORKSPACE, username: '' });
const findings = privacyFindings(sanitized);
if (findings.length) {
  console.error(`privacy findings in summary: ${JSON.stringify(findings.slice(0, 6))}`);
  process.exitCode = 1;
} else {
  writeFileSync(outPath, JSON.stringify(sanitized, null, 2) + '\n', 'utf8');
  console.log(`aggregated ${results.length} scenario result(s): ${results.map(r => `${r.scenarioId}=${r.status}`).join(', ') || 'none'}`);
  console.log(`totals: ${JSON.stringify(summary.totals)}`);
  console.log(`wrote ${path.relative(WORKSPACE, outPath).replace(/\\/g, '/')}`);
  if (results.some(r => r.status === 'error')) process.exitCode = 2;
  else if (results.some(r => r.status !== 'pass')) process.exitCode = 1;
}
