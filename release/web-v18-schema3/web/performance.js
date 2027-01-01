"use strict";

// Leave the mic attached when screen publication pauses. The server reports
// subscriptions independently of RTP so the first viewer wakes the stream.
function publishingTrack(k){
 if(k==='mic')return tracks.mic||null;
 return tracks.screen?.waiting?null:tracks[k]||null
}
function showPreview(){
 return $('previewLocal').checked && (!document.hidden||document.pictureInPictureElement===self?.share.video)
}
function refreshPreview(){
 if(!room||!self)return;
 const v=self.share.video;
 if(tracks.screen&&showPreview()){
  if(v.srcObject?.getVideoTracks()[0]!==tracks.screen)v.srcObject=new MediaStream([tracks.screen])
 }else if(v.srcObject){v.pause();v.srcObject=null}
 paint(self)
}
async function publication(t,waiting){
 if(!t||t!==tracks.screen||t.waiting===waiting)return;
 t.waiting=waiting;t.slow=0;
 self.share.sample=null;
 if(waiting){self.share.fps.textContent='等待观众';$('shareStats').textContent='暂停发送中，屏幕采集仍在进行'}
 const version=gen;
 try{
  await Promise.all(['screen','sound'].map(k=>senders[k]?.replaceTrack(publishingTrack(k))));
  if(version!==gen||t!==tracks.screen||t.waiting!==waiting)return;
  if(!waiting){$('shareStats').textContent='正在恢复发送…';await limit('screen');await limit('sound')}
 }catch{if(t===tracks.screen&&gen===version)recover()}
}
function countViewers(m){
 const t=tracks.screen;if(!t)return;
 const previous=t.viewers;t.viewers=m.viewers;
 if(m.viewers>0||!$('pauseUnused').checked){t.idleSince=null;publication(t,false)}
 else{
  t.idleSince??=performance.now();
  if(performance.now()-t.idleSince>=2500)publication(t,true)
 }
 if(previous>0&&m.viewers>0&&previous!==m.viewers&&!t.tuning)limit('screen')
}
const voiceMeters=new Map();
let voiceTimer;
function scheduleMeters(){
 clearInterval(voiceTimer);
 if(document.hidden||!voiceMeters.size)return;
 voiceTimer=setInterval(()=>{
  for(const [p,measure] of voiceMeters){
   const speaking=p.mic&&measure()>3;
   if(p.speaking!==speaking){p.speaking=speaking;p.main.box.classList.toggle('talk',speaking)}
  }
 },160)
}
// Speech halo only taps the ALREADY-RUNNING app audio graph: the remote route's
// MediaStreamAudioSourceNode (outputCtx), or the self input processor's gate/gain
// node. Never create another MediaStreamAudioSourceNode for a track that is
// already being played: two WebAudio sinks on one WebRTC track can make Chrome's
// jitter-buffer renderer crackle/stutter when several mics are on. The analyser
// is a passive fan-out; it adds no destination, stream or second decode path.
function bindSpeechMeter(p,node,ac,{register}={}){
 if(!p||!node||!ac)return null;
 let an;
 try{an=ac.createAnalyser();an.fftSize=256;node.connect(an)}catch{return null}
 register?.(an);
 let data=new Uint8Array(an.fftSize),hold=0,active=true;
 voiceMeters.set(p,()=>{
  an.getByteTimeDomainData(data);
  let peak=0;
  for(let i=0;i<data.length;i+=2)peak=Math.max(peak,Math.abs(data[i]-128));
  hold=Math.max(peak,hold*.32);return hold
 });
 scheduleMeters();
 return ()=>{
  if(!active)return;active=false;
  voiceMeters.delete(p);
  try{an.disconnect()}catch{}
  p.speaking=false;p.main.box.classList.remove('talk');scheduleMeters()
 }
}
function speechMeter(p,route){
 const node=route?.src,ac=route?.ctx||node?.context;
 if(!node||!ac)return null;
 return bindSpeechMeter(p,node,ac,{register:an=>{route.speechAnalyser=an}})
}
function inputSpeechMeter(p,track){
 const proc=processors.get(track),node=proc?.gate||proc?.gain;
 if(!proc||!node||!node.context)return null;
 return bindSpeechMeter(p,node,node.context,{register:an=>{proc.nodes.push(an)}})
}
function syncPreset(){
 for(const b of document.querySelectorAll('#presets button')){
  b.setAttribute('aria-pressed',String(b.dataset.q===$('quality').value&&(b.dataset.scene||'motion')===$('shareScene').value))
 }
}
function performanceSettings(){
 for(const id of ['previewLocal','pauseUnused']){
  const b=$(id);b.checked=localStorage[id]===undefined?id==='pauseUnused':localStorage[id]==='true';
  b.onchange=()=>{
   localStorage[id]=String(b.checked);
   if(id==='previewLocal')refreshPreview();
   else if(tracks.screen)publication(tracks.screen,b.checked&&!tracks.screen.viewers);
   syncPreset()
  }
 }
 for(const b of document.querySelectorAll('#presets button')){
  b.onclick=()=>{
   if($('quality').disabled)return;
   $('quality').value=b.dataset.q;
   $('shareScene').value=b.dataset.scene||'motion';
   applyShareSettings()
  }
 }
 const codecs=$('codecMode');
 codecs.value=['h264','vp8','auto'].includes(localStorage.codecMode)?localStorage.codecMode:'h264';
 codecs.onchange=()=>{localStorage.codecMode=codecs.value};
 syncPreset();
 document.addEventListener('visibilitychange',()=>{scheduleMeters();refreshPreview();if(room&&!document.hidden)updateClock()})
}
function preferredCodec(){
 const mode=$('codecMode').value;
 if(!hello.h264||mode==='vp8')return 'vp8';
 if(mode==='h264')return 'h264';
 return efficientH264?'h264':'vp8'
}
let efficientH264=false;
async function checkAcceleration(){
 if(!navigator.mediaCapabilities?.encodingInfo)return;
 try{
  const {h,f,b}=profiles[$('quality').value];
  const result=await navigator.mediaCapabilities.encodingInfo({type:'webrtc',video:{
    contentType:'video/H264',width:Math.round(h*16/9),height:h,bitrate:b,framerate:f,
    sdpFmtpLine:'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f'
  }});
  efficientH264=result.supported&&result.powerEfficient
 }catch{efficientH264=false}
}
function setShareCodec(tr){
 if(!tr.setCodecPreferences||!RTCRtpSender.getCapabilities)return;
 const all=RTCRtpSender.getCapabilities('video')?.codecs||[];
 const h264=c=>c.mimeType.toLowerCase()==='video/h264'&&/packetization-mode=1/i.test(c.sdpFmtpLine||'')&&/profile-level-id=42e0/i.test(c.sdpFmtpLine||'');
 const vp8=c=>c.mimeType.toLowerCase()==='video/vp8';
 const rank=c=>preferredCodec()==='h264'?(h264(c)?0:vp8(c)?1:2):(vp8(c)?0:1);
 try{tr.setCodecPreferences([...all].sort((a,b)=>rank(a)-rank(b)))}catch{}
}


