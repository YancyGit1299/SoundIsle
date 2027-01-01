// Test-only fake LoopbackCapture helper library (WEB repo, zero-human tests).
//
// Purpose
//   SoundCore.exe resolves its shared-system-sound helper from its own directory
//   (homeDir): `LoopbackCapture.exe --check-support`, then
//   `LoopbackCapture.exe --exclude <pid> --stdout --stdin-stop --quiet`.
//   Real LoopbackCapture captures host audio (privacy-sensitive, and not
//   automatable in a quiet/zero-human gate). For automation we build a tiny
//   fake helper that emits a deterministic 750 Hz / amp 2000 / 48 kHz mono
//   s16le 20 ms PCM stream, and run SoundCore from a TEMPORARY COPY of the
//   clean rc.15 package whose LoopbackCapture.exe is the only replaced file.
//
//   SoundCore.exe, libopus.dll, ffmpeg.exe/ffplay.exe and the native candidate
//   repo/package are NEVER modified. The original package is hashed before and
//   after package preparation to prove it stayed untouched.
//
// Honest scope
//   The fake helper substitutes for real system-sound capture. Tests that use
//   it verify SoundCore's helper-spawn -> PCM pipe -> Opus 96 kbps -> RTP ->
//   SFU path and the real screen share/decode path; they do NOT verify real
//   system audio capture, real speaker audio, echo exclusion or listening
//   quality. Result/evidence documents must say so.
//
// Exports for Phase 4 interop (task-24) and tests:
//   FAKE_LOOPBACK, REPO_ROOT, DEFAULT_HELPER_OUT, HELPER_SOURCE
//   buildFakeLoopback(), runFakeHelperCheckSupport(), runFakeHelper()
//   analyzePcm16leMono(), prepareFakeNativePackage()
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { cp, copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(LIB_DIR, '..', '..', '..');
export const FIXTURE_DIR = path.join(REPO_ROOT, 'scripts', 'e2e', 'fixtures', 'fake-loopback');
export const HELPER_SOURCE = path.join(FIXTURE_DIR, 'FakeLoopbackCapture.cs');
export const DEFAULT_HELPER_OUT = path.join(
  REPO_ROOT, 'tests', 'browser', 'results', 'final', 'native-screen-sound', 'bin', 'FakeLoopbackCapture.exe',
);

// Must match FakeLoopbackCapture.cs.
export const FAKE_LOOPBACK = Object.freeze({
  kind: 'test-only-fake-loopback',
  frequencyHz: 750,
  amplitude: 2000,
  sampleRate: 48000,
  channels: 1,
  bitsPerSample: 16,
  frameSamples: 960,
  frameMs: 20,
  frameBytes: 1920,
  bytesPerSecond: 96000,
  checkSupportMarker: 'fake-loopback=1',
  // Clean rc.15 native candidate SoundCore.exe (commit 13063fb / final package).
  expectedSoundCoreSha256: 'e6c2a8bbe7a516fd139a8940ae949dc1c3c90b84adcc0375dbb86160642f4d7d',
  // Local-only test SFU that Phase 4 interop already used (built from the same
  // Go server source, no soundnative tag). Callers may override --server.
  defaultServerHint: path.join(os.tmpdir(), 'SoundIsle-v18-e2e-server.exe'),
});

export const KNOWN_CSC = Object.freeze([
  process.env.SOUNDISLE_CSC || '',
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
  'csc.exe',
].filter(Boolean));

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sha256File(filePath) {
  return sha256(readFileSync(filePath));
}

export function resolveCsc(explicit) {
  const candidates = explicit ? [explicit, ...KNOWN_CSC] : [...KNOWN_CSC];
  for (const c of candidates) {
    if (!c) continue;
    if (c === 'csc.exe') return c;
    if (existsSync(c)) return c;
  }
  throw new Error('no .NET Framework 4.x csc.exe found (set SOUNDISLE_CSC or pass --csc)');
}

function runSync(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8', windowsHide: true, timeout: opts.timeoutMs ?? 60000, ...opts,
  });
  return {
    status: r.status, signal: r.signal ?? null,
    stdout: r.stdout ?? '', stderr: r.stderr ?? '',
    error: r.error ? String(r.error.message || r.error) : null,
  };
}

export function runFakeHelperCheckSupport(exePath, opts = {}) {
  if (!exePath || !existsSync(exePath)) throw new Error(`fake helper not found: ${exePath}`);
  const r = runSync(exePath, ['--check-support'], { timeoutMs: 10000, ...opts });
  return {
    ok: r.status === 0 && !r.error,
    status: r.status, signal: r.signal,
    stdout: r.stdout.trim(), stderr: r.stderr.trim(),
    error: r.error,
    markerPresent: r.stdout.includes(FAKE_LOOPBACK.checkSupportMarker),
  };
}

// Compile FakeLoopbackCapture.cs with .NET Framework 4.x csc and verify that
// `--check-support` exits 0. Source and default output live in the web repo
// fixture/results paths; the native candidate repo is never touched.
export async function buildFakeLoopback({
  outPath = DEFAULT_HELPER_OUT,
  csc = null,
  sourcePath = HELPER_SOURCE,
  timeoutMs = 60000,
} = {}) {
  if (!existsSync(sourcePath)) throw new Error(`fake helper source missing: ${sourcePath}`);
  const cscPath = resolveCsc(csc);
  await mkdir(path.dirname(outPath), { recursive: true });
  if (existsSync(outPath)) await rm(outPath, { force: true });
  const args = ['/nologo', '/target:exe', '/optimize+', '/r:System.dll', `/out:${outPath}`, sourcePath];
  const r = runSync(cscPath, args, { timeoutMs });
  if (r.status !== 0 || r.error || !existsSync(outPath)) {
    throw new Error(`fake helper build failed (csc status ${r.status}${r.error ? `, ${r.error}` : ''}): ${(r.stdout + r.stderr).trim().slice(0, 800)}`);
  }
  const bytes = statSync(outPath).size;
  const check = runFakeHelperCheckSupport(outPath);
  if (!check.ok) throw new Error(`fake helper --check-support failed (status ${check.status}): ${check.stderr || check.stdout}`);
  return {
    ok: true,
    exePath: outPath,
    sha256: sha256File(outPath),
    bytes,
    sourcePath,
    sourceSha256: sha256File(sourcePath),
    csc: path.basename(cscPath),
    checkSupport: { status: check.status, stdout: check.stdout, markerPresent: check.markerPresent },
  };
}

// Decode raw s16le mono PCM and report level / tone / cadence statistics. Used
// by offline fixture tests; pure and deterministic.
export function analyzePcm16leMono(buffer, {
  sampleRate = FAKE_LOOPBACK.sampleRate,
  frequencyHz = FAKE_LOOPBACK.frequencyHz,
  frameSamples = FAKE_LOOPBACK.frameSamples,
} = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const samples = Math.floor(bytes.length / 2);
  const frames = Math.floor(samples / frameSamples);
  let peak = 0, sumSq = 0, clipped = 0;
  let prev = 0, risingCrossings = 0;
  // Goertzel at the expected tone frequency for a simple tone-power ratio.
  const omega = 2 * Math.PI * frequencyHz / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0, s2 = 0;
  let totalEnergy = 0;
  for (let i = 0; i < samples; i++) {
    const v = bytes.readInt16LE(i * 2);
    const a = Math.abs(v);
    if (a > peak) peak = a;
    if (a >= 32767) clipped++;
    sumSq += v * v;
    if (i > 0 && prev <= 0 && v > 0) risingCrossings++;
    prev = v;
    const s0 = v + coeff * s1 - s2;
    s2 = s1; s1 = s0;
    totalEnergy += v * v;
  }
  const tonePower = s1 * s1 + s2 * s2 - s1 * s2 * coeff;
  const durationMs = samples / sampleRate * 1000;
  const rms = samples ? Math.sqrt(sumSq / samples) : 0;
  const estimatedFreqHz = durationMs > 0 ? risingCrossings / (durationMs / 1000) : 0;
  return {
    bytes: bytes.length,
    samples,
    frames,
    durationMs: Number(durationMs.toFixed(3)),
    peakInt16: peak,
    rmsInt16: Number(rms.toFixed(2)),
    peak: Number((peak / 32768).toFixed(6)),
    rms: Number((rms / 32768).toFixed(6)),
    clippedSamples: clipped,
    risingZeroCrossings: risingCrossings,
    estimatedFreqHz: Number(estimatedFreqHz.toFixed(2)),
    tonePowerRatio: totalEnergy > 0 ? Number((tonePower / (samples * totalEnergy / 2)).toFixed(4)) : 0,
  };
}

// Spawn the fake helper in capture mode, collect its raw stdout for captureMs,
// then close stdin and wait for a clean exit. Optionally records per-20ms-frame
// arrival timestamps for cadence checks.
export async function runFakeHelper(exePath, {
  args = ['--exclude', '424242', '--stdout', '--stdin-stop', '--quiet'],
  captureMs = 1000,
  timeoutMs = 10000,
} = {}) {
  if (!exePath || !existsSync(exePath)) throw new Error(`fake helper not found: ${exePath}`);
  return await new Promise(resolve => {
    const started = Date.now();
    const proc = spawn(exePath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const chunks = [];
    const frameArrivalTimesMs = [];
    let totalBytes = 0;
    let nextFrameAt = FAKE_LOOPBACK.frameBytes;
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let closedAt = null;
    const timer = setTimeout(() => {
      timedOut = true;
      try { proc.kill(); } catch {}
    }, timeoutMs);
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(chunks);
      const analysis = analyzePcm16leMono(stdout);
      resolve({
        ok: code === 0 && !timedOut && analysis.frames >= 1,
        exitCode: code, signal: signal ?? null, timedOut,
        durationMs: (closedAt ?? Date.now()) - started,
        stderr: stderr.trim(),
        frameArrivalTimesMs,
        analysis,
      });
    };
    proc.stdout.on('data', d => {
      chunks.push(d);
      totalBytes += d.length;
      while (totalBytes >= nextFrameAt) {
        frameArrivalTimesMs.push(Date.now() - started);
        nextFrameAt += FAKE_LOOPBACK.frameBytes;
      }
    });
    proc.stderr.on('data', d => { stderr += d.toString('utf8'); });
    proc.on('error', e => { stderr += `[spawn error] ${e?.message || e}`; });
    proc.on('close', finish);
    setTimeout(() => {
      try { proc.stdin.end(); } catch {}
      closedAt = Date.now();
    }, captureMs);
  });
}

// Copy the candidate package to a fresh temp directory and replace ONLY
// LoopbackCapture.exe with the test fake helper. The source package is hashed
// before and after to prove it was not modified. Returns privacy-safe hashes.
export async function prepareFakeNativePackage({
  sourcePackage,
  destination,
  helperExe,
  expectedSoundCoreSha256 = FAKE_LOOPBACK.expectedSoundCoreSha256,
} = {}) {
  if (!sourcePackage || !existsSync(sourcePackage)) throw new Error(`source native package missing: ${sourcePackage}`);
  if (!destination) throw new Error('destination package directory is required');
  if (!helperExe || !existsSync(helperExe)) throw new Error(`fake helper missing: ${helperExe}`);
  const srcDir = path.resolve(sourcePackage);
  const dstDir = path.resolve(destination);
  if (existsSync(dstDir) && readdirSync(dstDir).length > 0) {
    throw new Error(`destination package directory must be new/empty: ${dstDir}`);
  }
  for (const f of ['SoundCore.exe', 'libopus.dll', 'LoopbackCapture.exe', 'ffmpeg.exe', 'ffplay.exe']) {
    if (!existsSync(path.join(srcDir, f))) throw new Error(`source native package missing ${f}`);
  }
  const srcSoundCoreBefore = sha256File(path.join(srcDir, 'SoundCore.exe'));
  const srcHelperBefore = sha256File(path.join(srcDir, 'LoopbackCapture.exe'));
  if (expectedSoundCoreSha256 && srcSoundCoreBefore !== expectedSoundCoreSha256) {
    throw new Error(`source SoundCore.exe hash ${srcSoundCoreBefore} does not match expected clean rc.15 candidate ${expectedSoundCoreSha256}; refusing to substitute helper`);
  }
  const fakeHelperSha = sha256File(helperExe);
  await mkdir(dstDir, { recursive: true });
  // Copy the whole small package (18 files) so runtime layout is identical to
  // the candidate; the substitute helper is then written over the copy's helper.
  await cp(srcDir, dstDir, { recursive: true, force: true, errorOnExist: false });
  await copyFile(helperExe, path.join(dstDir, 'LoopbackCapture.exe'));
  const srcSoundCoreAfter = sha256File(path.join(srcDir, 'SoundCore.exe'));
  const srcHelperAfter = sha256File(path.join(srcDir, 'LoopbackCapture.exe'));
  const dstSoundCore = sha256File(path.join(dstDir, 'SoundCore.exe'));
  const dstHelper = sha256File(path.join(dstDir, 'LoopbackCapture.exe'));
  const originalUnchanged = srcSoundCoreBefore === srcSoundCoreAfter && srcHelperBefore === srcHelperAfter;
  const soundCoreUnchanged = dstSoundCore === expectedSoundCoreSha256 && dstSoundCore === srcSoundCoreAfter;
  if (!originalUnchanged) throw new Error('source native package changed during fake package preparation (refusing)');
  if (!soundCoreUnchanged) throw new Error('temp copy SoundCore.exe hash mismatch after preparation (refusing)');
  if (dstHelper !== fakeHelperSha) throw new Error('temp copy LoopbackCapture.exe was not replaced by the fake helper');
  let version = null;
  try { version = (await readFile(path.join(dstDir, 'VERSION'), 'utf8')).trim(); } catch {}
  return {
    packageDir: dstDir,
    sourcePackageLabel: 'clean-rc15-candidate',
    version,
    files: readdirSync(dstDir).length,
    soundCoreSha256: dstSoundCore,
    expectedSoundCoreSha256: expectedSoundCoreSha256 || null,
    soundCoreMatchesExpected: !!expectedSoundCoreSha256 && dstSoundCore === expectedSoundCoreSha256,
    originalSoundCoreSha256: srcSoundCoreBefore,
    originalHelperSha256: srcHelperBefore,
    fakeHelperSha256: fakeHelperSha,
    helperReplaced: true,
    originalUnchanged,
    helperCheckSupport: runFakeHelperCheckSupport(path.join(dstDir, 'LoopbackCapture.exe')),
  };
}

export default {
  FAKE_LOOPBACK, REPO_ROOT, FIXTURE_DIR, HELPER_SOURCE, DEFAULT_HELPER_OUT, KNOWN_CSC,
  sha256, sha256File, resolveCsc, buildFakeLoopback, runFakeHelperCheckSupport,
  runFakeHelper, analyzePcm16leMono, prepareFakeNativePackage,
};
