// Regression checks for the v17 diagnostics build's unchanged remote-audio playback path.
// Run with: node --test tests/audio-playback.test.mjs
//
// Real Chrome 159 outputs silence when a MediaStream <audio> element is routed through
// createMediaElementSource (verified by the browser QA harness), so the shipped remote
// chain is: MediaStreamAudioSourceNode(stream) -> per-route GainNode -> shared bus ->
// DynamicsCompressor limiter -> single outputCtx (latencyHint:'interactive') -> setSinkId.
// The muted <audio> element remains only as a decoder anchor and never carries volume/mute.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../site/app.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const perf = readFileSync(new URL('../site/performance.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = readFileSync(new URL('../site/style.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const remoteSignalSource = stripComments(app.slice(app.indexOf('const audio=()=>'), app.indexOf('function meterNode(')));
const remoteRouteSource = stripComments(app.slice(app.indexOf('function releaseAudioRoute('), app.indexOf('function paint(')));
const attachSource = app.slice(app.indexOf('function createAudioRoute('), app.indexOf('function updateShareAudio('));
const releaseSource = app.slice(app.indexOf('function releaseAudioRoute('), app.indexOf('function createAudioRoute('));
const outputSource = app.slice(app.indexOf('function ensureOutputAudio('), app.indexOf('async function applyOutputSink('));
const gainSource = app.slice(app.indexOf('function ensureBoostedAudio('), app.indexOf('function meterNode('));
const sinkSource = app.slice(app.indexOf('async function applyOutputSink('), app.indexOf('function routeGainTarget('));
const pureSource = app.slice(app.indexOf('// <audio-diagnostics-pure>'), app.indexOf('// </audio-diagnostics-pure>'));
const context = {};
vm.createContext(context);
new vm.Script(
  `${pureSource}; globalThis.__audio = { muteStateFor, classifyRemoteAudio, summarizeRemoteAudio, parseOpusSdp, sharedAudioLimitation, AUDIO_REASON_TEXT, AUDIO_REASON_PRIORITY, audioGuardSample, createAudioGuardCurve, AUDIO_GUARD_KNEE, AUDIO_GUARD_CEILING, AUDIO_GUARD_OVERSAMPLE, AUDIO_GUARD_CURVE_SIZE };`,
).runInContext(context);
const { muteStateFor, classifyRemoteAudio, parseOpusSdp, audioGuardSample, createAudioGuardCurve, AUDIO_GUARD_KNEE, AUDIO_GUARD_CEILING, AUDIO_GUARD_OVERSAMPLE, AUDIO_GUARD_CURVE_SIZE } = context.__audio;

test('remote audio uses one MediaStreamSource -> Gain -> bus -> limiter -> outputCtx chain', () => {
  assert.doesNotMatch(app, /createMediaElementSource\s*\(/);
  assert.doesNotMatch(app, /createMediaElementSource|MediaStreamAudioDestinationNode/, 'no media-element source or MediaStream destination node is used for remote audio');
  assert.match(app, /const OUTPUT_LATENCY_HINT='interactive';/);
  assert.doesNotMatch(app, /latencyHint:'playback'/);

  // Exactly one output context creation; the input/monitor context is separate.
  assert.equal((app.match(/new AudioContext\(\{latencyHint:OUTPUT_LATENCY_HINT\}\)/g) || []).length, 1);
  assert.match(outputSource, /outputCtx=ac;outputClosed=false;outputError=null;outputCreateCount\+\+;/);
  assert.match(outputSource, /audioBus=ac\.createGain\(\);audioBus\.gain\.value=1;/);
  assert.match(outputSource, /audioLimiter=ac\.createDynamicsCompressor\(\);/);
  assert.match(outputSource, /audioOutputGuard=ac\.createWaveShaper\(\);/);
  assert.match(outputSource, /audioOutputGuard\.curve=createAudioGuardCurve\(\);/);
  assert.match(outputSource, /audioOutputGuard\.oversample=AUDIO_GUARD_OVERSAMPLE;/);
  assert.match(outputSource, /audioBus\.connect\(audioLimiter\);audioLimiter\.connect\(audioOutputGuard\);audioOutputGuard\.connect\(ac\.destination\);/);
  assert.match(outputSource, /audioLimiter\.threshold\.value=-6;audioLimiter\.knee\.value=6;audioLimiter\.ratio\.value=12;audioLimiter\.attack\.value=\.002;audioLimiter\.release\.value=\.18;/);
  assert.match(outputSource, /ac\.onstatechange=handleOutputContextState;/);

  // Per-route signal path is a MediaStreamAudioSourceNode and a GainNode connected to the bus.
  assert.match(gainSource, /const src=ac\.createMediaStreamSource\(route\.stream\),gain=ac\.createGain\(\);/);
  assert.match(gainSource, /src\.connect\(gain\)\.connect\(audioBus\);/);
  assert.match(gainSource, /const state=\{src,gain,route,ctx:ac\};\s*audioGains\.set\(a,state\);sourcesCreated\+\+;/);
  assert.doesNotMatch(gainSource, /createMediaElementSource|createMediaStreamDestination|MediaStreamAudioDestinationNode/);

  // The remote path never falls back to direct <audio>.volume or a second stream.
  assert.doesNotMatch(remoteSignalSource, /createMediaElementSource\s*\(/);
  assert.doesNotMatch(remoteSignalSource, /createMediaStreamDestination|MediaStreamAudioDestinationNode/);
  assert.doesNotMatch(remoteRouteSource, /createMediaElementSource\s*\(/);
  assert.doesNotMatch(remoteRouteSource, /createMediaStreamDestination|MediaStreamAudioDestinationNode/);
  assert.doesNotMatch(app, /if\(!state&&wanted<=1\)\{a\.volume=wanted;return\}/);
  assert.doesNotMatch(app, /if\(!state\)\{a\.volume=Math\.min\(1,wanted\);return\}/);
  assert.doesNotMatch(app, /ensureBoostedAudio\(a\)\s*;/);
  assert.match(app, /function ensureBoostedAudio\(a,route=audioRouteByElement\.get\(a\)\)\{/);
  assert.match(app, /function audioDiagnostics\(\)/);
  assert.match(app, /function audioRouteStats\(\)/);
  assert.match(app, /streamSources:sourcesCreated-sourcesReleased,mediaStreamSources:sourcesCreated-sourcesReleased,activeStreamSources:sourcesCreated-sourcesReleased,mediaElementSources:0,activeMediaElementSources:0/);
});

test('speech halo reuses the running route/input graph and never opens a second media source', () => {
  // Regression for the 5-person all-mic stutter: v15-beta1 built a second
  // MediaStreamAudioSourceNode per remote mic only for the talking halo (plus one
  // per self input track), and the v14 fallback meter did the same on the outgoing
  // track. Chrome then rendered the same WebRTC/media track through two graphs.
  assert.equal((stripComments(app).match(/createMediaStreamSource\s*\(/g) || []).length, 2, 'app.js creates MediaStream sources only for input capture and each remote route');
  assert.equal((stripComments(perf).match(/createMediaStreamSource\s*\(/g) || []).length, 0, 'performance.js speech halo must not create a MediaStream source');
  assert.doesNotMatch(stripComments(app), /createMediaStreamSource\s*\(\s*new MediaStream/);
  assert.doesNotMatch(stripComments(app), /createMediaElementSource\s*\(/);
  assert.match(perf, /function speechMeter\(p,route\)\{\n const node=route\?\.src,ac=route\?\.ctx\|\|node\?\.context;/);
  assert.match(perf, /return bindSpeechMeter\(p,node,ac,\{register:an=>\{route\.speechAnalyser=an\}\}\)/);
  assert.match(perf, /function inputSpeechMeter\(p,track\)\{\n const proc=processors\.get\(track\),node=proc\?\.gate\|\|proc\?\.gain;/);
  assert.match(perf, /return bindSpeechMeter\(p,node,node\.context,\{register:an=>\{proc\.nodes\.push\(an\)\}\}\)/);
  assert.match(perf, /try\{an=ac\.createAnalyser\(\);an\.fftSize=256;node\.connect\(an\)\}catch\{return null\}/);
  assert.match(attachSource, /ensureBoostedAudio\(a,route\);\n setAudioGain\(a,route\.level,\{shareMuted:route\.shareMuted\}\);\n playRemoteAudio\(a\);/);
  assert.match(app, /if\(k==='mic'&&t\)p\.stopMeter=p===self\?inputSpeechMeter\(p,t\):speechMeter\(p,p\.audioRoutes\?\.mic\);/);
  assert.match(app, /if\(route\?\.speechAnalyser\)\{try\{route\.speechAnalyser\.disconnect\(\)\}catch\{\};route\.speechAnalyser=null\}/);
  assert.match(app, /p\.stop=meterNode\(p\.gain,n=>readout\(\{db:2\*n-65,open:true\}\)\);/);
  assert.match(app, /function meterNode\(node,on\)\{\n const a=node\.context\.createAnalyser\(\);/);
});

test('master safety WaveShaper is transparent below 0.70 and clamps the asymptote below 0.99', () => {
  assert.equal(AUDIO_GUARD_KNEE, 0.7);
  assert.equal(AUDIO_GUARD_CEILING, 0.98);
  assert.equal(AUDIO_GUARD_OVERSAMPLE, '2x');
  assert.ok(AUDIO_GUARD_CURVE_SIZE >= 4097);

  // Transparent (y=x) throughout the normal signal range, including 100% and 200% single talkers.
  for (const x of [-0.7, -0.5, -0.2, -0.1, 0, 0.1, 0.2, 0.5, 0.7]) {
    assert.equal(audioGuardSample(x), x, `transparent at ${x}`);
  }
  // C1-continuous soft knee: value and slope stay close to the identity just above 0.70.
  const eps = 1e-5;
  assert.ok(Math.abs(audioGuardSample(AUDIO_GUARD_KNEE + eps) - (AUDIO_GUARD_KNEE + eps)) < 1e-4);
  const slope = (audioGuardSample(AUDIO_GUARD_KNEE + eps) - audioGuardSample(AUDIO_GUARD_KNEE)) / eps;
  assert.ok(Math.abs(slope - 1) < 0.01, `C1 slope at knee=${slope}`);
  // Monotonic, odd, and asymptotically below the 0.98 ceiling even for inputs far beyond full scale.
  let previous = -Infinity;
  for (const x of [-2, -1, -0.8, -0.7, 0, 0.7, 0.8, 1, 2]) {
    const y = audioGuardSample(x);
    assert.ok(y > previous, `monotonic at ${x}`);
    previous = y;
    assert.ok(Math.abs(y) < 0.98, `below ceiling at ${x}: ${y}`);
    assert.equal(audioGuardSample(-x), -y);
  }
  assert.ok(audioGuardSample(100) <= 0.98 && audioGuardSample(100) < 0.99, 'asymptote stays within the 0.98 ceiling');
  assert.ok(audioGuardSample(1) > 0.9 && audioGuardSample(1) < 0.93, `endpoint=${audioGuardSample(1)}`);

  // The WaveShaper curve is an odd, monotonic Float32 curve whose endpoint (<1) is what inputs
  // beyond ±1 clamp to; it never reaches full scale.
  const curve = createAudioGuardCurve();
  assert.equal(curve.length, AUDIO_GUARD_CURVE_SIZE);
  let max = 0;
  for (let i = 0; i < curve.length; i++) {
    const y = curve[i];
    max = Math.max(max, Math.abs(y));
    assert.ok(Math.abs(y + curve[curve.length - 1 - i]) < 1e-6, `odd symmetry at ${i}`);
    if (i) assert.ok(y >= curve[i - 1], `monotonic curve at ${i}`);
  }
  assert.ok(max < 0.98 && max > 0.9, `curve max=${max}`);
  assert.ok(Math.abs(curve[curve.length - 1] - audioGuardSample(1)) < 1e-6);
  assert.ok(Math.abs(curve[Math.floor((curve.length - 1) * 0.75)] - 0.5) < 1e-6, 'curve is linear at +0.5');
  assert.equal(curve[(curve.length - 1) / 2], 0);

  // Guard is wired after the unchanged limiter and disconnected with the rest of the master chain.
  assert.match(app, /try\{audioBus\?\.disconnect\(\);audioLimiter\?\.disconnect\(\);audioOutputGuard\?\.disconnect\(\)\}catch\{\}/);
  assert.match(app, /audioBus=audioLimiter=audioOutputGuard=null;/);
  assert.match(app, /outputCtx=null;audioBus=audioLimiter=audioOutputGuard=null;outputClosed=true;/);
  assert.match(app, /function audioGuardInfo\(\)\{/);
  assert.match(app, /get outputGuard\(\)\{return audioOutputGuard\}/);
  assert.match(app, /get audioOutputGuard\(\)\{return audioOutputGuard\}/);
});

test('default 100% goes through the chain; anchors stay muted/volume 1 and mute lives in the GainNode', () => {
  assert.match(attachSource, /a\.autoplay=true;a\.playsInline=true;a\.loop=false;a\.muted=true;a\.volume=1;a\.srcObject=new MediaStream\(\[t\]\);/);
  assert.match(attachSource, /ensureBoostedAudio\(a,route\);/);
  assert.match(attachSource, /setAudioGain\(a,route\.level,\{shareMuted:route\.shareMuted\}\);/);
  assert.match(app, /if\(state&&state\.gain\)\{/);
  assert.match(app, /try\{g\.cancelScheduledValues\(now\);g\.setTargetAtTime\(st\.targetGain,now,immediate\?\.005:\.015\)\}catch\{g\.value=st\.targetGain\}/);
  // Mute is applied to the GainNode target, never by changing the decoder anchor's muted flag.
  const applyGain = app.slice(app.indexOf('function applyRouteGain('), app.indexOf('function ensureBoostedAudio('));
  assert.match(applyGain, /if\(a\)\{a\.muted=true;a\.volume=1\}/);
  assert.doesNotMatch(applyGain, /a\.muted=st\.muted/);
  assert.doesNotMatch(applyGain, /a\.volume=Math\.min/);

  // Muting state rules: deaf and shared-sound mute zero the target gain; member mute is informational.
  const voice = { kind: 'mic', level: 1 };
  assert.deepEqual(
    JSON.parse(JSON.stringify(muteStateFor(voice, false, { mic: true }))),
    { muted: false, targetGain: 1, level: 1, deaf: false, userMuted: false, userDeafened: false, shareMuted: false, memberMuted: false, reasons: [], muteReason: '' },
  );
  assert.equal(muteStateFor({ kind: 'mic', level: 2 }, false, { mic: true }).targetGain, 2);
  assert.equal(muteStateFor(voice, true, { mic: true }).targetGain, 0);
  assert.equal(muteStateFor(voice, true, { mic: true }).muteReason, 'deaf');
  assert.equal(muteStateFor(voice, false, { mic: false }).targetGain, 1, 'member mute does not rewrite receiver gain');
  assert.equal(muteStateFor(voice, false, { mic: false }).muteReason, 'member-muted');
  const sound = { kind: 'sound', level: 1.5, shareMuted: true };
  assert.equal(muteStateFor(sound, false, { mic: true, share: { soundMuted: true } }).targetGain, 0);
  assert.equal(muteStateFor(sound, false, { mic: true, share: { soundMuted: true } }).muteReason, 'share-muted');
  assert.equal(muteStateFor(sound, false, { mic: true, share: { soundMuted: false } }).targetGain, 1.5);
  assert.equal(muteStateFor({ kind: 'mic', level: 1, shareMuted: true }, false, { mic: true, share: { soundMuted: true } }).targetGain, 1, 'shared mute never affects a member voice route');
  assert.equal(muteStateFor({ kind: 'sound', level: 9 }, false, { share: { soundMuted: false } }).targetGain, 2, 'gain is clamped to 200%');
  assert.equal(muteStateFor(sound, true, { share: { soundMuted: true } }).targetGain, 0);
  assert.equal(muteStateFor(sound, true, { share: { soundMuted: true } }).muteReason, 'deaf+share-muted');
  assert.equal(muteStateFor(voice, false, {}).targetGain, 1, 'voice level is independent of shared sound');
});

test('deaf/shared mute UI mutates every route gain and keeps anchors playing', () => {
  const deaf = app.slice(app.indexOf("$('deaf').onclick=()=>{"), app.indexOf("$('mode').onchange="));
  assert.match(deaf, /for\(const route of audioRoutes\.values\(\)\)\{/);
  assert.match(deaf, /applyRouteGain\(route\);/);
  assert.match(deaf, /playRemoteAudio\(a\)/, 'anchors are re-played even while deaf/muted so WebRTC decoding continues');
  assert.doesNotMatch(deaf, /a\.muted=deaf/);
  assert.match(app, /function updateShareAudio\(p\)\{[\s\S]*?setAudioGain\(a,p\.share\.soundLevel,\{shareMuted:p\.share\.soundMuted\}\)/);
  const shareButton = app.slice(app.indexOf("if(isShare){soundButton=button("), app.indexOf("if(isShare)bar.append(button('full'"));
  assert.match(shareButton, /p\.share\.soundMuted=!p\.share\.soundMuted;updateShareAudio\(p\);/);
  assert.match(shareButton, /playRemoteAudio\(a\)/);
});

test('member exit, track replacement, squad switch and leaving release every node/listener/anchor', () => {
  assert.match(releaseSource, /for\(const \[target,type,fn\] of route\.listeners\|\|\[\]\)\{try\{target\.removeEventListener\(type,fn\)\}catch\{\}\}/);
  assert.match(releaseSource, /a\.onpause=a\.onplaying=a\.onended=a\.onerror=null;/);
  assert.match(releaseSource, /try\{a\.pause\(\)\}catch\{\}/);
  assert.match(releaseSource, /try\{a\.srcObject=null\}catch\{\}/);
  assert.match(releaseSource, /try\{a\.remove\(\)\}catch\{\}/);
  assert.match(releaseSource, /try\{state\.src\.disconnect\(\)\}catch\{\}/);
  assert.match(releaseSource, /try\{state\.gain\.disconnect\(\)\}catch\{\}/);
  assert.match(releaseSource, /if\(a\)audioGains\.delete\(a\);/);
  assert.match(releaseSource, /audioRoutes\.delete\(route\.id\);/);
  assert.match(releaseSource, /if\(a\)audioRouteByElement\.delete\(a\);/);
  assert.match(releaseSource, /if\(p\.audioRoutes\)delete p\.audioRoutes\[k\];/);
  assert.match(releaseSource, /if\(p\.audios\)delete p\.audios\[k\];/);
  assert.match(releaseSource, /sourcesReleased\+\+;/);
  assert.match(releaseSource, /elementsReleased\+\+;/);
  assert.match(releaseSource, /route\.element=null;route\.src=null;route\.gain=null;route\.gainConnected=false;route\.stream=null;route\.track=null;route\.ctx=null;route\.speechAnalyser=null;route\.trackEnded=false;/);
  assert.match(releaseSource, /if\(k==='mic'&&p\?\.stopMeter\)\{p\.stopMeter\(\);p\.stopMeter=null\}/);
  assert.match(releaseSource, /if\(route\?\.speechAnalyser\)\{try\{route\.speechAnalyser\.disconnect\(\)\}catch\{\};route\.speechAnalyser=null\}/);
  assert.match(releaseSource, /audioRouteHistory\.push\(snapshot\);trimAudioList\(audioRouteHistory,12\);/);

  // Track event listeners are bound by attach/create (synthetic tracks attached directly work too).
  assert.match(attachSource, /t\.addEventListener\('mute',onTrackMute\);t\.addEventListener\('unmute',onTrackUnmute\);t\.addEventListener\('ended',onTrackEnded\);/);
  assert.match(attachSource, /if\(p\.tracks\?\.\[k\]===t&&audioRoutes\.get\(route\.id\)===route\)attach\(p,k,null\)/);
  const ontrack = app.slice(app.indexOf('recv.ontrack=e=>{'), app.indexOf('for(let k of slots){\n let tr=pc.addTransceiver'));
  assert.doesNotMatch(ontrack, /e\.track\.onended=/);
  assert.match(ontrack, /if\(p&&p\.ch===self\.ch&&slots\.includes\(k\)&&\(k==='mic'\|\|watching===id\)\)attach\(p,k,e\.track\);/);
  assert.match(app, /p\.tracks\[k\]=t;/);
  assert.match(app, /if\(t\.readyState==='ended'\)queueMicrotask\(\(\)=>\{if\(p\.tracks\?\.\[k\]===t&&audioRoutes\.get\(route\.id\)===route\)attach\(p,k,null\)\}\);/);

  // Member removal, connection reset and leaving all go through releaseAudioRoute.
  const remove = app.slice(app.indexOf('function removePerson(p){'), app.indexOf('function routeDiagnostics('));
  assert.match(remove, /for\(const k of slots\)releaseAudioRoute\(p,k,'member-left'\);/);
  assert.match(remove, /peers\.delete\(p\.id\);/);
  const closeMedia = app.slice(app.indexOf("function closeMedia(reason='connection-reset'){"), app.indexOf('function recover(){'));
  assert.match(closeMedia, /if\(p\.audioRoutes\?\.\[k\]\)releaseAudioRoute\(p,k,reason\);/);
  assert.match(closeMedia, /for\(const route of \[\.\.\.audioRoutes\.values\(\)\]\)\{const p=peers\.get\(route\.peerId\);if\(p\)releaseAudioRoute\(p,route\.kind,reason\)\}/);
  const leave = app.slice(app.indexOf('function leave(lost=false){'), app.indexOf("$('leave').onclick="));
  assert.match(leave, /closeMedia\('leave'\);/);
  assert.match(leave, /closeOutputAudio\('leave'\);/, 'the single output context is closed only after all routes are released and the room is left');
  assert.match(app, /async function closeOutputAudio\(reason='leave'\)\{/);
  assert.match(app, /closingOutput=true;outputCtx=null;/);
  assert.match(app, /try\{if\(ac\.state!=='closed'\)await ac\.close\(\)\}catch\{\}/);
  assert.match(app, /outputCloseCount\+\+;outputLastState='closed';/);
});

test('autoplay unlock, suspended output self-heal and onpause recovery are preserved', () => {
  assert.match(app, /function armAudioUnlock\(\)/);
  assert.match(app, /toast\('浏览器限制了自动播放，请点击“开启声音”。'\)/);
  assert.match(app, /addEventListener\('pointerdown',retry,\{capture:true,once:true\}\)/);
  assert.match(app, /addEventListener\('keydown',retry,\{capture:true,once:true\}\)/);
  assert.match(app, /\$\('unlock'\)\.onclick=unlockAudio;/);
  assert.match(app, /if\(name==='NotAllowedError'\)\{armAudioUnlock\(\);return false\}/);
  assert.match(app, /function checkOutputUnlockNeed\(reason='context'\)\{/);
  assert.match(app, /function resumeOutputContext\(reason='resume'\)\{/);
  assert.match(app, /error=>\{noteResumeError\(error,reason\);checkOutputUnlockNeed\(reason\);return false\}/);
  assert.match(app, /async function unlockAudio\(\)\{[\s\S]*?await resumeOutputContext\('unlock'\);/);
  assert.match(app, /const results=await Promise\.allSettled\(routes\.map\(r=>r\.element\?playRemoteAudio\(r\.element\):Promise\.resolve\(false\)\)\);/);
  // onpause recovery must work for an always-muted anchor (no a.muted early return).
  assert.match(attachSource, /a\.onpause=\(\)=>\{[^\n]*if\(!a\.isConnected\|\|!a\.srcObject\)return;setTimeout\(\(\)=>\{if\(a\.isConnected&&a\.srcObject&&a\.paused\)playRemoteAudio\(a\)\},250\)\};/);
  assert.doesNotMatch(attachSource, /if\(!a\.isConnected\|\|!a\.srcObject\|\|a\.muted\)return/);
  assert.match(app, /function maybeClearUnlock\(\)\{/);
  assert.match(app, /if\(state==='running'\)\{outputResumeError=null;restoreRemotePlayback\('context-running'\)\}/);
  assert.match(app, /if\(c&&c===ac&&c\.state!=='running'&&c\.state!=='closed'\)checkOutputUnlockNeed\('state-'\+state\);/);
  // Microphone start still resumes remote playback immediately and after 350/1200 ms.
  assert.match(app, /if\(k==='mic'&&t\)\{resumeRemotePlayback\(\);for\(const delay of \[350,1200\]\)setTimeout\(\(\)=>\{if\(room\)resumeRemotePlayback\(\)\},delay\)\}/);
  assert.match(app, /function resumeRemotePlayback\(\)\{return restoreRemotePlayback\('resume'\)\}/);
  assert.match(app, /for\(const route of audioRoutes\.values\(\)\)\{\n  const a=route\.element;\n  if\(a&&a\.isConnected&&a\.srcObject\)\{playRemoteAudio\(a\);attempted\+\+\}\n \}/);
});

test('output device selection, devicechange recovery and setSinkId fallback are unified on outputCtx', () => {
  assert.match(app, /navigator\.mediaDevices\?\.addEventListener\('devicechange',handleDeviceChange\);/);
  assert.match(app, /async function handleDeviceChange\(\)\{/);
  assert.match(app, /await recoverOutputAudio\('devicechange'\);/);
  assert.match(app, /async function recoverOutputAudio\(reason='manual'\)\{/);
  assert.match(app, /async function setOutputDevice\(sink,\{reason='select'\}=\{\}\)\{/);
  assert.match(app, /\$\('speakerSelect'\)\.onchange=\(\)=>chooseOutputDevice\(\$\('speakerSelect'\)\.value\);/);
  assert.match(app, /\$\('outDevice'\)\.onchange=\(\)=>chooseOutputDevice\(\$\('outDevice'\)\.value\);/);
  assert.match(app, /await setOutputDevice\(value,\{reason\}\);/);
  // Only the output AudioContext is re-sinked; anchors are never individually re-sinked.
  assert.match(sinkSource, /await ac\.setSinkId\(wanted\);/);
  assert.match(sinkSource, /const epoch=\+\+sinkEpoch;/);
  assert.match(sinkSource, /try\{await ac\.setSinkId\(''\);failure\.fallbackAttempted=true;failure\.fallbackSucceeded=true;/);
  assert.match(sinkSource, /\$\('outDevice'\)\.value='';if\(\$\('speakerSelect'\)\)\$\('speakerSelect'\)\.value='';/);
  assert.match(sinkSource, /toast\('所选扬声器不可用，已切回默认输出'\);/);
  assert.match(sinkSource, /pushOutputSinkError\(failure\);/);
  assert.match(sinkSource, /await resumeOutputContext\('sink-fallback'\);/);
  assert.match(sinkSource, /restoreRemotePlayback\('sink-fallback'\);/);
  assert.doesNotMatch(attachSource, /\.setSinkId\(/, 'remote audio elements are not per-element re-sinked');
  assert.doesNotMatch(releaseSource, /\.setSinkId\(/, 'remote audio elements are not per-element re-sinked');
  // Device removal while selected clears both selects, reports a sink error and toasts.
  assert.match(app, /const error=\{name:'NotFoundError',message:'所选扬声器已从系统断开',reason:'devicechange',sink:before,at:Date\.now\(\),fallbackAttempted:false\};/);
  assert.match(app, /toast\('所选扬声器已断开，已切回默认输出'\);/);
  // Diagnostics still expose distinguishable device failure.
  const device = classifyRemoteAudio({ sinkError: { name: 'NotFoundError' }, contextState: 'running', elementPaused: false, readyState: 4 });
  assert.equal(device.reason, 'device-failed');
});

test('input default is 100% with saved values preserved, and noise highpass is 65/20 Hz', () => {
  assert.match(html, /type="range" min="0" max="400" id="volume" step="1" value="100"/);
  assert.match(html, /<output id="volValue">100%<\/output>/);
  assert.match(app, /localStorage\.getItem\('siVolumeV2'\)/);
  assert.match(app, /Number\.isFinite\(savedInputVolume\)\?Math\.max\(0,Math\.min\(400,savedInputVolume\)\):100/);
  assert.match(app, /\$\('volume'\)\.value=tuning\.volume;/);
  assert.match(app, /\$\('defaults'\)\.onclick=\(\)=>\{\n \$\('volume'\)\.value=100;\$\('volume'\)\.oninput\(\);/);
  assert.match(app, /filter\.type='highpass';filter\.frequency\.value=\$\('noise'\)\.checked\?65:20;/);
  assert.match(app, /p\.filter\.frequency\.setTargetAtTime\(on\?65:20,ctx\.currentTime,\.02\);/);
  assert.doesNotMatch(app, /checked\?90:20/);
  assert.doesNotMatch(app, /setTargetAtTime\(on\?90:20/);
  assert.match(app, /const AUDIO_INPUT_DEFAULT=100,AUDIO_HIGHPASS=\{on:65,off:20\};/);
  // Volume and shared-sound controls keep their existing ranges/defaults.
  assert.match(html, /id="monitorVolume" type="range" min="0" max="200" value="100"/);
  assert.match(app, /const initialSoundLevel=Number\.isFinite\(savedSoundLevel\)\?Math\.max\(0,Math\.min\(200,savedSoundLevel\)\)\/100:1/);
  assert.match(app, /soundRange\.min=0;soundRange\.max=200;soundRange\.step=1;soundRange\.value=Math\.round\(initialSoundLevel\*100\)/);
  assert.match(app, /range\.min=0;range\.max=200;range\.value=p\.level\*100/);
});

test('audio worklet loads gate.js relative to the app script for sub-path deployments', () => {
  assert.doesNotMatch(app, /addModule\('\/gate\.js'\)/);
  assert.match(app, /const gateModuleURL=\(\(\)=>\{try\{return new URL\('gate\.js',document\.currentScript\?\.src\|\|location\.href\)\.href\}catch\{return 'gate\.js'\}\}\)\(\);/);
  assert.match(app, /await ensureGateModule\(ac\);/);
  assert.doesNotMatch(app, /moduleReady\?\?=ac\.audioWorklet\.addModule/);
  assert.equal(
    new URL('gate.js', 'https://wwryuyin.online/beta/audio-v17/app.js?v=20270101-diagnostics1').href,
    'https://wwryuyin.online/beta/audio-v17/gate.js',
  );
});

test('gate AudioWorklet module cache is bound to the current input AudioContext (leave/rejoin safe)', async () => {
  assert.match(app, /let moduleReady=null,gateModuleCtx=null,monitorPlayer,monitoring=0;/);
  assert.match(app, /function ensureGateModule\(ac\)\{/);
  assert.match(app, /if\(gateModuleCtx===ac&&moduleReady\)return moduleReady;/);
  assert.match(app, /await ensureGateModule\(ac\);\n    if\(ctx!==ac\|\|ac\.state==='closed'\)throw Error\('输入音频上下文已关闭'\);/);
  // closeInputAudio drops the cached module promise for the closed context before creating a new one on rejoin.
  const closeFn = app.slice(app.indexOf('function closeInputAudio(){'), app.indexOf('// Web audio v17:'));
  assert.match(closeFn, /ctx=null;\n if\(gateModuleCtx===ac\)\{gateModuleCtx=null;moduleReady=null\}/);

  const start = app.indexOf('let moduleReady=null,gateModuleCtx=null');
  const end = app.indexOf('const storedInputVolume=');
  assert.ok(start > 0 && end > start, 'gate module loader block is present');
  const gateContext = { gateModuleURL: '/beta/audio-v17/gate.js' };
  vm.createContext(gateContext);
  new vm.Script(
    `${app.slice(start, end)}\n;globalThis.__gate={ensureGateModule,state:()=>({ctx:gateModuleCtx,ready:moduleReady})};`,
  ).runInContext(gateContext);
  const { ensureGateModule, state } = gateContext.__gate;
  const calls = [];
  let resolveFirst;
  const ac1 = { audioWorklet: { addModule(url) { calls.push({ ac: 1, url }); return new Promise((resolve) => { resolveFirst = resolve; }); } } };
  const p1 = ensureGateModule(ac1);
  const p1b = ensureGateModule(ac1);
  assert.equal(p1b, p1, 'concurrent loads on the same context share one addModule promise');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/beta/audio-v17/gate.js');
  assert.equal(state().ctx, ac1);
  resolveFirst();
  await p1;

  // Rejoin creates a new input AudioContext: its module load must not reuse the old promise.
  let resolveSecond;
  const ac2 = { audioWorklet: { addModule(url) { calls.push({ ac: 2, url }); return new Promise((resolve) => { resolveSecond = resolve; }); } } };
  const p2 = ensureGateModule(ac2);
  assert.notEqual(p2, p1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].ac, 2);
  assert.equal(state().ctx, ac2);
  resolveSecond();
  await p2;

  // A rejected module load clears the cache so the same context (or a later one) retries.
  let fail = true;
  const ac3 = { audioWorklet: { addModule(url) { calls.push({ ac: 3, url }); return fail ? Promise.reject(new Error('boom')) : Promise.resolve(); } } };
  await assert.rejects(ensureGateModule(ac3), /boom/);
  assert.equal(state().ctx, null);
  assert.equal(state().ready, null);
  fail = false;
  await ensureGateModule(ac3);
  assert.equal(calls.filter((call) => call.ac === 3).length, 2);
});

test('cache-busted assets, v17 label, diagnostics UI and unlock styling are shipped', () => {
  assert.match(html, /app\.js\?v=20270101-diagnostics1/);
  assert.match(html, /performance\.js\?v=20270101-diagnostics1/);
  assert.match(html, /style\.css\?v=20270101-diagnostics1/);
  assert.match(html, /<p id="audioBeta"><b>网页音频诊断版 v17-diagnostics1<\/b> · web-v17-diagnostics1<\/p>/);
  assert.match(html, /<section id="audioDiag" class="adjust">/);
  assert.match(html, /<pre id="audioDiagText"/);
  assert.match(html, /id="audioDiagRefresh"/);
  assert.match(html, /id="audioDiagCopy"/);
  const prefsAt = html.indexOf('<section id="prefs"');
  const diagAt = html.indexOf('<section id="audioDiag"');
  const invitationAt = html.indexOf('<section id="invitation"');
  assert.ok(prefsAt > 0 && diagAt > prefsAt && diagAt < invitationAt, 'diagnostics panel is inside the settings modal');
  assert.match(css, /#unlock\{background:var\(--lime\)/);
  assert.match(css, /@keyframes unlock-pulse/);
  assert.match(css, /#audioDiagText\{/);
  assert.match(css, /#audioBeta\{/);
});
