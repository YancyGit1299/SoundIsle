// SoundIsle automation result library (schema v1 proposal implementation).
// Node built-ins only. This is test/reporting infrastructure: it never touches
// audio, devices, SFU, network configuration or production services.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';

export const RESULT_SCHEMA_VERSION = '1.0';
export const RESULT_KIND = 'soundisle.automation.result';
export const EXIT_CODES = Object.freeze({ pass: 0, fail: 1, error: 2, blocked: 3, skipped: 3 });
export const STATUSES = ['pass', 'fail', 'error', 'blocked', 'skipped'];
export const SEVERITIES = ['blocker', 'major', 'minor', 'info'];
export const TIERS = ['commit', 'release', 'diagnostic'];
// Zero-human test policy: all automation runs are synthetic/fake/local only.
// Human listening and production-room access are always false/unverified.
export const HUMAN_TEST_POLICY = Object.freeze({
  humanTest: false,
  realListening: false,
  productionTouched: false,
  productionRoomTouched: false,
  humanListening: 'unverified',
  note: 'Zero-human test policy: automated local synthetic/fake-device testing only. Real device listening, real hardware, real network and production room are NOT verified.',
});
// Canonical failure-triage buckets (final execution requirements). Legacy names
// used by Phase 1-5 docs/results are normalized on write.
export const TRIAGE_BUCKETS = Object.freeze([
  'INFRA', 'FIXTURE', 'FLAKY', 'GRAPH', 'SHARE', 'LIFECYCLE', 'PLAYBACK', 'GAIN',
  'RTP', 'DIAG', 'NATIVE-DEVICE', 'NATIVE-AUDIO', 'NATIVE-VIDEO', 'INTEROP', 'FEATURE-GAP', 'EXPECTATION',
]);
const TRIAGE_ALIASES = Object.freeze({
  'TEST-EXPECTATION': 'EXPECTATION',
  'NATIVE-ROUTE': 'NATIVE-DEVICE',
  'NATIVE-FPS': 'NATIVE-VIDEO',
  'ERROR': 'INFRA',
});

export function canonicalTriageBucket(bucket) {
  let b = String(bucket ?? '').trim().replace(/^TRIAGE-/, '');
  b = TRIAGE_ALIASES[b] || b;
  if (!TRIAGE_BUCKETS.includes(b)) throw new Error(`invalid triage bucket: ${bucket} (allowed: ${TRIAGE_BUCKETS.join(', ')})`);
  return b;
}

const REQUIRED_SCOPE = [
  'evidenceLevels', 'productionTouched', 'realListening', 'syntheticAudio',
  'realMicrophone', 'realSpeaker', 'realBluetooth', 'realNetwork',
];
const EVIDENCE_LEVELS = ['unit', 'real-browser', 'real-native', 'local-sfu', 'real-network', 'synthetic-audio', 'fault-injection', 'soak'];
export const DEFAULT_UNVERIFIED = Object.freeze([
  { id: 'real-device-listening', area: '真实耳机/扬声器听感与真实设备', reason: '自动化不含真实耳机、扬声器、蓝牙、声学回声或 AGC/降噪听感验收。' },
  { id: 'production-room', area: '生产固定 club 房间/真实公网', reason: '自动化仅使用本机本地 SFU，未进入生产房间或真实公网。' },
]);
const INBOUND_DELTA_FIELDS = [
  'packetsReceived', 'packetsLost', 'bytesReceived', 'jitterBufferDelay', 'jitterBufferEmittedCount',
  'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'fecPacketsReceived',
  'fecPacketsDiscarded', 'totalSamplesReceived', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration',
];
const OUTBOUND_DELTA_FIELDS = [
  'packetsSent', 'bytesSent', 'retransmittedPacketsSent', 'retransmittedBytesSent',
  'nackCount', 'pliCount', 'firCount', 'packetsDiscarded',
];

export function isoNow(date = new Date()) {
  return (date instanceof Date ? date : new Date(date)).toISOString();
}

function identityPart(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'run';
}

export function makeRunId({ suiteId, scenarioId = '', tier = 'commit', startedAt = new Date(), head = '' } = {}) {
  const d = startedAt instanceof Date ? startedAt : new Date(startedAt);
  const p = n => String(n).padStart(2, '0');
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  const parts = ['run', stamp, identityPart(tier), identityPart(suiteId)];
  if (scenarioId) parts.push(identityPart(scenarioId));
  if (head) parts.push(identityPart(String(head).slice(0, 12)));
  return parts.join('-');
}

export function gitSnapshot(cwd = process.cwd()) {
  const run = args => {
    try {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10000 });
      return r.status === 0 ? r.stdout : '';
    } catch { return ''; }
  };
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD']).trim() || 'unknown';
  const head = run(['rev-parse', 'HEAD']).trim() || 'unknown';
  const porcelain = run(['status', '--porcelain']);
  const dirty = porcelain ? porcelain.split(/\r?\n/).filter(Boolean).map(line => line.slice(3)) : [];
  return { branch, head, dirty };
}

export function exitCodeForStatus(status) {
  return EXIT_CODES[status] ?? 2;
}

function validateScope(scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new Error('result.scope must be an object');
  for (const key of REQUIRED_SCOPE) if (!(key in scope)) throw new Error(`result.scope.${key} is required`);
  if (!Array.isArray(scope.evidenceLevels) || !scope.evidenceLevels.length) throw new Error('result.scope.evidenceLevels must be a non-empty array');
  for (const level of scope.evidenceLevels) if (!EVIDENCE_LEVELS.includes(level)) throw new Error(`invalid evidence level: ${level}`);
  if (scope.productionTouched !== false) throw new Error('automation result must declare productionTouched=false');
  if (scope.realListening !== false) throw new Error('automation result must declare realListening=false (human listening is recorded separately)');
  for (const key of ['syntheticAudio', 'realMicrophone', 'realSpeaker', 'realBluetooth', 'realNetwork']) {
    if (typeof scope[key] !== 'boolean') throw new Error(`result.scope.${key} must be boolean`);
  }
  for (const key of ['humanTest', 'productionRoomTouched']) {
    if (key in scope && scope[key] !== false) throw new Error(`result.scope.${key} must be false (zero-human policy)`);
  }
  if (scope.faultInjection !== undefined && !Array.isArray(scope.faultInjection)) throw new Error('result.scope.faultInjection must be an array');
  return scope;
}

function defaultScope(scope = {}) {
  return validateScope({
    evidenceLevels: ['unit'],
    productionTouched: false,
    realListening: false,
    syntheticAudio: false,
    realMicrophone: false,
    realSpeaker: false,
    realBluetooth: false,
    realNetwork: false,
    humanTest: false,
    productionRoomTouched: false,
    faultInjection: [],
    ...scope,
  });
}

export function createResult({
  suiteId, scenarioId = '', title, tier = 'commit', git, environment = {}, scope, criteria = {},
  gateRequired = true, startedAt = new Date(), runId, unverified = [], assertions = [], rounds = [], artifacts = [],
  package: packageInfo = null, humanListening = null,
} = {}) {
  if (!suiteId) throw new Error('createResult requires suiteId');
  if (!title) throw new Error('createResult requires title');
  if (!TIERS.includes(tier)) throw new Error(`invalid tier: ${tier}`);
  const started = startedAt instanceof Date ? startedAt : new Date(startedAt);
  if (Number.isNaN(started.getTime())) throw new Error('invalid startedAt');
  const result = {
    schemaVersion: RESULT_SCHEMA_VERSION,
    kind: RESULT_KIND,
    runId: runId || makeRunId({ suiteId, scenarioId, tier, startedAt: started, head: git?.head || '' }),
    suiteId,
    ...(scenarioId ? { scenarioId } : {}),
    title,
    tier,
    startedAt: isoNow(started),
    finishedAt: isoNow(started),
    durationMs: 0,
    status: 'blocked',
    git: git || { branch: 'unknown', head: 'unknown', dirty: [] },
    environment: { ...environment },
    package: packageInfo || environment.package || environment.webPackage || null,
    scope: defaultScope(scope),
    humanTest: false,
    realListening: false,
    productionTouched: false,
    productionRoomTouched: false,
    humanListening: humanListening || {
      status: 'unverified', humanTest: false, realListening: false,
      productionTouched: false, productionRoomTouched: false,
      note: HUMAN_TEST_POLICY.note,
    },
    criteria: { ...criteria },
    assertions: [...assertions],
    rounds: [...rounds],
    summary: { assertionsTotal: 0, assertionsPassed: 0, assertionsFailed: 0, assertionsSkipped: 0, clients: 0, rounds: 0 },
    artifacts: artifacts.map(normalizeArtifact),
    unverified: unverified.map(normalizeUnverified),
    gate: { required: !!gateRequired, eligible: false, blockers: [], automatedPass: false, automatedStatus: 'automated-fail', humanListening: 'unverified' },
    triage: null,
  };
  return result;
}

export function normalizeUnverified(item) {
  if (!item || typeof item !== 'object') throw new Error('unverified item must be an object');
  if (!item.id || !item.area || !item.reason) throw new Error('unverified item requires id, area, reason');
  return { id: String(item.id), area: String(item.area), reason: String(item.reason), ...(item.impact ? { impact: String(item.impact) } : {}), ...(item.suggestedCheck ? { suggestedCheck: String(item.suggestedCheck) } : {}) };
}

export function addUnverified(result, item) {
  const normalized = normalizeUnverified(item);
  if (!result.unverified.some(x => x.id === normalized.id)) result.unverified.push(normalized);
  return normalized;
}

export function addArtifact(result, artifact) {
  const item = normalizeArtifact(artifact);
  result.artifacts.push(item);
  return item;
}

function normalizeArtifact(artifact) {
  if (!artifact || typeof artifact !== 'object') throw new Error('artifact must be an object');
  if (!artifact.kind || !artifact.path) throw new Error('artifact requires kind and path');
  const normalized = artifact.path.replace(/\\/g, '/');
  if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`artifact path must be relative and inside the run directory: ${artifact.path}`);
  }
  return {
    kind: String(artifact.kind), path: normalized,
    ...(artifact.sha256 ? { sha256: String(artifact.sha256) } : {}),
    ...(artifact.redacted !== undefined ? { redacted: !!artifact.redacted } : {}),
    ...(artifact.description ? { description: String(artifact.description) } : {}),
  };
}

export function recordAssertion(result, assertion = {}) {
  const allowed = ['id', 'category', 'name', 'status', 'severity', 'expected', 'actual', 'detail', 'roundId', 'evidence', 'required'];
  if (!assertion.id || !assertion.category || !assertion.name) throw new Error('assertion requires id, category and name');
  if (!['pass', 'fail', 'skip'].includes(assertion.status)) throw new Error(`invalid assertion status: ${assertion.status}`);
  const severity = assertion.severity || 'blocker';
  if (!SEVERITIES.includes(severity)) throw new Error(`invalid severity: ${severity}`);
  const item = {
    id: String(assertion.id),
    category: String(assertion.category),
    name: String(assertion.name),
    status: assertion.status,
    severity,
    required: assertion.required !== false,
    ...(assertion.expected !== undefined ? { expected: assertion.expected } : {}),
    ...(assertion.actual !== undefined ? { actual: assertion.actual } : {}),
    ...(assertion.detail !== undefined ? { detail: String(assertion.detail) } : {}),
    ...(assertion.roundId !== undefined ? { roundId: assertion.roundId } : { roundId: null }),
    ...(assertion.evidence !== undefined ? { evidence: Array.isArray(assertion.evidence) ? assertion.evidence.map(String) : [String(assertion.evidence)] } : {}),
  };
  result.assertions.push(item);
  return item;
}

export function recordRound(result, round = {}) {
  if (!round.roundId || !round.phase) throw new Error('round requires roundId and phase');
  if (!Array.isArray(round.clients)) throw new Error('round.clients must be an array');
  for (const c of round.clients) {
    if (!c || !c.id || !c.name || !c.role) throw new Error('round client requires id, name and role');
  }
  const normalized = { ...round };
  result.rounds.push(normalized);
  return normalized;
}

export function setTriage(result, triage) {
  if (triage == null) { result.triage = null; return null; }
  if (!triage.performed || !Array.isArray(triage.buckets)) throw new Error('triage requires performed and buckets[]');
  for (const b of triage.buckets) {
    if (!b.bucket) throw new Error('invalid triage bucket: missing bucket');
    b.bucket = canonicalTriageBucket(b.bucket);
    if (!b.owner || !b.severity || !Array.isArray(b.assertionIds) || !b.nextAction) throw new Error('triage bucket requires bucket, owner, severity, assertionIds[], nextAction');
  }
  result.triage = triage;
  return triage;
}

function deltaFields(current, previous, fields) {
  const out = {};
  for (const f of fields) {
    const c = typeof current?.[f] === 'number' ? current[f] : null;
    const p = typeof previous?.[f] === 'number' ? previous[f] : null;
    out[f] = c != null && p != null ? c - p : null;
  }
  out.jitterBufferDelayAvgMs = out.jitterBufferEmittedCount > 0 && out.jitterBufferDelay != null
    ? Number((out.jitterBufferDelay / out.jitterBufferEmittedCount * 1000).toFixed(3)) : null;
  return out;
}

// Fill round window deltas from consecutive round snapshots when the runner did
// not already supply in-app schema-3 windowDelta values. Existing non-null
// in-app deltas are preserved; a null placeholder (or a missing key) is
// computed for later rounds and kept null for the first sample. A counter reset
// (a cumulative value going backwards, e.g. after reconnect) produces null plus
// a `*Reset: true` marker instead of a misleading negative delta.
export function enrichRoundDeltas(rounds) {
  const previousByClient = new Map();
  const hasDelta = value => value !== null && value !== undefined;
  const rowKeyOf = (group, row) => group === 'inbound'
    ? (row.ssrc ?? row.trackIdentifier ?? row.peerName ?? row.id)
    : (row.ssrc ?? row.mid ?? row.senderKind ?? row.id);
  for (const round of rounds) {
    for (const client of round.clients || []) {
      const key = client.id || client.name;
      const previous = previousByClient.get(key) || null;
      if (client.rtp) {
        for (const group of ['inbound', 'outbound']) {
          const fields = group === 'inbound' ? INBOUND_DELTA_FIELDS : OUTBOUND_DELTA_FIELDS;
          const prevMap = new Map((previous?.rtp?.[group] || []).map(row => [rowKeyOf(group, row), row]));
          for (const row of client.rtp[group] || []) {
            if (hasDelta(row.windowDelta)) continue;
            const prev = prevMap.get(rowKeyOf(group, row));
            if (!prev) { row.windowDelta = null; continue; }
            const primary = group === 'inbound' ? 'packetsReceived' : 'packetsSent';
            const reset = typeof row[primary] === 'number' && typeof prev[primary] === 'number' && row[primary] < prev[primary];
            if (reset) { row.windowDelta = null; row.windowReset = true; }
            else row.windowDelta = deltaFields(row, prev, fields);
          }
        }
      }
      if (client.graph?.counters) {
        if (!hasDelta(client.graph.countersDelta)) {
          const prevCounters = previous?.graph?.counters;
          if (!prevCounters) {
            client.graph.countersDelta = null;
          } else {
            const keys = Object.keys(client.graph.counters).filter(k => typeof client.graph.counters[k] === 'number');
            const reset = keys.some(k => typeof prevCounters[k] === 'number' && client.graph.counters[k] < prevCounters[k]);
            if (reset) { client.graph.countersDelta = null; client.graph.countersReset = true; }
            else client.graph.countersDelta = Object.fromEntries(keys.map(k => [k, typeof prevCounters[k] === 'number' ? client.graph.counters[k] - prevCounters[k] : null]));
          }
        }
      }
      if (client.playback?.elementTransitions) {
        const tr = client.playback.elementTransitions, pr = previous?.playback?.elementTransitions;
        if (!hasDelta(tr.windowDelta)) {
          if (!pr) {
            tr.windowDelta = null;
          } else {
            const reset = (typeof tr.pause === 'number' && typeof pr.pause === 'number' && tr.pause < pr.pause)
              || (typeof tr.resume === 'number' && typeof pr.resume === 'number' && tr.resume < pr.resume);
            if (reset) { tr.windowDelta = null; tr.windowReset = true; }
            else tr.windowDelta = {
              pause: typeof tr.pause === 'number' && typeof pr.pause === 'number' ? tr.pause - pr.pause : null,
              resume: typeof tr.resume === 'number' && typeof pr.resume === 'number' ? tr.resume - pr.resume : null,
            };
          }
        }
      }
      previousByClient.set(key, client);
    }
  }
  return rounds;
}

export function sanitizeErrorText(text, { max = 1200 } = {}) {
  let s = String(text ?? '');
  s = s.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '<redacted-private-key>')
    .replace(/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g, '<ip>')
    .replace(/(?<![0-9A-Fa-f:])(?:\[[0-9A-Fa-f:]{2,}\]|(?:[0-9A-Fa-f]{1,4}:){1,7}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?|::[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)(?![0-9A-Fa-f:])/g, '<ip>')
    .replace(/[A-Za-z]:\\[^"'\r\n<]*/g, '<local-path>')
    .replace(/\\\\[^"'\r\n<]+/g, '<local-path>')
    .replace(/\/(?:Users|home|root|tmp)\/[^"'\r\n<]*/g, '<local-path>');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function gateBlockersFor(result) {
  const blockers = [];
  if (result.status !== 'pass') blockers.push(`suite status: ${result.status}`);
  for (const a of result.assertions) if (a.required !== false && a.status !== 'pass') blockers.push(`${a.id} ${a.status}`);
  if (!result.assertions.some(a => a.required !== false)) blockers.push('no required assertions recorded');
  return blockers;
}

export function finalizeResult(result, { status, finishedAt = new Date(), durationMs, cleanup, triage } = {}) {
  if (!result || result.kind !== RESULT_KIND) throw new Error('finalizeResult expects a result created by createResult');
  const finished = finishedAt instanceof Date ? finishedAt : new Date(finishedAt);
  if (Number.isNaN(finished.getTime())) throw new Error('invalid finishedAt');
  result.finishedAt = isoNow(finished);
  result.durationMs = Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : Math.max(0, finished.getTime() - new Date(result.startedAt).getTime());
  if (cleanup !== undefined) result.cleanup = cleanup;
  if (triage !== undefined) setTriage(result, triage);
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const a of result.assertions) counts[a.status]++;
  const clientIds = new Set(); for (const r of result.rounds) for (const c of r.clients || []) clientIds.add(c.id || c.name);
  result.summary = {
    assertionsTotal: result.assertions.length,
    assertionsPassed: counts.pass,
    assertionsFailed: counts.fail,
    assertionsSkipped: counts.skip,
    clients: clientIds.size,
    rounds: result.rounds.length,
  };
  const failed = result.assertions.filter(a => a.status === 'fail');
  const requiredSkipped = result.assertions.filter(a => a.status === 'skip' && a.required !== false);
  const optionalSkipped = result.assertions.filter(a => a.status === 'skip' && a.required === false);
  const hasRequired = result.assertions.some(a => a.required !== false);
  let computed;
  if (failed.length) computed = 'fail';
  else if (requiredSkipped.length) computed = 'blocked';
  else if (!hasRequired) computed = 'error';
  else computed = 'pass';
  result.status = status || computed;
  if (result.status === 'pass' && (failed.length || requiredSkipped.length || !hasRequired)) {
    throw new Error('cannot mark result pass when required assertions failed/skipped or none ran');
  }
  for (const a of optionalSkipped) {
    if (!result.unverified.some(u => u.id === `assertion:${a.id}`)) {
      result.unverified.push({ id: `assertion:${a.id}`, area: a.name, reason: a.detail || 'optional check was skipped' });
    }
  }
  const blockers = gateBlockersFor(result);
  const automatedPass = result.status === 'pass' && blockers.length === 0;
  result.gate = {
    ...result.gate,
    required: !!result.gate.required,
    eligible: automatedPass,
    blockers,
    automatedPass,
    automatedStatus: automatedPass ? 'automated-pass' : 'automated-fail',
    humanListening: 'unverified',
  };
  // Zero-human policy is enforced on every envelope; human listening is never
  // inferred from an automated pass.
  result.humanTest = false;
  result.realListening = false;
  result.productionTouched = false;
  result.productionRoomTouched = false;
  result.humanListening = {
    ...(result.humanListening || {}),
    status: 'unverified',
    humanTest: false,
    realListening: false,
    productionTouched: false,
    productionRoomTouched: false,
    note: result.humanListening?.note || HUMAN_TEST_POLICY.note,
  };
  validateResult(result);
  return result;
}

export function validateResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('result must be an object');
  for (const key of ['schemaVersion', 'kind', 'runId', 'suiteId', 'title', 'tier', 'startedAt', 'finishedAt', 'durationMs', 'status', 'git', 'environment', 'package', 'scope', 'criteria', 'assertions', 'rounds', 'summary', 'artifacts', 'unverified', 'gate', 'triage', 'productionTouched', 'realListening', 'humanTest', 'productionRoomTouched', 'humanListening']) {
    if (!(key in result)) throw new Error(`result.${key} is required`);
  }
  if (result.schemaVersion !== RESULT_SCHEMA_VERSION) throw new Error(`unsupported result schemaVersion: ${result.schemaVersion}`);
  if (result.kind !== RESULT_KIND) throw new Error(`invalid result kind: ${result.kind}`);
  if (!TIERS.includes(result.tier)) throw new Error(`invalid tier: ${result.tier}`);
  if (!STATUSES.includes(result.status)) throw new Error(`invalid status: ${result.status}`);
  if (!result.git || !result.git.branch || !result.git.head || !Array.isArray(result.git.dirty)) throw new Error('result.git requires branch, head, dirty[]');
  if (result.package !== null && (typeof result.package !== 'object' || Array.isArray(result.package))) throw new Error('result.package must be null or an object');
  if (result.productionTouched !== false || result.realListening !== false || result.humanTest !== false || result.productionRoomTouched !== false) {
    throw new Error('zero-human policy: productionTouched/realListening/humanTest/productionRoomTouched must all be false');
  }
  if (!result.humanListening || result.humanListening.status !== 'unverified' || result.humanListening.humanTest !== false || result.humanListening.realListening !== false || result.humanListening.productionRoomTouched !== false) {
    throw new Error('zero-human policy: humanListening must be status=unverified with humanTest=false and realListening=false');
  }
  validateScope(result.scope);
  if (!Array.isArray(result.assertions) || !Array.isArray(result.rounds) || !Array.isArray(result.artifacts) || !Array.isArray(result.unverified)) throw new Error('assertions/rounds/artifacts/unverified must be arrays');
  for (const a of result.assertions) {
    if (!a.id || !a.category || !a.name) throw new Error('assertion requires id, category, name');
    if (!['pass', 'fail', 'skip'].includes(a.status)) throw new Error(`invalid assertion status: ${a.status}`);
    if (!SEVERITIES.includes(a.severity)) throw new Error(`invalid assertion severity: ${a.severity}`);
  }
  const counts = { pass: 0, fail: 0, skip: 0 }; for (const a of result.assertions) counts[a.status]++;
  const s = result.summary;
  if (!s || s.assertionsTotal !== result.assertions.length || s.assertionsPassed !== counts.pass || s.assertionsFailed !== counts.fail || s.assertionsSkipped !== counts.skip) {
    throw new Error('result.summary assertion counts do not match assertions[]');
  }
  const roundClientIds = new Set();
  for (const round of result.rounds) for (const client of round.clients || []) roundClientIds.add(client.id || client.name);
  if (s.rounds !== result.rounds.length) throw new Error('result.summary.rounds does not match rounds[]');
  if (s.clients !== roundClientIds.size) throw new Error('result.summary.clients does not match round clients');
  const hasRequired = result.assertions.some(a => a.required !== false);
  const requiredBad = result.assertions.some(a => a.required !== false && a.status !== 'pass');
  if (result.status === 'pass' && (counts.fail > 0 || requiredBad || !hasRequired)) {
    throw new Error('result.status pass is inconsistent with required assertions');
  }
  for (const u of result.unverified) normalizeUnverified(u);
  if (!result.gate || typeof result.gate.required !== 'boolean' || typeof result.gate.eligible !== 'boolean' || !Array.isArray(result.gate.blockers)) throw new Error('result.gate requires required, eligible, blockers[]');
  if (!result.gate.blockers.every(b => typeof b === 'string')) throw new Error('result.gate.blockers must be strings');
  const expectedBlockers = gateBlockersFor(result);
  const expectedEligible = result.status === 'pass' && expectedBlockers.length === 0;
  if (result.gate.eligible !== expectedEligible) {
    throw new Error(`result.gate.eligible is inconsistent (expected ${expectedEligible})`);
  }
  if (result.gate.automatedPass !== expectedEligible) throw new Error('result.gate.automatedPass is inconsistent with automated gate state');
  if (result.gate.automatedStatus !== (expectedEligible ? 'automated-pass' : 'automated-fail')) throw new Error('result.gate.automatedStatus must be automated-pass/automated-fail matching automated gate state');
  if (result.gate.humanListening !== 'unverified') throw new Error('result.gate.humanListening must be unverified (zero-human policy)');
  if (result.gate.eligible && result.gate.blockers.length) throw new Error('eligible result must not have gate blockers');
  if (!result.gate.eligible) {
    const missingBlockers = expectedBlockers.filter(b => !result.gate.blockers.includes(b));
    const extraBlockers = result.gate.blockers.filter(b => !expectedBlockers.includes(b));
    if (missingBlockers.length || extraBlockers.length) {
      throw new Error(`result.gate.blockers do not match computed gate state: missing=${JSON.stringify(missingBlockers)} extra=${JSON.stringify(extraBlockers)}`);
    }
  }
  if (result.triage !== null && result.triage !== undefined) {
    if (!result.triage.performed || !Array.isArray(result.triage.buckets)) throw new Error('result.triage requires performed and buckets[]');
    for (const b of result.triage.buckets) {
      if (!b || !b.bucket) throw new Error('triage bucket requires bucket');
      if (!TRIAGE_BUCKETS.includes(b.bucket)) throw new Error(`invalid triage bucket: ${b.bucket}`);
    }
  }
  return true;
}

const SENSITIVE_KEY = /^(?:token|accessToken|inviteToken|authorization|password|passwd|privateKey|roomCode|roomId|sessionToken|cookie|headers|secret)$/i;
const SENSITIVE_VALUE_KEY = /^(?:access|invite|room)$/i;
const ICE_UFRAG_KEY = /^(?:usernameFragment|iceLocalUsernameFragment|iceRemoteUsernameFragment)$/;
const TRACK_ID_KEY = /^(?:trackIdentifier|trackId|selfTrackId)$/;
const TRACK_ID_LIST_KEY = /^(?:trackIds|selfTrackIds)$/;
const TRACK_ALIAS = /^(?:track-[A-Za-z0-9_-]+|<redacted-track-id>)$/;
const ROUTE_ALIAS = /^(?:成员\d+-(?:mic|sound|screen)|route-[A-Za-z0-9_-]+|<redacted-route-id>)$/;
const RAW_ID = /^(?:[0-9A-Fa-f]{8,}(?:-(?:mic|sound|screen))?|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:peer|user|client)-[A-Za-z0-9_-]+)$/;
const IPV6_RE = /(?<![0-9A-Fa-f:])(?:\[[0-9A-Fa-f:]{2,}\]|(?:[0-9A-Fa-f]{1,4}:){1,7}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?|::[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)(?![0-9A-Fa-f:])/;

function collectPrivacyFindings(value, at, out) {
  if (typeof value === 'string') {
    if (/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/.test(value)) out.push({ path: at, kind: 'ipv4' });
    if (value.trim() && isIP(value.trim())) out.push({ path: at, kind: 'ip' });
    if (IPV6_RE.test(value)) out.push({ path: at, kind: 'ipv6' });
    if (/[A-Za-z]:\\|\\\\[^\s]|\/(?:Users|home|root|tmp)\//.test(value)) out.push({ path: at, kind: 'local-path' });
    if (/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(value) || /-----BEGIN [^-]*PRIVATE KEY-----/.test(value)) out.push({ path: at, kind: 'secret' });
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) { value.forEach((v, i) => collectPrivacyFindings(v, `${at}[${i}]`, out)); return; }
  for (const [key, v] of Object.entries(value)) {
    const atKey = `${at}.${key}`;
    if (SENSITIVE_KEY.test(key)) out.push({ path: atKey, kind: 'sensitive-key' });
    else if (SENSITIVE_VALUE_KEY.test(key) && ((typeof v === 'string' && v.trim()) || typeof v === 'number')) out.push({ path: atKey, kind: 'sensitive-key' });
    if (ICE_UFRAG_KEY.test(key) && typeof v === 'string' && v.trim() && v !== '<redacted-ice-ufrag>') out.push({ path: atKey, kind: 'ice-ufrag' });
    if (TRACK_ID_KEY.test(key) && typeof v === 'string' && v.trim() && !TRACK_ALIAS.test(v)) out.push({ path: atKey, kind: 'track-id' });
    if (TRACK_ID_LIST_KEY.test(key) && Array.isArray(v)) {
      for (const item of v) if (typeof item === 'string' && item.trim() && !TRACK_ALIAS.test(item)) out.push({ path: atKey, kind: 'track-id' });
    }
    if ((key === 'routeId') && typeof v === 'string' && v.trim() && !ROUTE_ALIAS.test(v)) out.push({ path: atKey, kind: 'route-id' });
    if (key === 'routeIds' && Array.isArray(v)) {
      for (const item of v) if (typeof item === 'string' && item.trim() && !ROUTE_ALIAS.test(item)) out.push({ path: atKey, kind: 'route-id' });
    }
    if ((key === 'peerId' || key === 'selfId') && typeof v === 'string' && RAW_ID.test(v)) out.push({ path: atKey, kind: 'peer-id' });
    collectPrivacyFindings(v, atKey, out);
  }
}

export function privacyFindings(value) {
  const out = [];
  collectPrivacyFindings(value, '$', out);
  return out;
}

export function writeResult(result, filePath, { allowPrivacyFindings = false } = {}) {
  validateResult(result);
  const findings = privacyFindings(result);
  if (findings.length && !allowPrivacyFindings) throw new Error(`result privacy check failed: ${JSON.stringify(findings.slice(0, 8))}`);
  const absolute = path.resolve(filePath);
  mkdirSync(path.dirname(absolute), { recursive: true });
  const body = JSON.stringify(result, null, 2) + '\n';
  writeFileSync(absolute, body, 'utf8');
  return { path: absolute, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex'), findings };
}

// ---- Diagnostics compatibility reader (schema 3 preferred; schema 2 readable) ----

function aliasLegacyPeers(bundle, { preserveAliases = false } = {}) {
  // Schema 2 files may predate the privacy filter; schema 3 files should be
  // sanitized, but we still defensively alias anything raw. Peer id is the
  // primary identity (nicknames are not unique). Route ids and peer-derived
  // track ids are aliased too, so they cannot be used to recover a peer id.
  const idMap = new Map(), nameMap = new Map(), routeMap = new Map(), trackMap = new Map();
  let seq = 0, trackSeq = 0;
  const link = (id, name) => {
    let alias = id ? idMap.get(id) : (name ? nameMap.get(name) : null);
    if (!alias && preserveAliases && typeof id === 'string' && /^成员\d+$/.test(id)) alias = id;
    if (!alias && preserveAliases && typeof name === 'string' && /^成员\d+$/.test(name)) alias = name;
    if (!alias) alias = `成员${++seq}`;
    if (id && !idMap.has(id)) idMap.set(id, alias);
    if (name && !nameMap.has(name)) nameMap.set(name, alias);
    return alias;
  };
  const trackAlias = id => {
    if (!id) return id;
    if (!trackMap.has(id)) {
      if (preserveAliases && TRACK_ALIAS.test(id)) trackMap.set(id, id);
      else trackMap.set(id, `track-${++trackSeq}`);
    }
    return trackMap.get(id);
  };
  const routes = [...(bundle.app?.routes || []), ...(bundle.app?.recentRoutes || [])];
  for (const r of routes) {
    const alias = link(r.peerId, r.peerName);
    const kind = r.kind || 'audio';
    const rawRouteId = r.routeId || r.id;
    const mapped = preserveAliases && rawRouteId && ROUTE_ALIAS.test(rawRouteId) ? rawRouteId : `${alias}-${kind}`;
    if (rawRouteId) routeMap.set(rawRouteId, mapped);
    if (r.id) routeMap.set(r.id, mapped);
    if (r.track?.id) trackAlias(r.track.id);
  }
  for (const r of bundle.rtp?.inbound || []) link(r.peerId, r.peerName);
  for (const p of bundle.runtime?.peers || []) link(p.peerId, p.name);
  for (const s of bundle.runtime?.routeSignals || []) link(s.peerId, s.peerName);
  for (const r of bundle.rtp?.inbound || []) if (r.trackIdentifier) trackAlias(r.trackIdentifier);
  for (const side of ['up', 'down']) for (const row of bundle.rtp?.raw?.[side] || []) if (row.trackIdentifier) trackAlias(row.trackIdentifier);
  if (bundle.runtime?.selfTrack?.id) trackAlias(bundle.runtime.selfTrack.id);
  return { idMap, nameMap, routeMap, trackMap, trackAlias };
}

function rawInboundByKey(bundle) {
  const rows = Array.isArray(bundle.rtp?.raw?.down) ? bundle.rtp.raw.down : [];
  const map = new Map();
  for (const row of rows) {
    if (row.type !== 'inbound-rtp' || row.kind !== 'audio') continue;
    if (row.id) map.set(`id:${row.id}`, row);
    if (row.ssrc != null) map.set(`ssrc:${row.ssrc}`, row);
  }
  return map;
}

export function readDiagnosticsCompat(bundle) {
  if (!bundle || typeof bundle !== 'object') throw new Error('diagnostics bundle must be an object');
  if (bundle.kind !== 'soundisle-web-audio-diagnostics') throw new Error(`unexpected diagnostics kind: ${bundle.kind}`);
  const schema = Number(bundle.schema);
  if (![2, 3].includes(schema)) throw new Error(`unsupported diagnostics schema: ${bundle.schema}`);
  const compatMode = schema < 3;
  const preserveAliases = schema === 3 && bundle.privacy?.sanitized === true;
  const missing = [];
  const sources = {};
  const runtime = bundle.runtime || {}, rtp = bundle.rtp || {}, app = bundle.app || {};
  const alias = aliasLegacyPeers(bundle, { preserveAliases });
  const hasKey = (obj, key) => !!obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
  const peerAlias = row => alias.idMap.get(row?.peerId) || alias.nameMap.get(row?.peerName) || (typeof row?.peerId === 'string' && /^成员\d+$/.test(row.peerId) ? row.peerId : null) || row?.peerName || null;
  const routeAliasFor = signal => {
    if (signal?.routeId && alias.routeMap.has(signal.routeId)) return alias.routeMap.get(signal.routeId);
    const peer = peerAlias(signal);
    return peer ? `${peer}-${signal?.kind || 'audio'}` : null;
  };
  const rawDown = rawInboundByKey(bundle);
  const rawFields = ['silentConcealedSamples', 'concealmentEvents', 'jitterBufferTargetDelay', 'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration', 'totalProcessingDelay', 'totalSamplesDuration', 'totalSamplesReceived', 'totalAudioEnergy'];
  const inbound = (rtp.inbound || []).map(row => {
    const raw = rawDown.get(`id:${row.id}`) || (row.ssrc != null ? rawDown.get(`ssrc:${row.ssrc}`) : null) || null;
    const peer = peerAlias(row);
    const out = {
      peerName: peer,
      peerId: peer,
      trackIdentifier: row.trackIdentifier ? alias.trackAlias(row.trackIdentifier) : null,
      trackKind: row.trackKind ?? null,
      ssrc: row.ssrc ?? null,
      packetsReceived: row.packetsReceived ?? null,
      packetsLost: row.packetsLost ?? null,
      bytesReceived: row.bytesReceived ?? null,
      jitter: row.jitter ?? null,
      jitterMs: typeof row.jitterMs === 'number' ? row.jitterMs : (typeof row.jitter === 'number' ? Number((row.jitter * 1000).toFixed(3)) : null),
      jitterBufferDelay: row.jitterBufferDelay ?? null,
      jitterBufferEmittedCount: row.jitterBufferEmittedCount ?? null,
        jitterBufferDelayAvgMs: row.jitterBufferDelayAvgMs ?? (typeof row.jitterBufferDelay === 'number' && row.jitterBufferEmittedCount > 0 ? Number((row.jitterBufferDelay / row.jitterBufferEmittedCount * 1000).toFixed(3)) : null),
        concealedSamples: row.concealedSamples ?? null,
        ...Object.fromEntries(rawFields.map(f => [f, row[f] ?? null])),
        audioLevel: row.audioLevel ?? null,
      windowDelta: row.windowDelta ?? null,
      fecPacketsReceived: row.fecPacketsReceived ?? null,
      fecPacketsDiscarded: row.fecPacketsDiscarded ?? null,
    };
    for (const f of rawFields) {
      if (out[f] == null && raw && raw[f] != null) { out[f] = raw[f]; sources[f] = 'raw-fallback'; }
      else if (out[f] != null) sources[f] = sources[f] || 'normalized';
    }
    if (out.jitterBufferDelayAvgMs == null && raw && typeof raw.jitterBufferDelay === 'number' && raw.jitterBufferEmittedCount > 0) {
      out.jitterBufferDelayAvgMs = Number((raw.jitterBufferDelay / raw.jitterBufferEmittedCount * 1000).toFixed(3));
      sources.jitterBufferDelayAvgMs = 'derived';
    }
    // Explicit schema-3 completeness: a key that was never collected (or a
    // numeric stat that is null) is recorded as missing; it can never be
    // mistaken for a passing schema-3 gate. First-sample null windowDelta is
    // the documented exception (the key exists and there is no previous sample).
    for (const f of ['packetsReceived', 'packetsLost', 'bytesReceived', 'jitter', 'jitterMs', 'jitterBufferDelay', 'jitterBufferEmittedCount',
      'jitterBufferDelayAvgMs', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferTargetDelay',
      'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration', 'totalProcessingDelay',
      'totalSamplesDuration', 'totalSamplesReceived', 'totalAudioEnergy', 'audioLevel', 'fecPacketsReceived', 'fecPacketsDiscarded']) {
      if (typeof out[f] !== 'number') missing.push(`inbound.${f}`);
    }
    for (const f of ['peerName', 'peerId', 'trackKind']) if (!out[f]) missing.push(`inbound.${f}`);
    if (!hasKey(row, 'windowDelta') || (row.windowDelta == null && schema < 3)) missing.push('inbound.windowDelta');
    else if (row.windowDelta != null) {
      for (const f of ['packetsReceived', 'packetsLost', 'bytesReceived', 'jitterBufferDelay', 'jitterBufferEmittedCount',
        'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferDelayAvgMs']) {
        if (!hasKey(row.windowDelta, f)) missing.push(`inbound.windowDelta.${f}`);
      }
    }
    return out;
  });
  const outbound = (rtp.outbound || []).map(row => {
    const out = {
      senderKind: row.senderKind ?? null, mid: row.mid ?? null, ssrc: row.ssrc ?? null,
      packetsSent: row.packetsSent ?? null, bytesSent: row.bytesSent ?? null,
      retransmittedPacketsSent: row.retransmittedPacketsSent ?? null, nackCount: row.nackCount ?? null,
      targetBitrate: row.targetBitrate ?? null, active: row.active ?? null,
      windowDelta: row.windowDelta ?? null,
    };
    for (const f of ['packetsSent', 'bytesSent', 'retransmittedPacketsSent', 'nackCount']) {
      if (typeof out[f] !== 'number') missing.push(`outbound.${f}`);
    }
    // An idle/dormant pre-created sender (no packets sent yet) legitimately has
    // no targetBitrate; only require it once that sender has actually sent.
    if ((out.packetsSent > 0 || out.senderKind === 'mic') && typeof out.targetBitrate !== 'number') missing.push('outbound.targetBitrate');
    for (const f of ['senderKind', 'mid']) if (!hasKey(row, f)) missing.push(`outbound.${f}`);
    if (!hasKey(row, 'windowDelta') || (row.windowDelta == null && schema < 3)) missing.push('outbound.windowDelta');
    return out;
  });
  const appRoutes = app.routes || [];
  const elementEvents = {
    pause: runtime.elementEventTotals?.pause ?? appRoutes.reduce((n, r) => n + (r.elementEvents?.pause || 0), 0),
    playing: runtime.elementEventTotals?.playing ?? appRoutes.reduce((n, r) => n + (r.elementEvents?.playing || 0), 0),
    ended: runtime.elementEventTotals?.ended ?? appRoutes.reduce((n, r) => n + (r.elementEvents?.ended || 0), 0),
    error: runtime.elementEventTotals?.error ?? appRoutes.reduce((n, r) => n + (r.elementEvents?.error || 0), 0),
  };
  const transitionSource = runtime.elementTransitions || null;
  if (!transitionSource) {
    missing.push('runtime.elementTransitions');
  } else {
    for (const k of ['pause', 'resume', 'currentlyPaused', 'firstPauseAt', 'firstResumeAt', 'lastAbnormalAt', 'lastAbnormalReason', 'windowDelta']) {
      if (!hasKey(transitionSource, k)) missing.push(`runtime.elementTransitions.${k}`);
    }
  }
  const routeCounterSource = runtime.routeCounters || null;
  const routeCounters = runtime.routeCounters ? {
    created: runtime.routeCounters.created ?? null, replaced: runtime.routeCounters.replaced ?? null,
    released: runtime.routeCounters.released ?? null, active: runtime.routeCounters.active ?? null,
    windowDelta: runtime.routeCounters.windowDelta ?? null,
  } : {
    created: app.routesCreated ?? null, replaced: app.routesReplaced ?? null,
    released: app.routesReleased ?? null, active: app.activeRoutes ?? null, windowDelta: null,
  };
  for (const k of ['created', 'replaced', 'released', 'active']) if (routeCounters[k] == null) missing.push(`routeCounters.${k}`);
  if (!routeCounterSource || !hasKey(routeCounterSource, 'windowDelta') || (routeCounterSource.windowDelta == null && schema < 3)) missing.push('routeCounters.windowDelta');
  for (const k of ['mic', 'screen', 'sound']) {
    if (!hasKey(runtime.liveTracks, k)) missing.push(`runtime.liveTracks.${k}`);
    if (!hasKey(runtime.dormantSendTransceivers, k)) missing.push(`runtime.dormantSendTransceivers.${k}`);
  }
  const scope = {
    productionTouched: typeof bundle.productionTouched === 'boolean' ? bundle.productionTouched : null,
    realListening: typeof bundle.realListening === 'boolean' ? bundle.realListening : null,
    privacy: bundle.privacy || null,
    unverified: Array.isArray(bundle.unverified) ? bundle.unverified : null,
    sampling: bundle.sampling || null,
  };
  for (const k of ['productionTouched', 'realListening', 'privacy', 'unverified', 'sampling']) if (scope[k] == null) missing.push(`scope.${k}`);
  if (schema >= 3 && bundle.privacy?.sanitized !== true) missing.push('scope.privacy.sanitized');
  if (!rtp.sdp) missing.push('rtp.sdp');
  else for (const k of ['audioLevelOffered', 'audioLevelNegotiated']) if (typeof rtp.sdp[k] !== 'boolean') missing.push(`rtp.sdp.${k}`);
  if (bundle.sampling) for (const k of ['sequence', 'firstSample', 'previousCapturedAt', 'capturedAt', 'windowMs']) if (!hasKey(bundle.sampling, k)) missing.push(`sampling.${k}`);
  const routeSignals = (runtime.routeSignals || []).map(s => ({
    routeId: routeAliasFor(s), peerName: peerAlias(s),
    kind: s.kind ?? null, speaking: !!s.speaking, rms: s.rms ?? null, peak: s.peak ?? null, rmsDb: s.rmsDb ?? null,
  }));
  const sinks = appRoutes.map(r => r.playFailures || 0);
  return {
    schema, compatMode, version: bundle.version ?? null, cacheVersion: bundle.cacheVersion ?? null,
    missingFields: [...new Set(missing)], fieldSources: sources,
    scope,
    rtp: {
      sdp: rtp.sdp || null, error: rtp.error ?? null, inbound, outbound,
      remoteInboundCount: Array.isArray(rtp.remoteInbound) ? rtp.remoteInbound.length : 0,
    },
    playback: {
      inputContextState: runtime.inputContextState ?? null,
      outputContextState: runtime.outputContextState ?? app.output?.state ?? null,
      elementEvents,
      elementTransitions: transitionSource ? {
        pause: transitionSource.pause ?? null, resume: transitionSource.resume ?? null,
        currentlyPaused: transitionSource.currentlyPaused ?? null,
        firstPauseAt: transitionSource.firstPauseAt ?? null, firstResumeAt: transitionSource.firstResumeAt ?? null,
        lastAbnormalAt: transitionSource.lastAbnormalAt ?? null, lastAbnormalReason: transitionSource.lastAbnormalReason ?? '',
        windowDelta: transitionSource.windowDelta ?? null,
      } : null,
      routePauseCount: runtime.elementTransitions?.activeRoutePauseCount ?? appRoutes.reduce((n, r) => n + (r.elementTransitions?.pause || 0), 0),
      playFailures: sinks.reduce((a, b) => a + b, 0),
      sinkError: app.output?.sinkError ? { name: app.output.sinkError.name, message: app.output.sinkError.message, reason: app.output.sinkError.reason || '' } : null,
      deviceChanges: runtime.deviceChanges ?? app.deviceChanges ?? 0,
    },
    routeCounters,
    graphCounters: {
      sourcesCreated: app.sourcesCreated ?? null, sourcesReleased: app.sourcesReleased ?? null,
      routesCreated: app.routesCreated ?? null, routesReplaced: app.routesReplaced ?? null, routesReleased: app.routesReleased ?? null,
      elementsCreated: app.elementsCreated ?? null, elementsReleased: app.elementsReleased ?? null,
      outputCreateCount: app.output?.createCount ?? null, outputCloseCount: app.output?.closeCount ?? null,
    },
    liveTracks: runtime.liveTracks || null,
    dormantSendTransceivers: runtime.dormantSendTransceivers || null,
    routeSignals,
    diagnostics: {
      schema, compatMode, version: bundle.version ?? null, cacheVersion: bundle.cacheVersion ?? null,
      missingFields: [...new Set(missing)], exported: true,
    },
  };
}

export default {
  RESULT_SCHEMA_VERSION, RESULT_KIND, EXIT_CODES, STATUSES, SEVERITIES, TIERS, DEFAULT_UNVERIFIED,
  HUMAN_TEST_POLICY, TRIAGE_BUCKETS, canonicalTriageBucket,
  makeRunId, gitSnapshot, exitCodeForStatus, createResult, normalizeUnverified, addUnverified, addArtifact,
  recordAssertion, recordRound, setTriage, finalizeResult, validateResult, enrichRoundDeltas,
  sanitizeErrorText, privacyFindings, writeResult, readDiagnosticsCompat,
};
