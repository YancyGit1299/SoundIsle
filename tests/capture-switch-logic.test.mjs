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

function setup(startNow = 1_000_000) {
  const calls = { apply: 0, limit: 0, setParams: 0, prefs: [] };
  const toasts = [];
  let now = startNow;
  const profiles = { full: { h: 1080, f: 60, b: 4_500_000 } };
  const sender = {
    getParameters() {
      return {
        encodings: [{ active: true }],
        degradationPreference: calls.prefs.at(-1) || 'maintain-framerate',
      };
    },
    async setParameters(p) {
      calls.setParams++;
      calls.prefs.push(p.degradationPreference);
    },
  };
  const context = {
    profiles,
    tracks: {},
    senders: { screen: sender },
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

  const tick = () => new Promise((resolve) => setImmediate(resolve));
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
  const stats = (height, reason = 'none', extra = {}) => ({
    frameHeight: height,
    qualityLimitationReason: reason,
    ...extra,
  });
  const send = (track, captured, sent = captured, bitrate = 2_000_000) => {
    context.checkSender(track, stats(track.settings.height, 'none'), captured, sent, bitrate);
  };
  const sendRaw = (track, stat, captured, sent, bitrate, availableBitrate) => {
    context.checkSender(track, stat, captured, sent, bitrate, availableBitrate);
  };
  return {
    calls, toasts, context, profiles, tick, makeTrack, stats, send, sendRaw, sender,
    get now() { return now; },
    set now(value) { now = value; },
  };
}

test('capture resolution switching keeps the 40 fps floor and lowers first at 720p then 540p', async () => {
  const h = setup();
  const steady = h.makeTrack(1080);
  h.context.tracks.screen = steady;
  for (let i = 0; i < 12; i++) {
    h.now += 1000;
    h.send(steady, 40);
  }
  await h.tick();
  assert.equal(steady.settings.height, 1080);
  assert.equal(h.calls.apply, 0);
  assert.equal(steady.captureSlow || 0, 0);

  const fallback = h.makeTrack(1080);
  h.context.tracks.screen = fallback;
  h.now = 2_000_000;
  for (let i = 0; i < 7; i++) h.send(fallback, 39);
  await h.tick();
  assert.equal(h.calls.apply, 0);
  assert.equal(fallback.captureSlow, 7);
  h.send(fallback, 39);
  await h.tick();
  assert.equal(h.calls.apply, 1);
  assert.equal(fallback.settings.height, 720);
  assert.equal(fallback.captureFallbackH, 720);
  assert.equal(fallback.captureChangedAt, h.now);

  // A deeper drop needs 12 samples and at least 25 seconds since the last switch.
  h.calls.apply = 0;
  for (let i = 0; i < 12; i++) {
    h.now += 1000;
    h.send(fallback, 39);
  }
  await h.tick();
  assert.equal(h.calls.apply, 0);
  h.now = fallback.captureChangedAt + 24_999;
  h.send(fallback, 39);
  await h.tick();
  assert.equal(h.calls.apply, 0);
  h.now = fallback.captureChangedAt + 25_000;
  h.send(fallback, 39);
  await h.tick();
  assert.equal(h.calls.apply, 1);
  assert.equal(fallback.settings.height, 540);
  assert.equal(fallback.captureFallbackH, 540);
});

test('40 fps capture can recover after resource contention, with a timed retry instead of a permanent lock', async () => {
  const h = setup(3_000_000);
  const track = h.makeTrack(540);
  Object.assign(track, {
    captureFallbackH: 540,
    scaled: 540,
    frameFallback: true,
    captureChangedAt: h.now,
    captureGood: 0,
    captureRecoveryAttempted: false,
  });
  h.context.tracks.screen = track;

  // Recovery now uses the 40 fps floor rather than requiring 90% of a 60 fps target.
  for (let i = 0; i < 19; i++) {
    h.now += 1000;
    h.send(track, 40, 40, 2_000_000);
  }
  await h.tick();
  assert.equal(h.calls.apply, 0);
  assert.equal(track.captureGood, 19);

  // Twenty stable samples inside the 25 second switch cooldown must wait.
  h.now += 1000;
  h.send(track, 40, 40, 2_000_000);
  await h.tick();
  assert.equal(h.calls.apply, 0);
  assert.equal(track.captureGood, 20);
  h.now = track.captureChangedAt + 25_000;
  h.send(track, 40, 40, 2_000_000);
  await h.tick();
  assert.equal(h.calls.apply, 1);
  assert.equal(track.settings.height, 720);
  assert.equal(track.captureFallbackH, 720);
  assert.equal(track.captureRecoveryAttempted, true);

  // A second low-capture episode after a recovery starts a 60 second retry backoff.
  h.calls.apply = 0;
  h.now = track.captureChangedAt + 25_000;
  for (let i = 0; i < 12; i++) {
    h.now += 1000;
    h.send(track, 39, 39, 2_000_000);
  }
  await h.tick();
  assert.equal(h.calls.apply, 1);
  assert.equal(track.settings.height, 540);
  assert.equal(track.captureRecoveryRetryAt, track.captureChangedAt + 60_000);

  // Sustained 40 fps can accumulate before the backoff ends, but cannot jump early.
  h.calls.apply = 0;
  h.now = track.captureChangedAt + 25_000;
  for (let i = 0; i < 20; i++) {
    h.now += 1000;
    h.send(track, 40, 40, 2_000_000);
  }
  await h.tick();
  assert.equal(h.calls.apply, 0);
  assert.equal(track.settings.height, 540);
  assert.equal(track.captureGood, 20);

  // The next sample after the backoff restores one step; it is not locked for the share.
  h.now = track.captureRecoveryRetryAt;
  h.send(track, 40, 40, 2_000_000);
  await h.tick();
  assert.equal(h.calls.apply, 1);
  assert.equal(track.settings.height, 720);
});

test('a rejected restore is retried after its backoff instead of disabling recovery', async () => {
  const h = setup(4_000_000);
  const track = h.makeTrack(540);
  Object.assign(track, {
    captureFallbackH: 540,
    scaled: 540,
    frameFallback: true,
    captureChangedAt: h.now - 30_000,
    captureGood: 0,
    captureRecoveryAttempted: true,
  });
  h.context.tracks.screen = track;
  const original = track.applyConstraints.bind(track);
  let refusing = true;
  track.applyConstraints = async (c) => {
    if (refusing) throw new Error('busy');
    return original(c);
  };

  for (let i = 0; i < 20; i++) {
    h.now += 1000;
    h.send(track, 40, 40, 2_000_000);
  }
  await h.tick();
  assert.equal(track.settings.height, 540);
  assert.equal(track.captureRecoveryRetryAt, h.now + 60_000);
  assert.equal(track.captureNoRecovery, undefined);

  refusing = false;
  h.now = track.captureRecoveryRetryAt - 19_000;
  for (let i = 0; i < 19; i++) {
    h.now += 1000;
    h.send(track, 40, 40, 2_000_000);
  }
  await h.tick();
  assert.equal(track.settings.height, 540, 'still inside the retry backoff');
  h.now = track.captureRecoveryRetryAt;
  h.send(track, 40, 40, 2_000_000);
  await h.tick();
  assert.equal(track.settings.height, 720);
  assert.equal(track.captureFallbackH, 720);
});

test('clarity protection is released after 10 non-bandwidth samples', async () => {
  const h = setup(5_000_000);
  const track = h.makeTrack(318);
  Object.assign(track, {
    balance: true,
    balanceGood: 0,
    captureFallbackH: 0,
    scaled: 0,
  });
  h.context.tracks.screen = track;
  for (let i = 0; i < 9; i++) h.send(track, 45, 40, 1_000_000);
  await h.tick();
  assert.equal(track.balance, true);
  assert.equal(h.calls.limit, 0);
  h.send(track, 45, 40, 1_000_000);
  await h.tick();
  assert.equal(track.balance, false);
  assert.equal(track.balanceGood, 0);
  assert.equal(h.calls.limit, 1);
});

test('a low-resolution bandwidth wedge toggles degradationPreference, clears balance and is rate-limited', async () => {
  const h = setup(6_000_000);
  const track = h.makeTrack(1080);
  Object.assign(track, {
    balance: true,
    balanceGood: 0,
    captureFallbackH: 0,
    scaled: 0,
  });
  h.context.tracks.screen = track;
  const wedge = () => h.stats(318, 'bandwidth', { targetBitrate: 4_500_000 });
  const feed = () => h.sendRaw(track, wedge(), 7, 3, 300_000);

  for (let i = 0; i < 6; i++) {
    h.now += 1000;
    feed();
  }
  await h.tick();
  assert.deepEqual(h.calls.prefs, [], 'the wedge must hold before it is kicked');

  h.now += 1000;
  feed();
  await h.tick();
  assert.deepEqual(h.calls.prefs, ['balanced', 'maintain-framerate']);
  assert.equal(track.balance, false);
  assert.equal(track.resolutionKickAt, h.now);
  assert.equal(track.resolutionKickHoldUntil, h.now + 15_000);
  assert.equal(h.calls.limit, 1);
  assert.ok(h.toasts.some((s) => s.includes('恢复发送画质')));

  // The hold window lets the browser recover before clarity protection can be re-entered.
  h.now += 1000;
  feed();
  await h.tick();
  assert.equal(track.balance, false);
  assert.equal(h.calls.prefs.length, 2);
  assert.equal(h.calls.limit, 1);

  // If the wedge remains after the window, protect the stream again until the next kick backoff.
  h.now = track.resolutionKickHoldUntil;
  feed();
  await h.tick();
  assert.equal(track.balance, true);
  assert.equal(h.calls.prefs.length, 2);
  assert.equal(h.calls.limit, 2);
});

test('a low-resolution wedge that spends a low budget is kicked when the transport reports bandwidth headroom', async () => {
  const h = setup(6_500_000);
  const track = h.makeTrack(1080);
  Object.assign(track, {
    balance: true,
    balanceGood: 0,
    captureFallbackH: 0,
    scaled: 0,
  });
  h.context.tracks.screen = track;
  const wedge = () => h.stats(180, 'bandwidth', { targetBitrate: 600_000 });
  for (let i = 0; i < 7; i++) {
    h.now += 1000;
    // Real Chrome 159 measurement while wedged at 320x180: target 600 kbit/s,
    // encoded about 585 kbit/s, but available outgoing bandwidth about 1.2 Mbit/s.
    h.sendRaw(track, wedge(), 58, 57, 585_000, 1_200_000);
  }
  await h.tick();
  assert.deepEqual(h.calls.prefs, ['balanced', 'maintain-framerate']);
  assert.equal(track.balance, false);
  assert.equal(h.calls.limit, 1);
});

test('the resolution watchdog does not kick CPU limits, genuine budget use, healthy heights or climbing output', async () => {
  const feedCase = async (reason, targetBitrate, encodedBitrate, heights, availableBitrate) => {
    const h = setup(7_000_000);
    const track = h.makeTrack(1080);
    Object.assign(track, { balance: true, balanceGood: 0, captureFallbackH: 0, scaled: 0 });
    h.context.tracks.screen = track;
    for (const height of heights) {
      h.now += 1000;
      h.sendRaw(track, h.stats(height, reason, { targetBitrate }), 40, 30, encodedBitrate, availableBitrate);
    }
    await h.tick();
    return { h, track };
  };

  const cpu = await feedCase('cpu', 4_500_000, 300_000, [318, 318, 318, 318, 318, 318, 318], 5_000_000);
  assert.deepEqual(cpu.h.calls.prefs, []);

  const spending = await feedCase('bandwidth', 600_000, 550_000, [318, 318, 318, 318, 318, 318, 318], 650_000);
  assert.deepEqual(spending.h.calls.prefs, []);

  const healthy = await feedCase('bandwidth', 4_500_000, 300_000, [1080, 1080, 1080, 1080, 1080, 1080, 1080], 5_000_000);
  assert.deepEqual(healthy.h.calls.prefs, []);

  const climbing = await feedCase('bandwidth', 4_500_000, 300_000, [318, 360, 405, 450, 540, 720], 5_000_000);
  assert.deepEqual(climbing.h.calls.prefs, []);
});

test('a browser refusal backs off rather than retrying the resolution kick every second', async () => {
  const h = setup(8_000_000);
  const track = h.makeTrack(1080);
  Object.assign(track, { balance: true, balanceGood: 0, captureFallbackH: 0, scaled: 0 });
  h.context.tracks.screen = track;
  h.sender.setParameters = async () => {
    h.calls.setParams++;
    throw new Error('refused');
  };
  const wedge = () => h.stats(318, 'bandwidth', { targetBitrate: 4_500_000 });
  for (let i = 0; i < 7; i++) {
    h.now += 1000;
    h.sendRaw(track, wedge(), 7, 3, 300_000);
  }
  await h.tick();
  assert.equal(track.resolutionKickAt, h.now);
  assert.equal(h.calls.setParams, 2, 'balanced write and fallback restore were both refused');
  assert.equal(track.balance, true);

  for (let i = 0; i < 8; i++) {
    h.now += 1000;
    h.sendRaw(track, wedge(), 7, 3, 300_000);
  }
  await h.tick();
  assert.equal(h.calls.setParams, 2, 'no retry during the one-minute backoff');
  assert.equal(track.balance, true);
});
