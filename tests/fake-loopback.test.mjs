// Offline tests for the test-only fake LoopbackCapture helper library.
// Run with: node --test tests/fake-loopback.test.mjs
//
// What these tests cover (all offline, no network ports, no real audio device):
//   * csc build of the fake helper + `--check-support` exit 0
//   * capture mode: 48 kHz mono s16le, 750 Hz / amp ~2000, 960-sample (1920 B)
//     20 ms frames paced in real time; clean exit when stdin closes
//   * PCM analysis helper
//   * temp native package copy: ONLY LoopbackCapture.exe is replaced; the
//     candidate SoundCore.exe hash is preserved and the source package is
//     hashed before/after to prove it is untouched; wrong candidate hash is
//     refused.
//
// The real SFU screen+sound integration run lives in
// scripts/e2e/fixtures/fake-loopback/verify-native-screen-sound.mjs and needs
// an exclusive local-port window; these tests never bind ports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FAKE_LOOPBACK, buildFakeLoopback, runFakeHelper, runFakeHelperCheckSupport,
  analyzePcm16leMono, prepareFakeNativePackage, sha256File, REPO_ROOT,
} from '../scripts/e2e/lib/fake-loopback.mjs';

const CLEAN_PACKAGE = path.resolve(
  REPO_ROOT, '..', 'default-workspace', 'native-app', 'qa', 'sandbox', 'phase5-rc15-clean', 'SoundIsle-Windows-x64',
);

function makeSine({ freq, amp, seconds, sampleRate = 48000 }) {
  const n = Math.round(sampleRate * seconds);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.round(amp * Math.sin(2 * Math.PI * freq * i / sampleRate));
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i * 2);
  }
  return buf;
}

test('fake helper builds with csc and --check-support exits 0 with marker', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'fake-loopback-test-'));
  try {
    const exe = path.join(tmp, 'FakeLoopbackCapture.exe');
    const built = await buildFakeLoopback({ outPath: exe });
    assert.equal(built.ok, true);
    assert.equal(built.checkSupport.status, 0);
    assert.equal(built.checkSupport.markerPresent, true);
    assert.equal(built.checkSupport.stdout, 'supported build=26300 min=20348 fake-loopback=1');
    assert.ok(built.bytes > 1000, 'exe should be a real PE binary');
    assert.match(built.sha256, /^[0-9a-f]{64}$/);
    assert.equal(built.sha256, sha256File(exe));
    const again = runFakeHelperCheckSupport(exe);
    assert.equal(again.ok, true);
    assert.equal(again.status, 0);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('capture mode emits real-time 750 Hz amp~2000 20 ms s16le mono frames and stops on stdin EOF', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'fake-loopback-test-'));
  try {
    const exe = path.join(tmp, 'FakeLoopbackCapture.exe');
    await buildFakeLoopback({ outPath: exe });
    const r = await runFakeHelper(exe, {
      args: ['--exclude', '424242', '--stdout', '--stdin-stop', '--quiet'],
      captureMs: 1100,
      timeoutMs: 8000,
    });
    assert.equal(r.timedOut, false, 'helper must exit after stdin closes (--stdin-stop)');
    assert.equal(r.exitCode, 0, `helper exit code (stderr: ${r.stderr})`);
    assert.equal(r.ok, true);
    assert.ok(r.durationMs >= 1000 && r.durationMs < 3000, `duration ${r.durationMs}ms`);
    const a = r.analysis;
    assert.equal(a.bytes % FAKE_LOOPBACK.frameBytes, 0, 'stdout must be whole 1920-byte frames');
    assert.ok(a.frames >= 40 && a.frames <= 70, `frames=${a.frames} for ~1.1s at 50 fps`);
    assert.equal(a.samples, a.frames * 960);
    assert.ok(a.peakInt16 >= 1850 && a.peakInt16 <= 2050, `peak=${a.peakInt16} (amp ~2000)`);
    assert.ok(a.rmsInt16 >= 1300 && a.rmsInt16 <= 1500, `rms=${a.rmsInt16} (~1414)`);
    assert.ok(Math.abs(a.estimatedFreqHz - 750) <= 10, `estimated freq=${a.estimatedFreqHz} Hz`);
    assert.ok(a.tonePowerRatio > 0.9, `750 Hz tone power ratio=${a.tonePowerRatio}`);
    assert.equal(a.clippedSamples, 0);
    // Real-time cadence: frames arrive ~20 ms apart (allow scheduling slack).
    const times = r.frameArrivalTimesMs;
    assert.ok(times.length >= a.frames - 2, `arrival timestamps ${times.length} for ${a.frames} frames`);
    assert.ok(times[0] <= 250, `first frame at ${times[0]}ms`);
    const span = times[times.length - 1] - times[0];
    const avgGap = span / Math.max(1, times.length - 1);
    assert.ok(avgGap >= 17 && avgGap <= 24, `average inter-frame gap=${avgGap.toFixed(2)}ms (target 20ms)`);
    // 1.1s of capture should not be burst-written instantly.
    assert.ok(span >= 850, `frames should be paced in real time, span=${span}ms`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('PCM analysis helper identifies 750 Hz tone and rejects a different frequency', () => {
  const good = analyzePcm16leMono(makeSine({ freq: 750, amp: 2000, seconds: 0.6 }));
  assert.ok(Math.abs(good.estimatedFreqHz - 750) <= 5, `freq=${good.estimatedFreqHz}`);
  assert.ok(good.peakInt16 >= 1990 && good.peakInt16 <= 2001);
  assert.ok(good.rmsInt16 >= 1400 && good.rmsInt16 <= 1430);
  assert.ok(good.tonePowerRatio > 0.95, `ratio=${good.tonePowerRatio}`);
  const other = analyzePcm16leMono(makeSine({ freq: 500, amp: 2000, seconds: 0.6 }));
  assert.ok(Math.abs(other.estimatedFreqHz - 500) <= 5, `freq=${other.estimatedFreqHz}`);
  assert.ok(other.tonePowerRatio < 0.2, `non-750Hz ratio should be small, got ${other.tonePowerRatio}`);
});

test('fake package preparation replaces only LoopbackCapture.exe and never modifies the source package', async t => {
  if (!existsSync(CLEAN_PACKAGE)) {
    t.skip(`clean rc.15 candidate package not present at expected sibling path (${path.relative(REPO_ROOT, CLEAN_PACKAGE)})`);
    return;
  }
  const work = await mkdtemp(path.join(os.tmpdir(), 'fake-loopback-pkg-'));
  try {
    const helperExe = path.join(work, 'FakeLoopbackCapture.exe');
    const built = await buildFakeLoopback({ outPath: helperExe });
    const dest = path.join(work, 'fake-native-package');
    const beforeSoundCore = sha256File(path.join(CLEAN_PACKAGE, 'SoundCore.exe'));
    const beforeHelper = sha256File(path.join(CLEAN_PACKAGE, 'LoopbackCapture.exe'));
    const prepared = await prepareFakeNativePackage({
      sourcePackage: CLEAN_PACKAGE,
      destination: dest,
      helperExe,
    });
    assert.equal(prepared.soundCoreMatchesExpected, true);
    assert.equal(prepared.soundCoreSha256, FAKE_LOOPBACK.expectedSoundCoreSha256);
    assert.equal(prepared.originalSoundCoreSha256, beforeSoundCore);
    assert.equal(prepared.soundCoreSha256, beforeSoundCore, 'SoundCore.exe in the copy must be byte-identical');
    assert.equal(prepared.originalHelperSha256, beforeHelper);
    assert.equal(prepared.fakeHelperSha256, built.sha256);
    assert.equal(prepared.helperReplaced, true);
    assert.equal(prepared.originalUnchanged, true);
    assert.equal(sha256File(path.join(dest, 'LoopbackCapture.exe')), built.sha256);
    assert.notEqual(prepared.fakeHelperSha256, prepared.originalHelperSha256);
    assert.equal(prepared.helperCheckSupport.ok, true);
    assert.equal(prepared.version, '0.2.0-rc.15');
    // Source package hashes unchanged after preparation.
    assert.equal(sha256File(path.join(CLEAN_PACKAGE, 'SoundCore.exe')), beforeSoundCore);
    assert.equal(sha256File(path.join(CLEAN_PACKAGE, 'LoopbackCapture.exe')), beforeHelper);
    // The temp package really runs the fake --check-support.
    const check = runFakeHelperCheckSupport(path.join(dest, 'LoopbackCapture.exe'));
    assert.equal(check.ok, true);
    assert.equal(check.markerPresent, true);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('fake package preparation refuses a package whose SoundCore hash is not the expected clean rc.15 candidate', async t => {
  if (!existsSync(CLEAN_PACKAGE)) {
    t.skip('clean rc.15 candidate package not present');
    return;
  }
  const work = await mkdtemp(path.join(os.tmpdir(), 'fake-loopback-pkg-'));
  try {
    const helperExe = path.join(work, 'FakeLoopbackCapture.exe');
    await buildFakeLoopback({ outPath: helperExe });
    await assert.rejects(
      () => prepareFakeNativePackage({
        sourcePackage: CLEAN_PACKAGE,
        destination: path.join(work, 'fake-native-package'),
        helperExe,
        expectedSoundCoreSha256: 'deadbeef'.repeat(8),
      }),
      /does not match expected clean rc\.15 candidate/,
    );
    // Refusal must happen before any copy/modification.
    assert.equal(existsSync(path.join(work, 'fake-native-package')), false);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
