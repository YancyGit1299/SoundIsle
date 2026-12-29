// Regression checks for scene-based screen-share quality controls.
// Run with: node --test tests/screen-share.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../site/app.js', import.meta.url), 'utf8');
const perf = readFileSync(new URL('../site/performance.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');

const budgetSource = app.slice(
  app.indexOf('const SHARE_EGRESS_BUDGET='),
  app.indexOf('async function tuneCapture('),
);
const { screenBitrate, SHARE_EGRESS_BUDGET } = new Function(
  `${budgetSource}; return { screenBitrate, SHARE_EGRESS_BUDGET };`,
)();

test('screen-share budgets match the tested clarity and high-frame-rate profiles', () => {
  for (const profile of [
    '540:{h:540,f:15,b:700000}',
    '720:{h:720,f:30,b:1500000}',
    '1080:{h:1080,f:30,b:3000000}',
    'fast:{h:720,f:60,b:2800000}',
    'full:{h:1080,f:60,b:4500000}',
    'quick:{h:720,f:90,b:4000000}',
    'ultra:{h:1080,f:90,b:7000000}',
  ]) {
    assert.ok(app.includes(profile), profile);
  }
});

test('per-viewer bitrate stays inside the fan-out budget while preserving captured scaling caps', () => {
  assert.equal(SHARE_EGRESS_BUDGET, 150000000);
  const ultra = { b: 7000000 };
  const full = { b: 4500000 };
  const fast = { b: 2800000 };
  assert.equal(screenBitrate(ultra, 0, 1), 7000000);
  assert.equal(screenBitrate(ultra, 0, 15), 7000000);
  assert.equal(screenBitrate(ultra, 0, 20), 7000000);
  assert.equal(screenBitrate(ultra, 0, 22), 6818181);
  assert.equal(screenBitrate(ultra, 0, 30), 5000000);
  assert.equal(screenBitrate(full, 0, 30), 4500000);
  assert.equal(screenBitrate(fast, 0, 30), 2800000);
  assert.equal(screenBitrate(ultra, 720, 20), 3500000);
  assert.equal(screenBitrate(ultra, 540, 20), 2000000);
  assert.equal(screenBitrate(ultra, undefined, 1), 7000000);
});

test('content hint and degradation preference follow the scene, not the frame rate', () => {
  assert.ok(app.includes("track.contentHint=scene==='text'?'detail':'motion';"));
  assert.doesNotMatch(app, /track\.contentHint=f>=60/);
  assert.ok(app.includes("const {h,f}=profiles[quality],w=Math.round(h*16/9),scene=shareSceneKey($('shareScene').value);"));
  assert.ok(app.includes('track.profile=quality;track.scene=scene;track.tuning=false;'));
  assert.ok(
    app.includes(
      "if(k==='screen')p.degradationPreference=scene==='text'?'maintain-resolution':track?.balance?'balanced':'maintain-framerate';",
    ),
  );
  assert.ok(
    app.includes(
      "if(!target||target.f<60||track.scene==='text'||track.tuning||track.captureTuning||track!==tracks.screen||track.waiting)return;",
    ),
  );
});

test('manual H.264 preference is not silently replaced by VP8', () => {
  assert.ok(perf.includes("if(mode==='h264')return 'h264';"));
  assert.doesNotMatch(perf, /h264CapabilityKnown/);
  assert.doesNotMatch(perf, /mode==='h264'\).*!efficientH264/);
});

test('high-frame-rate capture keeps the target fps and lowers capture resolution first', () => {
  assert.ok(app.includes('const numericCaptured=Number(captured);'));
  assert.ok(app.includes('const CAPTURE_RECOVERY_SAMPLES=20,CAPTURE_RECOVERY_BACKOFF_MS=60000,CAPTURE_SWITCH_COOLDOWN_MS=25000,BALANCE_CLEAR_SAMPLES=10,RESOLUTION_STUCK_MS=6000,RESOLUTION_KICK_BACKOFF_MS=60000,RESOLUTION_KICK_HOLD_MS=15000;'));
  assert.ok(app.includes('const deepStep=!!track.captureFallbackH&&currentH>560&&target.h>720;'));
  assert.ok(app.includes('const need=deepStep?12:8;'));
  assert.ok(app.includes('track.captureSlow>=need&&sinceSwitch>=CAPTURE_SWITCH_COOLDOWN_MS'));
  assert.ok(app.includes('frameRate:f>=60?{ideal:f,min:40,max:f}:{ideal:f,max:f}'));
  assert.ok(app.includes("track.frameFallback?'优先保帧':''"));
  assert.ok(app.includes('async function lowerCaptureForFrameRate(track,target)'));
  assert.ok(app.includes('track.applyConstraints({height:{ideal:h,max:h},width:{ideal:w,max:w}'));
  assert.ok(app.includes('const currentH=track.getSettings().height||target.h;'));
  assert.ok(app.includes('const h=currentH>800?720:currentH>560?540:0'));
  assert.ok(app.includes('track.frameFallback=true;track.captureFallbackH=h;track.scaled=h;track.captureSlow=0;track.captureFloorNotMet=false;track.captureGood=0;track.captureChangedAt=Date.now();'));
  const checkSender=app.slice(app.indexOf('function checkSender('),app.indexOf('async function lowerCaptureForFrameRate('));
  assert.doesNotMatch(checkSender, /\$\('quality'\)\.value\s*=/);
  assert.doesNotMatch(checkSender, /applyShareSettings\(/);
  assert.doesNotMatch(app, /applyShareSettings\(\{persist:false\}\)/);
});

test('capture fallback uses a 40 fps floor, requires real motion, and skips bandwidth-limited tracks', () => {
  assert.ok(app.includes('const streamBitrate=s=>{'));
  assert.ok(app.includes("const active=Number.isFinite(encodedBitrate)&&encodedBitrate>=Math.max(120000,target.b*.10);"));
  assert.ok(app.includes("const lowCapture=Number.isFinite(numericCaptured)&&numericCaptured>0&&numericCaptured<40&&active&&s.qualityLimitationReason!=='bandwidth'&&!track.balance;"));
  assert.ok(app.includes("const captured=rate(src,'frames'),sent=rate(s,'framesEncoded'),encodedBitrate=streamBitrate(s);"));
  assert.ok(app.includes('checkSender(track,s,captured,sent,encodedBitrate,availableBitrate);'));
});

test('capture resolution changes are rate-limited, recover at the 40 fps floor, and unlock stale balance mode', () => {
  assert.ok(app.includes('async function restoreCaptureForFrameRate(track,target){'));
  assert.ok(app.includes('if(track.captureFallbackH){'));
  assert.ok(app.includes('function stableCaptureAtFloor(captured,sent,reason){'));
  assert.ok(app.includes("return Number.isFinite(c)&&c>=40&&Number.isFinite(n)&&n>=Math.min(40,c*.85)&&reason==='none'"));
  assert.ok(app.includes('track.captureGood=stable?(track.captureGood||0)+1:0;'));
  assert.ok(app.includes('if(track.captureGood>=CAPTURE_RECOVERY_SAMPLES&&sinceSwitch>=CAPTURE_SWITCH_COOLDOWN_MS&&Date.now()>=(track.captureRecoveryRetryAt||0)){track.captureGood=0;restoreCaptureForFrameRate(track,target)}'));
  assert.ok(app.includes('if(track.balance){'));
  assert.ok(app.includes("const clear=s.qualityLimitationReason!=='bandwidth'&&Number.isFinite(numericCaptured)&&numericCaptured>0;"));
  assert.ok(app.includes('if(track.balanceGood>=BALANCE_CLEAR_SAMPLES){track.balance=false;track.balanceGood=0;limit(\'screen\')}'));
  assert.ok(app.includes('if(track.captureRecoveryAttempted)track.captureRecoveryRetryAt=Date.now()+CAPTURE_RECOVERY_BACKOFF_MS;'));
  assert.ok(app.includes('}catch{track.captureRecoveryRetryAt=Date.now()+CAPTURE_RECOVERY_BACKOFF_MS;return}'));
  assert.doesNotMatch(app, /captureNoRecovery/);
  assert.ok(app.includes('captureChangedAt=Date.now();track.good=0;track.captureGood=0;track.captureSlow=0;track.captureFloorNotMet=false;track.resolutionStuckSince=0;track.resolutionStuckHeight=0;'));
  assert.ok(app.includes('track.captureRecoveryAttempted=true;'));
  assert.ok(app.includes('track.captureFallbackH=0;track.captureGood=0;track.captureChangedAt=0;track.captureRecoveryAttempted=false;track.captureRecoveryRetryAt=0;'));
  assert.ok(app.includes('采集长期低于 40 帧时会先降低采集分辨率（切换有冷却），资源恢复后会逐级恢复，不自动修改目标帧率。'));
});

test('a bandwidth-limited low-resolution wedge is un-stuck through a degradation preference toggle', () => {
  assert.ok(app.includes('function watchResolutionRecovery(track,s,encodedBitrate,target,availableBitrate){'));
  assert.ok(app.includes("const belowBudget=budgeted&&encodedBitrate<targetBitrate*.8;"));
  assert.ok(app.includes('const headroom=budgeted&&Number.isFinite(availableBitrate)&&availableBitrate>=Math.max(targetBitrate*1.5,1000000)&&encodedBitrate>=targetBitrate*.8;'));
  assert.ok(app.includes("const stuck=low&&s.qualityLimitationReason==='bandwidth'&&(belowBudget||headroom);"));
  assert.ok(app.includes('checkSender(track,s,captured,sent,encodedBitrate,availableBitrate);'));
  assert.ok(app.includes("v.type==='candidate-pair'&&v.state==='succeeded'"));
  assert.ok(app.includes('async function kickResolutionRecovery(track){'));
  assert.ok(app.includes("params.degradationPreference='balanced';"));
  assert.ok(app.includes("back.degradationPreference=keep;"));
  assert.ok(app.includes('track.resolutionKickHoldUntil=now+RESOLUTION_KICK_HOLD_MS;'));
  assert.ok(app.includes('Date.now()>=(track.resolutionKickHoldUntil||0)'));
  assert.ok(app.includes('if(track.resolutionStuckSince&&height>track.resolutionStuckHeight)'));
  assert.ok(app.includes('本机资源释放后会自动尝试恢复'));
});

test('the UI exposes recommended game, HD game and text presets plus an independent scene select', () => {
  assert.ok(html.includes('data-q="fast" data-scene="motion">游戏'));
  assert.ok(html.includes('data-q="full" data-scene="motion">高清游戏'));
  assert.ok(html.includes('data-q="1080" data-scene="text">文字 / 文档'));
  assert.ok(html.includes('<select id="shareScene">'));
  assert.ok(html.includes('value="motion">游戏 / 视频 · 流畅优先'));
  assert.ok(html.includes('value="text">文字 / 文档 · 清晰优先'));
  assert.ok(html.includes('<select id="quality">'));
  for (const option of [
    'value="540">省流 · 540p / 15 帧',
    'value="720">标准 · 720p / 30 帧',
    'value="1080">清晰 · 1080p / 30 帧',
    'value="fast">流畅 · 720p / 60 帧',
    'value="full">高清 · 1080p / 60 帧',
    'value="quick">实验 · 720p / 90 帧',
    'value="ultra">实验 · 1080p / 90 帧',
  ]) {
    assert.ok(html.includes(option), option);
  }
  assert.ok(html.includes('<p id="shareHint">'));
  assert.doesNotMatch(html, /data-q="ultra"/);
});

test('90 fps is marked experimental and the guide explains scene, bandwidth and fan-out tradeoffs', () => {
  for (const text of [
    '文字 / 文档优先清晰度：网络紧张时先降帧率、保分辨率。',
    '游戏 / 视频优先流畅度：网络紧张时优先保帧率。',
    '90 帧为实验档，需要 90Hz 以上显示器、硬件编码和稳定上行。',
    '多人观看时会按人数限制单路码率。',
    '共享声音需在浏览器的分享窗口中勾选。',
  ]) {
    assert.ok(app.includes(text), text);
  }
});

test('preset buttons update both settings and keep pressed state in sync', () => {
  assert.ok(perf.includes("b.setAttribute('aria-pressed',String(b.dataset.q===$('quality').value&&(b.dataset.scene||'motion')===$('shareScene').value))"));
  assert.ok(perf.includes("$('quality').value=b.dataset.q;"));
  assert.ok(perf.includes("$('shareScene').value=b.dataset.scene||'motion';"));
  assert.ok(perf.includes('applyShareSettings()'));
  assert.doesNotMatch(perf, /previewLocal'\)\.checked=b\.dataset/);
});

test('scene and quality changes are saved, and old saved qualities keep their former hint polarity', () => {
  assert.ok(app.includes("const initialQuality=Object.hasOwn(profiles,localStorage.quality)?localStorage.quality:'fast';"));
  assert.ok(app.includes("const savedScene=localStorage.siShareScene;"));
  assert.ok(app.includes("$('shareScene').value=savedScene==='text'||savedScene==='motion'?savedScene:(profiles[initialQuality].f>=60?'motion':'text');"));
  assert.ok(app.includes("if(persist){localStorage.quality=$('quality').value;localStorage.siShareScene=$('shareScene').value}"));
  assert.ok(app.includes("$('quality').onchange=applyShareSettings;"));
  assert.ok(app.includes("$('shareScene').onchange=applyShareSettings;"));
});

test('viewer-count changes refresh the sender limit and diagnostics explain restrictions', () => {
  assert.ok(perf.includes('const previous=t.viewers;t.viewers=m.viewers;'));
  assert.ok(perf.includes("if(previous>0&&m.viewers>0&&previous!==m.viewers&&!t.tuning)limit('screen')"));
  assert.ok(app.includes("cpu:'本机编码受限，可降低帧率/分辨率'"));
  assert.ok(app.includes("bandwidth:'带宽受限，已自动取舍'"));
  assert.ok(app.includes("fanoutCapped?'多人观看限码率':'',"));
  assert.ok(app.includes("'当前场景：'+sceneName(track.scene)"));
  assert.ok(app.includes("track.scaled?'自动降分辨率':''"));
});

test('the updated share logic is cache-busted for existing browsers', () => {
  assert.ok(html.includes('app.js?v=20261230-audio-quality1'));
  assert.ok(html.includes('<script defer src="performance.js?v=20261230-audio-quality1"></script>'));
  assert.ok(html.includes('style.css?v=20261230-audio-quality1'));
});
