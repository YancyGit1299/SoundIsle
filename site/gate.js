// SoundIsle speech gate + leveler AudioWorklet ("speech-gate").
//
// Signal chain:
//   raw input 20 ms RMS (dBFS) -> noise-floor / hysteresis gate
//     -> pre-gain (volume 0..400%) -> gate envelope
//     -> soft-knee compressor -> soft limiter -> output
//
// The gate threshold, the noise floor and the reported "db" are measured on the
// RAW INPUT (pre-gain), so the speech threshold does not drift when the input
// volume changes between 0% and 400%. Compression and limiting act on the
// gained signal. There is no AGC, no make-up gain and no noise reduction:
// getUserMedia noiseSuppression and the app's 65 Hz high-pass stay responsible
// for that.
//
// Port protocol (compatible with the previous processor):
//   in : { volume: 0..400 (percent), threshold: -65..-20 (dBFS) }
//        Both fields are optional; unspecified fields keep their current value.
//        threshold <= -65 disables the gate (pass-through, still gained,
//        compressed and limited). Before the first message the gate is
//        disabled and volume is 100%.
//   out: { db, open } about every 90 ms (starting once the 20 ms RMS window is primed).
//        db   = peak of the pre-gain 20 ms RMS over the report interval (dBFS,
//               rounded, -90..0). The app's meter and threshold marker use it.
//        open = current gate state, including hold and release tail; always
//               true when the gate is disabled.
//
// Start-up: the first 30 ms are an ambient calibration window during which the
// gate stays closed (unless disabled) and the noise floor learns the room. A
// high-noise room is therefore rejected from the very first frame; a quiet
// lead-in of ~50 ms before the first word is expected. If speech starts at
// exactly t=0 it is (unavoidably, for an energy-only gate) learnt as ambient;
// it opens once the floor decays after a pause.
//
// Gate timing (constants: ATTACK_MS = 2, HOLD_MS = 80, RELEASE_MS = 4):
// attack tau 2 ms; hold 80 ms after the 20 ms RMS falls below the close
// threshold; then a 4 ms release fade. Because the 20 ms window needs ~19 ms to
// flush a loud vowel, an abrupt word end keeps full gain for ~98 ms and the
// envelope is 50% down at ~101 ms, 10% down at ~107 ms, 1% down at ~116 ms
// (measured in tests/gate.test.mjs). Thresholds: open at
// max(threshold, noise floor + 8 dB) and close at open - 6 dB. The noise-floor
// lift is capped at -12 dBFS so it can never ask for more than a very hot
// signal.
//
// Known limitation of any energy-only gate: an abrupt broadband noise step that
// lifts the room above the user threshold (e.g. -60 -> -40 dBFS) can open the
// gate before the slow noise floor has caught up. Because the floor is frozen
// while the gate is open, such a false open then lasts for as long as the noise
// stays above the close
// threshold (measured: a +25 dB step opens ~11 ms later and stays open while the
// noise lasts). Steady high noise already present at start-up and gradual
// ambient rises are rejected; a fan switching on mid-call is not. Detecting
// that case would need a spectral/periodicity VAD, which this gate deliberately
// does not do (no noise reduction / no voice detection). The floor is frozen
// while open so speech can never raise the floor and lock itself out; it decays
// with tau 220 ms once the gate closes, so quiet speech returns after loud
// noise.

const WINDOW_MS = 20;
const CALIBRATION_MS = 30;
const FLOOR_CALIBRATION_MS = 5;
const OPEN_CONFIRM_MS = 8;
const HOLD_MS = 80;
const ATTACK_MS = 2;
const RELEASE_MS = 4;
const FLOOR_RISE_MS = 80;
const FLOOR_FALL_MS = 220;
const NOISE_MARGIN_DB = 8;
const HYSTERESIS_DB = 6;
const FLOOR_MIN_DB = -90;
const FLOOR_MAX_DB = -20;
const OPEN_MAX_DB = -12;
const REPORT_MS = 90;
const COMP_THRESHOLD_DB = -18;
const COMP_RATIO = 3;
const COMP_KNEE_DB = 6;
const COMP_ATTACK_MS = 5;
const COMP_RELEASE_MS = 100;
const COMP_DETECTOR_MS = 10;
const LIMITER_KNEE = 0.8;
const LIMITER_CEILING = 0.9;

class SpeechGate extends AudioWorkletProcessor {
  constructor() {
    super();
    const fs = sampleRate;
    const coeff = (ms) => 1 - Math.exp(-1000 / (ms * fs));

    this.windowSize = Math.max(1, Math.round((fs * WINDOW_MS) / 1000));
    this.window = new Float32Array(this.windowSize);
    this.windowPos = 0;
    this.windowCount = 0;
    this.windowSum = 0;

    this.confirmSamples = Math.max(1, Math.round((fs * OPEN_CONFIRM_MS) / 1000));
    this.holdSamples = Math.max(1, Math.round((fs * HOLD_MS) / 1000));
    this.reportSamples = Math.max(1, Math.round((fs * REPORT_MS) / 1000));
    this.calibrationLeft = Math.max(1, Math.round((fs * CALIBRATION_MS) / 1000));

    this.floorCalibCoeff = coeff(FLOOR_CALIBRATION_MS);
    this.floorRiseCoeff = coeff(FLOOR_RISE_MS);
    this.floorFallCoeff = coeff(FLOOR_FALL_MS);
    this.attackCoeff = coeff(ATTACK_MS);
    this.releaseCoeff = coeff(RELEASE_MS);
    this.compDetCoeff = coeff(COMP_DETECTOR_MS);
    this.compAttackCoeff = coeff(COMP_ATTACK_MS);
    this.compReleaseCoeff = coeff(COMP_RELEASE_MS);

    this.volume = 100;
    this.gain = 1;
    this.threshold = -65;
    this.gateEnabled = false;

    this.floorDb = FLOOR_MIN_DB;
    this.gateOpen = true; // disabled until the first tuning message -> pass-through
    this.holdLeft = 0;
    this.pending = 0;
    this.gateEnv = 1;
    this.compPower = 0;
    this.compGrDb = 0;

    this.reportMaxDb = FLOOR_MIN_DB;
    this.nextReport = 0;

    this.port.onmessage = (event) => {
      const data = event && event.data;
      if (!data || typeof data !== "object") return;

      const volume = data.volume === null || data.volume === undefined ? NaN : Number(data.volume);
      if (Number.isFinite(volume)) {
        this.volume = Math.min(400, Math.max(0, volume));
        this.gain = this.volume / 100;
      }

      const threshold = data.threshold === null || data.threshold === undefined ? NaN : Number(data.threshold);
      if (!Number.isFinite(threshold)) return;
      const enabled = threshold > -65;
      this.threshold = Math.min(0, Math.max(-65, threshold));

      if (enabled && !this.gateEnabled && this.calibrationLeft > 0) {
        // First enable during the start-up calibration: start silently closed so
        // no start-up noise is leaked before the gate has closed. A live switch
        // from "off" to a threshold after start-up instead fades smoothly.
        this.gateEnv = 0;
        this.gateOpen = false;
        this.holdLeft = 0;
        this.pending = 0;
      }
      this.gateEnabled = enabled;
      if (!enabled) {
        this.gateOpen = true;
        this.holdLeft = 0;
        this.pending = 0;
      }
    };
  }

  process(inputs, outputs) {
    const output = outputs && outputs[0];
    if (!output || output.length === 0) return true;
    const out = output[0];
    const blockSize = out.length;
    if (blockSize === 0) return true;
    const outChannels = output.length;
    const input = inputs && inputs[0] ? inputs[0][0] : null;

    const window = this.window;
    const windowSize = this.windowSize;
    const confirmSamples = this.confirmSamples;
    const holdSamples = this.holdSamples;
    const gain = this.gain;
    const enabled = this.gateEnabled;
    const threshold = this.threshold;

    let windowPos = this.windowPos;
    let windowCount = this.windowCount;
    let windowSum = this.windowSum;
    let calibrationLeft = this.calibrationLeft;
    let floorDb = this.floorDb;
    let gateOpen = this.gateOpen;
    let holdLeft = this.holdLeft;
    let pending = this.pending;
    let gateEnv = this.gateEnv;
    let compPower = this.compPower;
    let compGrDb = this.compGrDb;
    let reportMaxDb = this.reportMaxDb;

    for (let i = 0; i < blockSize; i++) {
      let x = input ? input[i] : 0;
      if (!(x === x) || x === Infinity || x === -Infinity) x = 0;

      // ---- 20 ms moving RMS of the raw input (pre-gain), dBFS ----
      const square = x * x;
      if (windowCount < windowSize) {
        window[windowPos] = square;
        windowSum += square;
        windowCount++;
      } else {
        windowSum += square - window[windowPos];
        window[windowPos] = square;
      }
      windowPos++;
      if (windowPos >= windowSize) windowPos = 0;
      if (windowSum < 0) windowSum = 0;
      const rms = Math.sqrt(windowSum / windowCount);
      let levelDb = rms > 1e-9 ? 20 * Math.log10(rms) : FLOOR_MIN_DB;
      if (levelDb < FLOOR_MIN_DB) levelDb = FLOOR_MIN_DB;

      // ---- start-up ambient calibration ----
      const calibrating = calibrationLeft > 0;
      if (calibrating) {
        calibrationLeft--;
        floorDb += (levelDb - floorDb) * this.floorCalibCoeff;
        if (floorDb < FLOOR_MIN_DB) floorDb = FLOOR_MIN_DB;
        else if (floorDb > FLOOR_MAX_DB) floorDb = FLOOR_MAX_DB;
      }

      // ---- gate thresholds: user threshold, raised by the noise floor ----
      let openThr = threshold;
      let closeThr = threshold - HYSTERESIS_DB;
      if (enabled) {
        const noiseThr = Math.min(floorDb + NOISE_MARGIN_DB, OPEN_MAX_DB);
        openThr = Math.max(threshold, noiseThr);
        closeThr = openThr - HYSTERESIS_DB;
      }

      // ---- gate state machine (hysteresis + hold) ----
      if (enabled) {
        if (calibrating) {
          gateOpen = false;
          holdLeft = 0;
          pending = 0;
        } else if (gateOpen) {
          if (levelDb >= closeThr) {
            holdLeft = holdSamples;
          } else if (holdLeft > 0) {
            holdLeft--;
          }
          if (holdLeft <= 0) {
            gateOpen = false;
            holdLeft = 0;
            pending = 0;
          }
        } else if (levelDb >= openThr) {
          pending++;
          if (pending >= confirmSamples) {
            gateOpen = true;
            holdLeft = holdSamples;
            pending = 0;
          }
        } else {
          pending = 0;
        }

        // Learn the room only while closed and not confirming a speech onset.
        // The floor is frozen while open (speech cannot raise it) and while a
        // candidate onset is being confirmed (quiet speech is not eaten).
        if (!calibrating && !gateOpen && pending === 0) {
          if (levelDb > floorDb) floorDb += (levelDb - floorDb) * this.floorRiseCoeff;
          else floorDb += (levelDb - floorDb) * this.floorFallCoeff;
          if (floorDb < FLOOR_MIN_DB) floorDb = FLOOR_MIN_DB;
          else if (floorDb > FLOOR_MAX_DB) floorDb = FLOOR_MAX_DB;
        }
      } else {
        // Gate disabled: always passing; still track the room so that switching
        // the gate back on starts from the current ambient level.
        gateOpen = true;
        holdLeft = 0;
        pending = 0;
        if (!calibrating) {
          if (levelDb > floorDb) floorDb += (levelDb - floorDb) * this.floorRiseCoeff;
          else floorDb += (levelDb - floorDb) * this.floorFallCoeff;
          if (floorDb < FLOOR_MIN_DB) floorDb = FLOOR_MIN_DB;
          else if (floorDb > FLOOR_MAX_DB) floorDb = FLOOR_MAX_DB;
        }
      }

      // ---- gate envelope: attack tau 2 ms, release tau 4 ms ----
      let target = 1;
      if (enabled && (calibrating || !gateOpen)) target = 0;
      if (target > gateEnv) gateEnv += (1 - gateEnv) * this.attackCoeff;
      else if (target < gateEnv) gateEnv += (0 - gateEnv) * this.releaseCoeff;
      if (gateEnv < 1e-6) gateEnv = 0;

      // ---- pre-gain -> gate -> compressor (soft knee, no make-up) ----
      const gated = x * gain * gateEnv;

      compPower += (gated * gated - compPower) * this.compDetCoeff;
      const detDb = compPower > 1e-12 ? 10 * Math.log10(compPower) : -120;
      const over = detDb - COMP_THRESHOLD_DB;
      let targetGr = 0;
      if (over >= COMP_KNEE_DB / 2) {
        targetGr = over * (1 - 1 / COMP_RATIO);
      } else if (over > -COMP_KNEE_DB / 2) {
        const kneeOver = over + COMP_KNEE_DB / 2;
        targetGr = ((1 - 1 / COMP_RATIO) * kneeOver * kneeOver) / (2 * COMP_KNEE_DB);
      }
      if (targetGr > compGrDb) compGrDb += (targetGr - compGrDb) * this.compAttackCoeff;
      else compGrDb += (targetGr - compGrDb) * this.compReleaseCoeff;
      let y = gated * Math.pow(10, -compGrDb / 20);

      // ---- soft limiter: transparent below 0.80, smooth knee, asymptote 0.90 ----
      // The rational knee (over / (over + span)) is C1-continuous at the knee and
      // approaches the ceiling slowly enough that a 4x hot peak (0.897) never
      // lands on a flat float32 plateau: no hard clipping and no tanh flat top.
      // 0.90 leaves 0.05 headroom below the 0.95 peak requirement.
      const abs = y < 0 ? -y : y;
      if (abs > LIMITER_KNEE) {
        const span = LIMITER_CEILING - LIMITER_KNEE;
        const overLimit = abs - LIMITER_KNEE;
        const limited = LIMITER_KNEE + (span * overLimit) / (overLimit + span);
        y = y < 0 ? -limited : limited;
      }

      out[i] = y;
      for (let c = 1; c < outChannels; c++) output[c][i] = y;

      // Only full 20 ms windows feed the meter: the first few ms of a cold
      // start would otherwise report noise spikes from a 1-sample RMS.
      if (windowCount >= windowSize && levelDb > reportMaxDb) reportMaxDb = levelDb;
    }

    this.windowPos = windowPos;
    this.windowCount = windowCount;
    this.windowSum = windowSum;
    this.calibrationLeft = calibrationLeft;
    this.floorDb = floorDb;
    this.gateOpen = gateOpen;
    this.holdLeft = holdLeft;
    this.pending = pending;
    this.gateEnv = gateEnv;
    this.compPower = compPower;
    this.compGrDb = compGrDb;
    this.reportMaxDb = reportMaxDb;

    if (currentFrame >= this.nextReport && this.windowCount >= windowSize) {
      const db = Math.max(FLOOR_MIN_DB, Math.min(0, Math.round(reportMaxDb)));
      const open = !enabled || gateOpen || gateEnv > 0.01;
      this.port.postMessage({ db, open });
      this.reportMaxDb = FLOOR_MIN_DB;
      this.nextReport = currentFrame + this.reportSamples;
    }

    return true;
  }
}

registerProcessor("speech-gate", SpeechGate);
