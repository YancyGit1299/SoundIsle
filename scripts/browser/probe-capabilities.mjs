// Diagnostic probe: launches isolated headless Chrome and prints what the local
// page environment actually supports. Not part of the pass/fail acceptance run.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage, addInitScript, navigate } from './lib/cdp.mjs';
import { startStaticServer, WsHub } from './lib/static-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const siteDir = path.resolve(here, '../../site');

const server = await startStaticServer({ siteDir });
const chrome = await launchChrome();
console.log('chrome', chrome.version?.product, 'port', chrome.port, 'profile', chrome.userDataDir);
console.log('server', server.origin);
const page = await openPage(chrome.cdp);
await navigate(page, server.origin + '/');
console.log('title', await page.evaluate('document.title'));
console.log('ua', await page.evaluate('navigator.userAgent'));
const result = await page.evaluate(`(async()=>{
  const out={};
  out.visibility=document.visibilityState;
  out.secure=isSecureContext;
  out.audioContext=typeof AudioContext;
  out.mediaDevices=!!navigator.mediaDevices;
  out.setSinkId=typeof AudioContext.prototype.setSinkId;
  out.realtimeWorklet=!!new AudioContext().audioWorklet;
  const ac=new AudioContext({latencyHint:'interactive'});
  out.initialState=ac.state;
  try{await ac.resume()}catch(e){out.resumeErr=e.name+':'+e.message}
  out.afterResume=ac.state;
  out.sampleRate=ac.sampleRate;
  // setSinkId('')
  if(ac.setSinkId){
    try{await ac.setSinkId('');out.setSinkDefault='ok'}catch(e){out.setSinkDefault=e.name+':'+e.message}
    try{await ac.setSinkId('nonexistent-device-id');out.setSinkBad='ok'}catch(e){out.setSinkBad=e.name+':'+e.message}
  }
  try{const ds=await navigator.mediaDevices.enumerateDevices(); out.devices=ds.map(d=>({kind:d.kind,label:d.label,id:d.deviceId.slice(0,12)}))}catch(e){out.devicesErr=e.name+':'+e.message}
  // fake microphone
  try{
    const st=await navigator.mediaDevices.getUserMedia({audio:true});
    const tr=st.getAudioTracks()[0];
    out.gum={readyState:tr.readyState,muted:tr.muted,enabled:tr.enabled,settings:tr.getSettings()};
    const muted=[];tr.addEventListener('mute',()=>muted.push('mute'));tr.addEventListener('unmute',()=>muted.push('unmute'));
    tr.enabled=false;await new Promise(r=>setTimeout(r,120));out.enabledFalse={muted:tr.muted,events:muted.slice()};
    tr.enabled=true;await new Promise(r=>setTimeout(r,120));out.enabledTrue={muted:tr.muted,events:muted.slice()};
    const ended=[];tr.addEventListener('ended',()=>ended.push('ended'));
    tr.stop();await new Promise(r=>setTimeout(r,150));out.stopped={readyState:tr.readyState,ended:ended.slice()};
    st.getTracks().forEach(t=>t.stop());
  }catch(e){out.gumErr=e.name+':'+e.message}
  // synthetic oscillator track -> <audio> -> MediaElementSource -> gain -> dest
  try{
    const src=new AudioContext();
    await src.resume();
    const osc=src.createOscillator();osc.frequency.value=440;
    const g=src.createGain();g.gain.value=0.05;
    const dst=src.createMediaStreamDestination();
    osc.connect(g).connect(dst);osc.start();
    const track=dst.stream.getAudioTracks()[0];
    out.synthTrack={readyState:track.readyState,settings:track.getSettings()};
    const a=new Audio();a.autoplay=true;a.muted=false;a.srcObject=new MediaStream([track]);
    let playResult;try{await a.play();playResult='resolved'}catch(e){playResult=e.name+':'+e.message}
    out.playResult=playResult;
    await new Promise(r=>setTimeout(r,700));
    out.audioEl={paused:a.paused,currentTime:a.currentTime,readyState:a.readyState,muted:a.muted,volume:a.volume};
    // separate output context chain
    const outAc=new AudioContext({latencyHint:'interactive'});await outAc.resume();
    let srcNode;try{srcNode=outAc.createMediaElementSource(a)}catch(e){out.meSourceErr=e.name+':'+e.message}
    const gain=outAc.createGain();gain.gain.value=1;
    const an=outAc.createAnalyser();an.fftSize=2048;
    const zero=outAc.createGain();zero.gain.value=0;
    srcNode.connect(gain);gain.connect(an);an.connect(zero);zero.connect(outAc.destination);
    // also connect normally to destination (real app path)
    gain.connect(outAc.destination);
    const buf=new Float32Array(an.fftSize);
    async function rms(ms){let peak=0,sum=0,n=0;const end=performance.now()+ms;while(performance.now()<end){an.getFloatTimeDomainData(buf);for(const v of buf){sum+=v*v;n++;peak=Math.max(peak,Math.abs(v))}await new Promise(r=>setTimeout(r,25))}return {rms:Math.sqrt(sum/Math.max(1,n)),peak}}
    out.signal100=await rms(400);
    gain.gain.setTargetAtTime(2,outAc.currentTime,0.015);
    await new Promise(r=>setTimeout(r,250));
    out.signal200=await rms(400);
    out.gainValue=gain.gain.value;
    out.audioElAfter={paused:a.paused,currentTime:a.currentTime};
    out.outputState=outAc.state;
    // suspend/resume behavior
    await outAc.suspend();out.suspendedState=outAc.state;
    const stateChange=[];outAc.addEventListener('statechange',()=>stateChange.push(outAc.state));
    await new Promise(r=>setTimeout(r,100));out.stateChangeAfterSuspend=stateChange.slice();
    await outAc.resume();out.resumedState=outAc.state;
    a.pause();osc.stop();track.stop();
  }catch(e){out.chainErr=e.name+':'+e.message+' '+e.stack}
  // RTCPeerConnection sender parameters
  try{
    const pc=new RTCPeerConnection({iceServers:[]});
    const t1=pc.addTransceiver('audio',{direction:'sendonly'});
    const t2=pc.addTransceiver('audio',{direction:'sendonly'});
    await pc.setLocalDescription(await pc.createOffer());
    const before=t1.sender.getParameters();
    const p=t1.sender.getParameters();
    out.senderBefore={encodings:p.encodings,codecs:(p.codecs||[]).map(c=>c.mimeType)};
    p.encodings[0].maxBitrate=96000;
    try{await t1.sender.setParameters(p);out.setParam='ok'}catch(e){out.setParam=e.name+':'+e.message}
    out.senderAfter=t1.sender.getParameters().encodings;
    out.caps=(RTCRtpSender.getCapabilities?.('audio')?.codecs||[]).map(c=>({mime:c.mimeType,channels:c.channels,clock:c.clockRate,fmtp:c.sdpFmtpLine}));
    const sdp=pc.localDescription.sdp;
    out.sdpAudio=sdp.split('\\r\\n').filter(l=>/opus|rtpmap|fmtp|m=audio|stereo/.test(l));
    // loopback answerer to check remote track settings + stereo
    const answerer=new RTCPeerConnection({iceServers:[]});
    answerer.ontrack=e=>{out.remoteTrack=out.remoteTrack||{};out.remoteTrack.settings=e.track.getSettings?.();out.remoteTrack.kind=e.track.kind;};
    await answerer.setRemoteDescription(pc.localDescription);
    await answerer.setLocalDescription(await answerer.createAnswer());
    await pc.setRemoteDescription(answerer.localDescription);
    await new Promise(r=>setTimeout(r,1200));
    out.pcStates={pc:pc.connectionState,answerer:answerer.connectionState};
    try{
      const stats=await answerer.getStats();const inbound=[];for(const s of stats.values())if(s.type==='inbound-rtp'&&s.kind==='audio')inbound.push({channels:s.channels,audioLevel:s.audioLevel,totalAudioEnergy:s.totalAudioEnergy,packetsReceived:s.packetsReceived});
      out.inboundStats=inbound;
      const outStats=await pc.getStats();const outbound=[];for(const s of outStats.values())if(s.type==='outbound-rtp'&&s.kind==='audio')outbound.push({channels:s.channels,packetsSent:s.packetsSent});
      out.outboundStats=outbound;
    }catch(e){out.statsErr=e.name+':'+e.message}
    pc.close();answerer.close();
  }catch(e){out.rtcErr=e.name+':'+e.message+' '+e.stack}
  // output context creation count via patched prototype not here
  return out
})()`);
console.log(JSON.stringify(result, null, 2));
await page.send('Runtime.evaluate', { expression: '1' }).catch(() => {});
await chrome.close();
await server.close();
