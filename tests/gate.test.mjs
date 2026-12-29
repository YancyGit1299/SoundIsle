// Quantitative regression tests for site/gate.js (the "speech-gate" AudioWorklet).
//
// The real processor source is executed in a Node vm with a minimal AudioWorklet
// shim (sampleRate = 48 kHz, currentFrame, AudioWorkletProcessor, registerProcessor)
// and deterministic 48 kHz synthetic signals. No browser or audio hardware is used.
//
// Run with: node --test tests/gate.test.mjs
//
// Measurement notes:
// - Gate envelope timing is measured as gated / reference, where the reference is
//   the same input rendered with threshold = -65 (gate bypassed, same volume).
//   Every signal used for gain-ratio timing is below the compressor knee (-21 dBFS),
//   so the compressor/limiter are transparent and the ratio is exactly the gate
//   envelope.
// - A word tail is probed with a low-level tone below the close threshold, because
//   a gate cannot hold audio that the input itself no longer contains.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SAMPLE_RATE = 48000;
const BLOCK_SIZE = 128;
const GATE_SOURCE = readFileSync(new URL('../site/gate.js', import.meta.url), 'utf8');

// Documented limiter ceiling (see the parameter contract test at the bottom).
const LIMITER_CEILING = 0.9;

// ---------------------------------------------------------------------------
// AudioWorklet harness
// ---------------------------------------------------------------------------

function createGateHarness({ volume = 100, threshold = -48, sendTuning = true } = {}) {
  const messages = [];
  const registry = new Map();
  let sandbox;

  class AudioWorkletProcessorBase {
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (payload) => {
          const frame = sandbox.currentFrame;
          messages.push({ frame, ms: (frame / SAMPLE_RATE) * 1000, payload });
        },
      };
    }
  }

  sandbox = {
    sampleRate: SAMPLE_RATE,
    currentFrame: 0,
    AudioWorkletProcessor: AudioWorkletProcessorBase,
    registerProcessor: (name, ctor) => registry.set(name, ctor),
  };
  const context = vm.createContext(sandbox);
  new vm.Script(GATE_SOURCE, { filename: 'site/gate.js' }).runInContext(context);

  assert.equal(registry.size, 1, 'gate.js must register exactly one processor');
  const Processor = registry.get('speech-gate');
  assert.equal(typeof Processor, 'function', 'processor must be registered under "speech-gate"');
  const processor = new Processor();
  if (sendTuning) processor.port.onmessage({ data: { volume, threshold } });
  return { processor, messages, sandbox, registry };
}

function render(harness, input) {
  const out = new Float32Array(input.length);
  for (let pos = 0; pos < input.length; pos += BLOCK_SIZE) {
    const size = Math.min(BLOCK_SIZE, input.length - pos);
    const outBlock = new Float32Array(size);
    harness.sandbox.currentFrame = pos;
    const keep = harness.processor.process([[input.subarray(pos, pos + size)]], [[outBlock]]);
    assert.equal(keep, true, 'process() must keep the processor alive');
    out.set(outBlock, pos);
  }
  return out;
}

function runGate(input, { volume = 100, threshold = -48, sendTuning = true } = {}) {
  const harness = createGateHarness({ volume, threshold, sendTuning });
  const out = render(harness, input);
  return { out, messages: harness.messages, harness };
}

// Renders the gate enabled and a -65 (bypassed) reference of the same input.
// Only valid for signals below the compressor knee; used for gate-gain timing.
function runWithReference(input, { volume = 100, threshold = -48 } = {}) {
  const gated = runGate(input, { volume, threshold });
  const reference = runGate(input, { volume, threshold: -65 });
  return { ...gated, ref: reference.out, gain: gateGainArray(gated.out, reference.out) };
}

// ---------------------------------------------------------------------------
// Signals (deterministic, RMS-calibrated, 48 kHz)
// ---------------------------------------------------------------------------

function samples(seconds) {
  return Math.round(seconds * SAMPLE_RATE);
}

function dbToLin(db) {
  return 10 ** (db / 20);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Zero-mean Gaussian white noise with the exact requested RMS.
function makeNoise(seconds, rmsDb, seed) {
  const n = samples(seconds);
  const rand = mulberry32(seed);
  const out = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const u1 = Math.max(rand(), 1e-12);
    const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * rand());
    out[i] = g;
    sum += g;
  }
  const mean = sum / n;
  let power = 0;
  for (let i = 0; i < n; i++) {
    out[i] -= mean;
    power += out[i] * out[i];
  }
  const scale = dbToLin(rmsDb) / Math.sqrt(power / n);
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

function makeTone(seconds, freq, rmsDb) {
  const amp = dbToLin(rmsDb) * Math.SQRT2;
  const out = new Float32Array(samples(seconds));
  for (let i = 0; i < out.length; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SAMPLE_RATE + 0.37);
  }
  return out;
}

function makeSineAmplitude(seconds, freq, amplitude) {
  const out = new Float32Array(samples(seconds));
  for (let i = 0; i < out.length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / SAMPLE_RATE + 0.001);
  }
  return out;
}

// Voiced harmonic vowel ("speech"), RMS-calibrated over its whole length.
function makeVoice(seconds, rmsDb, { f0 = 165 } = {}) {
  const n = samples(seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 1; k <= 10; k++) {
      s += (1 / Math.pow(k, 1.15)) * Math.sin((2 * Math.PI * f0 * k * i) / SAMPLE_RATE + k * 0.7);
    }
    out[i] = s;
  }
  let power = 0;
  for (let i = 0; i < n; i++) power += out[i] * out[i];
  const scale = dbToLin(rmsDb) / Math.sqrt(power / n);
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

function concat(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Float32Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Measurement helpers
// ---------------------------------------------------------------------------

function rms(arr, start = 0, end = arr.length) {
  let sum = 0;
  for (let i = start; i < end; i++) sum += arr[i] * arr[i];
  return Math.sqrt(sum / Math.max(1, end - start));
}

function rmsDb(arr, start = 0, end = arr.length) {
  return 20 * Math.log10(Math.max(rms(arr, start, end), 1e-12));
}

function peakAbs(arr, start = 0, end = arr.length) {
  let peak = 0;
  for (let i = start; i < end; i++) {
    const value = Math.abs(arr[i]);
    if (value > peak) peak = value;
  }
  return peak;
}

function ms(sampleCount) {
  return (sampleCount / SAMPLE_RATE) * 1000;
}

function gateGainArray(out, ref) {
  const gain = new Float32Array(out.length).fill(NaN);
  for (let i = 0; i < out.length; i++) {
    if (Math.abs(ref[i]) > 1e-4) gain[i] = out[i] / ref[i];
  }
  return gain;
}

function firstIndexGain(gain, from, to, predicate) {
  for (let i = from; i < to; i++) {
    const value = gain[i];
    if (!Number.isNaN(value) && predicate(value)) return i;
  }
  return -1;
}

function minGainIn(gain, from, to) {
  let min = Infinity;
  for (let i = from; i < to; i++) {
    const value = gain[i];
    if (!Number.isNaN(value) && value < min) min = value;
  }
  return min;
}

// First 2 ms RMS window (stepping 0.5 ms) below the given output level.
function firstWindowBelowDb(arr, from, to, levelDb) {
  const window = samples(0.002);
  const step = samples(0.0005);
  for (let start = from; start + window <= to; start += step) {
    if (rmsDb(arr, start, start + window) < levelDb) return start;
  }
  return -1;
}

function openTransitions(messages) {
  const transitions = [];
  let previous = null;
  for (const message of messages) {
    if (message.payload.open !== previous) {
      transitions.push({ frame: message.frame, ms: message.ms, open: message.payload.open });
      previous = message.payload.open;
    }
  }
  return transitions;
}

function dbDuring(messages, fromFrame, toFrame) {
  return messages
    .filter((message) => message.frame >= fromFrame && message.frame < toFrame)
    .map((message) => message.payload.db);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('registers speech-gate, reports {db, open} every ~90 ms and survives a missing input', () => {
  const input = concat([makeNoise(0.4, -66, 1), makeVoice(0.6, -42), makeNoise(0.3, -66, 2)]);
  const { out, messages, harness } = runGate(input, { volume: 100, threshold: -48 });

  assert.equal(harness.registry.size, 1);
  assert.equal(harness.registry.has('speech-gate'), true);
  assert.ok(out.every(Number.isFinite));

  assert.ok(messages.length >= 12, `expected >= 12 reports, got ${messages.length}`);
  assert.ok(messages[0].ms <= 25, `first report at ${messages[0].ms} ms`);
  let previousFrame = messages[0].frame;
  for (const message of messages) {
    assert.deepEqual(
      Object.keys(message.payload).sort(),
      ['db', 'open'],
      'port output must stay {db, open} compatible',
    );
    assert.equal(Number.isInteger(message.payload.db), true);
    assert.equal(typeof message.payload.open, 'boolean');
    assert.ok(message.payload.db >= -90 && message.payload.db <= 0, `db out of range: ${message.payload.db}`);
    if (message !== messages[0]) {
      const gap = ms(message.frame - previousFrame);
      assert.ok(gap >= 80 && gap <= 100, `report spacing ${gap.toFixed(2)} ms`);
      previousFrame = message.frame;
    }
  }
  assert.ok(messages.some((message) => message.payload.open === true), 'speech should open');
  assert.ok(messages.some((message) => message.payload.open === false), 'silence should close');
  const transitions = openTransitions(messages).map((t) => t.open);
  assert.deepEqual(transitions, [false, true, false]);

  // A disconnected input must not throw and must output silence.
  const disconnected = createGateHarness({ volume: 100, threshold: -48 });
  const silence = new Float32Array(BLOCK_SIZE);
  assert.equal(disconnected.processor.process([[]], [[silence]]), true);
  assert.equal(peakAbs(silence), 0);
});

test('quiet speech (-44 dBFS) opens at threshold -48 with a 2-5 ms attack and passes unattenuated', () => {
  const lead = makeNoise(0.5, -66, 11);
  const speech = makeVoice(0.6, -44, { f0: 170 });
  const input = concat([lead, speech, makeNoise(0.4, -66, 12)]);
  const start = lead.length;
  const end = start + speech.length;

  const { out, messages, gain } = runWithReference(input, { volume: 100, threshold: -48 });

  const t10 = firstIndexGain(gain, start, end, (g) => g >= 0.1);
  const t90 = firstIndexGain(gain, start, end, (g) => g >= 0.9);
  assert.ok(t10 >= 0 && t90 >= 0, 'gate must open on quiet speech');
  assert.ok(ms(t90 - start) <= 30, `90% gain ${ms(t90 - start).toFixed(2)} ms after onset (<= 30 ms)`);
  const attackMs = ms(t90 - t10);
  assert.ok(attackMs >= 2 && attackMs <= 5.5, `10-90% attack ${attackMs.toFixed(2)} ms (expected ~2-5 ms)`);

  // Below the compressor knee: the gate must not attenuate or amplify the vowel.
  const outDb = rmsDb(out, start + samples(0.2), end);
  const inDb = rmsDb(input, start + samples(0.2), end);
  assert.ok(Math.abs(outDb - inDb) < 0.2, `output ${outDb.toFixed(2)} vs input ${inDb.toFixed(2)} dBFS`);
  assert.ok(Math.abs(outDb + 44) < 0.3, `quiet speech output ${outDb.toFixed(2)} dBFS`);

  assert.deepEqual(openTransitions(messages).map((t) => t.open), [false, true, false]);
  const openDuringSpeech = messages.filter(
    (message) => message.payload.open && message.frame >= start && message.frame < end,
  );
  assert.ok(openDuringSpeech.length >= 4, 'open state must be reported during speech');
  for (const message of openDuringSpeech) {
    assert.ok(Math.abs(message.payload.db + 44) <= 1.5, `reported ${message.payload.db} dB for -44 dBFS speech`);
  }
});

test('threshold is measured before pre-gain: volume 0/100/400% all open on the same raw speech, report the same dB and low noise stays shut at 400%', () => {
  const lead = makeNoise(0.5, -66, 21);
  const speech = makeVoice(0.6, -44, { f0: 170 });
  const post = makeNoise(0.4, -66, 22);
  const input = concat([lead, speech, post]);
  const start = lead.length;
  const end = start + speech.length;

  const results = new Map();
  for (const volume of [0, 100, 400]) {
    const gated = runGate(input, { volume, threshold: -48 });
    let gain = null;
    if (volume > 0) {
      const reference = runGate(input, { volume, threshold: -65 });
      gain = gateGainArray(gated.out, reference.out);
    }
    results.set(volume, { ...gated, gain });
  }

  for (const volume of [0, 100, 400]) {
    const { out, messages, gain } = results.get(volume);
    const openDuring = messages.filter(
      (message) => message.payload.open && message.frame >= start && message.frame < end,
    );
    assert.ok(openDuring.length >= 4, `gate must open on raw speech at volume ${volume}%`);
    const speechDb = dbDuring(messages, start + samples(0.15), end);
    assert.ok(speechDb.length >= 3);
    for (const db of speechDb) {
      assert.ok(Math.abs(db + 44) <= 1.5, `volume ${volume}% reported ${db} dB for -44 dBFS raw speech`);
    }
    if (volume === 0) {
      assert.equal(peakAbs(out), 0, '0% gain must be silent even while the gate is open');
    } else {
      const t90 = firstIndexGain(gain, start, end, (g) => g >= 0.9);
      assert.ok(t90 >= 0, `volume ${volume}% must open`);
      assert.ok(ms(t90 - start) <= 30, `volume ${volume}% opened in ${ms(t90 - start).toFixed(2)} ms`);
    }
  }

  // The dB report is pre-gain: identical for 100% and 400%. Only the audio gain moves.
  assert.deepEqual(
    dbDuring(results.get(400).messages, start + samples(0.15), end),
    dbDuring(results.get(100).messages, start + samples(0.15), end),
    'dB report must not follow the input volume',
  );
  const out100 = rmsDb(results.get(100).out, start + samples(0.2), end);
  const out400 = rmsDb(results.get(400).out, start + samples(0.2), end);
  assert.ok(Math.abs(out100 + 44) < 0.3, `100% output ${out100.toFixed(2)} dBFS`);
  assert.ok(
    Math.abs(out400 - (out100 + 20 * Math.log10(4))) < 0.6,
    `400% output ${out400.toFixed(2)} dBFS vs 100% ${out100.toFixed(2)} + 12.04 dB`,
  );

  // A loud pre-gain must not feed back into detection: -60 dBFS noise at 400% stays shut.
  const noise = runGate(makeNoise(1.5, -60, 23), { volume: 400, threshold: -48 });
  assert.equal(peakAbs(noise.out), 0, '400% gain must not leak -60 dBFS room noise');
  assert.ok(noise.messages.every((message) => message.payload.open === false));
});

test('low room noise (-60 dBFS) never opens the gate at 100% or 400% gain', () => {
  for (const volume of [100, 400]) {
    const { out, messages } = runGate(makeNoise(1.5, -60, 31 + volume), { volume, threshold: -48 });
    assert.ok(messages.every((message) => message.payload.open === false), `volume ${volume}% false-opened on low noise`);
    assert.equal(peakAbs(out), 0, 'gated low noise must be silent');
    const stable = messages.filter((message) => message.frame >= samples(0.2));
    assert.ok(stable.length >= 10);
    for (const message of stable) {
      assert.ok(Math.abs(message.payload.db + 60) <= 1.5, `reported ${message.payload.db} dB for -60 dBFS noise`);
    }
  }
});

test('high room noise (-40 dBFS) present from t=0 never false-triggers at 100% or 400% gain', () => {
  for (const volume of [100, 400]) {
    const { out, messages } = runGate(makeNoise(1.8, -40, 41 + volume), { volume, threshold: -48 });
    assert.ok(messages.every((message) => message.payload.open === false), `volume ${volume}% false-opened on high noise`);
    assert.equal(peakAbs(out), 0, 'gated high noise must be silent');
    const stable = messages.filter((message) => message.frame >= samples(0.3));
    assert.ok(stable.length >= 12);
    for (const message of stable) {
      assert.ok(Math.abs(message.payload.db + 40) <= 1.5, `reported ${message.payload.db} dB for -40 dBFS noise`);
    }
  }
});

test('noise floor follows a rising room without false opens, and quiet speech returns after the noise ends', () => {
  const low1 = makeNoise(0.5, -62, 51);
  const unit = makeNoise(0.5, 0, 52);
  const ramp = new Float32Array(unit.length);
  for (let i = 0; i < unit.length; i++) {
    ramp[i] = unit[i] * dbToLin(-62 + 24 * (i / (unit.length - 1))); // -62 -> -38 dBFS
  }
  const high = makeNoise(1.5, -38, 53);
  const low2 = makeNoise(0.5, -62, 54);
  const speech = makeVoice(0.6, -42, { f0: 170 });
  const tail = makeNoise(0.3, -62, 55);
  const input = concat([low1, ramp, high, low2, speech, tail]);
  const rampEnd = low1.length + ramp.length;
  const highEnd = rampEnd + high.length;
  const speechStart = highEnd + low2.length;
  const speechEnd = speechStart + speech.length;

  const { out, messages, gain } = runWithReference(input, { volume: 100, threshold: -48 });

  // No audio and no open report while the room rises and stays loud.
  assert.equal(peakAbs(out, 0, speechStart), 0, 'no noise may leak before the speech');
  assert.ok(
    messages.filter((message) => message.frame < speechStart).every((message) => message.payload.open === false),
    'gate must stay closed through the rising and loud room',
  );

  // The noise floor must decay once the room is quiet again; quiet (-42 dBFS) speech then opens.
  const t90 = firstIndexGain(gain, speechStart, speechEnd, (g) => g >= 0.9);
  assert.ok(t90 >= 0, 'quiet speech must open after high noise ends');
  assert.ok(ms(t90 - speechStart) <= 40, `quiet speech opened ${ms(t90 - speechStart).toFixed(2)} ms after the noise ended`);
  const outDb = rmsDb(out, speechStart + samples(0.2), speechEnd);
  assert.ok(Math.abs(outDb + 42) < 0.4, `post-noise quiet speech output ${outDb.toFixed(2)} dBFS`);

  const transitions = openTransitions(messages);
  assert.deepEqual(transitions.map((t) => t.open), [false, true, false]);
  assert.ok(
    transitions[1].frame >= speechStart && transitions[1].frame <= speechStart + samples(0.15),
    'the open report follows the speech onset (reports are ~90 ms apart)',
  );
  assert.ok(transitions[2].frame > speechEnd, 'gate re-closes only after speech');

  // dB keeps reporting the real (pre-gain) room level while the gate is shut.
  const highDb = dbDuring(messages, rampEnd + samples(0.2), highEnd);
  assert.ok(highDb.length >= 10);
  for (const db of highDb) assert.ok(Math.abs(db + 38) <= 1.5, `high-noise dB report ${db}`);
});

test('word tail below the close threshold keeps full gain for >= 80 ms and releases within 80-120 ms', () => {
  const lead = makeNoise(0.5, -68, 61);
  const speech = makeVoice(0.5, -40, { f0: 165 });
  const tail = makeTone(0.4, 220, -56); // 2 dB below the -54 dBFS close threshold
  const post = makeNoise(0.5, -68, 62);
  const input = concat([lead, speech, tail, post]);
  const end = lead.length + speech.length; // tail starts exactly at the end of speech
  const tailEnd = end + tail.length;

  const { out, messages, gain } = runWithReference(input, { volume: 100, threshold: -48 });

  // 1) The tail is not truncated: full gain for at least 80 ms after speech stops.
  const minFirst80 = minGainIn(gain, end, end + samples(0.08));
  assert.ok(minFirst80 >= 0.98, `min gate gain in first 80 ms = ${minFirst80.toFixed(4)}`);
  const tailOutDb = rmsDb(out, end + samples(0.005), end + samples(0.08));
  const tailInDb = rmsDb(input, end + samples(0.005), end + samples(0.08));
  assert.ok(Math.abs(tailOutDb - tailInDb) < 0.2, `tail passed at ${tailOutDb.toFixed(2)} vs input ${tailInDb.toFixed(2)} dBFS`);
  assert.ok(Math.abs(tailOutDb + 56) < 0.3, `tail level ${tailOutDb.toFixed(2)} dBFS`);
  const firstDrop = firstIndexGain(gain, end, tailEnd, (g) => g < 0.98);
  assert.ok(firstDrop >= 0, 'release must happen');
  assert.ok(ms(firstDrop - end) >= 80, `full hold lasted only ${ms(firstDrop - end).toFixed(2)} ms`);

  // 2) Release completion measured from the end of speech.
  const t50 = firstIndexGain(gain, end, tailEnd, (g) => g < 0.5);
  const t10 = firstIndexGain(gain, end, tailEnd, (g) => g < 0.1);
  const t1 = firstIndexGain(gain, end, tailEnd, (g) => g < 0.01);
  for (const [name, index] of [['50%', t50], ['10%', t10], ['1%', t1]]) {
    assert.ok(index >= 0, `${name} gain crossing not found`);
    const elapsed = ms(index - end);
    assert.ok(elapsed >= 80 && elapsed <= 120, `${name} gate gain at ${elapsed.toFixed(2)} ms (expected 80-120 ms)`);
  }
  assert.ok(t50 < t10 && t10 < t1, 'release must be monotonic');

  // 3) Output level itself falls below -60 dBFS and below 1% of the -40 dBFS speech (-80 dBFS).
  for (const [name, level] of [['-60 dBFS', -60], ['-80 dBFS (1% of speech)', -80]]) {
    const index = firstWindowBelowDb(out, end, tailEnd, level);
    assert.ok(index >= 0, `output never fell below ${name}`);
    const elapsed = ms(index - end);
    assert.ok(elapsed >= 80 && elapsed <= 120, `output fell below ${name} at ${elapsed.toFixed(2)} ms (expected 80-120 ms)`);
  }

  // 4) Afterwards the gate is closed and the probe is silenced; open is reported through the hold.
  assert.ok(rmsDb(out, end + samples(0.25), end + samples(0.35)) < -85, 'tail must be gated off after release');
  assert.deepEqual(openTransitions(messages).map((t) => t.open), [false, true, false]);
  assert.ok(
    messages.some((message) => message.payload.open && message.frame >= end && message.frame <= end + samples(0.12)),
    'open must be reported during the hold',
  );
  assert.ok(
    messages.every((message) => !message.payload.open || message.frame <= end + samples(0.2)),
    'open must not be reported long after release',
  );
});

test('hysteresis: -50 dBFS (between -48 open and -54 close) neither closes an open gate nor reopens a closed one', () => {
  const marks = {};
  let pos = 0;
  const place = (name, part) => {
    marks[`${name}Start`] = pos;
    pos += part.length;
    marks[`${name}End`] = pos;
    return part;
  };
  const parts = [
    place('lead', makeNoise(0.4, -70, 71)),
    place('openSpeech', makeVoice(0.35, -42, { f0: 170 })),
    place('inBandOpen', makeTone(0.4, 220, -50)),
    place('belowClose', makeTone(0.25, 220, -58)),
    place('lowAfter', makeNoise(0.4, -70, 72)),
    place('inBandClosed', makeTone(0.25, 220, -50)),
    place('lowAgain', makeNoise(0.4, -70, 73)),
    place('reopenSpeech', makeVoice(0.35, -42, { f0: 170 })),
    place('tail', makeNoise(0.3, -70, 74)),
  ];
  const input = concat(parts);
  const { out, messages, gain } = runWithReference(input, { volume: 100, threshold: -48 });

  // Open at -42 dBFS; then sit at -50 dBFS (above close -54, below open -48) without chattering.
  const firstOpen = firstIndexGain(gain, marks.openSpeechStart, marks.openSpeechEnd, (g) => g >= 0.9);
  assert.ok(firstOpen >= 0 && ms(firstOpen - marks.openSpeechStart) <= 40);
  assert.ok(minGainIn(gain, marks.openSpeechStart + samples(0.15), marks.openSpeechEnd - samples(0.02)) >= 0.98);
  const inBandOpenMin = minGainIn(gain, marks.inBandOpenStart + samples(0.1), marks.inBandOpenEnd - samples(0.02));
  assert.ok(inBandOpenMin >= 0.98, `gate closed/chattered at -50 dBFS while open (min gain ${inBandOpenMin.toFixed(3)})`);

  // -58 dBFS (below close -54) closes the gate after the hold.
  const lateBelow = minGainIn(gain, marks.belowCloseEnd - samples(0.06), marks.belowCloseEnd);
  assert.ok(lateBelow < 0.01, `gate should be closed after -58 dBFS (gain ${lateBelow.toFixed(4)})`);

  // From closed, -50 dBFS is not enough to reopen (-50 < open -48), and stays silent.
  assert.equal(peakAbs(out, marks.inBandClosedStart + samples(0.02), marks.inBandClosedEnd), 0, '-50 dBFS must not reopen a closed gate');

  // Reopen at -42 dBFS.
  const reopen = firstIndexGain(gain, marks.reopenSpeechStart, marks.reopenSpeechEnd, (g) => g >= 0.9);
  assert.ok(reopen >= 0, 'gate must reopen on -42 dBFS speech');
  assert.ok(ms(reopen - marks.reopenSpeechStart) <= 40);
  assert.ok(minGainIn(gain, marks.reopenSpeechEnd - samples(0.15), marks.reopenSpeechEnd - samples(0.02)) >= 0.98);

  // No chatter: exactly open, close, open, close.
  assert.deepEqual(openTransitions(messages).map((t) => t.open), [false, true, false, true, false]);
  assert.ok(
    messages
      .filter((message) => message.frame >= marks.inBandOpenStart + samples(0.05) && message.frame < marks.inBandOpenEnd)
      .every((message) => message.payload.open === true),
    'must stay open through the -50 dBFS in-band segment',
  );
  assert.ok(
    messages
      .filter((message) => message.frame >= marks.inBandClosedStart && message.frame < marks.inBandClosedEnd)
      .every((message) => message.payload.open === false),
    'must stay closed through the -50 dBFS in-band segment',
  );
});

test('quiet syllables separated by 60 ms gaps stay open (no quiet-speech stuttering)', () => {
  const lead = makeNoise(0.4, -66, 101);
  const gap = makeNoise(0.06, -66, 102);
  const parts = [lead];
  const syllableLength = samples(0.22);
  for (let s = 0; s < 5; s++) {
    const syllable = makeVoice(0.22, -43, { f0: 150 + 10 * s });
    const fade = samples(0.008);
    for (let i = 0; i < fade; i++) {
      const g = i / fade;
      syllable[i] *= g;
      syllable[syllable.length - 1 - i] *= g;
    }
    parts.push(syllable);
    if (s < 4) parts.push(gap);
  }
  const speechStart = lead.length;
  const speechEnd = lead.length + 5 * syllableLength + 4 * gap.length;
  parts.push(makeNoise(0.4, -66, 103));
  const input = concat(parts);

  const { out, messages, gain } = runWithReference(input, { volume: 100, threshold: -48 });

  const minGain = minGainIn(gain, speechStart + samples(0.04), speechEnd);
  assert.ok(minGain >= 0.98, `gate gain dropped to ${minGain.toFixed(4)} across 60 ms gaps`);
  assert.deepEqual(openTransitions(messages).map((t) => t.open), [false, true, false]);
  assert.ok(
    messages
      .filter((message) => message.frame >= speechStart + samples(0.05) && message.frame < speechEnd)
      .every((message) => message.payload.open === true),
    'open must stay reported across all syllables and gaps',
  );
  // The low-level gap itself is passed through (hold), not muted: about -66 dBFS, not digital silence.
  for (let s = 0; s < 4; s++) {
    const gapStart = speechStart + (s + 1) * syllableLength + s * gap.length;
    const gapOutDb = rmsDb(out, gapStart + samples(0.025), gapStart + gap.length - samples(0.005));
    assert.ok(gapOutDb > -70 && gapOutDb < -62, `gap ${s} output ${gapOutDb.toFixed(2)} dBFS (expected ~-66 dBFS)`);
  }
});

test('threshold -65 bypasses the gate from the first sample but keeps gain, compression and limiting', () => {
  // Transparent bypass at 100%: below the compressor knee the output equals the input sample for sample.
  const input = concat([makeNoise(0.3, -70, 81), makeTone(0.5, 440, -30), makeNoise(0.3, -70, 82)]);
  const bypass = runGate(input, { volume: 100, threshold: -65 });
  let maxDiff = 0;
  for (let i = 0; i < input.length; i++) maxDiff = Math.max(maxDiff, Math.abs(bypass.out[i] - input[i]));
  assert.ok(maxDiff < 1e-6, `bypass max sample difference ${maxDiff}`);
  assert.ok(bypass.messages.length >= 10);
  assert.ok(bypass.messages.every((message) => message.payload.open === true), 'open must always be true at -65');
  assert.ok(Math.abs(rmsDb(bypass.out, samples(0.35), samples(0.75)) + 30) < 0.2);

  // -60 dBFS tone: passes at -65, is gated off at -48.
  const quietTone = makeTone(0.6, 300, -60);
  const off = runGate(quietTone, { volume: 100, threshold: -65 });
  const on = runGate(quietTone, { volume: 100, threshold: -48 });
  assert.ok(Math.abs(rmsDb(off.out, samples(0.2), quietTone.length) + 60) < 0.2, 'low tone must pass at -65');
  assert.ok(off.messages.every((message) => message.payload.open === true));
  assert.equal(peakAbs(on.out), 0, 'same low tone must be gated at threshold -48');
  assert.ok(on.messages.every((message) => message.payload.open === false));

  // Compression still runs with the gate off: -10 dBFS in, about -15.3 dBFS out, no limiter hit.
  const loudTone = makeTone(0.9, 440, -10);
  const compressed = runGate(loudTone, { volume: 100, threshold: -65 });
  const inDb = rmsDb(loudTone, samples(0.55), loudTone.length);
  const outDb = rmsDb(compressed.out, samples(0.55), compressed.out.length);
  assert.ok(Math.abs(inDb + 10) < 0.1);
  assert.ok(outDb < inDb - 4.5 && outDb > inDb - 6.5, `compressed -10 dBFS to ${outDb.toFixed(2)} dBFS`);
  assert.ok(peakAbs(compressed.out, samples(0.55)) < 0.8, 'limiter must not be engaged at -10 dBFS steady state');
});

test('compressor: soft knee at -18 dBFS, 3:1 above it, transparent below, no make-up gain', () => {
  const measured = new Map();
  for (const inDb of [-24, -21, -18, -15, -10, -6]) {
    const input = makeTone(0.9, 440, inDb);
    const { out } = runGate(input, { volume: 100, threshold: -65 });
    measured.set(inDb, rmsDb(out, samples(0.55), out.length));
  }

  // Below the knee the chain is transparent: no hidden +6 dB (the old 2x default), no AGC.
  for (const inDb of [-24, -21]) {
    assert.ok(Math.abs(measured.get(inDb) - inDb) <= 0.15, `${inDb} dBFS -> ${measured.get(inDb).toFixed(2)} dBFS`);
  }
  // Soft knee: the threshold point -18 dBFS is already ~0.5 dB down, not a hard corner.
  const gr18 = -18 - measured.get(-18);
  assert.ok(gr18 > 0.3 && gr18 < 0.9, `gain reduction at -18 dBFS = ${gr18.toFixed(3)} dB`);
  const gr15 = -15 - measured.get(-15);
  assert.ok(gr15 > 1.7 && gr15 < 2.3, `gain reduction at -15 dBFS = ${gr15.toFixed(3)} dB`);

  // Above the knee: 4 dB more input gives ~1.33 dB more output => 3:1.
  const slope = (measured.get(-6) - measured.get(-10)) / 4;
  assert.ok(slope > 0.27 && slope < 0.38, `output slope ${slope.toFixed(3)} dB/dB (expected 1/3)`);
  const gr10 = -10 - measured.get(-10);
  const gr6 = -6 - measured.get(-6);
  assert.ok(gr10 > 4.9 && gr10 < 5.8, `gain reduction at -10 dBFS = ${gr10.toFixed(3)} dB`);
  assert.ok(gr6 > 7.5 && gr6 < 8.5, `gain reduction at -6 dBFS = ${gr6.toFixed(3)} dB`);
});

test('400% hot signal: peak stays under 0.95 with no hard-clipped plateau; compression still does the heavy lifting', () => {
  for (const threshold of [-48, -65]) {
    const input = makeSineAmplitude(1.0, 1000, 0.99); // 0.99 amplitude = -3.1 dBFS RMS
    const { out, messages } = runGate(input, { volume: 400, threshold });

    assert.ok(out.every(Number.isFinite));
    const peak = peakAbs(out);
    assert.ok(peak < 0.95, `peak ${peak.toFixed(4)} must be < 0.95 (threshold ${threshold})`);
    assert.ok(peak <= LIMITER_CEILING + 1e-6, `peak ${peak.toFixed(4)} must respect the 0.90 soft ceiling`);

    let clipped = 0;
    let nearCeiling = 0;
    for (let i = 0; i < out.length; i++) {
      if (Math.abs(out[i]) >= 0.94) clipped++;
      if (Math.abs(out[i]) >= 0.92) nearCeiling++;
    }
    assert.equal(clipped, 0, 'no sample may reach the hard-clip region (>= 0.94)');
    assert.equal(nearCeiling, 0, 'a 4x hot peak stays below 0.92; nothing sits in a flattened ceiling band');

    // No hard-clipped plateau: the hot transient peaks are distinct samples, not a flat top.
    let longestRunAtPeak = 0;
    let run = 0;
    for (let i = 0; i < out.length; i++) {
      if (Math.abs(Math.abs(out[i]) - peak) <= 1e-6) {
        run++;
        if (run > longestRunAtPeak) longestRunAtPeak = run;
      } else {
        run = 0;
      }
    }
    assert.ok(longestRunAtPeak <= 2, `flat-top run at the ceiling lasted ${longestRunAtPeak} samples`);

    // After the compressor attack settles, the limiter is no longer doing the work.
    const steadyRms = rmsDb(out, samples(0.5), out.length);
    assert.ok(steadyRms > -10.5 && steadyRms < -7.5, `steady hot output ${steadyRms.toFixed(2)} dBFS (expected ~-9 dBFS)`);
    assert.ok(peakAbs(out, samples(0.5)) < 0.7, 'steady-state peaks must sit well below the limiter ceiling');

    if (threshold === -65) {
      assert.ok(messages.length > 0 && messages.every((message) => message.payload.open === true));
      assert.ok(peakAbs(out, 0, samples(0.003)) > 0.5, 'bypassed hot input must be limited from the first cycle');
    } else {
      assert.ok(messages.some((message) => message.payload.open === true), 'the hot signal must open the gate');
      assert.ok(rmsDb(out, samples(0.3), samples(0.5)) < -1, 'limited hot output must be well below full scale');
    }
  }
});

test('before the first tuning message: 100% volume and gate bypassed (no hidden 2x gain)', () => {
  const input = makeTone(0.6, 440, -30);
  const { out, messages } = runGate(input, { sendTuning: false });
  let maxDiff = 0;
  for (let i = 0; i < input.length; i++) maxDiff = Math.max(maxDiff, Math.abs(out[i] - input[i]));
  assert.ok(maxDiff < 1e-6, `default pass-through max difference ${maxDiff}`);
  assert.ok(messages.length >= 5);
  assert.ok(messages.every((message) => message.payload.open === true));
  for (const message of messages.filter((m) => m.frame >= samples(0.15))) {
    assert.ok(Math.abs(message.payload.db + 30) <= 1.5, `default dB report ${message.payload.db}`);
  }
});

// Parameter contract: the numeric constants in site/gate.js must stay in the
// ranges the quantitative tests above were written against. If a future tuning
// intentionally changes one, update this table and re-measure the assertions.
test('gate.js parameter table matches the tested contract', () => {
  const expected = {
    WINDOW_MS: 20,
    CALIBRATION_MS: 30,
    OPEN_CONFIRM_MS: 8,
    HOLD_MS: 80,
    ATTACK_MS: 2,
    RELEASE_MS: 4,
    FLOOR_RISE_MS: 80,
    FLOOR_FALL_MS: 220,
    NOISE_MARGIN_DB: 8,
    HYSTERESIS_DB: 6,
    FLOOR_MIN_DB: -90,
    FLOOR_MAX_DB: -20,
    OPEN_MAX_DB: -12,
    REPORT_MS: 90,
    COMP_THRESHOLD_DB: -18,
    COMP_RATIO: 3,
    COMP_KNEE_DB: 6,
    COMP_ATTACK_MS: 5,
    COMP_RELEASE_MS: 100,
    COMP_DETECTOR_MS: 10,
    LIMITER_KNEE: 0.8,
    LIMITER_CEILING: 0.9,
  };
  for (const [name, value] of Object.entries(expected)) {
    const match = GATE_SOURCE.match(new RegExp(`^const ${name} = ([^;]+);$`, 'm'));
    assert.ok(match, `site/gate.js must define ${name}`);
    assert.equal(Number(match[1]), value, `${name} in site/gate.js`);
  }
  assert.equal(LIMITER_CEILING, expected.LIMITER_CEILING);
});
