//go:build windows && soundnative

package main

import (
	"context"
	"errors"
	"math"
	"math/rand"
	"testing"
	"time"
)

// micTone generates n samples of a sine at freq Hz starting at sample index
// start, so consecutive calls produce a phase-continuous signal across frames.
func micTone(amp, freq float64, start, n int) []int16 {
	out := make([]int16, n)
	for i := range out {
		out[i] = int16(math.Round(amp * math.Sin(2*math.Pi*freq*float64(start+i)/micSampleRate)))
	}
	return out
}

func micConstFrame(v int16) []int16 {
	f := make([]int16, audioOutFrameSamples)
	for i := range f {
		f[i] = v
	}
	return f
}

func rmsPCM(frames ...[]int16) float64 {
	var sum float64
	var n int
	for _, f := range frames {
		for _, v := range f {
			x := float64(v) / 32768
			sum += x * x
			n++
		}
	}
	if n == 0 {
		return 0
	}
	return math.Sqrt(sum / float64(n))
}

func peakPCM(frames ...[]int16) int {
	p := 0
	for _, f := range frames {
		for _, v := range f {
			a := int(v)
			if a < 0 {
				a = -a
			}
			if a > p {
				p = a
			}
		}
	}
	return p
}

func dbRatio(out, in float64) float64 {
	if in == 0 || out == 0 {
		return -120
	}
	return 20 * math.Log10(out/in)
}

// runMicTone feeds frames of a phase-continuous tone through a fresh chain and
// returns the rendered frames plus the chain (for statistics).
func runMicTone(amp, freq float64, kind string, gain int, gate float64) ([][]int16, *micChain) {
	chain := newMicChain()
	in := make([][]int16, 30)
	out := make([][]int16, 30)
	for i := range in {
		in[i] = micTone(amp, freq, i*audioOutFrameSamples, audioOutFrameSamples)
		switch kind {
		case "highpass":
			out[i] = append([]int16(nil), chain.process(in[i], nil, nil, gain, gate)...)
		default:
			out[i] = append([]int16(nil), chain.process(in[i], nil, nil, gain, gate)...)
		}
	}
	return out, chain
}

// --- High-pass / DC removal ---

func TestMicHighpassRemovesDCAndLowRumble(t *testing.T) {
	// A large DC offset (0.366 full scale) must be gone from the transmitted
	// signal: after one second the high-pass has fully settled to silence.
	chain := newMicChain()
	var tail [][]int16
	for i := 0; i < 50; i++ {
		frame := append([]int16(nil), chain.process(micConstFrame(12000), nil, nil, 100, -65)...)
		if i >= 40 {
			tail = append(tail, frame)
		}
	}
	if peak := peakPCM(tail...); peak > 1 {
		t.Fatalf("DC offset survived the high-pass: last 200 ms peak = %d PCM", peak)
	}
	stats := chain.statsSnapshot()
	if stats.LimitedSamples != 0 || stats.HardClip != 0 {
		t.Fatalf("DC settling engaged limiter: limited=%d hardClip=%d", stats.LimitedSamples, stats.HardClip)
	}

	// 30 Hz rumble is attenuated by a 70 Hz 2nd-order Butterworth high-pass:
	// theory says (30/70)^2 / sqrt((1-(30/70)^2)^2 + (30/(70*Q))^2) = -14.9 dB.
	out, _ := runMicTone(1500, 30, "highpass", 100, -65)
	in := make([][]int16, 30)
	for i := range in {
		in[i] = micTone(1500, 30, i*audioOutFrameSamples, audioOutFrameSamples)
	}
	att := dbRatio(rmsPCM(out[15:]...), rmsPCM(in[15:]...))
	if att > -12 || att < -17 {
		t.Fatalf("30 Hz attenuation = %.2f dB, want about -14.9 dB (70 Hz high-pass)", att)
	}

	// 1 kHz passes essentially untouched (-0.0 dB), so the high-pass does not
	// colour speech intelligibility.
	out, chain = runMicTone(1500, 1000, "highpass", 100, -65)
	for i := range in {
		in[i] = micTone(1500, 1000, i*audioOutFrameSamples, audioOutFrameSamples)
	}
	att = dbRatio(rmsPCM(out[15:]...), rmsPCM(in[15:]...))
	if math.Abs(att) > 0.2 {
		t.Fatalf("1 kHz attenuation = %.3f dB, want ~0 dB", att)
	}
	if stats := chain.statsSnapshot(); stats.CompressedSamples != 0 || stats.LimitedSamples != 0 || stats.HardClip != 0 {
		t.Fatalf("low-level 1 kHz tone was processed by dynamics: %+v", stats)
	}
}

// --- Pre-gain ---

func TestMicPregainScalesZeroTo400Percent(t *testing.T) {
	const amp = 500.0 // 0.015 full scale; x4 = 0.061, still below the compressor knee
	frames := 20
	makeFrames := func() [][]int16 {
		in := make([][]int16, frames)
		for i := range in {
			in[i] = micTone(amp, 1000, i*audioOutFrameSamples, audioOutFrameSamples)
		}
		return in
	}
	in := makeFrames()
	inputRMS := rmsPCM(in[10:]...)

	for _, g := range []int{100, 200, 400} {
		chain := newMicChain()
		out := make([][]int16, frames)
		for i := range in {
			out[i] = append([]int16(nil), chain.process(in[i], nil, nil, g, -65)...)
		}
		got := rmsPCM(out[10:]...)
		if want := inputRMS * float64(g) / 100; math.Abs(got/want-1) > 0.01 {
			t.Fatalf("pre-gain %d%%: output RMS = %.6f, want %.6f (+-1%%)", g, got, want)
		}
		stats := chain.statsSnapshot()
		if stats.LimitedSamples != 0 || stats.HardClip != 0 || stats.CompressedSamples != 0 {
			t.Fatalf("pre-gain %d%% at -24 dBFS output must stay below dynamics: %+v", g, stats)
		}
		if stats.Frames != uint64(frames) || stats.Samples != uint64(frames*audioOutFrameSamples) {
			t.Fatalf("pre-gain %d%%: frames=%d samples=%d", g, stats.Frames, stats.Samples)
		}
	}

	// 0% mutes the transmit path even with an open gate; out-of-range values
	// clamp to 0..400% exactly like the settings clamp does.
	chain := newMicChain()
	zero := chain.process(in[0], nil, nil, 0, -65)
	if peak := peakPCM(zero); peak != 0 {
		t.Fatalf("pre-gain 0%% left signal: peak = %d", peak)
	}
	if stats := chain.statsSnapshot(); stats.CompressedSamples != 0 || stats.LimitedSamples != 0 || stats.GatedFrames != 0 {
		t.Fatalf("pre-gain 0%% unexpectedly hit dynamics/gate: %+v", stats)
	}

	chainNeg := newMicChain()
	if peak := peakPCM(chainNeg.process(in[0], nil, nil, -50, -65)); peak != 0 {
		t.Fatalf("negative pre-gain was not clamped to 0%%: peak = %d", peak)
	}
	over := newMicChain()
	maxed := newMicChain()
	o1 := append([]int16(nil), over.process(in[0], nil, nil, 1000, -65)...)
	o2 := append([]int16(nil), maxed.process(in[0], nil, nil, 400, -65)...)
	for i := range o1 {
		if o1[i] != o2[i] {
			t.Fatalf("pre-gain 1000%% was not clamped to 400%%: sample %d = %d vs %d", i, o1[i], o2[i])
		}
	}
}

// --- Compressor ---

func TestMicCompressorStaticCurve(t *testing.T) {
	c := newMicCompressor()
	if c.thresholdDB != -18 || c.ratio != 3 || c.kneeDB != 6 {
		t.Fatalf("compressor configuration = %+v, want -18 dBFS / 3:1 / 6 dB knee", c)
	}
	cases := []struct {
		levelDB float64
		wantGR  float64
	}{
		{-60, 0}, {-21.001, 0}, {-21, 0},
		{-19.5, -0.125}, // inside the quadratic knee
		{-18, -0.5},     // knee centre
		{-16.5, -1.125},
		{-15, -2.0}, // upper knee edge, matches the 3:1 line
		{-9, -6.0},  // 3:1 above the knee
		{0, -12.0},  // 0 dBFS -> -12 dBFS
		{12, -20.0}, // +12 dBFS (400% gain on full scale) -> -8 dBFS
		{20, -76.0 / 3},
	}
	for _, tc := range cases {
		if got := c.staticGainReductionDB(tc.levelDB); math.Abs(got-tc.wantGR) > 1e-9 {
			t.Fatalf("staticGainReductionDB(%v) = %v, want %v", tc.levelDB, got, tc.wantGR)
		}
	}
	// Above the knee the output grows at 1/3 of the input: 9 dB in -> 3 dB out.
	gr9 := c.staticGainReductionDB(-9)
	gr0 := c.staticGainReductionDB(0)
	if outDelta := (0 + gr0) - (-9 + gr9); math.Abs(outDelta-3) > 1e-9 {
		t.Fatalf("0 dBFS vs -9 dBFS output delta = %v dB, want 3 dB (3:1)", outDelta)
	}
	// The curve is continuous and non-increasing in level.
	prev := 0.0
	for level := -30.0; level <= 24; level += 0.05 {
		gr := c.staticGainReductionDB(level)
		if gr > 1e-12 {
			t.Fatalf("positive gain reduction %v dB at %v dBFS", gr, level)
		}
		if gr > prev+1e-12 {
			t.Fatalf("gain-reduction curve rose at %v dBFS: %v > %v", level, gr, prev)
		}
		prev = gr
	}
}

func TestMicCompressorAttackAndReleaseTimes(t *testing.T) {
	c := newMicCompressor()
	const x = 0.6 // level -4.44 dBFS: well above the knee
	level := 20 * math.Log10(x)
	target := -(level - micCompThreshold) * (1 - 1/micCompRatio) // about -9.04 dB

	// Attack: 5 ms one-pole. After 240 samples the reduction reaches 1-1/e of
	// the target.
	for i := 0; i < 240; i++ {
		c.process(x)
	}
	wantAttack := target * (1 - math.Exp(-1))
	if math.Abs(c.grDB-wantAttack) > 0.1 {
		t.Fatalf("attack: reduction after 5 ms = %.3f dB, want %.3f dB (1-1/e of %.2f)", c.grDB, wantAttack, target)
	}
	// Let it converge (a few more time constants), then release for exactly
	// 100 ms at a below-threshold level: the reduction decays to 1/e.
	for i := 0; i < 240*8; i++ {
		c.process(x)
	}
	if math.Abs(c.grDB-target) > 0.1 {
		t.Fatalf("compressor did not settle: gr = %.3f dB, want %.3f", c.grDB, target)
	}
	gr0 := c.grDB
	for i := 0; i < 4800; i++ {
		c.process(0.0001)
	}
	wantRelease := gr0 * math.Exp(-1)
	if math.Abs(c.grDB-wantRelease) > 0.1 {
		t.Fatalf("release: reduction after 100 ms = %.3f dB, want %.3f dB (1/e of %.2f)", c.grDB, wantRelease, gr0)
	}
	// No makeup gain: a below-threshold sample passes at unity.
	c2 := newMicCompressor()
	if y, active := c2.process(0.05); y != 0.05 || active {
		t.Fatalf("compressor altered a below-threshold sample: y=%v active=%v", y, active)
	}
}

func TestMicChainCompressorReducesLoudSpeechLevel(t *testing.T) {
	// 1 kHz at 0.610 full scale: peak level -4.29 dBFS. Above the knee the
	// static curve predicts -13.43 dBFS output peak, i.e. -16.44 dBFS RMS.
	const amp = 20000.0
	frames := 30
	chain := newMicChain()
	in := make([][]int16, frames)
	out := make([][]int16, frames)
	for i := range in {
		in[i] = micTone(amp, 1000, i*audioOutFrameSamples, audioOutFrameSamples)
		out[i] = append([]int16(nil), chain.process(in[i], nil, nil, 100, -65)...)
	}
	inputLevel := 20 * math.Log10(amp/32768)
	wantOutLevel := micCompThreshold + (inputLevel-micCompThreshold)/micCompRatio // dBFS peak
	inputRMS := rmsPCM(in[20:]...)
	outputRMS := rmsPCM(out[20:]...)
	gotOutLevel := 20*math.Log10(outputRMS) + 20*math.Log10(math.Sqrt2) // peak-equivalent
	if math.Abs(gotOutLevel-wantOutLevel) > 1.0 {
		t.Fatalf("steady output level = %.2f dBFS, want %.2f dBFS (within 1 dB of 3:1 curve)", gotOutLevel, wantOutLevel)
	}
	reduction := dbRatio(outputRMS, inputRMS)
	if reduction > -7.5 || reduction < -10 {
		t.Fatalf("loud speech reduction = %.2f dB, want about -9.1 dB (3:1 above -18 dBFS)", reduction)
	}
	stats := chain.statsSnapshot()
	if stats.CompressedSamples == 0 || stats.MaxReductionDB < 7.5 || stats.MaxReductionDB > 9.5 {
		t.Fatalf("compressor statistics = %+v, want active reduction ~9.1 dB", stats)
	}
	if stats.LimitedSamples != 0 || stats.HardClip != 0 {
		t.Fatalf("limiter engaged on a 0.61 full-scale sine: limited=%d hardClip=%d", stats.LimitedSamples, stats.HardClip)
	}
	if stats.GatedFrames != 0 {
		t.Fatalf("loud speech was gated: %d frames", stats.GatedFrames)
	}
}

// --- Safety limiter ---

// micLimitValue drops the "limited" flag for curve assertions.
func micLimitValue(x float64) float64 {
	y, _ := micSoftLimit(x)
	return y
}

func TestMicSoftLimiterCurveAndContinuity(t *testing.T) {
	for _, x := range []float64{0, 0.01, 0.1, 0.5, 0.7499, 0.75, -0.01, -0.5, -0.75} {
		y, limited := micSoftLimit(x)
		if y != x || limited {
			t.Fatalf("micSoftLimit(%v) = %v, limited=%v; want transparent below 0.75", x, y, limited)
		}
	}
	const span = micLimitCeiling - micLimitThreshold
	for _, x := range []float64{0.7501, 0.8, 0.9, 1.0, 2.0, 4.0, 1000} {
		y, limited := micSoftLimit(x)
		if !limited {
			t.Fatalf("micSoftLimit(%v) reported not limited", x)
		}
		if y <= micLimitThreshold || y > micLimitCeiling {
			t.Fatalf("micSoftLimit(%v) = %v, want inside (0.75, 0.9]", x, y)
		}
		if x <= 2 && y >= micLimitCeiling {
			t.Fatalf("micSoftLimit(%v) = %v, want strictly below the 0.9 ceiling before tanh saturates", x, y)
		}
		if want := micLimitThreshold + span*math.Tanh((x-micLimitThreshold)/span); math.Abs(y-want) > 1e-12 {
			t.Fatalf("micSoftLimit(%v) = %v, want %v", x, y, want)
		}
	}
	const eps = 1e-6
	left := (micLimitValue(micLimitThreshold) - micLimitValue(micLimitThreshold-eps)) / eps
	right := (micLimitValue(micLimitThreshold+eps) - micLimitValue(micLimitThreshold)) / eps
	if math.Abs(left-1) > 1e-9 || math.Abs(right-1) > 1e-4 {
		t.Fatalf("mic limiter slopes at knee: left=%v right=%v, want 1/1 (C1)", left, right)
	}
	if high, _ := micSoftLimit(1e6); high != micLimitCeiling {
		t.Fatalf("micSoftLimit(1e6) = %v, want ceiling %v", high, micLimitCeiling)
	}
	if neg, _ := micSoftLimit(-1e6); neg != -micLimitCeiling {
		t.Fatalf("micSoftLimit(-1e6) = %v, want %v", neg, -micLimitCeiling)
	}
	prev := micLimitThreshold
	for x := 0.76; x < 10; x += 0.01 {
		y, _ := micSoftLimit(x)
		if y < prev {
			t.Fatalf("mic limiter not monotonic at %v: %v < %v", x, y, prev)
		}
		prev = y
	}
}

func TestMicLimiterHoldsCeilingAt400PercentWithZeroHardClips(t *testing.T) {
	// 1 kHz at 0.916 full scale with 400% pre-gain: 3.66 full scale into the
	// compressor. Its 5 ms attack lets the first peaks through, exactly where
	// the safety limiter has to hold the line before the compressor settles.
	const amp = 30000.0
	const frames = 30
	chain := newMicChain()
	var out [][]int16
	maxPCM := int(math.Round(micLimitCeiling * 32768))
	rail := 0
	for i := 0; i < frames; i++ {
		in := micTone(amp, 1000, i*audioOutFrameSamples, audioOutFrameSamples)
		frame := append([]int16(nil), chain.process(in, nil, nil, 400, -65)...)
		out = append(out, frame)
		for _, v := range frame {
			if v == 32767 || v == -32768 {
				rail++
			}
			a := int(v)
			if a < 0 {
				a = -a
			}
			if a > maxPCM {
				t.Fatalf("sample %d = %d exceeds the 0.9 soft ceiling (%d PCM)", i, v, maxPCM)
			}
		}
	}
	stats := chain.statsSnapshot()
	if stats.HardClip != 0 {
		t.Fatalf("hard clips = %d, want 0 at 400%% gain", stats.HardClip)
	}
	if rail != 0 {
		t.Fatalf("%d samples sit on the int16 rails", rail)
	}
	if stats.LimitedSamples == 0 {
		t.Fatalf("limiter never engaged on the 400%% attack transient")
	}
	if stats.LimitedSamples > 2000 {
		t.Fatalf("limiter engaged on %d samples; after the 5 ms compressor attack it should be a transient safety net", stats.LimitedSamples)
	}
	if stats.OutputPeak > micLimitCeiling || stats.OutputPeak < 0.85 {
		t.Fatalf("OutputPeak = %v, want just under the 0.9 ceiling", stats.OutputPeak)
	}
	if stats.CompressedSamples == 0 || stats.MaxReductionDB < 15 {
		t.Fatalf("compressor did not work at 400%%: %+v", stats)
	}
	// The steady state is handled by the compressor (about -8 dBFS), so the
	// limiter is not pumping the already-compressed tail.
	steady := rmsPCM(out[20:]...)
	if steady > 0.5 {
		t.Fatalf("steady-state 400%% output RMS = %v, want compressed (< 0.5 linear)", steady)
	}
	if stats.GatedFrames != 0 {
		t.Fatalf("loud 400%% signal was gated: %d frames", stats.GatedFrames)
	}
}

// --- Silence gate ---

func TestMicGateDetectsBeforePreGain(t *testing.T) {
	// 1 kHz at 0.061 full scale (-24.3 dBFS). With 400% pre-gain the processed
	// signal would reach 0.256 full scale, far above a -20 dBFS gate, but the
	// detector runs before pre-gain, so the gate must stay closed.
	const amp = 2000.0
	chain := newMicChain()
	var out [][]int16
	for i := 0; i < 20; i++ {
		in := micTone(amp, 1000, i*audioOutFrameSamples, audioOutFrameSamples)
		out = append(out, append([]int16(nil), chain.process(in, nil, nil, 400, -20)...))
	}
	if peak := peakPCM(out...); peak != 0 {
		t.Fatalf("low pre-gain signal leaked through a -20 dBFS gate: peak = %d", peak)
	}
	stats := chain.statsSnapshot()
	if stats.GatedFrames != 20 {
		t.Fatalf("gated frames = %d, want 20", stats.GatedFrames)
	}
	if stats.OutputPeak < 0.2 {
		t.Fatalf("pre-gate chain output peak = %v; test signal should have been well above -20 dBFS after 400%% gain", stats.OutputPeak)
	}
	if stats.LimitedSamples != 0 || stats.HardClip != 0 {
		t.Fatalf("gate test tripped the limiter: limited=%d hardClip=%d", stats.LimitedSamples, stats.HardClip)
	}

	// -65 is the "always open" threshold even for a quiet signal.
	quiet := newMicChain()
	open := quiet.process(micTone(500, 1000, 0, audioOutFrameSamples), nil, nil, 100, -65)
	if peak := peakPCM(open); peak == 0 {
		t.Fatalf("gate -65 closed the gate")
	}
	if stats := quiet.statsSnapshot(); stats.GatedFrames != 0 {
		t.Fatalf("gate -65 gated %d frames, want 0", stats.GatedFrames)
	}
	// Below -65 is also treated as always open.
	quiet2 := newMicChain()
	if peak := peakPCM(quiet2.process(micTone(500, 1000, 0, audioOutFrameSamples), nil, nil, 100, -80)); peak == 0 {
		t.Fatalf("gate below -65 closed the gate")
	}
}

func TestMicGateHoldKeepsElevenFrameTail(t *testing.T) {
	// Five loud frames open the gate; the following quiet frames must still be
	// transmitted for the original 11-frame (220 ms) hold, then be silenced.
	chain := newMicChain()
	silence := make([]int16, audioOutFrameSamples)
	step := 0
	next := func(loud bool) []int16 {
		amp := 8000.0
		if !loud {
			amp = 2000.0
		}
		f := micTone(amp, 1000, step*audioOutFrameSamples, audioOutFrameSamples)
		step++
		return append([]int16(nil), chain.process(f, nil, nil, 400, -20)...)
	}
	for i := 0; i < 5; i++ {
		if peak := peakPCM(next(true)); peak == 0 {
			t.Fatalf("loud frame %d was gated", i)
		}
	}
	for i := 0; i < 11; i++ {
		if peak := peakPCM(next(false)); peak == 0 {
			t.Fatalf("hold tail frame %d (within 11 frames) was gated", i)
		}
	}
	for i := 0; i < 4; i++ {
		if got := next(false); !pcmAllEqual(got, 0) {
			t.Fatalf("frame %d after the 11-frame hold was not silenced: peak=%d", i, peakPCM(got))
		}
	}
	stats := chain.statsSnapshot()
	if stats.GatedFrames != 4 {
		t.Fatalf("gated frames = %d, want 4", stats.GatedFrames)
	}
	if stats.Frames != 20 {
		t.Fatalf("frames = %d, want 20", stats.Frames)
	}
	_ = silence
}

// TestSimulateToneSurvivesMicChain mirrors --simulate: the synthetic 500 Hz,
// 2400-amplitude capture is fed through the transmit chain with AEC/NS skipped
// (echo=nil), the default 100% pre-gain and the default -48 dBFS gate. It must
// stay audible so audio_sfu_smoke's mic link keeps producing Opus frames.
func TestSimulateToneSurvivesMicChain(t *testing.T) {
	chain := newMicChain()
	var out [][]int16
	for i := 0; i < 10; i++ {
		// Same synthesis as record() in --simulate mode.
		frame := make([]int16, audioOutFrameSamples)
		for j := range frame {
			frame[j] = int16(math.Sin(float64(j)*2*math.Pi/96) * 2400)
		}
		out = append(out, append([]int16(nil), chain.process(frame, nil, nil, 100, -48)...))
	}
	if peak := peakPCM(out...); peak < 2000 {
		t.Fatalf("simulated tone peak = %d after the mic chain, want >= 2000 (audible)", peak)
	}
	if peak := peakPCM(out[0]); peak == 0 {
		t.Fatalf("first simulated frame was gated")
	}
	stats := chain.statsSnapshot()
	if stats.GatedFrames != 0 {
		t.Fatalf("simulate tone was gated on %d frames", stats.GatedFrames)
	}
	if stats.HardClip != 0 || stats.LimitedSamples != 0 || stats.CompressedSamples != 0 {
		t.Fatalf("simulate tone at default settings hit dynamics: %+v", stats)
	}
	if stats.EchoFrames != 0 || stats.EchoErrorFrames != 0 {
		t.Fatalf("simulate path must skip AEC/NS: %+v", stats)
	}
	// 500 Hz with half the amplitude of the tone in the HPF test: the high-pass
	// should pass it essentially unchanged (peak within 10% of 2400).
	if peak := peakPCM(out[5:]...); peak < 2200 || peak > 2650 {
		t.Fatalf("simulated tone peak after high-pass = %d, want ~2400", peak)
	}
}

// --- AEC/NS integration (injected echo processor) ---

// stubEchoer is a deterministic stand-in for echoProcessor: it models a
// perfectly linear echo path by subtracting the reference from the capture. It
// can also fail or return a malformed frame to exercise the raw fallback.
type stubEchoer struct {
	calls      int
	fail       bool
	short      bool
	gain       float64
	lastMic    []int16
	lastPlayed []int16
}

func (s *stubEchoer) Process(mic, played []int16) ([]int16, error) {
	s.calls++
	s.lastMic = append(s.lastMic[:0], mic...)
	s.lastPlayed = append(s.lastPlayed[:0], played...)
	if s.fail {
		return nil, errors.New("synthetic AEC failure")
	}
	if s.short {
		return []int16{1, 2, 3}, nil
	}
	out := make([]int16, len(mic))
	for i := range mic {
		v := float64(mic[i]) - s.gain*float64(played[i])
		if v > 32767 {
			v = 32767
		} else if v < -32768 {
			v = -32768
		}
		out[i] = int16(math.Round(v))
	}
	return out, nil
}

func micEchoAndNear(frames int) (played, near, mic [][]int16) {
	played = make([][]int16, frames)
	near = make([][]int16, frames)
	mic = make([][]int16, frames)
	for i := 0; i < frames; i++ {
		played[i] = micTone(12000, 1000, i*audioOutFrameSamples, audioOutFrameSamples)
		near[i] = micTone(800, 1000, i*audioOutFrameSamples, audioOutFrameSamples)
		mic[i] = make([]int16, audioOutFrameSamples)
		for j := range mic[i] {
			v := int(played[i][j]) + int(near[i][j])
			mic[i][j] = int16(max(-32768, min(32767, v)))
		}
	}
	return played, near, mic
}

func TestMicChainRemovesEchoThroughInjectedProcessor(t *testing.T) {
	const frames = 12
	played, near, mic := micEchoAndNear(frames)
	stub := &stubEchoer{gain: 1}
	withEcho := newMicChain()
	plain := newMicChain()
	processed := make([][]int16, frames)
	raw := make([][]int16, frames)
	for i := 0; i < frames; i++ {
		processed[i] = append([]int16(nil), withEcho.process(mic[i], played[i], stub, 100, -65)...)
		raw[i] = append([]int16(nil), plain.process(mic[i], nil, nil, 100, -65)...)
	}
	stats := withEcho.statsSnapshot()
	if stub.calls != frames || stats.EchoFrames != uint64(frames) || stats.EchoErrorFrames != 0 {
		t.Fatalf("echo stage wiring: stub calls=%d stats.EchoFrames=%d EchoErrorFrames=%d, want %d/%d/0",
			stub.calls, stats.EchoFrames, stats.EchoErrorFrames, frames, frames)
	}
	lastPlayed := played[frames-1]
	if len(stub.lastPlayed) != audioOutFrameSamples {
		t.Fatalf("echo processor got %d reference samples, want %d", len(stub.lastPlayed), audioOutFrameSamples)
	}
	for i, v := range lastPlayed {
		if stub.lastPlayed[i] != v {
			t.Fatalf("echo processor reference mismatch at %d: got %d want %d", i, stub.lastPlayed[i], v)
		}
	}
	if len(stub.lastMic) != audioOutFrameSamples {
		t.Fatalf("echo processor got %d mic samples, want %d", len(stub.lastMic), audioOutFrameSamples)
	}
	// Near-end speech is 0.024 full scale (-32 dBFS): the chain is transparent
	// to it, so the processed RMS should match the near-end tone, while the raw
	// capture (0.39 full scale) is heavily louder even after compression.
	nearRMS := rmsPCM(near[6:]...)
	processedRMS := rmsPCM(processed[6:]...)
	rawRMS := rmsPCM(raw[6:]...)
	if dbRatio(processedRMS, nearRMS) > 1.0 || dbRatio(processedRMS, nearRMS) < -1.0 {
		t.Fatalf("processed residual RMS = %.5f, want near-end speech %.5f (+-1 dB)", processedRMS, nearRMS)
	}
	if processedRMS > rawRMS*0.3 {
		t.Fatalf("echo was not removed: processed RMS = %.5f, raw-path RMS = %.5f", processedRMS, rawRMS)
	}
	if stats.InputPeak < 0.38 || stats.InputPeak > 0.40 {
		t.Fatalf("InputPeak = %v, want ~0.39 full scale (12000+800 echo)", stats.InputPeak)
	}
	if stats.HardClip != 0 {
		t.Fatalf("hard clips = %d, want 0", stats.HardClip)
	}
}

func TestMicChainFallsBackToRawWhenEchoFails(t *testing.T) {
	const frames = 3
	played, _, mic := micEchoAndNear(frames)
	stub := &stubEchoer{fail: true}
	withFail := newMicChain()
	plain := newMicChain()
	for i := 0; i < frames; i++ {
		got := append([]int16(nil), withFail.process(mic[i], played[i], stub, 100, -65)...)
		want := plain.process(mic[i], nil, nil, 100, -65)
		if len(got) != len(want) || !pcmSliceEqual(got, want) {
			t.Fatalf("frame %d did not fall back to the raw capture", i)
		}
	}
	stats := withFail.statsSnapshot()
	if stub.calls != frames || stats.EchoFrames != 0 || stats.EchoErrorFrames != uint64(frames) {
		t.Fatalf("fallback stats: stub calls=%d EchoFrames=%d EchoErrorFrames=%d, want %d/0/%d",
			stub.calls, stats.EchoFrames, stats.EchoErrorFrames, frames, frames)
	}
	if !withFail.echoFailed() {
		t.Fatalf("echoFailed() = false after fallback")
	}
	// The chain stays usable: once the processor recovers, frames flow through
	// it again on the very next call.
	stub.fail = false
	_ = withFail.process(mic[0], played[0], stub, 100, -65)
	stats = withFail.statsSnapshot()
	if stats.EchoFrames != 1 || stats.EchoErrorFrames != uint64(frames) || stub.calls != frames+1 {
		t.Fatalf("recovery stats: EchoFrames=%d EchoErrorFrames=%d calls=%d", stats.EchoFrames, stats.EchoErrorFrames, stub.calls)
	}

	// A wrong-length Process result is treated as a failure too.
	short := &stubEchoer{short: true}
	chain := newMicChain()
	fresh := newMicChain()
	got := append([]int16(nil), chain.process(mic[0], played[0], short, 100, -65)...)
	want := fresh.process(mic[0], nil, nil, 100, -65)
	if !pcmSliceEqual(got, want) {
		t.Fatalf("malformed AEC output was not replaced by the raw capture")
	}
	if s := chain.statsSnapshot(); s.EchoFrames != 0 || s.EchoErrorFrames != 1 {
		t.Fatalf("malformed AEC output stats: EchoFrames=%d EchoErrorFrames=%d", s.EchoFrames, s.EchoErrorFrames)
	}
}

func TestMicChainSuppliesZeroReferenceWhenNoneAvailable(t *testing.T) {
	stub := &stubEchoer{gain: 1}
	chain := newMicChain()
	raw := micTone(5000, 1000, 0, audioOutFrameSamples)
	out := chain.process(raw, nil, stub, 100, -65)
	if len(out) != audioOutFrameSamples {
		t.Fatalf("output length = %d, want %d", len(out), audioOutFrameSamples)
	}
	if stub.calls != 1 || len(stub.lastPlayed) != audioOutFrameSamples || !pcmAllZero(stub.lastPlayed) {
		t.Fatalf("nil reference was not replaced by %d zero samples (calls=%d, len=%d)", audioOutFrameSamples, stub.calls, len(stub.lastPlayed))
	}
	if stats := chain.statsSnapshot(); stats.EchoFrames != 1 || stats.EchoErrorFrames != 0 {
		t.Fatalf("zero-reference frame stats: %+v", stats)
	}
}

// TestMicChainWithRealEchoProcessor exercises the production echoProcessor
// through the mic chain with a deterministic synthetic echo (played tone ->
// 3-frame delay + early reflection -> microphone) plus near-end speech. It
// proves the real AEC/NS implementation is wired correctly and that the
// processed transmit path is quieter than the raw capture. The detailed ERLE
// numbers are owned by audio_echo_test.go; this test only asserts the
// integration moves in the right direction.
func TestMicChainWithRealEchoProcessorReducesSyntheticEcho(t *testing.T) {
	proc, err := newEchoProcessor()
	if err != nil {
		t.Skipf("echo processor unavailable in this environment: %v", err)
	}
	defer proc.Close()

	const frames = 150
	played := make([][]int16, frames)
	mic := make([][]int16, frames)
	for i := 0; i < frames; i++ {
		played[i] = micTone(6000, 440, i*audioOutFrameSamples, audioOutFrameSamples)
		near := micTone(1000, 300, i*audioOutFrameSamples, audioOutFrameSamples)
		mic[i] = make([]int16, audioOutFrameSamples)
		for j := range mic[i] {
			v := float64(near[j])
			if i >= 3 {
				v += 0.5 * float64(played[i-3][j])
			}
			if i >= 7 {
				v += 0.2 * float64(played[i-7][j])
			}
			mic[i][j] = int16(max(-32768, min(32767, int(math.Round(v)))))
		}
	}
	withEcho := newMicChain()
	plain := newMicChain()
	processed := make([][]int16, frames)
	raw := make([][]int16, frames)
	for i := 0; i < frames; i++ {
		processed[i] = append([]int16(nil), withEcho.process(mic[i], played[i], proc, 100, -65)...)
		raw[i] = append([]int16(nil), plain.process(mic[i], nil, nil, 100, -65)...)
		if len(processed[i]) != audioOutFrameSamples {
			t.Fatalf("frame %d: real echo processor produced %d samples, want %d", i, len(processed[i]), audioOutFrameSamples)
		}
	}
	stats := withEcho.statsSnapshot()
	if stats.EchoFrames != frames || stats.EchoErrorFrames != 0 {
		t.Fatalf("real echo processor wiring: EchoFrames=%d EchoErrorFrames=%d, want %d/0", stats.EchoFrames, stats.EchoErrorFrames, frames)
	}
	if stats.HardClip != 0 {
		t.Fatalf("hard clips = %d, want 0", stats.HardClip)
	}
	// Let the adaptive filter converge before measuring the last second.
	processedRMS := rmsPCM(processed[100:]...)
	plainRMS := rmsPCM(raw[100:]...)
	micRMS := rmsPCM(mic[100:]...)
	reduction := dbRatio(processedRMS, micRMS)
	t.Logf("synthetic echo: mic RMS=%.5f, raw-path RMS=%.5f, processed RMS=%.5f, reduction vs mic=%.2f dB, vs raw path=%.2f dB",
		micRMS, plainRMS, processedRMS, reduction, dbRatio(processedRMS, plainRMS))
	if processedRMS >= plainRMS {
		t.Fatalf("processed RMS %.5f is not below the raw-path RMS %.5f; echo path is not reducing echo", processedRMS, plainRMS)
	}
	if reduction > -8 {
		t.Fatalf("echo reduction vs microphone = %.2f dB, want at least 8 dB with the real AEC", reduction)
	}
}

// --- Ear monitor path stays raw ---

func TestMonitorFrameKeepsRawThirdGain(t *testing.T) {
	raw := []int16{30000, -30000, 32767, -32768, 1, -1, 2, -2, 0, 2400}
	dst := make([]int16, len(raw))
	got := monitorFrame(dst, raw)
	for i, v := range raw {
		if want := v / 3; got[i] != want {
			t.Fatalf("monitor sample %d = %d, want raw/3 = %d", i, got[i], want)
		}
	}
	// A loud raw frame is not limited, compressed, high-passed or gated: its
	// monitor level is simply one third of the capture (old behaviour).
	loud := sineFrame(30000)
	mon := monitorFrame(make([]int16, audioOutFrameSamples), loud)
	if peak := peakPCM(mon); peak != 10000 {
		t.Fatalf("monitor loud peak = %d, want 10000 (raw 30000 / 3)", peak)
	}
	short := monitorFrame(make([]int16, 4), loud)
	if len(short) != 4 {
		t.Fatalf("monitorFrame with short dst returned %d samples, want 4", len(short))
	}
}

// TestMonitorRecordPathBypassesMicChain drives the real record() loop in
// --simulate mode (no audio device, no AEC) and proves that the monitor branch
// enqueues raw/3 audio even when the transmit path would amplify and gate it.
func TestMonitorRecordPathBypassesMicChain(t *testing.T) {
	n := &nativeCall{test: true}
	n.gain.Store(400)    // transmit path would apply 4x pre-gain
	n.threshold.Store(0) // transmit path gate would close on a -22.7 dBFS tone
	n.mix = newTestMix()
	n.mix.n = n
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- n.record(ctx, nil, true) }()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if ready, _ := n.mix.bufferState(); ready {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			<-done
			t.Fatalf("monitor record produced no audio in simulate mode")
		}
		time.Sleep(2 * time.Millisecond)
	}
	var out [audioOutFrameSamples]int16
	if !n.mix.takeFramePCM(&out) {
		cancel()
		<-done
		t.Fatalf("monitor frame was not consumable")
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("monitor record returned %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("monitor record did not stop after cancel")
	}
	// The simulate tone peaks at 2400 PCM; the monitor path is raw/3 -> 800.
	if peak := peakPCM(out[:]); peak != 800 {
		t.Fatalf("monitor output peak = %d, want 800 (raw 2400/3); mic chain would have amplified/gated it", peak)
	}
	stats := n.mix.busStats()
	if stats.LimitedSamples != 0 || stats.HardClip != 0 {
		t.Fatalf("monitor output hit the limiter: limited=%d hardClip=%d", stats.LimitedSamples, stats.HardClip)
	}
	n.mix.Lock()
	left := len(n.mix.sources)
	n.mix.Unlock()
	if left != 0 {
		t.Fatalf("monitor source was not dropped after record stopped: %d remain", left)
	}
}

func pcmSliceEqual(a, b []int16) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// TestAGCFullTransmitChainSpeechAndNoise feeds the same synthetic quiet speech
// and noise-only signals through the real AEC/NS processor (AGC on/off) and the
// full mic transmit chain (high-pass, pre-gain 100%, compressor, limiter, gate).
// It complements TestEchoProcessorAGCDefaultOff with the user-facing level after
// the whole chain and quantifies the noise-floor tradeoff that keeps AGC opt-in.
func TestAGCFullTransmitChainSpeechAndNoise(t *testing.T) {
	const frames = 150 // 3 s
	total := frames * echoTestFrame
	voice := echoTestVoice(31, 180, 80, 0.015, total) // quiet talker, about -37 dBFS
	rng := rand.New(rand.NewSource(4321))
	mixed := make([]float64, total)
	noiseOnly := make([]float64, total)
	for i := range mixed {
		n := 0.002 * rng.NormFloat64()
		mixed[i] = voice[i] + n
		noiseOnly[i] = n
	}

	run := func(name string, agc bool, sig []float64, gateDB float64) (out []float64, agcGain float32, peak int) {
		chain := newMicChain()
		p, err := newEchoProcessorWithAGC(agc)
		if err != nil {
			t.Fatalf("%s: newEchoProcessorWithAGC(%v): %v", name, agc, err)
		}
		defer p.Close()
		played := make([]int16, audioOutFrameSamples)
		pcm := echoTestQuantize(sig)
		out = make([]float64, 0, total)
		for k := 0; k < frames; k++ {
			frame := chain.process(pcm[k*echoTestFrame:(k+1)*echoTestFrame], played, p, 100, gateDB)
			for _, v := range frame {
				if v < 0 {
					if int(-v) > peak {
						peak = int(-v)
					}
				} else if int(v) > peak {
					peak = int(v)
				}
				out = append(out, float64(v))
			}
		}
		return out, p.pre.AGCGain(), peak
	}

	offSpeech, _, peakOffSpeech := run("speech-off", false, mixed, -48)
	onSpeech, gainOn, peakOnSpeech := run("speech-on", true, mixed, -48)
	offNoise, _, peakOffNoise := run("noise-off", false, noiseOnly, -65)
	onNoise, gainNoise, peakOnNoise := run("noise-on", true, noiseOnly, -65)

	offSpeechLate := echoTestRMS(offSpeech, 120*echoTestFrame, 140*echoTestFrame)
	onSpeechEarly := echoTestRMS(onSpeech, 20*echoTestFrame, 40*echoTestFrame)
	onSpeechLate := echoTestRMS(onSpeech, 120*echoTestFrame, 140*echoTestFrame)
	offNoiseLate := echoTestRMS(offNoise, 120*echoTestFrame, 140*echoTestFrame)
	onNoiseLate := echoTestRMS(onNoise, 120*echoTestFrame, 140*echoTestFrame)

	speechVsOffDB := 20 * math.Log10(onSpeechLate/offSpeechLate)
	speechOwnBoostDB := 20 * math.Log10(onSpeechLate/onSpeechEarly)
	noiseVsOffDB := 20 * math.Log10(onNoiseLate/offNoiseLate)
	t.Logf("full-chain AGC off: speech late RMS %.2f, peak %d; AGC on: speech late RMS %.2f, peak %d, gain %.2f dB",
		offSpeechLate, peakOffSpeech, onSpeechLate, peakOnSpeech, gainOn)
	t.Logf("full-chain AGC on vs off: speech late %+.2f dB (own early->late %+.2f dB); noise-only late %+.2f dB (gain %.2f dB, peaks off/on %d/%d)",
		speechVsOffDB, speechOwnBoostDB, noiseVsOffDB, gainNoise, peakOffNoise, peakOnNoise)

	if gainOn < 5 {
		t.Fatalf("full-chain AGC on gain = %.2f dB after 3 s, want >= 5 dB", gainOn)
	}
	if speechVsOffDB < 2 {
		t.Fatalf("full-chain AGC did not raise quiet speech enough: %+.2f dB vs off, want >= +2 dB", speechVsOffDB)
	}
	if speechOwnBoostDB < 1 {
		t.Fatalf("full-chain AGC speech late level is only %+.2f dB above its early level, want >= +1 dB", speechOwnBoostDB)
	}
	if noiseVsOffDB < 0.5 {
		t.Fatalf("full-chain AGC should expose its noise-floor cost: noise-only late %+.2f dB vs off, want >= +0.5 dB", noiseVsOffDB)
	}
	if peakOnSpeech >= 32767 || peakOnNoise >= 32767 {
		t.Fatalf("AGC pushed the full chain to full-scale clipping: speech peak %d, noise peak %d", peakOnSpeech, peakOnNoise)
	}
}
