// Deterministic state-machine checks for automatic capture resolution steps.
// Run with: node --test tests/capture-switch-logic.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../site/app.js', import.meta.url), 'utf8');
const start = app.indexOf('const CAPTURE_RECOVERY_SAMPLES=');
const end = app.indexOf('async function frameInfo(){');
assert.ok(start > 0 && end > start, 'capture switching logic is present');
const logic = app.slice(start, end);

test('capture resolution switching honors the 40 fps floor, cooldowns, recovery and balance unlock', async () => {
  const calls = { apply: 0, limit: 0 };
  const toasts = [];
  let now = 1_000_000;
  const profiles = { full: { h: 1080, f: 60, b: 4_500_000 } };
  const context = {
    profiles,
    tracks: {},
    senders: { screen: {} },
    console,
    Math,
    Number,
    JSON,
    Date: { now: () => now },
    toast: (s) => toasts.push(s),
    limit: async () => { calls.limit++; },
  };
  vm.createContext(context);
  new vm.Script(logic).runInContext(context);

  const makeTrack = (height) => ({
    profile: 'full',
    scene: 'motion',
    waiting: false,
    viewers: 1,
    settings: { height, width: Math.round(height * 16 / 9), frameRate: 60 },
    getSettings() { return { ...this.settings }; },
    async applyConstraints(c) {
      calls.apply++;
      if (c.height?.max) this.settings.height = c.height.max;
      if (c.width?.max) this.settings.width = c.width.max;
    },
  });
  const stats = (height, reason = 'none') => ({
    frameHeight: height,
    qualityLimitationReason: reason,
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const sender = (t, captured, sent = captured, bitrate = 2_000_000) => {
    context.checkSender(t, stats(t.settings.height), captured, sent, bitrate);
  };

  // 40 fps is the floor, so a 60 fps profile must stay at full capture resolution.
  const steady = makeTrack(1080);
  context.tracks.screen = steady;
  for (let i = 0; i < 12; i++) {
    now += 1000;
    sender(steady, 40);
  }
  await tick();
  assert.equal(steady.settings.height, 1080);
  assert.equal(calls.apply, 0);
  assert.equal(steady.captureSlow || 0, 0);

  // Seven below-floor samples are not enough; the eighth starts a 720p fallback.
  const fallback = makeTrack(1080);
  context.tracks.screen = fallback;
  now = 2_000_000;
  for (let i = 0; i < 7; i++) sender(fallback, 39);
  await tick();
  assert.equal(calls.apply, 0);
  assert.equal(fallback.captureSlow, 7);
  sender(fallback, 39);
  await tick();
  assert.equal(calls.apply, 1);
  assert.equal(fallback.settings.height, 720);
  assert.equal(fallback.captureFallbackH, 720);
  assert.equal(fallback.captureChangedAt, now);

  // A deeper drop needs 12 samples and at least 25 seconds since the last switch.
  calls.apply = 0;
  for (let i = 0; i < 12; i++) sender(fallback, 39);
  await tick();
  assert.equal(calls.apply, 0);
  now = fallback.captureChangedAt + 24_999;
  sender(fallback, 39);
  await tick();
  assert.equal(calls.apply, 0);
  now = fallback.captureChangedAt + 25_000;
  sender(fallback, 39);
  await tick();
  assert.equal(calls.apply, 1);
  assert.equal(fallback.settings.height, 540);
  assert.equal(fallback.captureFallbackH, 540);

  // Restoring one step needs 50 stable samples. The next step waits for a new cooldown.
  const recovery = makeTrack(540);
  Object.assign(recovery, {
    captureFallbackH: 540,
    scaled: 540,
    frameFallback: true,
    captureChangedAt: 0,
    captureGood: 0,
    captureRecoveryAttempted: false,
    captureNoRecovery: false,
  });
  context.tracks.screen = recovery;
  calls.apply = 0;
  now = 3_000_000;
  for (let i = 0; i < 49; i++) sender(recovery, 55, 54, 2_500_000);
  await tick();
  assert.equal(calls.apply, 0);
  sender(recovery, 55, 54, 2_500_000);
  await tick();
  assert.equal(calls.apply, 1);
  assert.equal(recovery.settings.height, 720);
  assert.equal(recovery.captureFallbackH, 720);
  assert.equal(recovery.captureRecoveryAttempted, true);

  calls.apply = 0;
  for (let i = 0; i < 50; i++) sender(recovery, 55, 54, 2_500_000);
  await tick();
  assert.equal(calls.apply, 0);
  now += 25_000;
  sender(recovery, 55, 54, 2_500_000);
  await tick();
  assert.equal(calls.apply, 1);
  assert.equal(recovery.settings.height, 1080);
  assert.equal(recovery.captureFallbackH, 0);
  assert.equal(recovery.scaled, 0);

  // Stale clarity-protection mode is released after 10 non-bandwidth samples.
  const balance = makeTrack(318);
  Object.assign(balance, { balance: true, balanceGood: 0, captureFallbackH: 0, scaled: 0 });
  context.tracks.screen = balance;
  calls.limit = 0;
  for (let i = 0; i < 9; i++) sender(balance, 45, 40, 1_000_000);
  await tick();
  assert.equal(balance.balance, true);
  assert.equal(calls.limit, 0);
  sender(balance, 45, 40, 1_000_000);
  await tick();
  assert.equal(balance.balance, false);
  assert.equal(balance.balanceGood, 0);
  assert.equal(calls.limit, 1);

  assert.ok(toasts.some((s) => s.includes('保持目标帧率')));
});
