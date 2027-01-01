// Pure contract helpers for the real-button diagnostics export (schema 3) used by
// the five-client local-SFU harness. No I/O, no processes, no network: safe to
// unit-test and to reuse from scenario modules.
import { privacyFindings } from '../../automation/lib/result.mjs';

// v17 (schema 2) field surface captured from tests/browser/results/v17-diagnostics-e2e-QA-T1.json
// (real v17 five-client evidence). Schema 3 must keep every one of these fields.
export const V17_COMPAT_KEYS = Object.freeze({
  top: ['app', 'cacheVersion', 'diagnosticsText', 'generatedAt', 'generatedAtIso', 'kind', 'rtp', 'runtime', 'schema', 'version'],
  app: ['activeElements', 'activeMediaElementSources', 'activeRoutes', 'activeStreamSources', 'anchorElements', 'appVersion', 'appliedSink', 'autoplayBlocked', 'betaLabel', 'config', 'deaf', 'deviceChanges', 'elementsCreated', 'elementsReleased', 'gains', 'generatedAt', 'generatedAtIso', 'lastDeviceChangeAt', 'mediaElementSources', 'mediaStreamSources', 'output', 'outputContextState', 'outputCtx', 'outputCtxState', 'outputGuard', 'outputs', 'recentRoutes', 'requestedSink', 'routes', 'routesCreated', 'routesReleased', 'sharedAudio', 'sink', 'sinkError', 'sourcesCreated', 'sourcesReleased', 'streamSources', 'summary', 'unlockArmed', 'unlockRequired', 'unlockVisible', 'userMuted', 'version'],
  runtime: ['deviceChanges', 'devices', 'elementEventTotals', 'elementPauseCount', 'elements', 'hardwareConcurrency', 'inputContextSampleRate', 'inputContextState', 'language', 'outputContextState', 'peers', 'platform', 'routeCount', 'routeSignals', 'selectedOutput', 'selectedOutputLabel', 'selfTrack', 'senders', 'userAgent', 'visibility'],
  rtp: ['candidatePairs', 'capturedAt', 'capturedAtIso', 'codecs', 'error', 'inbound', 'outbound', 'raw', 'remoteInbound'],
  inbound: ['audioLevel', 'bytesReceived', 'codecId', 'concealedSamples', 'fecPacketsDiscarded', 'fecPacketsReceived', 'id', 'jitter', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'kind', 'packetsLost', 'packetsReceived', 'peerId', 'peerName', 'ssrc', 'totalAudioEnergy', 'totalSamplesReceived', 'trackIdentifier', 'trackKind'],
  outbound: ['active', 'bytesSent', 'codecId', 'firCount', 'id', 'kind', 'mediaSourceId', 'mid', 'nackCount', 'packetsDiscarded', 'packetsSent', 'pliCount', 'retransmittedBytesSent', 'retransmittedPacketsSent', 'senderKind', 'ssrc', 'targetBitrate'],
});

export const EXPECTED_VERSION = 'web-v18-schema3';
export const EXPECTED_CACHE = '20270101-schema3';
export const EXPECTED_LABEL = '网页音频诊断版 v18-schema3';
export const DOWNLOAD_NAME_RE = /^soundisle-web-v18-schema3-diagnostics-\d{8}-\d{6}\.json$/;

export const SCHEMA3_INBOUND_FIELDS = [
  'peerName', 'peerId', 'trackKind', 'packetsReceived', 'packetsLost', 'bytesReceived',
  'jitter', 'jitterMs', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'jitterBufferDelayAvgMs',
  'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferTargetDelay',
  'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration',
  'totalProcessingDelay', 'totalSamplesDuration', 'totalSamplesReceived', 'totalAudioEnergy',
  'audioLevel', 'fecPacketsReceived', 'fecPacketsDiscarded', 'windowDelta',
];
export const SCHEMA3_OUTBOUND_FIELDS = [
  'senderKind', 'mid', 'packetsSent', 'bytesSent', 'retransmittedPacketsSent', 'retransmittedBytesSent',
  'nackCount', 'targetBitrate', 'active', 'windowDelta',
];
export const SCHEMA3_WINDOW_DELTA_FIELDS = [
  'packetsReceived', 'packetsLost', 'bytesReceived', 'jitterBufferDelay', 'jitterBufferEmittedCount',
  'jitterBufferDelayAvgMs', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents',
];

export const REQUIRED_TOP_FIELDS = [
  'schema', 'kind', 'version', 'cacheVersion', 'generatedAt', 'generatedAtIso', 'app', 'runtime', 'rtp',
  'diagnosticsText', 'privacy', 'productionTouched', 'realListening', 'unverified', 'sampling',
];
export const REQUIRED_APP_FIELDS = [
  'activeRoutes', 'activeElements', 'sourcesCreated', 'sourcesReleased', 'routesCreated', 'routesReleased',
  'routesReplaced', 'elementsCreated', 'elementsReleased', 'output', 'routes', 'summary', 'sinkError', 'deviceChanges',
];
export const REQUIRED_RUNTIME_FIELDS = [
  'routeCount', 'inputContextState', 'outputContextState', 'elementEventTotals', 'elementTransitions',
  'routeCounters', 'liveTracks', 'dormantSendTransceivers', 'routeSignals', 'devices', 'peers', 'elements',
];
export const REQUIRED_TEXT_SECTIONS = [
  { key: 'versionHeader', text: 'SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3' },
  { key: 'versionToken', text: 'web-v18-schema3' },
  { key: 'rtpHeader', text: '===== WebRTC 音频 RTP 统计' },
  { key: 'scopeLine', text: '诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true' },
  { key: 'summaryLine', text: '关键摘要:' },
  { key: 'transitionLine', text: '元素暂停/恢复配对: pause=' },
  { key: 'routeCountersLine', text: 'route 计数: 创建=' },
  { key: 'localSignalLine', text: '本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）' },
  { key: 'inboundHeader', text: '入站音频（远端 → 本机）' },
  { key: 'outboundHeader', text: '出站音频（本机 → 远端）' },
  { key: 'unverifiedLine', text: '未验证范围（本诊断不代表以下项目已验收）' },
];
export const REQUIRED_STREAM_TEXT_LABELS = [
  'packetsLost=', 'jitter=', 'jitterBufferDelay=', 'jitterBufferDelayAvgMs=', 'concealedSamples=',
  'silentConcealedSamples=', 'concealmentEvents=', 'audioLevel=', 'bytesReceived=', 'bytesSent=',
  'packetsSent=', 'packetsReceived=', 'Δ窗口:',
];

const PEER_ALIAS_RE = /^成员\d+$/;
const ROUTE_ALIAS_RE = /^成员\d+-[a-z]+$/;
const DEVICE_ALIAS_RE = /^(输入|输出)设备\d+$/;
const REDACTED_DEVICE_VALUES = new Set(['', '<redacted-device-id>']);
const REDACTED_ADDRESS_VALUES = new Set(['', '<redacted-ip>', '<redacted-non-loopback>']);

const hasOwn = (obj, key) => !!obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isInt = v => typeof v === 'number' && Number.isInteger(v);
const isNonNegInt = v => isInt(v) && v >= 0;

export function aliasPeer(value) { return typeof value === 'string' && PEER_ALIAS_RE.test(value); }
export function aliasRoute(value) { return typeof value === 'string' && ROUTE_ALIAS_RE.test(value); }

function walkStrings(value, fn, at = '$') {
  if (typeof value === 'string') { fn(value, at); return; }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) { value.forEach((v, i) => walkStrings(v, fn, `${at}[${i}]`)); return; }
  for (const [k, v] of Object.entries(value)) walkStrings(v, fn, `${at}.${k}`);
}

// Scan raw (as-downloaded) diagnostics text/JSON for synthetic test names or the local OS user.
export function findRawNames(bundle, { testNames = [], localUsername = '', localUsernameMinLength = 3 } = {}) {
  const hits = [];
  const patterns = [];
  for (const n of testNames) if (n && String(n).length >= 3) patterns.push({ label: `test-name:${n}`, re: new RegExp(String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
  patterns.push({ label: 'test-name-pattern', re: /QA-[TQ]\d/ });
  if (localUsername && localUsername.length >= localUsernameMinLength) {
    patterns.push({ label: 'local-username', re: new RegExp(`(?<![A-Za-z0-9])${localUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'i') });
  }
  const scan = (value, via) => walkStrings(value, (s, at) => {
    for (const { label, re } of patterns) if (re.test(s)) hits.push({ name: label, path: `${via}:${at}` });
  });
  scan(bundle, 'json');
  if (typeof bundle?.diagnosticsText === 'string') scan(bundle.diagnosticsText, 'text');
  // Deduplicate and keep the result compact.
  const seen = new Set();
  return hits.filter(h => { const k = `${h.name}|${h.path}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 20);
}

function privacyScan(parsed, { testNames, localUsername }) {
  const findings = privacyFindings(parsed).slice(0, 20);
  const rawNamesFound = findRawNames(parsed, { testNames, localUsername });
  const aliasIssues = [];
  const app = parsed.app || {}, runtime = parsed.runtime || {}, rtp = parsed.rtp || {};
  for (const r of app.routes || []) {
    if (!aliasPeer(r.peerName)) aliasIssues.push('app.routes.peerName');
    if (!aliasPeer(r.peerId)) aliasIssues.push('app.routes.peerId');
    if (!aliasRoute(r.id) && !aliasRoute(r.routeId)) aliasIssues.push('app.routes.id');
  }
  for (const p of runtime.peers || []) {
    if (!aliasPeer(p.name)) aliasIssues.push('runtime.peers.name');
    if (!aliasPeer(p.peerId)) aliasIssues.push('runtime.peers.peerId');
  }
  for (const s of runtime.routeSignals || []) {
    if (!aliasPeer(s.peerName)) aliasIssues.push('runtime.routeSignals.peerName');
    if (s.routeId != null && !aliasRoute(s.routeId)) aliasIssues.push('runtime.routeSignals.routeId');
  }
  for (const row of rtp.inbound || []) {
    if (!aliasPeer(row.peerName)) aliasIssues.push('rtp.inbound.peerName');
    if (!aliasPeer(row.peerId)) aliasIssues.push('rtp.inbound.peerId');
  }
  const deviceIssues = [];
  for (const d of runtime.devices || []) {
    if (!DEVICE_ALIAS_RE.test(d.label || '')) deviceIssues.push(`device.label:${d.kind || '?'}`);
    if (!REDACTED_DEVICE_VALUES.has(d.deviceId ?? '')) deviceIssues.push(`device.deviceId:${d.kind || '?'}`);
    if (!REDACTED_DEVICE_VALUES.has(d.groupId ?? '')) deviceIssues.push(`device.groupId:${d.kind || '?'}`);
  }
  const selfSettings = runtime.selfTrack?.settings || null;
  if (selfSettings && !REDACTED_DEVICE_VALUES.has(selfSettings.deviceId ?? '')) deviceIssues.push('selfTrack.settings.deviceId');
  const candidateIssues = [];
  for (const side of ['up', 'down']) {
    for (const row of rtp.raw?.[side] || []) {
      if (row.type !== 'local-candidate' && row.type !== 'remote-candidate') continue;
      for (const key of ['address', 'ip', 'relatedAddress', 'relatedIp']) {
        if (row[key] != null && !REDACTED_ADDRESS_VALUES.has(row[key])) candidateIssues.push(`${side}.${key}`);
      }
    }
  }
  // Lead's Phase 1 privacy fix: peer-derived track ids and ICE ufrag values must
  // be aliased/redacted in the sanitized bundle (traceability is via aliases only).
  const trackIssues = [];
  const trackAliasRe = /^track-\d+$/;
  const iceUfragKeys = ['usernameFragment', 'iceLocalUsernameFragment', 'iceRemoteUsernameFragment'];
  for (const group of ['routes', 'recentRoutes']) for (const r of app[group] || []) {
    if (r.track && typeof r.track.id === 'string' && r.track.id && !trackAliasRe.test(r.track.id)) trackIssues.push(`app.${group}.track.id`);
  }
  if (typeof runtime.selfTrack?.id === 'string' && runtime.selfTrack.id && !trackAliasRe.test(runtime.selfTrack.id)) trackIssues.push('runtime.selfTrack.id');
  for (const el of runtime.elements || []) for (const id of el.trackIds || []) if (typeof id === 'string' && id && !trackAliasRe.test(id)) trackIssues.push('runtime.elements.trackIds');
  for (const row of rtp.inbound || []) if (typeof row.trackIdentifier === 'string' && row.trackIdentifier && !trackAliasRe.test(row.trackIdentifier)) trackIssues.push('rtp.inbound.trackIdentifier');
  for (const side of ['up', 'down']) for (const row of rtp.raw?.[side] || []) {
    if (typeof row.trackIdentifier === 'string' && row.trackIdentifier && !trackAliasRe.test(row.trackIdentifier)) trackIssues.push(`rtp.raw.${side}.trackIdentifier`);
    for (const k of iceUfragKeys) if (typeof row[k] === 'string' && row[k] && row[k] !== '<redacted-ice-ufrag>') trackIssues.push(`rtp.raw.${side}.${k}`);
  }
  const privacy = parsed.privacy || {};
  const privacyMetaOk = privacy.sanitized === true && privacy.peerAliases === true && privacy.deviceAliases === true
    && privacy.ipRedacted === true && privacy.pathsRedacted === true && privacy.rawAudioStored === false
    && privacy.credentialsRedacted === true;
  const unverifiedIds = Array.isArray(parsed.unverified) ? parsed.unverified.map(u => u.id) : [];
  const unverifiedOk = unverifiedIds.includes('real-device-listening') && unverifiedIds.includes('rtp-audio-level') && unverifiedIds.includes('production-room');
  const scopeOk = parsed.productionTouched === false && parsed.realListening === false && privacyMetaOk && unverifiedOk;
  const ok = findings.length === 0 && rawNamesFound.length === 0 && aliasIssues.length === 0 && deviceIssues.length === 0 && candidateIssues.length === 0 && trackIssues.length === 0 && scopeOk;
  return {
    ok, findings, rawNamesFound, aliasIssues: unique(aliasIssues), deviceIssues: unique(deviceIssues), candidateIssues: unique(candidateIssues), trackIssues: unique(trackIssues),
    scopeOk, privacyMetaOk, unverifiedOk, unverifiedIds, productionTouched: parsed.productionTouched, realListening: parsed.realListening,
    nodeRedactions: null,
  };
}

function unique(arr) { return [...new Set(arr)]; }

function requiredFieldCheck(parsed, expectRoutes) {
  const missing = [];
  const app = parsed.app || {}, runtime = parsed.runtime || {}, rtp = parsed.rtp || {};
  for (const k of REQUIRED_TOP_FIELDS) if (!hasOwn(parsed, k)) missing.push(`top.${k}`);
  for (const k of REQUIRED_APP_FIELDS) if (!hasOwn(app, k)) missing.push(`app.${k}`);
  for (const k of ['state', 'createCount', 'closeCount']) if (!hasOwn(app.output || {}, k)) missing.push(`app.output.${k}`);
  for (const k of REQUIRED_RUNTIME_FIELDS) if (!hasOwn(runtime, k)) missing.push(`runtime.${k}`);
  const rc = runtime.routeCounters || {};
  for (const k of ['created', 'replaced', 'released', 'active']) if (!isNonNegInt(rc[k])) missing.push(`runtime.routeCounters.${k}`);
  for (const k of ['created', 'replaced', 'released', 'active']) if (!hasOwn(rc.windowDelta || {}, k) || !isNum(rc.windowDelta?.[k])) missing.push(`runtime.routeCounters.windowDelta.${k}`);
  const et = runtime.elementTransitions || {};
  for (const k of ['pause', 'resume', 'currentlyPaused']) if (!isNonNegInt(et[k])) missing.push(`runtime.elementTransitions.${k}`);
  for (const k of ['firstPauseAt', 'firstResumeAt', 'lastAbnormalAt']) if (!hasOwn(et, k)) missing.push(`runtime.elementTransitions.${k}`);
  if (!hasOwn(et, 'lastAbnormalReason')) missing.push('runtime.elementTransitions.lastAbnormalReason');
  for (const k of ['pause', 'resume']) if (!hasOwn(et.windowDelta || {}, k) || !isNum(et.windowDelta?.[k])) missing.push(`runtime.elementTransitions.windowDelta.${k}`);
  const lt = runtime.liveTracks || {};
  for (const k of ['mic', 'screen', 'sound']) if (typeof lt[k] !== 'boolean') missing.push(`runtime.liveTracks.${k}`);
  const dormant = runtime.dormantSendTransceivers || {};
  for (const k of ['mic', 'screen', 'sound']) if (typeof dormant[k] !== 'boolean') missing.push(`runtime.dormantSendTransceivers.${k}`);
  if (typeof parsed.generatedAt !== 'number' || typeof parsed.generatedAtIso !== 'string') missing.push('top.generatedAt/generatedAtIso');
  const sampling = parsed.sampling || {};
  if (!isInt(sampling.sequence) || sampling.sequence < 1) missing.push('sampling.sequence');
  if (typeof sampling.firstSample !== 'boolean') missing.push('sampling.firstSample');
  if (!isNum(sampling.capturedAt)) missing.push('sampling.capturedAt');
  if (!hasOwn(sampling, 'previousCapturedAt')) missing.push('sampling.previousCapturedAt');
  if (!hasOwn(sampling, 'windowMs')) missing.push('sampling.windowMs');
  if (rc.created != null && rc.released != null && rc.active != null && rc.created - rc.released !== rc.active) missing.push('runtime.routeCounters.created-released!=active');
  if (hasOwn(rc, 'active') && app.activeRoutes != null && rc.active !== app.activeRoutes) missing.push('runtime.routeCounters.active!=app.activeRoutes');
  if (!hasOwn(rtp, 'sdp') || typeof rtp.sdp?.audioLevelOffered !== 'boolean' || typeof rtp.sdp?.audioLevelNegotiated !== 'boolean') missing.push('rtp.sdp');
  if (!Array.isArray(rtp.inbound)) missing.push('rtp.inbound[]');
  if (!Array.isArray(rtp.outbound)) missing.push('rtp.outbound[]');
  if (rtp.error !== null) missing.push('rtp.error!=null');
  const rows = rtp.inbound || [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    for (const k of SCHEMA3_INBOUND_FIELDS) if (!hasOwn(row, k)) missing.push(`inbound[${i}].${k}`);
    if (row.windowDelta == null) missing.push(`inbound[${i}].windowDelta=null`);
    else for (const k of SCHEMA3_WINDOW_DELTA_FIELDS) {
      if (!hasOwn(row.windowDelta, k)) missing.push(`inbound[${i}].windowDelta.${k}`);
      else if (k === 'jitterBufferDelayAvgMs') { if (!(row.windowDelta[k] === null || isNum(row.windowDelta[k]))) missing.push(`inbound[${i}].windowDelta.${k}:type`); }
      else if (!isNum(row.windowDelta[k])) missing.push(`inbound[${i}].windowDelta.${k}:type`);
    }
    for (const k of ['packetsReceived', 'bytesReceived', 'jitterBufferEmittedCount', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents']) {
      if (!isNonNegInt(row[k])) missing.push(`inbound[${i}].${k}:type`);
    }
    // WebRTC cumulative packetsLost is an integer that may legitimately be
    // negative: packets initially counted as lost can be reclassified when
    // late/reordered packets arrive (same behaviour Phase 3 relay observed as
    // cumulative lost decreasing). Observed -2 on QA-Q3 under the R02
    // delay+jitter+reorder profile; only the integer type is required here.
    if (!isInt(row.packetsLost)) missing.push(`inbound[${i}].packetsLost:type`);
    for (const k of ['jitter', 'jitterMs', 'jitterBufferDelay', 'totalProcessingDelay', 'totalSamplesDuration']) {
      if (!isNum(row[k])) missing.push(`inbound[${i}].${k}:type`);
    }
    // jitterBufferDelayAvgMs can legitimately be null when the emitted-sample delta is 0 (result format §7.4).
    if (!(row.jitterBufferDelayAvgMs === null || isNum(row.jitterBufferDelayAvgMs))) missing.push(`inbound[${i}].jitterBufferDelayAvgMs:type`);
    if (row.audioLevel !== null && !isNum(row.audioLevel)) missing.push(`inbound[${i}].audioLevel:type`);
  }
  for (let i = 0; i < (rtp.outbound || []).length; i++) {
    const row = rtp.outbound[i];
    for (const k of SCHEMA3_OUTBOUND_FIELDS) if (!hasOwn(row, k)) missing.push(`outbound[${i}].${k}`);
    if (row.windowDelta == null) missing.push(`outbound[${i}].windowDelta=null`);
  }
  if (expectRoutes != null) {
    if (app.activeRoutes !== expectRoutes) missing.push(`app.activeRoutes(${app.activeRoutes})!=expected(${expectRoutes})`);
    if (runtime.routeCount !== expectRoutes) missing.push(`runtime.routeCount(${runtime.routeCount})!=expected(${expectRoutes})`);
    if ((app.routes || []).length !== expectRoutes) missing.push(`app.routes.length(${(app.routes || []).length})!=expected(${expectRoutes})`);
    if ((runtime.routeSignals || []).length !== expectRoutes) missing.push(`runtime.routeSignals.length!=expected`);
    if ((runtime.elements || []).length !== expectRoutes) missing.push(`runtime.elements.length!=expected`);
    if (rows.length !== expectRoutes) missing.push(`rtp.inbound.length(${rows.length})!=expected(${expectRoutes})`);
  }
  const micRows = (rtp.outbound || []).filter(r => r.senderKind === 'mic');
  if (expectRoutes != null && expectRoutes > 0) {
    if (!micRows.length) missing.push('rtp.outbound mic row missing');
    else if (!micRows.some(r => r.packetsSent > 0 && r.bytesSent > 0)) missing.push('rtp.outbound mic packets/bytes not >0');
    for (const row of micRows) if (row.packetsSent > 0 && row.targetBitrate !== 32000) missing.push(`rtp.outbound mic targetBitrate=${row.targetBitrate}`);
  }
  return { missing: unique(missing), ok: unique(missing).length === 0 };
}

function textCheck(parsed, expectRoutes, ui) {
  const text = typeof parsed.diagnosticsText === 'string' ? parsed.diagnosticsText : '';
  const missing = [];
  for (const s of REQUIRED_TEXT_SECTIONS) if (!text.includes(s.text)) missing.push(s.key);
  if (expectRoutes == null || expectRoutes > 0) {
    for (const label of REQUIRED_STREAM_TEXT_LABELS) if (!text.includes(label)) missing.push(`label:${label}`);
  }
  if (text.length < (expectRoutes ? 3000 : 300)) missing.push(`length:${text.length}`);
  const uiTextMatches = ui && typeof ui.text === 'string' ? ui.text === text : null;
  if (uiTextMatches === false) missing.push('uiText!=diagnosticsText');
  return { ok: missing.length === 0, missing, length: text.length, uiTextMatches };
}

function v17Compatibility(parsed) {
  const missing = [];
  const app = parsed.app || {}, runtime = parsed.runtime || {}, rtp = parsed.rtp || {};
  for (const k of V17_COMPAT_KEYS.top) if (!hasOwn(parsed, k)) missing.push(`top.${k}`);
  for (const k of V17_COMPAT_KEYS.app) if (!hasOwn(app, k)) missing.push(`app.${k}`);
  for (const k of V17_COMPAT_KEYS.runtime) if (!hasOwn(runtime, k)) missing.push(`runtime.${k}`);
  for (const k of V17_COMPAT_KEYS.rtp) if (!hasOwn(rtp, k)) missing.push(`rtp.${k}`);
  for (const group of ['inbound', 'outbound']) {
    for (const row of rtp[group] || []) {
      for (const k of V17_COMPAT_KEYS[group]) if (!hasOwn(row, k)) missing.push(`${group}.${k}`);
    }
  }
  const text = parsed.diagnosticsText || '';
  const textLegacy = ['===== WebRTC 音频 RTP 统计', '关键摘要:', '入站音频', '出站音频', '本机路由实测信号'].filter(s => !text.includes(s));
  return { ok: missing.length === 0 && textLegacy.length === 0, missing: unique(missing), textMissing: textLegacy };
}

function sumInbound(rows) {
  return {
    count: (rows || []).length,
    packetsReceived: (rows || []).reduce((n, r) => n + (isNum(r.packetsReceived) ? r.packetsReceived : 0), 0),
    packetsLost: (rows || []).reduce((n, r) => n + (isNum(r.packetsLost) ? r.packetsLost : 0), 0),
    bytesReceived: (rows || []).reduce((n, r) => n + (isNum(r.bytesReceived) ? r.bytesReceived : 0), 0),
  };
}

function liveCrossCheck(parsed, { direct, rawGetStats, expectRoutes }) {
  const issues = [];
  if (!direct || typeof direct !== 'object') return { ok: false, issues: ['direct live diagnosticsFull() snapshot missing'], checked: false };
  const app = parsed.app || {}, runtime = parsed.runtime || {}, rtp = parsed.rtp || {};
  const dapp = direct.app || {}, drt = direct.rtp || {}, druntime = direct.runtime || {};
  const liveRoutes = dapp.activeRoutes;
  if (!isNum(liveRoutes)) issues.push('direct.app.activeRoutes missing');
  if (app.activeRoutes !== liveRoutes) issues.push(`app.activeRoutes(${app.activeRoutes})!=live(${liveRoutes})`);
  if (runtime.routeCount !== app.activeRoutes) issues.push(`runtime.routeCount(${runtime.routeCount})!=app.activeRoutes(${app.activeRoutes})`);
  if ((app.routes || []).length !== app.activeRoutes) issues.push('app.routes.length!=app.activeRoutes');
  if ((runtime.routeSignals || []).length !== app.activeRoutes) issues.push('routeSignals.length!=activeRoutes');
  if ((runtime.elements || []).length !== app.activeRoutes) issues.push('runtime.elements.length!=activeRoutes');
  if (expectRoutes != null && app.activeRoutes !== expectRoutes) issues.push(`activeRoutes(${app.activeRoutes})!=expected(${expectRoutes})`);
  // route counters unchanged during export and self-consistent
  const rc = runtime.routeCounters || {}, drc = druntime.routeCounters || {};
  if (rc.created - rc.released !== rc.active) issues.push('routeCounters.created-released!=active');
  if (rc.active !== app.activeRoutes) issues.push('routeCounters.active!=activeRoutes');
  for (const k of ['created', 'replaced', 'released', 'active']) {
    if (isNum(drc[k]) && rc[k] !== drc[k]) issues.push(`routeCounters.${k}(${rc[k]})!=live(${drc[k]})`);
  }
  // live tracks / dormant senders unchanged between live read and export
  if (JSON.stringify(runtime.liveTracks) !== JSON.stringify(druntime.liveTracks)) issues.push('liveTracks changed during export');
  if (JSON.stringify(runtime.dormantSendTransceivers) !== JSON.stringify(druntime.dormantSendTransceivers)) issues.push('dormantSendTransceivers changed during export');
  // RTP cross-check against the live diagnosticsFull() read and independent raw getStats()
  const inbound = rtp.inbound || [];
  const dInbound = drt.inbound || [];
  if (inbound.length !== dInbound.length) issues.push(`rtp.inbound.length(${inbound.length})!=live(${dInbound.length})`);
  if (inbound.length !== app.activeRoutes) issues.push(`rtp.inbound.length(${inbound.length})!=activeRoutes(${app.activeRoutes})`);
  if (JSON.stringify(rtp.sdp) !== JSON.stringify(drt.sdp)) issues.push('rtp.sdp!=live');
  if (rtp.error !== null) issues.push('rtp.error!=null');
  const perStream = [];
  let windowDeltaNonEmpty = 0;
  for (const row of inbound) {
    const live = dInbound.find(d => d.ssrc != null && row.ssrc != null ? String(d.ssrc) === String(row.ssrc) : (d.peerName === row.peerName && d.trackKind === row.trackKind));
    if (!live) { issues.push(`inbound stream ssrc=${row.ssrc} not in live read`); continue; }
    const d = {
      ssrc: row.ssrc ?? null,
      packetsReceived: { live: live.packetsReceived, exported: row.packetsReceived, delta: row.packetsReceived - live.packetsReceived },
      bytesReceived: { live: live.bytesReceived, exported: row.bytesReceived, delta: row.bytesReceived - live.bytesReceived },
      packetsLost: { live: live.packetsLost, exported: row.packetsLost, delta: row.packetsLost - live.packetsLost },
      windowDelta: row.windowDelta ? { packetsReceived: row.windowDelta.packetsReceived, packetsLost: row.windowDelta.packetsLost, silentConcealedSamples: row.windowDelta.silentConcealedSamples } : null,
    };
    perStream.push(d);
    if (row.packetsReceived < live.packetsReceived) issues.push(`inbound ssrc=${row.ssrc} packetsReceived regressed`);
    if (row.bytesReceived < live.bytesReceived) issues.push(`inbound ssrc=${row.ssrc} bytesReceived regressed`);
    // packetsLost is a live estimate: it can go down between the live read and
    // the export when delayed packets are reclassified as received. Record the
    // delta in perStream above but do not treat a decrease as a contract error
    // (the same WebRTC semantics accepted by relay/soak recovery criteria).
    if (!row.windowDelta) issues.push(`inbound ssrc=${row.ssrc} windowDelta null after seeded live sample`);
    else if (row.windowDelta.packetsReceived == null || row.windowDelta.packetsReceived < 0) issues.push(`inbound ssrc=${row.ssrc} windowDelta.packetsReceived invalid`);
    else windowDeltaNonEmpty++;
  }
  for (const live of dInbound) {
    const row = inbound.find(r => (r.ssrc != null && live.ssrc != null) ? String(r.ssrc) === String(live.ssrc) : (r.peerName === live.peerName && r.trackKind === live.trackKind));
    if (!row) issues.push(`live inbound stream ssrc=${live.ssrc} missing from export`);
  }
  const outbound = rtp.outbound || [];
  const dOutbound = drt.outbound || [];
  if (outbound.length !== dOutbound.length) issues.push(`rtp.outbound.length(${outbound.length})!=live(${dOutbound.length})`);
  const micOut = outbound.find(r => r.senderKind === 'mic');
  const dMicOut = dOutbound.find(r => r.senderKind === 'mic');
  let outboundDelta = null;
  if (dMicOut) {
    if (!micOut) issues.push('export outbound mic row missing');
    else {
      outboundDelta = { packetsSent: { live: dMicOut.packetsSent, exported: micOut.packetsSent, delta: micOut.packetsSent - dMicOut.packetsSent }, bytesSent: { live: dMicOut.bytesSent, exported: micOut.bytesSent, delta: micOut.bytesSent - dMicOut.bytesSent }, targetBitrate: micOut.targetBitrate };
      if (micOut.packetsSent < dMicOut.packetsSent) issues.push('outbound mic packetsSent regressed');
      if (micOut.bytesSent < dMicOut.bytesSent) issues.push('outbound mic bytesSent regressed');
      if (!micOut.windowDelta) issues.push('outbound mic windowDelta null after live sample');
    }
  }
  // Independent raw getStats() read taken in-page immediately before the export.
  let raw = null;
  if (rawGetStats) {
    raw = { ...rawGetStats };
    if (rawGetStats.inboundStreams != null && rawGetStats.inboundStreams !== inbound.length) issues.push(`raw getStats inboundStreams(${rawGetStats.inboundStreams})!=inbound.length(${inbound.length})`);
    if (rawGetStats.inboundPackets != null) {
      if (rawGetStats.inboundPackets > sumInbound(inbound).packetsReceived) issues.push('raw getStats inbound packets > exported cumulative');
      raw.exportedInboundPackets = sumInbound(inbound).packetsReceived;
    }
    if (rawGetStats.inboundBytes != null) {
      if (rawGetStats.inboundBytes > sumInbound(inbound).bytesReceived) issues.push('raw getStats inbound bytes > exported cumulative');
      raw.exportedInboundBytes = sumInbound(inbound).bytesReceived;
    }
    if (rawGetStats.outboundMicPackets != null && micOut) {
      if (rawGetStats.outboundMicPackets > micOut.packetsSent) issues.push('raw getStats mic packetsSent > exported cumulative');
      raw.exportedMicPackets = micOut.packetsSent;
    }
    if (rawGetStats.outboundMicBytes != null && micOut) {
      if (rawGetStats.outboundMicBytes > micOut.bytesSent) issues.push('raw getStats mic bytesSent > exported cumulative');
      raw.exportedMicBytes = micOut.bytesSent;
    }
  }
  const sampling = parsed.sampling || {};
  // The candidate may redraw the visible diagnostics asynchronously (periodic
  // sanitized refresh while the settings dialog is open), so the exported
  // bundle's previousCapturedAt can be LATER than the live read taken just
  // before the click. Require a strictly later sample, not exactly direct+1.
  if (!isNum(sampling.sequence) || !isNum(direct.sampling?.sequence) || sampling.sequence <= direct.sampling.sequence) issues.push('sampling.sequence not advanced after live read');
  if (sampling.firstSample !== false) issues.push('sampling.firstSample!=false');
  if (!isNum(sampling.previousCapturedAt) || !isNum(direct.sampling?.capturedAt) || sampling.previousCapturedAt < direct.sampling.capturedAt) issues.push('sampling.previousCapturedAt before live capturedAt');
  if (!isNum(sampling.windowMs) || sampling.windowMs <= 0) issues.push('sampling.windowMs<=0');
  if (isNum(sampling.capturedAt) && isNum(sampling.previousCapturedAt) && sampling.windowMs !== sampling.capturedAt - sampling.previousCapturedAt) issues.push('sampling.windowMs!=capturedAt-previousCapturedAt');
  return {
    ok: issues.length === 0,
    issues: unique(issues),
    checked: true,
    liveRoutes,
    expectedRoutes: expectRoutes ?? null,
    counts: {
      inbound: inbound.length, liveInbound: dInbound.length, outbound: outbound.length,
      inboundPackets: sumInbound(inbound), liveInboundPackets: sumInbound(dInbound),
      windowDeltaNonEmpty,
    },
    perStream,
    outboundDelta,
    rawGetStats: raw,
    sampling: { sequence: sampling.sequence, liveSequence: direct.sampling?.sequence ?? null, windowMs: sampling.windowMs, firstSample: sampling.firstSample },
  };
}

function uiContract(meta) {
  const ui = meta.ui || null;
  if (!ui) return { ok: true, checked: false, issues: [] };
  const issues = [];
  if (ui.done !== true) issues.push('export click did not report done');
  if (ui.buttonText !== '导出诊断') issues.push(`buttonText=${ui.buttonText}`);
  if (ui.buttonDisabled !== false) issues.push('buttonDisabled');
  if (ui.buttonBusy !== false) issues.push('buttonBusy');
  if (!String(ui.stamp || '').startsWith('已生成 soundisle-')) issues.push('stamp');
  const toast = String(ui.toast || '');
  if (!toast.includes('声音诊断已生成')) issues.push('toast:声音诊断已生成');
  if (!toast.includes('已脱敏')) issues.push('toast:已脱敏');
  if (!toast.includes('不含昵称/设备标识/IP/本地路径')) issues.push('toast:privacy-list');
  if (!toast.includes('仅发给项目团队')) issues.push('toast:仅发给项目团队');
  if (ui.modalClosed !== true) issues.push('modal not closed after export');
  return { ok: issues.length === 0, checked: true, issues, buttonRestored: ui.buttonText === '导出诊断' && ui.buttonDisabled === false && ui.buttonBusy === false, stamp: ui.stamp || '', toast };
}

// Validate a downloaded diagnostics bundle against the schema-3 / v17-compat / privacy / live cross-check contract.
// `meta` = { downloadName, clientId, clientName, testNames, localUsername, expectRoutes, direct, rawGetStats, ui, downloadBytes, downloadSha256 }
export function validateExportedDiagnostics(parsed, meta = {}) {
  const { expectRoutes = null, downloadName = '', testNames = [], localUsername = '' } = meta;
  const failures = [];
  const metadata = {
    filename: DOWNLOAD_NAME_RE.test(downloadName || ''),
    schema: parsed?.schema === 3,
    kind: parsed?.kind === 'soundisle-web-audio-diagnostics',
    version: parsed?.version === EXPECTED_VERSION,
    cacheVersion: parsed?.cacheVersion === EXPECTED_CACHE,
    generatedAt: isNum(parsed?.generatedAt) && typeof parsed?.generatedAtIso === 'string',
    productionTouchedFalse: parsed?.productionTouched === false,
    realListeningFalse: parsed?.realListening === false,
  };
  for (const [k, v] of Object.entries(metadata)) if (!v) failures.push(`metadata.${k}`);
  const required = requiredFieldCheck(parsed, expectRoutes);
  if (!required.ok) failures.push('requiredFields');
  const text = textCheck(parsed, expectRoutes, meta.ui);
  if (!text.ok) failures.push('text');
  const v17 = v17Compatibility(parsed);
  if (!v17.ok) failures.push('v17Compat');
  const privacy = privacyScan(parsed, { testNames, localUsername });
  if (meta.downloadBytes != null && meta.downloadBytes < 10000) failures.push('downloadBytes<10000');
  if (meta.downloadSha256 != null && !/^[0-9a-f]{64}$/.test(meta.downloadSha256)) failures.push('downloadSha256');
  if (!privacy.ok) failures.push('privacy');
  const crossCheck = liveCrossCheck(parsed, { direct: meta.direct, rawGetStats: meta.rawGetStats, expectRoutes });
  if (!crossCheck.ok) failures.push('crossCheck');
  const ui = uiContract(meta);
  if (!ui.ok) failures.push('ui');
  return {
    ok: failures.length === 0,
    failures: unique(failures),
    metadata,
    required,
    text,
    v17,
    privacy,
    crossCheck,
    ui,
    summary: {
      clientId: meta.clientId ?? null, clientName: meta.clientName ?? null, downloadName: downloadName || null,
      downloadBytes: meta.downloadBytes ?? null, downloadSha256: meta.downloadSha256 ?? null,
      schema: parsed?.schema ?? null, version: parsed?.version ?? null, cacheVersion: parsed?.cacheVersion ?? null,
      routes: parsed?.app?.activeRoutes ?? null,
      inboundStreams: (parsed?.rtp?.inbound || []).length,
      outboundRows: (parsed?.rtp?.outbound || []).length,
      silentConcealedSamples: (parsed?.rtp?.inbound || []).reduce((n, r) => n + (r.silentConcealedSamples || 0), 0),
      textLength: text.length,
    },
  };
}

// Summarize a schema-3 download for rounds[].clients[].diagnostics / result metadata.
export function summarizeDiagnosticsExport(contract, extra = {}) {
  const s = contract?.summary || {};
  return {
    exported: contract?.ok === true,
    schema: s.schema ?? null,
    kind: contract?.metadata?.kind ? 'soundisle-web-audio-diagnostics' : null,
    version: s.version ?? null,
    cacheVersion: s.cacheVersion ?? null,
    bytes: s.downloadBytes ?? null,
    sha256: s.downloadSha256 ?? null,
    file: extra.file ?? null,
    downloadName: s.downloadName ?? null,
    requiredFieldsComplete: contract?.required?.ok === true,
    textSectionsComplete: contract?.text?.ok === true,
    v17Compatible: contract?.v17?.ok === true,
    privacyOk: contract?.privacy?.ok === true,
    crossCheckOk: contract?.crossCheck?.ok === true,
    buttonRestored: contract?.ui?.buttonRestored === true,
    toastOk: contract?.ui?.ok === true,
    sampling: extra.sampling ?? null,
    contractFailures: contract?.failures || [],
  };
}

export default {
  V17_COMPAT_KEYS, EXPECTED_VERSION, EXPECTED_CACHE, EXPECTED_LABEL, DOWNLOAD_NAME_RE,
  SCHEMA3_INBOUND_FIELDS, SCHEMA3_OUTBOUND_FIELDS, SCHEMA3_WINDOW_DELTA_FIELDS,
  REQUIRED_TOP_FIELDS, REQUIRED_APP_FIELDS, REQUIRED_RUNTIME_FIELDS, REQUIRED_TEXT_SECTIONS,
  REQUIRED_STREAM_TEXT_LABELS, aliasPeer, aliasRoute, findRawNames, validateExportedDiagnostics,
  summarizeDiagnosticsExport,
};
