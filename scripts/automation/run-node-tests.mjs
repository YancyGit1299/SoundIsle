#!/usr/bin/env node
// Phase 1 unified-result wrapper for the deterministic Node regression suite.
// It runs `node --test --test-reporter=tap` for tests/*.test.mjs and writes one
// schema v1 result JSON (with privacy validation). No network, SFU or devices.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createResult, recordAssertion, finalizeResult, writeResult, gitSnapshot,
  DEFAULT_UNVERIFIED, sanitizeErrorText, exitCodeForStatus,
} from './lib/result.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '../..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const tier = arg('tier', 'commit');
const outArg = arg('out', '');
const explicitFiles = argv.filter((x, i) => !x.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const files = (explicitFiles.length ? explicitFiles : readdirSync(path.join(workspace, 'tests')).filter(f => f.endsWith('.test.mjs')).sort().map(f => `tests/${f}`)).map(f => f.replace(/\\/g, '/'));
const git = gitSnapshot(workspace);
const started = new Date();
const result = createResult({
  suiteId: 'web.node',
  title: 'SoundIsle Node 回归（静态/纯函数/诊断格式/自动化结果器）',
  tier,
  git,
  environment: { node: process.version, platform: process.platform, arch: process.arch, testFiles: files },
  scope: {
    evidenceLevels: ['unit'], productionTouched: false, realListening: false,
    syntheticAudio: false, realMicrophone: false, realSpeaker: false, realBluetooth: false, realNetwork: false,
    faultInjection: [],
  },
  criteria: { command: 'node --test --test-reporter=tap', files, expected: 'all Node regression tests pass' },
  unverified: DEFAULT_UNVERIFIED,
  gateRequired: true,
  startedAt: started,
});
let child;
try {
  child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: workspace, encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024,
  });
} catch (e) {
  child = { status: 2, stdout: '', stderr: String(e?.message || e) };
}
const stdout = child.stdout || '';
const stderr = child.stderr || '';
const tapLine = /^(ok|not ok) (\d+) - (.+?)(?: # (SKIP|TODO)(?: (.*))?)?\s*$/;
const seen = new Set();
let testIndex = 0;
for (const line of stdout.split(/\r?\n/)) {
  const m = tapLine.exec(line);
  if (!m) continue;
  testIndex++;
  const [, mark, , rawName, directive, directiveReason] = m;
  const skipped = directive === 'SKIP' || directive === 'TODO';
  const status = skipped ? 'skip' : (mark === 'ok' ? 'pass' : 'fail');
  let id = `NODE-${createHash('sha1').update(rawName).digest('hex').slice(0, 10)}`;
  if (seen.has(id)) { let n = 2; while (seen.has(`${id}-${n}`)) n++; id = `${id}-${n}`; }
  seen.add(id);
  recordAssertion(result, {
    id, category: 'static', name: rawName, status, severity: 'blocker',
    ...(skipped ? { detail: directiveReason || directive } : {}),
    roundId: null,
  });
}
if (!result.assertions.length || child.error || child.status === 2) {
  recordAssertion(result, {
    id: 'NODE-RUN-001', category: 'infrastructure', name: 'Node 测试运行器产生 TAP 结果',
    status: 'fail', severity: 'blocker',
    detail: sanitizeErrorText(child.error?.message || stderr || `node test exited ${child.status}`),
    roundId: null,
    required: false,
  });
}
  // A non-zero test exit code must never be reported as pass just because the
  // TAP parser could not map a failure line to an assertion.
  if (child.status === 1 && !result.assertions.some(a => a.status === 'fail')) {
    recordAssertion(result, {
      id: 'NODE-RUN-002', category: 'infrastructure', name: 'Node 测试退出码与 TAP 失败记录一致',
      status: 'fail', severity: 'blocker', required: true,
      detail: sanitizeErrorText(`node --test exited 1 without a parsed failing TAP assertion; stderr=${stderr.slice(-400)}`),
      roundId: null,
    });
  }
  finalizeResult(result, {
  status: (!result.assertions.some(a => a.required !== false) || child.error || ![0, 1].includes(child.status)) ? 'error' : undefined,
  finishedAt: new Date(),
});
const outPath = path.resolve(workspace, outArg || path.join('tests/browser/results/runs', `${result.runId}.json`));
const written = writeResult(result, outPath);
console.log(`node tests: ${result.summary.assertionsPassed}/${result.summary.assertionsTotal} passed, ${result.summary.assertionsFailed} failed, ${result.summary.assertionsSkipped} skipped`);
console.log(`result: ${path.relative(workspace, written.path).replace(/\\/g, '/')} (${written.bytes} bytes, sha256 ${written.sha256})`);
console.log(`status: ${result.status}; gate.eligible=${result.gate.eligible}`);
process.exitCode = exitCodeForStatus(result.status);
