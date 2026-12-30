//go:build windows && soundnative

package main

import (
	"errors"
	"math"
	"math/rand"
	"runtime"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// These tests exercise the echo reference, the SpeexDSP-backed echo processor
// and their integration without opening any audio device. All signals are
// deterministic, synthesized speech-like harmonic stacks; the echo path is a
// known delay + gain + early reflections + diffuse room tail. Nothing here
// touches a real microphone, speaker or window.

const (
	echoTestRate  = 48000
	echoTestFrame = audioEchoFrameSamples // 960 samples = 20 ms
)

// ---------------------------------------------------------------------------
// Synthetic signal helpers
// ---------------------------------------------------------------------------

// echoTestVoice builds a deterministic, speech-like excitation: a harmonic
// stack with a moving fundamental, syllable-rate envelope and formant-like
// emphasis. It is band-limited to roughly 200-3800 Hz, the band that matters
// for voice, and is broadband enough for the adaptive filter to learn the echo
// path.
func echoTestVoice(seed int64, f0Base, f0Span, amp float64, total int) []float64 {
	rng := rand.New(rand.NewSource(seed))
	out := make([]float64, total)
	f0 := f0Base
	for i := 0; i < total; i++ {
		t := float64(i) / echoTestRate
		if i%480 == 0 {
			f0 = f0Base + f0Span*rng.Float64()
		}
		env := 0.5 + 0.5*math.Sin(2*math.Pi*3.1*t)
		if env < 0.05 {
			env = 0.05
		}
		s := 0.0
		for k := 1; k <= 14; k++ {
			f := f0 * float64(k)
			if f > 3800 {
				break
			}
			ph := float64((k*37)%17) * 0.37
			a := 1.0 / float64(k)
			switch k {
			case 5, 9, 12:
				a *= 2.5
			}
			s += a * math.Sin(2*math.Pi*f*t+ph+0.002*float64(k)*math.Sin(2*math.Pi*2.3*t))
		}
		out[i] = amp * env * s * (0.8 + 0.4*rng.Float64())
	}
	return out
}

// echoTestRoom returns a known room impulse response: a direct path at delay,
// six early reflections up to ~15 ms later, and a seeded diffuse tail whose
// energy decays by 60 dB over tail samples. gain scales the whole path (the
// direct path is gain, e.g. 0.5 = -6 dB).
func echoTestRoom(delay int, gain float64, tail int) []float64 {
	h := make([]float64, delay+tail+1)
	rng := rand.New(rand.NewSource(99))
	h[delay] = gain
	for _, r := range []struct {
		off int
		g   float64
	}{{1, .45}, {40, .30}, {90, .22}, {200, .15}, {380, .10}, {700, .07}} {
		if delay+r.off < len(h) {
			h[delay+r.off] += r.g * gain
		}
	}
	for i := 0; i < tail; i++ {
		decay := math.Exp(-6.9 * float64(i) / float64(tail))
		h[delay+i] += gain * 0.35 * rng.NormFloat64() * decay / math.Sqrt(float64(tail))
	}
	return h
}

// echoTestConvolve applies an impulse response. It is a plain FIR filter:
// deterministic and slow enough to be obviously correct in a test.
func echoTestConvolve(x, h []float64) []float64 {
	y := make([]float64, len(x))
	first := 0
	for first < len(h) && h[first] == 0 {
		first++
	}
	for n := first; n < len(x); n++ {
		hi := len(h)
		if n+1 < hi {
			hi = n + 1
		}
		s := 0.0
		for k := first; k < hi; k++ {
			s += x[n-k] * h[k]
		}
		y[n] = s
	}
	return y
}

// echoTestScenario synthesizes what the microphone would hear: played voice
// through the room, white noise at noiseRMS, and near-end voice wherever
// nearActive is true.
func echoTestScenario(total, delay, tail int, gain, noiseRMS float64, nearActive func(int) bool) (played, mic, near []float64) {
	played = echoTestVoice(7, 110, 60, 0.18, total)
	near = echoTestVoice(31, 180, 80, 0.14, total)
	echo := echoTestConvolve(played, echoTestRoom(delay, gain, tail))
	rng := rand.New(rand.NewSource(1234))
	mic = make([]float64, total)
	for i := range mic {
		mic[i] = echo[i] + noiseRMS*rng.NormFloat64()
		if nearActive != nil && nearActive(i) {
			mic[i] += near[i]
		}
	}
	return played, mic, near
}

// echoTestQuantize converts float samples in [-1, 1] to the PCM16 frames the
// audio pipeline actually exchanges.
func echoTestQuantize(sig []float64) []int16 {
	out := make([]int16, len(sig))
	for i, v := range sig {
		x := math.Round(v * 32768)
		if x > 32767 {
			x = 32767
		}
		if x < -32768 {
			x = -32768
		}
		out[i] = int16(x)
	}
	return out
}

// echoTestProcess runs a complete deterministic stream through one processor
// and returns the cleaned output in float units (PCM16 values as float64) so
// it can be compared with the synthetic inputs.
func echoTestProcess(t *testing.T, mic, played []float64) []float64 {
	t.Helper()
	if len(mic) != len(played) {
		t.Fatalf("test bug: mic has %d samples, played has %d", len(mic), len(played))
	}
	p, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer p.Close()
	out := make([]float64, 0, len(mic))
	for off := 0; off+echoTestFrame <= len(mic); off += echoTestFrame {
		clean, err := p.Process(
			echoTestQuantize(mic[off:off+echoTestFrame]),
			echoTestQuantize(played[off:off+echoTestFrame]),
		)
		if err != nil {
			t.Fatalf("Process frame %d: %v", off/echoTestFrame, err)
		}
		if len(clean) != echoTestFrame {
			t.Fatalf("Process frame %d returned %d samples, want %d", off/echoTestFrame, len(clean), echoTestFrame)
		}
		for _, v := range clean {
			// Back to the [-1, 1] float domain so levels are comparable with
			// the synthetic inputs.
			out = append(out, float64(v)/echoFullScale)
		}
	}
	return out
}

func echoTestEnergy(x []float64, a, b int) float64 {
	s := 0.0
	for i := a; i < b; i++ {
		s += x[i] * x[i]
	}
	return s
}

func echoTestRMS(x []float64, a, b int) float64 {
	return math.Sqrt(echoTestEnergy(x, a, b) / float64(b-a))
}

// echoTestCorrelation is the normalized correlation of x[i] with y[i+lag]
// over i in [a, b).
func echoTestCorrelation(x, y []float64, lag, a, b int) float64 {
	sx, sy, sxy := 0.0, 0.0, 0.0
	for i := a; i < b; i++ {
		vx, vy := x[i], y[i+lag]
		sx += vx * vx
		sy += vy * vy
		sxy += vx * vy
	}
	if sx == 0 || sy == 0 {
		return 0
	}
	return sxy / math.Sqrt(sx*sy)
}

// echoTestBestLag finds the lag in [0, maxLag] with the highest correlation
// and returns it with that correlation.
func echoTestBestLag(x, y []float64, a, b, maxLag int) (int, float64) {
	// Keep y[i+lag] in range for every lag up to maxLag.
	if b > len(x) {
		b = len(x)
	}
	if limit := len(y) - maxLag; b > limit {
		b = limit
	}
	bestLag, best := 0, -2.0
	for lag := 0; lag <= maxLag; lag++ {
		if r := echoTestCorrelation(x, y, lag, a, b); r > best {
			best, bestLag = r, lag
		}
	}
	return bestLag, best
}

// echoTestERLE computes echo return loss enhancement over input samples
// [a, b): microphone energy before processing vs processed output energy.
// Process's output is one frame late (the SpeexDSP preprocessor overlaps
// frames), so output sample i is compared with microphone sample i-960.
func echoTestERLE(mic, out []float64, a, b int) float64 {
	const lag = echoTestFrame
	return 10 * math.Log10(echoTestEnergy(mic, a, b)/math.Max(echoTestEnergy(out, a+lag, b+lag), 1e-30))
}

func echoTestAllZero(x []int16) bool {
	for _, v := range x {
		if v != 0 {
			return false
		}
	}
	return true
}

// echoTestFrameID returns a frame whose samples encode id, so tests can tell
// frames apart and detect torn or aliased data.
func echoTestFrameID(id int) []int16 {
	f := make([]int16, echoTestFrame)
	for i := range f {
		f[i] = int16((id*4099 + i*37 + 11) % 30000)
	}
	return f
}

// ---------------------------------------------------------------------------
// echoReference tests
// ---------------------------------------------------------------------------

func TestEchoReferenceEmptyAndStale(t *testing.T) {
	ref := newEchoReference()
	base := time.Now()
	if got := ref.FrameAt(base); len(got) != echoTestFrame || !echoTestAllZero(got) {
		t.Fatalf("empty reference: len=%d allZero=%v, want %d zeros", len(got), echoTestAllZero(got), echoTestFrame)
	}

	frames := make([][]int16, 3)
	for i := range frames {
		frames[i] = echoTestFrameID(i + 1)
		ref.Push(frames[i], base.Add(time.Duration(i)*20*time.Millisecond))
	}

	check := func(name string, at time.Time, want []int16) {
		t.Helper()
		got := ref.FrameAt(at)
		if len(got) != echoTestFrame {
			t.Fatalf("%s: len=%d, want %d", name, len(got), echoTestFrame)
		}
		if want == nil {
			if !echoTestAllZero(got) {
				t.Fatalf("%s: got non-zero reference, want zeros", name)
			}
			return
		}
		if !slices.Equal(got, want) {
			t.Fatalf("%s: reference frame mismatch (first sample %d, want %d)", name, got[0], want[0])
		}
	}

	check("before first compensated frame", base.Add(80*time.Millisecond-time.Nanosecond), nil)
	check("first frame eligible at 80ms", base.Add(80*time.Millisecond), frames[0])
	check("mid first frame window", base.Add(90*time.Millisecond), frames[0])
	check("last ns of first window", base.Add(100*time.Millisecond-time.Nanosecond), frames[0])
	check("second frame at 100ms", base.Add(100*time.Millisecond), frames[1])
	check("third frame at 120ms", base.Add(120*time.Millisecond), frames[2])
	// No newer frame was pushed: the last one stays valid until its stale
	// limit (80ms compensation + 150ms stale = 230ms after hand-off).
	check("last frame held past its slot", base.Add(150*time.Millisecond), frames[2])
	check("last frame at stale boundary", base.Add(270*time.Millisecond), frames[2])
	check("one nanosecond past stale boundary", base.Add(270*time.Millisecond+time.Nanosecond), nil)
	check("far past", base.Add(time.Hour), nil)
	check("long before first push", base.Add(-time.Hour), nil)

	// The returned slice is the caller's; mutating it must not corrupt the ring.
	got := ref.FrameAt(base.Add(80 * time.Millisecond))
	got[0] ^= 0x7fff
	if again := ref.FrameAt(base.Add(80 * time.Millisecond)); !slices.Equal(again, frames[0]) {
		t.Fatalf("mutating FrameAt result changed the stored reference")
	}
	// Push copies its input.
	frames[0][0] ^= 0x7fff
	if again := ref.FrameAt(base.Add(80 * time.Millisecond)); !slices.Equal(again, echoTestFrameID(1)) {
		t.Fatalf("mutating the pushed slice changed the stored reference")
	}
}

func TestEchoReferenceDelayMapping(t *testing.T) {
	// 12 frames fit in the 16-slot ring, so pre-pushing the whole stream is
	// safe here (the real pipeline pushes frame k around capture time k, and
	// ring eviction is covered separately).
	const n = 12
	ref := newEchoReference()
	base := time.Now()
	frames := make([][]int16, n)
	for k := 0; k < n; k++ {
		frames[k] = echoTestFrameID(k + 1)
		ref.Push(frames[k], base.Add(time.Duration(k)*20*time.Millisecond))
	}
	// At capture time base+k*20ms FrameAt must return the frame that was
	// handed to the speaker 80 ms earlier, i.e. frame k-4. The caller passes
	// the raw capture time; no extra offset is applied anywhere.
	for k := 4; k < n; k++ {
		capture := base.Add(time.Duration(k) * 20 * time.Millisecond)
		if got := ref.FrameAt(capture); !slices.Equal(got, frames[k-4]) {
			t.Fatalf("capture frame %d at +%dms: got frame first sample %d, want frame %d (80ms compensation)", k, k*20, got[0], k-4)
		}
		if got := ref.FrameAt(capture.Add(19*time.Millisecond + 999*time.Microsecond)); !slices.Equal(got, frames[k-4]) {
			t.Fatalf("capture frame %d at +19.999ms: got frame first sample %d, want frame %d", k, got[0], k-4)
		}
		if k+1 < n {
			if got := ref.FrameAt(capture.Add(20 * time.Millisecond)); !slices.Equal(got, frames[k-3]) {
				t.Fatalf("capture frame %d at +20ms: got frame first sample %d, want frame %d", k, got[0], k-3)
			}
		}
	}
	// 80 ms compensation = 4 frames of 20 ms.
	for k := 0; k < 4; k++ {
		if got := ref.FrameAt(base.Add(time.Duration(k) * 20 * time.Millisecond)); !echoTestAllZero(got) {
			t.Fatalf("capture frame %d should have no reference yet (80ms compensation), got first sample %d", k, got[0])
		}
	}
}

func TestEchoReferenceRingBoundsAndOrdering(t *testing.T) {
	// Overflow: only the newest 16 frames are retained, memory stays bounded.
	ref := newEchoReference()
	base := time.Now()
	const pushed = 40
	for i := 0; i < pushed; i++ {
		ref.Push(echoTestFrameID(i+1), base.Add(time.Duration(i)*20*time.Millisecond))
	}
	ref.mu.Lock()
	held := len(ref.frames)
	ref.mu.Unlock()
	if held != audioEchoReferenceSlots {
		t.Fatalf("ring holds %d frames after %d pushes, want %d", held, pushed, audioEchoReferenceSlots)
	}
	if got := ref.FrameAt(base.Add(39*20*time.Millisecond + 80*time.Millisecond)); !slices.Equal(got, echoTestFrameID(40)) {
		t.Fatalf("newest frame not returned after overflow: first sample %d", got[0])
	}
	// Evicted frame -> zeros. This cannot happen in normal use, where the
	// lookup target is always within the last few frames, but it proves the
	// ring is bounded instead of growing with call length.
	if got := ref.FrameAt(base.Add(10*20*time.Millisecond + 80*time.Millisecond)); !echoTestAllZero(got) {
		t.Fatalf("evicted frame was still returned (first sample %d)", got[0])
	}

	// Out-of-order pushes stay sorted by timestamp.
	ref = newEchoReference()
	a, b, c := echoTestFrameID(101), echoTestFrameID(102), echoTestFrameID(103)
	ref.Push(a, base.Add(100*time.Millisecond))
	ref.Push(b, base.Add(20*time.Millisecond))
	ref.Push(c, base.Add(60*time.Millisecond))
	if got := ref.FrameAt(base.Add(100*time.Millisecond + 80*time.Millisecond)); !slices.Equal(got, a) {
		t.Fatalf("out-of-order: want frame pushed at +100ms")
	}
	if got := ref.FrameAt(base.Add(60*time.Millisecond + 80*time.Millisecond)); !slices.Equal(got, c) {
		t.Fatalf("out-of-order: want frame pushed at +60ms")
	}
	if got := ref.FrameAt(base.Add(20*time.Millisecond + 80*time.Millisecond)); !slices.Equal(got, b) {
		t.Fatalf("out-of-order: want frame pushed at +20ms")
	}

	// Duplicate timestamps: the most recently pushed frame wins.
	ref = newEchoReference()
	x, y := echoTestFrameID(201), echoTestFrameID(202)
	at := base.Add(40 * time.Millisecond)
	ref.Push(x, at)
	ref.Push(y, at)
	if got := ref.FrameAt(at.Add(80 * time.Millisecond)); !slices.Equal(got, y) {
		t.Fatalf("duplicate timestamp: want latest push, got first sample %d want %d", got[0], y[0])
	}

	// Future timestamps are stored but not used before their compensated time.
	ref = newEchoReference()
	future := echoTestFrameID(301)
	fat := base.Add(time.Second)
	ref.Push(future, fat)
	if got := ref.FrameAt(base.Add(80 * time.Millisecond)); !echoTestAllZero(got) {
		t.Fatalf("future frame used too early: first sample %d", got[0])
	}
	if got := ref.FrameAt(fat.Add(80 * time.Millisecond)); !slices.Equal(got, future) {
		t.Fatalf("future frame not used at its compensated time")
	}
}

func TestEchoReferenceInvalidPushAndNil(t *testing.T) {
	ref := newEchoReference()
	base := time.Now()
	frame := echoTestFrameID(1)
	ref.Push(frame, base)
	for name, bad := range map[string][]int16{
		"nil":       nil,
		"empty":     {},
		"short 959": make([]int16, echoTestFrame-1),
		"long 961":  make([]int16, echoTestFrame+1),
	} {
		ref.Push(bad, base.Add(10*time.Millisecond))
		if got := ref.FrameAt(base.Add(80 * time.Millisecond)); !slices.Equal(got, frame) {
			t.Fatalf("%s Push corrupted the reference (first sample %d)", name, got[0])
		}
	}
	if got := ref.FrameAt(base.Add(100 * time.Millisecond)); !slices.Equal(got, frame) {
		t.Fatalf("invalid Push added a frame to the ring")
	}
	ref.mu.Lock()
	n := len(ref.frames)
	ref.mu.Unlock()
	if n != 1 {
		t.Fatalf("invalid pushes changed ring length to %d, want 1", n)
	}

	// Zero timestamp falls back to time.Now() so a forgotten at cannot
	// silently disable cancellation.
	ref = newEchoReference()
	fallback := echoTestFrameID(77)
	ref.Push(fallback, time.Time{})
	done := time.Now()
	if got := ref.FrameAt(done.Add(80 * time.Millisecond)); !slices.Equal(got, fallback) {
		t.Fatalf("zero Push timestamp did not fall back to now")
	}

	// Nil receiver is safe and yields zeros.
	var nilRef *echoReference
	nilRef.Push(frame, base)
	if got := nilRef.FrameAt(base); len(got) != echoTestFrame || !echoTestAllZero(got) {
		t.Fatalf("nil reference FrameAt: len=%d allZero=%v", len(got), echoTestAllZero(got))
	}
}

func TestEchoReferenceReset(t *testing.T) {
	ref := newEchoReference()
	base := time.Now()
	for k := 0; k < 4; k++ {
		ref.Push(echoTestFrameID(k+1), base.Add(time.Duration(k)*20*time.Millisecond))
	}
	if got := ref.FrameAt(base.Add(120 * time.Millisecond)); !slices.Equal(got, echoTestFrameID(3)) {
		t.Fatalf("setup: expected the third frame, got first sample %d", got[0])
	}
	ref.Reset()
	// Every previously eligible frame is gone; the slice is still freshly
	// allocated so a caller holding an earlier result cannot observe aliasing.
	for _, at := range []time.Time{base.Add(80 * time.Millisecond), base.Add(120 * time.Millisecond), base.Add(140 * time.Millisecond)} {
		if got := ref.FrameAt(at); len(got) != echoTestFrame || !echoTestAllZero(got) {
			t.Fatalf("after Reset FrameAt(+%v): len=%d allZero=%v, want zeros", at.Sub(base), len(got), echoTestAllZero(got))
		}
	}
	ref.mu.Lock()
	held := len(ref.frames)
	ref.mu.Unlock()
	if held != 0 {
		t.Fatalf("Reset left %d frames in the ring", held)
	}
	// The ring remains usable: a new endpoint's frames work normally and an
	// old timestamp cannot resurface a pre-reset frame.
	ref.Push(echoTestFrameID(77), base.Add(100*time.Millisecond))
	if got := ref.FrameAt(base.Add(180 * time.Millisecond)); !slices.Equal(got, echoTestFrameID(77)) {
		t.Fatalf("post-Reset push not usable: first sample %d", got[0])
	}
	if got := ref.FrameAt(base.Add(120 * time.Millisecond)); !echoTestAllZero(got) {
		t.Fatalf("post-Reset lookup returned a pre-reset frame: first sample %d", got[0])
	}
	var nilRef *echoReference
	nilRef.Reset() // must not panic
}

func TestEchoReferenceConcurrent(t *testing.T) {
	ref := newEchoReference()
	const kinds = 8
	valid := make([][]int16, kinds)
	firstSample := make(map[int16]int, kinds)
	for k := range valid {
		valid[k] = echoTestFrameID(k + 1)
		firstSample[valid[k][0]] = k
	}
	var failures atomic.Int64
	var firstErr atomic.Value
	report := func(format string, args ...any) {
		if failures.Add(1) == 1 {
			firstErr.Store(format)
		}
	}

	stop := make(chan struct{})
	var wg sync.WaitGroup
	// Writers push frames at wall-clock times while immediately reusing and
	// overwriting their scratch buffer: Push must copy.
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			scratch := make([]int16, echoTestFrame)
			for i := 0; ; i++ {
				select {
				case <-stop:
					return
				default:
				}
				src := valid[(w+i)%kinds]
				copy(scratch, src)
				ref.Push(scratch, time.Now())
				// Scribble over the caller buffer right after Push.
				for j := range scratch {
					scratch[j] = int16(j * 3)
				}
				if i%16 == 0 {
					runtime.Gosched()
				}
			}
		}(w)
	}
	// Readers ask for a time 80 ms in the future, i.e. the newest frames just
	// pushed; every non-zero result must be one complete known frame, never a
	// torn or aliased mixture.
	for r := 0; r < 4; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				got := ref.FrameAt(time.Now().Add(audioEchoReferenceDelay))
				if len(got) != echoTestFrame {
					report("FrameAt returned %d samples", len(got))
					return
				}
				if echoTestAllZero(got) {
					continue
				}
				k, ok := firstSample[got[0]]
				if !ok || !slices.Equal(got, valid[k]) {
					report("torn or unknown frame returned (first sample %d)", got[0])
					return
				}
				runtime.Gosched()
			}
		}()
	}
	time.Sleep(300 * time.Millisecond)
	close(stop)
	wg.Wait()
	if n := failures.Load(); n != 0 {
		t.Fatalf("concurrent reference use: %d failures, first: %v", n, firstErr.Load())
	}
	ref.mu.Lock()
	held, sorted := len(ref.frames), true
	for i := 1; i < len(ref.frames); i++ {
		if ref.frames[i].at.Before(ref.frames[i-1].at) {
			sorted = false
		}
	}
	ref.mu.Unlock()
	if held > audioEchoReferenceSlots {
		t.Fatalf("ring grew to %d frames under concurrency, limit %d", held, audioEchoReferenceSlots)
	}
	if !sorted {
		t.Fatalf("ring is not sorted by timestamp after concurrent pushes")
	}
}

// ---------------------------------------------------------------------------
// echoProcessor tests
// ---------------------------------------------------------------------------

func TestEchoProcessorInvalidInputsKeepState(t *testing.T) {
	p, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer p.Close()
	full := make([]int16, echoTestFrame)
	for i := range full {
		full[i] = int16(i)
	}
	short := make([]int16, echoTestFrame-1)
	long := make([]int16, echoTestFrame+1)
	empty := []int16{}

	badCases := []struct {
		name        string
		mic, played []int16
	}{
		{"nil mic and played", nil, nil},
		{"nil mic", nil, full},
		{"nil played", full, nil},
		{"empty", empty, empty},
		{"short mic", short, full},
		{"short played", full, short},
		{"long mic", long, full},
		{"long played", full, long},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			out, err := p.Process(tc.mic, tc.played)
			if err == nil {
				t.Fatalf("Process accepted invalid frames")
			}
			if !errors.Is(err, errEchoInput) {
				t.Fatalf("error = %v, want errEchoInput", err)
			}
			if out != nil {
				t.Fatalf("Process returned %d samples with an error, want nil", len(out))
			}
		})
	}

	// Still usable immediately after all the bad calls.
	if out, err := p.Process(full, full); err != nil || len(out) != echoTestFrame {
		t.Fatalf("Process after invalid input: len=%d err=%v", len(out), err)
	}

	// Stronger: a processor that sees invalid calls between every valid frame
	// must produce exactly the same output as a clean processor, proving the
	// rejected calls did not touch the canceller or preprocessor state.
	const frames = 60
	total := frames * echoTestFrame
	played, mic, _ := echoTestScenario(total, 1920, 1440, 0.5, 0.002, nil)
	clean, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer clean.Close()
	dirty, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer dirty.Close()
	for k := 0; k < frames; k++ {
		m := echoTestQuantize(mic[k*echoTestFrame : (k+1)*echoTestFrame])
		f := echoTestQuantize(played[k*echoTestFrame : (k+1)*echoTestFrame])
		want, err := clean.Process(m, f)
		if err != nil {
			t.Fatalf("clean Process frame %d: %v", k, err)
		}
		if _, err := dirty.Process(short, full); err == nil {
			t.Fatalf("dirty Process accepted short mic")
		}
		if _, err := dirty.Process(full, long); err == nil {
			t.Fatalf("dirty Process accepted long played")
		}
		if _, err := dirty.Process(nil, nil); err == nil {
			t.Fatalf("dirty Process accepted nil frames")
		}
		got, err := dirty.Process(m, f)
		if err != nil {
			t.Fatalf("dirty Process frame %d: %v", k, err)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("frame %d differs after rejected calls: state was modified", k)
		}
	}

	// Full-scale boundary values are finite PCM16 and must not fail or panic.
	neg := make([]int16, echoTestFrame)
	pos := make([]int16, echoTestFrame)
	for i := range neg {
		neg[i] = math.MinInt16
		pos[i] = math.MaxInt16
	}
	zero := make([]int16, echoTestFrame)
	for name, tc := range map[string][2][]int16{
		"dc min":   {neg, zero},
		"dc max":   {pos, zero},
		"full in":  {pos, pos},
		"full neg": {neg, neg},
	} {
		t.Run(name, func(t *testing.T) {
			out, err := p.Process(tc[0], tc[1])
			if err != nil {
				t.Fatalf("Process full-scale input: %v", err)
			}
			if len(out) != echoTestFrame {
				t.Fatalf("got %d samples, want %d", len(out), echoTestFrame)
			}
		})
	}
	// A silent frame stays silent on a fresh processor (no AGC, no noise floor
	// injection). A processor that just saw full-scale input can legitimately
	// have a short echo/overlap tail, so this uses a clean instance.
	fresh, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer fresh.Close()
	silence, err := fresh.Process(zero, zero)
	if err != nil {
		t.Fatalf("Process silence: %v", err)
	}
	if !echoTestAllZero(silence) {
		t.Fatalf("silence was not preserved: first sample %d", silence[0])
	}

	// Nil processor is safe and closed once closed.
	var nilP *echoProcessor
	if _, err := nilP.Process(full, full); !errors.Is(err, errEchoClosed) {
		t.Fatalf("nil processor Process error = %v, want errEchoClosed", err)
	}
	if err := nilP.SetAGC(true); !errors.Is(err, errEchoClosed) {
		t.Fatalf("nil processor SetAGC error = %v, want errEchoClosed", err)
	}
	nilP.Close() // must not panic
}

// TestEchoProcessorLatency pins down the documented one-frame (20 ms / 960
// sample) latency introduced by the SpeexDSP preprocessor's overlap: a tone
// burst placed in input frame 0 appears in output frame 1, not frame 0.
func TestEchoProcessorLatency(t *testing.T) {
	p, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer p.Close()
	const frames = 6
	burst := make([]int16, frames*echoTestFrame)
	for i := 0; i < echoTestFrame; i++ {
		burst[i] = int16(math.Round(0.25 * 32768 * math.Sin(2*math.Pi*1000*float64(i)/echoTestRate)))
	}
	zeros := make([]int16, echoTestFrame)
	out := make([]int16, 0, frames*echoTestFrame)
	for k := 0; k < frames; k++ {
		clean, err := p.Process(burst[k*echoTestFrame:(k+1)*echoTestFrame], zeros)
		if err != nil {
			t.Fatalf("Process frame %d: %v", k, err)
		}
		out = append(out, clean...)
	}
	frameEnergy := func(k int) float64 {
		s := 0.0
		for _, v := range out[k*echoTestFrame : (k+1)*echoTestFrame] {
			s += float64(v) * float64(v)
		}
		return s
	}
	energies := make([]float64, frames)
	for k := range energies {
		energies[k] = frameEnergy(k)
	}
	t.Logf("tone burst frame energies: %v", energies)
	if energies[1] <= 20*energies[0] || energies[1] <= 20*energies[2] {
		t.Fatalf("burst not delayed by one frame: frame energies %v (want frame 1 dominant)", energies)
	}
	if energies[3] > 0.01*energies[1] || energies[4] > 0.01*energies[1] || energies[5] > 0.01*energies[1] {
		t.Fatalf("unexpected late output from burst: frame energies %v", energies)
	}

	x := make([]float64, len(burst))
	y := make([]float64, len(out))
	for i := range burst {
		x[i] = float64(burst[i])
		y[i] = float64(out[i])
	}
	lag, corr := echoTestBestLag(x, y, 0, len(x), 2*echoTestFrame)
	t.Logf("burst cross-correlation peak: lag=%d samples (%.1f ms), correlation %.3f", lag, float64(lag)/echoTestRate*1000, corr)
	if lag < echoTestFrame-12 || lag > echoTestFrame+12 {
		t.Fatalf("preprocessor latency = %d samples, want one frame (%d samples) within tolerance", lag, echoTestFrame)
	}
	if corr < 0.7 {
		t.Fatalf("burst correlation at peak too low: %.3f", corr)
	}
}

// TestEchoProcessorERLE measures echo return loss enhancement on a synthetic
// room: 40 ms residual path after the reference's 80 ms compensation (so a
// 120 ms real speaker-to-mic latency), -6 dB direct gain, early reflections,
// 60 ms diffuse tail and -48 dBFS microphone noise. An echo-only segment is
// followed by one second of double talk and then another echo-only second.
// The SpeexDSP canceller plus linked preprocessor removes far more than the
// 8-10 dB target; the test asserts >= 10 dB and logs the measured values.
func TestEchoProcessorERLE(t *testing.T) {
	const (
		total = 6 * echoTestRate
		delay = 1920 // 40 ms residual after 80 ms reference compensation
		tail  = 2880 // 60 ms room tail
	)
	dtStart, dtEnd := 4*echoTestRate, 5*echoTestRate
	played, mic, near := echoTestScenario(total, delay, tail, 0.5, 0.004,
		func(i int) bool { return i >= dtStart && i < dtEnd })
	out := echoTestProcess(t, mic, played)

	erleConverged := echoTestERLE(mic, out, 2*echoTestRate, 4*echoTestRate)
	erleRecovered := echoTestERLE(mic, out, 5*echoTestRate, total-echoTestFrame)
	dtCorr := echoTestCorrelation(near, out, echoTestFrame, dtStart, dtEnd)
	dtRatioDB := 10 * math.Log10(echoTestEnergy(out, dtStart+echoTestFrame, dtEnd+echoTestFrame)/echoTestEnergy(near, dtStart, dtEnd))
	dtOutRMS := echoTestRMS(out, dtStart+echoTestFrame, dtEnd+echoTestFrame)
	micEchoRMS := echoTestRMS(mic, 2*echoTestRate, 4*echoTestRate)

	t.Logf("ERLE 2-4s (converged, echo only) = %.2f dB", erleConverged)
	t.Logf("ERLE 5-6s (after double talk)   = %.2f dB", erleRecovered)
	t.Logf("double talk 4-5s: near-end corr = %.3f, out/near = %.2f dB, out RMS = %.4f, mic echo+noise RMS = %.4f",
		dtCorr, dtRatioDB, dtOutRMS, micEchoRMS)

	if erleConverged < 10 {
		t.Fatalf("converged ERLE = %.2f dB, want >= 10 dB", erleConverged)
	}
	if erleRecovered < 10 {
		t.Fatalf("ERLE after double talk = %.2f dB, want >= 10 dB", erleRecovered)
	}
	// Double talk: near-end speech must survive (AGC off; the echo canceller's
	// double-talk detector protects it). Correlation is against near-end only,
	// so residual echo and noise lower it.
	if dtCorr < 0.75 {
		t.Fatalf("near-end correlation during double talk = %.3f, want >= 0.75", dtCorr)
	}
	if dtRatioDB < -6 || dtRatioDB > 3 {
		t.Fatalf("near-end output/input level during double talk = %.2f dB, want within [-6, +3] dB", dtRatioDB)
	}
	if dtOutRMS < 0.01 {
		t.Fatalf("double-talk output is nearly silent: RMS %.4f", dtOutRMS)
	}
}

// TestEchoProcessorNearEndOnlyPreserved feeds speech with no playback and no
// echo: the noise-suppressed output must stay strongly correlated with the
// near end (no cancellation, no pumping) and still exhibit the documented
// one-frame latency.
func TestEchoProcessorNearEndOnlyPreserved(t *testing.T) {
	total := 4 * echoTestRate
	near := echoTestVoice(31, 180, 80, 0.14, total)
	played := make([]float64, total)
	rng := rand.New(rand.NewSource(4321))
	mic := make([]float64, total)
	for i := range mic {
		mic[i] = near[i] + 0.004*rng.NormFloat64()
	}
	out := echoTestProcess(t, mic, played)

	lag := echoTestFrame
	a, b := echoTestRate/2, total-lag
	corr := echoTestCorrelation(near, out, lag, a, b)
	ratioDB := 10 * math.Log10(echoTestEnergy(out, a+lag, b+lag)/echoTestEnergy(near, a, b))
	bestLag, bestCorr := echoTestBestLag(near, out, a, b, 2*lag)
	t.Logf("near-end only: corr at 1-frame lag = %.3f, out/near = %.2f dB, best lag = %d samples (%.1f ms, corr %.3f)",
		corr, ratioDB, bestLag, float64(bestLag)/echoTestRate*1000, bestCorr)

	if corr < 0.90 {
		t.Fatalf("near-end speech correlation = %.3f, want >= 0.90", corr)
	}
	if ratioDB < -5 || ratioDB > 1.5 {
		t.Fatalf("near-end speech level change = %.2f dB, want within [-5, +1.5] dB", ratioDB)
	}
	// Output lags input by one frame for speech too; 959-960 samples is the
	// measured overlap peak (the 1-sample difference is the window edge).
	if bestLag < echoTestFrame-12 || bestLag > echoTestFrame+12 {
		t.Fatalf("near-end output best lag = %d samples, want ~%d (one frame)", bestLag, echoTestFrame)
	}
	if bestCorr < 0.92 {
		t.Fatalf("near-end peak correlation = %.3f, want >= 0.92", bestCorr)
	}
}

// TestEchoProcessorAGCDefaultOff verifies both halves of the AGC contract:
// with the default configuration the preprocessor's gain stays at 0 dB and a
// quiet near-end signal does not get pumped up, while the experimental
// newEchoProcessorWithAGC(true) / SetAGC(true) setting engages the SpeexDSP
// AGC (and SetAGC(false) turns it off again). The app keeps AGC off by default
// because its own gain/compressor/limiter stages already control the level;
// rc.10 exposes it as an explicit, default-off experimental toggle.
func TestEchoProcessorAGCDefaultOff(t *testing.T) {
	const frames = 150 // 3 s
	total := frames * echoTestFrame
	near := echoTestVoice(31, 180, 80, 0.015, total) // quiet talker, about -37 dBFS
	rng := rand.New(rand.NewSource(4321))
	micFloat := make([]float64, total)
	for i := range micFloat {
		micFloat[i] = near[i] + 0.002*rng.NormFloat64()
	}
	played := make([]int16, echoTestFrame)

	runFrames := func(t *testing.T, p *echoProcessor) []float64 {
		t.Helper()
		out := make([]float64, 0, total)
		for k := 0; k < frames; k++ {
			clean, err := p.Process(echoTestQuantize(micFloat[k*echoTestFrame:(k+1)*echoTestFrame]), played)
			if err != nil {
				t.Fatalf("Process frame %d: %v", k, err)
			}
			for _, v := range clean {
				out = append(out, float64(v))
			}
		}
		return out
	}

	// Default: AGC off.
	off, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	if off.agc {
		t.Fatalf("AGC is enabled by default, want off")
	}
	outOff := runFrames(t, off)
	gainOff := off.pre.AGCGain()
	off.Close()
	// Compare two steady-state windows: the noise estimate takes about a
	// second to settle, which lowers the level by a couple of dB regardless
	// of AGC. The check is that the level no longer drifts after that.
	earlyOff := echoTestRMS(outOff, 60*echoTestFrame, 80*echoTestFrame)
	lateOff := echoTestRMS(outOff, 120*echoTestFrame, 140*echoTestFrame)
	offDriftDB := 20 * math.Log10(lateOff/earlyOff)
	t.Logf("AGC off: gain %.3f dB, RMS 1.2-1.6s %.5f, RMS 2.4-2.8s %.5f, drift %.2f dB", gainOff, earlyOff, lateOff, offDriftDB)
	if math.Abs(float64(gainOff)) > 0.01 {
		t.Fatalf("AGC off but preprocessor reports %.3f dB gain", gainOff)
	}
	if math.Abs(offDriftDB) > 1.5 {
		t.Fatalf("AGC off but quiet speech level drifted by %.2f dB between 1.4 s and 2.6 s, want within 1.5 dB", offDriftDB)
	}

	// AGC on: gain must rise and the quiet talker must get louder.
	on, err := newEchoProcessorWithAGC(true)
	if err != nil {
		t.Fatalf("newEchoProcessorWithAGC(true): %v", err)
	}
	defer on.Close()
	if !on.agc {
		t.Fatalf("newEchoProcessorWithAGC(true) did not enable AGC")
	}
	if err := on.SetAGC(true); err != nil {
		t.Fatalf("SetAGC(true) no-op: %v", err)
	}
	outOn := runFrames(t, on)
	gainOn := on.pre.AGCGain()
	earlyOn := echoTestRMS(outOn, 20*echoTestFrame, 40*echoTestFrame)
	lateOn := echoTestRMS(outOn, 120*echoTestFrame, 140*echoTestFrame)
	onBoostDB := 20 * math.Log10(lateOn/earlyOn)
	onVsOffDB := 20 * math.Log10(lateOn/lateOff)
	t.Logf("AGC on: gain %.2f dB, RMS 0.4-0.8s %.5f, RMS 2.4-2.8s %.5f, boost %.2f dB, late level vs AGC-off %.2f dB", gainOn, earlyOn, lateOn, onBoostDB, onVsOffDB)
	if gainOn < 5 {
		t.Fatalf("AGC on but gain only %.2f dB after 3 s of quiet speech", gainOn)
	}
	// Between 0.4-0.8 s and 2.4-2.8 s the AGC is still ramping up while the
	// noise estimate settles downward, so the net measured rise is a few dB;
	// the level relative to the AGC-off run is the unambiguous check.
	if onBoostDB < 2 {
		t.Fatalf("AGC on did not raise quiet speech level: boost %.2f dB", onBoostDB)
	}
	if onVsOffDB < 4 {
		t.Fatalf("AGC on late level is only %.2f dB above AGC off, want >= 4 dB", onVsOffDB)
	}

	// Disabling again rebuilds a no-AGC preprocessor: gain back to 0 dB.
	if err := on.SetAGC(false); err != nil {
		t.Fatalf("SetAGC(false): %v", err)
	}
	if on.agc {
		t.Fatalf("SetAGC(false) did not disable AGC")
	}
	if g := on.pre.AGCGain(); math.Abs(float64(g)) > 0.01 {
		t.Fatalf("AGC disabled but preprocessor still reports %.3f dB gain", g)
	}
	if err := on.SetAGC(false); err != nil {
		t.Fatalf("SetAGC(false) again: %v", err)
	}
	// Enabling through SetAGC after construction also works (live toggle path).
	if err := on.SetAGC(true); err != nil {
		t.Fatalf("SetAGC(true) re-enable: %v", err)
	}
	if !on.agc {
		t.Fatalf("SetAGC(true) did not re-enable AGC")
	}
	if err := on.SetAGC(false); err != nil {
		t.Fatalf("SetAGC(false) final: %v", err)
	}
}

// TestEchoProcessorReferenceEndToEnd wires the real echoReference into the
// processor: frames are handed to the "speaker" (and pushed) at time
// base+k*20ms, the microphone capture time is base+k*20ms, and the synthetic
// echo has a 120 ms speaker-to-mic latency. FrameAt applies its 80 ms
// compensation (frame k-4), leaving 40 ms of residual path plus room response
// for the adaptive filter. This exercises the exact call sequence of the
// playback and capture goroutines without touching an audio device:
//
//	played k -> Push(frame k, base+k*20ms)
//	mic k at base+k*20ms -> ref = FrameAt(capture time) -> Process(mic, ref)
func TestEchoProcessorReferenceEndToEnd(t *testing.T) {
	const (
		total   = 5 * echoTestRate
		latency = 5760 // 120 ms real output latency = 80 ms compensated + 40 ms residual
		tail    = 2400 // 50 ms room response
	)
	dtStart, dtEnd := 4*echoTestRate, total-echoTestFrame
	played, mic, near := echoTestScenario(total, latency, tail, 0.5, 0.004,
		func(i int) bool { return i >= dtStart && i < dtEnd })

	ref := newEchoReference()
	p, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer p.Close()
	base := time.Now()
	const frames = total / echoTestFrame
	out := make([]float64, 0, total)
	for k := 0; k < frames; k++ {
		pushAt := base.Add(time.Duration(k) * 20 * time.Millisecond)
		captureAt := pushAt
		ref.Push(echoTestQuantize(played[k*echoTestFrame:(k+1)*echoTestFrame]), pushAt)
		refFrame := ref.FrameAt(captureAt)
		if len(refFrame) != echoTestFrame {
			t.Fatalf("frame %d: FrameAt returned %d samples", k, len(refFrame))
		}
		if k >= 4 {
			want := echoTestQuantize(played[(k-4)*echoTestFrame : (k-3)*echoTestFrame])
			if !slices.Equal(refFrame, want) {
				t.Fatalf("frame %d: FrameAt returned wrong reference (first sample %d, want %d)", k, refFrame[0], want[0])
			}
		} else if !echoTestAllZero(refFrame) {
			t.Fatalf("frame %d: expected no reference before the 80 ms compensation elapsed", k)
		}
		clean, err := p.Process(echoTestQuantize(mic[k*echoTestFrame:(k+1)*echoTestFrame]), refFrame)
		if err != nil {
			t.Fatalf("Process frame %d: %v", k, err)
		}
		for _, v := range clean {
			out = append(out, float64(v)/echoFullScale)
		}
	}
	erle := echoTestERLE(mic, out, 2*echoTestRate, 4*echoTestRate)
	dtCorr := echoTestCorrelation(near, out, echoTestFrame, dtStart, dtEnd)
	dtRatioDB := 10 * math.Log10(echoTestEnergy(out, dtStart+echoTestFrame, dtEnd+echoTestFrame)/echoTestEnergy(near, dtStart, dtEnd))
	t.Logf("end-to-end reference (120 ms real latency, 80 ms compensated, 40 ms residual): ERLE 2-4s = %.2f dB; double talk near corr = %.3f, out/near = %.2f dB", erle, dtCorr, dtRatioDB)
	if erle < 10 {
		t.Fatalf("end-to-end ERLE = %.2f dB, want >= 10 dB", erle)
	}
	if dtCorr < 0.75 {
		t.Fatalf("end-to-end double-talk near-end correlation = %.3f, want >= 0.75", dtCorr)
	}
	if dtRatioDB < -6 || dtRatioDB > 3 {
		t.Fatalf("end-to-end near-end level during double talk = %.2f dB, want within [-6, +3] dB", dtRatioDB)
	}
}

func TestEchoProcessorCloseAndGoroutines(t *testing.T) {
	runtime.GC()
	runtime.Gosched()
	before := runtime.NumGoroutine()

	const n = 6
	procs := make([]*echoProcessor, 0, n)
	for i := 0; i < n; i++ {
		p, err := newEchoProcessor()
		if err != nil {
			t.Fatalf("newEchoProcessor #%d: %v", i, err)
		}
		procs = append(procs, p)
	}
	if after := runtime.NumGoroutine(); after > before {
		t.Fatalf("newEchoProcessor started goroutines: %d before, %d after", before, after)
	}
	mic := echoTestQuantize(echoTestVoice(31, 180, 80, 0.05, echoTestFrame))
	played := make([]int16, echoTestFrame)
	for i, p := range procs {
		if out, err := p.Process(mic, played); err != nil || len(out) != echoTestFrame {
			t.Fatalf("processor #%d Process: len=%d err=%v", i, len(out), err)
		}
	}
	if after := runtime.NumGoroutine(); after > before {
		t.Fatalf("Process started goroutines: %d before, %d after", before, after)
	}

	// Close concurrently, twice each: must be idempotent and race-free.
	var wg sync.WaitGroup
	for _, p := range procs {
		for j := 0; j < 3; j++ {
			wg.Add(1)
			go func(p *echoProcessor) {
				defer wg.Done()
				p.Close()
			}(p)
		}
	}
	wg.Wait()
	for i, p := range procs {
		if out, err := p.Process(mic, played); !errors.Is(err, errEchoClosed) || out != nil {
			t.Fatalf("processor #%d after Close: len=%d err=%v, want errEchoClosed", i, len(out), err)
		}
		if err := p.SetAGC(true); !errors.Is(err, errEchoClosed) {
			t.Fatalf("processor #%d SetAGC after Close: %v, want errEchoClosed", i, err)
		}
		p.Close() // idempotent
	}

	// Wait for the closing goroutines to exit; the count must return to the
	// baseline (no goroutines are created by the processor or SpeexDSP).
	deadline := time.Now().Add(2 * time.Second)
	after := runtime.NumGoroutine()
	for after > before && time.Now().Before(deadline) {
		runtime.GC()
		time.Sleep(5 * time.Millisecond)
		after = runtime.NumGoroutine()
	}
	if after > before {
		t.Fatalf("goroutine leak: %d before, %d after Close", before, after)
	}
	t.Logf("goroutines: %d before, %d after create/process/close", before, after)
}

func TestEchoProcessorConcurrentUse(t *testing.T) {
	p, err := newEchoProcessor()
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer p.Close()
	mic := echoTestQuantize(echoTestVoice(31, 180, 80, 0.05, 4*echoTestFrame))
	played := make([]int16, echoTestFrame)
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 25; i++ {
				out, err := p.Process(mic[g*echoTestFrame:(g+1)*echoTestFrame], played)
				if err != nil {
					errs <- err
					return
				}
				if len(out) != echoTestFrame {
					errs <- errors.New("wrong output length")
					return
				}
			}
		}(g)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent Process: %v", err)
	}
}

// TestEchoProcessorPerformanceBudget is a coarse guard against accidental
// slowdowns: on the development machine one 20 ms frame takes roughly
// 0.25-0.35 ms, i.e. a low single-digit percentage of one core. The limit
// here is deliberately loose (4 ms/frame, 20% of one core) so slow CI or a
// debugger does not make it flaky; BenchmarkEchoProcessor reports the real
// numbers.
func TestEchoProcessorPerformanceBudget(t *testing.T) {
	if testing.Short() {
		t.Skip("performance budget skipped in -short mode")
	}
	const frames = 120
	total := frames * echoTestFrame
	played, mic, _ := echoTestScenario(total, 1920, 1440, 0.5, 0.004, func(i int) bool {
		return i >= 60*echoTestFrame && i < 90*echoTestFrame
	})
	pcmMic := make([][]int16, frames)
	pcmFar := make([][]int16, frames)
	for k := 0; k < frames; k++ {
		pcmMic[k] = echoTestQuantize(mic[k*echoTestFrame : (k+1)*echoTestFrame])
		pcmFar[k] = echoTestQuantize(played[k*echoTestFrame : (k+1)*echoTestFrame])
	}

	startup := time.Now()
	p, err := newEchoProcessor()
	startupCost := time.Since(startup)
	if err != nil {
		t.Fatalf("newEchoProcessor: %v", err)
	}
	defer p.Close()
	// Warm up on the first 20 frames (not timed).
	for k := 0; k < 20; k++ {
		if _, err := p.Process(pcmMic[k], pcmFar[k]); err != nil {
			t.Fatalf("warmup Process: %v", err)
		}
	}
	start := time.Now()
	for k := 20; k < frames; k++ {
		if _, err := p.Process(pcmMic[k], pcmFar[k]); err != nil {
			t.Fatalf("Process frame %d: %v", k, err)
		}
	}
	elapsed := time.Since(start)
	perFrame := elapsed / time.Duration(frames-20)
	corePct := perFrame.Seconds() / 0.020 * 100
	t.Logf("startup %v; %d frames in %v = %v per 20 ms frame = %.2f%% of one core", startupCost, frames-20, elapsed, perFrame, corePct)
	if perFrame > 4*time.Millisecond || corePct > 20 {
		t.Fatalf("echo processing too slow: %v per frame (%.2f%% of one core), budget 4 ms / 20%%", perFrame, corePct)
	}
}

// ---------------------------------------------------------------------------
// Benchmarks
// ---------------------------------------------------------------------------

var echoBenchSink int

// BenchmarkEchoProcessor measures one complete Process call on realistic
// 48 kHz / 960-sample input: synthetic speech echo through a 40 ms residual
// room path plus diffuse tail, with near-end speech during part of the run.
// Run with: go test -tags soundnative -run '^$' -bench BenchmarkEchoProcessor -benchmem
func BenchmarkEchoProcessor(b *testing.B) {
	const frames = 150 // 3 s
	total := frames * echoTestFrame
	played, mic, _ := echoTestScenario(total, 1920, 1440, 0.5, 0.004, func(i int) bool {
		return i >= 90*echoTestFrame && i < 120*echoTestFrame
	})
	pcmMic := make([][]int16, frames)
	pcmFar := make([][]int16, frames)
	for k := 0; k < frames; k++ {
		pcmMic[k] = echoTestQuantize(mic[k*echoTestFrame : (k+1)*echoTestFrame])
		pcmFar[k] = echoTestQuantize(played[k*echoTestFrame : (k+1)*echoTestFrame])
	}
	p, err := newEchoProcessor()
	if err != nil {
		b.Fatalf("newEchoProcessor: %v", err)
	}
	defer p.Close()
	// Warm up so the benchmark starts with a converged adaptive filter, which
	// is the steady state during a call.
	for k := 0; k < 100; k++ {
		if _, err := p.Process(pcmMic[k], pcmFar[k]); err != nil {
			b.Fatalf("warmup Process: %v", err)
		}
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		k := i % frames
		out, err := p.Process(pcmMic[k], pcmFar[k])
		if err != nil {
			b.Fatalf("Process: %v", err)
		}
		echoBenchSink = len(out)
	}
	b.StopTimer()
	perFrame := b.Elapsed() / time.Duration(b.N)
	b.Logf("per 20 ms frame: %v = %.1f%% of one core at 48 kHz", perFrame, perFrame.Seconds()/0.020*100)
}

// BenchmarkEchoReferencePushFrameAt measures the reference bookkeeping that
// runs in the playback and capture goroutines for every frame.
func BenchmarkEchoReferencePushFrameAt(b *testing.B) {
	ref := newEchoReference()
	base := time.Now()
	frame := echoTestFrameID(1)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		now := base.Add(time.Duration(i) * 20 * time.Millisecond)
		ref.Push(frame, now)
		got := ref.FrameAt(now.Add(audioEchoReferenceDelay))
		echoBenchSink = int(got[0])
	}
	perFrame := b.Elapsed() / time.Duration(b.N)
	b.Logf("Push+FrameAt: %v per 20 ms frame", perFrame)
}
