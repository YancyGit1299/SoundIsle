// WEB-E2E-11 — diagnostics export contract on the real five-client SFU room.
// All 5 clients real-click #audioDiagExport (trusted CDP click) -> Chrome
// download to per-client temp dirs -> Node parses. Checks: filename, schema 3 /
// kind / version / cache, required fields + text sections, v17 (schema 2)
// field compatibility + compat reader (legacy v17 evidence still readable),
// cross-check of route count/RTP against live diagnosticsFull() + independent
// raw getStats(), button restore + privacy toast, privacy (aliases, no raw peer
// names/IP/paths/sensitive keys/uuid/ICE ufrag), productionTouched=false,
// realListening=false, unverified, and real #audioDiagCopy text contains the
// same core data. Then final leave + GC audit + after-release exports.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkBaselineRound, checkReleaseRound, DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';
import { WORKSPACE } from '../lib/five-client-harness.mjs';
import { validateExportedDiagnostics, findRawNames, V17_COMPAT_KEYS, DOWNLOAD_NAME_RE, EXPECTED_VERSION, EXPECTED_CACHE } from '../lib/diagnostics-contract.mjs';
import { readDiagnosticsCompat, privacyFindings } from '../../automation/lib/result.mjs';

const V17_FIXTURE = 'tests/browser/results/v17-diagnostics-e2e-QA-T1.json';

export default {
  id: 'WEB-E2E-11',
  title: '诊断导出契约（真实 SFU 房间）：5 客户端真实点击 #audioDiagExport→Chrome 下载→解析；schema 3/v17 兼容/必需字段与文本/按钮恢复/隐私 toast/实时 RTP 交叉核对；真实 #audioDiagCopy 文本核心数据一致',
  tier: 'commit',
  faultInjection: [],
  criteria: {
    scenario: 'WEB-E2E-11',
    description: 'diagnostics export contract on the real five-client local SFU room: all 5 clients real-click #audioDiagExport -> per-client Chrome download -> Node parse + schema 3 / v17-compat / required fields / text / privacy / live RTP + raw getStats cross-check / button restore + toast; real #audioDiagCopy text core-data check; after-release re-export',
    plannedRoundIds: ['R01', 'R02'],
    measurementRounds: 1,
    releaseRounds: 1,
    rounds: 2,
    exportClients: 5,
    expectedExports: 10,
    copyClients: 5,
    expectedRoutesPerClient: 4,
    windows: DEFAULT_THRESHOLDS.masterWindows,
    windowMs: DEFAULT_THRESHOLDS.masterWindowMs,
    thresholds: { ...DEFAULT_THRESHOLDS },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    v17Fixture: V17_FIXTURE,
    contractSources: ['scripts/e2e/lib/diagnostics-contract.mjs', 'docs/automation/AUTOMATION-RESULT-FORMAT-20270101.md §7.7/§7.10', 'tests/browser/results/v17-diagnostics-e2e-QA-T1.json (v17 schema 2 field surface)'],
    stimulus: 'Default five-client stimulus (2 talkers + 3 quiet open mics; 200% remote volume); real SFU answers provide real inbound/outbound RTP for the export.',
  },
  unverified: [
    { id: 'clipboard-os-semantics', area: '真实操作系统剪贴板跨应用粘贴行为', reason: 'headless Chrome 通过测试授予的 clipboard 权限读取回验复制文本；真实桌面剪贴板/其他应用粘贴行为未验证（文本区内容与核心数据已强制核对）。' },
    { id: 'phase2-baseline-envelope', area: '基线 jitter/jitterBufferDelay/concealedSamples 包络阈值', reason: '本场景聚焦导出契约；RTP 数值如实记录，仅 packetsLost=0、字段/类型/交叉核对为硬判据。' },
  ],
  async run(env) {
    const all = env.clientIds.slice();
    const talkers = env.specs.filter(s => s.role === 'talker').map(s => s.name);
    const thresholds = DEFAULT_THRESHOLDS;
    const R = 'R01';

    // ================= R01: baseline round with real exports on all 5 clients =================
    const r01 = await env.measureRound({ roundId: R, phase: 'baseline', present: all, left: [], export: true, extra: { label: 'export contract round: all 5 clients real-click #audioDiagExport', talkers } });
    await checkBaselineRound(env, r01, { present: all, left: [], talkers, thresholds });
    await env.throwIfFailed();
    const exports = all.map(id => env.getExport(R, id));
    const entries = all.map(id => r01.clients.find(c => c.id === id));
    if (exports.some(e => !e)) {
      await env.check({ id: 'WEB-DIAG-001', category: 'diagnostics', roundId: R, name: '5 客户端真实按钮导出均产生可解析下载', ok: false, expected: { exports: 5 }, actual: { missing: all.filter((id, i) => !exports[i]) }, evidence: [`rounds/${R}`], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ---- WEB-DIAG-001: real click -> Chrome download -> artifact ----
    {
      const expected = { clients: 5, filenamePattern: String(DOWNLOAD_NAME_RE), downloadBytesMin: 10000, artifactShaMatch: true, downloadShaRecorded: true };
      const actual = {}; let ok = true;
      for (let i = 0; i < all.length; i++) {
        const e = exports[i], c = entries[i];
        const absArtifact = e.file ? path.join(env.outDir, e.file) : null;
        let artifactExists = false, artifactBytes = null, artifactSha = null;
        if (absArtifact) {
          try { const body = readFileSync(absArtifact); artifactExists = true; artifactBytes = body.length; artifactSha = (await import('node:crypto')).createHash('sha256').update(body).digest('hex'); } catch {}
        }
        const checks = {
          realClick: e.click?.clicked === true && e.click?.selector === '#audioDiagExport',
          uiDone: e.ui?.done === true,
          filename: DOWNLOAD_NAME_RE.test(e.downloadName || ''),
          downloadBytes: e.downloadBytes > 10000,
          downloadSha: /^[0-9a-f]{64}$/.test(e.downloadSha256 || ''),
          artifactWritten: artifactExists && artifactBytes > 10000,
          artifactShaMatches: artifactExists && artifactSha === e.artifactSha256,
          artifactListed: env.result.artifacts.some(a => a.path === e.file && a.kind === 'diagnostics' && a.redacted === true),
        };
        const cOk = Object.values(checks).every(Boolean);
        if (!cOk) ok = false;
        actual[c.name] = { downloadName: e.downloadName, downloadBytes: e.downloadBytes, downloadSha256: e.downloadSha256, artifact: e.file, artifactBytes, artifactSha256: e.artifactSha256, click: e.click ? { selector: e.click.selector, x: e.click.x, y: e.click.y } : null, checks };
      }
      await env.check({ id: 'WEB-DIAG-001', category: 'diagnostics', roundId: R, name: '5 客户端真实 #audioDiagExport 点击（CDP 受信任鼠标）→ Chrome 下载落盘 → Node 解析：文件名 soundisle-web-v18-schema3-diagnostics-YYYYMMDD-HHMMSS.json、字节/SHA 记录、脱敏 artifact 写入且哈希一致', ok, expected, actual, evidence: [`rounds/${R}`, ...exports.map(e => `artifacts/${e.file}`)], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ---- WEB-DIAG-002: metadata / scope / privacy flags / unverified ----
    {
      const expected = { schema: 3, kind: 'soundisle-web-audio-diagnostics', version: EXPECTED_VERSION, cacheVersion: EXPECTED_CACHE, productionTouched: false, realListening: false, privacySanitized: true, unverifiedIds: ['real-device-listening', 'rtp-audio-level', 'production-room'] };
      const actual = {}; let ok = true;
      for (let i = 0; i < all.length; i++) {
        const e = exports[i], c = entries[i], b = e.rawBundle || {};
        const ids = (b.unverified || []).map(u => u.id);
        const checks = {
          schema: b.schema === 3, kind: b.kind === 'soundisle-web-audio-diagnostics', version: b.version === EXPECTED_VERSION, cacheVersion: b.cacheVersion === EXPECTED_CACHE,
          generatedAt: typeof b.generatedAt === 'number' && typeof b.generatedAtIso === 'string',
          sampling: !!b.sampling && b.sampling.firstSample === false && Number.isInteger(b.sampling.sequence) && b.sampling.sequence >= 2 && b.sampling.windowMs > 0,
          productionTouchedFalse: b.productionTouched === false, realListeningFalse: b.realListening === false,
          privacyMeta: b.privacy?.sanitized === true && b.privacy?.peerAliases === true && b.privacy?.deviceAliases === true && b.privacy?.ipRedacted === true && b.privacy?.pathsRedacted === true && b.privacy?.rawAudioStored === false && b.privacy?.credentialsRedacted === true,
          unverified: ids.includes('real-device-listening') && ids.includes('rtp-audio-level') && ids.includes('production-room'),
          contractMetadata: e.contract?.metadata?.schema === true && e.contract?.metadata?.kind === true && e.contract?.metadata?.version === true && e.contract?.metadata?.cacheVersion === true,
        };
        const cOk = Object.values(checks).every(Boolean);
        if (!cOk) ok = false;
        actual[c.name] = { schema: b.schema, kind: b.kind, version: b.version, cacheVersion: b.cacheVersion, generatedAt: b.generatedAt, sampling: b.sampling, productionTouched: b.productionTouched, realListening: b.realListening, privacy: b.privacy, unverified: ids, checks };
      }
      await env.check({ id: 'WEB-DIAG-002', category: 'diagnostics', roundId: R, name: '下载 bundle 元数据与范围：schema=3、kind=soundisle-web-audio-diagnostics、version=web-v18-schema3、cache=20270101-schema3、sampling.firstSample=false 且窗口>0、productionTouched=false、realListening=false、privacy 全标志、unverified 三项', ok, expected, actual, evidence: [`rounds/${R}`], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ---- WEB-DIAG-003: required fields + text sections + live state in bundle ----
    {
      const expected = { requiredFieldsComplete: true, textSectionsComplete: true, inboundStreams: 4, outboundMic: true, sdpBooleans: true, routeCounters: { created: 4, replaced: 0, released: 0, active: 4 }, transitionsZero: true, liveTracks: { mic: true, screen: false, sound: false }, dormant: { mic: false, screen: true, sound: true }, uiTextEqualsDownloadedText: true };
      const actual = {}; let ok = true;
      for (let i = 0; i < all.length; i++) {
        const e = exports[i], c = entries[i], b = e.rawBundle || {}, rt = b.runtime || {}, rtp = b.rtp || {}, app = b.app || {};
        const rc = rt.routeCounters || {}, tr = rt.elementTransitions || {}, lt = rt.liveTracks || {}, ds = rt.dormantSendTransceivers || {};
        const inboundKeys = e.contract?.required?.missing || [];
        const textLabels = e.contract?.text?.missing || [];
        const micRows = (rtp.outbound || []).filter(x => x.senderKind === 'mic');
        const checks = {
          requiredFields: e.contract?.required?.ok === true,
          textSections: e.contract?.text?.ok === true,
          uiTextEqualsDownload: e.contract?.text?.uiTextMatches === true,
          inboundStreams: (rtp.inbound || []).length === 4 && (app.routes || []).length === 4 && rt.routeCount === 4 && app.activeRoutes === 4,
          inboundRequiredKeys: (rtp.inbound || []).every(r => ['packetsReceived', 'packetsLost', 'bytesReceived', 'jitterMs', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'jitterBufferDelayAvgMs', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'audioLevel', 'windowDelta'].every(k => Object.prototype.hasOwnProperty.call(r, k))),
          inboundWindowDelta: (rtp.inbound || []).every(r => r.windowDelta && Number.isFinite(r.windowDelta.packetsReceived) && Number.isFinite(r.windowDelta.bytesReceived) && r.windowDelta.packetsLost === 0),
          outboundMic: micRows.length >= 1 && micRows.every(r => r.packetsSent > 0 && r.bytesSent > 0 && r.targetBitrate === 32000 && r.windowDelta),
          sdp: typeof rtp.sdp?.audioLevelOffered === 'boolean' && typeof rtp.sdp?.audioLevelNegotiated === 'boolean' && rtp.error === null,
          routeCounters: rc.created === 4 && rc.replaced === 0 && rc.released === 0 && rc.active === 4 && rc.created - rc.released === rc.active && rc.windowDelta && ['created', 'replaced', 'released', 'active'].every(k => typeof rc.windowDelta[k] === 'number'),
          transitionsZero: tr.pause === 0 && tr.resume === 0 && tr.currentlyPaused === 0 && tr.activeRoutePauseCount === 0 && tr.windowDelta && tr.windowDelta.pause === 0 && tr.windowDelta.resume === 0,
          liveTracks: lt.mic === true && lt.screen === false && lt.sound === false,
          dormant: ds.mic === false && ds.screen === true && ds.sound === true,
          routeSignals: (rt.routeSignals || []).length === 4 && (rt.routeSignals || []).every(s => /^成员\d+$/.test(s.peerName || '') && /^成员\d+-mic$/.test(s.routeId || '')),
          elements: (rt.elements || []).length === 4 && (rt.elements || []).every(x => x.paused === false && x.muted === true),
          textCore: String(b.diagnosticsText || '').includes('route 数量=4') && String(b.diagnosticsText || '').includes('AudioContext 输出=running · 输入=running') && String(b.diagnosticsText || '').includes('元素暂停/恢复配对: pause=0 · resume=0 · 当前暂停=0') && String(b.diagnosticsText || '').includes('route 计数: 创建=4 · 替换=0 · 释放=0 · 活跃=4'),
        };
        const cOk = Object.values(checks).every(Boolean);
        if (!cOk) ok = false;
        actual[c.name] = { requiredMissing: inboundKeys, textMissing: textLabels, textLength: e.contract?.text?.length ?? null, routeCounters: rc, transitions: { pause: tr.pause, resume: tr.resume, currentlyPaused: tr.currentlyPaused }, liveTracks: lt, dormant: ds, inboundStreams: (rtp.inbound || []).length, outboundMic: micRows.map(x => ({ packetsSent: x.packetsSent, bytesSent: x.bytesSent, targetBitrate: x.targetBitrate })), sdp: rtp.sdp, checks };
      }
      await env.check({ id: 'WEB-DIAG-003', category: 'diagnostics', roundId: R, name: '导出契约字段/文本完整：schema 3 必需字段与文本段齐全、UI 文本=下载 diagnosticsText；4 入站流含新 RTP 字段与窗口增量、出站 mic bitrate=32000、SDP audioLevel 布尔、routeCounters 4/0/0/4、transitions=0、liveTracks/dormant 正确、routeSignals 别名化', ok, expected, actual, evidence: [`rounds/${R}`], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ---- WEB-DIAG-004: v17 field compatibility + compat reader (schema 3 direct, v17 schema 2 legacy readable) ----
    {
      const expected = { v17KeysPresent: true, legacyTextPresent: true, schema3CompatMissingFields: 0, schema3CompatMode: false, v17FixtureReadable: true, v17CompatMode: true, v17MissingFieldsNonEmpty: true };
      const actual = {}; let ok = true;
      const v17Raw = JSON.parse(readFileSync(path.join(WORKSPACE, V17_FIXTURE), 'utf8'));
      let compat17 = null, compat17Error = null;
      try { compat17 = readDiagnosticsCompat(v17Raw); } catch (e) { compat17Error = String(e?.message || e); }
      for (let i = 0; i < all.length; i++) {
        const e = exports[i], c = entries[i];
        let compat = null, compatError = null;
        try { compat = readDiagnosticsCompat(e.rawBundle); } catch (err) { compatError = String(err?.message || err); }
        const checks = {
          v17Keys: e.contract?.v17?.ok === true && (e.contract?.v17?.missing || []).length === 0,
          legacyText: (e.contract?.v17?.textMissing || []).length === 0,
          compatSchema3: !!compat && compat.schema === 3 && compat.compatMode === false && compat.missingFields.length === 0 && compat.rtp.inbound.length === 4 && compat.rtp.inbound.every(r => /^成员\d+$/.test(r.peerName || '')),
          productionFlags: compat?.scope?.productionTouched === false && compat?.scope?.realListening === false,
        };
        const cOk = Object.values(checks).every(Boolean);
        if (!cOk) ok = false;
        actual[c.name] = { v17Missing: e.contract?.v17?.missing || [], textLegacyMissing: e.contract?.v17?.textMissing || [], compat: compat ? { schema: compat.schema, compatMode: compat.compatMode, missingFields: compat.missingFields, inbound: compat.rtp.inbound.length, peerAliases: compat.rtp.inbound.map(r => r.peerName) } : { error: compatError }, checks };
      }
      const v17Checks = {
        readable: !!compat17 && compat17.schema === 2 && compat17.compatMode === true,
        missingExplicit: !!compat17 && compat17.missingFields.length > 0 && ['runtime.elementTransitions', 'rtp.sdp'].every(k => compat17.missingFields.includes(k)),
        inboundAliased: !!compat17 && compat17.rtp.inbound.length === 4 && compat17.rtp.inbound.every(r => /^成员\d+$/.test(r.peerName || '')),
        noRawNames: !!compat17 && findRawNames(compat17, { testNames: env.testNames, localUsername: env.username }).length === 0,
      };
      if (!Object.values(v17Checks).every(Boolean)) ok = false;
      actual._v17Fixture = { file: V17_FIXTURE, compat: compat17 ? { schema: compat17.schema, compatMode: compat17.compatMode, missingFields: compat17.missingFields, inbound: compat17.rtp.inbound.length, peerAliases: compat17.rtp.inbound.map(r => r.peerName), scope: compat17.scope } : { error: compat17Error }, checks: v17Checks };
      await env.check({ id: 'WEB-DIAG-004', category: 'diagnostics', roundId: R, name: 'v17 字段向后兼容：schema 3 下载包含全部 v17 字段/文本标签（' + `${V17_COMPAT_KEYS.top.length + V17_COMPAT_KEYS.app.length + V17_COMPAT_KEYS.runtime.length + V17_COMPAT_KEYS.rtp.length}+` + ' 顶层/块字段与 inbound/outbound 并集），readDiagnosticsCompat(schema 3) 无缺失；仓库真实 v17 文件仍以 compatMode=true 读取并显式列出缺失 schema 3 字段（不当作 schema 3 通过）', ok, expected: { ...expected, v17FixtureChecks: v17Checks }, actual, evidence: [`rounds/${R}`, V17_FIXTURE], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ---- WEB-DIAG-005: cross-check route count + RTP against live diagnosticsFull() and independent raw getStats() ----
    {
      const expected = { routeCount: 4, inboundStreams: 4, exportedGeLive: true, exportedGeRawGetStats: true, rawGetStatsRead: true, samplingAdvanced: true, outboundMicMatches: true, liveTracksMatch: true };
      const actual = {}; let ok = true;
      for (let i = 0; i < all.length; i++) {
        const e = exports[i], c = entries[i];
        const cc = e.contract?.crossCheck || {};
        const raw = e.rawGetStats || null;
        const perStream = cc.perStream || [];
        const checks = {
          crossCheckOk: cc.ok === true && (cc.issues || []).length === 0,
          liveRoutes: cc.liveRoutes === 4 && (e.direct?.app?.activeRoutes === 4) && e.rawBundle?.app?.activeRoutes === 4,
          liveInboundCount: (e.rawBundle?.rtp?.inbound || []).length === (e.direct?.rtp?.inbound || []).length && (e.rawBundle?.rtp?.inbound || []).length === 4,
          exportedGeLive: perStream.length === 4 && perStream.every(s => s.packetsReceived.delta >= 0 && s.bytesReceived.delta >= 0 && s.packetsLost.delta === 0),
          windowDeltaNonEmpty: (cc.counts?.windowDeltaNonEmpty ?? 0) === 4,
          rawGetStatsRead: !!raw && raw.inboundStreams === 4 && raw.inboundPackets > 0 && raw.inboundBytes > 0 && (raw.outboundMicPackets ?? 0) > 0 && raw.outboundMicBytes > 0,
          exportedGeRaw: !!raw && cc.counts?.inboundPackets?.packetsReceived >= raw.inboundPackets && cc.counts?.inboundPackets?.bytesReceived >= raw.inboundBytes && (cc.outboundDelta?.packetsSent?.exported ?? -1) >= raw.outboundMicPackets && (cc.outboundDelta?.bytesSent?.exported ?? -1) >= raw.outboundMicBytes,
          samplingAdvanced: (e.rawBundle?.sampling?.sequence ?? 0) > (e.direct?.sampling?.sequence ?? 0) && e.rawBundle?.sampling?.previousCapturedAt >= e.direct?.sampling?.capturedAt,
          liveTracksMatch: JSON.stringify(e.rawBundle?.runtime?.liveTracks) === JSON.stringify(e.direct?.runtime?.liveTracks) && e.rawBundle?.runtime?.liveTracks?.mic === true,
          routeCountersMatch: e.rawBundle?.runtime?.routeCounters?.active === e.direct?.runtime?.routeCounters?.active && e.rawBundle?.runtime?.routeCounters?.created === 4 && e.rawBundle?.runtime?.routeCounters?.released === 0,
        };
        const cOk = Object.values(checks).every(Boolean);
        if (!cOk) ok = false;
        actual[c.name] = { crossCheckIssues: cc.issues || [], liveDirect: { routes: e.direct?.app?.activeRoutes, inbound: (e.direct?.rtp?.inbound || []).length, sampling: { sequence: e.direct?.sampling?.sequence, capturedAt: e.direct?.sampling?.capturedAt }, routeCounters: e.direct?.runtime?.routeCounters }, exported: { routes: e.rawBundle?.app?.activeRoutes, inbound: (e.rawBundle?.rtp?.inbound || []).length, sampling: e.rawBundle?.sampling, routeCounters: e.rawBundle?.runtime?.routeCounters }, perStream, rawGetStats: raw, outboundDelta: cc.outboundDelta || null, checks };
      }
      await env.check({ id: 'WEB-DIAG-005', category: 'diagnostics', roundId: R, name: '下载 bundle 与实时状态交叉核对：route 数/入站流数=4=live diagnosticsFull=DOM 锚点；逐流累计 packets/bytes 导出≥live 且 lost 增量=0、窗口增量非空；独立 raw down.getStats()/senders.mic.getStats() 计数 ≤ 导出累计；sampling 序号前进；liveTracks/routeCounters 一致', ok, expected, actual, evidence: [`rounds/${R}`, 'observations/raw-getstats'], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ---- WEB-DIAG-006: button restored, toast, stamp, modal closed, UI text equals downloaded text ----
    {
      const expected = { buttonText: '导出诊断', buttonDisabled: false, buttonBusy: false, stampPrefix: '已生成 soundisle-', toastText: '声音诊断已生成 / 已脱敏 / 不含昵称/设备标识/IP/本地路径 / 仅发给项目团队', modalClosed: true, uiTextEqualsDownload: true };
      const actual = {}; let ok = true;
      for (let i = 0; i < all.length; i++) {
        const e = exports[i], c = entries[i], ui = e.ui || {};
        const checks = {
          done: ui.done === true,
          buttonRestored: ui.buttonText === '导出诊断' && ui.buttonDisabled === false && ui.buttonBusy === false,
          stamp: String(ui.stamp || '').startsWith('已生成 soundisle-'),
          toast: String(ui.toast || '').includes('声音诊断已生成') && String(ui.toast || '').includes('已脱敏') && String(ui.toast || '').includes('不含昵称/设备标识/IP/本地路径') && String(ui.toast || '').includes('仅发给项目团队'),
          toastVisible: ui.toastVisible === true,
          modalClosed: ui.modalClosed === true,
          uiTextEqualsDownload: String(ui.text || '') === String(e.rawBundle?.diagnosticsText || ''),
          ariaText: String(e.rawBundle?.diagnosticsText || '').length > 3000,
        };
        const cOk = Object.values(checks).every(Boolean);
        if (!cOk) ok = false;
        actual[c.name] = { stamp: ui.stamp, toast: ui.toast, toastVisible: ui.toastVisible, buttonText: ui.buttonText, buttonDisabled: ui.buttonDisabled, buttonBusy: ui.buttonBusy, modalClosed: ui.modalClosed, textLength: (ui.text || '').length, checks };
      }
      await env.check({ id: 'WEB-DIAG-006', category: 'diagnostics', roundId: R, name: '导出 UI 契约：完成后 #audioDiagExport 文案恢复“导出诊断”且 enabled/busy 复原、stamp=已生成 soundisle-…、toast 含“声音诊断已生成/已脱敏/不含昵称/设备标识/IP/本地路径/仅发给项目团队”、设置弹窗自动关闭、UI 文本区=下载 diagnosticsText', ok, expected, actual, evidence: [`rounds/${R}`], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ---- WEB-DIAG-007: privacy on the raw downloaded bundle + artifact hygiene ----
    {
      const expected = { privacyFindings: 0, rawPeerNames: 0, rawIpOrPath: 0, sensitiveKeys: 0, aliasIssues: 0, deviceIssues: 0, candidateIssues: 0, trackIdIssues: 0, iceUfragUnredacted: 0, archiveRedactionsByNode: 0, productionTouchedFalse: true, realListeningFalse: true };
      const actual = {}; let ok = true;
      for (let i = 0; i < all.length; i++) {
        const e = exports[i], c = entries[i], b = e.rawBundle || {};
        const rawFindings = privacyFindings(b);
        const rawNames = findRawNames(b, { testNames: env.testNames, localUsername: env.username });
        const pv = e.contract?.privacy || {};
        const jsonText = JSON.stringify(b);
        const checks = {
          privacyFindings: rawFindings.length === 0,
          rawNames: rawNames.length === 0,
          scope: b.productionTouched === false && b.realListening === false && b.privacy?.sanitized === true,
          aliases: (pv.aliasIssues || []).length === 0,
          devices: (pv.deviceIssues || []).length === 0,
          candidates: (pv.candidateIssues || []).length === 0,
          trackIds: (pv.trackIssues || []).length === 0,
          noSensitiveKeys: !/"(?:token|accessToken|inviteToken|authorization|password|passwd|privateKey|roomCode|roomId|sessionToken|cookie|headers|secret|access|invite|room)"/i.test(jsonText),
          productionFlag: b.productionTouched === false && b.realListening === false,
          archiveRedactions: e.archiveRedactions === 0,
          artifactEvidenceExists: !!e.file && readFileSync(path.join(env.outDir, e.file), 'utf8').length > 10000,
        };
        const cOk = Object.values(checks).every(Boolean);
        if (!cOk) ok = false;
        actual[c.name] = { findings: rawFindings, rawNames, aliasIssues: pv.aliasIssues || [], deviceIssues: pv.deviceIssues || [], candidateIssues: pv.candidateIssues || [], trackIssues: pv.trackIssues || [], unverified: (b.unverified || []).map(u => u.id), nodeRedactionsOnArchive: e.archiveRedactions, checks };
      }
      await env.check({ id: 'WEB-DIAG-007', category: 'diagnostics', roundId: R, name: '隐私契约（在下载原始 bundle 上检查，不经 Node 二次清洗）：无 IPv4/IPv6/本地路径/敏感键/凭据；peer/route 均为 成员N 别名、设备标签别名与设备 ID 脱敏、候选地址脱敏、track ID 全为 track-N（无原始 hex/UUID）、ICE ufrag 全为 <redacted-ice-ufrag>；无 QA-* 原始测试名/本机用户名；productionTouched=false、realListening=false；Node 归档二次清洗 0 处', ok, expected, actual, evidence: [`rounds/${R}`, ...exports.map(e => `artifacts/${e.file}`)], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ================= real #audioDiagCopy on all 5 clients =================
    const copyResults = [];
    for (const id of all) copyResults.push(await env.copyClientDiagnostics(id, { expectRoutes: 4 }));
    {
      const expected = { clients: 5, copiedOrFallback: true, coreSections: true, routeCountInText: 4, inboundLinesInText: 4, buttonRestored: true, clipboardMatchesUiText: true, copyTextPrivacyClean: true };
      const actual = {}; let ok = true; let clipboardAvailable = 0;
      for (let i = 0; i < all.length; i++) {
        const r = copyResults[i], c = env.client(all[i]);
        const findings = privacyFindings({ diagnosticsText: r.text || '' });
        const rawNames = findRawNames({ diagnosticsText: r.text || '' }, { testNames: env.testNames, localUsername: env.username });
        const text = r.text || '';
        const checks = {
          copiedOrFallback: r.ok === true && (r.copied === true || r.fallbackToast === true),
          buttonRestored: r.buttonRestored === true,
          modalClosed: r.modalClosed === true,
          coreSections: r.textHasCoreSections === true,
          routeCount: r.textRouteCount === 4,
          inboundLines: r.textInboundStreams === 4,
          sameCoreAsExport: text.includes('route 数量=4') && text.includes('route 计数: 创建=4') && text.includes('元素暂停/恢复配对: pause=0 · resume=0 · 当前暂停=0') && text.includes('诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true') && (text.match(/packetsLost=0/g) || []).length >= 4 && text.includes('Δ窗口:'),
          privacyClean: findings.length === 0 && rawNames.length === 0 && !text.includes('QA-T') && !text.includes('QA-Q'),
          clipboard: r.clipboardText != null ? (r.clipboardText.trim() === text.trim() || (r.clipboardText.includes('route 数量=4') && r.clipboardText.includes('入站音频（远端 → 本机）'))) : null,
        };
        if (typeof r.clipboardText === 'string' && r.clipboardText.trim().length > 0) clipboardAvailable++;
        const cOk = ['copiedOrFallback', 'buttonRestored', 'modalClosed', 'coreSections', 'routeCount', 'inboundLines', 'sameCoreAsExport', 'privacyClean'].every(k => checks[k]);
        if (!cOk) ok = false;
        actual[c.name] = { copied: r.copied, fallbackToast: r.fallbackToast, toast: r.toast, buttonRestored: r.buttonRestored, textLength: r.textLength, selectionLength: r.selectionLength, textRouteCount: r.textRouteCount, textInboundStreams: r.textInboundStreams, clipboard: { available: r.clipboardText != null, error: r.clipboardError || null, matchesUiText: checks.clipboard }, findings, rawNames, checks };
      }
      await env.check({ id: 'WEB-DIAG-008', category: 'diagnostics', roundId: R, name: '复制/文本契约（真实 #audioDiagCopy 点击，5 客户端）：复制成功（或选区回退）后文本区含完整 RTP 文本与同一构建链核心数据（route 数量=4、4 条入站流 packetsLost=0、Δ窗口、transitions/route 计数/诊断范围脱敏行），按钮恢复“复制”、弹窗关闭；复制文本无原始名称/IP/路径', ok, expected, actual, evidence: [`rounds/${R}`, 'observations/copy-text'], severity: 'blocker', required: true });
      const hasClipboard = r => typeof r.clipboardText === 'string' && r.clipboardText.trim().length > 0;
      const clipboardMatches = r => hasClipboard(r) && (r.clipboardText.trim() === (r.text || '').trim() || (r.clipboardText.includes('route 数量=4') && r.clipboardText.includes('入站音频（远端 → 本机）')));
      const clipboardOk = clipboardAvailable > 0 && copyResults.every(r => !hasClipboard(r) || clipboardMatches(r));
      if (clipboardAvailable === 0) {
        env.recordSkipCheck({ id: 'WEB-DIAG-009', category: 'diagnostics', roundId: R, name: '系统剪贴板回验（可选）：headless 授予 clipboard 权限后读取的文本与文本区核心数据一致', expected: { clipboardReadable: true }, actual: { clipboardAvailable, clipboardErrors: copyResults.map(r => r.clipboardError || null) }, detail: 'headless Chrome clipboard readText unavailable in this run; the text-area copy contract is verified by WEB-DIAG-008 and is not counted as clipboard pass', evidence: [`rounds/${R}`, 'observations/copy-text'], severity: 'minor' });
      } else {
        await env.check({ id: 'WEB-DIAG-009', category: 'diagnostics', roundId: R, name: '系统剪贴板回验（可选）：headless 授予 clipboard 权限后读取的文本与文本区核心数据一致', ok: clipboardOk, expected: { clipboardReadable: all.length, matchesTextArea: true }, actual: { clipboardAvailable, perClient: copyResults.map((r, i) => ({ client: env.client(all[i]).name, available: hasClipboard(r), error: r.clipboardError || null, matchesUiText: hasClipboard(r) ? clipboardMatches(r) : null })) }, detail: clipboardAvailable < all.length ? `clipboard read available on ${clipboardAvailable}/${all.length} clients` : '', required: false, evidence: [`rounds/${R}`, 'observations/copy-text'], severity: 'minor' });
      }
      await env.throwIfFailed();
    }

    // ================= final leave + GC + after-release exports =================
    const leave = await env.leaveAll();
    const gc = await env.gcAudit({ label: 'WEB-E2E-11 after final all-client leave' });
    const r02 = await env.measureRound({ roundId: 'R02', phase: 'after-release', present: [], left: all, export: true, sample: { master: false }, extra: { label: 'after final leave: export contract from released state (0 routes, closed contexts)' } });
    await checkBaselineRound(env, r02, { present: [], left: all, talkers, thresholds });
    const release = await checkReleaseRound(env, r02, { present: [], left: all, gc, leave });
    await env.throwIfFailed();

    // after-release export contract: schema 3 + privacy still valid with 0 routes
    {
      const after = all.map(id => env.getExport('R02', id));
      const actual = {}; let ok = after.every(e => e && e.ok === true);
      for (let i = 0; i < all.length; i++) {
        const e = after[i], c = env.client(all[i]);
        const b = e?.rawBundle || {};
        const checks = {
          exported: e?.ok === true, schema3: b.schema === 3 && b.app?.activeRoutes === 0 && (b.rtp?.inbound || []).length === 0 && (b.rtp?.outbound || []).length === 0,
          contextsClosed: b.app?.output?.state === 'closed' && b.runtime?.inputContextState === null && b.runtime?.outputContextState === null,
          liveTracksFalse: b.runtime?.liveTracks?.mic === false && b.runtime?.liveTracks?.screen === false && b.runtime?.liveTracks?.sound === false,
          routeCounters: b.runtime?.routeCounters?.created === 4 && b.runtime?.routeCounters?.released === 4 && b.runtime?.routeCounters?.active === 0,
          privacy: privacyFindings(b).length === 0 && findRawNames(b, { testNames: env.testNames, localUsername: env.username }).length === 0 && b.productionTouched === false && b.realListening === false,
          buttonRestored: e?.ui?.buttonText === '导出诊断' && e?.ui?.buttonDisabled === false && e?.ui?.modalClosed === true,
        };
        if (!Object.values(checks).every(Boolean)) ok = false;
        actual[c.name] = { error: e?.error || null, failures: e?.contract?.failures || [], routes: b.app?.activeRoutes ?? null, contexts: { output: b.app?.output?.state ?? null, input: b.runtime?.inputContextState ?? null }, liveTracks: b.runtime?.liveTracks ?? null, routeCounters: b.runtime?.routeCounters ?? null, checks };
      }
      await env.check({ id: 'WEB-DIAG-012', category: 'diagnostics', roundId: 'R02', name: '全员 leave 后再次真实导出：bundle 仍为 schema 3 可解析，0 路由/0 RTP/上下文 closed/liveTracks 全 false/routeCounters 4→4→0，隐私与范围标志仍通过，按钮恢复', ok, expected: { clients: 5, exported: true, routes: 0, privacyClean: true }, actual, evidence: ['rounds/R02'], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ================= scenario structure =================
    {
      const labels = env.result.rounds.map(r => ({ roundId: r.roundId, phase: r.phase, clients: r.clients.length }));
      const ok = env.result.rounds.length === 2 && labels[0]?.phase === 'baseline' && labels[0]?.clients === 5 && labels[1]?.phase === 'after-release' && labels[1]?.clients === 5
        && env.exportList.filter(e => e.ok).length === 10 && env.exportList.length === 10 && copyResults.length === 5 && release.failed === 0;
      await env.check({ id: 'WEB-RUN-002', category: 'lifecycle', roundId: null, name: '场景 WEB-E2E-11 结构完整：R01 baseline（5 导出 + 5 复制校验）→ 最终 leave/GC → R02 after-release（5 导出）；共 10 次真实按钮导出与 5 次真实复制，全部通过', ok, expected: { rounds: 2, exports: 10, copies: 5, releaseAssertionsFailed: 0 }, actual: { labels, exportsOk: env.exportList.filter(e => e.ok).length, exportsTotal: env.exportList.length, copiesOk: copyResults.filter(r => r.ok).length, releaseAssertionsFailed: release.failed }, evidence: ['rounds/R01', 'rounds/R02'], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }
    env.log(`WEB-E2E-11 completed: exports=${env.exportList.filter(e => e.ok).length}/${env.exportList.length}, copies=${copyResults.filter(r => r.ok).length}/5`);
  },
};
