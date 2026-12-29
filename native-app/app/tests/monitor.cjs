const {chromium}=require('playwright'),assert=require('node:assert/strict');
const wait=n=>new Promise(r=>setTimeout(r,n));
(async()=>{
const browser=await chromium.launch({channel:"chrome",headless:true,args:['--mute-audio','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required','--disable-background-timer-throttling','--disable-renderer-backgrounding']});
try{
 let a=await browser.newPage({viewport:{width:1200,height:830}});a.setDefaultTimeout(6000);a.on('pageerror',console.log);a.on('console',m=>console.log(m.type(),m.text().slice(0,180)));
 await a.goto('http://127.0.0.1:17836');await wait(600);
 console.log('server',await a.textContent('#network'));
 await a.evaluate(()=>{
 navigator.mediaDevices.getUserMedia=async ()=>{
 const ac=audio();let o=ac.createOscillator(),dst=ac.createMediaStreamDestination();window.sourceVolume=ac.createGain();sourceVolume.gain.value=.05;o.connect(sourceVolume).connect(dst);o.start();return dst.stream
 }
 });
 await a.click('#testMic');await wait(700);
 console.log(await a.textContent('#testHint'),await a.textContent('#toast'));
 assert.equal(await a.isVisible('#monitorLine'),true);
 await a.check('#listen');await wait(420);console.log('audible',await a.evaluate(()=>[ctx.getOutputTimestamp(),$('monitorBar').value,$('monitorValue').textContent,processors.size]));
 const read=()=>a.evaluate(async()=>{
 const src=ctx.createMediaStreamSource(new MediaStream([test.track])),an=ctx.createAnalyser();src.connect(an);
 await new Promise(r=>setTimeout(r,220));let buf=new Float32Array(an.fftSize);an.getFloatTimeDomainData(buf);src.disconnect();return Math.max(...buf)
 });
 let lo=await read();await a.click('#tune');await a.evaluate(()=>{$('volume').value=180;$('volume').oninput()});let hi=await read();
 await a.evaluate(()=>{$('sensitivity').value=-20;$('sensitivity').oninput()});
 await wait(650);let blocked=await read();
let direct=await a.evaluate(()=>[$('monitorBar').value,$('monitorValue').textContent,ctx.state]);console.log('closed gate, preview output',direct);assert(direct[0]>.1&&direct[2]==='running');
await a.evaluate(()=>{$('sensitivity').value=-60;$('sensitivity').oninput()});let allowed=await read();
 console.log({lo,hi,blocked,allowed});assert(hi>lo*1.6&&blocked<.001&&allowed>.05);
 await a.click('#submit');
await a.evaluate(()=>{$('monitorVolume').value=0;$('monitorVolume').oninput()});await wait(1650);
assert.equal(await a.textContent('#monitorValue'),'耳返已静音');
await a.click('#playback');await wait(3900);console.log('playback',await a.textContent('#playback'),await a.textContent('#toast'));assert.equal(await a.textContent('#playback'),'停止回放');
const peak=await a.evaluate(()=>{const b=new Float32Array(1024);replay.route.level.getFloatTimeDomainData(b);return Math.max(...b)});assert(peak>.005);console.log('replay peak',peak);
await wait(2850);assert.equal(await a.textContent('#playback'),'录 3 秒回放');
await a.click('#testMic');assert(await a.evaluate(()=>!test&&!monitorPlayer&&!processors.size));
 await a.reload();await wait(400);assert.equal(await a.inputValue('#volume'),'180');
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
