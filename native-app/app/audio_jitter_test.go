//go:build windows && soundnative

package main

import (
	"sort"
	"strings"
	"testing"
	"time"
)

func playAndCommit(j *audioJitter, now time.Time, samples int) audioJitterDecision {
	d := j.next(now)
	if d.action == audioJitterPlay || d.action == audioJitterPLC {
		j.commit(samples, d.action == audioJitterPLC)
	}
	return d
}

func TestAudioJitterBuffersAndReorders(t *testing.T) {
	base := time.Unix(1000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.push(10, []byte("a"), base)
	j.push(12, []byte("c"), base.Add(55*time.Millisecond))
	j.push(11, []byte("b"), base.Add(70*time.Millisecond))
	j.push(13, []byte("d"), base.Add(90*time.Millisecond))

	if d := j.next(base.Add(99 * time.Millisecond)); d.action != audioJitterWait {
		t.Fatalf("before jitter delay: got action %v, want wait", d.action)
	}
	var order []string
	for i, at := range []time.Duration{100, 120, 140, 160} {
		d := j.next(base.Add(at * time.Millisecond))
		if d.action != audioJitterPlay {
			t.Fatalf("slot %d at %v: got action %v, want play", i, at, d.action)
		}
		if want := uint16(10 + i); d.seq != want {
			t.Fatalf("slot %d: got seq %d, want %d", i, d.seq, want)
		}
		order = append(order, string(d.payload))
		j.commit(960, false)
	}
	if got, want := len(order), 4; got != want {
		t.Fatalf("played %d packets, want %d", got, want)
	}
	for i, want := range []string{"a", "b", "c", "d"} {
		if order[i] != want {
			t.Fatalf("play order[%d] = %q, want %q", i, order[i], want)
		}
	}
	if j.stats.reordered == 0 {
		t.Fatalf("expected the reordered arrival to be counted")
	}
	if j.stats.plcFrames != 0 || j.stats.late != 0 {
		t.Fatalf("unexpected concealment/late stats: %+v", j.stats)
	}
}

func TestAudioJitterConcealsLossAndDropsLatePacket(t *testing.T) {
	base := time.Unix(2000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.push(100, []byte("a"), base)
	j.push(102, []byte("c"), base.Add(40*time.Millisecond))

	if d := playAndCommit(j, base.Add(100*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 100 {
		t.Fatalf("first slot: %+v, want play seq 100", d)
	}
	if d := playAndCommit(j, base.Add(120*time.Millisecond), 0); d.action != audioJitterPLC || d.seq != 101 {
		t.Fatalf("gap slot: %+v, want PLC seq 101", d)
	} else if d.samples != 960 {
		t.Fatalf("20 ms loss requested %d PLC samples, want 960", d.samples)
	}
	// The missing packet finally shows up after its concealment slot was used.
	j.push(101, []byte("b"), base.Add(125*time.Millisecond))
	if d := playAndCommit(j, base.Add(140*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 102 {
		t.Fatalf("resume slot: %+v, want play seq 102", d)
	}
	if j.stats.plcFrames != 1 {
		t.Fatalf("plcFrames = %d, want 1", j.stats.plcFrames)
	}
	if j.stats.late != 1 {
		t.Fatalf("late = %d, want 1 (packet arrived after its slot was concealed)", j.stats.late)
	}
	if j.stats.resyncs != 0 {
		t.Fatalf("a single loss must not resync, got %d", j.stats.resyncs)
	}
}

func TestAudioJitterAbsorbsJitterWithinDelay(t *testing.T) {
	base := time.Unix(3000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	// No packet arrives later than the slot it belongs to, although arrival
	// order and inter-arrival gaps are far from the 20 ms sender cadence.
	// Push in real arrival order: 0, 2, 1, 3, 4, 5. Every packet reaches the
	// buffer before its own slot starts; only ordering and spacing vary.
	for _, a := range []struct {
		seq uint16
		at  time.Duration
	}{{0, 0}, {2, 60}, {1, 90}, {3, 155}, {4, 170}, {5, 185}} {
		j.push(a.seq, []byte{byte(a.seq)}, base.Add(a.at*time.Millisecond))
	}
	for i := 0; i < 6; i++ {
		at := time.Duration(100+20*i) * time.Millisecond
		d := playAndCommit(j, base.Add(at), 960)
		if d.action != audioJitterPlay {
			t.Fatalf("slot %d at %v: got action %v, want play", i, at, d.action)
		}
		if want := byte(i); len(d.payload) != 1 || d.payload[0] != want {
			t.Fatalf("slot %d: got payload %v, want [%d]", i, d.payload, want)
		}
	}
	if j.stats.plcFrames != 0 {
		t.Fatalf("playout concealed %d frames despite all packets arriving in time", j.stats.plcFrames)
	}
	if j.stats.reordered == 0 {
		t.Fatalf("test did not exercise reordering")
	}
}

func TestAudioJitterLongLossBurstSkipsRemainder(t *testing.T) {
	base := time.Unix(4000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.push(0, []byte("first"), base)
	j.push(10, []byte("resume"), base)

	if d := playAndCommit(j, base.Add(100*time.Millisecond), 960); d.action != audioJitterPlay {
		t.Fatalf("first slot: %+v, want play", d)
	}
	for i, at := range []time.Duration{120, 140, 160} {
		d := playAndCommit(j, base.Add(at*time.Millisecond), 0)
		if d.action != audioJitterPLC {
			t.Fatalf("concealment %d at %v: got action %v, want PLC", i, at, d.action)
		}
	}
	d := playAndCommit(j, base.Add(180*time.Millisecond), 960)
	if d.action != audioJitterPlay || d.seq != 10 {
		t.Fatalf("after loss burst: %+v, want play seq 10", d)
	}
	if j.stats.plcFrames != 3 {
		t.Fatalf("plcFrames = %d, want 3", j.stats.plcFrames)
	}
	if j.stats.resyncs != 1 {
		t.Fatalf("resyncs = %d, want 1", j.stats.resyncs)
	}
}

func TestAudioJitterIdleAndFreshEpoch(t *testing.T) {
	base := time.Unix(5000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.push(0, []byte("a"), base)
	if d := playAndCommit(j, base.Add(100*time.Millisecond), 960); d.action != audioJitterPlay {
		t.Fatalf("first slot: %+v, want play", d)
	}
	for _, at := range []time.Duration{120, 140, 160} {
		if d := playAndCommit(j, base.Add(at*time.Millisecond), 0); d.action != audioJitterPLC {
			t.Fatalf("at %v: got action %v, want PLC", at, d.action)
		}
	}
	if d := j.next(base.Add(180 * time.Millisecond)); d.action != audioJitterIdle {
		t.Fatalf("after PLC budget: got action %v, want idle", d.action)
	}
	if d := j.next(base.Add(200 * time.Millisecond)); d.action != audioJitterIdle {
		t.Fatalf("idle must not generate endless PLC: got action %v", d.action)
	}

	// The next packet after a pause starts a fresh epoch and gets the full
	// jitter allowance again instead of inheriting the old missing slots.
	j.push(1, []byte("b"), base.Add(300*time.Millisecond))
	if d := j.next(base.Add(399 * time.Millisecond)); d.action != audioJitterWait {
		t.Fatalf("fresh epoch played before its delay: action %v", d.action)
	}
	if d := playAndCommit(j, base.Add(400*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 1 {
		t.Fatalf("fresh epoch: %+v, want play seq 1", d)
	}
}

func TestAudioJitterVariableFrameDuration(t *testing.T) {
	base := time.Unix(6000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.push(0, []byte("ten-ms"), base)
	j.push(1, []byte("sixty-ms"), base)

	if d := playAndCommit(j, base.Add(100*time.Millisecond), 480); d.action != audioJitterPlay {
		t.Fatalf("10 ms packet: %+v, want play", d)
	}
	if d := j.next(base.Add(108 * time.Millisecond)); d.action != audioJitterWait {
		t.Fatalf("played 10 ms packet's successor at +8 ms: action %v", d.action)
	}
	if d := playAndCommit(j, base.Add(110*time.Millisecond), 2880); d.action != audioJitterPlay || d.seq != 1 {
		t.Fatalf("60 ms packet: %+v, want play seq 1", d)
	}
	if d := j.next(base.Add(169 * time.Millisecond)); d.action != audioJitterWait {
		t.Fatalf("played 60 ms packet's successor too early: action %v", d.action)
	}
	if d := j.next(base.Add(170 * time.Millisecond)); d.action != audioJitterPLC {
		t.Fatalf("after 60 ms packet: got action %v, want PLC", d.action)
	} else if d.samples != 2880 {
		t.Fatalf("60 ms loss requested %d PLC samples, want 2880", d.samples)
	}
}

func TestAudioJitterPLCFrameLengthMatchesLastFrame(t *testing.T) {
	for _, tc := range []struct {
		name    string
		samples int
		dur     time.Duration
	}{
		{"10ms", 480, 10 * time.Millisecond},
		{"20ms", 960, 20 * time.Millisecond},
		{"60ms", 2880, 60 * time.Millisecond},
		{"120ms", 5760, 120 * time.Millisecond},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := time.Unix(9000, 0)
			j := newAudioJitter(100 * time.Millisecond)
			j.push(0, []byte("real"), base)
			if d := playAndCommit(j, base.Add(100*time.Millisecond), tc.samples); d.action != audioJitterPlay {
				t.Fatalf("real frame: %+v, want play", d)
			}
			d := j.next(base.Add(100*time.Millisecond + tc.dur))
			if d.action != audioJitterPLC {
				t.Fatalf("loss frame: got action %v, want PLC", d.action)
			}
			if d.samples != tc.samples {
				t.Fatalf("PLC frame size = %d samples, want %d for a %v frame", d.samples, tc.samples, tc.dur)
			}
			if d.samples > 5760 || d.samples != j.lastDurSamples() {
				t.Fatalf("PLC request %d does not match playout duration %d", d.samples, j.lastDurSamples())
			}
		})
	}
}

func TestAudioJitterDoesNotRetainPlayedPackets(t *testing.T) {
	base := time.Unix(10000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.push(0, []byte("start"), base)
	for i, at := range []time.Duration{100, 120, 140, 160} {
		if i > 0 {
			j.push(uint16(i), []byte("packet"), base.Add(time.Duration(i*20)*time.Millisecond))
		}
		d := playAndCommit(j, base.Add(at*time.Millisecond), 960)
		if d.action != audioJitterPlay {
			t.Fatalf("packet %d: %+v, want play", i, d)
		}
		if len(j.pending) != 0 {
			t.Fatalf("packet %d left played data in the reorder map: %d entries", i, len(j.pending))
		}
	}

	// After many clean packets, a later loss burst must not walk history and
	// report already-played packets as late.
	j.push(100, []byte("future"), base.Add(300*time.Millisecond))
	lateBefore := j.stats.late
	for _, at := range []time.Duration{180, 200, 220} {
		if d := playAndCommit(j, base.Add(at*time.Millisecond), 0); d.action != audioJitterPLC {
			t.Fatalf("at %v: got action %v, want PLC", at, d.action)
		}
	}
	if d := playAndCommit(j, base.Add(240*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 100 {
		t.Fatalf("after history: %+v, want play seq 100", d)
	}
	if j.stats.late != lateBefore {
		t.Fatalf("lost-packet handling counted played history as late: before=%d after=%d", lateBefore, j.stats.late)
	}
}

func TestAudioJitterSequenceWrapAndResync(t *testing.T) {
	base := time.Unix(7000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	for i, seq := range []uint16{65534, 65535, 0, 1} {
		j.push(seq, []byte{byte(i)}, base)
	}
	for i, at := range []time.Duration{100, 120, 140, 160} {
		d := playAndCommit(j, base.Add(at*time.Millisecond), 960)
		if d.action != audioJitterPlay || d.seq != []uint16{65534, 65535, 0, 1}[i] {
			t.Fatalf("wrap slot %d: %+v", i, d)
		}
	}
	if j.stats.plcFrames != 0 {
		t.Fatalf("sequence wrap caused %d PLC frames", j.stats.plcFrames)
	}

	// A sender restart / long interruption with a large sequence jump should
	// begin a fresh epoch instead of emitting seconds of concealment.
	j.push(500, []byte("new"), base.Add(200*time.Millisecond))
	if j.stats.resyncs != 1 {
		t.Fatalf("large jump resyncs = %d, want 1", j.stats.resyncs)
	}
	if d := j.next(base.Add(299 * time.Millisecond)); d.action != audioJitterWait {
		t.Fatalf("fresh epoch ignored jitter delay: action %v", d.action)
	}
	if d := playAndCommit(j, base.Add(300*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 500 {
		t.Fatalf("after large jump: %+v, want play seq 500", d)
	}
}

func TestAudioJitterDuplicatesAreIgnored(t *testing.T) {
	base := time.Unix(8000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.push(0, []byte("a"), base)
	j.push(0, []byte("duplicate"), base.Add(10*time.Millisecond))
	if j.stats.duplicates != 1 {
		t.Fatalf("duplicates = %d, want 1", j.stats.duplicates)
	}
	d := playAndCommit(j, base.Add(100*time.Millisecond), 960)
	if string(d.payload) != "a" {
		t.Fatalf("duplicate overwrote queued payload: %q", d.payload)
	}
	// Re-arrival after playout is too late to use.
	j.push(0, []byte("late"), base.Add(110*time.Millisecond))
	if j.stats.late != 1 {
		t.Fatalf("late = %d, want 1", j.stats.late)
	}
}

func TestAudioJitterReanchorsOutOfOrderStart(t *testing.T) {
	base := time.Unix(11000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.push(10, []byte("ten"), base)
	j.push(9, []byte("nine"), base.Add(30*time.Millisecond))
	j.push(8, []byte("eight"), base.Add(40*time.Millisecond))

	for i, want := range []struct {
		at   time.Duration
		seq  uint16
		text string
	}{{100, 8, "eight"}, {120, 9, "nine"}, {140, 10, "ten"}} {
		d := j.next(base.Add(want.at * time.Millisecond))
		if d.action != audioJitterPlay || d.seq != want.seq || string(d.payload) != want.text {
			t.Fatalf("start slot %d: got %+v, want play seq %d (%q)", i, d, want.seq, want.text)
		}
		j.commit(960, false)
	}
	if j.stats.late != 0 {
		t.Fatalf("out-of-order start packets were dropped as late: %d", j.stats.late)
	}
	if j.stats.reordered < 2 {
		t.Fatalf("reordered = %d, want at least 2 start packets repaired", j.stats.reordered)
	}

	// Once playback has begun, an older packet must not rewind the cursor.
	j.push(7, []byte("too-late"), base.Add(150*time.Millisecond))
	if j.stats.late != 1 {
		t.Fatalf("late after playout start = %d, want 1", j.stats.late)
	}
}

type jitterArrival struct {
	at  time.Duration
	seq uint16
	val byte
}

// driveJitter models audioIn: push packets with their arrival timestamps while
// ticking next/commit at a fixed playout cadence. It returns Play and PLC
// decisions in order together with the tick time of each. observe, when
// non-nil, runs at the end of every tick.
func driveJitter(j *audioJitter, base time.Time, arrivals []jitterArrival, tick time.Duration, samples int, end time.Duration, observe func(time.Duration)) (plays []audioJitterDecision, playAt []time.Duration, plcAt []time.Duration) {
	ordered := append([]jitterArrival(nil), arrivals...)
	sort.SliceStable(ordered, func(a, b int) bool { return ordered[a].at < ordered[b].at })
	idx := 0
	for t := time.Duration(0); t <= end; t += tick {
		for idx < len(ordered) && ordered[idx].at <= t {
			j.push(ordered[idx].seq, []byte{ordered[idx].val}, base.Add(ordered[idx].at))
			idx++
		}
		switch d := j.next(base.Add(t)); d.action {
		case audioJitterPlay:
			plays = append(plays, d)
			playAt = append(playAt, t)
			j.commit(samples, false)
		case audioJitterPLC:
			plcAt = append(plcAt, t)
			j.commit(0, true)
		}
		if observe != nil {
			observe(t)
		}
	}
	return plays, playAt, plcAt
}

func TestAudioJitterAdaptiveStartsAtSixtyMilliseconds(t *testing.T) {
	base := time.Unix(20000, 0)
	j := newAdaptiveAudioJitter()
	s := j.snapshot()
	if !s.Adaptive || s.CurrentDelayMs != 60 || s.TargetDelayMs != 60 ||
		s.MinDelayMs != 60 || s.MaxDelayMs != 140 ||
		s.MinObservedMs != 60 || s.MaxObservedMs != 60 {
		t.Fatalf("initial adaptive snapshot = %+v, want adaptive 60..140 starting at 60", s)
	}
	j.push(0, []byte("a"), base)
	if d := j.next(base.Add(59 * time.Millisecond)); d.action != audioJitterWait {
		t.Fatalf("adaptive buffer played before its 60 ms initial delay: %+v", d)
	}
	if d := playAndCommit(j, base.Add(60*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first adaptive slot: %+v, want play seq 0 at 60 ms", d)
	}
	if got := j.snapshot(); got.DelayUps != 0 || got.DelayDowns != 0 || got.PLCFrames != 0 || got.Accepted != 1 {
		t.Fatalf("a clean first packet must not adapt or conceal: %+v", got)
	}

	// The fixed-delay constructor keeps its old contract and never adapts.
	f := newAudioJitter(100 * time.Millisecond)
	if fs := f.snapshot(); fs.Adaptive || fs.CurrentDelayMs != 100 || fs.TargetDelayMs != 100 || fs.MinDelayMs != 100 || fs.MaxDelayMs != 100 {
		t.Fatalf("fixed snapshot = %+v, want non-adaptive 100 ms", fs)
	}
	f.push(0, []byte("a"), base)
	if d := f.next(base.Add(99 * time.Millisecond)); d.action != audioJitterWait {
		t.Fatalf("fixed jitter played before 100 ms: %+v", d)
	}
}

func TestAudioJitterAdaptiveRaisesOnInstabilityAndCapsAt140(t *testing.T) {
	base := time.Unix(21000, 0)
	ms := func(n int) time.Time { return base.Add(time.Duration(n) * time.Millisecond) }
	j := newAdaptiveAudioJitter()

	j.push(0, []byte("p0"), ms(0))
	if d := playAndCommit(j, ms(60), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first slot: %+v, want play seq 0", d)
	}

	// Seq 2 arrives before seq 1, then seq 4 before seq 3. Both are repaired
	// before their slots; the first reorder raises 60->80 and moves nextAt from
	// 80 ms to 100 ms, the second lands inside the 200 ms cooldown and must not
	// stack another step.
	j.push(2, []byte("p2"), ms(65))
	j.push(1, []byte("p1"), ms(66))
	if s := j.snapshot(); s.TargetDelayMs != 80 || s.CurrentDelayMs != 80 || s.DelayUps != 1 || s.Reordered != 1 {
		t.Fatalf("after first reorder: %+v, want target/current 80 ms with one up step", s)
	}
	j.push(4, []byte("p4"), ms(67))
	j.push(3, []byte("p3"), ms(68))
	if s := j.snapshot(); s.TargetDelayMs != 80 || s.DelayUps != 1 || s.Reordered != 2 {
		t.Fatalf("second reorder inside cooldown stacked a step: %+v", s)
	}
	if d := j.next(ms(99)); d.action != audioJitterWait {
		t.Fatalf("reorder expansion did not delay nextAt to 100 ms: %+v", d)
	}
	for i, want := range []struct {
		at  int
		seq uint16
	}{{100, 1}, {120, 2}, {140, 3}, {160, 4}} {
		d := playAndCommit(j, ms(want.at), 960)
		if d.action != audioJitterPlay || d.seq != want.seq {
			t.Fatalf("slot %d at %d ms: %+v, want play seq %d", i, want.at, d, want.seq)
		}
	}
	if s := j.snapshot(); s.PLCFrames != 0 || s.Late != 0 || s.Resyncs != 0 || s.Accepted != 5 || s.TargetDelayMs != 80 {
		t.Fatalf("expanded playout lost/duplicated packets or concealed: %+v", s)
	}

	// Spaced disturbances keep stepping 80 -> 100 -> 120 -> 140 and then stop.
	j.push(0, []byte("late-0"), ms(300)) // below the cursor: late, outside cooldown
	if s := j.snapshot(); s.TargetDelayMs != 100 || s.DelayUps != 2 || s.Late != 1 {
		t.Fatalf("late packet at 300 ms: %+v, want target 100 ms and one late", s)
	}
	if !j.nextAt.Equal(ms(200)) {
		t.Fatalf("late expansion: nextAt = %v, want 200 ms", j.nextAt)
	}
	if d := j.next(ms(520)); d.action != audioJitterPLC || d.seq != 5 {
		t.Fatalf("gap at 520 ms: %+v, want PLC for seq 5", d)
	}
	j.commit(0, true)
	if s := j.snapshot(); s.TargetDelayMs != 120 || s.DelayUps != 3 || s.PLCFrames != 1 {
		t.Fatalf("PLC at 520 ms: %+v, want target 120 ms", s)
	}
	if !j.nextAt.Equal(ms(240)) {
		t.Fatalf("PLC expansion: nextAt = %v, want 240 ms (200 ms + 20 ms expansion + 20 ms PLC frame)", j.nextAt)
	}
	j.push(1, []byte("late-1"), ms(740))
	if s := j.snapshot(); s.TargetDelayMs != 140 || s.DelayUps != 4 || s.Late != 2 {
		t.Fatalf("late packet at 740 ms: %+v, want cap 140 ms", s)
	}
	if !j.nextAt.Equal(ms(260)) {
		t.Fatalf("late expansion: nextAt = %v, want 260 ms", j.nextAt)
	}
	j.push(2, []byte("late-2"), ms(960))
	s := j.snapshot()
	if s.TargetDelayMs != 140 || s.CurrentDelayMs != 140 || s.DelayUps != 4 || s.Late != 3 || s.DelayDowns != 0 {
		t.Fatalf("target exceeded 140 ms cap: %+v", s)
	}
	if s.MinObservedMs != 60 || s.MaxObservedMs != 140 || s.MinDelayMs != 60 || s.MaxDelayMs != 140 {
		t.Fatalf("observed delay range = %d..%d, want 60..140", s.MinObservedMs, s.MaxObservedMs)
	}
	for _, want := range []string{"adaptive=true", "current=140ms", "target=140ms", "range=60..140ms", "observed=60..140ms", "reordered=2", "late=3", "plc=1", "up=4", "down=0"} {
		if !strings.Contains(s.String(), want) {
			t.Fatalf("snapshot string %q missing %q", s.String(), want)
		}
	}
}

func TestAudioJitterAdaptiveDecaysOnStableStreamWithoutLoss(t *testing.T) {
	base := time.Unix(22000, 0)
	ms := func(n int) time.Time { return base.Add(time.Duration(n) * time.Millisecond) }
	j := newAdaptiveAudioJitter()
	j.push(0, []byte("p0"), ms(0))
	if d := playAndCommit(j, ms(60), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first slot: %+v, want play seq 0", d)
	}
	// Four late packets spaced 220 ms apart lift the target one 20 ms step at
	// a time all the way to the 140 ms cap.
	for _, at := range []int{100, 320, 540, 760} {
		j.push(0, []byte("late"), ms(at))
	}
	if s := j.snapshot(); s.TargetDelayMs != 140 || s.DelayUps != 4 || s.Late != 4 {
		t.Fatalf("raising to cap: %+v, want target 140 ms after four late packets", s)
	}

	// Start a clean epoch. The learned target survives the pause, so the new
	// utterance anchors at 140 ms and then walks down 140 -> 60 at 10 ms per
	// 50 clean frames (8 steps / 400 frames).
	j.reset()
	if s := j.snapshot(); s.TargetDelayMs != 140 || s.CurrentDelayMs != 140 || s.StableFrames != 0 || s.Late != 4 {
		t.Fatalf("after reset: %+v, want target 140 ms preserved and counters kept", s)
	}
	const frames = 420
	const epochAt = 2000 * time.Millisecond
	arrivals := make([]jitterArrival, 0, frames)
	for i := 0; i < frames; i++ {
		arrivals = append(arrivals, jitterArrival{at: time.Duration(i*20) * time.Millisecond, seq: uint16(1000 + i), val: byte(i)})
	}
	epochBase := base.Add(epochAt)
	// Stop right after the last packet is committed: the sender has no more
	// audio to send, so ticks beyond 8440 ms would legitimately conceal the
	// end-of-stream gap and are not part of this run.
	plays, playAt, plcAt := driveJitter(j, epochBase, arrivals, audioJitterTick, 960, 8450*time.Millisecond, nil)
	if len(plcAt) != 0 {
		t.Fatalf("clean adaptive stream concealed %d frames: %v", len(plcAt), plcAt)
	}
	if len(plays) != frames {
		t.Fatalf("played %d frames, want %d (packet loss during adaptation)", len(plays), frames)
	}
	for i, d := range plays {
		if d.action != audioJitterPlay || d.seq != uint16(1000+i) || len(d.payload) != 1 || d.payload[0] != byte(i) {
			t.Fatalf("play[%d] = %+v, want seq %d payload [%d]", i, d, 1000+i, byte(i))
		}
		steps := i / audioJitterAdaptiveStableFrames
		if steps > 8 {
			steps = 8
		}
		wantAt := time.Duration(140+20*i-10*steps) * time.Millisecond
		if playAt[i] != wantAt {
			t.Fatalf("play[%d] at %v, want %v (catch-up schedule after stable reductions)", i, playAt[i], wantAt)
		}
		if i > 0 && playAt[i] <= playAt[i-1] {
			t.Fatalf("playout clock not monotonic at frame %d: %v after %v", i, playAt[i], playAt[i-1])
		}
	}
	s := j.snapshot()
	if s.CurrentDelayMs != 60 || s.TargetDelayMs != 60 || s.DelayDowns != 8 || s.DelayUps != 4 {
		t.Fatalf("end of stable run: %+v, want current/target 60 ms with 8 down steps", s)
	}
	if s.MinObservedMs != 60 || s.MaxObservedMs != 140 {
		t.Fatalf("observed range = %d..%d ms, want 60..140", s.MinObservedMs, s.MaxObservedMs)
	}
	if s.Accepted != 1+frames || s.Late != 4 || s.Reordered != 0 || s.Duplicates != 0 || s.PLCFrames != 0 || s.Resyncs != 0 {
		t.Fatalf("counters after clean run: %+v", s)
	}
	if s.StableFrames != 20 {
		t.Fatalf("stable frames after last reduction = %d, want 20", s.StableFrames)
	}
}

func TestAudioJitterAdaptivePLCExpansionPreservesFrameLength(t *testing.T) {
	base := time.Unix(23000, 0)
	ms := func(n int) time.Time { return base.Add(time.Duration(n) * time.Millisecond) }
	j := newAdaptiveAudioJitter()
	j.push(0, []byte("sixty-a"), base)
	j.push(2, []byte("sixty-c"), base)

	if d := playAndCommit(j, ms(60), 2880); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first 60 ms frame: %+v, want play seq 0", d)
	}
	if got := j.lastDurSamples(); got != 2880 {
		t.Fatalf("lastDurSamples after 60 ms frame = %d, want 2880", got)
	}
	// Seq 1 is lost. PLC at 120 ms must request the previous 60 ms frame size,
	// raise the target 60 -> 80 and push the next slot from 180 ms to 200 ms.
	d := j.next(ms(120))
	if d.action != audioJitterPLC || d.seq != 1 || d.samples != 2880 {
		t.Fatalf("adaptive PLC: %+v, want PLC seq 1 with 2880 samples", d)
	}
	j.commit(0, true)
	if s := j.snapshot(); s.TargetDelayMs != 80 || s.CurrentDelayMs != 80 || s.DelayUps != 1 || s.PLCFrames != 1 {
		t.Fatalf("after PLC: %+v, want target 80 ms with one up step", s)
	}
	if !j.nextAt.Equal(ms(200)) {
		t.Fatalf("PLC expansion: nextAt = %v, want 200 ms (180 ms + 20 ms expansion)", j.nextAt)
	}
	if d := j.next(ms(199)); d.action != audioJitterWait {
		t.Fatalf("expanded slot played before 200 ms: %+v", d)
	}
	// Seq 2 was already queued and now plays at the expanded slot; the 60 ms
	// frame length is preserved for the slots that follow.
	if d := playAndCommit(j, ms(200), 2880); d.action != audioJitterPlay || d.seq != 2 {
		t.Fatalf("expanded slot: %+v, want play seq 2 at 200 ms", d)
	}
	if !j.nextAt.Equal(ms(260)) {
		t.Fatalf("after 60 ms frame at 200 ms: nextAt = %v, want 260 ms", j.nextAt)
	}
	j.push(3, []byte("sixty-d"), ms(215))
	if d := j.next(ms(259)); d.action != audioJitterWait {
		t.Fatalf("60 ms frame slot was shortened: %+v", d)
	}
	if d := playAndCommit(j, ms(260), 2880); d.action != audioJitterPlay || d.seq != 3 {
		t.Fatalf("following slot: %+v, want play seq 3 at 260 ms", d)
	}

	// A second loss 210 ms later (outside the upward cooldown) conceals again
	// with 60 ms and lifts the target to 100 ms without delaying valid packets.
	if d := playAndCommit(j, ms(330), 0); d.action != audioJitterPLC || d.seq != 4 || d.samples != 2880 {
		t.Fatalf("second adaptive PLC: %+v, want PLC seq 4 with 2880 samples", d)
	}
	if !j.nextAt.Equal(ms(400)) {
		t.Fatalf("second PLC expansion: nextAt = %v, want 400 ms", j.nextAt)
	}
	j.push(5, []byte("sixty-f"), ms(340))
	if d := playAndCommit(j, ms(400), 2880); d.action != audioJitterPlay || d.seq != 5 {
		t.Fatalf("after second loss: %+v, want play seq 5 at 400 ms", d)
	}
	if d := j.next(ms(459)); d.action != audioJitterWait {
		t.Fatalf("60 ms frame length lost after adaptive PLC: %+v", d)
	}

	s := j.snapshot()
	if s.PLCFrames != 2 || s.DelayUps != 2 || s.CurrentDelayMs != 100 || s.TargetDelayMs != 100 {
		t.Fatalf("final adaptive PLC state: %+v, want 2 PLC, target 100 ms", s)
	}
	if s.Accepted != 4 || s.Late != 0 || s.Reordered != 0 || s.Resyncs != 0 {
		t.Fatalf("valid packets lost during adaptive PLC expansion: %+v", s)
	}
	if s.MaxObservedMs != 100 || s.MinObservedMs != 60 {
		t.Fatalf("observed range = %d..%d ms, want 60..100", s.MinObservedMs, s.MaxObservedMs)
	}
}

func TestAudioJitterAdaptiveSequenceWrapAndDuplicates(t *testing.T) {
	base := time.Unix(24000, 0)
	ms := func(n int) time.Time { return base.Add(time.Duration(n) * time.Millisecond) }
	j := newAdaptiveAudioJitter()
	seqs := []uint16{65534, 65535, 0, 1}
	payloads := []string{"a", "b", "c", "d"}
	for i, seq := range seqs {
		j.push(seq, []byte(payloads[i]), base)
	}
	j.push(0, []byte("duplicate-c"), ms(10))
	if s := j.snapshot(); s.Duplicates != 1 || s.Accepted != 4 || s.Reordered != 0 || s.TargetDelayMs != 60 {
		t.Fatalf("duplicate before wrap playout: %+v, want one duplicate, no adaptation", s)
	}
	for i, at := range []int{60, 80, 100, 120} {
		d := playAndCommit(j, ms(at), 960)
		if d.action != audioJitterPlay || d.seq != seqs[i] || string(d.payload) != payloads[i] {
			t.Fatalf("wrap slot %d at %d ms: %+v, want seq %d payload %q", i, at, d, seqs[i], payloads[i])
		}
	}
	if s := j.snapshot(); s.PLCFrames != 0 || s.Late != 0 || s.Resyncs != 0 || s.Reordered != 0 || s.TargetDelayMs != 60 {
		t.Fatalf("sequence wrap disturbed adaptive playout: %+v", s)
	}
	// 65535 was already played at 80 ms; across the wrap it is still late.
	j.push(65535, []byte("late-b"), ms(130))
	s := j.snapshot()
	if s.Late != 1 || s.TargetDelayMs != 80 || s.CurrentDelayMs != 80 || s.DelayUps != 1 {
		t.Fatalf("late packet across wrap: %+v, want late=1 and target 80 ms", s)
	}
	if s.Accepted != 4 || s.Duplicates != 1 {
		t.Fatalf("late duplicate changed accept/duplicate counters: %+v", s)
	}
}

func TestAudioJitterAdaptiveLongLossBurstAndResync(t *testing.T) {
	base := time.Unix(25000, 0)
	ms := func(n int) time.Time { return base.Add(time.Duration(n) * time.Millisecond) }
	j := newAdaptiveAudioJitter()
	j.push(0, []byte("first"), base)
	j.push(10, []byte("resume"), base)

	if d := playAndCommit(j, ms(60), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first slot: %+v, want play seq 0", d)
	}
	// Three missing frames are concealed with the usual budget. The first PLC
	// raises the target 60 -> 80 and moves the next slot from 80 ms to 120 ms;
	// the other two are inside the cooldown and must not stack steps.
	for i, want := range []struct {
		at, next int
		seq      uint16
	}{{80, 120, 1}, {120, 140, 2}, {140, 160, 3}} {
		d := playAndCommit(j, ms(want.at), 0)
		if d.action != audioJitterPLC || d.seq != want.seq || d.samples != 960 {
			t.Fatalf("concealment %d at %d ms: %+v, want PLC seq %d with 960 samples", i, want.at, d, want.seq)
		}
		if !j.nextAt.Equal(ms(want.next)) {
			t.Fatalf("after PLC %d: nextAt = %v, want %d ms", i, j.nextAt, want.next)
		}
	}
	if s := j.snapshot(); s.PLCFrames != 3 || s.DelayUps != 1 || s.TargetDelayMs != 80 || s.CurrentDelayMs != 80 {
		t.Fatalf("three-frame loss: %+v, want 3 PLC, one up step, target 80 ms", s)
	}
	// The loss burst is longer than the PLC budget: the buffer skips the rest
	// of the hole and resumes at the first queued packet, still counting one
	// resync and without dropping the valid packet.
	d := playAndCommit(j, ms(160), 960)
	if d.action != audioJitterPlay || d.seq != 10 {
		t.Fatalf("after loss burst: %+v, want play seq 10", d)
	}
	if !j.nextAt.Equal(ms(180)) {
		t.Fatalf("after resume: nextAt = %v, want 180 ms", j.nextAt)
	}
	if s := j.snapshot(); s.PLCFrames != 3 || s.Resyncs != 1 || s.Late != 0 || s.Accepted != 2 || s.TargetDelayMs != 80 {
		t.Fatalf("long-loss resync state: %+v", s)
	}

	// A sender restart (large sequence jump) starts a fresh epoch at the
	// current 80 ms target and keeps the existing resync semantics.
	j.push(500, []byte("new"), ms(300))
	if s := j.snapshot(); s.Resyncs != 2 || s.Accepted != 3 || s.TargetDelayMs != 80 {
		t.Fatalf("large jump resync: %+v, want resyncs=2 and target 80 ms preserved", s)
	}
	if !j.nextAt.Equal(ms(380)) {
		t.Fatalf("large jump anchor: nextAt = %v, want 380 ms (300 ms + current 80 ms target)", j.nextAt)
	}
	if d := j.next(ms(379)); d.action != audioJitterWait {
		t.Fatalf("fresh adaptive epoch played before current target: %+v", d)
	}
	if d := playAndCommit(j, ms(380), 960); d.action != audioJitterPlay || d.seq != 500 {
		t.Fatalf("after large jump: %+v, want play seq 500", d)
	}
	if s := j.snapshot(); s.TargetDelayMs != 80 || s.CurrentDelayMs != 80 || s.Resyncs != 2 || s.PLCFrames != 3 || s.DelayUps != 1 {
		t.Fatalf("final long-loss/resync state: %+v", s)
	}
}

func TestAudioJitterAdaptiveDownCooldown(t *testing.T) {
	base := time.Unix(26000, 0)
	ms := func(n int) time.Time { return base.Add(time.Duration(n) * time.Millisecond) }
	j := newAdaptiveAudioJitter()
	j.push(0, []byte("seed"), base)
	if d := playAndCommit(j, ms(60), 960); d.action != audioJitterPlay {
		t.Fatalf("seed slot: %+v, want play", d)
	}
	// Raise the target to 80 ms and start a clean epoch anchored at 80 ms.
	j.push(0, []byte("late"), ms(100))
	if s := j.snapshot(); s.TargetDelayMs != 80 || s.DelayUps != 1 || s.Late != 1 {
		t.Fatalf("raise to 80 ms: %+v", s)
	}
	j.reset()

	// 2 ms frames make 50 clean frames pass in 100 ms, i.e. before the 200 ms
	// downward cooldown. The first reduction (80 -> 70) is allowed at 178 ms;
	// the next 50-frame threshold at ~278 ms must be held off until 378 ms.
	const frames = 161
	arrivals := make([]jitterArrival, 0, frames)
	for i := 0; i < frames; i++ {
		arrivals = append(arrivals, jitterArrival{at: time.Duration(i*2) * time.Millisecond, seq: uint16(1000 + i), val: byte(i)})
	}
	epochBase := base.Add(time.Second)
	var at300, at400 audioJitterSnapshot
	plays, _, plcAt := driveJitter(j, epochBase, arrivals, 2*time.Millisecond, 96, 400*time.Millisecond, func(t time.Duration) {
		switch t {
		case 300 * time.Millisecond:
			at300 = j.snapshot()
		case 400 * time.Millisecond:
			at400 = j.snapshot()
		}
	})
	if len(plcAt) != 0 || len(plays) != frames {
		t.Fatalf("2 ms clean stream: %d plays, %d PLC (want %d plays, 0 PLC)", len(plays), len(plcAt), frames)
	}
	for i, d := range plays {
		if d.action != audioJitterPlay || d.seq != uint16(1000+i) {
			t.Fatalf("play[%d] = %+v, want seq %d", i, d, 1000+i)
		}
	}
	if at300.DelayDowns != 1 || at300.TargetDelayMs != 70 || at300.CurrentDelayMs != 70 {
		t.Fatalf("at 300 ms (100 ms after first reduction): %+v, want target still held at 70 ms", at300)
	}
	if at400.DelayDowns != 2 || at400.TargetDelayMs != 60 || at400.CurrentDelayMs != 60 {
		t.Fatalf("at 400 ms (200 ms after first reduction): %+v, want target 60 ms", at400)
	}
	s := j.snapshot()
	if s.DelayDowns != 2 || s.DelayUps != 1 || s.CurrentDelayMs != 60 || s.TargetDelayMs != 60 || s.MinObservedMs != 60 || s.MaxObservedMs != 80 || s.PLCFrames != 0 || s.Late != 1 || s.Resyncs != 0 {
		t.Fatalf("final down-cooldown state: %+v", s)
	}
}

func TestAudioJitterSnapshotString(t *testing.T) {
	j := newAdaptiveAudioJitter()
	j.push(0, []byte("a"), time.Unix(27000, 0))
	s := j.snapshot()
	text := s.String()
	if !strings.Contains(text, "current=60ms") || !strings.Contains(text, "target=60ms") {
		t.Fatalf("snapshot String = %q, missing delay fields", text)
	}
	if got := j.dumpStats(); got != text {
		t.Fatalf("dumpStats = %q, want %q", got, text)
	}
}

func TestAudioJitterFECRecoversIsolatedLossWithoutConsumingNext(t *testing.T) {
	base := time.Unix(30000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.enableFEC()
	j.push(0, []byte("a"), base)
	j.push(2, []byte("c"), base.Add(10*time.Millisecond))

	if d := playAndCommit(j, base.Add(100*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first slot: %+v, want play seq 0", d)
	}
	d := j.next(base.Add(120 * time.Millisecond))
	if d.action != audioJitterFEC || d.seq != 1 || string(d.payload) != "c" || d.samples != 960 {
		t.Fatalf("gap slot: %+v, want FEC seq 1 using the following payload c with 960 samples", d)
	}
	// The decision is not a commit: it must not consume the reference packet
	// or record statistics before the caller has decoded it.
	if _, ok := j.pending[2]; !ok || len(j.pending) != 1 {
		t.Fatalf("FEC decision consumed the reference packet: pending=%d", len(j.pending))
	}
	if s := j.snapshot(); s.FECAttempts != 0 || s.FECFrames != 0 || s.PLCFrames != 0 {
		t.Fatalf("next() changed FEC/PLC counters before commit: %+v", s)
	}

	// commitFEC advances only the missing slot; packet 2 is still owed its slot.
	j.commitFEC(960, true)
	s := j.snapshot()
	if s.FECAttempts != 1 || s.FECFrames != 1 || s.FECFallbacks != 0 || s.PLCFrames != 0 {
		t.Fatalf("after FEC commit: %+v, want 1 attempt, 1 recovered frame, 0 PLC", s)
	}
	if !j.nextAt.Equal(base.Add(140 * time.Millisecond)) {
		t.Fatalf("after FEC commit: nextAt = %v, want 140 ms", j.nextAt)
	}
	if len(j.pending) != 1 {
		t.Fatalf("FEC commit consumed the reference packet: pending=%d", len(j.pending))
	}
	if d := playAndCommit(j, base.Add(140*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 2 || string(d.payload) != "c" {
		t.Fatalf("reference slot: %+v, want play seq 2 (c) exactly once", d)
	}
	if len(j.pending) != 0 {
		t.Fatalf("reference packet was not consumed by its own play slot: pending=%d", len(j.pending))
	}
	// The slot after the reference is an ordinary tail loss, not a replay.
	d = j.next(base.Add(160 * time.Millisecond))
	if d.action != audioJitterPLC || d.seq != 3 || d.samples != 960 {
		t.Fatalf("tail after FEC: %+v, want PLC seq 3 with 960 samples", d)
	}
	if s := j.snapshot(); s.FECAttempts != 1 || s.FECFrames != 1 || s.PLCFrames != 0 || s.Accepted != 2 || s.Late != 0 || s.Duplicates != 0 || s.Resyncs != 0 {
		t.Fatalf("unexpected state before tail commit: %+v", s)
	}
	j.commit(0, true)
	if s := j.snapshot(); s.PLCFrames != 1 || s.FECAttempts != 1 || s.FECFrames != 1 {
		t.Fatalf("tail PLC must not be counted as FEC fallback: %+v", s)
	}
}

func TestAudioJitterFECMixedStreamOrdering(t *testing.T) {
	base := time.Unix(31000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.enableFEC()
	// Isolated losses at seq 2 and seq 5; every other packet is present.
	for _, s := range []struct {
		seq uint16
		val byte
	}{{0, 'a'}, {1, 'b'}, {3, 'd'}, {4, 'e'}, {6, 'g'}, {7, 'h'}} {
		j.push(s.seq, []byte{s.val}, base.Add(time.Duration(s.seq)*20*time.Millisecond))
	}
	type want struct {
		action audioJitterAction
		seq    uint16
		val    byte
	}
	expected := []want{
		{audioJitterPlay, 0, 'a'}, {audioJitterPlay, 1, 'b'},
		{audioJitterFEC, 2, 'd'}, {audioJitterPlay, 3, 'd'},
		{audioJitterPlay, 4, 'e'},
		{audioJitterFEC, 5, 'g'}, {audioJitterPlay, 6, 'g'},
		{audioJitterPlay, 7, 'h'},
	}
	for i, w := range expected {
		d := j.next(base.Add(time.Duration(100+20*i) * time.Millisecond))
		if d.action != w.action || d.seq != w.seq || len(d.payload) != 1 || d.payload[0] != w.val {
			t.Fatalf("slot %d: got %+v payload %q, want action %v seq %d payload %q", i, d, d.payload, w.action, w.seq, w.val)
		}
		switch d.action {
		case audioJitterPlay:
			j.commit(960, false)
		case audioJitterFEC:
			j.commitFEC(960, true)
		default:
			t.Fatalf("slot %d: unexpected action %v", i, d.action)
		}
	}
	s := j.snapshot()
	if s.FECAttempts != 2 || s.FECFrames != 2 || s.FECFallbacks != 0 || s.PLCFrames != 0 {
		t.Fatalf("isolated losses: %+v, want 2 FEC frames and no PLC", s)
	}
	if s.Accepted != 6 || s.Resyncs != 0 || s.Late != 0 || s.Duplicates != 0 || len(j.pending) != 0 {
		t.Fatalf("mixed stream state: %+v pending=%d", s, len(j.pending))
	}
}

func TestAudioJitterFECConsecutiveLossFallsBackToPLC(t *testing.T) {
	base := time.Unix(32000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.enableFEC()
	// Seq 2 and 3 are both lost. Although packet 4 is already queued when seq 3
	// is missing, only an isolated loss may use FEC: the gap already emitted
	// PLC for seq 2, so seq 3 must also conceal with PLC.
	j.push(0, []byte("a"), base)
	j.push(1, []byte("b"), base)
	j.push(4, []byte("e"), base)
	j.push(5, []byte("f"), base)

	for i, at := range []time.Duration{100, 120} {
		d := playAndCommit(j, base.Add(at*time.Millisecond), 960)
		if d.action != audioJitterPlay || d.seq != uint16(i) {
			t.Fatalf("leading slot %d: %+v, want play seq %d", i, d, i)
		}
	}
	for i, at := range []time.Duration{140, 160} {
		d := j.next(base.Add(at * time.Millisecond))
		if d.action != audioJitterPLC || d.seq != uint16(2+i) || d.samples != 960 {
			t.Fatalf("burst slot %d: %+v, want PLC seq %d with 960 samples", i, d, 2+i)
		}
		if d.action == audioJitterFEC {
			t.Fatalf("consecutive loss slot %d used FEC", i)
		}
		j.commit(0, true)
	}
	for i, at := range []time.Duration{180, 200} {
		d := playAndCommit(j, base.Add(at*time.Millisecond), 960)
		if d.action != audioJitterPlay || d.seq != uint16(4+i) {
			t.Fatalf("resume slot %d: %+v, want play seq %d", i, d, 4+i)
		}
	}
	s := j.snapshot()
	if s.FECAttempts != 0 || s.FECFrames != 0 || s.FECFallbacks != 0 || s.PLCFrames != 2 {
		t.Fatalf("two-frame loss: %+v, want PLC only", s)
	}
	if s.Accepted != 4 || s.Resyncs != 0 || s.Late != 0 || s.Duplicates != 0 {
		t.Fatalf("two-frame loss changed other counters: %+v", s)
	}
}

func TestAudioJitterFECLongLossKeepsResync(t *testing.T) {
	base := time.Unix(33000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.enableFEC()
	// Seq 1..4 are lost while packet 5 is queued. FEC must not eat the PLC
	// budget: the original three-PLC-frame budget and resync path still apply.
	j.push(0, []byte("a"), base)
	j.push(5, []byte("f"), base)
	if d := playAndCommit(j, base.Add(100*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first slot: %+v, want play seq 0", d)
	}
	for i, at := range []time.Duration{120, 140, 160} {
		d := playAndCommit(j, base.Add(at*time.Millisecond), 0)
		if d.action != audioJitterPLC || d.seq != uint16(1+i) {
			t.Fatalf("concealment %d: %+v, want PLC seq %d", i, d, 1+i)
		}
	}
	d := playAndCommit(j, base.Add(180*time.Millisecond), 960)
	if d.action != audioJitterPlay || d.seq != 5 {
		t.Fatalf("after long loss: %+v, want play seq 5", d)
	}
	s := j.snapshot()
	if s.PLCFrames != 3 || s.Resyncs != 1 || s.FECAttempts != 0 || s.FECFrames != 0 || s.FECFallbacks != 0 {
		t.Fatalf("long loss state: %+v, want 3 PLC, 1 resync, no FEC", s)
	}
	if s.Accepted != 2 || s.Late != 0 || s.Duplicates != 0 {
		t.Fatalf("long loss changed accept/late counters: %+v", s)
	}
}

func TestAudioJitterFECDecodeFailureFallsBackToPLC(t *testing.T) {
	base := time.Unix(34000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.enableFEC()
	j.push(0, []byte("a"), base)
	j.push(2, []byte("c"), base)
	if d := playAndCommit(j, base.Add(100*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first slot: %+v, want play seq 0", d)
	}
	d := j.next(base.Add(120 * time.Millisecond))
	if d.action != audioJitterFEC || d.seq != 1 || string(d.payload) != "c" {
		t.Fatalf("gap slot: %+v, want FEC seq 1", d)
	}
	// The caller reports that decode_fec=1 failed/returned empty, so the slot
	// is concealed with PLC and the reference packet stays queued.
	j.commitFEC(0, false)
	s := j.snapshot()
	if s.FECAttempts != 1 || s.FECFrames != 0 || s.FECFallbacks != 1 || s.PLCFrames != 1 {
		t.Fatalf("after FEC fallback: %+v, want 1 attempt, 0 recovered, 1 fallback/PLC", s)
	}
	if !j.nextAt.Equal(base.Add(140 * time.Millisecond)) {
		t.Fatalf("after FEC fallback: nextAt = %v, want 140 ms", j.nextAt)
	}
	if d := playAndCommit(j, base.Add(140*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 2 || string(d.payload) != "c" {
		t.Fatalf("reference slot after fallback: %+v, want play seq 2 (c)", d)
	}
	s = j.snapshot()
	if s.FECAttempts != 1 || s.FECFrames != 0 || s.FECFallbacks != 1 || s.PLCFrames != 1 || s.Resyncs != 0 {
		t.Fatalf("after reference play: %+v, fallback must stay one PLC frame without resync", s)
	}
}

func TestAudioJitterAdaptiveFECRecoveryAndFallback(t *testing.T) {
	base := time.Unix(35000, 0)
	ms := func(n int) time.Time { return base.Add(time.Duration(n) * time.Millisecond) }

	// Successful FEC: the loss still lifts the adaptive target 60 -> 80 ms and
	// shifts the next slot by 20 ms, exactly like a PLC instability event, but
	// the frame is recovered rather than concealed.
	j := newAdaptiveAudioJitter()
	j.enableFEC()
	j.push(0, []byte("a"), ms(0))
	j.push(2, []byte("c"), ms(10))
	if d := playAndCommit(j, ms(60), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first slot: %+v, want play seq 0", d)
	}
	d := j.next(ms(80))
	if d.action != audioJitterFEC || d.seq != 1 || d.samples != 960 {
		t.Fatalf("gap slot: %+v, want FEC seq 1", d)
	}
	j.commitFEC(960, true)
	s := j.snapshot()
	if s.FECAttempts != 1 || s.FECFrames != 1 || s.FECFallbacks != 0 || s.PLCFrames != 0 {
		t.Fatalf("adaptive FEC stats: %+v", s)
	}
	if s.TargetDelayMs != 80 || s.CurrentDelayMs != 80 || s.DelayUps != 1 || s.StableFrames != 0 {
		t.Fatalf("adaptive FEC delay state: %+v, want target 80 ms with one up step and no clean frame counted", s)
	}
	if !j.nextAt.Equal(ms(120)) {
		t.Fatalf("adaptive FEC nextAt = %v, want 120 ms (80 + 20 up + 20 frame)", j.nextAt)
	}
	if d := j.next(ms(119)); d.action != audioJitterWait {
		t.Fatalf("adaptive FEC played reference early: %+v", d)
	}
	if d := playAndCommit(j, ms(120), 960); d.action != audioJitterPlay || d.seq != 2 || string(d.payload) != "c" {
		t.Fatalf("reference slot: %+v, want play seq 2 at 120 ms", d)
	}
	if s := j.snapshot(); s.PLCFrames != 0 || s.DelayUps != 1 || s.Accepted != 2 || s.Late != 0 || s.Duplicates != 0 || s.Resyncs != 0 {
		t.Fatalf("after adaptive FEC reference: %+v", s)
	}

	// Failed FEC decode: fallback must consume the PLC budget and adapt once,
	// not twice, and the reference packet must still play on the next slot.
	f := newAdaptiveAudioJitter()
	f.enableFEC()
	f.push(0, []byte("a"), ms(0))
	f.push(2, []byte("c"), ms(10))
	if d := playAndCommit(f, ms(60), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("fallback first slot: %+v", d)
	}
	d = f.next(ms(80))
	if d.action != audioJitterFEC || d.seq != 1 {
		t.Fatalf("fallback FEC slot: %+v", d)
	}
	f.commitFEC(0, false)
	s = f.snapshot()
	if s.FECAttempts != 1 || s.FECFrames != 0 || s.FECFallbacks != 1 || s.PLCFrames != 1 || s.DelayUps != 1 || s.TargetDelayMs != 80 {
		t.Fatalf("adaptive FEC fallback: %+v, want one PLC fallback and one 20 ms up step", s)
	}
	if d := playAndCommit(f, ms(120), 960); d.action != audioJitterPlay || d.seq != 2 || string(d.payload) != "c" {
		t.Fatalf("adaptive fallback reference: %+v, want play seq 2 at 120 ms", d)
	}
}

func TestAudioJitterFECVariableFrameLengths(t *testing.T) {
	// A 20 ms frame followed by an isolated loss: the FEC request must be 960
	// samples, then the 60 ms reference packet keeps its own 2880-sample slot.
	base := time.Unix(36000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.enableFEC()
	j.push(0, []byte("20ms"), base)
	j.push(2, []byte("60ms-ref"), base)
	if d := playAndCommit(j, base.Add(100*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("20 ms frame: %+v", d)
	}
	d := j.next(base.Add(120 * time.Millisecond))
	if d.action != audioJitterFEC || d.seq != 1 || d.samples != 960 {
		t.Fatalf("20 ms loss: %+v, want FEC with 960 samples", d)
	}
	j.commitFEC(960, true)
	if !j.nextAt.Equal(base.Add(140 * time.Millisecond)) {
		t.Fatalf("after 20 ms FEC: nextAt = %v, want 140 ms", j.nextAt)
	}
	if d := playAndCommit(j, base.Add(140*time.Millisecond), 2880); d.action != audioJitterPlay || d.seq != 2 {
		t.Fatalf("60 ms reference: %+v", d)
	}
	if !j.nextAt.Equal(base.Add(200 * time.Millisecond)) {
		t.Fatalf("after 60 ms reference: nextAt = %v, want 200 ms", j.nextAt)
	}
	if d := j.next(base.Add(200 * time.Millisecond)); d.action != audioJitterPLC || d.samples != 2880 {
		t.Fatalf("tail after 60 ms reference: %+v, want 2880-sample PLC", d)
	}

	// A 60 ms previous frame makes the missing slot 2880 samples; the FEC
	// request must match it, and a 20 ms reference packet then sets 960 again.
	k := newAudioJitter(100 * time.Millisecond)
	k.enableFEC()
	k.push(0, []byte("60ms"), base)
	k.push(2, []byte("20ms-ref"), base)
	if d := playAndCommit(k, base.Add(100*time.Millisecond), 2880); d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("60 ms frame: %+v", d)
	}
	if d := k.next(base.Add(160 * time.Millisecond)); d.action != audioJitterFEC || d.seq != 1 || d.samples != 2880 {
		t.Fatalf("60 ms loss: %+v, want FEC with 2880 samples", d)
	}
	k.commitFEC(2880, true)
	if !k.nextAt.Equal(base.Add(220 * time.Millisecond)) {
		t.Fatalf("after 60 ms FEC: nextAt = %v, want 220 ms", k.nextAt)
	}
	if d := playAndCommit(k, base.Add(220*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 2 {
		t.Fatalf("20 ms reference: %+v", d)
	}
	if d := k.next(base.Add(240 * time.Millisecond)); d.action != audioJitterPLC || d.samples != 960 {
		t.Fatalf("tail after 20 ms reference: %+v, want 960-sample PLC", d)
	}
}

func TestAudioJitterFECSequenceWrapLateAndDuplicate(t *testing.T) {
	base := time.Unix(37000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.enableFEC()
	j.push(65534, []byte("a"), base)
	j.push(0, []byte("c"), base.Add(10*time.Millisecond))
	if d := playAndCommit(j, base.Add(100*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 65534 {
		t.Fatalf("pre-wrap slot: %+v, want play seq 65534", d)
	}
	d := j.next(base.Add(120 * time.Millisecond))
	if d.action != audioJitterFEC || d.seq != 65535 || string(d.payload) != "c" || d.samples != 960 {
		t.Fatalf("wrap gap: %+v, want FEC seq 65535 from payload c", d)
	}
	// A duplicate of the queued reference packet is still ignored, and the FEC
	// reference lookup must follow 16-bit wrap (65535+1 == 0).
	j.push(0, []byte("duplicate"), base.Add(121*time.Millisecond))
	if s := j.snapshot(); s.Duplicates != 1 || s.Accepted != 2 {
		t.Fatalf("duplicate around FEC: %+v", s)
	}
	j.commitFEC(960, true)
	// The recovered packet arriving after its FEC slot is late, never replayed.
	j.push(65535, []byte("late-b"), base.Add(125*time.Millisecond))
	s := j.snapshot()
	if s.Late != 1 || s.FECAttempts != 1 || s.FECFrames != 1 || s.PLCFrames != 0 || s.Duplicates != 1 || s.Accepted != 2 {
		t.Fatalf("late arrival after FEC: %+v", s)
	}
	if d := playAndCommit(j, base.Add(140*time.Millisecond), 960); d.action != audioJitterPlay || d.seq != 0 || string(d.payload) != "c" {
		t.Fatalf("post-wrap reference: %+v, want play seq 0 (c) once", d)
	}
	if s := j.snapshot(); s.Resyncs != 0 || s.Reordered != 0 || len(j.pending) != 0 {
		t.Fatalf("wrap FEC disturbed playout: %+v pending=%d", s, len(j.pending))
	}
}

func TestAudioJitterSnapshotFECString(t *testing.T) {
	base := time.Unix(38000, 0)
	j := newAdaptiveAudioJitter()
	j.enableFEC()
	j.push(0, []byte("a"), base)
	j.push(2, []byte("c"), base)
	if d := playAndCommit(j, base.Add(60*time.Millisecond), 960); d.action != audioJitterPlay {
		t.Fatalf("first slot: %+v", d)
	}
	if d := j.next(base.Add(80 * time.Millisecond)); d.action != audioJitterFEC {
		t.Fatalf("gap slot: %+v, want FEC", d)
	}
	j.commitFEC(960, true)
	text := j.snapshot().String()
	for _, want := range []string{"fec_attempts=1", "fec_frames=1", "fec_fallbacks=0", "plc=0"} {
		if !strings.Contains(text, want) {
			t.Fatalf("snapshot String = %q, missing %q", text, want)
		}
	}
	if got := j.dumpStats(); got != text {
		t.Fatalf("dumpStats = %q, want %q", got, text)
	}
}
