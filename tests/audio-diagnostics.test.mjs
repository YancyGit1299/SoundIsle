// Regression checks for remote-audio diagnostics, reason classification and the
// v18-schema3 WebRTC RTP / export additions. These are deterministic Node checks
// of the pure helpers plus source/UI contracts; real signal-level browser acceptance
// lives in tests/browser/ and the real-SFU E2E lives in scripts/e2e/.
// Run with: node --test tests/audio-diagnostics.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../site/app.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = readFileSync(new URL('../site/style.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const perf = readFileSync(new URL('../site/performance.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const pureSource = app.slice(app.indexOf('// <audio-diagnostics-pure>'), app.indexOf('// </audio-diagnostics-pure>'));
const context = {};
vm.createContext(context);
new vm.Script(
  `${pureSource}; globalThis.__audio = { AUDIO_REASON_TEXT, AUDIO_REASON_PRIORITY, muteStateFor, classifyRemoteAudio, summarizeRemoteAudio, parseOpusSdp, sharedAudioLimitation };`,
).runInContext(context);
const { AUDIO_REASON_TEXT, AUDIO_REASON_PRIORITY, classifyRemoteAudio, summarizeRemoteAudio, parseOpusSdp, sharedAudioLimitation } = context.__audio;

const base = {
  trackEnded: false,
  trackMissing: false,
  playErrorName: '',
  playBlocked: false,
  unlockRequired: false,
  contextState: 'running',
  sinkError: null,
  userDeafened: false,
  shareMuted: false,
  elementMuted: false,
  memberMuted: false,
  trackMuted: false,
  elementPaused: false,
  readyState: 4,
  chainFailed: false,
};

test('a healthy route is ok even though its decoder anchor is intentionally muted', () => {
  const result = classifyRemoteAudio(base);
  assert.equal(result.reason, 'ok');
  assert.deepEqual([...result.reasons], ['ok']);
  assert.equal(result.conclusion, '远端音频正常播放');
  // routeDiagnostics never feeds the always-muted anchor into the element-muted reason.
  const routeDiag = app.slice(app.indexOf('function routeDiagnostics('), app.indexOf('function sharedAudioDiagnostics('));
  assert.match(routeDiag, /elementMuted:false,memberMuted:st\.memberMuted/);
  assert.match(routeDiag, /const cls=classifyRemoteAudio\(\{trackEnded,trackMissing:!t,playErrorName:playError\?\.name\|\|'',playBlocked:!!route\.playBlocked,unlockRequired,contextState:ctxState,sinkError:outputSinkError,userDeafened:!!deaf,shareMuted:st\.shareMuted,elementMuted:false/);
  assert.match(routeDiag, /muted:elementMuted,anchorMuted:elementMuted,anchorPaused:elementPaused,routeMuted:st\.muted,effectiveMuted:st\.muted,autoplayBlocked:unlockRequired/);
  // The raw element-muted classifier branch still exists for explicit non-anchor injection tests.
  assert.equal(classifyRemoteAudio({ ...base, elementMuted: true }).reason, 'element-muted');
});

test('autoplay blocked, output suspended/interrupted/closed and play failures are distinguishable', () => {
  const notAllowed = classifyRemoteAudio({ ...base, playErrorName: 'NotAllowedError' });
  assert.equal(notAllowed.reason, 'autoplay-blocked');
  assert.match(notAllowed.conclusion, /自动播放/);

  const contextBlocked = classifyRemoteAudio({ ...base, unlockRequired: true, contextState: 'suspended' });
  assert.equal(contextBlocked.reason, 'autoplay-blocked');
  assert.ok(contextBlocked.reasons.includes('output-suspended'));
  assert.match(contextBlocked.conclusion, /开启声音/);

  const suspended = classifyRemoteAudio({ ...base, contextState: 'suspended' });
  assert.equal(suspended.reason, 'output-suspended');
  assert.match(suspended.conclusion, /挂起/);

  assert.equal(classifyRemoteAudio({ ...base, contextState: 'interrupted' }).reason, 'output-interrupted');
  assert.equal(classifyRemoteAudio({ ...base, contextState: 'closed' }).reason, 'output-closed');
  assert.equal(classifyRemoteAudio({ ...base, playErrorName: 'NotSupportedError' }).reason, 'play-failed');
  assert.equal(classifyRemoteAudio({ ...base, playBlocked: true }).reason, 'autoplay-blocked');
});

test('track ended/missing/muted, user mute, shared mute, member mute, anchor paused and loading are distinct', () => {
  assert.equal(classifyRemoteAudio({ ...base, trackEnded: true }).reason, 'track-ended');
  assert.equal(classifyRemoteAudio({ ...base, trackEnded: true, playErrorName: 'NotAllowedError' }).reason, 'track-ended');
  assert.equal(classifyRemoteAudio({ ...base, trackMissing: true }).reason, 'track-missing');
  assert.equal(classifyRemoteAudio({ ...base, trackMuted: true }).reason, 'track-muted');
  assert.equal(classifyRemoteAudio({ ...base, userDeafened: true }).reason, 'user-deafened');
  assert.equal(classifyRemoteAudio({ ...base, shareMuted: true }).reason, 'share-muted');
  assert.equal(classifyRemoteAudio({ ...base, memberMuted: true }).reason, 'member-muted');
  const deafAndShare = classifyRemoteAudio({ ...base, userDeafened: true, shareMuted: true });
  assert.equal(deafAndShare.reason, 'user-deafened');
  assert.ok(deafAndShare.reasons.includes('share-muted'));
  assert.equal(classifyRemoteAudio({ ...base, elementPaused: true }).reason, 'paused');
  assert.match(classifyRemoteAudio({ ...base, elementPaused: true }).conclusion, /锚点/);
  assert.equal(classifyRemoteAudio({ ...base, readyState: 1 }).reason, 'loading');
  assert.equal(classifyRemoteAudio({ ...base, readyState: 0 }).reason, 'loading');
  assert.equal(classifyRemoteAudio({ ...base, chainFailed: true }).reason, 'chain-failed');
});

test('device failure outranks user mute but never hides it, and priorities are stable', () => {
  const failed = classifyRemoteAudio({ ...base, sinkError: { name: 'NotFoundError', message: 'disconnected' } });
  assert.equal(failed.reason, 'device-failed');
  assert.match(failed.conclusion, /回退默认/);
  const failedAndDeaf = classifyRemoteAudio({ ...base, sinkError: { name: 'NotFoundError' }, userDeafened: true });
  assert.equal(failedAndDeaf.reason, 'device-failed');
  assert.ok(failedAndDeaf.reasons.includes('user-deafened'));
  // Priority order is explicit and covers every reason code.
  for (const reason of AUDIO_REASON_PRIORITY) assert.ok(reason in AUDIO_REASON_TEXT, reason);
  assert.equal(new Set(Object.values(AUDIO_REASON_TEXT)).size, Object.keys(AUDIO_REASON_TEXT).length, 'every code has a distinct conclusion');
});

test('summary aggregates route reasons with priority and reports idle without routes', () => {
  const idle = summarizeRemoteAudio([]);
  assert.equal(idle.reason, 'idle');
  assert.deepEqual([...idle.reasons], ['idle']);
  assert.equal(idle.conclusion, '当前没有远端音频');
  const ok = summarizeRemoteAudio([{ reason: 'ok', reasons: ['ok'] }]);
  assert.equal(ok.reason, 'ok');
  assert.equal(ok.counts.ok, 1);
  const mixed = summarizeRemoteAudio([
    { reason: 'user-deafened', reasons: ['user-deafened'] },
    { reason: 'ok', reasons: ['ok'] },
    { reason: 'share-muted', reasons: ['share-muted'] },
  ]);
  assert.equal(mixed.reason, 'user-deafened');
  assert.deepEqual([...mixed.reasons], ['user-deafened', 'ok', 'share-muted']);
  assert.equal(mixed.counts.ok, 1);
  assert.equal(mixed.counts['share-muted'], 1);
  const blocked = summarizeRemoteAudio([
    { reason: 'user-deafened', reasons: ['user-deafened'] },
    { reason: 'autoplay-blocked', reasons: ['autoplay-blocked', 'output-suspended'] },
  ]);
  assert.equal(blocked.reason, 'autoplay-blocked');
  const ended = summarizeRemoteAudio([
    { reason: 'autoplay-blocked', reasons: ['autoplay-blocked'] },
    { reason: 'track-ended', reasons: ['track-ended'] },
  ]);
  assert.equal(ended.reason, 'track-ended');
});

test('Opus SDP parsing records stereo=1 evidence without modifying negotiation', () => {
  const mono = [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 minptime=10;useinbandfec=1',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=rtpmap:96 VP8/90000',
  ].join('\r\n');
  const parsed = parseOpusSdp(mono);
  assert.equal(parsed.hasAudio, true);
  assert.equal(parsed.payloadType, '111');
  assert.equal(parsed.channels, 2);
  assert.equal(parsed.stereo, false);
  assert.equal(parsed.spropStereo, false);
  assert.equal(parsed.fmtp, 'minptime=10;useinbandfec=1');
  assert.ok(parsed.audioLines.every((line) => !line.includes('VP8')));

  const stereo = parseOpusSdp(mono.replace('minptime=10;useinbandfec=1', 'minptime=10; stereo=1; sprop-stereo=1'));
  assert.equal(stereo.stereo, true);
  assert.equal(stereo.spropStereo, true);
  assert.equal(parseOpusSdp('v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000').hasAudio, false);

  // The stereo limitation is explicit for both the negotiated and unnegotiated cases.
  const yes = sharedAudioLimitation(true, '');
  assert.match(yes, /已协商 stereo=1/);
  assert.match(yes, /不引入单声道/);
  const no = sharedAudioLimitation(false, '');
  assert.match(no, /未协商 Opus stereo=1/);
  assert.match(no, /不改 SFU\/协议/);
  assert.match(no, /需服务端在 SDP 中支持 stereo=1/);
  const rejected = sharedAudioLimitation(false, 'InvalidModificationError');
  assert.match(rejected, /setCodecPreferences 尝试 stereo=1 被拒绝（InvalidModificationError）/);

  // Code records SDP evidence and may try setCodecPreferences, but never sets a modified local SDP.
  assert.match(app, /function configureSoundTransceiver\(tr\)\{/);
  assert.match(app, /tr\.setCodecPreferences\(\[stereoOpus,\.\.\.caps\.filter\(c=>c!==opus\)\]\);/);
  assert.match(app, /if\(k==='sound'\)configureSoundTransceiver\(tr\);/);
  assert.match(app, /function inspectSoundNegotiation\(\)\{/);
  assert.match(app, /const local=parseOpusSdp\(up\?\.localDescription\?\.sdp\|\|''\),remote=parseOpusSdp\(up\?\.remoteDescription\?\.sdp\|\|''\);/);
  assert.match(app, /function refreshSharedAudioStats\(\)\{/);
  assert.match(app, /inspectSoundNegotiation\(\);refreshSharedAudioStats\(\)/);
  assert.doesNotMatch(app, /setLocalDescription\(\{type:'offer',sdp:/);
  assert.doesNotMatch(app, /setRemoteDescription\(\{type:'answer',sdp:/);
});

test('shared sound uses 96 kbps while microphone stays 32 kbps and share start limits sound', () => {
  assert.match(app, /const AUDIO_BITRATES=\{mic:32000,sound:96000\};/);
  const limit = app.slice(app.indexOf('async function limit(k){'), app.indexOf('function closeMedia'));
  assert.match(limit, /p\.encodings\[0\]\.maxBitrate=Object\.hasOwn\(AUDIO_BITRATES,k\)\?AUDIO_BITRATES\[k\]:screenBitrate\(profile,scaled,track\?\.viewers\|\|1\);/);
  assert.match(limit, /if\(k==='sound'\)\{soundLimitCalls\+\+;refreshSharedAudioStats\(\)\}/);
  assert.match(limit, /if\(k==='screen'\)p\.degradationPreference=scene==='text'\?'maintain-resolution':track\?\.balance\?'balanced':'maintain-framerate';/);
  const screenToggle = app.slice(app.indexOf("if(k==='screen'){\n let quality=$('quality').value"), app.indexOf("}else{let t=await getTrack(k);"));
  assert.match(screenToggle, /await replace\('sound',s\.getAudioTracks\(\)\[0\]\);\n limit\('screen'\);limit\('sound'\)/);
  // Existing pause/resume publication path keeps limiting both tracks; the mic bitrate is unchanged.
  assert.match(perf, /await limit\('screen'\);await limit\('sound'\)/);
  assert.match(app, /slots\.forEach\(limit\)/);
  assert.match(app, /sharedAudio\.soundMaxBitrate|soundMaxBitrate:AUDIO_BITRATES\.sound,micMaxBitrate:AUDIO_BITRATES\.mic/);
  assert.match(app, /const AUDIO_REASON_TEXT=.*'autoplay-blocked'/s);
});

test('remote stereo path introduces no mono nodes or second stream', () => {
  const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const remoteSignal = stripComments(app.slice(app.indexOf('const audio=()=>'), app.indexOf('function meterNode(')));
  const remoteRoutes = stripComments(app.slice(app.indexOf('function releaseAudioRoute('), app.indexOf('function paint(')));
  for (const source of [remoteSignal, remoteRoutes]) {
    assert.doesNotMatch(source, /createMediaElementSource\s*\(/);
    assert.doesNotMatch(source, /createMediaStreamDestination|MediaStreamAudioDestinationNode/);
    assert.doesNotMatch(source, /channelCount\s*=\s*1\b/);
    assert.doesNotMatch(source, /channelCountMode\s*=\s*['"]explicit['"]/);
    assert.doesNotMatch(source, /createChannelMerger|createChannelSplitter/);
  }
  assert.match(app, /function sharedAudioDiagnostics\(routes\)\{/);
  assert.match(app, /path:\{sourceKind:'MediaStreamAudioSourceNode',mediaElementSourceUsed:false,monoNodesIntroduced:false,remoteUsesMediaStreamDestination:false,anchorMuted:true,elementVolume:1,routeGainChannelCountMode:'max',busChannelCount:audioBus\?\.channelCount\?\?null,limiterChannelCount:audioLimiter\?\.channelCount\?\?null\}/);
  assert.match(app, /limiterChannelCount:audioLimiter\?\.channelCount\?\?null,limiterChannelCountMode:audioLimiter\?\.channelCountMode\?\?null/);
  // Local input processing and the local monitor/test-tone paths are not the remote route and keep their existing helpers.
  // The old fallback meter re-opened the outgoing MediaStream track in WebAudio; it now taps
  // the already-running input GainNode, and no speech meter creates a second media source.
  assert.doesNotMatch(stripComments(app), /createMediaStreamSource\s*\(\s*new MediaStream/);
  assert.match(app, /function meterNode\(node,on\)\{/);
  assert.match(app, /p\.stop=meterNode\(p\.gain,n=>readout\(\{db:2\*n-65,open:true\}\)\);/);
  assert.equal((stripComments(app).match(/createMediaStreamSource\s*\(/g) || []).length, 2, 'only input capture and remote route create MediaStreamSourceNode');
});

test('audioDiagnostics and audioRouteStats expose the agreed route, source and sink fields', () => {
  const diagFn = app.slice(app.indexOf('function audioDiagnostics(){'), app.indexOf('function audioRouteStats(){'));
  const routeFn = app.slice(app.indexOf('function routeDiagnostics('), app.indexOf('function sharedAudioDiagnostics('));
  const statsFn = app.slice(app.indexOf('function audioRouteStats(){'), app.indexOf('function audioDiagnosticsText('));

  // Top-level diagnostics.
  for (const token of [
    'version:AUDIO_TEST_TAG,betaLabel:AUDIO_BETA_LABEL,appVersion:AUDIO_CACHE_VERSION',
    'activeRoutes:routes.length,sourcesCreated,sourcesReleased,elementsCreated,elementsReleased,routesCreated,routesReplaced,routesReleased,',
    'activeElements,anchorElements:activeElements,streamSources:sourcesCreated-sourcesReleased,mediaStreamSources:sourcesCreated-sourcesReleased,activeStreamSources:sourcesCreated-sourcesReleased,mediaElementSources:0,activeMediaElementSources:0,gains:routes.length,',
    'unlockRequired,autoplayBlocked:unlockRequired,unlockArmed,unlockVisible:',
    'routes,recentRoutes:audioRouteHistory.map(r=>({...r})),sharedAudio:sharedAudioDiagnostics(routes),summary',
    'deviceChanges:audioDeviceChanges,lastDeviceChangeAt:audioLastDeviceChangeAt,outputs:audioOutputs.map(d=>({...d})),',
    'config:{inputVolumeDefault:AUDIO_INPUT_DEFAULT,inputHighpass:{noiseOn:AUDIO_HIGHPASS.on,noiseOff:AUDIO_HIGHPASS.off},soundMaxBitrate:AUDIO_BITRATES.sound,micMaxBitrate:AUDIO_BITRATES.mic,outputLatencyHint:OUTPUT_LATENCY_HINT},',
  ]) assert.ok(diagFn.includes(token), token);
  assert.doesNotMatch(diagFn, /mediaElementSources:sourcesCreated-sourcesReleased/);

  // Output context / sink diagnostics.
  for (const token of [
    'exists:!!ctx,state:ctxState,contextState:ctxState,closed:ctxState===\'closed\',latencyHint:OUTPUT_LATENCY_HINT,',
    'sinkSupported:audioSinkSupported(),sink:outputSinkRequested,requestedSink:outputSinkRequested,appliedSink:outputSinkApplied,sinkId:ctx?.sinkId??null,',
    'sinkError:outputSinkError?{...outputSinkError}:null,sinkErrors:outputSinkErrors.map(e=>({...e})),sinkEvents:outputSinkEvents.map(e=>({...e})),',
    'createCount:outputCreateCount,closeCount:outputCloseCount,resumeAttempts:outputResumeAttempts,resumeFailures:outputResumeFailures,resumeError:outputResumeError?{...outputResumeError}:null,',
    'stateEvents:outputStateEvents.map(e=>({...e})),',
    'error:outputError?{...outputError}:null',
  ]) assert.ok(diagFn.includes(token), token);

  // Per-route fields (raw element state + authoritative mute/route state + chain/channels + conclusion).
  for (const token of [
    'readyState,paused:elementPaused,muted:elementMuted,anchorMuted:elementMuted,anchorPaused:elementPaused,routeMuted:st.muted,effectiveMuted:st.muted,autoplayBlocked:unlockRequired,',
    'trackReadyState:t?.readyState||\'none\',trackState:t?.readyState||\'none\',trackMuted,trackEnded,',
    'trackEvents:{...route.events.track},elementEvents:{...route.events.element},elementTransitions:{...route.elementTransitions},',
    'contextState:ctxState,outputState:ctxState,',
    'sink:outputSinkRequested,requestedSink:outputSinkRequested,appliedSink:outputSinkApplied,',
    'sinkError:outputSinkError?{...outputSinkError}:null,',
    'resumeError:outputResumeError?{...outputResumeError}:null,',
    'playError,lastPlayError:route.lastPlayError?{...route.lastPlayError}:null,playFailures:route.playFailures||0,playSuccesses:route.playSuccesses||0,playBlocked:!!route.playBlocked,',
    'level:st.level,targetGain:st.targetGain,gainNodeValue:state?.gain?.gain?.value??null,',
    'userMuted:!!deaf,userDeafened:!!deaf,shareMuted:st.shareMuted,memberMuted:st.memberMuted,elementMuted,',
    'muteReason:st.muteReason,muteReasons:st.reasons,',
    'anchor:{element:!!a,muted:elementMuted,volume:a?.volume??null,paused:elementPaused,readyState,srcObject:!!a?.srcObject,connected:a?.isConnected??false,loop:a?.loop??false},',
    'chain:{sourceKind:\'MediaStreamAudioSourceNode\',sourceCreated:!!state,streamSource:!!state,mediaElementSource:false,gainNode:!!state,gainConnected:!!route.gainConnected,anchorElement:!!a,anchorMuted:elementMuted,fallback:!!(route.chainFailed||route.chainError),error:route.chainError?{...route.chainError}:null},',
    'channels,reason:cls.reason,reasons:cls.reasons,conclusion:cls.conclusion,createdAt:route.createdAt',
  ]) assert.ok(routeFn.includes(token), token);
  for (const field of ['trackSettingsChannelCount', 'sourceChannelCount', 'sourceChannelCountMode', 'gainChannelCount', 'gainChannelCountMode', 'busChannelCount', 'limiterChannelCount', 'limiterChannelCountMode']) {
    assert.ok(routeFn.includes(field), field);
  }

  // audioRouteStats mirrors active counts, source counters, sink and output context state.
  for (const token of [
    'activeRoutes:diag.activeRoutes,streamSources:diag.streamSources,mediaStreamSources:diag.streamSources,mediaElementSources:0,activeMediaElementSources:0,gains:diag.gains,audioElements:diag.activeElements,anchors:diag.activeElements,',
    'sourcesCreated:diag.sourcesCreated,sourcesReleased:diag.sourcesReleased,elementsCreated:diag.elementsCreated,elementsReleased:diag.elementsReleased,routesCreated:diag.routesCreated,routesReplaced:diag.routesReplaced,routesReleased:diag.routesReleased,',
    'outputContextState:diag.output.state,outputCtxState:diag.output.state,outputContext:{...diag.output},sink:diag.output.sink,requestedSink:diag.output.requestedSink,appliedSink:diag.output.appliedSink,sinkError:diag.output.sinkError,',
    'recentRoutes:diag.recentRoutes,summary:diag.summary',
  ]) assert.ok(statsFn.includes(token), token);
  for (const field of ['anchorMuted', 'anchorPaused', 'routeMuted', 'effectiveMuted', 'targetGain', 'muteReason', 'muteReasons', 'autoplayBlocked', 'resumeError', 'chain']) {
    assert.ok(statsFn.includes(field), field);
  }
});

test('diagnostics include copyable human-readable causes and the beta tag', () => {
  const textFn = app.slice(app.indexOf('function audioDiagnosticsText('), app.indexOf('function renderAudioDiagnostics('));
  for (const label of [
    'SoundIsle 远端音频诊断',
    'output=',
    'anchorMuted=',
    'anchorPaused=',
    'routeMuted=',
    'targetGain=',
    'GainNode=',
    'autoplayBlocked=',
    'sink 错误: ',
    'play 失败=',
    '共享声音: sound maxBitrate=',
    '立体声协商:',
    '立体声限制:',
    '输入默认值:',
    'recentRoutes',
    '最近释放的路由',
  ]) assert.ok(textFn.includes(label), label);
  assert.ok(textFn.includes("lines.push('SoundIsle 远端音频诊断 · '+AUDIO_BETA_LABEL+' ('+AUDIO_TEST_TAG+')');"), 'diagnostics header carries the beta label and tag');
  assert.match(app, /\$\('audioDiagRefresh'\)\.onclick=\(\)=>renderAudioDiagnostics\(\);/);
  assert.match(app, /\$\('audioDiagCopy'\)\.onclick=async\(\)=>\{/);
  assert.match(app, /await navigator\.clipboard\.writeText\(text\);/);
  const renderFn = app.slice(app.indexOf('async function renderAudioDiagnostics(){'), app.indexOf('let diagRenderPending=false;'));
  assert.match(renderFn, /pre\.textContent=bundle\.diagnosticsText;/);
  assert.doesNotMatch(renderFn, /audioDiagnosticsText\(\)/, 'refresh must not render raw peer names/device ids');
  assert.match(app, /完整诊断采集失败，拒绝复制未脱敏文本/);
  assert.match(app, /setInterval\(\(\)=>\{if\(\$\('modal'\)\?\.open&&formKind==='prefs'\)renderAudioDiagnostics\(\)\},1000\);/);
  const modalFn = app.slice(app.indexOf('function modal(kind){'), app.indexOf("\$('tune').onclick="));
  assert.match(modalFn, /\$\('modal'\)\.showModal\(\);\n if\(prefs\)renderAudioDiagnostics\(\)/);
  assert.match(html, /<section id="audioDiag" class="adjust">/);
  assert.match(html, /<pre id="audioDiagText" tabindex="0" aria-label="远端音频诊断">/);
  assert.match(html, /<button type="button" id="audioDiagRefresh" class="plain">刷新<\/button><button type="button" id="audioDiagCopy" class="plain">复制<\/button><button type="button" id="audioDiagExport" class="plain" title="导出已脱敏的 WebRTC RTP\/运行态 JSON 诊断（不含昵称、设备标识、IP 或本地路径）">导出诊断<\/button>/);
  assert.match(html, /<p id="audioBeta"><b>网页音频诊断版 v18-schema3<\/b> · web-v18-schema3<\/p>/);
  assert.match(css, /#audioDiagText\{[^}]*white-space:pre-wrap/);
  assert.match(css, /#audioBeta\{/);
});

test('runtime wiring for route diagnostics, release, sink and stereo evidence is present', () => {
  // Release routing.
  assert.match(app, /function releaseAudioRoute\(p,k,reason='replace'\)\{/);
  assert.match(app, /function removePerson\(p\)\{/);
  assert.match(app, /closeMedia\('leave'\);/);
  assert.match(app, /closeOutputAudio\('leave'\);/);
  assert.match(app, /function closeOutputAudio\(reason='leave'\)\{/);
  // Per-route gain/mute + anchor invariant.
  assert.match(app, /function applyRouteGain\(route,\{immediate=false\}=\{\}\)\{/);
  assert.match(app, /if\(a\)\{a\.muted=true;a\.volume=1\}/);
  assert.match(app, /if\(state&&state\.gain\)\{/);
  assert.match(app, /if\(st\.targetGain>0\)scheduleOutputUnlockCheck\('gain'\);/);
  // Autoplay detection on outputCtx state.
  assert.match(app, /function checkOutputUnlockNeed\(reason='context'\)\{/);
  assert.match(app, /if\(!ac\|\|ac\.state==='running'\|\|ac\.state==='closed'\)return false;/);
  assert.match(app, /error=>\{noteResumeError\(error,reason\);checkOutputUnlockNeed\(reason\);return false\}/);
  assert.match(app, /async function unlockAudio\(\)\{[\s\S]*?await resumeOutputContext\('unlock'\);/);
  assert.match(app, /if\(ok\)\{outputResumeError=null;\$\('unlock'\)\.hidden=true;unlockArmed=false;unlockRequired=false\}/);
  // Sink fallback and device change.
  assert.match(app, /navigator\.mediaDevices\?\.addEventListener\('devicechange',handleDeviceChange\);/);
  assert.ok(app.includes("async function applyOutputSink({reason='manual',requested}={}){"));
  assert.match(app, /toast\('所选扬声器不可用，已切回默认输出'\);/);
  assert.match(app, /toast\('所选扬声器已断开，已切回默认输出'\);/);
  assert.match(app, /async function recoverOutputAudio\(reason='manual'\)\{/);
  // Track listeners bound inside create/attach, so directly attached synthetic tracks clean up on ended.
  assert.match(app, /t\.addEventListener\('mute',onTrackMute\);t\.addEventListener\('unmute',onTrackUnmute\);t\.addEventListener\('ended',onTrackEnded\);/);
  assert.match(app, /if\(p\.tracks\?\.\[k\]===t&&audioRoutes\.get\(route\.id\)===route\)attach\(p,k,null\)/);
  assert.match(app, /const oldTrack=route\.track\|\|p\.tracks\?\.\[k\]\|\|null;/);
  assert.match(app, /const ended=!!route\.trackEnded\|\|oldTrack\?\.readyState==='ended';/);
  assert.match(app, /snapshot\.endReason=ended\?'track-ended':reason;snapshot\.releasedAt=Date\.now\(\);/);
  // Final master safety WaveShaper after the (unchanged) limiter and its release path.
  assert.match(app, /audioOutputGuard=ac\.createWaveShaper\(\);/);
  assert.match(app, /audioOutputGuard\.curve=createAudioGuardCurve\(\);/);
  assert.match(app, /audioOutputGuard\.oversample=AUDIO_GUARD_OVERSAMPLE;/);
  assert.match(app, /audioBus\.connect\(audioLimiter\);audioLimiter\.connect\(audioOutputGuard\);audioOutputGuard\.connect\(ac\.destination\);/);
  assert.match(app, /audioLimiter\.threshold\.value=-6;audioLimiter\.knee\.value=6;audioLimiter\.ratio\.value=12;audioLimiter\.attack\.value=\.002;audioLimiter\.release\.value=\.18;/);
  assert.match(app, /guard,\n  bus:\{exists:!!audioBus,limiter:/);
  assert.match(app, /output,outputGuard:guard,/);
  assert.match(app, /母带安全限幅: /);
  assert.match(app, /try\{audioBus\?\.disconnect\(\);audioLimiter\?\.disconnect\(\);audioOutputGuard\?\.disconnect\(\)\}catch\{\}/);
});

test('v18 diagnostics expose WebRTC RTP fields and a full JSON export without changing audio code', () => {
  // ---- UI affordances: copy + export, with a clear privacy-relevant title. ----
  assert.match(html, /id="audioDiagExport"[^>]*title="导出已脱敏的 WebRTC RTP\/运行态 JSON 诊断（不含昵称、设备标识、IP 或本地路径）"[^>]*>导出诊断<\/button>/);
  // ---- Source contract: read stats from the existing up/down PeerConnections. ----
  assert.match(app, /async function collectRtpAudioStats\(\)\{/);
  assert.match(app, /const \[upStats,downStats\]=await Promise\.all\(\[up&&typeof up\.getStats==='function'\?up\.getStats\(\):null,down&&typeof down\.getStats==='function'\?down\.getStats\(\):null\]\);/);
  const collectFn = app.slice(app.indexOf('async function collectRtpAudioStats(){'), app.indexOf('async function collectDiagnosticsRuntime(){'));
  for (const field of [
    'packetsReceived', 'packetsLost', 'bytesReceived', 'jitter', 'jitterBufferDelay',
    'jitterBufferEmittedCount', 'concealedSamples', 'totalSamplesReceived', 'audioLevel',
    'packetsSent', 'bytesSent', 'retransmittedPacketsSent', 'nackCount', 'targetBitrate',
    'fractionLost', 'roundTripTime',
  ]) {
    assert.ok(collectFn.includes(field), `collectRtpAudioStats includes ${field}`);
  }
  assert.match(collectFn, /s\.trackIdentifier\?index\.get\(s\.trackIdentifier\):null/);
  assert.match(collectFn, /out\.inbound=downRows\.filter\(s=>s\.type==='inbound-rtp'&&s\.kind==='audio'\)/);
  assert.match(collectFn, /out\.outbound=upRows\.filter\(s=>s\.type==='outbound-rtp'&&s\.kind==='audio'\)/);
  assert.match(collectFn, /out\.raw=\{up:upRows,down:downRows\};/);

  // ---- Bundle + runtime contract ----
  assert.match(app, /const bundle=\{schema:3,kind:'soundisle-web-audio-diagnostics',version:AUDIO_TEST_TAG,cacheVersion:AUDIO_CACHE_VERSION,generatedAt:Date\.now\(\),generatedAtIso:new Date\(\)\.toISOString\(\),app,runtime,rtp\};/);
  assert.match(app, /const sanitized=diagnosticsSanitizeBundle\(bundle\);/);
  assert.match(app, /diagnosticsApplyWindow\(sanitized\);/);
  assert.match(app, /sanitized\.diagnosticsText=audioDiagnosticsText\(sanitized\.app\)\+'\\n'\+formatRtpDiagnosticsText\(sanitized\);/);
  assert.match(app, /routeCount:audioRoutes\.size/);
  assert.match(app, /inputContextState:typeof ctx!=='undefined'\?\(ctx\?\.state\?\?null\):null/);
  assert.match(app, /elementEventTotals,elementPauseCount:elementEventTotals\.pause/);
  assert.match(app, /const runtime=await collectDiagnosticsRuntime\(app\);/);
  assert.match(app, /function diagnosticsRouteSignal\(route\)\{/);
  assert.match(app, /const routeSignals=activeRoutes\.map\(route=>/);
  assert.match(app, /routeSignals,\n  deviceChanges:audioDeviceChanges,devices,/);
  assert.match(app, /an\.getByteTimeDomainData\(buf\)/);
  const runtimeFn = app.slice(app.indexOf('async function collectDiagnosticsRuntime(){'), app.indexOf('function formatRtpMetric('));
  for (const field of ['outputContextState', 'selectedOutputLabel', 'devices', 'peerName', 'elementEvents', 'paused', 'senders', 'elements']) {
    assert.ok(runtimeFn.includes(field) || app.includes(field), `runtime/route diagnostics include ${field}`);
  }
  assert.match(app, /\$\('audioDiagExport'\)\.onclick=async\(\)=>\{/);
  assert.match(app, /const name=downloadDiagnosticsBundle\(bundle\);/);
  assert.match(app, /const name='soundisle-'\+\(bundle\.version\|\|'web'\)\+'-diagnostics-'\+stamp\+'\.json';/);
  assert.match(app, /diagnostics:audioDiagnostics,stats:audioRouteStats,diagnosticsFull:buildAudioDiagnosticsBundle/);
  assert.match(app, /let diagBusy=0,diagRenderSeq=0;/);

  // ---- Format the same shape the browser/E2E bundle produces and check the text ----
  const formatSource = app.slice(app.indexOf('function formatRtpMetric('), app.indexOf('async function buildAudioDiagnosticsBundleInner(){'));
  const fmtContext = {};
  vm.createContext(fmtContext);
  new vm.Script(`${formatSource};globalThis.__fmt={formatRtpDiagnosticsText};`).runInContext(fmtContext);
  const text = fmtContext.__fmt.formatRtpDiagnosticsText({
    schema: 3,
    productionTouched: false,
    realListening: false,
    privacy: { sanitized: true },
    sampling: { sequence: 2, firstSample: false, previousCapturedAt: Date.UTC(2027, 0, 1, 7, 59, 45), capturedAt: Date.UTC(2027, 0, 1, 8, 0, 0), windowMs: 15000 },
    app: {
      output: { state: 'running' },
      activeRoutes: 4,
      routes: [
        { elementEvents: { pause: 2, playing: 1, ended: 0, error: 0 } },
        { elementEvents: { pause: 1, playing: 1, ended: 0, error: 0 } },
      ],
    },
    runtime: {
      inputContextState: 'running',
      elementTransitions: { pause: 3, resume: 2, currentlyPaused: 0, firstPauseAt: 1798790400000, firstResumeAt: 1798790405000, lastAbnormalAt: 1798790410000, lastAbnormalReason: 'pause', windowDelta: { pause: 1, resume: 1 } },
      routeCounters: { created: 4, replaced: 1, released: 1, active: 4, windowDelta: { created: 1, replaced: 1, released: 1, active: 0 } },
      routeSignals: [
        { routeId: 'r1', peerName: 'QA-T2', kind: 'mic', speaking: true, rms: 0.21473, peak: 0.5, rmsDb: -13.36 },
        { routeId: 'r2', peerName: 'QA-Q3', kind: 'mic', speaking: false, rms: 0.00262, peak: 0.01, rmsDb: -51.63 },
      ],
    },
    rtp: {
      capturedAt: Date.UTC(2027, 0, 1, 8, 0, 0),
      sdp: { audioLevelOffered: true, audioLevelNegotiated: false },
      inbound: [{
        id: 'in1', trackKind: 'mic', peerName: 'QA-T2', trackIdentifier: 'track-a',
        packetsLost: 3, jitter: 0.0123, jitterBufferDelay: 0.5, jitterBufferEmittedCount: 50,
        jitterBufferDelayAvgMs: 10, concealedSamples: 480, silentConcealedSamples: 2, concealmentEvents: 1,
        audioLevel: 0.03125, bytesReceived: 12345, packetsReceived: 100,
        windowDelta: { packetsReceived: 25, packetsLost: 1, bytesReceived: 3000, concealedSamples: 120, silentConcealedSamples: 2, jitterBufferDelayAvgMs: 11.5 },
      }],
      outbound: [{ senderKind: 'mic', mid: '0', bytesSent: 23456, packetsSent: 200, retransmittedPacketsSent: 1, nackCount: 2, targetBitrate: 32000, windowDelta: { bytesSent: 2500, packetsSent: 20, retransmittedPacketsSent: 0 } }],
      remoteInbound: [{ fractionLost: 0.01, roundTripTime: 0.03, jitter: 0.004 }],
      candidatePairs: [{ currentRoundTripTime: 0.02, availableOutgoingBitrate: 500000, availableIncomingBitrate: 500000 }],
    },
  });
  assert.ok(text.includes('===== WebRTC 音频 RTP 统计（2027-01-01T08:00:00.000Z）====='));
  assert.ok(text.includes('关键摘要: AudioContext 输出=running · 输入=running · route 数量=4 · audio 元素事件 pause/playing/ended/error=3/2/0/0'));
  assert.ok(text.includes('元素暂停/恢复配对: pause=3 · resume=2 · 当前暂停=0'));
  assert.ok(text.includes('route 计数: 创建=4 · 替换=1 · 释放=1 · 活跃=4 · Δ窗口 创建/替换/释放=1/1/1'));
  assert.ok(text.includes('诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true'));
  assert.ok(text.includes('SDP audioLevel 扩展: offered=true · negotiated=false'));
  assert.ok(text.includes('Δ窗口: packetsReceived=25 · packetsLost=1 · bytesReceived=3000 · concealedSamples=120 · silentConcealedSamples=2 · jitterBufferDelayAvgMs=11.5'));
  assert.ok(text.includes('本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）：'));
  assert.ok(text.includes('[mic] QA-T2 · RMS=0.21473 · RMS dB=-13.36 · peak=0.5 · speaking=true'));
  assert.ok(text.includes('[mic] QA-Q3 · RMS=0.00262 · RMS dB=-51.63 · peak=0.01 · speaking=false'));
  for (const label of [
    'packetsLost=3', 'jitter=12.3ms', 'jitterBufferDelay=0.5s（累计）（平均 10ms）', 'jitterBufferDelayAvgMs=10',
    'concealedSamples=480', 'silentConcealedSamples=2', 'concealmentEvents=1', 'audioLevel=0.03125', 'bytesReceived=12345',
    'bytesSent=23456', 'packetsSent=200', 'retransmittedPacketsSent=1',
    'fractionLost=0.01', 'roundTripTime=30ms', 'availableOutgoingBitrate=500000',
  ]) assert.ok(text.includes(label), label);
  assert.ok(text.includes('[mic] QA-T2'), 'inbound track maps to peer name and kind');
  assert.ok(text.includes('[mic] bytesSent=23456'), 'outbound sender maps to mic kind');
  assert.match(app, /function formatRtpDiagnosticsText\(bundle\)\{/);

  // ---- No audio behavior changes in v18: the added diagnostics block only reads. ----
  const v18Block = app.slice(app.indexOf('// v18 schema 3 diagnostics-only additions.'), app.indexOf('function paint(p){'));
  assert.ok(v18Block.length > 4000, 'v18 diagnostics block is present');
  for (const api of [
    'createMediaStreamSource', 'createMediaElementSource', 'createGain', 'createAnalyser',
    '.connect(', '.disconnect(', 'setParameters', 'setSinkId', '.send(', 'maxBitrate', 'RTCPeerConnection',
  ]) assert.ok(!v18Block.includes(api), `diagnostics-only block must not call ${api}`);
  // Speech halo continues to reuse the existing route source / input processor analyser.
  assert.match(perf, /function speechMeter\(p,route\)\{\n const node=route\?\.src,ac=route\?\.ctx\|\|node\?\.context;/);
  assert.match(perf, /return bindSpeechMeter\(p,node,ac,\{register:an=>\{route\.speechAnalyser=an\}\}\)/);
  assert.match(perf, /return bindSpeechMeter\(p,node,node\.context,\{register:an=>\{proc\.nodes\.push\(an\)\}\}\)/);
  assert.doesNotMatch(app.replace(/\/\/.*$/gm, ''), /createMediaElementSource\s*\(/);
});

test('the v18-schema3 label and cache-busting version are consistent across assets and tests', () => {
  assert.match(html, /app\.js\?v=20270101-schema3/);
  assert.match(html, /performance\.js\?v=20270101-schema3/);
  assert.match(html, /style\.css\?v=20270101-schema3/);
  assert.match(html, /网页音频诊断版 v18-schema3/);
  assert.match(html, /web-v18-schema3/);
  assert.match(app, /const AUDIO_TEST_TAG='web-v18-schema3',AUDIO_BETA_LABEL='网页音频诊断版 v18-schema3',AUDIO_CACHE_VERSION='20270101-schema3';/);
  assert.match(app, /window\.soundIsleAudioDebug=\{\n get outputCtx\(\)\{return outputCtx\},\n get audioBus\(\)\{return audioBus\},\n get audioLimiter\(\)\{return audioLimiter\},\n get outputGuard\(\)\{return audioOutputGuard\},\n get audioOutputGuard\(\)\{return audioOutputGuard\},\n get routes\(\)\{return \[\.\.\.audioRoutes\.values\(\)\]\},\n get history\(\)\{return audioRouteHistory\.slice\(\)\},\n diagnostics:audioDiagnostics,stats:audioRouteStats,diagnosticsFull:buildAudioDiagnosticsBundle\n\};/);
  assert.match(app, /diagnostics:audioDiagnostics,stats:audioRouteStats,diagnosticsFull:buildAudioDiagnosticsBundle/);
});
