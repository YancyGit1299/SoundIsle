#!/usr/bin/env node
// `go test -json -tags soundnative -count=1 ./...` output -> unified result
// envelope (native.go.json). One assertion per TOP-LEVEL Go test (subtests are
// excluded); skipped tests are required:false and recorded in unverified[] (skip
// is never a pass). The adapter never runs `go test` itself.
//
// Without structured go test -json evidence (for example when only the legacy
// plain-text `ok soundisle 4.196s` log and a name list exist) the adapter emits
// a BLOCKED envelope with an explicit evidence-gap assertion instead of
// fabricating per-test names or passes. It never converts a plain log into 205
// green tests.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_NATIVE_EVIDENCE, NATIVE_UNVERIFIED, REPO_ROOT, artifactPathFor, cliValue, createResult,
  dedupeUnverified, finishAdapter, gitSnapshotFromArgs, isMain, makeArtifact, nativePackageFromAudit,
  nativePackageFromSoak, nativeUnverified, parseDirty, readJsonFile, resolveFrom, runAdapterMain,
  sanitizeFreeText,
} from './lib.mjs';
import { DEFAULT_UNVERIFIED, recordAssertion, finalizeResult } from '../lib/result.mjs';

const ADAPTER = 'native-go-to-result';
export const GO_ENVELOPE = 'native.go.json';
export const GO_SCOPE_LEVELS = ['unit', 'real-native'];

export function goTestId(pkg, test) {
  return `GO-${createHash('sha1').update(`${pkg}::${test}`).digest('hex').slice(0, 12).toUpperCase()}`;
}

function slug(value) {
  return String(value || 'pkg').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'PKG';
}

export function parseGoTestJson(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const tests = new Map();
  const order = [];
  const subtests = new Set();
  const packageEvents = new Map();
  const buildFails = [];
  const buildOutputs = new Map();
  const nonJsonLines = [];
  const times = [];
  let jsonEventCount = 0;
  let outputEventCount = 0;
  const pkgOf = ev => ev.Package || ev.ImportPath || '(unknown)';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let ev;
    try { ev = JSON.parse(trimmed); }
    catch { nonJsonLines.push(trimmed); continue; }
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) { nonJsonLines.push(trimmed); continue; }
    jsonEventCount++;
    const action = typeof ev.Action === 'string' ? ev.Action : '';
    if (typeof ev.Time === 'string' && !Number.isNaN(Date.parse(ev.Time))) times.push(Date.parse(ev.Time));
    if (ev.Test !== undefined && ev.Test !== null && ev.Test !== '') {
      const test = String(ev.Test);
      if (test.includes('/')) { subtests.add(test); continue; }
      const pkg = pkgOf(ev);
      const key = `${pkg}::${test}`;
      if (!tests.has(key)) {
        tests.set(key, { key, name: test, package: pkg, outputs: [], actions: [], terminal: null, everFailed: false, elapsed: null });
        order.push(key);
      }
      const t = tests.get(key);
      if (action === 'output') {
        outputEventCount++;
        if (typeof ev.Output === 'string') t.outputs.push(ev.Output);
      } else {
        t.actions.push(action);
        if (action === 'pass' || action === 'fail' || action === 'skip') {
          t.terminal = action;
          if (typeof ev.Elapsed === 'number') t.elapsed = ev.Elapsed;
          if (action === 'fail') t.everFailed = true;
        }
      }
      continue;
    }
    if (action === 'build-fail') {
      const importPath = String(ev.ImportPath || ev.Package || '(unknown)');
      buildFails.push({ importPath, raw: ev });
      continue;
    }
    if (action === 'build-output') {
      const importPath = String(ev.ImportPath || ev.Package || '(unknown)');
      buildOutputs.set(importPath, (buildOutputs.get(importPath) || '') + String(ev.Output || ''));
      continue;
    }
    const pkg = pkgOf(ev);
    if (!packageEvents.has(pkg)) packageEvents.set(pkg, { package: pkg, actions: [], terminal: null, elapsed: null });
    const pe = packageEvents.get(pkg);
    if (action === 'output') outputEventCount++;
    else {
      pe.actions.push(action);
      if (action === 'pass' || action === 'fail' || action === 'skip') {
        pe.terminal = action;
        if (typeof ev.Elapsed === 'number') pe.elapsed = ev.Elapsed;
      }
    }
  }

  const testList = order.map(key => tests.get(key));
  const packages = [...packageEvents.values()];
  return {
    tests: testList,
    subtestsExcluded: [...subtests],
    packages,
    buildFails,
    buildOutputs: Object.fromEntries(buildOutputs.entries()),
    nonJsonLines,
    jsonEventCount,
    outputEventCount,
    startedAtMs: times.length ? Math.min(...times) : null,
    finishedAtMs: times.length ? Math.max(...times) : null,
  };
}

function skipReasonFor(test) {
  const lines = test.outputs.map(x => String(x).trim()).filter(Boolean);
  const skipLine = lines.find(line => /---\s*SKIP:/.test(line));
  if (skipLine) return sanitizeFreeText(skipLine, { max: 400 });
  const last = lines.at(-1);
  return last ? sanitizeFreeText(last, { max: 400 }) : null;
}

function failOutputFor(test) {
  const lines = test.outputs.map(x => String(x).trim()).filter(Boolean);
  const failLine = lines.find(line => /---\s*FAIL:/.test(line)) || lines.at(-1);
  return failLine ? sanitizeFreeText(failLine, { max: 400 }) : null;
}

function goUnverified({ missingJson = false } = {}) {
  const base = [
    ...DEFAULT_UNVERIFIED,
    ...nativeUnverified(['real-devices-and-hardware', 'real-network-wan']),
    {
      id: 'go-tests-loading-gear',
      area: 'Go 测试不覆盖真实硬件/真实听感',
      reason: 'Go 测试（-tags soundnative）以纯函数/合成、模拟设备及本地 SFU 为主；未验证真实声卡/麦克风/扬声器/蓝牙/USB、AEC/降噪听感、真实公网与生产房间。',
    },
  ];
  if (missingJson) base.push({
    id: 'go-test-json-missing',
    area: 'Go 单元测试逐项结果',
    reason: '证据目录缺少 `go test -json` 结构化输出：只有纯文本 `ok soundisle` 日志与 205 个测试名列表。逐项名称/状态未映射，未伪造 205 个通过；native.go 证据为 blocked。',
  });
  return dedupeUnverified(base);
}

function buildArtifacts({
  goJsonFile, goJsonIsStructured = true, goLogFile, goListFile, postGateFile, packageAuditFile, soakSummaryFile,
}) {
  const entries = [];
  if (goJsonFile && existsSync(goJsonFile)) entries.push([goJsonFile, goJsonIsStructured
    ? { kind: 'go-test-json', description: 'Raw `go test -json -tags soundnative -count=1 ./...` event stream (one JSON object per line); source for one assertion per top-level test.' }
    : { kind: 'go-test-log', description: 'Supplied file is not a structured go test -json event stream; it is retained only as plain log evidence, not as per-test proof.' }]);
  if (goLogFile && existsSync(goLogFile)) entries.push([goLogFile, { kind: 'go-test-log', description: 'Plain-text `go test` output (package-level ok only); not sufficient for per-top-level-test assertions.' }]);
  if (goListFile && existsSync(goListFile)) entries.push([goListFile, { kind: 'go-test-name-list', description: 'Go top-level test NAME list only (no pass/fail status per test); kept as context, never mapped to passes.' }]);
  if (postGateFile && existsSync(postGateFile)) entries.push([postGateFile, { kind: 'clean-post-gate-summary', description: 'Native clean post-gate summary: Go/csharp/smoke steps, top-level test count, ports after each step, clean tree before/after.' }]);
  if (packageAuditFile && existsSync(packageAuditFile)) entries.push([packageAuditFile, { kind: 'native-package-audit', description: 'Final rc.15 native package audit (ZIP/SoundCore hashes and clean-source relationship).' }]);
  if (soakSummaryFile && existsSync(soakSummaryFile)) entries.push([soakSummaryFile, { kind: 'native-soak-summary', description: 'Native 30m soak summary used for server/soak test binary hashes in package info.' }]);
  return entries.map(([file, meta]) => makeArtifact(file, meta, { requireExists: false })).filter(Boolean);
}

function goScope() {
  return {
    evidenceLevels: GO_SCOPE_LEVELS,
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
    notes: 'Go tests run with -tags soundnative: unit/pure-logic tests plus simulated/fake-device and local-SFU test paths. No real devices, real network, production room or human listening are exercised by this envelope.',
  };
}

function postGateProjection(postGate) {
  if (!postGate) return null;
  const goStep = Array.isArray(postGate.steps) ? postGate.steps.find(s => s?.name === 'go_test_full_unrestricted') : null;
  const countStep = Array.isArray(postGate.steps) ? postGate.steps.find(s => s?.name === 'go_top_level_test_count') : null;
  return {
    head: postGate.head ?? null,
    ok: postGate.ok === true,
    statusPorcelainBefore: postGate.statusPorcelainBefore ?? null,
    statusPorcelainAfter: postGate.statusPorcelainAfter ?? null,
    topLevelTestCount: postGate.topLevelTestCount ?? null,
    goTestFull: goStep ? { ok: goStep.ok === true, detail: sanitizeFreeText(goStep.detail ?? '', { max: 500 }) } : null,
    goTopLevelCountStep: countStep ? { ok: countStep.ok === true, detail: sanitizeFreeText(countStep.detail ?? '', { max: 300 }) } : null,
    portsAfterGoTest: postGate.portsAfterEach?.go_test_full ?? null,
  };
}

function goCleanup(postGate) {
  const pg = postGateProjection(postGate);
  return {
    applicable: false,
    note: 'The Go test run is a unit/synthetic/local-SFU test process; the adapter itself starts no browser, service, device or long-running process. Port state is only reported when the clean post-gate summary recorded it.',
    portsAfterGoTest: pg?.portsAfterGoTest ?? null,
    statusPorcelainBefore: pg?.statusPorcelainBefore ?? null,
    statusPorcelainAfter: pg?.statusPorcelainAfter ?? null,
  };
}

function baseEnvironment(parsed, { postGate, goJsonLabel, jsonEvidenceStructured }) {
  const pkg = postGateProjection(postGate);
  return {
    testFramework: 'go test -json -tags soundnative -count=1 ./...',
    structuredGoTestJson: jsonEvidenceStructured === true,
    goJsonEvidence: goJsonLabel ?? null,
    jsonEventCount: parsed?.jsonEventCount ?? 0,
    outputEventCount: parsed?.outputEventCount ?? 0,
    nonJsonLineCount: parsed?.nonJsonLines?.length ?? 0,
    topLevelTestsParsed: parsed?.tests?.length ?? 0,
    subtestsExcluded: parsed?.subtestsExcluded?.length ?? 0,
    packages: (parsed?.packages || []).map(p => ({ package: p.package, terminal: p.terminal, actionCount: p.actions.length })),
    packageBuildFails: (parsed?.buildFails || []).map(b => b.importPath),
    postGate: pkg,
  };
}

function collectDefaultDirty(postGate) {
  if (!postGate) return [];
  const lines = [postGate.statusPorcelainBefore, postGate.statusPorcelainAfter].filter(x => typeof x === 'string' && x.trim());
  if (!lines.length) return [];
  const dirty = [];
  for (const block of lines) for (const line of block.split(/\r?\n/)) if (line.trim()) dirty.push(line.trim().slice(3));
  return [...new Set(dirty)];
}

// Blocked envelope for missing/unstructured Go evidence. It contains NO test
// assertions, only a required-skip evidence-gap assertion, so the result
// status is `blocked` and the gate can never be eligible.
export function buildGoBlockedResult({
  reason = 'missing',
  goJsonFile = null,
  goLogFile = null,
  goListFile = null,
  postGateFile = null,
  packageAuditFile = null,
  soakSummaryFile = null,
  postGate = null,
  packageAudit = null,
  soakSummary = null,
  git = null,
  startedAt = null,
  finishedAt = null,
} = {}) {
  const fallbackGit = {
    branch: git?.branch || 'unknown',
    head: git?.head || postGate?.head || packageAudit?.build?.sourceCommit || 'unknown',
    dirty: Array.isArray(git?.dirty) ? git.dirty : collectDefaultDirty(postGate),
  };
  const effectiveGit = git || fallbackGit;
  const plainLogText = goLogFile && existsSync(goLogFile) ? readFileSync(goLogFile, 'utf8') : '';
  const plainLogSummary = plainLogText.split(/\r?\n/).map(x => x.trim()).filter(Boolean).map(x => sanitizeFreeText(x, { max: 160 }));
  let nameListCount = null;
  if (goListFile && existsSync(goListFile)) {
    nameListCount = readFileSync(goListFile, 'utf8').split(/\r?\n/).map(x => x.trim()).filter(x => /^Test\w+/.test(x)).length;
  }
  const started = startedAt || new Date();
  const finished = finishedAt || started;
  const result = createResult({
    suiteId: 'native.go',
    title: 'SoundIsle Native Go tests — structured go test -json evidence missing (BLOCKED, not pass)',
    tier: 'release',
    git: effectiveGit,
    environment: {
      ...baseEnvironment({ tests: [], packages: [], buildFails: [], nonJsonLines: [], jsonEventCount: 0, outputEventCount: 0, subtestsExcluded: [] }, {
        postGate, goJsonLabel: goJsonFile ? artifactPathFor(goJsonFile) : null, jsonEvidenceStructured: false,
      }),
      evidenceGap: {
        code: 'GO_TEST_JSON_MISSING',
        reason,
        cleanPostGateTopLevelTestCount: postGate?.topLevelTestCount ?? null,
        plainLogLines: plainLogSummary,
        nameListCount,
        expectedCommand: 'go test -json -tags soundnative -count=1 ./...',
      },
    },
    scope: goScope(),
    criteria: {
      command: 'go test -json -tags soundnative -count=1 ./...',
      rawEvidence: {
        structuredGoTestJson: false,
        goJsonFileProvided: Boolean(goJsonFile),
        goJsonExists: goJsonFile ? existsSync(goJsonFile) : false,
        plainLogFile: goLogFile && existsSync(goLogFile) ? artifactPathFor(goLogFile) : null,
        plainLogLines: plainLogSummary,
        nameListFile: goListFile && existsSync(goListFile) ? artifactPathFor(goListFile) : null,
        nameListCount,
        cleanPostGateTopLevelTestCount: postGate?.topLevelTestCount ?? null,
      },
      mapping: 'BLOCKED evidence-gap envelope: no per-test assertions are synthesized from plain text or a name list. The single required-skip assertion records that structured go test -json evidence is missing; blocked is not pass.',
      note: 'Raw evidence directory contains only plain `ok soundisle` output and a 205-name list (no go test -json). Per lead decision the baseline is not emitted as pass; run `go test -json -tags soundnative -count=1 ./...` in the clean isolated native clone and regenerate with --go-json.',
    },
    startedAt: started,
    unverified: goUnverified({ missingJson: true }),
    assertions: [],
    rounds: [],
    artifacts: [],
    package: packageAudit
      ? nativePackageFromAudit(packageAudit, { auditFile: packageAuditFile, verifyFile: null, soakSummary })
      : nativePackageFromSoak(soakSummary),
    gateRequired: true,
  });
  recordAssertion(result, {
    id: 'GO-JSON-EVIDENCE-001',
    category: 'evidence',
    name: 'Go 逐项测试结果来自结构化 `go test -json` 输出',
    status: 'skip',
    severity: 'blocker',
    required: true,
    detail: `Structured go test -json evidence is missing (${reason}). Plain-text \`ok soundisle\` log${nameListCount ? ` and a ${nameListCount}-name list` : ''} do NOT establish per-test pass/fail; no test assertions were fabricated. Required evidence gap -> status blocked, never pass.`,
    roundId: null,
    evidence: [
      goLogFile && existsSync(goLogFile) ? artifactPathFor(goLogFile) : null,
      goListFile && existsSync(goListFile) ? artifactPathFor(goListFile) : null,
      postGateFile && existsSync(postGateFile) ? artifactPathFor(postGateFile) : null,
    ].filter(Boolean),
  });
  result.artifacts = buildArtifacts({
    goJsonFile: goJsonFile && existsSync(goJsonFile) && !goJsonFile.toLowerCase().endsWith('.log') ? goJsonFile : null,
    goJsonIsStructured: false,
    goLogFile,
    goListFile,
    postGateFile,
    packageAuditFile,
    soakSummaryFile,
  });
  return finalizeResult(result, {
    finishedAt: finished,
    cleanup: goCleanup(postGate),
  });
}

// Full builder for structured go test -json evidence.
export function buildGoResult({
  text = null,
  goJsonFile = null,
  goLogFile = null,
  goListFile = null,
  postGateFile = null,
  packageAuditFile = null,
  soakSummaryFile = null,
  postGate = null,
  packageAudit = null,
  soakSummary = null,
  git = null,
  expectedTopLevelTests = undefined,
  startedAt = null,
  finishedAt = null,
} = {}) {
  if (text === null && goJsonFile && existsSync(goJsonFile)) text = readFileSync(goJsonFile, 'utf8');
  if (text === null) throw new Error('buildGoResult requires go test -json text or existing goJsonFile');
  const parsed = parseGoTestJson(text);
  if (parsed.jsonEventCount === 0) {
    return buildGoBlockedResult({
      reason: 'supplied file contains no go test -json event objects',
      goJsonFile, goLogFile, goListFile, postGateFile, packageAuditFile, soakSummaryFile,
      postGate, packageAudit, soakSummary, git, startedAt, finishedAt,
    });
  }
  const jsonLabel = goJsonFile ? artifactPathFor(goJsonFile) : 'go-test.json';
  const fallbackGit = {
    branch: git?.branch || 'unknown',
    head: git?.head || postGate?.head || packageAudit?.build?.sourceCommit || 'unknown',
    dirty: Array.isArray(git?.dirty) ? git.dirty : collectDefaultDirty(postGate),
  };
  const effectiveGit = git || fallbackGit;
  const started = startedAt || (parsed.startedAtMs ? new Date(parsed.startedAtMs) : new Date());
  const finished = finishedAt || (parsed.finishedAtMs ? new Date(parsed.finishedAtMs) : started);
  const result = createResult({
    suiteId: 'native.go',
    title: `SoundIsle Native Go tests (go test -json, top-level only) — ${parsed.tests.length} top-level tests`,
    tier: 'release',
    git: effectiveGit,
    environment: baseEnvironment(parsed, { postGate, goJsonLabel: jsonLabel, jsonEvidenceStructured: true }),
    scope: goScope(),
    criteria: {
      command: 'go test -json -tags soundnative -count=1 ./...',
      mapping: 'one envelope assertion per top-level Go test (Test field without "/"); every subtest is excluded. pass -> pass, fail -> fail, skip -> skip (required:false + unverified), started-without-terminal-event -> fail. Package/build failures without a mapped failing test add a required fail assertion; a package pass with zero top-level tests is not accepted as pass.',
      perTestEvidenceSource: 'go test -json event stream',
      topLevelTests: parsed.tests.length,
      subtestsExcluded: parsed.subtestsExcluded.length,
      jsonEvents: parsed.jsonEventCount,
      outputEvents: parsed.outputEventCount,
      nonJsonLines: parsed.nonJsonLines.length,
      packages: parsed.packages.map(p => ({ package: p.package, terminal: p.terminal })),
      buildFails: parsed.buildFails.map(b => b.importPath),
      expectedTopLevelTests: expectedTopLevelTests ?? null,
      note: 'Derived from raw go test -json output. No test name, count or status is synthesized by the adapter; skipped top-level tests are never counted as pass and appear in unverified[].',
    },
    startedAt: started,
    unverified: goUnverified(),
    assertions: [],
    rounds: [],
    artifacts: [],
    package: packageAudit
      ? nativePackageFromAudit(packageAudit, { auditFile: packageAuditFile, verifyFile: null, soakSummary })
      : nativePackageFromSoak(soakSummary),
    gateRequired: true,
  });

  // ---- top-level test assertions ------------------------------------------
  const seenIds = new Map();
  for (const test of parsed.tests) {
    let id = goTestId(test.package, test.name);
    if (seenIds.has(id)) { let n = 2; while (seenIds.has(`${id}-${n}`)) n++; id = `${id}-${n}`; }
    seenIds.set(id, true);
    let status;
    let detail;
    let required = true;
    if (test.everFailed || test.terminal === 'fail') {
      status = 'fail';
      detail = `go test -json: package=${test.package} action=fail${test.elapsed != null ? ` elapsed=${test.elapsed}s` : ''}${failOutputFor(test) ? `; ${failOutputFor(test)}` : ''}`;
    } else if (test.terminal === 'pass') {
      status = 'pass';
      detail = `go test -json: package=${test.package} action=pass${test.elapsed != null ? ` elapsed=${test.elapsed}s` : ''}`;
    } else if (test.terminal === 'skip') {
      status = 'skip';
      required = false;
      const reason = skipReasonFor(test);
      detail = `go test -json: package=${test.package} action=skip${reason ? `; ${reason}` : '; raw go test -json event contains no skip reason'}`;
    } else {
      status = 'fail';
      detail = `go test -json: package=${test.package} test started but no terminal pass/fail/skip event was recorded (actions=${test.actions.join(',') || 'none'}); incomplete test cannot pass`;
    }
    recordAssertion(result, {
      id,
      category: 'go-test',
      name: sanitizeFreeText(test.name, { max: 300 }),
      status,
      severity: status === 'skip' ? 'info' : 'blocker',
      required,
      detail,
      roundId: null,
      evidence: [`${jsonLabel}#${test.package}.${test.name}`],
    });
  }

  // ---- build failures ------------------------------------------------------
  for (const failure of parsed.buildFails) {
    recordAssertion(result, {
      id: `GO-BUILD-FAIL-${slug(failure.importPath)}`,
      category: 'go-build',
      name: `Go build failed: ${sanitizeFreeText(failure.importPath, { max: 200 })}`,
      status: 'fail', severity: 'blocker', required: true,
      detail: `go test -json reported Action=build-fail for package ${sanitizeFreeText(failure.importPath, { max: 200 })}; see raw JSON artifact for sanitized build output context.`,
      roundId: null,
      evidence: [jsonLabel],
    });
  }

  // ---- package-level failures not already represented by a failing test ----
  const failedTestPackages = new Set(parsed.tests.filter(t => t.everFailed || t.terminal === 'fail').map(t => t.package));
  for (const pkg of parsed.packages) {
    if (pkg.terminal === 'fail' && !failedTestPackages.has(pkg.package)) {
      recordAssertion(result, {
        id: `GO-PKG-FAIL-${slug(pkg.package)}`,
        category: 'go-package',
        name: `Go package failed without a mapped failing top-level test: ${sanitizeFreeText(pkg.package, { max: 200 })}`,
        status: 'fail', severity: 'blocker', required: true,
        detail: `go test -json package=${sanitizeFreeText(pkg.package, { max: 200 })} terminal action=fail; no failing top-level Test event was present (e.g. TestMain/panic/package teardown failure), so the package failure is recorded explicitly and cannot pass.`,
        roundId: null,
        evidence: [jsonLabel],
      });
    }
  }

  // ---- integrity: parsed top-level count vs expected / raw post gate ------
  const expected = expectedTopLevelTests !== undefined && expectedTopLevelTests !== null ? Number(expectedTopLevelTests) : null;
  if (expected !== null && Number.isFinite(expected) && parsed.tests.length !== expected) {
    recordAssertion(result, {
      id: 'GO-COUNT-MISMATCH',
      category: 'integrity',
      name: 'Parsed top-level Go test count matches expected clean-gate count',
      status: 'fail', severity: 'blocker', required: true,
      detail: `expectedTopLevelTests=${expected} but go test -json contains ${parsed.tests.length} top-level tests (${parsed.subtestsExcluded.length} subtests excluded). Evidence chain mismatch; not pass.`,
      roundId: null,
      evidence: [jsonLabel],
    });
  }
  if (parsed.tests.length === 0 && parsed.buildFails.length === 0) {
    const pkgFailed = parsed.packages.some(p => p.terminal === 'fail');
    if (!pkgFailed) {
      recordAssertion(result, {
        id: 'GO-NO-TOP-LEVEL-TESTS',
        category: 'integrity',
        name: 'go test -json output contains at least one top-level test',
        status: 'fail', severity: 'blocker', required: true,
        detail: `go test -json contained ${parsed.jsonEventCount} event objects but zero top-level tests and no package/build failure; this is not evidence of passing tests.`,
        roundId: null, evidence: [jsonLabel],
      });
    }
  }

  result.artifacts = buildArtifacts({
    goJsonFile, goJsonIsStructured: true, goLogFile, goListFile, postGateFile, packageAuditFile, soakSummaryFile,
  });
  result.criteria = {
    ...result.criteria,
    expectedTopLevelTests: expected,
    topLevelTestCounts: {
      parsed: parsed.tests.length,
      expected,
      subtestsExcluded: parsed.subtestsExcluded.length,
      passed: parsed.tests.filter(t => t.terminal === 'pass' && !t.everFailed).length,
      failed: parsed.tests.filter(t => t.everFailed || t.terminal === 'fail' || (!t.terminal && t.actions.length)).length,
      skipped: parsed.tests.filter(t => t.terminal === 'skip').length,
      requiredSkipped: 0,
    },
  };
  return finalizeResult(result, { finishedAt: finished, cleanup: goCleanup(postGate) });
}

function defaultNativePaths(args) {
  const evidenceDir = cliValue(args, 'nativeEvidence') ? resolveFrom(REPO_ROOT, cliValue(args, 'nativeEvidence')) : DEFAULT_NATIVE_EVIDENCE;
  return {
    evidenceDir,
    postGateFile: resolveFrom(REPO_ROOT, cliValue(args, 'postGate') || path.join(evidenceDir, 'clean-post-gate-summary.json')),
    packageAuditFile: resolveFrom(REPO_ROOT, cliValue(args, 'packageAudit') || path.join(evidenceDir, 'final-package-audit.json')),
    soakSummaryFile: resolveFrom(REPO_ROOT, cliValue(args, 'soakSummary') || path.join(evidenceDir, 'native-soak-30m-summary.json')),
  };
}

export function runGoAdapter(args = {}) {
  const paths = defaultNativePaths(args);
  const postGate = existsSync(paths.postGateFile) ? readJsonFile(paths.postGateFile) : null;
  const packageAudit = existsSync(paths.packageAuditFile) ? readJsonFile(paths.packageAuditFile) : null;
  const soakSummary = existsSync(paths.soakSummaryFile) ? readJsonFile(paths.soakSummaryFile) : null;
  const gitArgs = gitSnapshotFromArgs(args, {
    prefix: 'native',
    fallback: { branch: 'unknown', head: postGate?.head || packageAudit?.build?.sourceCommit || 'unknown', dirty: collectDefaultDirty(postGate) },
  });
  const explicitGit = ['nativeHead', 'nativeBranch', 'nativeDirty', 'head', 'branch', 'dirty'].some(k => args[k] !== undefined);
  const git = explicitGit ? gitArgs : null;

  const goJsonArg = cliValue(args, 'goJson');
  const goJsonFile = goJsonArg ? resolveFrom(REPO_ROOT, goJsonArg) : null;
  const goLogFile = resolveFrom(REPO_ROOT, cliValue(args, 'goLog') || path.join(paths.evidenceDir, 'go-test-full.txt'));
  const goListFile = resolveFrom(REPO_ROOT, cliValue(args, 'goList') || path.join(paths.evidenceDir, 'go-test-list-full.txt'));
  const existingGoLog = goLogFile && existsSync(goLogFile) ? goLogFile : null;
  const existingGoList = goListFile && existsSync(goListFile) ? goListFile : null;

  let result;
  if (!goJsonFile || !existsSync(goJsonFile)) {
    result = buildGoBlockedResult({
      reason: goJsonFile ? 'supplied --go-json path does not exist' : 'no --go-json output supplied',
      goJsonFile: null,
      goLogFile: existingGoLog,
      goListFile: existingGoList,
      postGateFile: existsSync(paths.postGateFile) ? paths.postGateFile : null,
      packageAuditFile: existsSync(paths.packageAuditFile) ? paths.packageAuditFile : null,
      soakSummaryFile: existsSync(paths.soakSummaryFile) ? paths.soakSummaryFile : null,
      postGate, packageAudit, soakSummary, git,
    });
  } else {
    const text = readFileSync(goJsonFile, 'utf8');
    const parsedProbe = parseGoTestJson(text);
    if (parsedProbe.jsonEventCount === 0) {
      result = buildGoBlockedResult({
        reason: 'supplied --go-json file contains no structured go test -json event objects (plain text is not per-test evidence)',
        goJsonFile: null,
        goLogFile: goJsonFile,
        goListFile: existingGoList,
        postGateFile: existsSync(paths.postGateFile) ? paths.postGateFile : null,
        packageAuditFile: existsSync(paths.packageAuditFile) ? paths.packageAuditFile : null,
        soakSummaryFile: existsSync(paths.soakSummaryFile) ? paths.soakSummaryFile : null,
        postGate, packageAudit, soakSummary, git,
      });
    } else {
      let expected;
      const argExpected = cliValue(args, 'expectTopLevelTests', 'expectedTopLevelTests');
      if (argExpected !== undefined) expected = Number(argExpected);
      else if (!args.noEnforcePostGateCount && typeof postGate?.topLevelTestCount === 'number') expected = postGate.topLevelTestCount;
      result = buildGoResult({
        text,
        goJsonFile,
        goLogFile: existingGoLog,
        goListFile: existingGoList,
        postGateFile: existsSync(paths.postGateFile) ? paths.postGateFile : null,
        packageAuditFile: existsSync(paths.packageAuditFile) ? paths.packageAuditFile : null,
        soakSummaryFile: existsSync(paths.soakSummaryFile) ? paths.soakSummaryFile : null,
        postGate, packageAudit, soakSummary, git,
        expectedTopLevelTests: expected,
      });
    }
  }
  return { result, written: finishAdapter(result, GO_ENVELOPE, args, ADAPTER) };
}

if (isMain(import.meta.url)) runAdapterMain(ADAPTER, args => runGoAdapter(args));
