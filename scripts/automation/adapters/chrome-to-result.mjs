#!/usr/bin/env node
// Chrome clean-gate acceptance summary -> unified result envelope (web.chrome.json).
//
// Source evidence: tests/browser/results/summary.json (+ summary.md), the
// committed, sanitized summary of the real headless Chrome acceptance run.
// Mapping: every suite assertion -> one envelope assertion; every safety
// assertion -> one envelope assertion. Names/details are sanitized again here
// (IPs, local paths, UUID/long-hex identifiers) and privacyFindings must be 0.
// The adapter never launches Chrome and never edits the summary.
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import {
  REPO_ROOT, artifactPathFor, cliValue, createResult, finishAdapter,
  gitSnapshotFromArgs, isMain, makeArtifact, padNumber, readJsonFile, resolveFrom,
  runAdapterMain, sanitizeFreeText, sanitizeScalar, webPackageFromAudit,
} from './lib.mjs';
import { DEFAULT_UNVERIFIED, recordAssertion, finalizeResult } from '../lib/result.mjs';

const ADAPTER = 'chrome-to-result';
export const CHROME_ENVELOPE = 'web.chrome.json';

function slug(value) {
  return String(value || 'suite').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'SUITE';
}

function chromeUnverified(summary) {
  const lim = Array.isArray(summary.limitations) ? summary.limitations.map(x => String(x)) : [];
  const items = [...DEFAULT_UNVERIFIED];
  const add = (id, area, reason) => items.push({ id, area, reason: sanitizeFreeText(reason, { max: 600 }) });
  if (lim[0]) add('real-bluetooth-usb-output', '真实蓝牙/USB/耳机设备与热插拔', lim[0]);
  else add('real-bluetooth-usb-output', '真实蓝牙/USB/耳机设备与热插拔', 'Chrome Fake Audio Output/设备故障注入仅验证 API 级行为；真实蓝牙/USB/耳机设备未验证。');
  if (lim[1]) add('real-30-humans-sfu', '真人 30 人与真实 SFU/真实网络', lim[1]);
  else add('real-30-humans-sfu', '真人 30 人与真实 SFU/真实网络', '远端成员为合成音轨 + 页面内 attach/removePerson；真人 30 人、真实 SFU 转发与真实网络未验证。');
  if (lim[2] || lim[3]) add('real-sfu-bitrate-stereo', '真实 SFU 码率/立体声协商与实际线上流量', [lim[2], lim[3]].filter(Boolean).join(' '));
  if (lim[4]) add('real-screen-system-sound-capture', '真实屏幕/系统声音采集', lim[4]);
  else add('real-screen-system-sound-capture', '真实屏幕/系统声音采集', '真实屏幕/系统声音采集未验证；相关路径仅使用故障注入或直接调用 limit。');
  if (lim[5]) add('real-visible-window-and-audio-hardware', '真实用户 Chrome 配置/真实声卡/可见窗口', lim[5]);
  add('real-autoplay-policy', '真实浏览器自动播放策略', '验收 Chrome 使用 --autoplay-policy=no-user-gesture-required（headless）；真实浏览器自动播放策略与用户手势解锁未验证。');
  add('visible-window-opened', '可见窗口/真实用户交互', '全部验收为 headless 无可见窗口（raw scope.visibleWindowOpened=false）；可见窗口与真实用户交互未验证。');
  return items;
}

function safeEnvironment(summary, { summaryFile, mdFile, packageAuditFile }) {
  const env = summary.environment || {};
  const clean = (value) => sanitizeFreeText(value, { max: 500 });
  return {
    sourceKind: summary.kind || 'soundisle-web-audio-acceptance-summary',
    generatedAtIso: summary.generatedAtIso || null,
    node: env.node ?? null,
    platform: env.platform ?? null,
    chromePath: env.chromePath ? clean(env.chromePath) : null,
    chromeProduct: env.chromeProduct ?? null,
    chromeRevision: env.chromeRevision ?? null,
    chromeProtocolVersion: env.chromeProtocolVersion ?? null,
    chromeArgs: Array.isArray(env.chromeArgs) ? env.chromeArgs.map(clean) : [],
    userDataDir: env.userDataDir ? clean(env.userDataDir) : null,
    serverOrigin: env.serverOrigin ? clean(env.serverOrigin) : null,
    wsUrl: env.wsUrl ? clean(env.wsUrl) : null,
    headless: env.headless === true,
    groups: Array.isArray(env.groups) ? [...env.groups] : [],
    rawScope: summary.scope ? { ...summary.scope } : null,
    evidenceFiles: {
      summaryJson: 'tests/browser/results/summary.json',
      summaryMd: 'tests/browser/results/summary.md',
      packageAudit: packageAuditFile ? artifactPathFor(packageAuditFile) : null,
    },
    localRawArtifacts: summary.localRawArtifacts?.ignoredByGit === true
      ? 'Raw per-run local artifacts are gitignored; only the sanitized committed summary is used for this envelope.'
      : null,
  };
}

function safeRawSummary(summary) {
  const s = summary.summary || {};
  return {
    suitesTotal: s.suitesTotal ?? null,
    suitesPassed: s.suitesPassed ?? null,
    suitesFailed: s.suitesFailed ?? null,
    suitesErrored: s.suitesErrored ?? null,
    assertionsTotal: s.assertionsTotal ?? null,
    assertionsPassed: s.assertionsPassed ?? null,
    assertionsFailed: s.assertionsFailed ?? null,
    safetyPassed: s.safetyPassed ?? null,
    safetyFailed: s.safetyFailed ?? null,
    exitCode: s.exitCode ?? null,
    fatal: s.fatal ?? null,
  };
}

// Pure builder: takes already-parsed raw evidence (or paths for artifacts) and
// returns a finalized, validated unified result. Used by tests with fixtures.
export function buildChromeResult({
  summary,
  mdFile = null,
  packageAudit = null,
  packageAuditFile = null,
  summaryFile = null,
  git = null,
  startedAt = null,
  finishedAt = null,
} = {}) {
  if (!summary || typeof summary !== 'object' || !Array.isArray(summary.suites)) {
    throw new Error('chrome summary must be an object with suites[]');
  }
  if (!summary.summary || typeof summary.summary !== 'object') throw new Error('chrome summary.summary is required');
  const rawGit = {
    branch: summary.git?.branch || 'unknown',
    head: summary.git?.head || 'unknown',
    dirty: Array.isArray(summary.git?.dirty) ? [...summary.git.dirty] : [],
  };
  const effectiveGit = git || rawGit;
  const started = startedAt || summary.startedAtIso || summary.generatedAtIso || new Date();
  const finished = finishedAt || summary.generatedAtIso || new Date();

  const rawSummaryCounts = summary.summary || {};
  const suiteCountLabel = rawSummaryCounts.suitesTotal ?? summary.suites.length;
  const assertionCountLabel = rawSummaryCounts.assertionsTotal ?? summary.suites.reduce((n, suite) => n + (Array.isArray(suite?.assertions) ? suite.assertions.length : 0), 0);
  const safetyCountLabel = Array.isArray(summary.safety?.assertions) ? summary.safety.assertions.length : 0;
  const result = createResult({
    suiteId: 'web.chrome',
    title: `SoundIsle Web Chrome clean-gate acceptance — ${suiteCountLabel} suites / ${assertionCountLabel} assertions + ${safetyCountLabel} safety (unified envelope)`,
    tier: 'release',
    git: effectiveGit,
    environment: safeEnvironment(summary, { summaryFile, mdFile, packageAuditFile }),
    scope: {
      evidenceLevels: ['real-browser', 'synthetic-audio', 'fault-injection'],
      productionTouched: false,
      realListening: false,
      syntheticAudio: true,
      realMicrophone: false,
      realSpeaker: false,
      realBluetooth: false,
      realNetwork: false,
      humanTest: false,
      productionRoomTouched: false,
      faultInjection: ['api-level-output-sink-playback-fault-injection (raw summary.scope.faultInjection=true; individual fault cases are recorded only inside suite evidence)'],
      notes: '真实 headless Chrome + 合成音轨/本地 P2P loopback + API 级故障注入；无真实麦克风/扬声器/蓝牙/USB/生产房间/真实网络。自动化通过不等于真实设备听感通过。',
    },
    criteria: {
      replayCommand: summary.replayCommand ?? null,
      rawSummary: safeRawSummary(summary),
      rawScope: summary.scope ? { ...summary.scope } : null,
      mapping: 'one envelope assertion per raw suite assertion + one per raw safety assertion; pass:true -> pass, anything else -> fail. Assertion names/details are sanitized (IPs, local paths, UUID/track/device ids redacted); raw actual/expected objects are not copied, only sanitized scalar values.',
      artifactPolicy: 'summary.json + summary.md are hashed artifacts; package info comes from tests/browser/results/phase5/web-package-audit.json. No raw browser harness output is embedded.',
      note: 'Derived from the committed, sanitized clean Chrome acceptance summary; no Chrome/browser run was executed by this adapter. Human listening remains unverified.',
    },
    startedAt: started,
    unverified: chromeUnverified(summary),
    assertions: [],
    rounds: [],
    artifacts: [],
    package: packageAudit,
    gateRequired: true,
  });

  // ---- 1) suite assertions + 2) safety assertions ---------------------------
  let suiteAssertionsRaw = 0;
  let suiteAssertionsMapped = 0;
  let safetyAssertionsRaw = 0;
  let safetyAssertionsMapped = 0;
  let mappedFails = 0;

  for (const [si, suite] of summary.suites.entries()) {
    const suiteId = String(suite?.id || `suite-${si + 1}`);
    const rawAssertions = Array.isArray(suite?.assertions) ? suite.assertions : [];
    suiteAssertionsRaw += rawAssertions.length;
    for (const [ai, a] of rawAssertions.entries()) {
      const status = a?.pass === true ? 'pass' : 'fail';
      if (status === 'fail') mappedFails++;
      const name = sanitizeFreeText(a?.name ?? `${suiteId} assertion ${ai + 1}`, { max: 600 });
      const detailRaw = a?.detail !== undefined ? sanitizeFreeText(a.detail, { max: 1200 }) : '';
      const detail = detailRaw || (status === 'fail' && a?.pass !== false ? `raw assertion pass field was not boolean true (${JSON.stringify(a?.pass)})` : '');
      const expected = sanitizeScalar(a?.expected);
      const actual = sanitizeScalar(a?.actual);
      recordAssertion(result, {
        id: `WEB-CHROME-${slug(suiteId)}-${padNumber(ai + 1, 3)}`,
        category: suiteId,
        name,
        status,
        severity: 'blocker',
        required: true,
        ...(expected !== undefined ? { expected } : {}),
        ...(actual !== undefined ? { actual } : {}),
        ...(detail ? { detail } : {}),
        roundId: null,
        evidence: [`tests/browser/results/summary.json#suites.${si}.assertions.${ai}`],
      });
      suiteAssertionsMapped++;
    }
  }

  const safetyRaw = Array.isArray(summary.safety?.assertions) ? summary.safety.assertions : [];
  safetyAssertionsRaw = safetyRaw.length;
  for (const [ai, a] of safetyRaw.entries()) {
    const status = a?.pass === true ? 'pass' : 'fail';
    if (status === 'fail') mappedFails++;
    const name = sanitizeFreeText(a?.name ?? `safety assertion ${ai + 1}`, { max: 600 });
    const detailRaw = a?.detail !== undefined ? sanitizeFreeText(a.detail, { max: 1200 }) : '';
    const detail = detailRaw || (status === 'fail' && a?.pass !== false ? `raw safety pass field was not boolean true (${JSON.stringify(a?.pass)})` : '');
    const actual = sanitizeScalar(a?.actual);
    const expected = sanitizeScalar(a?.expected);
    recordAssertion(result, {
      id: `WEB-CHROME-SAFETY-${padNumber(ai + 1, 3)}`,
      category: 'safety',
      name,
      status,
      severity: 'blocker',
      required: true,
      ...(expected !== undefined ? { expected } : {}),
      ...(actual !== undefined ? { actual } : {}),
      ...(detail ? { detail } : {}),
      roundId: null,
      evidence: [`tests/browser/results/summary.json#safety.assertions.${ai}`],
    });
    safetyAssertionsMapped++;
  }

  // ---- 3) integrity: counts/status/git must agree with raw summary ---------
  const s = summary.summary;
  const addIntegrityFail = (id, name, detail) => recordAssertion(result, {
    id, category: 'integrity', name, status: 'fail', severity: 'blocker', required: true,
    detail: sanitizeFreeText(detail, { max: 1200 }), roundId: null, evidence: ['tests/browser/results/summary.json#summary'],
  });
  if (typeof s.assertionsTotal === 'number' && s.assertionsTotal !== suiteAssertionsRaw) {
    addIntegrityFail('WEB-CHROME-COUNT-MISMATCH', 'Envelope suite assertion count matches raw summary.assertionsTotal', `raw summary.assertionsTotal=${s.assertionsTotal} but suites[] contains ${suiteAssertionsRaw} assertions; mapping is incomplete and must not pass`);
  }
  if (typeof s.suitesTotal === 'number' && s.suitesTotal !== summary.suites.length) {
    addIntegrityFail('WEB-CHROME-SUITE-COUNT-MISMATCH', 'Envelope suite count matches raw summary.suitesTotal', `raw summary.suitesTotal=${s.suitesTotal} but suites[] contains ${summary.suites.length} suites`);
  }
  const safetyExpected = (typeof s.safetyPassed === 'number' ? s.safetyPassed : 0) + (typeof s.safetyFailed === 'number' ? s.safetyFailed : 0);
  if (typeof s.safetyPassed === 'number' && safetyExpected !== safetyAssertionsRaw) {
    addIntegrityFail('WEB-CHROME-SAFETY-COUNT-MISMATCH', 'Envelope safety assertion count matches raw summary safety counts', `raw safetyPassed+safetyFailed=${safetyExpected} but safety.assertions has ${safetyAssertionsRaw} entries`);
  }
  const rawFailIndicators = [];
  if (typeof s.exitCode === 'number' && s.exitCode !== 0) rawFailIndicators.push(`summary.exitCode=${s.exitCode}`);
  if (typeof s.suitesFailed === 'number' && s.suitesFailed > 0) rawFailIndicators.push(`summary.suitesFailed=${s.suitesFailed}`);
  if (typeof s.suitesErrored === 'number' && s.suitesErrored > 0) rawFailIndicators.push(`summary.suitesErrored=${s.suitesErrored}`);
  if (typeof s.assertionsFailed === 'number' && s.assertionsFailed > 0) rawFailIndicators.push(`summary.assertionsFailed=${s.assertionsFailed}`);
  if (typeof s.safetyFailed === 'number' && s.safetyFailed > 0) rawFailIndicators.push(`summary.safetyFailed=${s.safetyFailed}`);
  if (s.fatal !== null && s.fatal !== undefined) rawFailIndicators.push('summary.fatal is non-null');
  const anyFailingSuite = summary.suites.filter(suite => suite?.status !== undefined && suite.status !== 'pass').map(suite => `${suite.id}=${suite.status}`);
  if (anyFailingSuite.length) rawFailIndicators.push(`suite status: ${anyFailingSuite.join(', ')}`);
  if (rawFailIndicators.length && mappedFails === 0) {
    addIntegrityFail('WEB-CHROME-SUMMARY-FAILED', 'Raw Chrome summary reports failure and no raw assertion failure mapped', `${rawFailIndicators.join('; ')}; raw summary must not be upgraded to pass`);
  }
  if (effectiveGit.dirty && effectiveGit.dirty.length) {
    addIntegrityFail('WEB-CHROME-GIT-DIRTY', 'Chrome clean-gate evidence git snapshot is clean', `effective git.dirty=${JSON.stringify(effectiveGit.dirty)}; clean-gate Chrome evidence must be bound to a clean tree`);
  }

  // ---- 4) artifacts / package / criteria -----------------------------------
  const artifacts = [];
  const addArtifact = (artifact) => { if (artifact) artifacts.push(artifact); };
  if (summaryFile) addArtifact(makeArtifact(summaryFile, { kind: 'chrome-summary', description: 'Sanitized Chrome acceptance summary (suite + safety assertions, environment, scope).' }));
  else if (summary.reportPath) {
    // Fallback only for fixture builders that embed paths inside the summary.
    const candidate = path.resolve(REPO_ROOT, summary.jsonPath || 'tests/browser/results/summary.json');
    if (existsSync(candidate)) addArtifact(makeArtifact(candidate, { kind: 'chrome-summary', description: 'Sanitized Chrome acceptance summary.' }));
  }
  if (mdFile) addArtifact(makeArtifact(mdFile, { kind: 'chrome-report', description: 'Human-readable sanitized Chrome acceptance report (summary.md).' }));
  if (packageAuditFile) addArtifact(makeArtifact(packageAuditFile, { kind: 'web-package-audit', description: 'Web release candidate package audit binding package hashes to the clean tree and 30m soak web files.' }));
  result.artifacts = artifacts;

  result.package = packageAudit
    ? (packageAudit.ecosystem ? packageAudit : webPackageFromAudit(packageAudit, { auditFile: packageAuditFile }))
    : null;
  result.criteria = {
    ...result.criteria,
    envelopeAssertionBreakdown: {
      suiteAssertionsRaw,
      suiteAssertionsMapped,
      safetyAssertionsRaw,
      safetyAssertionsMapped,
      integrityAssertions: result.assertions.length - suiteAssertionsMapped - safetyAssertionsMapped,
      totalEnvelopeAssertions: result.assertions.length,
    },
    cleanGateBinding: {
      branch: effectiveGit.branch,
      head: effectiveGit.head,
      dirty: [...effectiveGit.dirty],
      rawSummary: safeRawSummary(summary),
      rawFailureIndicators: [...rawFailIndicators],
    },
  };

  return finalizeResult(result, { finishedAt: finished, durationMs: summary.durationMs });
}

export function runChromeAdapter(args = {}) {
  const summaryFile = resolveFrom(REPO_ROOT, cliValue(args, 'summary') || 'tests/browser/results/summary.json');
  const mdFile = resolveFrom(REPO_ROOT, cliValue(args, 'summaryMd') || 'tests/browser/results/summary.md');
  const packageAuditFile = resolveFrom(REPO_ROOT, cliValue(args, 'packageAudit', 'webPackageAudit') || 'tests/browser/results/phase5/web-package-audit.json');
  const summary = readJsonFile(summaryFile);
  const packageAudit = existsSync(packageAuditFile) ? readJsonFile(packageAuditFile) : null;
  if (!packageAudit) throw new Error(`web package audit evidence missing: ${path.basename(packageAuditFile)} (required for package info)`);
  if (!existsSync(mdFile)) throw new Error(`Chrome summary.md evidence missing: ${path.basename(mdFile)} (required artifact)`);
  const git = gitSnapshotFromArgs(args, {
    prefix: 'chrome',
    fallback: {
      branch: summary.git?.branch || 'unknown',
      head: summary.git?.head || 'unknown',
      dirty: Array.isArray(summary.git?.dirty) ? summary.git.dirty : [],
    },
  });
  // Only override git when an explicit argument was supplied; otherwise keep raw summary git verbatim.
  const explicitGit = ['chromeHead', 'chromeBranch', 'chromeDirty', 'head', 'branch', 'dirty'].some(k => args[k] !== undefined);
  const result = buildChromeResult({
    summary, mdFile, packageAudit, packageAuditFile, summaryFile,
    git: explicitGit ? git : null,
  });
  return { result, written: finishAdapter(result, CHROME_ENVELOPE, args, ADAPTER) };
}

if (isMain(import.meta.url)) runAdapterMain(ADAPTER, args => runChromeAdapter(args));
