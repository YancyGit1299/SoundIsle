const {chromium}=require('playwright'), assert=require('node:assert/strict');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--mute-audio','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required','--disable-background-timer-throttling','--disable-renderer-backgrounding']});
const codec=process.env.TEST_CODEC || 'h264';
const url='http://127.0.0.1:17836/';
try{
const tab=async mobile=>{
 const p=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1240,height:800},isMobile:mobile,hasTouch:mobile});
 p.setDefaultTimeout(14000);
 p.on('pageerror',e=>console.log(e.stack));
 await p.addInitScript(()=>{
 Object.defineProperty(navigator.mediaDevices,"getDisplayMedia",{value:async()=>{
 let canvas=document.createElement('canvas');canvas.width=1920;canvas.height=1080;const cx=canvas.getContext("2d");
 let i=0;function next(){cx.fillStyle='#12162b';cx.fillRect(0,0,1920,1080);cx.fillStyle='#b7ff66';cx.fillRect((i*14)%1770,500,150,150);cx.font='80px sans-serif';cx.fillText('SoundIsle • TEST '+i++,120,280);};next();const stream=canvas.captureStream(60);let t=setInterval(()=>{if(!stream.active)clearInterval(t);else next()},16);const ctx=new AudioContext(),osc=ctx.createOscillator(),dst=ctx.createMediaStreamDestination();osc.connect(dst);osc.start();stream.addTrack(dst.stream.getAudioTracks()[0]);return stream;
 }});
 });
 await p.addInitScript(mode=>localStorage.codecMode=mode,codec);
 return p
};
let a=await tab(false),b=await tab(true);

await a.goto(url);await a.waitForSelector('#status.live');await a.fill('#nick','连通测试甲');await a.click('#create');await a.click('#submit');await a.waitForSelector('#room');
const code=await a.evaluate(()=>room.code);
await b.goto(url);await b.waitForSelector('#status.live');await b.fill('#nick','连通测试乙');await b.click('#join');await b.fill('#code',code);await b.click('#submit');await b.waitForSelector('#room');
assert.equal(await b.locator('.editSquad').count(),0);assert.equal(await a.locator('.editSquad').count(),5);
assert.equal(await b.locator('.enterSquad').count(),5);console.log('Room + 5 squads PASS');
await a.waitForFunction(()=>peers.size>=2)
for (const page of [a,b]) {
  assert.equal(await page.evaluate(()=>[...peers.values()].filter(p=>p.ch===self.ch && !['连通测试甲','连通测试乙'].includes(p.name)).length),0,'Squad occupied, skipping media test');
}
await a.click('#mic');await b.click('#mic');
const heard=async()=>[...await down.getStats()].map(x=>x[1]).some(x=>x.type==='inbound-rtp'&&x.kind==='audio'&&x.packetsReceived>25&&x.totalAudioEnergy>0);
for(const p of [a,b]){for(let i=0;i<40&&!await p.evaluate(heard);i++)await wait(250);assert.ok(await p.evaluate(heard))}console.log('Voice both directions PASS');
assert.equal(await a.inputValue('#quality'),'fast');await a.click('#settings');await a.selectOption('#quality','1080');await a.click('#submit');await a.click('#screen');await b.waitForSelector('#streams button');
await wait(1100);assert.ok(await a.evaluate(()=>tracks.screen.waiting&&!senders.screen.track&&!senders.sound.track&&!self.share.video.srcObject));
await b.click('#streams button');await b.waitForFunction(()=>document.querySelector('#shares video')?.videoWidth>0);
const readstats=async()=>[...await down.getStats()].map(x=>x[1]).filter(x=>x.type==='inbound-rtp').map(x=>({kind:x.kind,packets:x.packetsReceived,loss:x.packetsLost,w:x.frameWidth,h:x.frameHeight,fps:x.framesPerSecond,frames:x.framesDecoded}));
await wait(3100);const one=await b.evaluate(readstats);
const report=async()=>console.log(await a.innerText('#shareStats'),await b.innerText('#shares .fps'),await a.evaluate(()=>senders.screen.getParameters().encodings[0].maxFramerate));
await report();const actual=await a.innerText('#shareStats');
console.log('requested',codec,'got',actual);
if(process.env.TEST_CODEC)assert.ok(actual.toLowerCase().includes(codec));
await a.click('#settings');await a.click('#previewLocal');await a.click('#submit');
await a.waitForFunction(()=>self.share.video.videoWidth>0);
await a.click('#settings');await a.click('#previewLocal');await a.click('#submit');
assert.ok(await a.evaluate(()=>self.share.video.srcObject===null));
assert.equal(await a.evaluate(()=>senders.screen.getParameters().encodings[0].maxFramerate),30);
await a.click('#settings');await a.selectOption('#quality','full');await a.click('#submit');
await a.waitForFunction(()=>senders.screen.getParameters().encodings[0].maxFramerate===60);
await wait(3900);await report();await a.evaluate(()=>{for(let i=0;i<5;i++)checkSender(tracks.screen,{frameHeight:1080},60,29)});await wait(4700);const two=await b.evaluate(readstats);await report();
await b.waitForFunction(()=>document.querySelectorAll('#audios audio').length===2);
for(let mute of [true,false]){
 await b.click('#deaf');assert.equal(await b.textContent('#deaf'),mute?'声音已关':'声音已开');
 assert.equal(await b.evaluate(m=>[...document.querySelectorAll('#audios audio')].every(a=>a.muted===m),mute),true);
}
assert.ok(two.find(r=>r.kind==='video').h>0);console.log('Adaptive quality and audio toggle PASS')
console.log(two.find(x=>x.kind==='video'));
for(let k of ['audio','video'])assert(two.find(x=>x.kind===k).packets>one.find(x=>x.kind===k).packets);
assert(two.find(x=>x.kind==='video').frames>one.find(x=>x.kind==='video').frames);
const oldGen=await b.evaluate(()=>gen);
await b.evaluate(()=>{const p=peers.get(watching),st={id:'video',timestamp:1000,bytesReceived:150000};for(let i=0;i<3;i++)checkViewer(p,st,new Map([['video',{timestamp:0,bytesReceived:0}]]),1)});
await b.waitForFunction(()=>!watching);await wait(2700);
await b.waitForFunction(()=>document.querySelector('#shares video')?.videoWidth>0);
assert.equal(await b.evaluate(()=>gen),oldGen);assert.ok(await b.evaluate(heard)); console.log('Simulated stall and video rejoin without call restart PASS');
await b.click('#streams button');await wait(1100);assert.equal((await b.evaluate(readstats)).filter(x=>x.kind==='video').length,0);
await a.waitForFunction(()=>tracks.screen.waiting&&!senders.screen.track&&!senders.sound.track);
assert.ok(await a.evaluate(heard));console.log('Unsubscribe + idle pause PASS');await a.click('#screen');await a.click('#leave');await b.click('#leave')
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})




