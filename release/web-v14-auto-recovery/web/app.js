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
let outputCtx;
const audioGains=new WeakMap();
function ensureBoostedAudio(a){
 const known=audioGains.get(a);if(known)return known;
 try{
  outputCtx??=new AudioContext({latencyHint:'playback'});
  outputCtx.resume().catch(()=>{});
  const sink=$('outDevice').value;
  if(sink&&typeof outputCtx.setSinkId==='function')outputCtx.setSinkId(sink).catch(()=>{});
  const src=outputCtx.createMediaElementSource(a),gain=outputCtx.createGain(),limiter=outputCtx.createDynamicsCompressor();
  limiter.threshold.value=-8;limiter.knee.value=8;limiter.ratio.value=6;limiter.attack.value=.003;limiter.release.value=.25;
  src.connect(gain).connect(limiter).connect(outputCtx.destination);
  const state={src,gain,limiter};audioGains.set(a,state);a.volume=1;return state
 }catch(error){console.warn('远端音量增强不可用，已回退到直接播放',error);return null}
}
function setAudioGain(a,value){
 const wanted=Math.max(0,Math.min(2,Number(value)||0));
 let state=audioGains.get(a);
 if(!state&&wanted<=1){a.volume=wanted;return}
 if(!state)state=ensureBoostedAudio(a);
 if(!state){a.volume=Math.min(1,wanted);return}
 a.volume=1;
 const now=outputCtx.currentTime;
 state.gain.gain.cancelScheduledValues(now);
 state.gain.gain.setTargetAtTime(wanted,now,.015);
}
function meter(track,on){
 const ac=audio(),src=ac.createMediaStreamSource(new MediaStream([track])),a=ac.createAnalyser();
 a.fftSize=512;src.connect(a);let bytes=new Uint8Array(a.fftSize),count=0;
 const id=setInterval(()=>{a.getByteTimeDomainData(bytes);let max=0;for(let x of bytes)max=Math.max(max,Math.abs(x-128));count=Math.max(count-1,Math.min(30,Math.ceil(max*.72)));on(count)},80);
 return ()=>{clearInterval(id);src.disconnect();a.disconnect();on(0)}
}
async function devices(){
 let ds=await navigator.mediaDevices?.enumerateDevices()||[];
 ['audioinput','audiooutput'].forEach((kind,i)=>{
 for(let key of [[media[0],'micSelect'],[media[1],'speakerSelect']][i]){
 let s=$(key),v=s.value;s.replaceChildren(new Option(['默认麦克风','默认扬声器'][i],''));
 ds.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=='default').forEach((d,j)=>s.add(new Option(d.label||'设备 '+(j+1),d.deviceId)));
 s.value=v;if(s.selectedIndex<0)s.selectedIndex=0;
 }})
}
devices().catch(()=>{});navigator.mediaDevices?.addEventListener('devicechange',devices);
for(let i=0;i<30;i++)$('meter').append(el('span'));
const processors=new Map();
let moduleReady,monitorPlayer,monitoring=0;
const storedInputVolume=localStorage.getItem('siVolumeV2'),savedInputVolume=storedInputVolume===null?NaN:Number(storedInputVolume);
const tuning={volume:Number.isFinite(savedInputVolume)?Math.max(0,Math.min(400,savedInputVolume)):200,threshold:Number(localStorage.getItem('siGate')??-48)};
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
 $('volume').value=200;$('volume').oninput();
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
  filter.type='highpass';filter.frequency.value=$('noise').checked?90:20;
  dst.channelCount=1;src.connect(filter);
  const track=dst.stream.getAudioTracks()[0],p={raw,src,filter,nodes:[src,filter,dst]};
  if(ac.audioWorklet){
    moduleReady??=ac.audioWorklet.addModule('/gate.js');
    await moduleReady;
    p.gate=new AudioWorkletNode(ac,'speech-gate',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1,channelCountMode:'explicit'});
    p.nodes.push(p.gate);
    p.gate.port.onmessage=e=>{if(processors.has(track))readout(e.data)};
    p.gate.port.postMessage(tuning);
    filter.connect(p.gate).connect(dst)
  }else{
    p.gain=ac.createGain();p.gain.gain.value=tuning.volume/100;
    p.nodes.push(p.gain);filter.connect(p.gain).connect(dst);
    p.stop=meter(track,n=>readout({db:2*n-65,open:true}));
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
  p.filter.frequency.setTargetAtTime(on?90:20,ctx.currentTime,.02);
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
window.addEventListener('pagehide',()=>{stopTest();for(let t of [...processors.keys()])stopInput(t)});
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
 $('modal').showModal()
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
 if(isShare){soundButton=button('volume','关闭共享声音',()=>{p.share.soundMuted=!p.share.soundMuted;updateShareAudio(p)});soundRange=el('input','shareVolume');soundRange.type='range';soundRange.min=0;soundRange.max=200;soundRange.step=1;soundRange.value=Math.round(initialSoundLevel*100);soundRange.title='共享声音音量';soundRange.oninput=()=>{p.share.soundLevel=+soundRange.value/100;localStorage.siScreenVolumeV2=soundRange.value;updateShareAudio(p)};bar.append(soundButton,soundRange)}
 if(isShare)bar.append(button('full','全屏',expand));box.append(face,video,bar);
 let fps=el('span','fps');if(isShare)chip.after(fps);return {box,chip,video,face,fps,soundButton,soundRange,soundMuted:false,soundLevel:initialSoundLevel}
}
function addPerson(info){
 let p={...info,tracks:{},audios:{},audioRoutes:{},level:1};p.main=showTile(p,'voice');p.share=showTile(p,'screen');peers.set(p.id,p);return p
}
function clearAudioRoute(p,k){
 const r=p?.audioRoutes?.[k];if(!r)return;delete p.audioRoutes[k];
 for(const n of r.nodes||[])try{n.disconnect()}catch{}
 r.dest?.stream.getTracks().forEach(t=>t.stop());
}
function updateShareAudio(p){
 if(!p?.share)return;
 const a=p.audios?.sound;if(a){setAudioGain(a,p.share.soundLevel);a.muted=deaf||p.share.soundMuted}
 const b=p.share.soundButton,r=p.share.soundRange;
 if(b){b.hidden=p===self||!p.screen||!p.sound;b.replaceChildren(icon(p.share.soundMuted?'silent':'volume'),p.share.soundMuted?'开启共享声音':'关闭共享声音');b.title=p.share.soundMuted?'开启此共享画面的声音':'关闭此共享画面的声音'}
 if(r){r.hidden=p===self||!p.screen||!p.sound;r.value=Math.round(p.share.soundLevel*100)}
}
function attach(p,k,t){
 if(!p)return;
 if(k==='mic'){p.stopMeter?.();p.stopMeter=null;
 if(t)p.stopMeter=speechMeter(p,t)}
 p.tracks[k]=t;
 if(k==='screen'){
 p.share.fps.textContent='';p.share.sample=null;
 let v=p.share.video;v.srcObject=t&&(p!==self||showPreview())?new MediaStream([t]):null;
 }else if(p!==self){
 let a=p.audios[k];if(a){a.pause();a.srcObject=null;a.remove();delete p.audios[k]}clearAudioRoute(p,k);
 if(t){a=el('audio');const route={stream:new MediaStream([t]),nodes:[],dest:null};p.audioRoutes[k]=route;a.autoplay=true;a.playsInline=true;a.srcObject=route.stream;a.volume=1;a.muted=deaf||(k==='sound'&&p.share.soundMuted);a.onpause=()=>{if(!a.isConnected||!a.srcObject||a.muted)return;setTimeout(()=>{if(a.isConnected&&a.srcObject&&a.paused&&!a.muted)playRemoteAudio(a)},250)};$('audios').append(a);p.audios[k]=a;
  setAudioGain(a,k==='sound'?p.share.soundLevel:p.level);applyAudioSink(a);playRemoteAudio(a)}
 }
 updateShareAudio(p);paint(p)
}
let unlockArmed=false;
function armAudioUnlock(){
 $('unlock').hidden=false;
 if(unlockArmed)return;
 unlockArmed=true;
 toast('浏览器限制了自动播放，请点击“开启声音”。');
 const retry=()=>{unlockAudio()};
 document.addEventListener('pointerdown',retry,{capture:true,once:true});
 document.addEventListener('keydown',retry,{capture:true,once:true});
}
function unlockAudio(){
 audio();
 if(outputCtx)outputCtx.resume().catch(()=>{});
 const players=[...document.querySelectorAll('#audios audio')];
 return Promise.allSettled(players.map(a=>a.play())).then(results=>{
  const ok=results.every(r=>r.status==='fulfilled');
  if(ok){$('unlock').hidden=true;unlockArmed=false}
  return ok
 });
}
function applyAudioSink(a){
 const sink=$('outDevice').value;
 if(!sink||typeof a.setSinkId!=='function')return;
 a.setSinkId(sink).catch(()=>{
  if($('outDevice').value!==sink)return;
  $('outDevice').value='';
  for(const other of document.querySelectorAll('#audios audio'))if(other.setSinkId)other.setSinkId('').catch(()=>{});
  toast('所选扬声器不可用，已切回默认输出');
 });
}
async function playRemoteAudio(a){
 try{await a.play();return true}
 catch(e){
  if(e.name==='NotAllowedError'){armAudioUnlock();return false}
  if(e.name!=='AbortError')console.warn('远端语音播放失败',e);
  return false
 }
}
function resumeRemotePlayback(){
 for(const p of peers.values())if(p!==self)for(const a of Object.values(p.audios||{}))if(a.isConnected&&a.srcObject&&!a.muted)playRemoteAudio(a)
}
$('unlock').onclick=unlockAudio;
function removePerson(p){if(!p)return;for(const tr of Object.values(p.tracks))if(tr)tr.onended=null;p.main.box.remove();p.share.box.remove();p.stopMeter?.();for(const k of Object.keys(p.audios)){clearAudioRoute(p,k);let a=p.audios[k];a.pause();a.srcObject=null;a.remove()}peers.delete(p.id)}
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
 limit('screen')
 }else{let t=await getTrack(k);if(session!==room){stopInput(t);return}await replace(k,t);limit(k)}
 }catch(e){if($('modal').open)formError(errorText(e));else toast(errorText(e))}finally{$(k).disabled=false}
}
for(let k of ['mic','screen'])$(k).onclick=()=>toggle(k);
$('deaf').onclick=()=>{
 deaf=!deaf;
 $('audios').querySelectorAll('audio').forEach(a=>{
  a.muted=deaf;
  if(!deaf)playRemoteAudio(a)
 });
 if(deaf)$('unlock').hidden=true;
 state()
};
$('mode').onchange=()=>{held=false;state()};$('noise').onchange=()=>setNoise($('noise').checked);
for(let [a,b] of [['micSelect','inDevice'],['speakerSelect','outDevice']])for(let [x,y] of [[a,b],[b,a]])$(x).onchange=()=>{
 $(y).value=$(x).value;if(a==='micSelect'){stopTest();if(tracks.mic)toggle('mic',true)}
 else {stopReplay();if(monitorPlayer){stopMonitor();toast('输出已更改，请戴好耳机后重新开启耳返。')}document.querySelectorAll('audio').forEach(el=>el.setSinkId?.($(x).value).catch(()=>toast('切换输出失败')))}
};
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
async function limit(k){
 let s=senders[k];if(!s)return;let p=s.getParameters();
 if(!p.encodings?.length)return;
 const track=tracks.screen,profile=profiles[track?.profile||$('quality').value];
 const scaled=track?.scaled,scene=track?.scene||shareSceneKey($('shareScene').value);
 const ratio=scaled?Math.max(1,(track.getSettings().height||profile.h)/scaled):1;
 p.encodings[0].maxBitrate=({mic:32000,sound:64000,screen:screenBitrate(profile,scaled,track?.viewers||1)})[k];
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
function closeMedia(){
 watching='';
 gen++;clearTimeout(watchdog);up?.close();down?.close();up=down=null;senders={};
 for(let p of peers.values())if(p!==self)for(let k of slots)if(p.tracks[k])attach(p,k,null);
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
 if(p&&p.ch===self.ch&&slots.includes(k)&&(k==='mic'||watching===id)){attach(p,k,e.track);e.track.onended=()=>{if(g===gen&&peers.get(id)===p&&p.tracks[k]===e.track)attach(p,k,null)}}
 };
 for(let k of slots){
 let tr=pc.addTransceiver(publishingTrack(k)||(['mic','sound'].includes(k)?'audio':'video'),{direction:'sendonly'});
 if(k==='screen')setShareCodec(tr);
 senders[k]=tr.sender
 }
 try{await pc.setLocalDescription(await pc.createOffer());if(g===gen)send('offer',{gen,sdp:pc.localDescription})}catch{if(g===gen)recover()}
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
 closeMedia();for(let t of Object.values(tracks))if(t)stopInput(t);
 tracks={};deaf=held=false;clearInterval(timer);for(let p of peers.values())removePerson(p);
 room=self=null;$('room').hidden=true;$('home').hidden=false;$('modal').close();$('unlock').hidden=true;unlockArmed=false;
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
 Object.assign(p,m.info);paint(p);list();return
 }
 if(m.gen!==gen)return;
 try{
 if(m.t==='answer'){await up.setRemoteDescription(m.sdp);slots.forEach(limit)}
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

