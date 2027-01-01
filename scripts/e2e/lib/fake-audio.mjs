// Deterministic fake-audio WAV generator for the five-client local-SFU harness.
// 16-bit PCM mono 48 kHz. Talkers get a speech-like harmonic stack (sustained so
// the existing route Analyser speech halo stays lit); quiet members get low-level
// deterministic room-noise-like audio (open mic, near-silent after mixing).
// No real microphone, no raw user audio. Pure Node built-ins only.

export const WAV_SAMPLE_RATE = 48000;
export const WAV_SECONDS_DEFAULT = 180;

// Deterministic xorshift32 PRNG; no dependency on Math.random.
export function xorshift32(seed = 1) {
  let s = (seed || 1) >>> 0;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0xffffffff;
  };
}

export function wavBuffer({ freq = 220, amp = 0.2, noise = false, seed = 1, seconds = WAV_SECONDS_DEFAULT } = {}) {
  const sr = WAV_SAMPLE_RATE;
  const n = Math.round(sr * seconds);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * 2, 40);
  const rnd = xorshift32(seed);
  for (let i = 0; i < n; i++) {
    let v;
    if (noise) {
      v = amp * (rnd() * 2 - 1);
    } else {
      const t = i / sr;
      v = amp * (0.70 * Math.sin(2 * Math.PI * freq * t)
        + 0.22 * Math.sin(2 * Math.PI * freq * 2 * t)
        + 0.08 * Math.sin(2 * Math.PI * freq * 3 * t));
      // 50 ms fade-in/out at file boundaries.
      const fade = Math.min(1, i / (sr * 0.05), (n - i) / (sr * 0.05));
      v *= fade;
    }
    v = Math.max(-1, Math.min(1, v));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

export function isWavBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 44
    && buf.toString('ascii', 0, 4) === 'RIFF'
    && buf.toString('ascii', 8, 12) === 'WAVE';
}

export default { WAV_SAMPLE_RATE, WAV_SECONDS_DEFAULT, xorshift32, wavBuffer, isWavBuffer };
