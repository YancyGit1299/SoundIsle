// Regression checks for the remote-audio playback fix.
// Run with: node --test tests/audio-playback.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../site/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../site/style.css', import.meta.url), 'utf8');

test('remote voice is played directly from the WebRTC track', () => {
  assert.doesNotMatch(app, /enhancedVoiceStream/);
  assert.doesNotMatch(app, /voiceEnhance/);
  const attach = app.slice(app.indexOf('function attach(p,k,t){'), app.indexOf('let unlockArmed=false;'));
  assert.match(attach, /new MediaStream\(\[t\]\)/);
  assert.match(attach, /a\.srcObject=route\.stream/);
  assert.match(attach, /playRemoteAudio\(a\)/);
  assert.doesNotMatch(attach, /MediaStreamAudioDestinationNode|createMediaStreamDestination/);
});

test('the unusable remote voice-enhancement switch is removed from the UI', () => {
  assert.doesNotMatch(html, /id="voiceEnhance"/);
  assert.doesNotMatch(html, /人声增强/);
  assert.match(html, /<button hidden id="unlock">开启声音<\/button>/);
});

test('blocked autoplay is surfaced and recovers on a user gesture', () => {
  assert.match(app, /function armAudioUnlock\(\)/);
  assert.match(app, /toast\('浏览器限制了自动播放，请点击“开启声音”。'\)/);
  assert.match(app, /addEventListener\('pointerdown',retry,\{capture:true,once:true\}\)/);
  assert.match(app, /addEventListener\('keydown',retry,\{capture:true,once:true\}\)/);
  assert.match(app, /if\(e\.name==='NotAllowedError'\)\{armAudioUnlock\(\);return false\}/);
  assert.match(app, /\$\('unlock'\)\.onclick=unlockAudio;/);
  assert.match(app, /if\(!deaf\)playRemoteAudio\(a\)/);
});

test('an unavailable saved speaker falls back to the default output', () => {
  assert.match(app, /function applyAudioSink\(a\)/);
  assert.match(app, /a\.setSinkId\(sink\)\.catch\(\(\)=>\{/);
  assert.match(app, /\$\('outDevice'\)\.value='';/);
  assert.match(app, /setSinkId\(''\)/);
});

test('starting the local microphone keeps remote shared audio alive', () => {
  assert.match(app, /function resumeRemotePlayback\(\)/);
  assert.match(app, /a\.onpause=\(\)=>\{if\(!a\.isConnected\|\|!a\.srcObject\|\|a\.muted\)return;/);
  assert.match(app, /if\(k==='mic'&&t\)\{resumeRemotePlayback\(\);setTimeout\(\(\)=>\{if\(room\)resumeRemotePlayback\(\)\},350\)\}/);
  assert.match(app, /for\(const p of peers\.values\(\)\)if\(p!==self\)for\(const a of Object\.values\(p\.audios\|\|\{\}\)\)/);
});

test('cache-busted assets and prominent unlock styling are shipped', () => {
  assert.match(html, /app\.js\?v=20261229-audio-fix2/);
  assert.match(html, /style\.css\?v=20261229-audio-fix1/);
  assert.match(css, /#unlock\{background:var\(--lime\)/);
  assert.match(css, /@keyframes unlock-pulse/);
});
