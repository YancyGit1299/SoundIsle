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
    faultInjection: [],
    ...scope,
  });
}

export function createResult({
  suiteId, scenarioId = '', title, tier = 'commit', git, environment = {}, scope, criteria = {},
  gateRequired = true, startedAt = new Date(), runId, unverified = [], assertions = [], rounds = [], artifacts = [],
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
    scope: defaultScope(scope),
    criteria: { ...criteria },
    assertions: [...assertions],
    rounds: [...rounds],
    summary: { assertionsTotal: 0, assertionsPassed: 0, assertionsFailed: 0, assertionsSkipped: 0, clients: 0, rounds: 0 },
    artifacts: artifacts.map(normalizeArtifact),
    unverified: unverified.map(normalizeUnverified),
    gate: { required: !!gateRequired, eligible: false, blockers: [] },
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
    if (!b.bucket || !/^TRIAGE-[A-Z-]+$/.test(b.bucket)) throw new Error(`invalid triage bucket: ${b?.bucket}`);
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
// not already supply in-app schema-3 windowDelta values. Existing in-app deltas
// are preserved; missing ones are computed or set to null for the first sample.
export function enrichRoundDeltas(rounds) {
  const previousByClient = new Map();
  for (const round of rounds) {
    for (const client of round.clients || []) {
      const key = client.id || client.name;
      const previous = previousByClient.get(key) || null;
      if (client.rtp) {
        for (const group of ['inbound', 'outbound']) {
          const fields = group === 'inbound' ? INBOUND_DELTA_FIELDS : OUTBOUND_DELTA_FIELDS;
          const prevMap = new Map((previous?.rtp?.[group] || []).map(row => [group === 'inbound' ? (row.ssrc ?? row.trackIdentifier ?? row.peerName ?? row.id) : (row.ssrc ?? row.mid ?? row.senderKind ?? row.id), row]));
          for (const row of client.rtp[group] || []) {
            if (Object.prototype.hasOwnProperty.call(row, 'windowDelta') && row.windowDelta !== undefined) continue;
            const rowKey = group === 'inbound' ? (row.ssrc ?? row.trackIdentifier ?? row.peerName ?? row.id) : (row.ssrc ?? row.mid ?? row.senderKind ?? row.id);
            const prev = prevMap.get(rowKey);
            row.windowDelta = prev ? deltaFields(row, prev, fields) : null;
          }
        }
      }
      if (client.graph?.counters) {
        if (!Object.prototype.hasOwnProperty.call(client.graph, 'countersDelta')) {
          const keys = Object.keys(client.graph.counters).filter(k => typeof client.graph.counters[k] === 'number');
          client.graph.countersDelta = previous?.graph?.counters
            ? Object.fromEntries(keys.map(k => [k, typeof previous.graph.counters[k] === 'number' ? client.graph.counters[k] - previous.graph.counters[k] : null]))
            : null;
        }
      }
      if (client.playback?.elementTransitions && previous?.playback?.elementTransitions) {
        const tr = client.playback.elementTransitions, pr = previous.playback.elementTransitions;
        if (!Object.prototype.hasOwnProperty.call(tr, 'windowDelta') || tr.windowDelta === undefined) {
          tr.windowDelta = {
            pause: typeof tr.pause === 'number' && typeof pr.pause === 'number' ? tr.pause - pr.pause : null,
            resume: typeof tr.resume === 'number' && typeof pr.resume === 'number' ? tr.resume - pr.resume : null,
          };
        }
      }
      previousByClient.set(key, client);
    }
  }
  return rounds;
}

export function sanitizeErrorText(text, { max = 1200 } = {}) {
  let s = String(text ?? '');
  s = s.replace(/[A-Za-z]:\\[^\s"']*/g, '<local-path>')
    .replace(/\\\\[^\s"']+/g, '<local-path>')
    .replace(/\/(?:Users|home|root|tmp)\/[^\s"']*/g, '<local-path>')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '<redacted-private-key>')
    .replace(/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g, '<ip>');
  return s.length > max ? s.slice(0, max) + '…' : s;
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
  let computed;
  if (failed.length) computed = 'fail';
  else if (requiredSkipped.length) computed = 'blocked';
  else if (!result.assertions.length) computed = 'error';
  else computed = 'pass';
  result.status = status || computed;
  if (result.status === 'pass' && (failed.length || requiredSkipped.length || !result.assertions.length)) {
    throw new Error('cannot mark result pass when required assertions failed/skipped or none ran');
  }
  for (const a of optionalSkipped) {
    if (!result.unverified.some(u => u.id === `assertion:${a.id}`)) {
      result.unverified.push({ id: `assertion:${a.id}`, area: a.name, reason: a.detail || 'optional check was skipped' });
    }
  }
  const blockers = [];
  if (result.status !== 'pass') blockers.push(`suite status: ${result.status}`);
  for (const a of result.assertions) if (a.required !== false && a.status !== 'pass') blockers.push(`${a.id} ${a.status}`);
  if (!result.assertions.some(a => a.required !== false)) blockers.push('no required assertions recorded');
  result.gate = { ...result.gate, required: !!result.gate.required, eligible: result.status === 'pass' && blockers.length === 0, blockers };
  validateResult(result);
  return result;
}

export function validateResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('result must be an object');
  for (const key of ['schemaVersion', 'kind', 'runId', 'suiteId', 'title', 'tier', 'startedAt', 'finishedAt', 'durationMs', 'status', 'git', 'environment', 'scope', 'criteria', 'assertions', 'rounds', 'summary', 'artifacts', 'unverified', 'gate']) {
    if (!(key in result)) throw new Error(`result.${key} is required`);
  }
  if (result.schemaVersion !== RESULT_SCHEMA_VERSION) throw new Error(`unsupported result schemaVersion: ${result.schemaVersion}`);
  if (result.kind !== RESULT_KIND) throw new Error(`invalid result kind: ${result.kind}`);
  if (!TIERS.includes(result.tier)) throw new Error(`invalid tier: ${result.tier}`);
  if (!STATUSES.includes(result.status)) throw new Error(`invalid status: ${result.status}`);
  if (!result.git || !result.git.branch || !result.git.head || !Array.isArray(result.git.dirty)) throw new Error('result.git requires branch, head, dirty[]');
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
  for (const u of result.unverified) normalizeUnverified(u);
  if (!result.gate || typeof result.gate.required !== 'boolean' || typeof result.gate.eligible !== 'boolean' || !Array.isArray(result.gate.blockers)) throw new Error('result.gate requires required, eligible, blockers[]');
  if (result.triage !== null && result.triage !== undefined) {
    if (!result.triage.performed || !Array.isArray(result.triage.buckets)) throw new Error('result.triage requires performed and buckets[]');
  }
  return true;
}

function collectPrivacyFindings(value, at, out) {
  if (typeof value === 'string') {
    if (/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/.test(value)) out.push({ path: at, kind: 'ipv4' });
    if (value.trim() && isIP(value.trim())) out.push({ path: at, kind: 'ip' });
    if (/[A-Za-z]:\\|\\\\[^\s]|\/(?:Users|home|root|tmp)\//.test(value)) out.push({ path: at, kind: 'local-path' });
    if (/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(value) || /-----BEGIN [^-]*PRIVATE KEY-----/.test(value)) out.push({ path: at, kind: 'secret' });
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) { value.forEach((v, i) => collectPrivacyFindings(v, `${at}[${i}]`, out)); return; }
  for (const [key, v] of Object.entries(value)) {
    if (/^(?:token|accessToken|inviteToken|authorization|password|passwd|privateKey|roomCode|roomId|sessionToken|cookie)$/i.test(key)) out.push({ path: `${at}.${key}`, kind: 'sensitive-key' });
    collectPrivacyFindings(v, `${at}.${key}`, out);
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

function aliasLegacyPeers(bundle) {
  // Schema 2 files may predate the privacy filter. Build aliases for the
  // normalized metrics only; never copy raw PII/IP rows into result metadata.
  const idMap = new Map(), nameMap = new Map();
  let seq = 0;
  const link = (id, name) => {
    let alias = (id && idMap.get(id)) || (name && nameMap.get(name)) || null;
    if (!alias) alias = `成员${++seq}`;
    if (id && !idMap.has(id)) idMap.set(id, alias);
    if (name && !nameMap.has(name)) nameMap.set(name, alias);
    return alias;
  };
  for (const r of [...(bundle.app?.routes || []), ...(bundle.app?.recentRoutes || [])]) link(r.peerId, r.peerName);
  for (const r of bundle.rtp?.inbound || []) link(r.peerId, r.peerName);
  for (const p of bundle.runtime?.peers || []) link(p.peerId, p.name);
  return { idMap, nameMap };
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
  const missing = [];
  const sources = {};
  const runtime = bundle.runtime || {}, rtp = bundle.rtp || {}, app = bundle.app || {};
  const alias = compatMode ? aliasLegacyPeers(bundle) : { idMap: new Map(), nameMap: new Map() };
  const rawDown = rawInboundByKey(bundle);
  const rawFields = ['silentConcealedSamples', 'concealmentEvents', 'jitterBufferTargetDelay', 'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration', 'totalProcessingDelay', 'totalSamplesDuration'];
  const inbound = (rtp.inbound || []).map(row => {
    const raw = rawDown.get(`id:${row.id}`) || (row.ssrc != null ? rawDown.get(`ssrc:${row.ssrc}`) : null) || null;
    const out = {
      peerName: compatMode ? (alias.nameMap.get(row.peerName) || row.peerName || null) : (row.peerName ?? null),
      peerId: compatMode ? (alias.idMap.get(row.peerId) || row.peerId || null) : (row.peerId ?? null),
      trackIdentifier: row.trackIdentifier ?? null,
      trackKind: row.trackKind ?? null,
      ssrc: row.ssrc ?? null,
      packetsReceived: row.packetsReceived ?? null,
      packetsLost: row.packetsLost ?? null,
      bytesReceived: row.bytesReceived ?? null,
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
    for (const f of ['silentConcealedSamples', 'concealmentEvents']) if (out[f] == null) { out[f] = null; missing.push(`inbound.${f}`); }
    if (out.jitterBufferDelayAvgMs == null) missing.push('inbound.jitterBufferDelayAvgMs');
    return out;
  });
  const outbound = (rtp.outbound || []).map(row => ({
    senderKind: row.senderKind ?? null, mid: row.mid ?? null, ssrc: row.ssrc ?? null,
    packetsSent: row.packetsSent ?? null, bytesSent: row.bytesSent ?? null,
    retransmittedPacketsSent: row.retransmittedPacketsSent ?? null, nackCount: row.nackCount ?? null,
    targetBitrate: row.targetBitrate ?? null, active: row.active ?? null,
    windowDelta: row.windowDelta ?? null,
  }));
  const appRoutes = app.routes || [];
  const elementEvents = {
    pause: runtime.elementEventTotals?.pause ?? appRoutes.reduce((n, r) => n + (r.elementEvents?.pause || 0), 0),
    playing: runtime.elementEventTotals?.playing ?? appRoutes.reduce((n, r) => n + (r.elementEvents?.playing || 0), 0),
    ended: runtime.elementEventTotals?.ended ?? appRoutes.reduce((n, r) => n + (r.elementEvents?.ended || 0), 0),
    error: runtime.elementEventTotals?.error ?? appRoutes.reduce((n, r) => n + (r.elementEvents?.error || 0), 0),
  };
  const transitionSource = runtime.elementTransitions || null;
  if (!transitionSource) { missing.push('runtime.elementTransitions'); }
  const routeCounters = runtime.routeCounters ? {
    created: runtime.routeCounters.created ?? null, replaced: runtime.routeCounters.replaced ?? null,
    released: runtime.routeCounters.released ?? null, active: runtime.routeCounters.active ?? null,
    windowDelta: runtime.routeCounters.windowDelta ?? null,
  } : {
    created: app.routesCreated ?? null, replaced: app.routesReplaced ?? null,
    released: app.routesReleased ?? null, active: app.activeRoutes ?? null, windowDelta: null,
  };
  if (routeCounters.replaced == null) missing.push('routeCounters.replaced');
  if (routeCounters.windowDelta == null) missing.push('routeCounters.windowDelta');
  const scope = {
    productionTouched: typeof bundle.productionTouched === 'boolean' ? bundle.productionTouched : null,
    realListening: typeof bundle.realListening === 'boolean' ? bundle.realListening : null,
    privacy: bundle.privacy || null,
    unverified: Array.isArray(bundle.unverified) ? bundle.unverified : null,
    sampling: bundle.sampling || null,
  };
  for (const k of ['productionTouched', 'realListening', 'privacy', 'unverified', 'sampling']) if (scope[k] == null) missing.push(`scope.${k}`);
  if (!rtp.sdp) missing.push('rtp.sdp');
  const routeSignals = (runtime.routeSignals || []).map(s => ({
    routeId: s.routeId ?? null, peerName: compatMode ? (alias.nameMap.get(s.peerName) || s.peerName || null) : (s.peerName ?? null),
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
  makeRunId, gitSnapshot, exitCodeForStatus, createResult, normalizeUnverified, addUnverified, addArtifact,
  recordAssertion, recordRound, setTriage, finalizeResult, validateResult, enrichRoundDeltas,
  sanitizeErrorText, privacyFindings, writeResult, readDiagnosticsCompat,
};
