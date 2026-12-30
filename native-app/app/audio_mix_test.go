//go:build windows && soundnative

package main

import (
	"fmt"
	"math"
	"testing"
	"time"
)

func newTestMix() *audioMix {
	return &audioMix{
		sources: make(map[*audioSource]bool),
		n:       &nativeCall{},
	}
}

func TestAudioMixWaitsForCompleteOutputFrame(t *testing.T) {
	m := newTestMix()
	src := &audioSource{id: "voice"}
	first := make([]int16, 480)
	second := make([]int16, 480)
	for i := 0; i < 480; i++ {
		first[i] = int16(i + 1)
		second[i] = int16(1000 + i)
	}
	m.enqueue(src, first)
	var out [audioOutFrameSamples]int16
	if m.takeFramePCM(&out) {
		t.Fatalf("a half frame must not be consumed into a zero-filled output block")
	}
	if len(src.pcm) != 480 {
		t.Fatalf("half frame was modified: len = %d, want 480", len(src.pcm))
	}
	m.enqueue(src, second)
	if !m.takeFramePCM(&out) {
		t.Fatalf("two 10 ms frames should form one complete output frame")
	}
	if out[0] != 1 || out[479] != 480 || out[480] != 1000 || out[959] != 1479 {
		t.Fatalf("10 ms frames were not joined in order: first=%d last-of-first=%d first-of-second=%d last=%d",
			out[0], out[479], out[480], out[959])
	}
	if len(src.pcm) != 0 {
		t.Fatalf("leftover samples after full frame: %d", len(src.pcm))
	}
	if m.takeFramePCM(&out) {
		t.Fatalf("no data should remain for a second frame")
	}
}

func TestAudioMixMixesFullFramesAndKeepsPartialSources(t *testing.T) {
	m := newTestMix()
	m.n.peerVolume = map[string]int{"b": 50}
	a := &audioSource{id: "a"}
	b := &audioSource{id: "b"}
	c := &audioSource{id: "c"}
	m.enqueue(a, makeFrameWith(100))
	m.enqueue(b, makeFrameWith(200))
	m.enqueue(c, make([]int16, 480))

	var out [audioOutFrameSamples]int16
	if !m.takeFramePCM(&out) {
		t.Fatalf("expected a mixed frame")
	}
	for i, got := range out {
		if want := int16(100 + 200*50/100); got != want {
			t.Fatalf("sample %d = %d, want %d (peer volume 50%% applied to b)", i, got, want)
		}
	}
	if len(a.pcm) != 0 || len(b.pcm) != 0 {
		t.Fatalf("full frames were not consumed: a=%d b=%d", len(a.pcm), len(b.pcm))
	}
	if len(c.pcm) != 480 {
		t.Fatalf("partial source was consumed or dropped: len = %d, want 480", len(c.pcm))
	}
	if m.takeFramePCM(&out) {
		t.Fatalf("partial source alone must not produce an output frame")
	}
}

func makeFrameWith(v int16) []int16 {
	f := make([]int16, audioOutFrameSamples)
	for i := range f {
		f[i] = v
	}
	return f
}

// sineFrame builds one 20 ms frame of a 500 Hz sine (10 whole cycles at 48 kHz)
// with the requested peak amplitude in PCM16 units.
func sineFrame(amp float64) []int16 {
	f := make([]int16, audioOutFrameSamples)
	for i := range f {
		f[i] = int16(math.Round(math.Sin(float64(i)*2*math.Pi/96) * amp))
	}
	return f
}

func TestAudioMixRespectsMuteExceptMonitor(t *testing.T) {
	m := newTestMix()
	m.n.mutedSink.Store(true)
	voice := &audioSource{id: "voice"}
	m.enqueue(voice, makeFrameWith(300))
	if len(voice.pcm) != 0 {
		t.Fatalf("muted sink accepted remote voice data")
	}
	monitor := &audioSource{monitor: true}
	m.enqueue(monitor, makeFrameWith(400))
	var out [audioOutFrameSamples]int16
	if !m.takeFramePCM(&out) {
		t.Fatalf("monitor audio should still play while the room sink is muted")
	}
	if out[0] != 400 {
		t.Fatalf("monitor sample = %d, want 400", out[0])
	}

	// Data buffered before mute must be cleared instead of played after unmute.
	m.n.mutedSink.Store(false)
	m.enqueue(voice, makeFrameWith(500))
	m.n.mutedSink.Store(true)
	if m.takeFramePCM(&out) {
		t.Fatalf("pre-mute buffered audio leaked through after muting")
	}
	m.n.mutedSink.Store(false)
	if m.takeFramePCM(&out) {
		t.Fatalf("cleared audio was replayed after unmute")
	}
}

func TestAudioMixEnqueueTrimsRunawayBacklog(t *testing.T) {
	m := newTestMix()
	src := &audioSource{id: "voice"}
	for i := 0; i < 10; i++ {
		m.enqueue(src, makeFrameWith(int16(i+1)))
	}
	// The enqueue path keeps at most about 140 ms plus the incoming chunk, and
	// after trimming only the newest two frames remain before the new one.
	if len(src.pcm) > 6720+audioOutFrameSamples {
		t.Fatalf("runaway backlog was not bounded: %d samples", len(src.pcm))
	}
}

func TestWaveBufferRingCoversAllDeviceSlots(t *testing.T) {
	seen := make(map[int]bool, waveBufferCount)
	i := 0
	for n := 0; n < waveBufferCount; n++ {
		if seen[i] {
			t.Fatalf("buffer ring revisited slot %d after %d steps", i, n)
		}
		seen[i] = true
		i = nextWaveBuffer(i)
	}
	if i != 0 {
		t.Fatalf("buffer ring returned to %d after %d steps, want 0", i, waveBufferCount)
	}
	if len(seen) != waveBufferCount {
		t.Fatalf("buffer ring covered %d of %d slots", len(seen), waveBufferCount)
	}
}

func TestAudioMixBufferStateNeedsPrebuffer(t *testing.T) {
	m := newTestMix()
	src := &audioSource{id: "voice"}
	if ready, primed := m.bufferState(); ready || primed {
		t.Fatalf("empty mix reported ready=%v primed=%v", ready, primed)
	}
	m.enqueue(src, make([]int16, audioOutFrameSamples))
	if ready, primed := m.bufferState(); !ready || primed {
		t.Fatalf("one 20 ms frame: ready=%v primed=%v, want true/false", ready, primed)
	}
	m.enqueue(src, make([]int16, audioOutFrameSamples))
	if ready, primed := m.bufferState(); !ready || !primed {
		t.Fatalf("two 20 ms frames: ready=%v primed=%v, want true/true", ready, primed)
	}
	m.n.mutedSink.Store(true)
	if ready, primed := m.bufferState(); ready || primed {
		t.Fatalf("muted remote source still reported ready=%v primed=%v", ready, primed)
	}
	monitor := &audioSource{monitor: true}
	m.enqueue(monitor, make([]int16, wavePrebufferSamples))
	if ready, primed := m.bufferState(); !ready || !primed {
		t.Fatalf("monitor audio during mute: ready=%v primed=%v, want true/true", ready, primed)
	}
}

func TestPlayoutGovernorPrimesAndRecoversFromEmptyQueue(t *testing.T) {
	g := newPlayoutGovernor()
	if !g.update(false, false, 0) {
		t.Fatalf("empty startup must wait for audio")
	}
	if !g.update(true, false, 0) {
		t.Fatalf("startup with only one frame must wait for prebuffer")
	}
	if g.update(true, true, 0) {
		t.Fatalf("startup with prebuffer should begin playback")
	}
	if g.update(true, false, 1) {
		t.Fatalf("healthy playback with an in-flight block must not wait for prebuffer")
	}
	if g.update(false, false, 1) {
		t.Fatalf("a still-playing block must not trigger prebuffer wait")
	}
	for i := 1; i < playoutUnderrunTicks; i++ {
		if g.update(false, false, 0) {
			t.Fatalf("prebuffer wait triggered after only %d empty ticks", i)
		}
	}
	if !g.update(false, false, 0) {
		t.Fatalf("empty queue with no data must require prebuffer after %d ticks", playoutUnderrunTicks)
	}
	if !g.update(true, false, 0) {
		t.Fatalf("recovery with one frame must still wait for prebuffer")
	}

	g.reset()
	if !g.update(false, false, 0) {
		t.Fatalf("reset must require prebuffer")
	}
	if g.update(true, true, 0) {
		t.Fatalf("reset followed by prebuffer should resume")
	}
}

func TestDeviceQueuedCountsInFlightBlocks(t *testing.T) {
	var d device
	d.heads[0].flags = 0x10
	d.heads[3].flags = 0x10 | 0x2
	d.heads[4].flags = 0x2 | 0x1
	if n := d.queued(); n != 2 {
		t.Fatalf("queued() = %d, want 2 in-flight blocks", n)
	}
}

func TestPlayoutGovernorStartsSingleFrameAfterTimeout(t *testing.T) {
	g := newPlayoutGovernor()
	for i := 1; i < primeTimeoutTicks; i++ {
		if !g.update(true, false, 0) {
			t.Fatalf("single frame started before prime timeout at tick %d", i)
		}
	}
	if g.update(true, false, 0) {
		t.Fatalf("single isolated frame was still held after %d ticks", primeTimeoutTicks)
	}
	g.reset()
	if !g.update(false, false, 0) {
		t.Fatalf("reset must require prebuffer")
	}
	if g.update(true, true, 0) {
		t.Fatalf("prebuffer must satisfy prime wait before timeout")
	}
}

// --- Master bus soft limiter and float mixing ---

// masterLimitValue drops the "limited" flag for curve assertions.
func masterLimitValue(x float64) float64 {
	y, _ := masterSoftLimit(x)
	return y
}

func TestMasterSoftLimiterCurveAndContinuity(t *testing.T) {
	// Transparent at and below -6 dBFS (0.5), positive and negative.
	for _, x := range []float64{0, 0.01, 0.1, 0.25, 0.4999, 0.5, -0.01, -0.25, -0.5} {
		y, limited := masterSoftLimit(x)
		if y != x || limited {
			t.Fatalf("masterSoftLimit(%v) = %v, limited=%v; want unchanged and not limited", x, y, limited)
		}
	}
	// Just above the knee the curve is the documented C1 tanh shape.
	const span = masterLimitCeiling - masterLimitThreshold
	for _, x := range []float64{0.5001, 0.6, 0.75, 1.0, 2.0, 7.3} {
		y, limited := masterSoftLimit(x)
		want := masterLimitThreshold + span*math.Tanh((x-masterLimitThreshold)/span)
		if !limited || math.Abs(y-want) > 1e-12 {
			t.Fatalf("masterSoftLimit(%v) = %v (limited=%v), want %v", x, y, limited, want)
		}
		if y <= masterLimitThreshold || y >= masterLimitCeiling {
			t.Fatalf("masterSoftLimit(%v) = %v, want inside (0.5, 0.98)", x, y)
		}
		if y >= x {
			t.Fatalf("masterSoftLimit(%v) = %v, knee must reduce the sample", x, y)
		}
	}
	// C1 continuity at the knee: the numeric slope from both sides is 1.
	const eps = 1e-6
	left := (masterLimitValue(masterLimitThreshold) - masterLimitValue(masterLimitThreshold-eps)) / eps
	right := (masterLimitValue(masterLimitThreshold+eps) - masterLimitValue(masterLimitThreshold)) / eps
	if math.Abs(left-1) > 1e-9 {
		t.Fatalf("left slope at knee = %v, want 1", left)
	}
	if math.Abs(right-1) > 1e-4 {
		t.Fatalf("right slope at knee = %v, want 1 (C1 continuity)", right)
	}
	// Monotonic and asymptotic to the 0.98 ceiling, for both signs.
	prev := masterLimitThreshold
	for x := 0.51; x < 20; x += 0.01 {
		y, _ := masterSoftLimit(x)
		if y < prev {
			t.Fatalf("master limiter is not monotonic at x=%v: %v < %v", x, y, prev)
		}
		prev = y
	}
	high, _ := masterSoftLimit(1e6)
	if high != masterLimitCeiling {
		t.Fatalf("masterSoftLimit(1e6) = %v, want asymptotic ceiling %v", high, masterLimitCeiling)
	}
	neg, _ := masterSoftLimit(-1e6)
	if neg != -masterLimitCeiling {
		t.Fatalf("masterSoftLimit(-1e6) = %v, want %v", neg, -masterLimitCeiling)
	}
	ys, _ := masterSoftLimit(0.75)
	yn, _ := masterSoftLimit(-0.75)
	if ys != -yn {
		t.Fatalf("master limiter is not odd: y(0.75)=%v y(-0.75)=%v", ys, yn)
	}
}

func TestAudioMixTakeFrameFloatMixesInFloatAndClampsVolume(t *testing.T) {
	m := newTestMix()
	// 0% silences a member, 50% halves it, 200% doubles it, and out-of-range
	// values clamp to 0..200% just like the UI does. Monitors ignore the map.
	m.n.peerVolume = map[string]int{"a": 0, "b": 50, "c": 200, "d": 500, "e": -10}
	for _, id := range []string{"a", "b", "c", "d", "e"} {
		m.enqueue(&audioSource{id: id}, makeFrameWith(1000))
	}
	m.enqueue(&audioSource{id: "c", monitor: true}, makeFrameWith(300))

	var sum [audioOutFrameSamples]float32
	sum[0] = 5 // takeFrameFloat must clear the caller's buffer first
	if !m.takeFrameFloat(&sum) {
		t.Fatalf("expected a mixed float frame")
	}
	// a: 0, b: 500, c: 2000, d: 2000 (clamped), e: 0, monitor: 300.
	want := float32(0+500+2000+2000+0+300) / 32768
	for i, got := range sum {
		if got != want {
			t.Fatalf("float mix sample %d = %v, want %v", i, got, want)
		}
	}

	// The same mix rendered to PCM: the sum (0.1465) is below the knee, so it
	// round-trips exactly and no limiter sample is counted.
	m2 := newTestMix()
	m2.n.peerVolume = map[string]int{"b": 50}
	m2.enqueue(&audioSource{id: "a"}, makeFrameWith(100))
	m2.enqueue(&audioSource{id: "b"}, makeFrameWith(200))
	var out [audioOutFrameSamples]int16
	if !m2.takeFramePCM(&out) {
		t.Fatalf("expected a mixed PCM frame")
	}
	if out[0] != 200 {
		t.Fatalf("PCM mix = %d, want 200", out[0])
	}
	if stats := m2.busStats(); stats.LimitedSamples != 0 || stats.HardClip != 0 {
		t.Fatalf("transparent mix reported limited=%d hardClip=%d", stats.LimitedSamples, stats.HardClip)
	}
}

func TestAudioMixSingleNormalSourceIsTransparent(t *testing.T) {
	m := newTestMix()
	src := &audioSource{id: "voice"}
	in := sineFrame(8000) // 0.244 full scale: well below the 0.5 knee
	m.enqueue(src, in)
	var out [audioOutFrameSamples]int16
	if !m.takeFramePCM(&out) {
		t.Fatalf("expected an output frame")
	}
	for i, v := range in {
		if out[i] != v {
			t.Fatalf("sample %d changed in the transparent region: got %d want %d", i, out[i], v)
		}
	}
	stats := m.busStats()
	if stats.Frames != 1 || stats.Samples != audioOutFrameSamples {
		t.Fatalf("frames=%d samples=%d, want 1/%d", stats.Frames, stats.Samples, audioOutFrameSamples)
	}
	if stats.LimitedSamples != 0 || stats.HardClip != 0 {
		t.Fatalf("normal single source: limited=%d hardClip=%d, want 0/0", stats.LimitedSamples, stats.HardClip)
	}
	if want := 8000.0 / 32768; math.Abs(stats.Peak-want) > 1e-12 {
		t.Fatalf("Peak = %v, want %v", stats.Peak, want)
	}
	if want := 8000.0 / 32768 / math.Sqrt2; math.Abs(stats.RMS-want) > 1e-4 {
		t.Fatalf("RMS = %v, want ~%v", stats.RMS, want)
	}
	if want := 20 * math.Log10(8000.0/32768); math.Abs(stats.PeakDBFS()-want) > 1e-9 {
		t.Fatalf("PeakDBFS = %v, want %v", stats.PeakDBFS(), want)
	}
	if math.Abs(stats.RMSDBFS()-20*math.Log10(stats.RMS)) > 1e-9 {
		t.Fatalf("RMSDBFS = %v disagrees with RMS %v", stats.RMSDBFS(), stats.RMS)
	}
}

// TestPCM16FloatRoundTripAndConversion pins the PCM16 -> float32 -> PCM16
// conversion the mixer relies on: every sample in the transparent ±0.5 range
// round-trips exactly, and the unit conversion rounds to nearest while only the
// defensive invariant (never reached after the limiter) reports hard clipping.
func TestPCM16FloatRoundTripAndConversion(t *testing.T) {
	for v := -16384; v <= 16384; v++ {
		x := float64(int16(v)) / 32768
		y, limited := masterSoftLimit(x)
		if limited || y != x {
			t.Fatalf("transparent sample %d changed: float %v -> %v (limited=%v)", v, x, y, limited)
		}
		pcm, clipped := pcm16FromUnit(y)
		if clipped || int(pcm) != v {
			t.Fatalf("sample %d round-trip = %d (clipped=%v), want %d", v, pcm, clipped, v)
		}
		// The float32 summing path must be lossless for single-source PCM16
		// input at 100% as well.
		f32 := float32(v) / 32768
		if float64(f32)*32768 != float64(v) {
			t.Fatalf("float32 round-trip changed %d to %v", v, float64(f32)*32768)
		}
	}
	cases := []struct {
		in    float64
		want  int16
		clamp bool
	}{
		{0, 0, false},
		{0.5, 16384, false},
		{-0.5, -16384, false},
		{1.0 / 32768, 1, false},
		{-1.0 / 32768, -1, false},
		{0.980011, 32113, false}, // master ceiling after PCM rounding
		{-0.980011, -32113, false},
		{0.9, 29491, false},     // mic ceiling after PCM rounding
		{1.0, 32767, true},      // only this defensive invariant can clamp
		{-1.0001, -32768, true}, // positive and negative rails
		{4.0, 32767, true},      // well past full scale
	}
	for _, tc := range cases {
		got, clamped := pcm16FromUnit(tc.in)
		if got != tc.want || clamped != tc.clamp {
			t.Fatalf("pcm16FromUnit(%v) = (%d, clamp=%v), want (%d, clamp=%v)", tc.in, got, clamped, tc.want, tc.clamp)
		}
	}
	// The largest possible limiter outputs convert without hitting the rails.
	maxBus, _ := masterSoftLimit(1e6)
	if pcm, clamped := pcm16FromUnit(maxBus); clamped || pcm != 32113 {
		t.Fatalf("master ceiling converts to (%d, clamp=%v), want (32113, false)", pcm, clamped)
	}
	maxMic, _ := micSoftLimit(1e6)
	if pcm, clamped := pcm16FromUnit(maxMic); clamped || pcm != 29491 {
		t.Fatalf("mic ceiling converts to (%d, clamp=%v), want (29491, false)", pcm, clamped)
	}
}

func TestAudioMixQuietAndHotSourcesNeverHardClip(t *testing.T) {
	cases := []struct {
		name    string
		sources int
		amp     float64
		volume  int
	}{
		{name: "two sources at 200%", sources: 2, amp: 24000, volume: 200},
		{name: "two sources at 100%", sources: 2, amp: 30000, volume: 100},
		{name: "eight sources at 200%", sources: 8, amp: 30000, volume: 200},
		{name: "eight sources at 100%", sources: 8, amp: 30000, volume: 100},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m := newTestMix()
			m.n.peerVolume = map[string]int{}
			for i := 0; i < tc.sources; i++ {
				id := fmt.Sprintf("member-%d", i)
				m.n.peerVolume[id] = tc.volume
				m.enqueue(&audioSource{id: id}, sineFrame(tc.amp))
			}
			var out [audioOutFrameSamples]int16
			if !m.takeFramePCM(&out) {
				t.Fatalf("expected a mixed frame")
			}
			stats := m.busStats()
			if stats.HardClip != 0 {
				t.Fatalf("hard clips = %d, want 0 (soft limiter must prevent int16 rails)", stats.HardClip)
			}
			if stats.Peak >= 0.99 {
				t.Fatalf("final peak = %v, want < 0.99", stats.Peak)
			}
			if stats.MixPeak <= masterLimitThreshold {
				t.Fatalf("test signal did not exceed the knee: MixPeak = %v", stats.MixPeak)
			}
			if stats.LimitedSamples == 0 {
				t.Fatalf("hot mix never engaged the soft limiter (MixPeak=%v)", stats.MixPeak)
			}
			// No output sample may sit on an int16 rail (the old clamp16 path
			// would have pinned these to +32767/-32768 or wrapped).
			rail := 0
			var peak, sumSq float64
			for _, v := range out {
				if v == 32767 || v == -32768 {
					rail++
				}
				a := math.Abs(float64(v)) / 32768
				if a > peak {
					peak = a
				}
				sumSq += a * a
			}
			if rail != 0 {
				t.Fatalf("%d samples sit on the int16 rails; hard clamp path is back", rail)
			}
			if math.Abs(peak-stats.Peak) > 1e-12 {
				t.Fatalf("stats.Peak = %v, measured peak = %v", stats.Peak, peak)
			}
			rms := math.Sqrt(sumSq / audioOutFrameSamples)
			if math.Abs(rms-stats.RMS) > 1e-12 {
				t.Fatalf("stats.RMS = %v, measured RMS = %v", stats.RMS, rms)
			}
			if stats.RMS < 0.5 {
				t.Fatalf("limited mix RMS = %v (-%.1f dBFS), want audible (> 0.5 linear)", stats.RMS, -stats.RMSDBFS())
			}
		})
	}
}

func TestAudioMixEightLoudSourcesAt200PercentStayUnderCeiling(t *testing.T) {
	m := newTestMix()
	m.n.peerVolume = map[string]int{}
	const amp = 30000.0
	for i := 0; i < 8; i++ {
		id := fmt.Sprintf("p%d", i)
		m.n.peerVolume[id] = 200
		m.enqueue(&audioSource{id: id}, sineFrame(amp))
	}
	var out [audioOutFrameSamples]int16
	if !m.takeFramePCM(&out) {
		t.Fatalf("expected an output frame")
	}
	stats := m.busStats()
	wantMixPeak := 8 * amp * 2 / 32768
	if math.Abs(stats.MixPeak-wantMixPeak) > 1e-9 {
		t.Fatalf("MixPeak = %v, want %v (8 x 200%% x %v)", stats.MixPeak, wantMixPeak, amp)
	}
	if stats.Peak >= 0.99 {
		t.Fatalf("8 sources at 200%%: final peak = %v, want < 0.99", stats.Peak)
	}
	if stats.Peak < 0.96 {
		t.Fatalf("8 sources at 200%%: final peak = %v, expected close to the 0.98 ceiling", stats.Peak)
	}
	if stats.RMS < 0.5 {
		t.Fatalf("8 sources at 200%%: RMS = %v, want audible output", stats.RMS)
	}
	if stats.RMS > 0.99 {
		t.Fatalf("8 sources at 200%%: RMS = %v exceeds ceiling", stats.RMS)
	}
	if stats.HardClip != 0 {
		t.Fatalf("8 sources at 200%%: hard clips = %d, want 0", stats.HardClip)
	}
	if stats.Frames != 1 || stats.Samples != audioOutFrameSamples {
		t.Fatalf("frames=%d samples=%d, want 1/%d", stats.Frames, stats.Samples, audioOutFrameSamples)
	}
	if stats.LimitedSamples < 900 {
		t.Fatalf("8 sources at 200%%: only %d limited samples, expected nearly every sample to engage the knee", stats.LimitedSamples)
	}
	maxPCM := int(math.Round(masterLimitCeiling * 32768))
	saturated := 0
	for i, v := range out {
		if int(v) > maxPCM || int(v) < -maxPCM {
			t.Fatalf("sample %d = %d outside the soft ceiling ±%d", i, v, maxPCM)
		}
		if int(v) == maxPCM || int(v) == -maxPCM {
			saturated++
		}
	}
	if saturated < 800 {
		t.Fatalf("only %d samples reached the soft ceiling, expected the limiter to hold the mix near 0.98", saturated)
	}
}

func TestAudioMixBusStatisticsAccumulateAcrossFrames(t *testing.T) {
	m := newTestMix()
	src := &audioSource{id: "voice"}
	m.n.peerVolume = map[string]int{"voice": 100}
	quiet := sineFrame(8000) // transparent
	hot := sineFrame(20000)  // 0.610 -> limited even at 100%

	m.enqueue(src, quiet)
	var out1, out2, out3 [audioOutFrameSamples]int16
	if !m.takeFramePCM(&out1) {
		t.Fatalf("frame 1 missing")
	}
	m.n.peerVolume["voice"] = 200
	m.enqueue(src, quiet) // 2 x 8000 = 16000 = 0.488: still transparent
	if !m.takeFramePCM(&out2) {
		t.Fatalf("frame 2 missing")
	}
	for i := range quiet {
		if out2[i] != int16(2*int(quiet[i])) {
			t.Fatalf("frame 2 sample %d = %d, want double of %d", i, out2[i], quiet[i])
		}
	}
	m.n.peerVolume["voice"] = 100
	m.enqueue(src, hot)
	if !m.takeFramePCM(&out3) {
		t.Fatalf("frame 3 missing")
	}

	stats := m.busStats()
	if stats.Frames != 3 || stats.Samples != 3*audioOutFrameSamples {
		t.Fatalf("frames=%d samples=%d, want 3/%d", stats.Frames, stats.Samples, 3*audioOutFrameSamples)
	}
	wantLimited := uint64(0)
	for _, v := range hot {
		if math.Abs(float64(v))/32768 > masterLimitThreshold {
			wantLimited++
		}
	}
	if wantLimited == 0 || wantLimited >= audioOutFrameSamples {
		t.Fatalf("test assumption broken: hot frame has %d samples above the knee", wantLimited)
	}
	if stats.LimitedSamples != wantLimited {
		t.Fatalf("limited samples = %d, want exactly the hot-frame samples above the knee (%d)", stats.LimitedSamples, wantLimited)
	}
	if stats.HardClip != 0 {
		t.Fatalf("hard clips = %d, want 0", stats.HardClip)
	}
	if want := 20000.0 / 32768; math.Abs(stats.MixPeak-want) > 1e-12 {
		t.Fatalf("MixPeak = %v, want %v", stats.MixPeak, want)
	}
	var peak, sumSq float64
	for _, frame := range [][audioOutFrameSamples]int16{out1, out2, out3} {
		for _, v := range frame {
			a := math.Abs(float64(v)) / 32768
			if a > peak {
				peak = a
			}
			sumSq += a * a
		}
	}
	if math.Abs(stats.Peak-peak) > 1e-12 {
		t.Fatalf("Peak = %v, measured %v", stats.Peak, peak)
	}
	if want := math.Sqrt(sumSq / float64(stats.Samples)); math.Abs(stats.RMS-want) > 1e-12 {
		t.Fatalf("RMS = %v, measured %v", stats.RMS, want)
	}
	// A snapshot is a copy: mutating it cannot corrupt the mix.
	stats.Frames = 999
	if got := m.busStats().Frames; got != 3 {
		t.Fatalf("busStats snapshot aliased internal state: frames = %d", got)
	}
}

func TestAudioMixTakeFramePCMDoesNotCountEmptyFrames(t *testing.T) {
	m := newTestMix()
	var out [audioOutFrameSamples]int16
	if m.takeFramePCM(&out) {
		t.Fatalf("empty mix produced a frame")
	}
	if stats := m.busStats(); stats.Frames != 0 || stats.Samples != 0 || stats.Peak != 0 || stats.RMS != 0 {
		t.Fatalf("empty mix changed statistics: %+v", stats)
	}
	// Monitor-only audio still renders and is counted.
	mon := &audioSource{monitor: true}
	m.enqueue(mon, makeFrameWith(333))
	if !m.takeFramePCM(&out) {
		t.Fatalf("monitor-only mix produced no frame")
	}
	stats := m.busStats()
	if stats.Frames != 1 || stats.Peak < 333.0/32768-1e-9 || stats.Peak > 333.0/32768+1e-9 {
		t.Fatalf("monitor-only stats = %+v", stats)
	}
}

// --- Echo reference wiring ---

func pcmAllZero(b []int16) bool {
	for _, v := range b {
		if v != 0 {
			return false
		}
	}
	return true
}

func pcmAllEqual(b []int16, v int16) bool {
	for _, x := range b {
		if x != v {
			return false
		}
	}
	return true
}

// TestAudioMixEchoReferenceRoundTrip covers the echo-reference plumbing the
// mixer owns: the final limited frame is pushed with its waveOut submission
// time and record() reads it back through echoFrameAt for the matching capture
// time. The 80 ms output-latency compensation lives inside echoReference.
func TestAudioMixEchoReferenceRoundTrip(t *testing.T) {
	m := newAudioMix(&nativeCall{test: true}) // test mode: run() exits immediately
	if m.echoRef == nil {
		t.Fatalf("newAudioMix did not create the echo reference")
	}
	t0 := time.Unix(1700000000, 0)
	if got := m.echoFrameAt(t0); len(got) != audioOutFrameSamples || !pcmAllZero(got) {
		t.Fatalf("empty echo reference returned len=%d, want %d zeros", len(got), audioOutFrameSamples)
	}
	first := makeFrameWith(1234)
	second := makeFrameWith(-2345)
	m.publishEchoRef(first, t0)
	m.publishEchoRef(second, t0.Add(20*time.Millisecond))

	if got := m.echoFrameAt(t0.Add(10 * time.Millisecond)); !pcmAllZero(got) {
		t.Fatalf("echo reference appeared before the output-latency compensation: %v", got[:4])
	}
	if got := m.echoFrameAt(t0.Add(80 * time.Millisecond)); !pcmAllEqual(got, 1234) {
		t.Fatalf("reference at t0+80ms = %v..., want first frame 1234", got[:4])
	}
	if got := m.echoFrameAt(t0.Add(90 * time.Millisecond)); !pcmAllEqual(got, 1234) {
		t.Fatalf("reference at t0+90ms = %v..., want first frame 1234", got[:4])
	}
	if got := m.echoFrameAt(t0.Add(100 * time.Millisecond)); !pcmAllEqual(got, -2345) {
		t.Fatalf("reference at t0+100ms = %v..., want second frame -2345", got[:4])
	}

	// Device release drops the old endpoint's reference; a later publish still
	// works and pre-reset frames never reappear.
	m.resetEchoRef()
	if got := m.echoFrameAt(t0.Add(90 * time.Millisecond)); !pcmAllZero(got) {
		t.Fatalf("reference survived resetEchoRef: %v...", got[:4])
	}
	m.publishEchoRef(makeFrameWith(3456), t0.Add(200*time.Millisecond))
	if got := m.echoFrameAt(t0.Add(280 * time.Millisecond)); !pcmAllEqual(got, 3456) {
		t.Fatalf("reference after reset = %v..., want 3456", got[:4])
	}
}

func TestEchoReferenceHelpersAreNilSafe(t *testing.T) {
	t0 := time.Unix(1700000000, 0)
	frame := makeFrameWith(4321)

	var nilMix *audioMix
	if got := nilMix.echoFrameAt(t0); len(got) != audioOutFrameSamples || !pcmAllZero(got) {
		t.Fatalf("nil mix echoFrameAt returned len=%d, want %d zeros", len(got), audioOutFrameSamples)
	}
	nilMix.publishEchoRef(frame, t0) // must not panic
	nilMix.resetEchoRef()            // must not panic

	plain := newTestMix() // echoRef nil, as in the pure mixer tests
	if got := plain.echoFrameAt(t0); len(got) != audioOutFrameSamples || !pcmAllZero(got) {
		t.Fatalf("mix without reference returned len=%d, want %d zeros", len(got), audioOutFrameSamples)
	}
	plain.publishEchoRef(frame, t0) // must not panic
	plain.resetEchoRef()            // must not panic
	if got := plain.echoFrameAt(t0.Add(90 * time.Millisecond)); !pcmAllZero(got) {
		t.Fatalf("mix without reference produced echo reference data: %v", got[:4])
	}
}
