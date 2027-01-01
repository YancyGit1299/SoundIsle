"use strict";
const $=id=>document.getElementById(id), el=(tag,cls,text)=>{let n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n};
const fixedClub=['wwryuyin.online','www.wwryuyin.online'].includes(location.hostname);
const shapes={
 mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 1 1-6 0z M5 10v2a7 7 0 0 0 14 0v-2M12 19v3',
 mute:'M3 3l18 18M9 5a3 3 0 0 1 6 0v6M9 9v3a3 3 0 0 0 5 2M5 10v2a7 7 0 0 0 12 5M19 13v-3M12 19v3',
 head:'M3 16v-4a9 9 0 0 1 18 0v4M3 14h4v7H5a2 2 0 0 1-2-2zM21 14h-4v7h2a2 2 0 0 0 2-2z',
 silent:'M3 16v-4a9 9 0 0 1 14-7M21 12v4M3 14h4v7H5a2 2 0 0 1-2-2zM17 14v7h2M2 2l20 20',
 game:'M6 6h12q3 0 4 10t-6-1H8q-7 9-6 1T6 6ZM6 10.5h4M8 8.5v4M15 11h.1M18 9h.1',
 user:'M8 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0M4 21v-2q0-5 8-5t8 5v2',
 sliders:'M3 7h3m4 0h11M3 17h11m4 0h3M6 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M14 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
 gear:'M9 4l1-2h4l1 2 2 1 3 .2 2 4-2 2v2l2 2-2 4-3-.2-2 1-1 2h-4l-1-2-2-1-3 .2-2-4 2-2v-2l-2-2 2-4L7 5zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
 edit:'M4 16L17 3l4 4L8 20l-5 1zM14 6l4 4',plus:'M12 4v16M4 12h16',enter:'M10 4h9v16h-9M3 12h12M10 7l5 5-5 5',
 shield:'M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6',shuffle:'M3 7h3c6 0 6 10 12 10h3M18 14l3 3-3 3M3 17h3q2 0 4-3M14 9q2-2 4-2h3M18 4l3 3-3 3',
 add:'M6 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0M3 21v-2q0-5 7-5t7 5v2M16 9h6M19 6v6',
 send:'M2 3l20 9-20 9 4-9zM6 12h16',panel:'M3 4h18v16H3zM15 4v16',
 end:'M2 13q10-9 20 0l-2 5-5-2v-3q-3-1-6 0v3l-5 2z',close:'M6 6l12 12M6 18L18 6',
 copy:'M8 8h13v13H8zM4 15H3V3h12v1',screen:'M3 4h18v14H3zM8 21h8M12 14V8M9 11l3-3 3 3',
 full:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',pip:'M3 4h18v16H3zM12 11h6v6h-6z',volume:'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q6 7 0 14'
};
function icon(k){let b=el('b');b.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+shapes[k]+'"/></svg>';return b.firstChild}
document.querySelectorAll('[data-icon]').forEach(b=>b.prepend(icon(b.dataset.icon)));
function avatar(i){
 let colors=['#b6f880','#b2a0ff','#ffac83','#89daff','#ffabd2','#ffdc76'],b=el('b');
 let ears=['M19 26V11L33 22H47L61 11V26','M24 26Q12 1 27 6L36 27M44 27L53 6Q68 1 56 26','M18 33Q6 14 28 18L40 23L53 18Q74 14 62 33','M13 37L6 20L30 26H50L74 20L67 37','M25 30Q16 8 32 12L40 23L48 12Q64 8 55 30','M18 32L16 10L32 21L40 8L48 21L64 10L62 32'];
 b.innerHTML='<svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="40" fill="'+colors[i]+'"/><path d="'+ears[i]+'" fill="#212032"/><rect x="14" y="21" width="52" height="43" rx="19" fill="#212032"/><rect x="20" y="28" width="40" height="27" rx="12" fill="#38374a"/><path d="M32 38v6m16-6v6" stroke="'+colors[i]+'" stroke-width="5" stroke-linecap="round"/><path d="M9 42Q8 14 40 14Q72 14 71 42" fill="none" stroke="#212032" stroke-width="3"/><path d="M11 38v12m58-12v12" stroke="#f7f7ff" stroke-width="8" stroke-linecap="round"/><path d="M68 50Q63 65 48 60" stroke="#fff" fill="none" stroke-width="3"/><rect x="41" y="57" width="11" height="6" rx="3" fill="#fff"/></svg>';
 return b.firstChild
}
const slots=['mic','screen','sound'],media=['inDevice','outDevice'];
let face=Number(localStorage.face)||0,ws,hello={},room=null,self,peers=new Map(),tracks={},deaf=false,held=false,gen=0,up,down,senders={},timer,ctx,test,notice,formKind,startTime,retry=null,failures=0,lan,watchdog;
const serial=()=>({avatar:face,name:$('nick').value.trim()||'玩家',ch:+$('channel').value});
const send=(t,fields={})=>{if(ws?.readyState===1)ws.send(JSON.stringify({t,...fields}))};
function toast(msg){clearTimeout(notice);$('toast').textContent=msg;$('toast').hidden=false;notice=setTimeout(()=>$('toast').hidden=true,3700)}
function showFace(){$('avatar').replaceChildren(avatar(face));let b=el('b');b.append(icon('shuffle'));$('avatar').append(b)}
$('avatar').onclick=()=>{face=(face+1)%6;localStorage.face=face;showFace()};showFace();
$('nick').value=localStorage.nick||'玩家'+Math.floor(1000+9000*Math.random());
$('nick').onchange=()=>localStorage.nick=$('nick').value;
const audio=()=>{ctx??=new AudioContext({latencyHint:'interactive'});ctx.resume().catch(()=>{});return ctx};
function closeInputAudio(){
 const ac=ctx;if(!ac)return;
 ctx=null;
 if(gateModuleCtx===ac){gateModuleCtx=null;moduleReady=null}
 try{if(ac.state!=='closed')ac.close().catch(()=>{})}catch{}
}
// Web audio v18 (schema 3 diagnostics): every remote voice/shared-sound route uses the same chain (audio behavior unchanged from v16/v17):
// MediaStreamAudioSourceNode(route.stream) -> per-route GainNode -> shared bus GainNode
// -> DynamicsCompressor limiter -> the single outputCtx (latencyHint:'interactive') -> one setSinkId.
// Real Chrome 159 outputs silence when a MediaStream <audio> element is routed through a
// media-element source node, so the signal path uses createMediaStreamSource. A muted <audio>
// anchor remains attached to the same stream only to drive Chrome's WebRTC decoder (volume 1,
// always muted, never used for volume/mute); it never emits audio directly.
// No MediaStream destination node and no second transcode/stream. Mute (deaf/shared mute/level 0)
// is written to the route GainNode target (0); anchors stay muted and a.muted is diagnostic only.
const AUDIO_TEST_TAG='web-v18-schema3',AUDIO_BETA_LABEL='网页音频诊断版 v18-schema3',AUDIO_CACHE_VERSION='20270101-schema3';
const AUDIO_BITRATES={mic:32000,sound:96000};
const AUDIO_INPUT_DEFAULT=100,AUDIO_HIGHPASS={on:65,off:20};
const OUTPUT_LATENCY_HINT='interactive';
// Resolve gate.js next to app.js so the beta can be served from a sub-path (e.g. /beta/audio-v18/).
const gateModuleURL=(()=>{try{return new URL('gate.js',document.currentScript?.src||location.href).href}catch{return 'gate.js'}})();
// <audio-diagnostics-pure>
// Pure helpers shared by the runtime routes and Node regression tests (no DOM/audio globals).
const AUDIO_REASON_TEXT={
 ok:'远端音频正常播放',
 idle:'当前没有远端音频',
 'autoplay-blocked':'自动播放被浏览器拦截，请点击“开启声音”',
 'track-ended':'远端音频轨道已结束',
 'track-missing':'远端音频轨道缺失',
 'play-failed':'远端音频 play() 失败',
 'output-closed':'输出音频上下文已关闭',
 'output-suspended':'输出音频上下文挂起，等待恢复或解锁',
 'output-interrupted':'输出音频上下文被系统中断',
 'device-failed':'输出设备失效，已回退默认输出',
 'user-deafened':'用户已关闭声音（deaf）',
 'share-muted':'共享声音已静音',
 'element-muted':'音频元素处于静音状态',
 'member-muted':'成员已静音麦克风',
 'track-muted':'远端轨道暂时静默（track muted）',
 paused:'远端音频锚点已暂停，WebRTC 解码已停止',
 loading:'远端音频正在加载',
 'chain-failed':'WebAudio 统一输出链路创建失败，已降级'
};
function muteStateFor(route,userDeaf,peer){
 const kind=route?.kind==='sound'?'sound':'mic';
 const level=Math.max(0,Math.min(2,Number(route?.level)||0));
 const deaf=!!userDeaf;
 const shareMuted=kind==='sound'&&!!(peer?.share?.soundMuted??route?.shareMuted);
 const memberMuted=kind==='mic'&&peer?.mic===false;
 const reasons=[];
 if(deaf)reasons.push('deaf');
 if(shareMuted)reasons.push('share-muted');
 if(memberMuted)reasons.push('member-muted');
 const muted=deaf||shareMuted;
 return {muted,targetGain:muted?0:level,level,deaf,userMuted:deaf,userDeafened:deaf,shareMuted,memberMuted,reasons,muteReason:reasons.join('+')}
}
function classifyRemoteAudio(state){
 const s=state||{},reasons=[];
 if(s.trackEnded)reasons.push('track-ended');
 else if(s.trackMissing)reasons.push('track-missing');
 if(!s.trackEnded&&(s.playErrorName==='NotAllowedError'||s.playBlocked||(s.unlockRequired&&s.contextState==='suspended')))reasons.push('autoplay-blocked');
 else if(!s.trackEnded&&s.playErrorName)reasons.push('play-failed');
 if(!s.trackEnded){
  if(s.contextState==='closed')reasons.push('output-closed');
  else if(s.contextState==='suspended')reasons.push('output-suspended');
  else if(s.contextState==='interrupted')reasons.push('output-interrupted');
 }
 if(!s.trackEnded&&s.sinkError)reasons.push('device-failed');
 if(s.userDeafened)reasons.push('user-deafened');
 if(s.shareMuted)reasons.push('share-muted');
 if(!s.userDeafened&&!s.shareMuted&&s.elementMuted)reasons.push('element-muted');
 if(s.memberMuted)reasons.push('member-muted');
 if(!s.trackEnded&&s.trackMuted)reasons.push('track-muted');
 if(!s.trackEnded&&s.chainFailed)reasons.push('chain-failed');
 if(!s.trackEnded&&s.elementPaused)reasons.push('paused');
 if(!s.trackEnded&&s.readyState!=null&&s.readyState<2)reasons.push('loading');
 if(!reasons.length)reasons.push('ok');
 const reason=reasons[0];
 return {reasons,reason,conclusion:AUDIO_REASON_TEXT[reason]||AUDIO_REASON_TEXT['play-failed']}
}
const AUDIO_REASON_PRIORITY=['track-ended','track-missing','autoplay-blocked','play-failed','output-closed','output-suspended','output-interrupted','device-failed','user-deafened','share-muted','element-muted','member-muted','track-muted','chain-failed','paused','loading','ok'];
function summarizeRemoteAudio(routes){
 const list=Array.isArray(routes)?routes:[];
 if(!list.length)return {reason:'idle',reasons:['idle'],conclusion:AUDIO_REASON_TEXT.idle,counts:{},text:AUDIO_REASON_TEXT.idle};
 const counts={},all=[];
 for(const route of list)for(const reason of route.reasons||[route.reason||'ok'])if(!counts[reason]){counts[reason]=1;all.push(reason)}else counts[reason]++;
 const reason=AUDIO_REASON_PRIORITY.find(r=>all.includes(r))||all[0]||'ok';
 const text=AUDIO_REASON_TEXT[reason]||AUDIO_REASON_TEXT['play-failed'];
 return {reason,reasons:all,counts,conclusion:text,text}
}
function sharedAudioLimitation(remoteStereo,attemptError){
 if(remoteStereo)return '远端应答 SDP 已协商 stereo=1；远端路径不引入单声道节点，共享声音按立体声解码。';
 const extra=attemptError?'；浏览器 setCodecPreferences 尝试 stereo=1 被拒绝（'+attemptError+'）':'；服务端应答 SDP 未包含 stereo=1（可能服务端未启用立体声）';
 return '当前 SDP 未协商 Opus stereo=1（服务端/浏览器应答未启用立体声）'+extra+'。网页端保留立体声信号路径，不改 SFU/协议；需服务端在 SDP 中支持 stereo=1 才能让 Chrome 发送真正立体声 Opus。';
}
function parseOpusSdp(sdp){
 const lines=String(sdp||'').split(/\r?\n/);let inAudio=false;const audioLines=[];
 for(const line of lines){
  if(line.startsWith('m='))inAudio=line.startsWith('m=audio');
  if(inAudio)audioLines.push(line);
 }
 const map=audioLines.map(l=>/^a=rtpmap:(\d+)\s+opus\/48000\/(\d+)/i.exec(l)).find(Boolean);
 const payloadType=map?map[1]:null;
 const channels=map?Number(map[2]):null;
 let fmtp='';
 if(payloadType)for(const l of audioLines){const m=new RegExp('^a=fmtp:'+payloadType+'\\s+(.*)$','i').exec(l);if(m){fmtp=m[1].trim();break}}
 return {audioLines,payloadType,channels:channels??null,fmtp,stereo:/(?:^|;)\s*stereo=1(?:\s*;|$)/i.test(fmtp),spropStereo:/(?:^|;)\s*sprop-stereo=1(?:\s*;|$)/i.test(fmtp),hasAudio:audioLines.length>0}
}
// Final master safety stage after the DynamicsCompressor: transparent (y=x) up to ±0.70,
// then a C1-continuous tanh soft knee whose asymptote is ±0.98. WaveShaper clamps inputs
// outside ±1 to the curve endpoints, whose value is ~0.9213 (< 0.98).
const AUDIO_GUARD_KNEE=0.7,AUDIO_GUARD_CEILING=0.98,AUDIO_GUARD_OVERSAMPLE='2x',AUDIO_GUARD_CURVE_SIZE=8193;
function audioGuardSample(x,knee=AUDIO_GUARD_KNEE,ceiling=AUDIO_GUARD_CEILING){
 const a=Math.abs(x);
 if(a<=knee)return x;
 const span=ceiling-knee,y=knee+span*Math.tanh((a-knee)/span);
 return x<0?-y:y
}
function createAudioGuardCurve(length=AUDIO_GUARD_CURVE_SIZE){
 const curve=new Float32Array(length);
 if(length===1){curve[0]=0;return curve}
 for(let i=0;i<length;i++)curve[i]=audioGuardSample(-1+2*i/(length-1));
 return curve
}
// </audio-diagnostics-pure>
let outputCtx=null,audioBus=null,audioLimiter=null,audioOutputGuard=null,outputClosed=false,outputError=null;
let outputCreateCount=0,outputCloseCount=0,outputResumeAttempts=0,outputResumeFailures=0,outputResumeError=null,outputLastState='',outputStateEvents=[];
let outputSinkRequested='',outputSinkApplied='',outputSinkError=null,outputSinkErrors=[],outputSinkEvents=[],sinkEpoch=0,closingOutput=false;
let unlockRequired=false,audioDeviceChanges=0,audioLastDeviceChangeAt=0,audioOutputs=[];
let sourcesCreated=0,sourcesReleased=0,elementsCreated=0,elementsReleased=0,routesCreated=0,routesReleased=0,routesReplaced=0,soundLimitCalls=0;
const audioGains=new WeakMap(),audioRoutes=new Map(),audioRouteByElement=new WeakMap(),audioRouteHistory=[];
const audioNegotiation={attempt:null,local:null,remote:null,stats:null,capabilities:[],trackChannels:null,updatedAt:0,limitation:''};
// v18 schema 3 diagnostics state (read-only observers; never part of the audio path).
const elementTransitionState={pause:0,resume:0,firstPauseAt:null,firstResumeAt:null,lastAbnormalAt:null,lastAbnormalReason:''};
let diagPrevSample=null,diagSampleSeq=0,diagBuildChain=Promise.resolve();
function outputStateName(){return outputCtx?outputCtx.state:(outputClosed?'closed':'none')}
function audioSinkSupported(){return !!((outputCtx&&typeof outputCtx.setSinkId==='function')||(typeof AudioContext!=='undefined'&&typeof AudioContext.prototype.setSinkId==='function'))}
function audioMuteState(route){return muteStateFor(route,deaf,peers.get(route.peerId))}
function noteResumeError(error,reason){
 outputResumeFailures++;
 outputResumeError={name:error?.name||'Error',message:error?.message||String(error),at:Date.now(),reason};
}
function checkOutputUnlockNeed(reason='context'){
 const ac=outputCtx;
 if(!ac||ac.state==='running'||ac.state==='closed')return false;
 if(![...audioRoutes.values()].some(r=>audioMuteState(r).targetGain>0))return false;
 armAudioUnlock();return true;
}
function resumeOutputContext(reason='resume'){
 const ac=outputCtx;if(!ac||ac.state==='closed')return Promise.resolve(false);
 outputResumeAttempts++;
 let pending;try{pending=ac.resume()}catch(error){noteResumeError(error,reason);checkOutputUnlockNeed(reason);return Promise.resolve(false)}
 return Promise.resolve(pending).then(()=>{
  if(ac.state==='running'){outputResumeError=null;return true}
  checkOutputUnlockNeed(reason);return false
 },error=>{noteResumeError(error,reason);checkOutputUnlockNeed(reason);return false});
}
let unlockCheckTimer=null;
function scheduleOutputUnlockCheck(reason='context',delay=360){
 clearTimeout(unlockCheckTimer);
 unlockCheckTimer=setTimeout(()=>{unlockCheckTimer=null;checkOutputUnlockNeed(reason)},delay);
}
function trimAudioList(list,max){while(list.length>max)list.shift()}
function pushOutputSinkEvent(event){outputSinkEvents.push({at:Date.now(),...event});trimAudioList(outputSinkEvents,30)}
function pushOutputSinkError(error){outputSinkErrors.push({...error});trimAudioList(outputSinkErrors,20)}
function ensureOutputAudio(){
 if(outputCtx&&outputCtx.state!=='closed'){
  if(outputCtx.state!=='running')resumeOutputContext('existing-context');
  return outputCtx
 }
 let ac=null;
 try{ac=new AudioContext({latencyHint:OUTPUT_LATENCY_HINT})}
 catch(error){outputError={name:error?.name||'Error',message:error?.message||String(error),at:Date.now()};console.warn('无法创建输出 AudioContext',error);return null}
 outputCtx=ac;outputClosed=false;outputError=null;outputCreateCount++;
 outputResumeError=null;
 outputSinkRequested=$('outDevice')?.value||'';outputSinkApplied='';outputSinkError=null;
 audioBus=ac.createGain();audioBus.gain.value=1;
 audioLimiter=ac.createDynamicsCompressor();
 audioLimiter.threshold.value=-6;audioLimiter.knee.value=6;audioLimiter.ratio.value=12;audioLimiter.attack.value=.002;audioLimiter.release.value=.18;
 audioOutputGuard=ac.createWaveShaper();
 audioOutputGuard.curve=createAudioGuardCurve();
 audioOutputGuard.oversample=AUDIO_GUARD_OVERSAMPLE;
 audioBus.connect(audioLimiter);audioLimiter.connect(audioOutputGuard);audioOutputGuard.connect(ac.destination);
 ac.onstatechange=handleOutputContextState;
 outputLastState=ac.state;outputStateEvents.push({state:ac.state,at:Date.now()});trimAudioList(outputStateEvents,30);
 resumeOutputContext('context-create');
 applyOutputSink({reason:'context-create',requested:outputSinkRequested}).catch(()=>{});
 scheduleDiagnostics();
 return ac
}
function handleOutputContextState(){
 const ac=outputCtx;if(!ac)return;
 const state=ac.state,now=Date.now();
 if(state!==outputLastState){outputLastState=state;outputStateEvents.push({state,at:now});trimAudioList(outputStateEvents,30)}
 if(state==='running'){outputResumeError=null;restoreRemotePlayback('context-running')}
 else if(state==='suspended'||state==='interrupted'){
  resumeOutputContext('state-'+state);
  setTimeout(()=>{
   const c=outputCtx;
   if(c&&c===ac&&c.state!=='running'&&c.state!=='closed')checkOutputUnlockNeed('state-'+state);
  },220);
 }else if(state==='closed'){
  outputCtx=null;audioBus=audioLimiter=audioOutputGuard=null;outputClosed=true;
  if(!closingOutput&&room&&audioRoutes.size)setTimeout(()=>{
   if(!outputCtx&&room)for(const r of [...audioRoutes.values()]){const p=peers.get(r.peerId);if(p&&p.tracks[r.kind])attach(p,r.kind,p.tracks[r.kind])}
  },0);
 }
 scheduleDiagnostics();
}
async function applyOutputSink({reason='manual',requested}={}){
 const ac=outputCtx;
 if(!ac||ac.state==='closed'){scheduleDiagnostics();return false}
 const wanted=typeof requested==='string'?requested:($('outDevice')?.value||'');
 const epoch=++sinkEpoch;
 if(typeof ac.setSinkId!=='function'){
  if(wanted){
   const error={name:'NotSupportedError',message:'此浏览器不支持选择输出设备',reason,sink:wanted,at:Date.now(),fallbackAttempted:false};
   outputSinkError=error;pushOutputSinkError(error);pushOutputSinkEvent({reason,requested:wanted,ok:false,errorName:error.name});
   outputSinkRequested='';outputSinkApplied='';$('outDevice').value='';if($('speakerSelect'))$('speakerSelect').value='';
   toast('此浏览器仅支持默认输出，已切回默认输出');scheduleDiagnostics();return false
  }
  outputSinkRequested='';outputSinkApplied='';pushOutputSinkEvent({reason,requested:'',ok:true,errorName:''});scheduleDiagnostics();return true
 }
 if(wanted===''&&reason==='context-create'){outputSinkRequested='';outputSinkApplied='';pushOutputSinkEvent({reason,requested:'',ok:true,errorName:''});return true}
 try{
  await ac.setSinkId(wanted);
  if(epoch!==sinkEpoch||outputCtx!==ac||ac.state==='closed')return false;
  outputSinkRequested=wanted;outputSinkApplied=wanted;
  if(reason==='select'||wanted)outputSinkError=null;
  pushOutputSinkEvent({reason,requested:wanted,ok:true,errorName:''});
  await resumeOutputContext('sink-'+reason);
  restoreRemotePlayback('sink-'+reason);
  scheduleDiagnostics();return true
 }catch(error){
  if(epoch!==sinkEpoch||outputCtx!==ac)return false;
  const failure={name:error?.name||'Error',message:error?.message||String(error),reason,sink:wanted,at:Date.now(),fallbackAttempted:false,fallbackSucceeded:false,fallbackError:null};
  pushOutputSinkEvent({reason,requested:wanted,ok:false,errorName:failure.name});
  if(wanted){
   try{await ac.setSinkId('');failure.fallbackAttempted=true;failure.fallbackSucceeded=true;pushOutputSinkEvent({reason:reason+'-fallback',requested:'',ok:true,errorName:''})}
   catch(fallbackError){failure.fallbackAttempted=true;failure.fallbackError={name:fallbackError?.name||'Error',message:fallbackError?.message||String(fallbackError)};pushOutputSinkEvent({reason:reason+'-fallback',requested:'',ok:false,errorName:failure.fallbackError.name})}
   outputSinkRequested='';outputSinkApplied=failure.fallbackSucceeded?'':outputSinkApplied;
   $('outDevice').value='';if($('speakerSelect'))$('speakerSelect').value='';
   if(outputCtx===ac&&epoch===sinkEpoch)outputSinkError=failure;
   pushOutputSinkError(failure);
   toast('所选扬声器不可用，已切回默认输出');
  }else{
   outputSinkRequested='';outputSinkError=failure;pushOutputSinkError(failure);
   toast('切换输出设备失败，请检查默认输出设备');
  }
  await resumeOutputContext('sink-fallback');
  restoreRemotePlayback('sink-fallback');
  scheduleDiagnostics();return false
 }
}
async function setOutputDevice(sink,{reason='select'}={}){
 sink=typeof sink==='string'?sink:'';
 if(sink&&!audioSinkSupported()){
  const error={name:'NotSupportedError',message:'此浏览器不支持选择输出设备',reason,sink,at:Date.now(),fallbackAttempted:false};
  outputSinkError=error;pushOutputSinkError(error);pushOutputSinkEvent({reason,requested:sink,ok:false,errorName:error.name});
  $('outDevice').value='';if($('speakerSelect'))$('speakerSelect').value='';
  toast('此浏览器仅支持默认输出，已切回默认输出');scheduleDiagnostics();return false
 }
 $('outDevice').value=sink;if($('speakerSelect'))$('speakerSelect').value=sink;
 if(!outputCtx||outputCtx.state==='closed'){outputSinkRequested=sink;scheduleDiagnostics();return true}
 return applyOutputSink({reason,requested:sink})
}
async function recoverOutputAudio(reason='manual'){
 const sink=$('outDevice')?.value||'';
 if(!outputCtx||outputCtx.state==='closed'){
  if(room&&audioRoutes.size)for(const r of [...audioRoutes.values()]){const p=peers.get(r.peerId);if(p&&p.tracks[r.kind])attach(p,r.kind,p.tracks[r.kind])}
  scheduleDiagnostics();return false
 }
 await resumeOutputContext('recover-'+reason);
 const ac=outputCtx;if(!ac||ac.state==='closed'){scheduleDiagnostics();return false}
 let ok=false;
 if(typeof ac.setSinkId==='function')ok=await applyOutputSink({reason,requested:sink});
 else if(sink)ok=await setOutputDevice('',{reason});
 else{outputSinkRequested='';outputSinkApplied='';ok=true}
 restoreRemotePlayback('recover-'+reason);
 checkOutputUnlockNeed('recover-'+reason);
 scheduleDiagnostics();return ok
}
async function handleDeviceChange(){
 audioDeviceChanges++;audioLastDeviceChangeAt=Date.now();
 const before=$('outDevice')?.value||'';
 await devices().catch(()=>{});
 const after=$('outDevice')?.value||'';
 if(before&&after!==before){
  const error={name:'NotFoundError',message:'所选扬声器已从系统断开',reason:'devicechange',sink:before,at:Date.now(),fallbackAttempted:false};
  outputSinkError=error;pushOutputSinkError(error);pushOutputSinkEvent({reason:'devicechange',requested:before,ok:false,errorName:error.name});
  outputSinkRequested='';outputSinkApplied='';
  $('outDevice').value='';if($('speakerSelect'))$('speakerSelect').value='';
  toast('所选扬声器已断开，已切回默认输出');
 }
 await recoverOutputAudio('devicechange');
 scheduleDiagnostics();
}
async function closeOutputAudio(reason='leave'){
 const ac=outputCtx;if(!ac){outputClosed=true;return}
 closingOutput=true;outputCtx=null;outputClosed=true;outputCloseCount++;outputLastState='closed';
 outputStateEvents.push({state:'closed',at:Date.now()});trimAudioList(outputStateEvents,30);
 try{ac.onstatechange=null}catch{}
 try{audioBus?.disconnect();audioLimiter?.disconnect();audioOutputGuard?.disconnect()}catch{}
 audioBus=audioLimiter=audioOutputGuard=null;
 try{if(ac.state!=='closed')await ac.close()}catch{}
 closingOutput=false;
 outputSinkRequested=$('outDevice')?.value||'';outputSinkApplied='';
 scheduleDiagnostics();
}
function routeGainTarget(route){const st=audioMuteState(route);route.muted=st.muted;route.targetGain=st.targetGain;route.muteReason=st.muteReason;return st}
function applyRouteGain(route,{immediate=false}={}){
 if(!route)return;
 const st=routeGainTarget(route),a=route.element,state=audioGains.get(a);
 if(a){a.muted=true;a.volume=1}
 if(state&&state.gain){
  const g=state.gain.gain,now=state.ctx?.currentTime??outputCtx?.currentTime??0;
  try{g.cancelScheduledValues(now);g.setTargetAtTime(st.targetGain,now,immediate?.005:.015)}catch{g.value=st.targetGain}
 }
 if(st.targetGain>0)scheduleOutputUnlockCheck('gain');
 scheduleDiagnostics();
}
function ensureBoostedAudio(a,route=audioRouteByElement.get(a)){
 const known=audioGains.get(a);if(known)return known;
 if(!a||!route)return null;
 let ac=null;try{ac=ensureOutputAudio()}catch(error){outputError={name:error?.name||'Error',message:error?.message||String(error),at:Date.now()};ac=null}
 if(!ac)return null;
 try{
  if(!route.stream)throw Error('远端音频流不可用');
  const src=ac.createMediaStreamSource(route.stream),gain=ac.createGain();
  src.connect(gain).connect(audioBus);
  const state={src,gain,route,ctx:ac};
  audioGains.set(a,state);sourcesCreated++;
  a.volume=1;route.src=src;route.gain=gain;route.gainConnected=true;route.ctx=ac;
  return state
 }catch(error){
  route.chainFailed=true;route.chainError={name:error?.name||'Error',message:error?.message||String(error),at:Date.now()};
  console.warn('远端音频统一链路创建失败（锚点保持静音，不做二次转流）',error);
  return null
 }
}
function setAudioGain(a,value,{shareMuted}={}){
 const route=audioRouteByElement.get(a);if(!route)return;
 const wanted=Math.max(0,Math.min(2,Number(value)||0));
 route.level=wanted;
 if(shareMuted!==undefined)route.shareMuted=!!shareMuted;
 applyRouteGain(route);
}
// Local-only fallback level meter (browsers without AudioWorklet). It taps the
// already-running input GainNode instead of attaching a second MediaStream
// source to the outgoing destination track.
function meterNode(node,on){
 const a=node.context.createAnalyser();
 a.fftSize=512;node.connect(a);let bytes=new Uint8Array(a.fftSize),count=0;
 const id=setInterval(()=>{a.getByteTimeDomainData(bytes);let max=0;for(let x of bytes)max=Math.max(max,Math.abs(x-128));count=Math.max(count-1,Math.min(30,Math.ceil(max*.72)));on(count)},80);
 return ()=>{clearInterval(id);a.disconnect();on(0)}
}
async function devices(){
 let ds=await navigator.mediaDevices?.enumerateDevices()||[];
 audioOutputs=ds.filter(d=>d.kind==='audiooutput').map(d=>({deviceId:d.deviceId,label:d.label||''}));
 scheduleDiagnostics();
 ['audioinput','audiooutput'].forEach((kind,i)=>{
 for(let key of [[media[0],'micSelect'],[media[1],'speakerSelect']][i]){
 let s=$(key),v=s.value;s.replaceChildren(new Option(['默认麦克风','默认扬声器'][i],''));
 ds.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=='default').forEach((d,j)=>s.add(new Option(d.label||'设备 '+(j+1),d.deviceId)));
 s.value=v;if(s.selectedIndex<0)s.selectedIndex=0;
 }})
}
devices().catch(()=>{});navigator.mediaDevices?.addEventListener('devicechange',handleDeviceChange);
for(let i=0;i<30;i++)$('meter').append(el('span'));
const processors=new Map();
let moduleReady=null,gateModuleCtx=null,monitorPlayer,monitoring=0;
// AudioWorklet modules are registered per AudioContext. Bind the gate module promise to the
// input context so leave -> rejoin (new input context) reloads gate.js instead of reusing a
// stale addModule() Promise from a closed context. Concurrent callers on the same context share
// one load; a rejected load clears the cache so the same context can retry.
function ensureGateModule(ac){
 if(!ac?.audioWorklet)return Promise.resolve(false);
 if(gateModuleCtx===ac&&moduleReady)return moduleReady;
 let pending;
 try{pending=ac.audioWorklet.addModule(gateModuleURL)}catch(error){gateModuleCtx=null;moduleReady=null;return Promise.reject(error)}
 gateModuleCtx=ac;
 const task=Promise.resolve(pending).catch(error=>{
  if(gateModuleCtx===ac&&moduleReady===task){gateModuleCtx=null;moduleReady=null}
  throw error
 });
 moduleReady=task;
 return task
}
const storedInputVolume=localStorage.getItem('siVolumeV2'),savedInputVolume=storedInputVolume===null?NaN:Number(storedInputVolume);
const tuning={volume:Number.isFinite(savedInputVolume)?Math.max(0,Math.min(400,savedInputVolume)):100,threshold:Number(localStorage.getItem('siGate')??-48)};
$('noise').checked=$('homeNoise').checked=localStorage.siNoise!=='0';
function readout({db=-90,open=false}={}){
 if(document.hidden||(room&&!$('modal').open))return;
 const n=Math.max(0,Math.min(30,Math.round((db+65)/2)));
 for(let id of ['meter','settingsMeter'])Array.from($(id).children).forEach((b,i)=>{
  b.classList.toggle('lit',i<n);
  b.classList.toggle('cut',tuning.threshold>-65&&i===Math.floor((tuning.threshold+65)/2))
 });
 const label=db<=-89?'无输入':db+' dB · '+(open?'通过':'低于阈值');
 $('micStatus').textContent=label;
 if(test)$('testHint').textContent='通话 · '+label
}
for(let i=0;i<30;i++)$('settingsMeter').append(el('span'));
function syncTuning(){
 $('volValue').textContent=tuning.volume+'%';
 $('gateValue').textContent=tuning.threshold<=-65?'关闭':tuning.threshold+' dB';
 for(let p of processors.values()){
  if(p.gate)p.gate.port.postMessage(tuning);
  else p.gain.gain.setTargetAtTime(tuning.volume/100,ctx.currentTime,.01)
 }
 if(!processors.size)readout()
}
$('volume').value=tuning.volume;
$('sensitivity').value=tuning.threshold;
$('volume').oninput=()=>{localStorage.siVolumeV2=tuning.volume=+$('volume').value;syncTuning()};
$('sensitivity').oninput=()=>{localStorage.siGate=tuning.threshold=+$('sensitivity').value;syncTuning()};
$('defaults').onclick=()=>{
 $('volume').value=100;$('volume').oninput();
 $('sensitivity').value=-48;$('sensitivity').oninput()
};
syncTuning();
function stopInput(track){
 if(!track)return;
 const p=processors.get(track);
 if(p){
  processors.delete(track);
  p.raw.onended=null;p.raw.stop();
  if(p.gate){p.gate.port.onmessage=null;p.gate.port.close()}
  if(p.stop)p.stop();
  for(const node of p.nodes)node.disconnect();
  if(!processors.size)readout()
 }
 track.onended=null;track.stop()
}
async function getTrack(){
 if(!navigator.mediaDevices)throw new Error('请使用 HTTPS 或本机应用打开。');
 const ac=audio(),id=$('inDevice').value;
 await ac.resume();
 const options={echoCancellation:true,noiseSuppression:$('noise').checked,autoGainControl:false,channelCount:1};
 if(id)options.deviceId={exact:id};
 const stream=await navigator.mediaDevices.getUserMedia({audio:options});
 const raw=stream.getAudioTracks()[0];
 try{
  devices().catch(()=>{});
  const src=ac.createMediaStreamSource(stream),filter=ac.createBiquadFilter(),dst=ac.createMediaStreamDestination();
  filter.type='highpass';filter.frequency.value=$('noise').checked?65:20;
  dst.channelCount=1;src.connect(filter);
  const track=dst.stream.getAudioTracks()[0],p={raw,src,filter,nodes:[src,filter,dst]};
  if(ac.audioWorklet){
    await ensureGateModule(ac);
    if(ctx!==ac||ac.state==='closed')throw Error('输入音频上下文已关闭');
    p.gate=new AudioWorkletNode(ac,'speech-gate',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1,channelCountMode:'explicit'});
    p.nodes.push(p.gate);
    p.gate.port.onmessage=e=>{if(processors.has(track))readout(e.data)};
    p.gate.port.postMessage(tuning);
    filter.connect(p.gate).connect(dst)
  }else{
    p.gain=ac.createGain();p.gain.gain.value=tuning.volume/100;
    p.nodes.push(p.gain);filter.connect(p.gain).connect(dst);
    p.stop=meterNode(p.gain,n=>readout({db:2*n-65,open:true}));
    $('sensitivity').disabled=true;toast('浏览器不支持说话阈值，已保留音量调节。')
  }
  processors.set(track,p);
  raw.onended=()=>{if(processors.has(track)){const fn=track.onended;stopInput(track);fn?.call(track)}};
  return track
 }catch(e){raw.stop();throw e}
}
async function setNoise(on){
 $('noise').checked=$('homeNoise').checked=on;localStorage.siNoise=on?'1':'0';
 for(const p of processors.values()){
  p.filter.frequency.setTargetAtTime(on?65:20,ctx.currentTime,.02);
  try{await p.raw.applyConstraints({noiseSuppression:on,echoCancellation:true,autoGainControl:false})}
  catch{toast('设备未支持实时切换降噪，请重新开麦。')}
 }
}
let replay=null;
function disconnectPreview(route){
 if(!route)return;
 if(route.a){route.a.pause();route.a.srcObject=null}
 if(route.dest)route.dest.stream.getTracks().forEach(t=>t.stop());
 if(route.src&&route.amp)try{route.src.disconnect(route.amp)}catch{}
 for(const node of route.nodes||[])node.disconnect();
 clearInterval(route.timer)
}
async function routeOutput(route,node){
 const ac=audio(),sink=$('outDevice').value;
 await ac.resume();
 if(sink&&typeof ac.setSinkId!=='function'){
  const a=new Audio();route.a=a;route.dest=ac.createMediaStreamDestination();
  if(!a.setSinkId)throw Error('此浏览器仅支持默认输出设备');
  await a.setSinkId(sink);a.srcObject=route.dest.stream;node.connect(route.dest);
  await a.play();
 }else{
  if(ac.setSinkId&&ac.sinkId!==sink)await ac.setSinkId(sink);
  node.connect(ac.destination)
 }
}
function stopMonitor(){
 monitoring++;$('listen').checked=false;
 disconnectPreview(monitorPlayer);monitorPlayer=null;
 $('monitorControl').hidden=true;$('monitorValue').textContent='';
 $('monitorBar').value=0;
}
function updateMonitorVolume(){
 const n=+$('monitorVolume').value;
 $('monitorPercent').textContent=n+'%';
 if(monitorPlayer)monitorPlayer.amp.gain.setTargetAtTime(n/100,ctx.currentTime,.015)
}
$('monitorVolume').oninput=updateMonitorVolume;
function createRoute(src,vol){
 const ac=audio(),amp=ac.createGain(),clarity=ac.createBiquadFilter(),limiter=ac.createDynamicsCompressor(),level=ac.createAnalyser();
 level.fftSize=1024;clarity.type='highshelf';clarity.frequency.value=2400;clarity.gain.value=3;
 limiter.threshold.value=-18;limiter.ratio.value=3;limiter.knee.value=12;limiter.attack.value=.003;limiter.release.value=.16;
 amp.gain.value=vol;src.connect(amp).connect(clarity).connect(limiter).connect(level);
 return {src,amp,level,nodes:[amp,clarity,limiter,level]}
}
async function startMonitor(){
 if(!test){stopMonitor();return}
 stopReplay();
 const guard=++monitoring,ac=audio(),p=processors.get(test.track);
 const r=monitorPlayer=createRoute(p.src,+$('monitorVolume').value/100);
 $('monitorControl').hidden=false;
 $('monitorValue').textContent='连接耳机…';
 updateMonitorVolume();
 try{
  await routeOutput(r,r.level);
  if(guard!==monitoring){disconnectPreview(r);return}
  const f=new Float32Array(r.level.fftSize);
  let last=0;
  r.timer=setInterval(()=>{
   r.level.getFloatTimeDomainData(f);let peak=0;
   for(let v of f)peak=Math.max(peak,Math.abs(v));
   last=Math.max(peak,last*.76);
   $('monitorBar').value=Math.max(0,Math.min(1,(20*Math.log10(last+1e-6)+70)/70));
   $('monitorValue').textContent=ac.state!=='running'?'播放暂停':r.amp.gain.value<.001?'耳返已静音':last<.00045?'等待说话':'输出 '+Math.round(20*Math.log10(last))+' dB'
  },90)
 }catch(e){disconnectPreview(r);if(guard===monitoring){stopMonitor();toast('耳返未连接，请检查耳机或选择默认扬声器。')}}
}
function stopReplay(){
 const r=replay;replay=null;
 if(r){
  clearTimeout(r.timeout);
  if(r.rec?.state==='recording'){r.rec.onstop=null;r.rec.stop()}
  if(r.source){r.source.onended=null;try{r.source.stop()}catch{}}
  disconnectPreview(r.route)
 }
 $('playback').textContent='录 3 秒回放';$('listen').disabled=false;
}
$('playback').onclick=async()=>{
 if(replay)return stopReplay();
 if(!test)return;
 stopMonitor();
 const ac=audio(),r=replay={};$('listen').disabled=true;
 try{
  const raw=processors.get(test.track).raw;
  r.rec=new MediaRecorder(new MediaStream([raw]));
  const chunks=[];
  r.rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
  r.rec.onstop=async()=>{
   if(replay!==r)return;
   try{
    const buffer=await ac.decodeAudioData(await new Blob(chunks,{type:r.rec.mimeType}).arrayBuffer());
    if(replay!==r)return;
    r.source=ac.createBufferSource();r.source.buffer=buffer;
    const route=r.route=createRoute(r.source,.75);
    await routeOutput(route,route.level);
    if(replay!==r){disconnectPreview(route);return}
    $('playback').textContent='停止回放';
    r.source.onended=()=>{if(replay===r)stopReplay()};r.source.start();
   }catch{if(replay===r){stopReplay();toast('录音回放失败，请检查输出设备。')}}
  };
  $('playback').textContent='录音中 · 取消';r.rec.start();
  r.timeout=setTimeout(()=>{if(replay===r&&r.rec.state==='recording')r.rec.stop()},3000)
 }catch{stopReplay();toast('此浏览器暂不支持录音回放。')}
};
function stopTest(){
 stopReplay();stopMonitor();
 if(test){stopInput(test.track);test=null}
 $('testMic').textContent='测试麦克风';$('testHint').textContent='未开始检测';$('testMic').className='';
 $('monitorLine').hidden=true
}
$('listen').onchange=()=>{if($('listen').checked)startMonitor();else stopMonitor()};
function errorText(e){return ({NotAllowedError:'未获授权或已取消。请检查浏览器权限。',NotFoundError:'未检测到设备，请检查连接。',NotReadableError:'设备可能正被其他应用占用。'})[e.name]||e.message||'设备不可用'}
$('testMic').onclick=async()=>{
 if(test)return stopTest();audio();$('testMic').disabled=true;
 try{let track=await getTrack();if(room){stopInput(track);return}
 test={track};$('monitorLine').hidden=false;
 $('testMic').textContent='结束测试';$('testMic').className='on';$('testHint').textContent='请对着麦克风说话';track.onended=stopTest;
 }catch(e){toast(errorText(e))}finally{$('testMic').disabled=false}
};
window.addEventListener('pagehide',()=>{stopTest();for(let t of [...processors.keys()])stopInput(t);for(const p of [...peers.values()])for(const k of [...Object.keys(p.audioRoutes||{})])releaseAudioRoute(p,k,'pagehide');closeOutputAudio('pagehide');closeInputAudio()});
$('testAudio').onclick=async()=>{
 if(replay)stopReplay();
 try{
 let ac=audio(),dst=ac.createMediaStreamDestination(),o=ac.createOscillator(),g=ac.createGain(),a=new Audio();
 a.srcObject=dst.stream;if(a.setSinkId)await a.setSinkId($('outDevice').value);
 await a.play();o.connect(g).connect(dst);o.frequency.value=540;g.gain.setValueAtTime(.11,ac.currentTime);g.gain.exponentialRampToValueAtTime(.001,ac.currentTime+.56);o.start();o.stop(ac.currentTime+.6);o.onended=()=>{a.pause();dst.stream.getTracks().forEach(t=>t.stop())};
 }catch(e){toast(errorText(e))}
};
let editing=-1;
function setSquads(names,selected){
 room.names=names;
 $('channel').replaceChildren(...names.map((n,i)=>new Option(n,i)));
 $('channel').value=String(selected)
}
function modal(kind){
 formKind=kind;let prefs=kind==='prefs',inv=kind==='invitation';
 for(let name of ['createForm','joinForm','prefs','invitation','renameForm'])$(name).hidden=name!==kind;
 $('code').required=kind==='joinForm';
 $('heading').textContent={renameForm:'修改小队名称',prefs:'音视频设置',createForm:'创建房间',joinForm:'加入房间',invitation:'邀请队友'}[kind];
 $('submit').textContent=prefs?'完成':kind==='createForm'?'创建并进入':'进入房间';
 $('pinBox').hidden=!hello.public;$('submit').hidden=inv;$('submit').disabled=false;$('formError').hidden=true;
 $('modeTip').textContent=hello.globalKey?'开启麦克风后，在游戏中也可以按住右 Ctrl 说话。':'按键说话需要此窗口保持焦点。切换到游戏时建议使用自由说话。';
 if(kind==='joinForm')$('joinNick').value=$('nick').value;
 if(kind==='renameForm'){
 $('squadName').value=room.names[editing];$('submit').textContent='保存队名'
 }
 if(inv)updateInvite();
 $('modal').showModal();
 if(prefs)renderAudioDiagnostics()
}
$('tune').onclick=()=>modal('prefs');
$('close').onclick=()=>$('modal').close();$('settings').onclick=()=>modal('prefs');$('create').onclick=()=>modal('createForm');$('join').onclick=()=>{
 if(!hello.club&&!fixedClub)return modal('joinForm');
 if(ws.readyState!==1)return toast('等待连接服务器…');
 stopTest();const ac=audio();ac.resume().catch(()=>{});localStorage.nick=serial().name;send('join',serial())
};
function formError(s){$('submit').disabled=false;$('enable').disabled=false;$('formError').textContent=s;$('formError').hidden=false}
$('form').onsubmit=e=>{
 e.preventDefault();if(formKind==='prefs'||formKind==='invitation')return $('modal').close();
 if(ws.readyState!==1)return formError('服务器连接中，请稍后重试。');
 if(formKind==='renameForm'){
 const name=$('squadName').value.trim();
 if(!name)return formError('请输入小队名称。');
 $('submit').disabled=true;send('rename',{ch:editing,text:name});return
 }
 const create=formKind==='createForm';let code=$('code').value.trim();
 if(!create){
 if(/^https?:/i.test(code)){
 try{let u=new URL(code);if(!/^#[a-f0-9]{12}$/i.test(u.hash)||u.username||u.password||u.pathname!=='/'||u.protocol!=='https:'&&u.origin!==location.origin)throw Error();
 if(u.origin!==location.origin){location.href=u.origin+'/'+u.hash;return}code=u.hash.slice(1)
 }catch{return formError('无效的邀请链接。')}}
 code=code.replace(/[ -]/g,'').toUpperCase();if(!/^[A-F0-9]{12}$/.test(code))return formError('请输入 12 位房间码。')
 }
 if(!create)$('nick').value=$('joinNick').value;
 stopTest();audio();$('submit').disabled=true;localStorage.nick=serial().name;
 send(create?'create':'join',{...serial(),manager:create?'':sessionStorage.getItem('owner-'+code),code,title:$('title').value,pin:$('pin').value})
};
function updateInvite(){
 $('roomCode').value=room.code;
 let need=hello.desktop&&!lan&&!hello.pc;
 $('link').closest('label').hidden=!!hello.pc;
 $('enable').hidden=!need;$('enable').disabled=false;
 $('addresses').hidden=!lan||lan.links.length<2;
 if(lan){$('host').replaceChildren(...lan.links.map(x=>new Option(x,x)));$('finger').textContent=lan.fingerprint}
 $('cert').hidden=!lan;
 $('link').value=(lan?$('host').value:location.origin)+'/#'+room.code;
 $('help').textContent=hello.pc?'此处仅供本机测试。请在同一台电脑再打开一个客户端，输入上面的房间码。':need?'当前链接只适用于本机。开启局域网邀请后，同一网络内的队友可以通过链接加入。':hello.public?'将链接发给信任的队友，使用 Chrome 或 Edge 打开。':'适用于同一局域网。临时证书由主机签发，请与房主核对证书指纹。主机窗口关闭后房间会停止。'
}
$('host').onchange=()=>$('link').value=$('host').value+'/#'+room.code;
$('enable').onclick=()=>{$('enable').disabled=true;send('lan')};
$('invite').onclick=()=>modal('invitation');
for(let [id,k] of [['copyCode','roomCode'],['copyLink','link']])$(id).onclick=async()=>{
 try{await navigator.clipboard.writeText($(k).value);$(id).textContent='已复制';setTimeout(()=>$(id).replaceChildren(icon('copy'),'复制'),1600)}catch{$(k).select();formError('已选中，请按 Ctrl+C 复制。')}
};
if(/^#[a-f0-9]{12}$/i.test(location.hash)){$('code').value=location.hash.slice(1);modal('joinForm')}
function button(k,label,fn){let b=el('button');b.title=label;b.append(icon(k));b.onclick=fn;return b}
function showTile(p,k){
 let isShare=k==='screen',box=el('div','tile'),face=el('div','face'),video=el('video'),bar=el('div','tilebar'),chip=el('div','chip'),soundButton=null,soundRange=null;
 const storedSoundLevel=localStorage.getItem('siScreenVolumeV2'),savedSoundLevel=storedSoundLevel===null?NaN:Number(storedSoundLevel);const initialSoundLevel=Number.isFinite(savedSoundLevel)?Math.max(0,Math.min(200,savedSoundLevel))/100:1;
 face.append(avatar(p.avatar));video.autoplay=video.muted=video.playsInline=true;video.hidden=true;
 const expand=()=>{if(document.fullscreenElement)document.exitFullscreen();else if(box.requestFullscreen)box.requestFullscreen().catch(()=>toast('无法全屏'));else if(video.webkitEnterFullscreen)video.webkitEnterFullscreen();else toast('此浏览器不支持全屏')};
 video.ondblclick=expand;bar.append(chip,el('span','spacer'));
 if(isShare&&document.pictureInPictureEnabled)bar.append(button('pip','画中画',()=>video.requestPictureInPicture().catch(()=>toast('请等待画面加载'))));
 if(isShare){soundButton=button('volume','关闭共享声音',()=>{p.share.soundMuted=!p.share.soundMuted;updateShareAudio(p);if(!p.share.soundMuted&&!deaf){const a=p.audios?.sound;if(a){if(outputCtx&&outputCtx.state!=='running'&&outputCtx.state!=='closed'){outputResumeAttempts++;outputCtx.resume().catch(()=>{outputResumeFailures++})}playRemoteAudio(a)}}});soundRange=el('input','shareVolume');soundRange.type='range';soundRange.min=0;soundRange.max=200;soundRange.step=1;soundRange.value=Math.round(initialSoundLevel*100);soundRange.title='共享声音音量';soundRange.oninput=()=>{p.share.soundLevel=+soundRange.value/100;localStorage.siScreenVolumeV2=soundRange.value;updateShareAudio(p)};bar.append(soundButton,soundRange)}
 if(isShare)bar.append(button('full','全屏',expand));box.append(face,video,bar);
 let fps=el('span','fps');if(isShare)chip.after(fps);return {box,chip,video,face,fps,soundButton,soundRange,soundMuted:false,soundLevel:initialSoundLevel}
}
function addPerson(info){
 let p={...info,tracks:{},audios:{},audioRoutes:{},level:1,speaking:false};p.main=showTile(p,'voice');p.share=showTile(p,'screen');peers.set(p.id,p);return p
}
function routeEvent(route,group,type){try{const e=route.events[group];e[type]=(e[type]||0)+1;e.last=type;e.lastAt=Date.now()}catch{}}
function noteRouteAbnormal(route,reason,at=Date.now()){
 try{
  if(route?.elementTransitions){route.elementTransitions.lastAbnormalAt=at;route.elementTransitions.lastAbnormalReason=reason}
  elementTransitionState.lastAbnormalAt=at;elementTransitionState.lastAbnormalReason=reason
 }catch{}
}
function releaseAudioRoute(p,k,reason='replace'){
 const route=p?.audioRoutes?.[k];
 if(k==='mic'&&p?.stopMeter){p.stopMeter();p.stopMeter=null}
 if(route?.speechAnalyser){try{route.speechAnalyser.disconnect()}catch{};route.speechAnalyser=null}
 if(!route){
  const stray=p?.audios?.[k];
  if(stray){try{stray.onpause=stray.onplaying=stray.onended=stray.onerror=null;stray.pause();stray.srcObject=null;stray.remove()}catch{};delete p.audios[k]}
  return null
 }
 const a=route.element||p.audios?.[k]||null;
 const state=a?audioGains.get(a):null;
 const oldTrack=route.track||p.tracks?.[k]||null;
 const ended=!!route.trackEnded||oldTrack?.readyState==='ended';
 if(ended)route.trackEnded=true;
 // Snapshot while listeners/nodes/peer info still exist; released routes keep a short diagnostic history.
 const snapshot={...routeDiagnostics(route)};
 snapshot.endReason=ended?'track-ended':reason;snapshot.releasedAt=Date.now();
 if(ended){snapshot.reason='track-ended';snapshot.reasons=['track-ended',...snapshot.reasons.filter(r=>r!=='track-ended'&&r!=='ok')];snapshot.conclusion=AUDIO_REASON_TEXT['track-ended']}
 audioRouteHistory.push(snapshot);trimAudioList(audioRouteHistory,12);
 for(const [target,type,fn] of route.listeners||[]){try{target.removeEventListener(type,fn)}catch{}}
 route.listeners=[];
 if(a){
  a.onpause=a.onplaying=a.onended=a.onerror=null;
  try{a.pause()}catch{}
  try{a.srcObject=null}catch{}
  try{a.remove()}catch{}
 }
 if(state){
  try{state.src.disconnect()}catch{}
  try{state.gain.disconnect()}catch{}
  try{state.gain.gain.cancelScheduledValues(0)}catch{}
  if(a)audioGains.delete(a);
  sourcesReleased++;
 }
 audioRoutes.delete(route.id);
 if(a)audioRouteByElement.delete(a);
 if(p.audioRoutes)delete p.audioRoutes[k];
 if(p.audios)delete p.audios[k];
 if(a)elementsReleased++;
 // routesReplaced counts only true replacements: an existing route is released
 // because a new track for the same peer+kind is being attached. Detach/removal,
 // track-ended, member-left and self-audio releases are NOT replacements.
 routesReleased++;if(reason==='replace')routesReplaced++;route.released=true;route.releasedAt=Date.now();route.endReason=reason;
 // Drop node/stream/element references from the released route object.
 route.element=null;route.src=null;route.gain=null;route.gainConnected=false;route.stream=null;route.track=null;route.ctx=null;route.speechAnalyser=null;route.trackEnded=false;
 scheduleDiagnostics();
 return snapshot
}
function createAudioRoute(p,k,t){
 const route={
  id:`${p.id}-${k}`,peerId:p.id,peerName:p.name||'',kind:k,track:t,element:null,stream:null,
  level:k==='sound'?p.share.soundLevel:p.level,shareMuted:k==='sound'&&!!p.share.soundMuted,
  trackMutedFlag:!!t.muted,trackEnded:t.readyState==='ended',muted:false,targetGain:0,muteReason:'',
  events:{track:{mute:0,unmute:0,ended:0,last:'',lastAt:0},element:{play:0,playing:0,pause:0,ended:0,error:0,last:'',lastAt:0}},
  elementTransitions:{pause:0,resume:0,pausedSeen:false,firstPauseAt:null,firstResumeAt:null,lastPauseAt:null,lastResumeAt:null,lastAbnormalAt:null,lastAbnormalReason:''},
  playError:null,lastPlayError:null,playFailures:0,playSuccesses:0,playBlocked:false,
  chainFailed:false,chainError:null,src:null,gain:null,gainConnected:false,ctx:null,speechAnalyser:null,listeners:[],createdAt:Date.now()
 };
 let a=el('audio');
 // Decoder anchor only: always muted, volume 1, never used for user mute/volume. It must stay
 // playing (even while deaf/shared-muted) or Chrome stops feeding the WebRTC decoder.
 a.autoplay=true;a.playsInline=true;a.loop=false;a.muted=true;a.volume=1;a.srcObject=new MediaStream([t]);
 route.element=a;route.stream=a.srcObject;
 p.audios[k]=a;p.audioRoutes[k]=route;audioRoutes.set(route.id,route);audioRouteByElement.set(a,route);
 elementsCreated++;routesCreated++;
 const onTrackMute=()=>{if(!audioRoutes.has(route.id))return;route.events.track.mute++;route.trackMutedFlag=true;route.events.track.last='mute';route.events.track.lastAt=Date.now();scheduleDiagnostics()};
 const onTrackUnmute=()=>{if(!audioRoutes.has(route.id))return;route.events.track.unmute++;route.trackMutedFlag=false;route.events.track.last='unmute';route.events.track.lastAt=Date.now();scheduleDiagnostics()};
 const onTrackEnded=()=>{
  if(!audioRoutes.has(route.id))return;
  route.events.track.ended++;route.trackEnded=true;route.events.track.last='ended';route.events.track.lastAt=Date.now();
  noteRouteAbnormal(route,'track-ended',route.events.track.lastAt);
  scheduleDiagnostics();
  if(p.tracks?.[k]===t&&audioRoutes.get(route.id)===route)attach(p,k,null)
 };
 t.addEventListener('mute',onTrackMute);t.addEventListener('unmute',onTrackUnmute);t.addEventListener('ended',onTrackEnded);
 route.listeners.push([t,'mute',onTrackMute],[t,'unmute',onTrackUnmute],[t,'ended',onTrackEnded]);
 a.onplaying=()=>{
  const at=Date.now(),tr=route.elementTransitions;
  if(tr.pausedSeen){tr.resume++;if(tr.firstResumeAt==null)tr.firstResumeAt=at;tr.lastResumeAt=at;tr.pausedSeen=false;elementTransitionState.resume++;if(elementTransitionState.firstResumeAt==null)elementTransitionState.firstResumeAt=at}
  route.events.element.playing++;route.events.element.last='playing';route.events.element.lastAt=at;scheduleDiagnostics()
 };
 a.onpause=()=>{
  const at=Date.now(),tr=route.elementTransitions;
  if(!tr.pausedSeen){tr.pausedSeen=true;tr.pause++;if(tr.firstPauseAt==null)tr.firstPauseAt=at;tr.lastPauseAt=at;elementTransitionState.pause++;if(elementTransitionState.firstPauseAt==null)elementTransitionState.firstPauseAt=at}
  noteRouteAbnormal(route,'pause',at);
  route.events.element.pause++;route.events.element.last='pause';route.events.element.lastAt=at;scheduleDiagnostics();if(!a.isConnected||!a.srcObject)return;setTimeout(()=>{if(a.isConnected&&a.srcObject&&a.paused)playRemoteAudio(a)},250)
 };
 a.onended=()=>{const at=Date.now();route.events.element.ended++;route.events.element.last='ended';route.events.element.lastAt=at;noteRouteAbnormal(route,'ended',at);scheduleDiagnostics()};
 a.onerror=()=>{const at=Date.now();route.events.element.error++;route.events.element.last='error';route.events.element.lastAt=at;noteRouteAbnormal(route,'error',at);scheduleDiagnostics()};
 $('audios').append(a);
 ensureBoostedAudio(a,route);
 setAudioGain(a,route.level,{shareMuted:route.shareMuted});
 playRemoteAudio(a);
 scheduleOutputUnlockCheck('route-created');
 if(k==='sound')refreshSharedAudioEvidence();
 if(t.readyState==='ended')queueMicrotask(()=>{if(p.tracks?.[k]===t&&audioRoutes.get(route.id)===route)attach(p,k,null)});
 return route
}
function updateShareAudio(p){
 if(!p?.share)return;
 const a=p.audios?.sound,route=p.audioRoutes?.sound;
 if(a)setAudioGain(a,p.share.soundLevel,{shareMuted:p.share.soundMuted});
 else if(route){route.shareMuted=!!p.share.soundMuted;applyRouteGain(route)}
 const b=p.share.soundButton,r=p.share.soundRange;
 if(b){b.hidden=p===self||!p.screen||!p.sound;b.replaceChildren(icon(p.share.soundMuted?'silent':'volume'),p.share.soundMuted?'开启共享声音':'关闭共享声音');b.title=p.share.soundMuted?'开启此共享画面的声音':'关闭此共享画面的声音'}
 if(r){r.hidden=p===self||!p.screen||!p.sound;r.value=Math.round(p.share.soundLevel*100)}
}
function attach(p,k,t){
 if(!p)return;
 if(k==='mic'&&p.stopMeter){p.stopMeter();p.stopMeter=null}
 p.tracks[k]=t;
 p.audios??={};p.audioRoutes??={};
 if(k==='screen'){
  p.share.fps.textContent='';p.share.sample=null;
  let v=p.share.video;v.srcObject=t&&(p!==self||showPreview())?new MediaStream([t]):null;
 }else if(p!==self){
  if(t){
   // A new track for an existing peer+kind is a real route replacement.
   if(p.audios[k]||p.audioRoutes[k])releaseAudioRoute(p,k,'replace');
   createAudioRoute(p,k,t);
  }else if(p.audios[k]||p.audioRoutes[k]){
   // Detach / track-ended / removal is a plain release, not a replacement.
   releaseAudioRoute(p,k,'removed');
  }
 }else if(p.audios[k]||p.audioRoutes[k])releaseAudioRoute(p,k,'self-audio');
 // Tap the route/capture graph that is already running; never open a second
 // WebAudio source for the same track. The meter is set up after createAudioRoute
 // so it can reuse route.src (outputCtx) instead of decoding the track again.
 if(k==='mic'&&t)p.stopMeter=p===self?inputSpeechMeter(p,t):speechMeter(p,p.audioRoutes?.mic);
 updateShareAudio(p);paint(p)
}
let unlockArmed=false;
function armAudioUnlock(){
 unlockRequired=true;$('unlock').hidden=false;
 if(unlockArmed)return;
 unlockArmed=true;
 toast('浏览器限制了自动播放，请点击“开启声音”。');
 const retry=()=>{unlockAudio()};
 document.addEventListener('pointerdown',retry,{capture:true,once:true});
 document.addEventListener('keydown',retry,{capture:true,once:true});
 scheduleDiagnostics()
}
function maybeClearUnlock(){
 if(!unlockRequired)return;
 if(!outputCtx||outputCtx.state!=='running')return;
 const routes=[...audioRoutes.values()];
 if(routes.some(r=>!r.element||r.element.paused||r.playBlocked||r.playError))return;
 $('unlock').hidden=true;unlockArmed=false;unlockRequired=false;scheduleDiagnostics();
}
async function unlockAudio(){
 audio();
 if(!outputCtx||outputCtx.state==='closed')ensureOutputAudio();
 let resumed=!!outputCtx;
 if(outputCtx)resumed=await resumeOutputContext('unlock');
 const routes=[...audioRoutes.values()];
 const results=await Promise.allSettled(routes.map(r=>r.element?playRemoteAudio(r.element):Promise.resolve(false)));
 const ok=resumed&&results.every(r=>r.status==='fulfilled'&&r.value!==false);
 if(ok){outputResumeError=null;$('unlock').hidden=true;unlockArmed=false;unlockRequired=false}
 scheduleDiagnostics();
 return ok
}
async function applyAudioSink(){return outputCtx?applyOutputSink({reason:'manual',requested:$('outDevice')?.value||''}):false}
async function playRemoteAudio(a){
 const route=audioRouteByElement.get(a);
 try{
  await a.play();
  if(route){route.playError=null;route.playBlocked=false;route.playSuccesses=(route.playSuccesses||0)+1;route.lastPlayAt=Date.now()}
  if(unlockRequired)setTimeout(maybeClearUnlock,0);
  return true
 }catch(e){
  const name=e?.name||'Error',message=e?.message||String(e);
  if(route){
   route.playFailures=(route.playFailures||0)+1;
   route.lastPlayError={name,message,at:Date.now()};
   if(name!=='AbortError')route.playError=route.lastPlayError;
   route.playBlocked=name==='NotAllowedError';
   if(name!=='AbortError')noteRouteAbnormal(route,'play-failed',route.lastPlayError.at);
  }
  if(name==='NotAllowedError'){armAudioUnlock();return false}
  if(name!=='AbortError')console.warn('远端语音播放失败',e);
  scheduleDiagnostics();
  return false
 }
}
function restoreRemotePlayback(reason='resume'){
 if(outputCtx&&outputCtx.state!=='running'&&outputCtx.state!=='closed')resumeOutputContext(reason);
 let attempted=0;
 for(const route of audioRoutes.values()){
  const a=route.element;
  if(a&&a.isConnected&&a.srcObject){playRemoteAudio(a);attempted++}
 }
 scheduleOutputUnlockCheck(reason);
 if(attempted)scheduleDiagnostics();
 return attempted
}
function resumeRemotePlayback(){return restoreRemotePlayback('resume')}
$('unlock').onclick=unlockAudio;
function removePerson(p){
 if(!p)return;
 for(const tr of Object.values(p.tracks||{}))if(tr)tr.onended=null;
 p.main?.box.remove();p.share?.box.remove();p.stopMeter?.();p.stopMeter=null;
 for(const k of slots)releaseAudioRoute(p,k,'member-left');
 for(const k of Object.keys(p.audios||{}))releaseAudioRoute(p,k,'member-left');
 for(const k of Object.keys(p.audioRoutes||{}))releaseAudioRoute(p,k,'member-left');
 for(const k of Object.keys(p.tracks||{}))p.tracks[k]=null;
 p.audios={};p.audioRoutes={};
 peers.delete(p.id);if(room&&self)list();scheduleDiagnostics();
}
function routeDiagnostics(route){
 const p=peers.get(route.peerId)||null,a=route.element||null,t=route.track||null;
 const st=audioMuteState(route),ctxState=outputStateName();
 let trackSettings={};try{trackSettings=t?.getSettings?.()||{}}catch{}
 const state=a?audioGains.get(a):null;
 const trackEnded=!!route.trackEnded||t?.readyState==='ended';
 const trackMuted=!!route.trackMutedFlag||!!t?.muted;
 const elementMuted=!!a?.muted,elementPaused=a?.paused??true,readyState=a?.readyState??0;
 const playError=route.playError?{...route.playError}:null;
 // The anchor is intentionally always muted, so anchor.muted never means "user mute".
 const cls=classifyRemoteAudio({trackEnded,trackMissing:!t,playErrorName:playError?.name||'',playBlocked:!!route.playBlocked,unlockRequired,contextState:ctxState,sinkError:outputSinkError,userDeafened:!!deaf,shareMuted:st.shareMuted,elementMuted:false,memberMuted:st.memberMuted,trackMuted,elementPaused,readyState,chainFailed:!!(route.chainFailed||route.chainError)});
 const channels={
  trackSettingsChannelCount:trackSettings.channelCount??null,
  trackSettingsSampleRate:trackSettings.sampleRate??null,
  sourceChannelCount:state?.src?.channelCount??null,
  sourceChannelCountMode:state?.src?.channelCountMode??null,
  sourceChannelInterpretation:state?.src?.channelInterpretation??null,
  gainChannelCount:state?.gain?.channelCount??null,
  gainChannelCountMode:state?.gain?.channelCountMode??null,
  busChannelCount:audioBus?.channelCount??null,
  limiterChannelCount:audioLimiter?.channelCount??null,
  limiterChannelCountMode:audioLimiter?.channelCountMode??null
 };
 return {
  id:route.id,routeId:route.id,peerId:route.peerId,peerName:p?.name||route.peerName||'',kind:route.kind,
  sourceKind:'MediaStreamAudioSourceNode',
  readyState,paused:elementPaused,muted:elementMuted,anchorMuted:elementMuted,anchorPaused:elementPaused,routeMuted:st.muted,effectiveMuted:st.muted,autoplayBlocked:unlockRequired,
  volume:a?.volume??null,currentTime:a?.currentTime??null,
  trackReadyState:t?.readyState||'none',trackState:t?.readyState||'none',trackMuted,trackEnded,
  track:{id:t?.id||'',kind:t?.kind||'audio',readyState:t?.readyState||'none',muted:!!t?.muted,enabled:t?.enabled!==false,trackMutedFlag:!!route.trackMutedFlag,settings:{channelCount:trackSettings.channelCount??null,sampleRate:trackSettings.sampleRate??null}},
  trackEvents:{...route.events.track},elementEvents:{...route.events.element},elementTransitions:{...route.elementTransitions},
  contextState:ctxState,outputState:ctxState,
  outputCtxState:ctxState,
  sink:outputSinkRequested,requestedSink:outputSinkRequested,appliedSink:outputSinkApplied,
  sinkError:outputSinkError?{...outputSinkError}:null,
  resumeError:outputResumeError?{...outputResumeError}:null,
  playError,lastPlayError:route.lastPlayError?{...route.lastPlayError}:null,playFailures:route.playFailures||0,playSuccesses:route.playSuccesses||0,playBlocked:!!route.playBlocked,
  level:st.level,targetGain:st.targetGain,gainNodeValue:state?.gain?.gain?.value??null,
  userMuted:!!deaf,userDeafened:!!deaf,shareMuted:st.shareMuted,memberMuted:st.memberMuted,elementMuted,
  muteReason:st.muteReason,muteReasons:st.reasons,
  anchor:{element:!!a,muted:elementMuted,volume:a?.volume??null,paused:elementPaused,readyState,srcObject:!!a?.srcObject,connected:a?.isConnected??false,loop:a?.loop??false},
  chain:{sourceKind:'MediaStreamAudioSourceNode',sourceCreated:!!state,streamSource:!!state,mediaElementSource:false,gainNode:!!state,gainConnected:!!route.gainConnected,anchorElement:!!a,anchorMuted:elementMuted,fallback:!!(route.chainFailed||route.chainError),error:route.chainError?{...route.chainError}:null},
  channels,reason:cls.reason,reasons:cls.reasons,conclusion:cls.conclusion,createdAt:route.createdAt
 };
}
function sharedAudioDiagnostics(routes){
 try{
  if(up&&((up.localDescription?.sdp&&!audioNegotiation.local)||(up.remoteDescription?.sdp&&!audioNegotiation.remote)))inspectSoundNegotiation();
 }catch{}
 const sound=Array.isArray(routes)?routes.find(r=>r.kind==='sound'):null;
 const n=audioNegotiation;
 return {
  soundMaxBitrate:AUDIO_BITRATES.sound,micMaxBitrate:AUDIO_BITRATES.mic,soundLimitCalls,
  soundActiveRoutes:Array.isArray(routes)?routes.filter(r=>r.kind==='sound').length:0,
  stereo:{
   attempt:n.attempt?{...n.attempt}:null,
   local:n.local?{...n.local}:null,remote:n.remote?{...n.remote}:null,
   localOffered:!!n.local?.stereo,remoteNegotiated:!!n.remote?.stereo,
   localFmtp:n.local?.fmtp||'',remoteFmtp:n.remote?.fmtp||'',
   capabilities:(n.capabilities||[]).map(c=>({...c})),stats:n.stats?{...n.stats}:null,
   trackChannels:sound?.channels?.trackSettingsChannelCount??n.trackChannels??null,updatedAt:n.updatedAt
  },
  limitation:n.limitation||'尚未开始共享声音协商（等待屏幕共享/音频协商）',
  path:{sourceKind:'MediaStreamAudioSourceNode',mediaElementSourceUsed:false,monoNodesIntroduced:false,remoteUsesMediaStreamDestination:false,anchorMuted:true,elementVolume:1,routeGainChannelCountMode:'max',busChannelCount:audioBus?.channelCount??null,limiterChannelCount:audioLimiter?.channelCount??null}
 };
}
function audioGuardInfo(){
 const curve=audioOutputGuard?.curve;
 const endpoint=curve&&curve.length?Math.max(Math.abs(curve[0]),Math.abs(curve[curve.length-1])):null;
 return {exists:!!audioOutputGuard,knee:AUDIO_GUARD_KNEE,ceiling:AUDIO_GUARD_CEILING,transparentBelow:AUDIO_GUARD_KNEE,oversample:audioOutputGuard?.oversample??AUDIO_GUARD_OVERSAMPLE,curveSize:AUDIO_GUARD_CURVE_SIZE,curveLength:curve?.length??0,endpoint,channelCount:audioOutputGuard?.channelCount??null,channelCountMode:audioOutputGuard?.channelCountMode??null}
}
function audioDiagnostics(){
 const routes=[...audioRoutes.values()].map(routeDiagnostics);
 const summary=summarizeRemoteAudio(routes);
 const ctx=outputCtx,ctxState=outputStateName();
 const guard=audioGuardInfo();
 const output={
  exists:!!ctx,state:ctxState,contextState:ctxState,closed:ctxState==='closed',latencyHint:OUTPUT_LATENCY_HINT,autoplayBlocked:unlockRequired,
  sampleRate:ctx?.sampleRate??null,baseLatency:ctx?.baseLatency??null,outputLatency:ctx?.outputLatency??null,
  sinkSupported:audioSinkSupported(),sink:outputSinkRequested,requestedSink:outputSinkRequested,appliedSink:outputSinkApplied,sinkId:ctx?.sinkId??null,
  sinkError:outputSinkError?{...outputSinkError}:null,sinkErrors:outputSinkErrors.map(e=>({...e})),sinkEvents:outputSinkEvents.map(e=>({...e})),
  createCount:outputCreateCount,closeCount:outputCloseCount,resumeAttempts:outputResumeAttempts,resumeFailures:outputResumeFailures,resumeError:outputResumeError?{...outputResumeError}:null,
  stateEvents:outputStateEvents.map(e=>({...e})),
  lastStateChangeAt:outputStateEvents.length?outputStateEvents[outputStateEvents.length-1].at:null,
  lastSuspendedAt:([...outputStateEvents].reverse().find(e=>e.state==='suspended')||{}).at??null,
  guard,
  bus:{exists:!!audioBus,limiter:audioLimiter?{threshold:audioLimiter.threshold.value,knee:audioLimiter.knee.value,ratio:audioLimiter.ratio.value,attack:audioLimiter.attack.value,release:audioLimiter.release.value}:null,guard,busGain:audioBus?.gain?.value??null,busChannelCount:audioBus?.channelCount??null,limiterChannelCount:audioLimiter?.channelCount??null,limiterChannelCountMode:audioLimiter?.channelCountMode??null},
  error:outputError?{...outputError}:null
 };
 const activeElements=document.querySelectorAll('#audios audio').length;
 return {
  version:AUDIO_TEST_TAG,betaLabel:AUDIO_BETA_LABEL,appVersion:AUDIO_CACHE_VERSION,generatedAt:Date.now(),generatedAtIso:new Date().toISOString(),
  output,outputGuard:guard,
  outputContextState:ctxState,outputCtxState:ctxState,outputCtx:output,
  sink:outputSinkRequested,requestedSink:outputSinkRequested,appliedSink:outputSinkApplied,sinkError:outputSinkError?{...outputSinkError}:null,
  config:{inputVolumeDefault:AUDIO_INPUT_DEFAULT,inputHighpass:{noiseOn:AUDIO_HIGHPASS.on,noiseOff:AUDIO_HIGHPASS.off},soundMaxBitrate:AUDIO_BITRATES.sound,micMaxBitrate:AUDIO_BITRATES.mic,outputLatencyHint:OUTPUT_LATENCY_HINT},
  activeRoutes:routes.length,sourcesCreated,sourcesReleased,elementsCreated,elementsReleased,routesCreated,routesReplaced,routesReleased,
  activeElements,anchorElements:activeElements,streamSources:sourcesCreated-sourcesReleased,mediaStreamSources:sourcesCreated-sourcesReleased,activeStreamSources:sourcesCreated-sourcesReleased,mediaElementSources:0,activeMediaElementSources:0,gains:routes.length,
  unlockRequired,autoplayBlocked:unlockRequired,unlockArmed,unlockVisible:!$('unlock')?.hidden,deaf,userMuted:deaf,
  deviceChanges:audioDeviceChanges,lastDeviceChangeAt:audioLastDeviceChangeAt,outputs:audioOutputs.map(d=>({...d})),
  routes,recentRoutes:audioRouteHistory.map(r=>({...r})),sharedAudio:sharedAudioDiagnostics(routes),summary
 };
}
function audioRouteStats(){
 const diag=audioDiagnostics();
 return {
  version:diag.version,generatedAt:diag.generatedAt,
  activeRoutes:diag.activeRoutes,streamSources:diag.streamSources,mediaStreamSources:diag.streamSources,mediaElementSources:0,activeMediaElementSources:0,gains:diag.gains,audioElements:diag.activeElements,anchors:diag.activeElements,
  sourcesCreated:diag.sourcesCreated,sourcesReleased:diag.sourcesReleased,elementsCreated:diag.elementsCreated,elementsReleased:diag.elementsReleased,routesCreated:diag.routesCreated,routesReplaced:diag.routesReplaced,routesReleased:diag.routesReleased,
  outputContextState:diag.output.state,outputCtxState:diag.output.state,outputContext:{...diag.output},sink:diag.output.sink,requestedSink:diag.output.requestedSink,appliedSink:diag.output.appliedSink,sinkError:diag.output.sinkError,
  routes:diag.routes.map(r=>({id:r.id,peerId:r.peerId,peerName:r.peerName,kind:r.kind,sourceKind:r.sourceKind,readyState:r.readyState,paused:r.paused,anchorPaused:r.anchorPaused,muted:r.muted,anchorMuted:r.anchorMuted,routeMuted:r.routeMuted,effectiveMuted:r.effectiveMuted,volume:r.volume,trackReadyState:r.trackReadyState,trackState:r.trackState,trackMuted:r.trackMuted,trackEnded:r.trackEnded,level:r.level,targetGain:r.targetGain,gainNodeValue:r.gainNodeValue,muteReason:r.muteReason,muteReasons:r.muteReasons,userMuted:r.userMuted,shareMuted:r.shareMuted,memberMuted:r.memberMuted,contextState:r.contextState,outputCtxState:r.outputCtxState,autoplayBlocked:r.autoplayBlocked,playError:r.playError,resumeError:r.resumeError,reason:r.reason,reasons:r.reasons,conclusion:r.conclusion,chain:r.chain,anchor:r.anchor})),
  recentRoutes:diag.recentRoutes,summary:diag.summary
 };
}
function audioDiagnosticsText(diag=audioDiagnostics()){
 const o=diag.output,lines=[];
 lines.push('SoundIsle 远端音频诊断 · '+AUDIO_BETA_LABEL+' ('+AUDIO_TEST_TAG+')');
 lines.push('生成时间: '+diag.generatedAtIso+' · 缓存版本: '+diag.appVersion);
 lines.push('输出上下文: '+o.state+(o.exists?'':'（不存在）')+' · latencyHint='+o.latencyHint+' · 采样率='+(o.sampleRate??'—')+' · 创建/关闭='+o.createCount+'/'+o.closeCount+' · resume 尝试/失败='+o.resumeAttempts+'/'+o.resumeFailures);
 lines.push('输出设备: 选择='+(o.requestedSink||'默认输出')+' · 最近应用='+(o.appliedSink||'默认输出')+' · setSinkId='+(o.sinkSupported?'支持':'不支持'));
 const g=o.guard||{};
 lines.push('母带安全限幅: '+(g.exists?'WaveShaper':'—')+' · 透明≤'+(g.transparentBelow??'—')+' · 渐近上限='+(g.ceiling??'—')+' · 端点='+(g.endpoint==null?'—':Number(g.endpoint.toFixed(4)))+' · oversample='+(g.oversample??'—'));
 if(o.sinkError)lines.push('sink 错误: '+o.sinkError.name+' · '+o.sinkError.message+' · 来源='+o.sinkError.reason+(o.sinkError.fallbackAttempted?' · 回退默认='+(o.sinkError.fallbackSucceeded?'成功':'失败'):''));
 if(o.sinkEvents.length)lines.push('sink 事件: '+o.sinkEvents.slice(-4).map(e=>(e.ok?'✓':'✗')+(e.reason||'')+'('+(e.requested||'默认')+')'+(e.errorName?' '+e.errorName:'')).join(' → '));
 lines.push('路由: 活跃 '+diag.activeRoutes+' · 解码锚点 '+diag.activeElements+' · MediaStreamSource 创建/释放 '+diag.sourcesCreated+'/'+diag.sourcesReleased+' · MediaElementSource='+diag.mediaElementSources+' · 活跃 Gain '+diag.gains);
 lines.push('解锁: '+(diag.unlockRequired?'需要“开启声音”':'无需')+' · autoplayBlocked='+diag.autoplayBlocked+' · 用户静音(deaf)='+(diag.deaf?'是':'否')+' · devicechange='+diag.deviceChanges+' 次'+(o.resumeError?' · resume 错误='+o.resumeError.name+': '+o.resumeError.message:''));
 lines.push('总体结论: '+diag.summary.conclusion+' ['+diag.summary.reason+']');
 lines.push('');
 if(!diag.routes.length)lines.push('（当前没有远端音频路由）');
 for(const r of diag.routes){
  lines.push('['+r.kind+'] '+(r.peerName||r.peerId)+' · 结论: '+r.conclusion+' ['+r.reason+']');
  lines.push('  音量 level='+Math.round(r.level*100)+'% → targetGain='+Number(r.targetGain.toFixed(3))+' · GainNode='+(r.gainNodeValue==null?'—':Number(r.gainNodeValue.toFixed(3)))+' · routeMuted='+r.routeMuted+' · 锚点 anchorMuted='+r.anchorMuted+' anchorPaused='+r.anchorPaused+' volume='+r.volume+' readyState='+r.readyState);
  lines.push('  track: readyState='+r.trackReadyState+' · muted='+r.trackMuted+' · ended='+r.trackEnded+' · mute/unmute/ended 事件='+r.trackEvents.mute+'/'+r.trackEvents.unmute+'/'+r.trackEvents.ended+(r.trackEvents.last?'（最近 '+r.trackEvents.last+'）':''));
  lines.push('  mute 原因='+(r.muteReason||'无')+'（deaf='+r.userMuted+' share='+r.shareMuted+' member='+r.memberMuted+'；锚点恒 muted，不作为静音依据）· 锚点事件 pause/playing/ended/error='+r.elementEvents.pause+'/'+r.elementEvents.playing+'/'+r.elementEvents.ended+'/'+r.elementEvents.error+' · 暂停/恢复配对='+((r.elementTransitions?.pause)??0)+'/'+((r.elementTransitions?.resume)??0)+' · 首次暂停='+formatDiagTime(r.elementTransitions?.firstPauseAt)+' · 首次恢复='+formatDiagTime(r.elementTransitions?.firstResumeAt)+' · 最后异常='+formatDiagTime(r.elementTransitions?.lastAbnormalAt)+(r.elementTransitions?.lastAbnormalReason?'（'+r.elementTransitions.lastAbnormalReason+'）':''));
  lines.push('  output='+r.contextState+' · autoplayBlocked='+r.autoplayBlocked+' · sink='+(r.sink||'默认')+' · sink错误='+(r.sinkError?r.sinkError.name+': '+r.sinkError.message:'无')+' · play 失败='+(r.playError?r.playError.name+': '+r.playError.message:'无')+'（失败/成功 '+r.playFailures+'/'+r.playSuccesses+'）');
  lines.push('  chain: '+r.chain.sourceKind+' source='+r.chain.sourceCreated+' MediaElementSource='+r.chain.mediaElementSource+' gain='+r.chain.gainNode+' anchor='+r.chain.anchorElement+' fallback='+r.chain.fallback+' · channels: track='+(r.channels.trackSettingsChannelCount??'—')+' source='+(r.channels.sourceChannelCount??'—')+' gain='+(r.channels.gainChannelCount??'—')+' bus='+(r.channels.busChannelCount??'—')+' limiter='+(r.channels.limiterChannelCount??'—'));
  lines.push('  reasons: '+r.reasons.join(', '));
 }
 if(diag.recentRoutes.length){
  lines.push('');
  lines.push('最近释放的路由（最多 12 条）:');
  for(const r of diag.recentRoutes.slice(-5))lines.push('  ['+r.kind+'] '+(r.peerName||r.peerId)+' · 结束原因='+(r.endReason||'—')+' · 结论='+r.reason+(r.conclusion?'（'+r.conclusion+'）':'')+' · track='+r.trackReadyState+' · 释放于 '+new Date(r.releasedAt).toLocaleTimeString());
 }
 lines.push('');
 const s=diag.sharedAudio;
 lines.push('共享声音: sound maxBitrate='+s.soundMaxBitrate+'bps · mic maxBitrate='+s.micMaxBitrate+'bps · limit(sound) 调用='+s.soundLimitCalls+' 次');
 lines.push('立体声协商: local stereo='+s.stereo.localOffered+' · remote stereo='+s.stereo.remoteNegotiated+' · 远端 fmtp='+(s.stereo.remoteFmtp||'—')+' · track 声道='+(s.stereo.trackChannels??'未知'));
 lines.push('立体声限制: '+s.limitation);
 lines.push('输入默认值: '+diag.config.inputVolumeDefault+'% · 高通: 降噪开 '+diag.config.inputHighpass.noiseOn+'Hz / 关 '+diag.config.inputHighpass.noiseOff+'Hz');
 return lines.join('\n');
}
// v18 schema 3 diagnostics-only additions. These helpers read WebRTC stats and
// local UI state on demand; they never touch audio nodes, routes, gains, bitrate or SFU.
function diagnosticsStatRows(stats){
 const rows=[];
 if(!stats)return rows;
 try{
  for(const [id,s] of stats){
   const row={};
   for(const k of Object.keys(s)){
    const v=s[k];
    if(v==null||typeof v==='string'||typeof v==='number'||typeof v==='boolean')row[k]=v;
    else{try{row[k]=JSON.parse(JSON.stringify(v))}catch{row[k]=String(v)}}
   }
   row.id=s.id||id;row.type=s.type;rows.push(row)
  }
 }catch{}
 return rows
}
function diagnosticsTrackIndex(){
 const map=new Map();
 for(const p of peers.values()){
  if(p===self)continue;
  for(const k of ['mic','sound']){const t=p.tracks?.[k];if(t?.id)map.set(t.id,{peerId:p.id,name:p.name||p.id,kind:k})}
 }
 return map
}
// Read-only measurement through the existing speech-highlight AnalyserNode.
// It never creates a node/source and never touches the signal path; it gives
// an on-demand local signal level even when RTP audioLevel is absent (0).
function diagnosticsRouteSignal(route){
 const an=route?.speechAnalyser;
 if(!an||typeof an.getByteTimeDomainData!=='function')return null;
 try{
  const n=an.fftSize,buf=new Uint8Array(n);an.getByteTimeDomainData(buf);
  let sum=0,peak=0;
  for(let i=0;i<n;i++){const v=(buf[i]-128)/128,a=Math.abs(v);sum+=v*v;if(a>peak)peak=a}
  const rms=Math.sqrt(sum/Math.max(1,n));
  return {rms:Number(rms.toFixed(5)),peak:Number(peak.toFixed(5)),rmsDb:rms>0?Number((20*Math.log10(rms)).toFixed(2)):null};
 }catch{return null}
}
async function collectRtpAudioStats(){
 const out={capturedAt:Date.now(),capturedAtIso:new Date().toISOString(),inbound:[],outbound:[],remoteInbound:[],candidatePairs:[],codecs:[],sdp:{audioLevelOffered:false,audioLevelNegotiated:false},error:null,raw:{up:[],down:[]}};
 try{
  const [upStats,downStats]=await Promise.all([up&&typeof up.getStats==='function'?up.getStats():null,down&&typeof down.getStats==='function'?down.getStats():null]);
  const upRows=diagnosticsStatRows(upStats),downRows=diagnosticsStatRows(downStats);
  out.raw={up:upRows,down:downRows};
  const index=diagnosticsTrackIndex(),inboundMeta=new Map(),outboundMeta=new Map();
  const mids={};
  try{for(const tr of up?.getTransceivers?.()||[]){if(senders?.mic&&tr.sender===senders.mic)mids[tr.mid]='mic';if(senders?.sound&&tr.sender===senders.sound)mids[tr.mid]='sound';if(senders?.screen&&tr.sender===senders.screen)mids[tr.mid]='screen'}}catch{}
  // Map per-receiver/per-sender stats ids to peer/track metadata as the primary
  // association (trackIdentifier/mid are fallbacks): this keeps inbound tracks
  // attributable even if one browser omits a transport-level identifier field.
  try{
   await Promise.all((down?.getReceivers?.()||[]).map(async r=>{const t=r.track,own=t?index.get(t.id):null;if(!own)return;try{for(const s of (await r.getStats()).values())if(s.type==='inbound-rtp'&&s.kind==='audio')inboundMeta.set(s.id,own)}catch{}}));
   const kindBySender=new Map();for(const k of ['mic','sound','screen'])if(senders?.[k])kindBySender.set(senders[k],k);
   await Promise.all((up?.getSenders?.()||[]).map(async sender=>{const kind=kindBySender.get(sender)||['mic','sound','screen'].find(k=>senders?.[k]?.track&&senders[k].track.id===sender.track?.id);if(!kind)return;try{for(const s of (await sender.getStats()).values())if(s.type==='outbound-rtp'&&s.kind==='audio')outboundMeta.set(s.id,kind)}catch{}}));
  }catch{}
  const audioLevelExt='urn:ietf:params:rtp-hdrext:ssrc-audio-level';
  try{
   const sdpTexts={upLocal:up?.localDescription?.sdp||'',upRemote:up?.remoteDescription?.sdp||'',downLocal:down?.localDescription?.sdp||'',downRemote:down?.remoteDescription?.sdp||''};
   out.sdp.audioLevelOffered=Object.values(sdpTexts).some(t=>t.includes(audioLevelExt));
   out.sdp.audioLevelNegotiated=(sdpTexts.upLocal.includes(audioLevelExt)&&sdpTexts.upRemote.includes(audioLevelExt))||(sdpTexts.downLocal.includes(audioLevelExt)&&sdpTexts.downRemote.includes(audioLevelExt));
  }catch{}
  out.inbound=downRows.filter(s=>s.type==='inbound-rtp'&&s.kind==='audio').map(s=>{const own=inboundMeta.get(s.id)||(s.trackIdentifier?index.get(s.trackIdentifier):null),jitter=s.jitter??null,jbd=s.jitterBufferDelay??null,jbe=s.jitterBufferEmittedCount??null;return {id:s.id,ssrc:s.ssrc??null,kind:s.kind||'audio',trackIdentifier:s.trackIdentifier||null,peerName:own?.name||null,peerId:own?.peerId||null,trackKind:own?.kind||null,packetsReceived:s.packetsReceived??null,packetsLost:s.packetsLost??null,bytesReceived:s.bytesReceived??null,jitter:jitter,jitterMs:typeof jitter==='number'?Number((jitter*1000).toFixed(3)):null,jitterBufferDelay:jbd,jitterBufferEmittedCount:jbe,jitterBufferDelayAvgMs:typeof jbd==='number'&&jbe>0?Number((jbd/jbe*1000).toFixed(3)):null,concealedSamples:s.concealedSamples??null,silentConcealedSamples:s.silentConcealedSamples??null,concealmentEvents:s.concealmentEvents??null,jitterBufferTargetDelay:s.jitterBufferTargetDelay??null,jitterBufferMinimumDelay:s.jitterBufferMinimumDelay??null,insertedSamplesForDeceleration:s.insertedSamplesForDeceleration??null,removedSamplesForAcceleration:s.removedSamplesForAcceleration??null,totalProcessingDelay:s.totalProcessingDelay??null,totalSamplesDuration:s.totalSamplesDuration??null,totalSamplesReceived:s.totalSamplesReceived??null,totalAudioEnergy:s.totalAudioEnergy??null,audioLevel:s.audioLevel??null,codecId:s.codecId??null,fecPacketsReceived:s.fecPacketsReceived??null,fecPacketsDiscarded:s.fecPacketsDiscarded??null,windowDelta:null}});
  out.outbound=upRows.filter(s=>s.type==='outbound-rtp'&&s.kind==='audio').map(s=>({id:s.id,ssrc:s.ssrc??null,kind:s.kind||'audio',mid:s.mid??null,senderKind:outboundMeta.get(s.id)||(s.mid!=null?(mids[s.mid]||null):null),mediaSourceId:s.mediaSourceId??null,packetsSent:s.packetsSent??null,bytesSent:s.bytesSent??null,retransmittedPacketsSent:s.retransmittedPacketsSent??null,retransmittedBytesSent:s.retransmittedBytesSent??null,nackCount:s.nackCount??null,pliCount:s.pliCount??null,firCount:s.firCount??null,packetsDiscarded:s.packetsDiscarded??null,targetBitrate:s.targetBitrate??null,active:s.active??null,codecId:s.codecId??null,windowDelta:null}));
  out.remoteInbound=upRows.filter(s=>s.type==='remote-inbound-rtp').map(s=>({id:s.id,localId:s.localId??null,ssrc:s.ssrc??null,roundTripTime:s.roundTripTime??null,roundTripTimeMeasurements:s.roundTripTimeMeasurements??null,fractionLost:s.fractionLost??null,totalRoundTripTime:s.totalRoundTripTime??null,jitter:s.jitter??null}));
  out.candidatePairs=[...upRows,...downRows].filter(s=>s.type==='candidate-pair'&&s.state==='succeeded').map(s=>({id:s.id,state:s.state,nominated:s.nominated??null,currentRoundTripTime:s.currentRoundTripTime??null,availableOutgoingBitrate:s.availableOutgoingBitrate??null,availableIncomingBitrate:s.availableIncomingBitrate??null,bytesSent:s.bytesSent??null,bytesReceived:s.bytesReceived??null,requestsSent:s.requestsSent??null,responsesReceived:s.responsesReceived??null,localCandidateId:s.localCandidateId??null,remoteCandidateId:s.remoteCandidateId??null}));
  out.codecs=[...upRows,...downRows].filter(s=>s.type==='codec'&&/audio\/opus/i.test(s.mimeType||'')).map(s=>({id:s.id,mimeType:s.mimeType,payloadType:s.payloadType??null,clockRate:s.clockRate??null,channels:s.channels??null,sdpFmtpLine:s.sdpFmtpLine||''}));
 }catch(e){out.error={name:e?.name||'Error',message:e?.message||String(e)}}
 return out
}
async function collectDiagnosticsRuntime(app=null){
 let devices=[];
 try{devices=(await navigator.mediaDevices?.enumerateDevices?.()||[]).filter(d=>d.kind==='audioinput'||d.kind==='audiooutput').map(d=>({kind:d.kind,label:d.label||'',deviceId:d.deviceId||'',groupId:d.groupId||''}))}catch{}
 const selected=$('outDevice')?.value||'';
 const elementEventTotals=(app?.routes||[]).reduce((a,r)=>{for(const k of ['pause','playing','ended','error'])a[k]+=r.elementEvents?.[k]||0;return a},{pause:0,playing:0,ended:0,error:0});
 const activeRoutes=[...audioRoutes.values()];
 const routePauseCount=activeRoutes.reduce((n,r)=>n+(r.elementTransitions?.pause||0),0),routeResumeCount=activeRoutes.reduce((n,r)=>n+(r.elementTransitions?.resume||0),0);
 const currentlyPaused=activeRoutes.filter(r=>r.element?.paused).length;
 const routeSignals=activeRoutes.map(route=>{const p=peers.get(route.peerId);return {routeId:route.id,peerId:route.peerId,peerName:p?.name||route.peerName||'',kind:route.kind,speaking:!!p?.speaking,...(diagnosticsRouteSignal(route)||{rms:null,peak:null,rmsDb:null})}});
 const elementTransitions={pause:elementTransitionState.pause,resume:elementTransitionState.resume,firstPauseAt:elementTransitionState.firstPauseAt,firstResumeAt:elementTransitionState.firstResumeAt,lastAbnormalAt:elementTransitionState.lastAbnormalAt,lastAbnormalReason:elementTransitionState.lastAbnormalReason,currentlyPaused,activeRoutePauseCount:routePauseCount,activeRouteResumeCount:routeResumeCount,windowDelta:null};
 const routeCounters={created:routesCreated,replaced:routesReplaced,released:routesReleased,active:audioRoutes.size,windowDelta:null};
 const liveTracks={mic:!!tracks?.mic,screen:!!tracks?.screen,sound:!!tracks?.sound};
 // A pre-created empty RTCRtpTransceiver is dormant only when there is neither a
 // sender track nor a live local track (e.g. an active share waiting for its
 // first viewer is NOT dormant even though the sender has no track yet).
 const dormantSendTransceivers={};for(const k of slots)dormantSendTransceivers[k]=!!senders?.[k]&&!senders[k].track&&!liveTracks[k];
 let sendersInfo=null;
 try{sendersInfo={};for(const k of ['mic','sound','screen']){const s=senders?.[k];if(!s)continue;let params=null;try{params=s.getParameters?.()}catch{};sendersInfo[k]={trackSettings:(()=>{try{return s.track?.getSettings?.()||null}catch{return null}})(),encodings:params?.encodings||null}}}catch{}
 return {
  userAgent:navigator.userAgent||'',platform:navigator.platform||'',language:navigator.language||'',hardwareConcurrency:navigator.hardwareConcurrency??null,visibility:document.visibilityState,
  inputContextState:typeof ctx!=='undefined'?(ctx?.state??null):null,inputContextSampleRate:typeof ctx!=='undefined'?(ctx?.sampleRate??null):null,
  outputContextState:outputCtx?.state??null,routeCount:audioRoutes.size,routeCounters,elementEventTotals,elementPauseCount:elementEventTotals.pause,elementTransitions,liveTracks,dormantSendTransceivers,selectedOutput:selected,selectedOutputLabel:devices.find(d=>d.kind==='audiooutput'&&d.deviceId===selected)?.label||'',
  routeSignals,
  deviceChanges:audioDeviceChanges,devices,
  peers:[...peers.values()].map(p=>({peerId:p.id,name:p.name||'',isSelf:p===self,ch:p.ch??null,mic:!!p.mic,screen:!!p.screen,sound:!!p.sound,deaf:!!p.deaf,speaking:!!p.speaking,level:p.level??null,audioKinds:Object.keys(p.audioRoutes||{}).map(k=>({kind:k,routeLevel:p.audioRoutes[k]?.level,targetGain:p.audioRoutes[k]?.targetGain}))})),
  selfTrack:tracks?.mic?{id:tracks.mic.id,readyState:tracks.mic.readyState,enabled:tracks.mic.enabled,muted:tracks.mic.muted,settings:(()=>{try{return tracks.mic.getSettings?.()||null}catch{return null}})()}:null,
  senders:sendersInfo,
  elements:[...document.querySelectorAll('#audios audio')].map((a,i)=>({index:i,paused:a.paused,muted:a.muted,volume:a.volume,readyState:a.readyState,currentTime:a.currentTime,connected:a.isConnected,trackIds:(a.srcObject?.getAudioTracks?.()||[]).map(t=>t.id)}))
 }
}
// v18 schema 3 privacy filter: diagnostics may keep technical counters, but never
// peer names/ids, device identifiers/labels, IP addresses, local paths, tokens,
// room codes, credentials or raw audio. Applied before text/JSON export.
function diagnosticsSanitizeBundle(rawBundle){
 const clone=JSON.parse(JSON.stringify(rawBundle)),app=clone.app||{},runtime=clone.runtime||{},rtp=clone.rtp||{};
 const idMap=new Map(),nameMap=new Map(),routeMap=new Map();let peerSeq=0;
 const link=(id,name)=>{
  // Peer id is the authoritative identity. Names are only a fallback for
  // records without an id (nicknames are not unique in a room).
  let alias=id?idMap.get(id):(name?nameMap.get(name):null);
  if(!alias)alias='成员'+(++peerSeq);
  if(id&&!idMap.has(id))idMap.set(id,alias);
  if(name&&!nameMap.has(name))nameMap.set(name,alias);
  return alias;
 };
 const routes=[...(app.routes||[]),...(app.recentRoutes||[])];
 for(const r of routes){const alias=link(r.peerId,r.peerName),newId=alias+'-'+(r.kind||'audio');routeMap.set(r.routeId||r.id,newId);routeMap.set(r.id,newId)}
 for(const r of rtp.inbound||[])link(r.peerId,r.peerName);
 for(const p of runtime.peers||[])link(p.peerId,p.name);
 for(const p of runtime.peers||[]){const a=(p.peerId&&idMap.get(p.peerId))||(p.name&&nameMap.get(p.name))||'成员?';if(p.peerId)p.peerId=a;if(p.name)p.name=a}
 for(const r of routes){
  const alias=(r.peerId&&idMap.get(r.peerId))||(r.peerName&&nameMap.get(r.peerName))||'成员?';
  const newId=routeMap.get(r.routeId||r.id)||(alias+'-'+(r.kind||'audio'));
  if(r.peerId)r.peerId=alias;if(r.peerName)r.peerName=alias;
  r.id=newId;if('routeId' in r)r.routeId=newId;
 }
 for(const s of runtime.routeSignals||[]){const a=(s.peerId&&idMap.get(s.peerId))||(s.peerName&&nameMap.get(s.peerName))||null;if(s.peerId)s.peerId=a||'成员?';if(s.peerName&&a)s.peerName=a;if(s.routeId&&routeMap.has(s.routeId))s.routeId=routeMap.get(s.routeId)}
 for(const r of rtp.inbound||[]){const a=(r.peerId&&idMap.get(r.peerId))||(r.peerName&&nameMap.get(r.peerName))||null;if(r.peerId)r.peerId=a||'成员?';if(r.peerName&&a)r.peerName=a}
 // Device labels/ids: keep counts and kind only, never real names or stable ids.
 const devAlias=new Map();let inSeq=0,outSeq=0;
 const aliasDevice=(kind,label)=>{const key=(kind||'audio')+'|'+(label||'');if(!devAlias.has(key))devAlias.set(key,(kind==='audiooutput'?'输出设备':'输入设备')+(kind==='audiooutput'?++outSeq:++inSeq));return devAlias.get(key)};
 if(runtime.selectedOutputLabel!==undefined)runtime.selectedOutputLabel=aliasDevice('audiooutput',runtime.selectedOutputLabel);
 for(const d of runtime.devices||[]){if(typeof d.label==='string')d.label=aliasDevice(d.kind,d.label);if(d.deviceId)d.deviceId='<redacted-device-id>';if(d.groupId)d.groupId='<redacted-device-id>'}
 if(runtime.selectedOutput)runtime.selectedOutput='<redacted-device-id>';
 for(const o of app.outputs||[]){if(typeof o.label==='string')o.label=aliasDevice('audiooutput',o.label);if(o.deviceId)o.deviceId='<redacted-device-id>'}
 const redactSink=v=>typeof v==='string'&&v?'<redacted-device-id>':v;
 if(app.output){for(const k of ['sink','requestedSink','appliedSink','sinkId'])if(k in app.output)app.output[k]=redactSink(app.output[k]);if(app.output.sinkError&&app.output.sinkError.sink)app.output.sinkError.sink='<redacted-device-id>';for(const e of app.output.sinkEvents||[])if(e.requested)e.requested='<redacted-device-id>';for(const e of app.output.sinkErrors||[])if(e.sink)e.sink='<redacted-device-id>'}
 for(const r of routes){if(r.sink!==undefined)r.sink=redactSink(r.sink);if(r.sinkError&&r.sinkError.sink)r.sinkError.sink='<redacted-device-id>';for(const e of r.sinkEvents||[])if(e.requested)e.requested='<redacted-device-id>';for(const e of r.sinkErrors||[])if(e.sink)e.sink='<redacted-device-id>'}
 // Generic scrub: IPs, drive/home paths, credentials and room identifiers.
 // Peer-derived track ids (route.track.id, selfTrack.id, elements.trackIds,
 // inbound/raw trackIdentifier) are remapped to stable non-identifying aliases
 // so peer ids cannot be recovered from them; ICE username fragments are
 // ephemeral credentials and are redacted as well.
 const trackMap=new Map();let trackSeq=0;
 const trackAlias=id=>{if(!id)return id;if(!trackMap.has(id))trackMap.set(id,'track-'+(++trackSeq));return trackMap.get(id)};
 const ipv4=/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g;
 const ipv6=/(?<![0-9A-Fa-f:])(?:\[[0-9A-Fa-f:]{2,}\]|(?:[0-9A-Fa-f]{1,4}:){1,7}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?|::[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)(?![0-9A-Fa-f:])/g;
 const sensitive=/^(?:token|access|accesstoken|invite|invitetoken|authorization|password|passwd|secret|privatekey|room|roomcode|roomid|sessiontoken|cookie|headers)$/i;
 const cleanString=s=>{if(typeof s!=='string')return s;let x=s.replace(ipv4,'<redacted-ip>').replace(ipv6,'<redacted-ip>');x=x.replace(/[A-Za-z]:\\[^"'\r\n<]*/g,'<redacted-path>').replace(/\\\\[^"'\r\n<]+/g,'<redacted-path>').replace(/\/(?:Users|home|root|tmp)\/[^"'\r\n<]*/g,'<redacted-path>');return x};
 const walk=(obj,depth=0)=>{
  if(depth>40||!obj||typeof obj!=='object')return;
  if(Array.isArray(obj)){for(let i=0;i<obj.length;i++){const v=obj[i];if(typeof v==='string')obj[i]=cleanString(v);else if(v&&typeof v==='object')walk(v,depth+1)}return}
  for(const k of Object.keys(obj)){
   if(sensitive.test(k)){delete obj[k];continue}
   const v=obj[k];
   if((k==='usernameFragment'||k==='iceLocalUsernameFragment'||k==='iceRemoteUsernameFragment')&&typeof v==='string'){if(v)obj[k]='<redacted-ice-ufrag>';continue}
   if(k==='trackIdentifier'&&typeof v==='string'){if(v)obj[k]=trackAlias(v);continue}
   if(k==='trackIds'&&Array.isArray(v)){obj[k]=v.map(x=>typeof x==='string'&&x?trackAlias(x):x);continue}
   if(['address','ip','relatedAddress','relatedIp'].includes(k)&&typeof v==='string'){if(v!=='')obj[k]='<redacted-ip>';continue}
   if(['deviceId','groupId','sinkId'].includes(k)&&typeof v==='string'){if(v)obj[k]='<redacted-device-id>';continue}
   if(typeof v==='string')obj[k]=cleanString(v);else if(v&&typeof v==='object')walk(v,depth+1)
  }
 };
 walk(clone);
 for(const r of [...(app.routes||[]),...(app.recentRoutes||[])]){if(r.track&&typeof r.track==='object'&&typeof r.track.id==='string'&&r.track.id)r.track.id=trackAlias(r.track.id)}
 if(runtime.selfTrack&&typeof runtime.selfTrack.id==='string'&&runtime.selfTrack.id)runtime.selfTrack.id=trackAlias(runtime.selfTrack.id);
 clone.productionTouched=!!fixedClub;clone.realListening=false;
 clone.unverified=[
  {id:'real-device-listening',area:'真实设备与人耳听感',reason:'本诊断由网页运行时生成，不包含真实耳机/扬声器、真机蓝牙、声学回声或 AGC/降噪听感验收。'},
  {id:'rtp-audio-level',area:'RTP audioLevel',reason:'若 SFU/SDP 未协商 ssrc-audio-level，Chrome 的 audioLevel 可能为 0；请对照 routeSignals 与本机输出 RMS，不能据此判定无声。'},
  {id:'production-room',area:'生产房间/真实网络',reason:'本地自动化不得进入生产固定 club 房间；该字段仅表示诊断来源主机，不代表真实网络听感已验证。'}
 ];
 clone.privacy={sanitized:true,peerAliases:true,deviceAliases:true,ipRedacted:true,pathsRedacted:true,rawAudioStored:false,credentialsRedacted:true};
 return clone;
}
const DIAG_WINDOW_INBOUND=['packetsReceived','packetsLost','bytesReceived','jitterBufferDelay','jitterBufferEmittedCount','concealedSamples','silentConcealedSamples','concealmentEvents','fecPacketsReceived','fecPacketsDiscarded','totalSamplesReceived','insertedSamplesForDeceleration','removedSamplesForAcceleration'];
const DIAG_WINDOW_OUTBOUND=['packetsSent','bytesSent','retransmittedPacketsSent','retransmittedBytesSent','nackCount','pliCount','firCount','packetsDiscarded'];
function diagnosticsApplyWindow(bundle){
 const prev=diagPrevSample,now=bundle.rtp?.capturedAt||Date.now(),inMap=new Map(),outMap=new Map();
 for(const r of bundle.rtp?.inbound||[]){
  const k=String(r.ssrc??r.id??''),curr={};for(const f of DIAG_WINDOW_INBOUND)curr[f]=typeof r[f]==='number'?r[f]:null;
  const p=prev?.inbound?.get(k);
  if(p){const d={};for(const f of DIAG_WINDOW_INBOUND)d[f]=(curr[f]!=null&&p[f]!=null)?curr[f]-p[f]:null;d.jitterBufferDelayAvgMs=(d.jitterBufferEmittedCount>0&&d.jitterBufferDelay!=null)?Number((d.jitterBufferDelay/d.jitterBufferEmittedCount*1000).toFixed(3)):null;r.windowDelta=d}else r.windowDelta=null;
  inMap.set(k,curr);
 }
 for(const r of bundle.rtp?.outbound||[]){
  const k=String(r.ssrc??r.mid??r.id??''),curr={};for(const f of DIAG_WINDOW_OUTBOUND)curr[f]=typeof r[f]==='number'?r[f]:null;
  const p=prev?.outbound?.get(k);
  if(p){const d={};for(const f of DIAG_WINDOW_OUTBOUND)d[f]=(curr[f]!=null&&p[f]!=null)?curr[f]-p[f]:null;r.windowDelta=d}else r.windowDelta=null;
  outMap.set(k,curr);
 }
 const rc=bundle.runtime?.routeCounters;
 if(rc){const curr={created:rc.created,replaced:rc.replaced,released:rc.released,active:rc.active};rc.windowDelta=prev?.routeCounters?Object.fromEntries(Object.keys(curr).map(k=>[k,curr[k]-prev.routeCounters[k]])):null;var rcCurr=curr}
 const et=bundle.runtime?.elementTransitions;
 if(et){const curr={pause:et.pause,resume:et.resume};et.windowDelta=prev?.elementTransitions?{pause:curr.pause-prev.elementTransitions.pause,resume:curr.resume-prev.elementTransitions.resume}:null;var etCurr=curr}
 bundle.sampling={sequence:++diagSampleSeq,firstSample:!prev,previousCapturedAt:prev?.at??null,capturedAt:now,windowMs:prev?Math.max(0,now-prev.at):null};
 diagPrevSample={at:now,inbound:inMap,outbound:outMap,routeCounters:rcCurr||null,elementTransitions:etCurr||null};
 return bundle;
}
function formatRtpMetric(v,digits=3){return typeof v==='number'&&Number.isFinite(v)?String(Number(v.toFixed(digits))):'—'}
function formatDiagTime(v){return typeof v==='number'&&Number.isFinite(v)?new Date(v).toISOString():'—'}
function formatRtpDiagnosticsText(bundle){
 const lines=[],rtp=bundle.rtp||{},app=bundle.app||{},runtime=bundle.runtime||{},sampling=bundle.sampling||{},et=runtime.elementTransitions||{},rc=runtime.routeCounters||{};
 lines.push('');
 lines.push('===== WebRTC 音频 RTP 统计（'+new Date(rtp.capturedAt||Date.now()).toISOString()+'）=====');
 lines.push('诊断范围: schema='+bundle.schema+' · productionTouched='+!!bundle.productionTouched+' · realListening='+!!bundle.realListening+' · 已脱敏='+!!bundle.privacy?.sanitized+' · 采样序号='+(sampling.sequence??'—')+(sampling.firstSample?'（首样本，无窗口增量）':'（窗口 '+(sampling.windowMs??'—')+'ms）'));
 const ev=runtime.elementEventTotals||(app.routes||[]).reduce((a,r)=>{for(const k of ['pause','playing','ended','error'])a[k]+=r.elementEvents?.[k]||0;return a},{pause:0,playing:0,ended:0,error:0});
 lines.push('关键摘要: AudioContext 输出='+(app.output?.state??'—')+' · 输入='+(runtime.inputContextState??'—')+' · route 数量='+(app.activeRoutes??'—')+' · audio 元素事件 pause/playing/ended/error='+ev.pause+'/'+ev.playing+'/'+ev.ended+'/'+ev.error);
 lines.push('元素暂停/恢复配对: pause='+(et.pause??'—')+' · resume='+(et.resume??'—')+' · 当前暂停='+(et.currentlyPaused??'—')+' · 首次暂停='+formatDiagTime(et.firstPauseAt)+' · 首次恢复='+formatDiagTime(et.firstResumeAt)+' · 最后异常='+formatDiagTime(et.lastAbnormalAt)+(et.lastAbnormalReason?'（'+et.lastAbnormalReason+'）':''));
 lines.push('route 计数: 创建='+(rc.created??'—')+' · 替换='+(rc.replaced??'—')+' · 释放='+(rc.released??'—')+' · 活跃='+(rc.active??'—')+(rc.windowDelta?' · Δ窗口 创建/替换/释放='+rc.windowDelta.created+'/'+rc.windowDelta.replaced+'/'+rc.windowDelta.released:''));
 lines.push('本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）'+(runtime.routeSignals?.length?'：':'：—'));
 for(const s of runtime.routeSignals||[])lines.push('  ['+(s.kind||'audio')+'] '+(s.peerName||s.routeId)+' · RMS='+formatRtpMetric(s.rms,5)+' · RMS dB='+formatRtpMetric(s.rmsDb,2)+' · peak='+formatRtpMetric(s.peak,5)+' · speaking='+!!s.speaking);
 if(rtp.error)lines.push('RTP 读取错误: '+(rtp.error.name||'Error')+' · '+(rtp.error.message||''));
 lines.push('SDP audioLevel 扩展: offered='+!!rtp.sdp?.audioLevelOffered+' · negotiated='+!!rtp.sdp?.audioLevelNegotiated);
 lines.push('入站音频（远端 → 本机）:');
 if(rtp.inbound?.length){
  for(const r of rtp.inbound){
   const avg=r.jitterBufferDelayAvgMs??(r.jitterBufferDelay!=null&&r.jitterBufferEmittedCount>0?r.jitterBufferDelay/r.jitterBufferEmittedCount*1000:null);
   lines.push('  ['+(r.trackKind||'audio')+'] '+(r.peerName||r.trackIdentifier||r.id)+' · packetsLost='+formatRtpMetric(r.packetsLost,0)+' · jitter='+(typeof r.jitter==='number'?formatRtpMetric(r.jitter*1000,3)+'ms':'—')+' · jitterBufferDelay='+(typeof r.jitterBufferDelay==='number'?formatRtpMetric(r.jitterBufferDelay,4)+'s（累计）':'—')+(avg!=null?'（平均 '+formatRtpMetric(avg,2)+'ms）':'—')+' · jitterBufferDelayAvgMs='+formatRtpMetric(r.jitterBufferDelayAvgMs,3)+' · concealedSamples='+formatRtpMetric(r.concealedSamples,0)+' · silentConcealedSamples='+formatRtpMetric(r.silentConcealedSamples,0)+' · concealmentEvents='+formatRtpMetric(r.concealmentEvents,0)+' · audioLevel='+formatRtpMetric(r.audioLevel,5)+' · bytesReceived='+formatRtpMetric(r.bytesReceived,0)+' · packetsReceived='+formatRtpMetric(r.packetsReceived,0));
   if(r.windowDelta)lines.push('    Δ窗口: packetsReceived='+formatRtpMetric(r.windowDelta.packetsReceived,0)+' · packetsLost='+formatRtpMetric(r.windowDelta.packetsLost,0)+' · bytesReceived='+formatRtpMetric(r.windowDelta.bytesReceived,0)+' · concealedSamples='+formatRtpMetric(r.windowDelta.concealedSamples,0)+' · silentConcealedSamples='+formatRtpMetric(r.windowDelta.silentConcealedSamples,0)+' · jitterBufferDelayAvgMs='+formatRtpMetric(r.windowDelta.jitterBufferDelayAvgMs,3));
  }
 }else lines.push('  （无入站 RTP 数据：可能尚未收到媒体，或浏览器未提供）');
 lines.push('出站音频（本机 → 远端）:');
 if(rtp.outbound?.length){
  for(const r of rtp.outbound){lines.push('  ['+(r.senderKind||r.mid||'audio')+'] bytesSent='+formatRtpMetric(r.bytesSent,0)+' · packetsSent='+formatRtpMetric(r.packetsSent,0)+' · retransmittedPacketsSent='+formatRtpMetric(r.retransmittedPacketsSent,0)+' · nackCount='+formatRtpMetric(r.nackCount,0)+' · targetBitrate='+formatRtpMetric(r.targetBitrate,0));if(r.windowDelta)lines.push('    Δ窗口: bytesSent='+formatRtpMetric(r.windowDelta.bytesSent,0)+' · packetsSent='+formatRtpMetric(r.windowDelta.packetsSent,0)+' · retransmittedPacketsSent='+formatRtpMetric(r.windowDelta.retransmittedPacketsSent,0))}
 }else lines.push('  （无出站 RTP 数据）');
 if(rtp.remoteInbound?.length)for(const r of rtp.remoteInbound)lines.push('远端接收报告: fractionLost='+formatRtpMetric(r.fractionLost,4)+' · roundTripTime='+(typeof r.roundTripTime==='number'?formatRtpMetric(r.roundTripTime*1000,1)+'ms':'—')+' · jitter='+(typeof r.jitter==='number'?formatRtpMetric(r.jitter*1000,3)+'ms':'—'));
 if(rtp.candidatePairs?.length)for(const c of rtp.candidatePairs)lines.push('候选对: currentRoundTripTime='+(typeof c.currentRoundTripTime==='number'?formatRtpMetric(c.currentRoundTripTime*1000,1)+'ms':'—')+' · availableOutgoingBitrate='+formatRtpMetric(c.availableOutgoingBitrate,0)+' · availableIncomingBitrate='+formatRtpMetric(c.availableIncomingBitrate,0));
 if(bundle.unverified?.length){lines.push('');lines.push('未验证范围（本诊断不代表以下项目已验收）:');for(const u of bundle.unverified)lines.push('  - '+(u.area||u.id)+': '+(u.reason||''))}
 return lines.join('\n')
}
async function buildAudioDiagnosticsBundleInner(){
 const app=audioDiagnostics();
 let rtp=null;
 try{rtp=await collectRtpAudioStats()}catch(e){rtp={capturedAt:Date.now(),capturedAtIso:new Date().toISOString(),inbound:[],outbound:[],remoteInbound:[],candidatePairs:[],codecs:[],sdp:{audioLevelOffered:false,audioLevelNegotiated:false},error:{name:e?.name||'Error',message:e?.message||String(e)},raw:{up:[],down:[]}}}
 const runtime=await collectDiagnosticsRuntime(app);
 const bundle={schema:3,kind:'soundisle-web-audio-diagnostics',version:AUDIO_TEST_TAG,cacheVersion:AUDIO_CACHE_VERSION,generatedAt:Date.now(),generatedAtIso:new Date().toISOString(),app,runtime,rtp};
 const sanitized=diagnosticsSanitizeBundle(bundle);
 diagnosticsApplyWindow(sanitized);
 sanitized.diagnosticsText=audioDiagnosticsText(sanitized.app)+'\n'+formatRtpDiagnosticsText(sanitized);
 return sanitized
}
function buildAudioDiagnosticsBundle(){
 const run=diagBuildChain.then(buildAudioDiagnosticsBundleInner);
 diagBuildChain=run.catch(()=>{});
 return run
}
function downloadDiagnosticsBundle(bundle){
 const d=new Date(bundle.generatedAt||Date.now()),p=n=>String(n).padStart(2,'0');
 const stamp=d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+'-'+p(d.getHours())+p(d.getMinutes())+p(d.getSeconds());
 const name='soundisle-'+(bundle.version||'web')+'-diagnostics-'+stamp+'.json';
 try{
  const blob=new Blob([JSON.stringify(bundle,null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=name;a.style.display='none';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000)
 }catch(e){toast('无法下载诊断文件：'+(e?.message||e))}
 return name
}
// Every visible/copyable/exported diagnostics text is built from the sanitized
// schema-3 bundle. Never fall back to raw audioDiagnosticsText() here: it still
// contains real peer names and device ids, and a periodic refresh could
// overwrite the sanitized text shown after an export.
let diagBusy=0,diagRenderSeq=0;
async function renderAudioDiagnostics(){
 if(diagBusy)return;
 const pre=$('audioDiagText');if(!pre)return;
 const seq=++diagRenderSeq;
 try{
  const bundle=await buildAudioDiagnosticsBundle();
  if(seq!==diagRenderSeq)return;
  pre.textContent=bundle.diagnosticsText;
  const stamp=$('audioDiagUpdated');if(stamp)stamp.textContent='更新于 '+new Date().toLocaleTimeString()+' · 已脱敏；复制/导出包含实时 RTP 统计';
 }catch(e){
  if(seq!==diagRenderSeq)return;
  console.warn('诊断刷新失败，已隐藏未脱敏内容',e);
  pre.textContent='诊断生成失败（已隐藏未脱敏内容），请稍后重试或使用“导出诊断”。';
  const stamp=$('audioDiagUpdated');if(stamp)stamp.textContent='生成失败 · 于 '+new Date().toLocaleTimeString();
 }
}
let diagRenderPending=false;
function scheduleDiagnostics(){
 if(diagRenderPending)return;
 diagRenderPending=true;
 setTimeout(()=>{diagRenderPending=false;if($('modal')?.open&&formKind==='prefs')renderAudioDiagnostics()},120);
}
setInterval(()=>{if($('modal')?.open&&formKind==='prefs')renderAudioDiagnostics()},1000);
// Some synthetic/local tracks switch readyState to 'ended' without firing an event; release them too.
setInterval(()=>{
 if(!audioRoutes.size)return;
 for(const route of [...audioRoutes.values()]){
  const t=route.track;
  if(t&&t.readyState==='ended'){
   const p=peers.get(route.peerId);
   if(p&&p.tracks?.[route.kind]===t)attach(p,route.kind,null);
   else if(p)releaseAudioRoute(p,route.kind,'track-ended');
  }
 }
},400);
$('audioDiagRefresh').onclick=()=>renderAudioDiagnostics();
$('audioDiagCopy').onclick=async()=>{
 const btn=$('audioDiagCopy');if(!btn||btn.dataset.busy==='1')return;
 btn.dataset.busy='1';diagBusy++;
 try{
  let bundle;
  try{bundle=await buildAudioDiagnosticsBundle()}
  catch(e){console.warn('完整诊断采集失败，拒绝复制未脱敏文本',e);toast('诊断生成失败，未复制未脱敏文本；请稍后重试或使用“导出诊断”。');return}
  diagRenderSeq++;
  const text=bundle.diagnosticsText;
  $('audioDiagText').textContent=text;
  try{
   await navigator.clipboard.writeText(text);
   btn.textContent='已复制';setTimeout(()=>{if($('audioDiagCopy'))$('audioDiagCopy').textContent='复制'},1600)
  }catch{
   try{const range=document.createRange();range.selectNodeContents($('audioDiagText'));const sel=getSelection();sel.removeAllRanges();sel.addRange(range);toast('已选中诊断文本，请按 Ctrl+C 复制。')}
   catch{toast('复制失败，请手动选择诊断文本。')}
  }
 }finally{delete btn.dataset.busy;setTimeout(()=>{diagBusy=Math.max(0,diagBusy-1)},2500)}
};
$('audioDiagExport').onclick=async()=>{
 const btn=$('audioDiagExport');if(!btn||btn.dataset.busy==='1')return;
  btn.dataset.busy='1';diagBusy++;const old=btn.textContent;btn.disabled=true;btn.textContent='导出中…';
  try{
  const bundle=await buildAudioDiagnosticsBundle();
  diagRenderSeq++;
  const name=downloadDiagnosticsBundle(bundle);
  $('audioDiagText').textContent=bundle.diagnosticsText;
  const stamp=$('audioDiagUpdated');if(stamp)stamp.textContent='已生成 '+name+' · 于 '+new Date().toLocaleTimeString();
  toast('声音诊断已生成（已脱敏：不含昵称/设备标识/IP/本地路径；仅发给项目团队）；如未自动下载，请复制文本框');
 }catch(e){toast('导出诊断失败：'+(e?.message||e))}
 finally{delete btn.dataset.busy;btn.disabled=false;btn.textContent=old;setTimeout(()=>{diagBusy=Math.max(0,diagBusy-1)},2500)}
};
window.soundIsleAudioDebug={
 get outputCtx(){return outputCtx},
 get audioBus(){return audioBus},
 get audioLimiter(){return audioLimiter},
 get outputGuard(){return audioOutputGuard},
 get audioOutputGuard(){return audioOutputGuard},
 get routes(){return [...audioRoutes.values()]},
 get history(){return audioRouteHistory.slice()},
 diagnostics:audioDiagnostics,stats:audioRouteStats,diagnosticsFull:buildAudioDiagnosticsBundle
};
function paint(p){
 if(!room||!self||peers.get(p.id)!==p)return;
 let label=p.name+(p===self?' (我)':'');
 p.main.chip.replaceChildren(icon(p.mic?'mic':'mute'),label);
 p.share.chip.replaceChildren(icon('screen'),label+' · 屏幕');
 for(let [k,tile] of [['screen',p.share]]){
 let v=!!(p[k]&&p.tracks[k]);tile.video.hidden=!v;tile.face.hidden=v;
 [...tile.box.querySelectorAll('button')].forEach(b=>b.hidden=!v)
 }
 updateShareAudio(p);
 if(p.ch===self.ch){
 if(!p.main.box.isConnected)$('tiles').append(p.main.box);
 if(p.screen&&(p===self?showPreview():p.id===watching)){if(!p.share.box.isConnected)$('shares').append(p.share.box)}else p.share.box.remove()
 }else{p.main.box.remove();p.share.box.remove()}
 $('shares').hidden=!$('shares').childElementCount
}
let watching='',watchEpoch=0;
function streamChoices(){
 const box=$('streams'),nodes=[];
 for(let p of peers.values()){
 if(p===self||p.ch!==self.ch||!p.screen)continue;
 let active=p.id===watching,b=button('screen','观看共享',()=>watch(active?'':p.id));
 b.classList.toggle('on',active);b.append((active?'停止观看 · ':'观看 · ')+p.name);nodes.push(b)
 }
 box.replaceChildren(...nodes);box.hidden=!nodes.length
}
function watch(id){
 watchEpoch++;
 let old=peers.get(watching);watching=id;send('watch',{text:id});
 if(old){attach(old,'screen',null);attach(old,'sound',null);old.share.fps.textContent='';paint(old)}
 if(id)paint(peers.get(id));streamChoices()
}
function checkViewer(p,s,prev,fps){
 const old=prev?.get(s.id);
 if(!old||p.id!==watching||document.hidden){p.stalls=0;return}
 const dt=(s.timestamp-old.timestamp)/1000;
 const incoming=(s.bytesReceived-old.bytesReceived)/dt;
 const damaged=s.packetsLost>old.packetsLost||s.pliCount>old.pliCount||s.framesDropped>old.framesDropped;
 const stalled=dt>.35&&dt<3&&fps<=2&&(incoming>50000||damaged);
 p.stalls=stalled?(p.stalls||0)+1:0;
 if(p.stalls<3||Date.now()<(p.retryWatchAfter||0))return;
 p.stalls=0;p.retryWatchAfter=Date.now()+30000;
 const generation=gen;
 watch('');const ticket=watchEpoch;
 toast('画面解码停滞，正在重新订阅共享。语音保持连接。');
 setTimeout(()=>{
  if(ticket===watchEpoch&&room&&generation===gen&&peers.get(p.id)===p&&p.screen&&p.ch===self.ch)watch(p.id)
 },650)
}
const CAPTURE_RECOVERY_SAMPLES=20,CAPTURE_RECOVERY_BACKOFF_MS=60000,CAPTURE_SWITCH_COOLDOWN_MS=25000,BALANCE_CLEAR_SAMPLES=10,RESOLUTION_STUCK_MS=6000,RESOLUTION_KICK_BACKOFF_MS=60000,RESOLUTION_KICK_HOLD_MS=15000;
function stableCaptureAtFloor(captured,sent,reason){
 const c=Number(captured),n=Number(sent);
 return Number.isFinite(c)&&c>=40&&Number.isFinite(n)&&n>=Math.min(40,c*.85)&&reason==='none'
}
// Chrome can wedge the capture at a low resolution after local CPU or bandwidth pressure.
// Switching the sender out of maintain-framerate and back clears its adaptation restrictions.
function watchResolutionRecovery(track,s,encodedBitrate,target,availableBitrate){
 const now=Date.now(),height=Number(s.frameHeight),planned=track.captureFallbackH||track.scaled||target.h,targetBitrate=Number(s.targetBitrate);
 const low=height>0&&planned>0&&height<=planned*.8;
 const budgeted=Number.isFinite(encodedBitrate)&&Number.isFinite(targetBitrate)&&targetBitrate>0;
 const belowBudget=budgeted&&encodedBitrate<targetBitrate*.8;
 const headroom=budgeted&&Number.isFinite(availableBitrate)&&availableBitrate>=Math.max(targetBitrate*1.5,1000000)&&encodedBitrate>=targetBitrate*.8;
 const stuck=low&&s.qualityLimitationReason==='bandwidth'&&(belowBudget||headroom);
 if(!stuck){track.resolutionStuckSince=0;track.resolutionStuckHeight=0;return}
 if(track.resolutionStuckSince&&height>track.resolutionStuckHeight){track.resolutionStuckSince=now;track.resolutionStuckHeight=height;return}
 if(!track.resolutionStuckSince){track.resolutionStuckSince=now;track.resolutionStuckHeight=height;return}
 if(now-track.resolutionStuckSince<RESOLUTION_STUCK_MS||now-(track.resolutionKickAt||0)<RESOLUTION_KICK_BACKOFF_MS)return;
 if(track.resolutionKickTuning||track.tuning||track.captureTuning)return;
 kickResolutionRecovery(track)
}
async function kickResolutionRecovery(track){
 const s=senders.screen,keep=track.scene==='text'?'maintain-resolution':'maintain-framerate';
 if(!s||track!==tracks.screen)return;
 track.resolutionKickTuning=true;
 try{
  const params=s.getParameters();
  if(!params.encodings?.length){track.resolutionKickAt=Date.now();return}
  params.degradationPreference='balanced';
  await s.setParameters(params);
  const back=s.getParameters();
  back.degradationPreference=keep;
  await s.setParameters(back);
  if(track!==tracks.screen||senders.screen!==s)return;
  const now=Date.now();
  track.resolutionKickAt=now;track.resolutionStuckSince=0;track.resolutionStuckHeight=0;track.resolutionKickHoldUntil=now+RESOLUTION_KICK_HOLD_MS;
  track.balance=false;track.balanceGood=0;
  await limit('screen');
  toast('画面分辨率长时间卡在低档，已尝试恢复发送画质。')
 }catch{
  track.resolutionKickAt=Date.now();
  try{const params=s.getParameters();params.degradationPreference=keep;await s.setParameters(params)}catch{try{await limit('screen')}catch{}}
 }finally{track.resolutionKickTuning=false}
}
function checkSender(track,s,captured,sent,encodedBitrate,availableBitrate){
 const target=profiles[track.profile];
 if(!target||target.f<60||track.scene==='text'||track.tuning||track.captureTuning||track!==tracks.screen||track.waiting)return;
 watchResolutionRecovery(track,s,encodedBitrate,target,availableBitrate);
 const numericCaptured=Number(captured);
 const active=Number.isFinite(encodedBitrate)&&encodedBitrate>=Math.max(120000,target.b*.10);
 const currentH=track.getSettings().height||target.h;
 const deepStep=!!track.captureFallbackH&&currentH>560&&target.h>720;
 const need=deepStep?12:8;
 const lowCapture=Number.isFinite(numericCaptured)&&numericCaptured>0&&numericCaptured<40&&active&&s.qualityLimitationReason!=='bandwidth'&&!track.balance;
 track.captureSlow=lowCapture?(track.captureSlow||0)+1:0;
 if(!lowCapture)track.captureFloorNotMet=false;
 const sinceSwitch=Date.now()-(track.captureChangedAt||0);
 if(track.captureSlow>=need&&sinceSwitch>=CAPTURE_SWITCH_COOLDOWN_MS){
  track.captureSlow=0;
  lowerCaptureForFrameRate(track,target);
  return
 }
 if(track.balance){
  const clear=s.qualityLimitationReason!=='bandwidth'&&Number.isFinite(numericCaptured)&&numericCaptured>0;
  track.balanceGood=clear?(track.balanceGood||0)+1:0;
  if(track.balanceGood>=BALANCE_CLEAR_SAMPLES){track.balance=false;track.balanceGood=0;limit('screen')}
 }
 if(!track.balance&&!track.resolutionKickTuning&&Date.now()>=(track.resolutionKickHoldUntil||0)&&s.frameHeight&&s.frameHeight<Math.min(target.h*.65,600)&&s.qualityLimitationReason==='bandwidth'){
  track.balance=true;track.balanceGood=0;track.scaled=0;track.slow=0;limit('screen');return
 }
 if(track.captureFallbackH){
  const stable=stableCaptureAtFloor(captured,sent,s.qualityLimitationReason);
  track.captureGood=stable?(track.captureGood||0)+1:0;
  if(track.captureGood>=CAPTURE_RECOVERY_SAMPLES&&sinceSwitch>=CAPTURE_SWITCH_COOLDOWN_MS&&Date.now()>=(track.captureRecoveryRetryAt||0)){track.captureGood=0;restoreCaptureForFrameRate(track,target)}
  return
 }
 if(track.scaled){
  const doubleReduced=s.frameHeight&&s.frameHeight<track.scaled*.8;
  const stable=stableCaptureAtFloor(captured,sent,s.qualityLimitationReason);
  track.good=stable?(track.good||0)+1:0;
  if(doubleReduced||track.good>=CAPTURE_RECOVERY_SAMPLES){
   track.scaled=0;track.good=0;track.slow=0;track.retryScaleAfter=Date.now()+30000;
   limit('screen')
  }
  return
 }
 if(Date.now()<(track.retryScaleAfter||0)||s.frameHeight<(track.getSettings().height||target.h)*.90||s.qualityLimitationReason==='bandwidth'){track.slow=0;return}
 const constrained=s.qualityLimitationReason==='cpu'||s.qualityLimitationReason==='bandwidth';
 const moving=captured>=Math.min(45,target.f*.8);
 const behind=sent<Math.min(captured*.84,target.f*.8);
 track.slow=(moving&&behind||constrained&&captured>=22&&sent<target.f*.65||captured>=25&&captured<=33&&sent<=33&&s.frameHeight>800)?(track.slow||0)+1:0;
 if(track.slow<2||!s.frameHeight||s.frameHeight<=540)return;
 track.scaled=s.frameHeight>800?720:540;
 limit('screen');
}
async function lowerCaptureForFrameRate(track,target){
 if(track.captureTuning||track.tuning||track!==tracks.screen)return;
 track.captureTuning=true;
 const currentH=track.getSettings().height||target.h;
 const h=currentH>800?720:currentH>560?540:0,w=Math.round(h*16/9);
 if(!h){track.captureTuning=false;if(!track.captureFloorNotMet){track.captureFloorNotMet=true;toast('最低采集分辨率下采集帧率仍偏低；已保持目标帧率，当前采集源受限。')}return}
 const apply=withFloor=>track.applyConstraints({height:{ideal:h,max:h},width:{ideal:w,max:w},frameRate:target.f>=60?(withFloor?{ideal:target.f,min:40,max:target.f}:{ideal:target.f,max:target.f}):{ideal:target.f,max:target.f}});
 try{
  try{await apply(true)}catch{await apply(false)}
  if(track!==tracks.screen)return;
  track.frameFallback=true;track.captureFallbackH=h;track.scaled=h;track.captureSlow=0;track.captureFloorNotMet=false;track.captureGood=0;track.captureChangedAt=Date.now();
  track.resolutionStuckSince=0;track.resolutionStuckHeight=0;
  if(track.captureRecoveryAttempted)track.captureRecoveryRetryAt=Date.now()+CAPTURE_RECOVERY_BACKOFF_MS;
  await limit('screen');
  toast('采集帧率偏低，已降低采集分辨率并保持目标帧率。')
 }catch{toast('采集源无法通过降分辨率提高帧率，请改用无边框窗口共享。')}
 finally{track.captureTuning=false}
}
async function restoreCaptureForFrameRate(track,target){
 if(track.captureTuning||track.tuning||track!==tracks.screen||Date.now()<(track.captureRecoveryRetryAt||0))return;
 track.captureTuning=true;
 try{
  const currentH=track.getSettings().height||target.h;
  if(currentH>=target.h){
   track.captureFallbackH=0;track.scaled=0;track.frameFallback=false;track.captureGood=0;
   return
  }
  const h=currentH<=540?Math.min(720,target.h):target.h,w=Math.round(h*16/9);
  const apply=withFloor=>track.applyConstraints({height:{ideal:h,max:h},width:{ideal:w,max:w},frameRate:target.f>=60?(withFloor?{ideal:target.f,min:40,max:target.f}:{ideal:target.f,max:target.f}):{ideal:target.f,max:target.f}});
  try{
   try{await apply(true)}catch{await apply(false)}
  }catch{track.captureRecoveryRetryAt=Date.now()+CAPTURE_RECOVERY_BACKOFF_MS;return}
  if(track!==tracks.screen)return;
  track.captureRecoveryAttempted=true;
  track.captureFallbackH=h<target.h?h:0;
  track.scaled=h<target.h?h:0;
  track.frameFallback=h<target.h;
  track.captureChangedAt=Date.now();track.good=0;track.captureGood=0;track.captureSlow=0;track.captureFloorNotMet=false;track.resolutionStuckSince=0;track.resolutionStuckHeight=0;
  await limit('screen');
  if(h===target.h)toast('采集已稳定，已恢复采集分辨率。')
 }finally{track.captureTuning=false}
}
async function frameInfo(){
 try{for(let [p,pc,type] of [[self,up,'outbound-rtp'],[peers.get(watching),down,'inbound-rtp']]){
 if(!p?.screen||!pc)continue;
 const track=p.tracks.screen;if(!track||track.waiting||document.hidden&&p!==self)continue;
 const stats=await pc.getStats();
 if(p.tracks.screen!==track||track.waiting||!room)continue;
 const out=p===self;
 const s=[...stats.values()].find(s=>s.type===type&&s.kind==='video'&&(out||!s.trackIdentifier||s.trackIdentifier===track.id));
 if(!s)continue;
 const src=out?stats.get(s.mediaSourceId):null;
 const prev=p.share.sample;
 const rate=(s,key)=>{
  if(!s)return '…';
  const a=prev?.get(s?.id);
  if(!a||s[key]==null||a[key]==null||s.timestamp<=a.timestamp)return s.framesPerSecond==null?'…':Math.round(s.framesPerSecond);
  return Math.max(0,Math.round((s[key]-a[key])*1000/(s.timestamp-a.timestamp)))
 };
 const streamBitrate=s=>{
  if(!s||s.bytesSent==null)return null;
  const a=prev?.get(s.id);
  if(!a||a.bytesSent==null||s.timestamp<=a.timestamp)return null;
  return Math.max(0,(s.bytesSent-a.bytesSent)*8000/(s.timestamp-a.timestamp))
 };
 p.share.sample=stats;
 const size=s.frameHeight?s.frameWidth+'×'+s.frameHeight+' · ':'';
 const label=p.share.fps;
 if(out){
  const target=profiles[track.profile]?.f;
  const cap=track.getSettings().frameRate;
  const issue={cpu:'本机编码受限，可降低帧率/分辨率',bandwidth:'带宽受限，已自动取舍',other:'其他编码限制'}[s.qualityLimitationReason];
  const captured=rate(src,'frames'),sent=rate(s,'framesEncoded'),encodedBitrate=streamBitrate(s);
  const pairs=[...stats.values()].filter(v=>v.type==='candidate-pair'&&v.state==='succeeded'&&Number.isFinite(v.availableOutgoingBitrate));
  const availableBitrate=pairs.length?Math.max(...pairs.map(v=>v.availableOutgoingBitrate)):null;
  checkSender(track,s,captured,sent,encodedBitrate,availableBitrate);
  const fanoutCapped=!!track.viewers&&Math.floor(SHARE_EGRESS_BUDGET/Math.max(1,track.viewers))<profiles[track.profile].b;
  const note=[cap&&cap+1<target?'采集设置 '+Math.round(cap):'',issue,fanoutCapped?'多人观看限码率':'',track.frameFallback?'优先保帧':'',track.balance?'清晰度保护':'',track.scaled?'自动降分辨率':''].filter(Boolean).join(' · ');
  label.textContent=size+'目标 '+target+' · 采集 '+captured+' · 发送 '+sent+' fps'+(note?' · '+note:'');
  label.title='采集和发送为浏览器统计值。画面静止时帧率可能下降。';
  const codec=stats.get(s.codecId)?.mimeType?.split('/')[1]||'协商中';
  const efficient=s.powerEfficientEncoder===true?' · 低功耗编码':'';
  $('shareStats').textContent=codec+efficient+' · '+label.textContent;
  $('shareStats').title=[s.encoderImplementation||'浏览器未报告编码器型号','当前场景：'+sceneName(track.scene),'实际帧率和清晰度还受采集源、本机资源、网络与观看人数影响；本机资源释放后会自动尝试恢复'].join('；');
 }else{
  const fps=rate(s,'framesDecoded');
  checkViewer(p,s,prev,fps);
  label.textContent=size+'接收解码 '+fps+' fps';
  label.title='累计丢包 '+(s.packetsLost??'—')+'，累计丢帧 '+(s.framesDropped??'—')
 }
 }}catch{}
}
function list(){
 streamChoices();
 $('peopleTab').textContent='小队 · '+peers.size+'/30';let nodes=[];
 room.names.forEach((name,i)=>{
 let group=[...peers.values()].filter(p=>p.ch===i),active=i===self.ch;
 let line=el('div','squad'+(active?' active':''));
 let enter=el('button','enterSquad');
 enter.setAttribute('aria-pressed',String(active));enter.title=(active?'当前小队 · ':'加入 · ')+name;
 enter.append(icon('head'),el('span','squadName',name),el('span','squadCount',group.length+'人'));
 enter.onclick=()=>switchSquad(i);
 line.append(enter);
 if(room.manager){
 let edit=button('edit','修改队名 · '+name,()=>{editing=i;modal('renameForm');$('squadName').select()});
 edit.className='editSquad';edit.setAttribute('aria-label',edit.title);line.append(edit)
 }
 nodes.push(line);
 for(let p of group){
 let row=el('div','person');row.append(avatar(p.avatar),el('span','',p.name+(p===self?' (我)':'')));
 if(p.deaf)row.append(icon('silent'));if(p.screen)row.append(icon('screen'));
 let b=icon(p.mic?'mic':'mute');b.style.color=p.mic?'var(--lime)':'#8c8fa3';row.append(b);
 if(p!==self&&i===self.ch){
 let vol=button('volume','调整成员音量',()=>{let range=el('input');range.type='range';range.min=0;range.max=200;range.value=p.level*100;range.title='成员语音音量（100% 为默认，最高 200%）';
 range.oninput=()=>{p.level=range.value/100;if(p.audios.mic)setAudioGain(p.audios.mic,p.level)};row.after(range);range.focus();range.onblur=()=>range.remove()});
 row.append(vol)}
 nodes.push(row)
 }});
 $('people').replaceChildren(...nodes)
}
function state(){
 if(!room||!self)return;
 let ptt=$('mode').value==='hold',mic=!!tracks.mic&&(!ptt||held);
 if(tracks.mic)tracks.mic.enabled=mic;
 let flags={mic,screen:!!tracks.screen,sound:!!tracks.sound,ptt:ptt&&!!tracks.mic,deaf};
 $('usage').hidden=$('shareStats').hidden=!tracks.screen;
 if(!tracks.screen)$('usage').textContent='正在统计共享流量…';
 Object.assign(self,flags);send('state',flags);paint(self);list();
 for(let [key,ic,label,on] of [['mic',tracks.mic?'mic':'mute',!tracks.mic?'开麦':ptt?mic?'说话中':'按右 Ctrl':'静音',!!tracks.mic],['deaf',deaf?'silent':'head',deaf?'声音已关':'声音已开',!deaf],['screen','screen',tracks.screen?'停止共享':'共享屏幕',!!tracks.screen]]){
 let b=$(key);b.replaceChildren(icon(ic),label);b.className=on?'on':key==='mic'||key==='deaf'?'off':'';
 if(key==='deaf'){b.title=deaf?'点击开启队友语音和共享声音':'点击关闭队友语音和共享声音';b.setAttribute('aria-pressed',String(!deaf))}
 }
}
async function replace(k,t){
 let old=tracks[k];if(old!==t&&old){stopInput(old)}
 tracks[k]=t;if(k==='mic'&&!t)held=false;
 if(k==='screen'&&t){
  t.waiting=$('pauseUnused').checked;t.viewers=0;
  $('shareStats').textContent=t.waiting?'等待观众 · 暂停发送，屏幕采集仍在进行':'正在准备画面…'
 }
 if(t){t.onended=()=>{if(tracks[k]===t){replace(k,null);if(k!=='screen')toast('设备采集已停止，请检查设备后重新开启。')}};if(k==='mic')t.enabled=$('mode').value!=='hold'||held}
 if(k==='screen'&&!t&&tracks.sound)replace('sound',null);
 attach(self,k,t);state();
 if(k==='mic'&&t){resumeRemotePlayback();for(const delay of [350,1200])setTimeout(()=>{if(room)resumeRemotePlayback()},delay)}
 try{await senders[k]?.replaceTrack(publishingTrack(k))}catch{if(room)recover()}
}
async function toggle(k,force=false){
 let session=room;
 if(!session||$(k).disabled)return;
 if(tracks[k]&&!force)return replace(k,null);
 $(k).disabled=true;
 try{
 if(k==='screen'){
 let quality=$('quality').value,{h,f}=profiles[quality];
 if(!navigator.mediaDevices.getDisplayMedia)throw Error('请在电脑端 Chrome 或 Edge 中共享屏幕。');
 let s=await navigator.mediaDevices.getDisplayMedia({video:{height:{ideal:h,max:h},width:{ideal:Math.round(h*16/9),max:Math.round(h*16/9)},frameRate:{ideal:f,max:f}},audio:true});
 if(session!==room){s.getTracks().forEach(t=>t.stop());return}
 let t=s.getVideoTracks()[0];await tuneCapture(t,quality);
 if(session!==room||t.readyState==='ended'){s.getTracks().forEach(t=>t.stop());return}
 await replace('screen',t);
 if(s.getAudioTracks().length&&session===room)await replace('sound',s.getAudioTracks()[0]);
 limit('screen');limit('sound')
 }else{let t=await getTrack(k);if(session!==room){stopInput(t);return}await replace(k,t);limit(k)}
 }catch(e){if($('modal').open)formError(errorText(e));else toast(errorText(e))}finally{$(k).disabled=false}
}
for(let k of ['mic','screen'])$(k).onclick=()=>toggle(k);
$('deaf').onclick=()=>{
 deaf=!deaf;
 for(const route of audioRoutes.values()){
  const a=route.element;if(!a)continue;
  applyRouteGain(route);
  playRemoteAudio(a)
 }
 if(deaf){$('unlock').hidden=true;unlockRequired=false;unlockArmed=false;clearTimeout(unlockCheckTimer)}
 state();scheduleDiagnostics()
};
$('mode').onchange=()=>{held=false;state()};$('noise').onchange=()=>setNoise($('noise').checked);
for(let [x,y] of [['micSelect','inDevice'],['inDevice','micSelect']])$(x).onchange=()=>{$(y).value=$(x).value;stopTest();if(tracks.mic)toggle('mic',true)};
async function chooseOutputDevice(value,reason='select'){
 $('outDevice').value=value;if($('speakerSelect'))$('speakerSelect').value=value;
 stopReplay();
 if(monitorPlayer){stopMonitor();toast('输出已更改，请戴好耳机后重新开启耳返。')}
 await setOutputDevice(value,{reason});
 scheduleDiagnostics();
}
$('speakerSelect').onchange=()=>chooseOutputDevice($('speakerSelect').value);
$('outDevice').onchange=()=>chooseOutputDevice($('outDevice').value);
$('homeNoise').onchange=()=>setNoise($('homeNoise').checked);
function key(d){if($('mode').value==='hold'&&held!==d&&tracks.mic){held=d;state()}}
window.onkeydown=e=>{if(e.code==='ControlRight'&&!hello.globalKey)key(true)};
window.onkeyup=e=>{if(e.code==='ControlRight'&&!hello.globalKey)key(false)};
window.onblur=()=>{if(!hello.globalKey)key(false)};
const profiles={
 540:{h:540,f:15,b:700000},720:{h:720,f:30,b:1500000},1080:{h:1080,f:30,b:3000000},
 fast:{h:720,f:60,b:2800000},full:{h:1080,f:60,b:4500000},
 quick:{h:720,f:90,b:4000000},ultra:{h:1080,f:90,b:7000000}
};
// The SFU relays one source to every viewer without transcoding. Reserve about a
// quarter of the 200 Mbps server uplink for audio, retransmissions and bursts,
// then spread the rest across the viewers of this share.
const SHARE_EGRESS_BUDGET=150000000;
function shareSceneKey(value){return value==='text'?'text':'motion'}
function sceneName(value){return value==='text'?'文字优先':'流畅优先'}
function screenBitrate(profile,scaled,viewers=1){
 let bitrate=profile.b;
 if(scaled)bitrate=Math.min(bitrate,scaled===720?3500000:2000000);
 return Math.min(bitrate,Math.floor(SHARE_EGRESS_BUDGET/Math.max(1,viewers)));
}
async function tuneCapture(track,quality){
 track.tuning=true;track.balance=false;track.balanceGood=0;track.scaled=0;track.slow=0;track.good=0;track.captureSlow=0;track.captureFloorNotMet=false;track.captureFallbackH=0;track.captureGood=0;track.captureChangedAt=0;track.captureRecoveryAttempted=false;track.captureRecoveryRetryAt=0;track.resolutionStuckSince=0;track.resolutionStuckHeight=0;track.resolutionKickAt=0;track.resolutionKickHoldUntil=0;track.resolutionKickTuning=false;track.frameFallback=false;
 const {h,f}=profiles[quality],w=Math.round(h*16/9),scene=shareSceneKey($('shareScene').value);
 const constraints={height:{ideal:h,max:h},width:{ideal:w,max:w},frameRate:f>=60?{ideal:f,min:40,max:f}:{ideal:f,max:f}};
 track.contentHint=scene==='text'?'detail':'motion';
 try{await track.applyConstraints(constraints)}
 catch{
  if(f>=60){
   try{await track.applyConstraints({...constraints,frameRate:{ideal:f,max:f}})}
   catch{toast('当前采集源无法达到 40 帧，请改用窗口共享或无边框窗口。')}
  }else toast('当前采集源未接受画质设置，请停止后重新共享。')
 }
 track.profile=quality;track.scene=scene;track.tuning=false;
}
function configureSoundTransceiver(tr){
 const caps=RTCRtpSender.getCapabilities?.('audio')?.codecs||[];
 const opus=caps.find(c=>/^audio\/opus$/i.test(c.mimeType||''));
 audioNegotiation.capabilities=caps.map(c=>({mimeType:c.mimeType||'',clockRate:c.clockRate??null,channels:c.channels??null,sdpFmtpLine:c.sdpFmtpLine||''}));
 if(!opus||!tr.setCodecPreferences){
  audioNegotiation.attempt={at:Date.now(),supported:!!opus,attempted:false,applied:false,error:!opus?'浏览器未报告 Opus 能力':'浏览器不支持 setCodecPreferences',requestedFmtp:''};
  updateSharedLimitation();return false
 }
 const stereoOpus={...opus,sdpFmtpLine:((opus.sdpFmtpLine?opus.sdpFmtpLine+';':'')+'stereo=1')};
 try{
  tr.setCodecPreferences([stereoOpus,...caps.filter(c=>c!==opus)]);
  audioNegotiation.attempt={at:Date.now(),supported:true,attempted:true,applied:true,error:'',requestedFmtp:stereoOpus.sdpFmtpLine};
  updateSharedLimitation();scheduleDiagnostics();return true
 }catch(error){
  try{tr.setCodecPreferences(caps)}catch{}
  audioNegotiation.attempt={at:Date.now(),supported:true,attempted:true,applied:false,error:(error?.name||'Error')+(error?.message?': '+error.message:''),requestedFmtp:stereoOpus.sdpFmtpLine};
  updateSharedLimitation();scheduleDiagnostics();return false
 }
}
function updateSharedLimitation(){
 const remoteStereo=!!audioNegotiation.remote?.stereo;
 const failed=audioNegotiation.attempt?.attempted&&!audioNegotiation.attempt?.applied;
 audioNegotiation.limitation=sharedAudioLimitation(remoteStereo,failed?(audioNegotiation.attempt.error||'InvalidModificationError'):'');
 audioNegotiation.updatedAt=Date.now();
}
function inspectSoundNegotiation(){
 try{
  const local=parseOpusSdp(up?.localDescription?.sdp||''),remote=parseOpusSdp(up?.remoteDescription?.sdp||'');
  if(local.hasAudio)audioNegotiation.local={payloadType:local.payloadType,channels:local.channels,fmtp:local.fmtp,stereo:local.stereo,spropStereo:local.spropStereo};
  if(remote.hasAudio)audioNegotiation.remote={payloadType:remote.payloadType,channels:remote.channels,fmtp:remote.fmtp,stereo:remote.stereo,spropStereo:remote.spropStereo};
  updateSharedLimitation();scheduleDiagnostics();
 }catch(error){console.warn('读取共享声音协商信息失败',error)}
}
async function refreshSharedAudioStats(){
 try{
  if(!up||typeof up.getStats!=='function')return;
  const stats=await up.getStats(),codecs=[],outbound=[];
  for(const s of stats.values()){
   if(s.type==='codec'&&/audio\/opus/i.test(s.mimeType||''))codecs.push({mimeType:s.mimeType,payloadType:s.payloadType,channels:s.channels??null,clockRate:s.clockRate??null,sdpFmtpLine:s.sdpFmtpLine||''});
   if(s.type==='outbound-rtp'&&s.kind==='audio')outbound.push({channels:s.channels??null,packetsSent:s.packetsSent??null,bytesSent:s.bytesSent??null});
  }
  const params=senders?.sound?.getParameters?.();
  const stereo=audioNegotiation.remote?.stereo||codecs.some(c=>/(?:^|;)\s*stereo=1(?:\s*;|$)/i.test(c.sdpFmtpLine||''));
  if(stereo&&audioNegotiation.remote)audioNegotiation.remote.stereo=true;
  audioNegotiation.stats={codecs,outbound,soundMaxBitrate:params?.encodings?.[0]?.maxBitrate??null,at:Date.now()};
  updateSharedLimitation();scheduleDiagnostics();
 }catch{}
}
async function refreshSharedAudioEvidence(){
 try{
  const route=[...audioRoutes.values()].find(r=>r.kind==='sound');
  const settings=route?.track?.getSettings?.()||{};
  if(settings.channelCount!=null)audioNegotiation.trackChannels=settings.channelCount;
 }catch{}
 await refreshSharedAudioStats();
}
async function limit(k){
 let s=senders[k];if(!s)return;let p=s.getParameters();
 if(!p.encodings?.length)return;
 const track=tracks.screen,profile=profiles[track?.profile||$('quality').value];
 const scaled=track?.scaled,scene=track?.scene||shareSceneKey($('shareScene').value);
 const ratio=scaled?Math.max(1,(track.getSettings().height||profile.h)/scaled):1;
 p.encodings[0].maxBitrate=Object.hasOwn(AUDIO_BITRATES,k)?AUDIO_BITRATES[k]:screenBitrate(profile,scaled,track?.viewers||1);
 if(k==='sound'){soundLimitCalls++;refreshSharedAudioStats()}
 if(k==='screen'){
  p.encodings[0].maxFramerate=profile.f;
  p.encodings[0].scaleResolutionDownBy=ratio;
 }
 if(k==='screen')p.degradationPreference=scene==='text'?'maintain-resolution':track?.balance?'balanced':'maintain-framerate';
 try{await s.setParameters(p)}catch{
  if(k!=='screen'||s!==senders.screen)return;
  try{
   const retry=s.getParameters();
   retry.encodings[0].maxFramerate=profile.f;
   retry.encodings[0].maxBitrate=p.encodings[0].maxBitrate;
   retry.encodings[0].scaleResolutionDownBy=ratio;
   await s.setParameters(retry)
  }catch{if(tracks.screen){tracks.screen.scaled=0;toast('浏览器未应用发送帧率，请重新共享。')}}
 }
}
function closeMedia(reason='connection-reset'){
 watching='';
 gen++;clearTimeout(watchdog);up?.close();down?.close();up=down=null;senders={};
 for(let p of peers.values())if(p!==self)for(let k of slots){
  if(p.audioRoutes?.[k])releaseAudioRoute(p,k,reason);
  if(p.tracks[k])attach(p,k,null);
 }
 for(const route of [...audioRoutes.values()]){const p=peers.get(route.peerId);if(p)releaseAudioRoute(p,route.kind,reason)}
 scheduleDiagnostics();
}
function recover(){
 if(!room)return;
 if(++failures>3){toast('媒体连接失败，请检查 UDP 17838 端口，重新加入房间。');leave();return}
 toast('正在恢复音视频连接…');begin()
}
async function begin(){
 closeMedia();let g=gen;send('start',{gen,ch:self.ch});
 for(let p of peers.values())paint(p);list();
 const pc=up=new RTCPeerConnection({iceServers:room.ice}),recv=down=new RTCPeerConnection({iceServers:room.ice});
 for(let [conn,side] of [[pc,'up'],[recv,'down']]){
 conn.onicecandidate=e=>{if(g===gen&&e.candidate)send('ice',{gen,side,candidate:e.candidate.toJSON()})};
 conn.onconnectionstatechange=()=>{if(g!==gen)return;if(conn.connectionState==='failed')recover();
 if(conn===pc&&conn.connectionState==='connected'){clearTimeout(watchdog);$('network').textContent='语音已连接'}}
 }
 $('network').textContent='连接语音中';watchdog=setTimeout(()=>{if(gen===g)recover()},15000);
 recv.ontrack=e=>{
 if(g!==gen)return;
 let [id,k]=(e.streams[0]?.id||e.track.id).split('-'),p=peers.get(id);
 if(p&&p.ch===self.ch&&slots.includes(k)&&(k==='mic'||watching===id))attach(p,k,e.track);
 };
 for(let k of slots){
 let tr=pc.addTransceiver(publishingTrack(k)||(['mic','sound'].includes(k)?'audio':'video'),{direction:'sendonly'});
 if(k==='screen')setShareCodec(tr);
 if(k==='sound')configureSoundTransceiver(tr);
 senders[k]=tr.sender
 }
 try{await pc.setLocalDescription(await pc.createOffer());if(g===gen){send('offer',{gen,sdp:pc.localDescription});inspectSoundNegotiation();refreshSharedAudioStats()}}catch{if(g===gen)recover()}
}
const initialQuality=Object.hasOwn(profiles,localStorage.quality)?localStorage.quality:'fast';
$('quality').value=initialQuality;
const savedScene=localStorage.siShareScene;
$('shareScene').value=savedScene==='text'||savedScene==='motion'?savedScene:(profiles[initialQuality].f>=60?'motion':'text');
localStorage.siShareScene=$('shareScene').value;
function updateShareGuide(){
 const profile=profiles[$('quality').value],scene=$('shareScene').value;
 let text=scene==='text'?'文字 / 文档优先清晰度：网络紧张时先降帧率、保分辨率。':'游戏 / 视频优先流畅度：网络紧张时优先保帧率。';
 if(profile.f>=90)text+=' 90 帧为实验档，需要 90Hz 以上显示器、硬件编码和稳定上行。';
 if(profile.f>=60)text+=' 采集长期低于 40 帧时会先降低采集分辨率（切换有冷却），资源恢复后会逐级恢复，不自动修改目标帧率。';
 $('shareHint').textContent=text+' 多人观看时会按人数限制单路码率。共享声音需在浏览器的分享窗口中勾选。';
}
async function applyShareSettings({persist=true}={}){
 syncPreset();checkAcceleration();updateShareGuide();
 if(persist){localStorage.quality=$('quality').value;localStorage.siShareScene=$('shareScene').value}
 const t=tracks.screen;if(!t)return;
 if(persist)t.frameFallback=false;
 $('quality').disabled=$('shareScene').disabled=true;
 try{await tuneCapture(t,$('quality').value);if(tracks.screen===t)await limit('screen')}
 finally{$('quality').disabled=$('shareScene').disabled=false}
}
$('quality').onchange=applyShareSettings;
$('shareScene').onchange=applyShareSettings;
updateShareGuide();
$('channel').onchange=()=>switchSquad(+$('channel').value);
function switchSquad(ch){
 if(!room||!room.names[ch])return;
 if(innerWidth<=650)$('side').hidden=true;
 if(ch===self.ch)return;
 if(tracks.screen)replace('screen',null);
 $('channel').value=String(ch);self.ch=ch;failures=0;begin();state();
 toast('已进入 '+room.names[ch])
}
if(!navigator.mediaDevices?.getDisplayMedia){
 $('screen').hidden=true;
 $('shareOptions').hidden=true
}
if(matchMedia('(pointer: coarse)').matches){
 $('mode').parentElement.hidden=true;
 $('modeTip').hidden=true
}
function chatMode(active){$('chat').hidden=!active;$('people').hidden=active;$('chatTab').classList.toggle('current',active);$('peopleTab').classList.toggle('current',!active);if(active){$('chatTab').textContent='聊天';$('messages').scrollTop=$('messages').scrollHeight}}
$('peopleTab').onclick=()=>chatMode(false);$('chatTab').onclick=()=>chatMode(true);
$('toggleSide').onclick=()=>$('side').hidden=!$('side').hidden;
function chat(p,s){
 if(!p)return;
 let box=$('messages'),msg=el('p');msg.append(el('small','',p.name+'  '+new Date().toTimeString().slice(0,5)),s);
 box.append(msg);if(box.children.length>160)box.firstChild.remove();box.scrollTop=box.scrollHeight;
 if($('chat').hidden)$('chatTab').textContent='聊天 •'
}
$('composer').onsubmit=e=>{e.preventDefault();let text=$('message').value.trim();if(text){send('chat',{text});chat(self,text);$('message').value=''}};
function updateClock(){if(document.hidden){if(tracks.screen&&!tracks.screen.waiting&&(Date.now()-startTime)%4000<1000)frameInfo();return}frameInfo();let s=Math.floor((Date.now()-startTime)/1000);$('duration').textContent=[Math.floor(s/60),s%60].map(n=>String(n).padStart(2,'0')).join(':')}
function joined(m){
 let restoring=!!retry;retry=null;failures=0;room=m;
 setSquads(m.names,m.ch);
 if(m.manager&&!hello.club)sessionStorage.setItem('owner-'+m.code,m.manager);
 stopTest();$('modal').close();$('home').hidden=true;$('room').hidden=false;
 $('side').hidden=innerWidth<650;$('roomTitle').textContent=m.title;$('messages').replaceChildren();chatMode(false);
 self=addPerson({...serial(),id:hello.id});m.members.forEach(addPerson);startTime=Date.now();updateClock();timer=setInterval(updateClock,1000);begin();state();
 if(!restoring){if($('autoMic').checked)toggle('mic');}else toast('已重新加入，麦克风保持关闭。')
}
function leave(lost=false){
 if(!room)return;
 if(!lost)send('leave');else retry=room.code;
 closeMedia('leave');for(let t of Object.values(tracks))if(t)stopInput(t);
 closeInputAudio();
 tracks={};deaf=held=false;clearInterval(timer);for(let p of [...peers.values()])removePerson(p);
 room=self=null;$('room').hidden=true;$('home').hidden=false;$('modal').close();$('unlock').hidden=true;unlockArmed=false;unlockRequired=false;
 closeOutputAudio('leave');
 $('network').textContent=hello.pc?(hello.club?'小队服务器在线':'云端测试已连接'):hello.desktop?'本机就绪':'服务器在线';if(!lost){$('channel').value='0';history.replaceState(null,'','/')}
}
$('leave').onclick=()=>leave();
async function receive(m){
 if(m.t==='offline'){
 $('join').disabled=$('create').disabled=true;
 $('network').textContent='等待连接';$('connectionHint').hidden=false;
 $('connectionHint').textContent=m.msg;return
 }
 if(m.t==='hello'){
 $('join').disabled=$('create').disabled=false;
 $('connectionHint').hidden=true;
 hello=m;lan=m.lan;
 $('codecNote').textContent=m.h264?'下次进入小队生效，是否启用硬件编码由浏览器和显卡决定。':'当前服务器支持 VP8，升级服务器后可协商 H.264。';$('status').className='live';$('network').textContent=m.desktop?'本机就绪':m.public?'服务器在线':'局域网在线';$('create').hidden=!m.desktop&&!m.public;
 if(m.pc){
 $('network').textContent=m.club?'小队服务器在线':'云端测试已连接';
 $('invite').hidden=!!m.club;
 if(m.club){$('create').hidden=true;$('join').className='primary';$('join').replaceChildren(icon('enter'),'进入小队');$('homeText').textContent='输入游戏昵称，与队友语音开黑、分享屏幕。'}
 }
 if(fixedClub){$('create').hidden=true;$('join').hidden=false;$('join').className='primary';$('join').replaceChildren(icon('enter'),'进入音岛');$('invite').hidden=true;$('homeText').textContent='输入游戏昵称，点击进入音岛固定小队。'}
 if(retry)send('join',{...serial(),code:retry,manager:sessionStorage.getItem('owner-'+retry)});return
 }
 if(m.t==='error'){retry=null;if($('modal').open)formError(m.msg);else toast(m.msg);return}
 if(m.t==='lan'){lan=m;updateInvite();return}
 if(m.t==='joined'){$('pin').value='';joined(m);return}
 if(!room)return;
 if(m.t==='squads'){
 setSquads(m.names,self.ch);list();
 if(m.by===hello.id){if(formKind==='renameForm')$('modal').close();toast('已更新小队名称')}
 return
 }
 if(m.t==='usage'&&tracks.screen){
 countViewers(m);
 const size=n=>n<1e9?(n/1e6).toFixed(2)+' MB':(n/1e9).toFixed(2)+' GB';
 $('usage').replaceChildren(el('strong','',m.viewers+' 人观看'),'　上传 '+m.rate.toFixed(2)+' Mbps　已上传 '+size(m.sent)+'　服务器已转发约 '+size(m.out));
 return
 }
 if(m.t==='key'){key(m.down);return}
 if(m.t==='chat'){chat(peers.get(m.src),m.text);return}
 if(m.t==='left'){if(m.id===watching)watch('');removePerson(peers.get(m.id));$('shares').hidden=!$('shares').childElementCount;list();return}
 if(m.t==='peer'||m.t==='state'){
 let p=peers.get(m.info.id)||addPerson(m.info);
 if(watching===p.id&&(!m.info.screen||m.info.ch!==self.ch))watch('');
 if(p.ch!==m.info.ch)for(let k of slots)if(p.tracks[k])attach(p,k,null);
 Object.assign(p,m.info);paint(p);list();scheduleDiagnostics();return
 }
 if(m.gen!==gen)return;
 try{
 if(m.t==='answer'){await up.setRemoteDescription(m.sdp);slots.forEach(limit);inspectSoundNegotiation();refreshSharedAudioStats()}
 if(m.t==='offer'){let pc=down;await pc.setRemoteDescription(m.sdp);await pc.setLocalDescription(await pc.createAnswer());if(gen===m.gen)send('answer',{gen,sdp:pc.localDescription})}
 if(m.t==='fail')recover()
 }catch(e){if(m.gen===gen){console.warn(e);recover()}}
}
function connect(){
 ws=new WebSocket((location.protocol==='https:'?'wss':'ws')+'://'+location.host+'/ws'+serverQuery);
 ws.onmessage=e=>receive(JSON.parse(e.data));
 ws.onclose=()=>{if(room)leave(true);$('join').disabled=$('create').disabled=true;$('status').className='';$('network').textContent='重连中';$('submit').disabled=false;setTimeout(connect,3500)}
}
performanceSettings();checkAcceleration();
let serverQuery='';
setupServers().then(q=>{serverQuery=q;connect()}).catch(()=>{toast('读取服务器列表失败，请重新打开程序。');connect()});
