//go:build windows && soundnative

package main

import (
	"fmt"
	"time"
)

// Remote voice needs a small playout buffer of its own. WebRTC delivers audio
// packets with network jitter and occasional reordering, while waveOut consumes
// PCM on a strict real-time clock. Without buffering, a late packet or a short
// burst of loss becomes an audible gap even when the sender is healthy.
const (
	audioJitterDelay    = 100 * time.Millisecond
	audioJitterTick     = 5 * time.Millisecond
	audioJitterMaxPLC   = 3
	audioJitterMaxFrame = 128
	audioJitterReanchor = 4
	audioJitterMaxDur   = 200 * time.Millisecond

	// newAdaptiveAudioJitter starts at the low end of the window (60 ms) so a
	// healthy call stays responsive. Reordering, late packets and PLC each
	// request one +20 ms step (at most once per upward cooldown), capped at
	// 140 ms. A run of clean packets requests one -10 ms step (at most once per
	// downward cooldown), never below 60 ms. The cooldowns keep a single burst
	// of loss/reordering from maxing the buffer out, and keep a short clean
	// window from collapsing it again.
	audioJitterAdaptiveMin          = 60 * time.Millisecond
	audioJitterAdaptiveMax          = 140 * time.Millisecond
	audioJitterAdaptiveUp           = 20 * time.Millisecond
	audioJitterAdaptiveDown         = 10 * time.Millisecond
	audioJitterAdaptiveStableFrames = 50
	audioJitterAdaptiveUpCooldown   = 200 * time.Millisecond
	audioJitterAdaptiveDownCooldown = 200 * time.Millisecond
)

type audioJitterAction uint8

const (
	audioJitterWait audioJitterAction = iota
	audioJitterPlay
	audioJitterPLC
	audioJitterFEC
	audioJitterIdle
)

type audioJitterDecision struct {
	action  audioJitterAction
	seq     uint16
	payload []byte // Play: packet to decode; FEC: following packet used as FEC reference
	samples int    // concealment/FEC frame size requested from libopus
}

type audioJitterStats struct {
	accepted     uint64
	reordered    uint64
	late         uint64
	duplicates   uint64
	plcFrames    uint64
	fecAttempts  uint64
	fecFrames    uint64
	fecFallbacks uint64
	resyncs      uint64
	delayUps     uint64
	delayDowns   uint64
}

// audioJitterSnapshot is an immutable, human-readable view of the current
// playout delay and counters. Delay values are reported in milliseconds as
// requested by diagnostics and tests; CurrentDelayMs is the delay used for the
// next epoch/anchor and TargetDelayMs is the adaptive target (they match after
// every applied step). MinObservedMs/MaxObservedMs are the extremes the
// current delay has actually reached since construction.
type audioJitterSnapshot struct {
	Adaptive       bool
	CurrentDelayMs int64
	TargetDelayMs  int64
	MinDelayMs     int64
	MaxDelayMs     int64
	MinObservedMs  int64
	MaxObservedMs  int64
	StableFrames   int
	Accepted       uint64
	Reordered      uint64
	Late           uint64
	Duplicates     uint64
	PLCFrames      uint64
	FECAttempts    uint64 // audioJitterFEC decisions committed (decode_fec=1 calls)
	FECFrames      uint64 // FEC decode returned PCM; not proof that LBRR was present
	FECFallbacks   uint64 // FEC decode failed/empty and the slot used PLC instead
	Resyncs        uint64
	DelayUps       uint64
	DelayDowns     uint64
}

func (s audioJitterSnapshot) String() string {
	return fmt.Sprintf(
		"adaptive=%t current=%dms target=%dms range=%d..%dms observed=%d..%dms stable=%d accepted=%d reordered=%d late=%d duplicates=%d plc=%d fec_attempts=%d fec_frames=%d fec_fallbacks=%d resyncs=%d up=%d down=%d",
		s.Adaptive, s.CurrentDelayMs, s.TargetDelayMs, s.MinDelayMs, s.MaxDelayMs,
		s.MinObservedMs, s.MaxObservedMs, s.StableFrames, s.Accepted, s.Reordered,
		s.Late, s.Duplicates, s.PLCFrames, s.FECAttempts, s.FECFrames, s.FECFallbacks,
		s.Resyncs, s.DelayUps, s.DelayDowns,
	)
}

// audioJitter reorders incoming Opus packets, pauses playout by a configurable
// delay, and fills short losses with libopus PLC. After enableFEC an isolated
// lost packet can instead be reconstructed from the following packet's
// in-band FEC. It is driven by a single goroutine: push packets as they
// arrive, call next on a tick, decode what it returns, then call commit (or
// commitFEC for an audioJitterFEC decision). All comparisons use 16-bit
// sequence arithmetic so RTP wrap around 65535 -> 0 is handled.
//
// A buffer created with newAudioJitter keeps its fixed delay forever. A buffer
// created with newAdaptiveAudioJitter keeps the same packet/PLC/epoch semantics
// and only varies the playout delay within 60..140 ms as described on the
// adaptive constants above.
type audioJitter struct {
	delay    time.Duration // current playout delay
	target   time.Duration // adaptive target; equal to delay for fixed buffers
	minDelay time.Duration
	maxDelay time.Duration
	adaptive bool
	pending  map[uint16][]byte
	started  bool
	nextSeq  uint16
	nextAt   time.Time
	lastDur  time.Duration
	missing  int
	onAir    bool
	fec      bool

	// Adaptive bookkeeping. stable counts consecutive clean playout frames
	// since the last jitter/loss event. lastNow is the tick time of the pending
	// decision so commit can apply time-based cooldowns without changing its
	// signature. minSeen/maxSeen track the delay range actually reached.
	stable     int
	lastNow    time.Time
	lastUpAt   time.Time
	lastDownAt time.Time
	minSeen    time.Duration
	maxSeen    time.Duration
	stats      audioJitterStats
}

// newAudioJitter keeps the original fixed-delay behaviour. All existing callers
// and tests use this constructor.
func newAudioJitter(delay time.Duration) *audioJitter {
	if delay < 0 {
		delay = 0
	}
	return &audioJitter{
		delay:    delay,
		target:   delay,
		minDelay: delay,
		maxDelay: delay,
		pending:  make(map[uint16][]byte),
		lastDur:  20 * time.Millisecond,
		minSeen:  delay,
		maxSeen:  delay,
	}
}

// newAdaptiveAudioJitter returns a jitter buffer that starts at 60 ms and adapts
// within 60..140 ms. It is a drop-in replacement for
// newAudioJitter(audioJitterDelay): push, next, commit and reset keep exactly
// the same contract, and the same packet/PLC/reorder/wrap/resync rules apply.
//
// The learned target survives idle gaps and large-jump resyncs: a fresh epoch
// anchors at the current target instead of forgetting the network estimate.
// Fixed-delay buffers are unaffected.
func newAdaptiveAudioJitter() *audioJitter {
	j := newAudioJitter(audioJitterAdaptiveMin)
	j.adaptive = true
	j.minDelay = audioJitterAdaptiveMin
	j.maxDelay = audioJitterAdaptiveMax
	j.minSeen = audioJitterAdaptiveMin
	j.maxSeen = audioJitterAdaptiveMin
	return j
}

// enableFEC turns on in-band FEC recovery for isolated losses. When the next
// playout slot is missing and the packet after it is already queued, next
// returns an audioJitterFEC decision that hands that later packet to the
// caller as the FEC reference for the missing frame. The reference packet is
// left in the reorder buffer untouched: commitFEC advances only the missing
// slot, so the following tick plays the reference packet normally, exactly
// once. Callers must decode audioJitterFEC with opus_decode(..., decode_fec=1)
// for exactly decision.samples samples and report the outcome with commitFEC.
//
// FEC is only attempted at the start of a gap (no PLC has been emitted yet), so
// a burst of two or more consecutive losses keeps the original PLC and long
// loss/resync behaviour. Buffers without enableFEC are entirely unchanged.
func (j *audioJitter) enableFEC() { j.fec = true }

func (j *audioJitter) observeDelay() {
	if j.delay < j.minSeen {
		j.minSeen = j.delay
	}
	if j.delay > j.maxSeen {
		j.maxSeen = j.delay
	}
}

func (j *audioJitter) reset() {
	j.started = false
	j.pending = make(map[uint16][]byte)
	j.nextSeq = 0
	j.nextAt = time.Time{}
	j.missing = 0
	j.onAir = false
	j.stable = 0
	j.lastNow = time.Time{}
	if j.adaptive {
		// Keep the learned target across pauses; the next epoch anchors at it.
		j.delay = j.target
		j.observeDelay()
	}
}

// push hands an incoming payload to the reorder buffer. The caller owns payload
// and must not reuse it after this call; audioIn copies RTP payloads first.
func (j *audioJitter) push(seq uint16, payload []byte, now time.Time) {
	if len(payload) == 0 {
		return
	}
	if !j.started {
		j.started = true
		j.pending = make(map[uint16][]byte)
		j.nextSeq = seq
		if j.adaptive {
			j.delay = j.target // anchor the new epoch at the current target
			j.observeDelay()
		}
		j.nextAt = now.Add(j.delay)
		j.missing = 0
		j.stable = 0
		j.pending[seq] = payload
		j.stats.accepted++
		return
	}
	d := int16(seq - j.nextSeq)
	if d < 0 {
		if !j.onAir && d >= -audioJitterReanchor {
			// At the start of an utterance, a later packet can win the race
			// with its predecessor. Playback has not begun yet, so keep the
			// earlier packet and move the anchor back instead of losing the
			// first syllable to a late drop.
			j.stats.reordered++
			j.stats.accepted++
			j.nextSeq = seq
			j.pending[seq] = payload
			j.noteInstability(now)
			return
		}
		// Too late to be useful: its slot has already been played or concealed.
		j.stats.late++
		j.noteInstability(now)
		return
	}
	if d > audioJitterMaxFrame {
		// A jump this large means the stream restarted or was interrupted for
		// seconds. Start a fresh epoch rather than playing seconds of PLC.
		j.stats.resyncs++
		j.pending = make(map[uint16][]byte)
		j.nextSeq = seq
		if j.adaptive {
			j.delay = j.target
			j.observeDelay()
		}
		j.nextAt = now.Add(j.delay)
		j.lastDur = 20 * time.Millisecond
		j.missing = 0
		j.onAir = false
		j.stable = 0
		j.pending[seq] = payload
		j.stats.accepted++
		return
	}
	if _, exists := j.pending[seq]; exists {
		j.stats.duplicates++
		return
	}
	// This packet arrived below a later packet already waiting for its slot.
	for queued := range j.pending {
		if int16(queued-seq) > 0 {
			j.stats.reordered++
			j.noteInstability(now)
			break
		}
	}
	j.pending[seq] = payload
	j.stats.accepted++
}

// noteInstability is called for every reorder, late packet and PLC frame.
// Fixed-delay buffers ignore it. Adaptive buffers end the clean streak and,
// when the upward cooldown has elapsed, raise the target and current delay by
// 20 ms (capped at 140 ms) and move nextAt later by the same step. Packets
// already queued therefore gain room instead of being dropped or concealed, and
// a burst of events inside one cooldown adds only one step.
func (j *audioJitter) noteInstability(now time.Time) {
	if !j.adaptive {
		return
	}
	j.stable = 0
	if j.target >= j.maxDelay {
		return
	}
	if !j.lastUpAt.IsZero() && now.Sub(j.lastUpAt) < audioJitterAdaptiveUpCooldown {
		return
	}
	step := audioJitterAdaptiveUp
	if room := j.maxDelay - j.target; step > room {
		step = room
	}
	j.target += step
	j.delay = j.target
	j.lastUpAt = now
	j.stats.delayUps++
	if j.started {
		j.nextAt = j.nextAt.Add(step)
	}
	j.observeDelay()
}

// noteStable is called after each clean frame was committed. Once
// audioJitterAdaptiveStableFrames consecutive clean frames have played and the
// downward cooldown has elapsed, the target and current delay drop by 10 ms
// (never below 60 ms) and nextAt is pulled earlier by the same step so buffered
// packets are played sooner. If a tick was late, nextAt may momentarily be due
// immediately; the next tick simply plays the queued packet, which is the
// intended catch-up. No packet is skipped, reordered or re-concealed.
func (j *audioJitter) noteStable(now time.Time) {
	if !j.adaptive {
		return
	}
	j.stable++
	if j.target <= j.minDelay || j.stable < audioJitterAdaptiveStableFrames {
		return
	}
	if !j.lastDownAt.IsZero() && now.Sub(j.lastDownAt) < audioJitterAdaptiveDownCooldown {
		return
	}
	step := audioJitterAdaptiveDown
	if room := j.target - j.minDelay; step > room {
		step = room
	}
	j.target -= step
	j.delay = j.target
	j.lastDownAt = now
	j.stable = 0
	j.stats.delayDowns++
	if j.started {
		j.nextAt = j.nextAt.Add(-step)
	}
	j.observeDelay()
}

// next reports what should happen at time now. Play and PLC decisions are not
// committed until the caller has decoded them; call commit exactly once after
// each such decision. Wait has no side effects; Idle may leave the current
// epoch and lets the next push start a fresh one.
func (j *audioJitter) next(now time.Time) audioJitterDecision {
	j.lastNow = now
	for {
		if !j.started {
			return audioJitterDecision{action: audioJitterIdle}
		}
		if now.Before(j.nextAt) {
			return audioJitterDecision{action: audioJitterWait}
		}
		if payload, ok := j.pending[j.nextSeq]; ok {
			// Remove immediately: leaving played payloads in the map would leak
			// memory for the whole call and make later gap scans walk history.
			delete(j.pending, j.nextSeq)
			j.onAir = true
			return audioJitterDecision{action: audioJitterPlay, seq: j.nextSeq, payload: payload}
		}
		// A single lost packet can be reconstructed from the in-band FEC copy
		// carried by the immediately following packet, provided that packet is
		// already queued. Do not remove it: it still owns the next slot. PLC
		// frames already emitted mean this is a consecutive loss, which keeps
		// the original PLC path (and with it the long-loss/resync budget).
		if j.fec && j.missing == 0 {
			if ref, ok := j.pending[j.nextSeq+1]; ok {
				j.onAir = true
				return audioJitterDecision{action: audioJitterFEC, seq: j.nextSeq, payload: ref, samples: j.lastDurSamples()}
			}
		}
		if j.missing < audioJitterMaxPLC {
			j.onAir = true
			return audioJitterDecision{action: audioJitterPLC, seq: j.nextSeq, samples: j.lastDurSamples()}
		}
		// A loss burst longer than our PLC budget. If later packets are already
		// waiting, skip the remainder of the hole instead of stalling, otherwise
		// let the stream go idle until the sender resumes.
		if seq, ok := j.earliestPending(now); ok {
			j.nextSeq = seq
			j.nextAt = now
			j.missing = 0
			j.stable = 0
			if j.adaptive {
				j.delay = j.target
				j.observeDelay()
			}
			j.stats.resyncs++
			continue
		}
		j.reset()
		return audioJitterDecision{action: audioJitterIdle}
	}
}

// commit advances the playout clock after the caller decoded the payload (or
// generated concealment when plc is true). samples is the number of PCM samples
// reported by Opus and determines the duration for variable frame sizes.
func (j *audioJitter) commit(samples int, plc bool) {
	dur := j.lastDur
	if plc {
		j.missing++
		j.stats.plcFrames++
		// Concealment means the stream is not keeping up. Grow the buffer (at
		// most once per cooldown) so the next packet has breathing room. The
		// expansion is applied before the concealment slot advances nextAt, so
		// the next playable slot starts one step later.
		j.noteInstability(j.lastNow)
	} else {
		if samples > 0 {
			dur = time.Duration(samples) * time.Second / 48000
			if dur < 2*time.Millisecond {
				dur = 2 * time.Millisecond
			}
			if dur > audioJitterMaxDur {
				dur = audioJitterMaxDur
			}
		}
		j.lastDur = dur
		j.missing = 0
	}
	j.nextSeq++
	j.nextAt = j.nextAt.Add(dur)
	if !plc {
		j.noteStable(j.lastNow)
	}
}

// commitFEC advances the playout clock after an audioJitterFEC decision.
// recovered reports whether opus_decode with decode_fec=1 returned PCM for the
// missing slot. When it did not, the caller has fallen back to PLC and the slot
// is accounted exactly like commit(0, true): it consumes one PLC frame, one
// missing-budget slot and one adaptive instability event. An FEC attempt is
// counted in every case.
//
// libopus does not expose whether a packet actually carried LBRR: recovered
// only means the FEC decode returned audio, which may still be libopus
// concealment when the reference packet had no redundancy. The reference
// packet itself is never consumed here; the next tick plays it normally.
func (j *audioJitter) commitFEC(samples int, recovered bool) {
	j.stats.fecAttempts++
	if !recovered {
		j.stats.fecFallbacks++
		j.commit(0, true)
		return
	}
	j.stats.fecFrames++
	dur := j.lastDur
	if samples > 0 {
		dur = time.Duration(samples) * time.Second / 48000
		if dur < 2*time.Millisecond {
			dur = 2 * time.Millisecond
		}
		if dur > audioJitterMaxDur {
			dur = audioJitterMaxDur
		}
	}
	j.lastDur = dur
	j.missing = 0
	// Recovering the frame still proves the stream lost a packet. Treat it as
	// an instability event (so an adaptive buffer may grow by one 20 ms step,
	// subject to the usual cooldown) but never as a clean frame for decay.
	j.noteInstability(j.lastNow)
	j.nextSeq++
	j.nextAt = j.nextAt.Add(dur)
}

// lastDurSamples is the number of PCM samples libopus must be asked to produce
// for one PLC frame. With data=nil, opus_decode is driven by frame_size, not by
// the previous packet; requesting the full decode buffer would inject 120 ms of
// concealment for a 20 ms loss and desynchronise playout.
func (j *audioJitter) lastDurSamples() int {
	n := int(j.lastDur * 48000 / time.Second)
	if n <= 0 {
		return 960
	}
	if n > 5760 {
		return 5760
	}
	return n
}

// earliestPending finds the next usable packet and discards slots that are now
// behind the playout cursor.
func (j *audioJitter) earliestPending(now time.Time) (uint16, bool) {
	var best uint16
	var bestRel int16
	found := false
	for seq := range j.pending {
		rel := int16(seq - j.nextSeq)
		if rel <= 0 {
			delete(j.pending, seq)
			j.stats.late++
			j.noteInstability(now)
			continue
		}
		if !found || rel < bestRel {
			best, bestRel, found = seq, rel, true
		}
	}
	return best, found
}

// snapshot returns a readable view of the delay and event counters. It is safe
// to call between ticks and does not change state.
func (j *audioJitter) snapshot() audioJitterSnapshot {
	return audioJitterSnapshot{
		Adaptive:       j.adaptive,
		CurrentDelayMs: j.delay.Milliseconds(),
		TargetDelayMs:  j.target.Milliseconds(),
		MinDelayMs:     j.minDelay.Milliseconds(),
		MaxDelayMs:     j.maxDelay.Milliseconds(),
		MinObservedMs:  j.minSeen.Milliseconds(),
		MaxObservedMs:  j.maxSeen.Milliseconds(),
		StableFrames:   j.stable,
		Accepted:       j.stats.accepted,
		Reordered:      j.stats.reordered,
		Late:           j.stats.late,
		Duplicates:     j.stats.duplicates,
		PLCFrames:      j.stats.plcFrames,
		FECAttempts:    j.stats.fecAttempts,
		FECFrames:      j.stats.fecFrames,
		FECFallbacks:   j.stats.fecFallbacks,
		Resyncs:        j.stats.resyncs,
		DelayUps:       j.stats.delayUps,
		DelayDowns:     j.stats.delayDowns,
	}
}

// dumpStats formats the current snapshot for tests and diagnostics.
func (j *audioJitter) dumpStats() string { return j.snapshot().String() }
