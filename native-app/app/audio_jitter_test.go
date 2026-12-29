//go:build windows && soundnative

package main

import (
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
