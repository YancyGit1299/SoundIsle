//go:build windows && soundnative

package main

import "time"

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
)

type audioJitterAction uint8

const (
	audioJitterWait audioJitterAction = iota
	audioJitterPlay
	audioJitterPLC
	audioJitterIdle
)

type audioJitterDecision struct {
	action  audioJitterAction
	seq     uint16
	payload []byte
	samples int // concealment frame size requested from libopus
}

type audioJitterStats struct {
	accepted   uint64
	reordered  uint64
	late       uint64
	duplicates uint64
	plcFrames  uint64
	resyncs    uint64
}

// audioJitter reorders incoming Opus packets, pauses playout by a fixed delay,
// and fills short losses with libopus PLC. It is driven by a single goroutine:
// push packets as they arrive, call next on a tick, decode what it returns,
// then call commit. All comparisons use 16-bit sequence arithmetic so RTP wrap
// around 65535 -> 0 is handled.
type audioJitter struct {
	delay   time.Duration
	pending map[uint16][]byte
	started bool
	nextSeq uint16
	nextAt  time.Time
	lastDur time.Duration
	missing int
	onAir   bool
	stats   audioJitterStats
}

func newAudioJitter(delay time.Duration) *audioJitter {
	if delay < 0 {
		delay = 0
	}
	return &audioJitter{
		delay:   delay,
		pending: make(map[uint16][]byte),
		lastDur: 20 * time.Millisecond,
	}
}

func (j *audioJitter) reset() {
	j.started = false
	j.pending = make(map[uint16][]byte)
	j.nextSeq = 0
	j.nextAt = time.Time{}
	j.missing = 0
	j.onAir = false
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
		j.nextAt = now.Add(j.delay)
		j.missing = 0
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
			return
		}
		// Too late to be useful: its slot has already been played or concealed.
		j.stats.late++
		return
	}
	if d > audioJitterMaxFrame {
		// A jump this large means the stream restarted or was interrupted for
		// seconds. Start a fresh epoch rather than playing seconds of PLC.
		j.stats.resyncs++
		j.pending = make(map[uint16][]byte)
		j.nextSeq = seq
		j.nextAt = now.Add(j.delay)
		j.lastDur = 20 * time.Millisecond
		j.missing = 0
		j.onAir = false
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
			break
		}
	}
	j.pending[seq] = payload
	j.stats.accepted++
}

// next reports what should happen at time now. Play and PLC decisions are not
// committed until the caller has decoded them; call commit exactly once after
// each such decision. Wait has no side effects; Idle may leave the current
// epoch and lets the next push start a fresh one.
func (j *audioJitter) next(now time.Time) audioJitterDecision {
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
		if j.missing < audioJitterMaxPLC {
			j.onAir = true
			return audioJitterDecision{action: audioJitterPLC, seq: j.nextSeq, samples: j.lastDurSamples()}
		}
		// A loss burst longer than our PLC budget. If later packets are already
		// waiting, skip the remainder of the hole instead of stalling, otherwise
		// let the stream go idle until the sender resumes.
		if seq, ok := j.earliestPending(); ok {
			j.nextSeq = seq
			j.nextAt = now
			j.missing = 0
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
func (j *audioJitter) earliestPending() (uint16, bool) {
	var best uint16
	var bestRel int16
	found := false
	for seq := range j.pending {
		rel := int16(seq - j.nextSeq)
		if rel <= 0 {
			delete(j.pending, seq)
			j.stats.late++
			continue
		}
		if !found || rel < bestRel {
			best, bestRel, found = seq, rel, true
		}
	}
	return best, found
}
