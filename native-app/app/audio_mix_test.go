//go:build windows && soundnative

package main

import "testing"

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
	var sum [audioOutFrameSamples]int
	if m.takeFrame(&sum) {
		t.Fatalf("a half frame must not be consumed into a zero-filled output block")
	}
	if len(src.pcm) != 480 {
		t.Fatalf("half frame was modified: len = %d, want 480", len(src.pcm))
	}
	m.enqueue(src, second)
	if !m.takeFrame(&sum) {
		t.Fatalf("two 10 ms frames should form one complete output frame")
	}
	if sum[0] != 1 || sum[479] != 480 || sum[480] != 1000 || sum[959] != 1479 {
		t.Fatalf("10 ms frames were not joined in order: first=%d last-of-first=%d first-of-second=%d last=%d",
			sum[0], sum[479], sum[480], sum[959])
	}
	if len(src.pcm) != 0 {
		t.Fatalf("leftover samples after full frame: %d", len(src.pcm))
	}
	if m.takeFrame(&sum) {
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

	var sum [audioOutFrameSamples]int
	if !m.takeFrame(&sum) {
		t.Fatalf("expected a mixed frame")
	}
	for i, got := range sum {
		if want := 100 + 200*50/100; got != want {
			t.Fatalf("sample %d = %d, want %d (peer volume 50%% applied to b)", i, got, want)
		}
	}
	if len(a.pcm) != 0 || len(b.pcm) != 0 {
		t.Fatalf("full frames were not consumed: a=%d b=%d", len(a.pcm), len(b.pcm))
	}
	if len(c.pcm) != 480 {
		t.Fatalf("partial source was consumed or dropped: len = %d, want 480", len(c.pcm))
	}
	if m.takeFrame(&sum) {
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
	var sum [audioOutFrameSamples]int
	if !m.takeFrame(&sum) {
		t.Fatalf("monitor audio should still play while the room sink is muted")
	}
	if sum[0] != 400 {
		t.Fatalf("monitor sample = %d, want 400", sum[0])
	}

	// Data buffered before mute must be cleared instead of played after unmute.
	m.n.mutedSink.Store(false)
	m.enqueue(voice, makeFrameWith(500))
	m.n.mutedSink.Store(true)
	if m.takeFrame(&sum) {
		t.Fatalf("pre-mute buffered audio leaked through after muting")
	}
	m.n.mutedSink.Store(false)
	if m.takeFrame(&sum) {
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
	if !g.update(true, false, 0) {
		t.Fatalf("reset must require prebuffer")
	}
	if g.update(true, true, 0) {
		t.Fatalf("prebuffer must satisfy prime wait before timeout")
	}
}
