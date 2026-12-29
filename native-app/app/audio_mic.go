//go:build windows && soundnative

package main

import "math"

// Microphone transmit chain for one 20 ms frame (non-monitor path only):
//
//	raw capture -> AEC/NS (echoProcessor from audio_echo.go) -> 70 Hz
//	high-pass / DC removal -> pre-gain 0..400% -> soft-knee compressor
//	(-18 dBFS, 3:1, 6 dB knee, 5 ms attack, 100 ms release, no makeup)
//	-> C1 soft limiter (0.9 ceiling) -> silence gate -> Opus
//
// The ear-monitor path bypasses this file completely: monitorFrame() keeps the
// original raw/3 behaviour. --simulate passes echo=nil, so the synthetic test
// tone skips AEC/NS while every other stage still runs deterministically.

const (
	micSampleRate     = 48000.0
	micHighpassHz     = 70.0
	micHighpassQ      = 0.7071067811865476 // Butterworth (1/sqrt(2))
	micGainMax        = 400                // pre-gain upper bound, percent
	micCompThreshold  = -18.0              // dBFS
	micCompRatio      = 3.0
	micCompKnee       = 6.0   // dB, soft knee centred on the threshold
	micCompAttackMS   = 5.0   // detector attack time
	micCompReleaseMS  = 100.0 // detector release time
	micLimitThreshold = 0.75  // the safety limiter is transparent below this
	micLimitCeiling   = 0.9   // asymptotic ceiling of the safety limiter
	micGateHoldFrames = 11    // 220 ms tail at 20 ms frames, unchanged
)

// micHighpass is a 2nd-order Butterworth high-pass biquad (70 Hz at 48 kHz,
// -3 dB at the corner) that removes DC and handling rumble before pre-gain.
// It runs in transposed direct form II.
type micHighpass struct {
	b0, b1, b2 float64
	a1, a2     float64
	z1, z2     float64
}

func newMicHighpass(freq, q, rate float64) *micHighpass {
	w0 := 2 * math.Pi * freq / rate
	cw := math.Cos(w0)
	alpha := math.Sin(w0) / (2 * q)
	a0 := 1 + alpha
	return &micHighpass{
		b0: (1 + cw) / 2 / a0,
		b1: -(1 + cw) / a0,
		b2: (1 + cw) / 2 / a0,
		a1: -2 * cw / a0,
		a2: (1 - alpha) / a0,
	}
}

// process filters one full-scale float sample.
func (h *micHighpass) process(x float64) float64 {
	y := h.b0*x + h.z1
	h.z1 = h.b1*x - h.a1*y + h.z2
	h.z2 = h.b2*x - h.a2*y
	return y
}

// micCompressor is a feed-forward soft-knee compressor with no makeup gain.
// The static curve is evaluated on the instantaneous sample level; the
// resulting gain reduction (dB) is smoothed with separate attack/release
// one-pole coefficients, so the gain itself (not the audio envelope) is what
// moves at 5 ms / 100 ms.
type micCompressor struct {
	thresholdDB float64
	ratio       float64
	kneeDB      float64
	attack      float64 // per-sample one-pole coefficient
	release     float64 // per-sample one-pole coefficient
	grDB        float64 // current gain reduction in dB, always <= 0
}

func newMicCompressor() *micCompressor {
	return &micCompressor{
		thresholdDB: micCompThreshold,
		ratio:       micCompRatio,
		kneeDB:      micCompKnee,
		attack:      1 - math.Exp(-1/(micCompAttackMS*0.001*micSampleRate)),
		release:     1 - math.Exp(-1/(micCompReleaseMS*0.001*micSampleRate)),
	}
}

// staticGainReductionDB is the compressor's static curve: 0 dB below the
// 6 dB soft knee, a quadratic blend across the knee, and a 3:1 line above it.
// At the threshold itself it yields -0.5 dB and it is continuous in value and
// slope at both knee edges.
func (c *micCompressor) staticGainReductionDB(levelDB float64) float64 {
	lower := c.thresholdDB - c.kneeDB/2
	upper := c.thresholdDB + c.kneeDB/2
	switch {
	case levelDB <= lower:
		return 0
	case levelDB >= upper:
		return -(levelDB - c.thresholdDB) * (1 - 1/c.ratio)
	default:
		t := levelDB - lower
		return -(1 - 1/c.ratio) * t * t / (2 * c.kneeDB)
	}
}

// process applies the compressor to one full-scale float sample. The second
// result reports whether gain reduction is currently being applied.
func (c *micCompressor) process(x float64) (float64, bool) {
	level := 20 * math.Log10(math.Max(math.Abs(x), 1e-9))
	target := c.staticGainReductionDB(level)
	coef := c.release
	if target < c.grDB {
		coef = c.attack
	}
	c.grDB += (target - c.grDB) * coef
	if c.grDB > 0 {
		c.grDB = 0
	}
	y := x * math.Pow(10, c.grDB/20)
	return y, c.grDB < -0.01
}

// micSoftLimit is the transmit safety limiter. |x| <= 0.75 passes untouched;
// above that a C1-continuous tanh knee approaches the 0.9 ceiling
// asymptotically, so the later PCM16 conversion can never hit the rails.
func micSoftLimit(x float64) (float64, bool) {
	a := math.Abs(x)
	if a <= micLimitThreshold {
		return x, false
	}
	span := micLimitCeiling - micLimitThreshold
	y := micLimitThreshold + span*math.Tanh((a-micLimitThreshold)/span)
	if x < 0 {
		y = -y
	}
	return y, true
}

// micStats is a snapshot of one micChain's work. Peak values are linear
// amplitudes where 1.0 is digital full scale.
type micStats struct {
	Frames            uint64
	Samples           uint64
	InputPeak         float64 // loudest raw capture sample, before AEC/NS
	OutputPeak        float64 // loudest PCM after pre-gain/compressor/limiter, before the gate
	LimitedSamples    uint64  // samples where the soft limiter bent the signal
	HardClip          uint64  // samples pinned to an int16 rail; must stay 0
	CompressedSamples uint64  // samples where the compressor applied gain reduction
	MaxReductionDB    float64 // largest compressor gain reduction reached, dB magnitude
	EchoFrames        uint64  // frames successfully passed through the AEC/NS stage
	EchoErrorFrames   uint64  // frames where AEC/NS failed and the raw capture was used
	GatedFrames       uint64  // frames zeroed by the silence gate
}

// micEchoer is the slice of echoProcessor the mic chain depends on. Keeping it
// an interface lets tests inject a deterministic stub; production passes the
// *echoProcessor created in record().
type micEchoer interface {
	Process(mic, played []int16) ([]int16, error)
}

// micChain carries all stateful transmit-path DSP across 20 ms frames.
type micChain struct {
	hp    *micHighpass
	comp  *micCompressor
	hold  int
	stats micStats
	out   [audioOutFrameSamples]int16
	work  [audioOutFrameSamples]float64
	zero  [audioOutFrameSamples]int16
}

func newMicChain() *micChain {
	return &micChain{
		hp:   newMicHighpass(micHighpassHz, micHighpassQ, micSampleRate),
		comp: newMicCompressor(),
	}
}

// statsSnapshot returns a copy of the accumulated statistics.
func (c *micChain) statsSnapshot() micStats { return c.stats }

// echoFailed reports whether any AEC/NS frame has fallen back to raw capture.
func (c *micChain) echoFailed() bool { return c.stats.EchoErrorFrames > 0 }

// process runs one captured frame through the full transmit chain and returns
// the PCM16 frame to encode. The returned slice aliases an internal buffer and
// is only valid until the next call.
//
// played must be the echo-reference frame aligned with the capture time
// (echoReference.FrameAt(now)); it is only used when echo is non-nil. Passing
// echo=nil skips AEC/NS (used by --simulate). gainPct is clamped to 0..400.
// gateDB follows the original gate semantics: <= -65 keeps the gate open,
// otherwise the pre-gain detector peak must exceed 10^(gateDB/20) full scale.
func (c *micChain) process(raw, played []int16, echo micEchoer, gainPct int, gateDB float64) []int16 {
	n := len(raw)
	if n > audioOutFrameSamples {
		n = audioOutFrameSamples
	}
	if n == 0 {
		return nil
	}
	c.stats.Frames++
	c.stats.Samples += uint64(n)

	// 1. AEC/NS. Any error or unexpected output length falls back to the raw
	//    capture, so a broken canceller can never mute the mic or stop the
	//    record loop; the next frame simply tries again.
	src := raw[:n]
	var rawPeak float64
	for _, v := range src {
		if a := math.Abs(float64(v)) / 32768; a > rawPeak {
			rawPeak = a
		}
	}
	if rawPeak > c.stats.InputPeak {
		c.stats.InputPeak = rawPeak
	}
	if echo != nil {
		ref := played
		if len(ref) != n {
			ref = c.zero[:n]
		}
		if out, err := echo.Process(src, ref); err == nil && len(out) == n {
			c.stats.EchoFrames++
			src = out
		} else {
			c.stats.EchoErrorFrames++
			src = raw[:n]
		}
	}

	// 2. 70 Hz high-pass / DC removal. The gate detector is sampled here,
	//    before the pre-gain stage, keeping the original peak-threshold
	//    meaning: raising pre-gain must not hold the gate open on hiss.
	var gatePeak float64
	for i := 0; i < n; i++ {
		v := c.hp.process(float64(src[i]) / 32768)
		c.work[i] = v
		if a := math.Abs(v); a > gatePeak {
			gatePeak = a
		}
	}

	// 3. Pre-gain (0..400%), soft-knee compressor, safety limiter and PCM16
	//    conversion. 100% is unity gain.
	gainPct = max(0, min(micGainMax, gainPct))
	gain := float64(gainPct) / 100
	var limited, hardClip, compressed uint64
	var outPeak float64
	for i := 0; i < n; i++ {
		y, active := c.comp.process(c.work[i] * gain)
		if active {
			compressed++
		}
		if r := -c.comp.grDB; r > c.stats.MaxReductionDB {
			c.stats.MaxReductionDB = r
		}
		y, lim := micSoftLimit(y)
		if lim {
			limited++
		}
		pcm, clipped := pcm16FromUnit(y)
		if clipped {
			hardClip++
		}
		c.out[i] = pcm
		if a := math.Abs(float64(pcm)) / 32768; a > outPeak {
			outPeak = a
		}
	}
	if outPeak > c.stats.OutputPeak {
		c.stats.OutputPeak = outPeak
	}
	c.stats.LimitedSamples += limited
	c.stats.HardClip += hardClip
	c.stats.CompressedSamples += compressed

	// 4. Silence gate. Detection above is pre-gain; the hold keeps the original
	//    11-frame (220 ms) tail after the last above-threshold frame before the
	//    processed output is zeroed.
	open := gateDB <= -65 || gatePeak > math.Pow(10, gateDB/20)
	if open {
		c.hold = micGateHoldFrames
	} else if c.hold > 0 {
		c.hold--
	} else {
		clear(c.out[:n])
		c.stats.GatedFrames++
	}
	return c.out[:n]
}

// monitorFrame implements the local ear-monitor path: the raw capture at the
// original one-third gain, with no AEC/NS, high-pass, pre-gain, compressor,
// limiter or gate. It returns dst[:min(len(dst), len(raw))].
func monitorFrame(dst, raw []int16) []int16 {
	n := min(len(dst), len(raw))
	for i := 0; i < n; i++ {
		dst[i] = raw[i] / 3
	}
	return dst[:n]
}
