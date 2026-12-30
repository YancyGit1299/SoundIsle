//go:build windows && soundnative

package main

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

// This file drives the rc.9 WinMM-only device recovery policy. The engines are
// fed fake devices and a synthetic clock, so every transition in the evaluation
// appendix A.3 can be exercised without opening an audio device, changing the
// system default, playing or capturing sound. The only WinMM calls made by this
// file are the read-only preferred/endpoint queries in TestWinMMPreferredReadOnly.

// --- fake output backend ---------------------------------------------------

type fakeOutputDevice struct {
	id          int32
	queuedCount int
	drain       bool
	busy        bool
	failNext    bool
	submits     int
	released    bool
}

func (d *fakeOutputDevice) queued() int {
	if d.drain && d.queuedCount > 0 {
		d.queuedCount--
	}
	return d.queuedCount
}
func (d *fakeOutputDevice) slotBusy(int) bool { return d.busy }
func (d *fakeOutputDevice) submitFrame(_ int, _ *[audioOutFrameSamples]int16) bool {
	d.submits++
	if d.failNext {
		d.failNext = false
		return false
	}
	d.queuedCount++
	if d.queuedCount > waveMaxQueued {
		d.queuedCount = waveMaxQueued
	}
	return true
}
func (d *fakeOutputDevice) release() { d.released = true }

type fakeOutputIO struct {
	prefID         int32
	prefEP         string
	prefOK         bool
	prefCalls      int
	endpoints      map[int32]string
	openCalls      []int32
	failOpens      int
	failNextOnOpen bool
	drain          bool
	devices        []*fakeOutputDevice
}

func (f *fakeOutputIO) preferred() (int32, string, bool) {
	f.prefCalls++
	return f.prefID, f.prefEP, f.prefOK
}
func (f *fakeOutputIO) endpoint(id int32) string { return f.endpoints[id] }
func (f *fakeOutputIO) open(id int32) (outputDevice, error) {
	f.openCalls = append(f.openCalls, id)
	if f.failOpens > 0 {
		f.failOpens--
		return nil, errors.New("open failed")
	}
	// failNextOnOpen models an endpoint that opens successfully but rejects its
	// first waveOutWrite, so the retry backoff must survive open().
	d := &fakeOutputDevice{id: id, drain: f.drain, failNext: f.failNextOnOpen}
	f.devices = append(f.devices, d)
	return d, nil
}

type outputHarness struct {
	eng     *outputEngine
	io      *fakeOutputIO
	notices []string
	waits   []bool
	resets  int
	frames  int
	now     time.Time
	retry   int32
}

func newOutputHarness() *outputHarness {
	io := &fakeOutputIO{
		prefID:    0,
		prefEP:    "EP-DEFAULT",
		prefOK:    true,
		endpoints: map[int32]string{},
		drain:     true,
	}
	h := &outputHarness{io: io, now: time.Unix(1700000000, 0)}
	h.eng = newOutputEngine(io, outputHooks{
		takeFrame: func(dst *[audioOutFrameSamples]int16) bool {
			h.frames++
			dst[0] = int16(h.frames)
			return true
		},
		publish:        func(*[audioOutFrameSamples]int16, time.Time) {},
		resetReference: func() { h.resets++ },
		notice:         func(msg string) { h.notices = append(h.notices, msg) },
		waiting:        func(b bool) { h.waits = append(h.waits, b) },
	})
	return h
}

func (h *outputHarness) tick(ready, primed bool, desired int32) {
	h.eng.tick(h.now, ready, primed, desired, h.retry)
}

func (h *outputHarness) advance(d time.Duration) { h.now = h.now.Add(d) }

func sameStrings(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func sameBools(got, want []bool) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

// --- output tests ----------------------------------------------------------

func TestOutputDefaultFollowsPreferredEndpoint(t *testing.T) {
	h := newOutputHarness()
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 1 || h.io.openCalls[0] != -1 {
		t.Fatalf("first open = %v, want WAVE_MAPPER (-1)", h.io.openCalls)
	}
	first := h.io.devices[0]
	if first.released {
		t.Fatalf("first device released while playing")
	}
	if len(h.notices) != 0 || len(h.waits) != 0 {
		t.Fatalf("initial default open must be silent: notices=%v waits=%v", h.notices, h.waits)
	}

	// System default moves to another endpoint while the stream is running.
	h.advance(audioPreferredPollInterval)
	h.io.prefID, h.io.prefEP = 1, "EP-OTHER"
	h.tick(true, true, -1)
	if !first.released {
		t.Fatalf("old default was not released after the preferred endpoint changed")
	}
	if len(h.io.openCalls) != 2 || h.io.openCalls[1] != -1 {
		t.Fatalf("reopen calls = %v, want a second WAVE_MAPPER open", h.io.openCalls)
	}
	if h.eng.openedEndpoint != "EP-OTHER" {
		t.Fatalf("opened endpoint = %q, want EP-OTHER", h.eng.openedEndpoint)
	}
	if len(h.notices) != 0 {
		t.Fatalf("a normal default change must not emit a failure notice: %v", h.notices)
	}
	if h.io.devices[1].submits != 1 {
		t.Fatalf("new default received %d frames, want 1", h.io.devices[1].submits)
	}

	// Polling is throttled to 500 ms: a change seen between polls is only
	// picked up on the next poll, not on every 8 ms tick.
	h.advance(time.Millisecond)
	h.io.prefEP = "EP-THIRD"
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 2 {
		t.Fatalf("preferred endpoint polled before the 500 ms interval: opens=%v", h.io.openCalls)
	}
	h.advance(audioPreferredPollInterval - time.Millisecond)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 3 {
		t.Fatalf("preferred change was not picked up on the next poll: opens=%v", h.io.openCalls)
	}
}

func TestOutputExplicitSelectionIgnoresDefaultChanges(t *testing.T) {
	h := newOutputHarness()
	h.io.endpoints[5] = "EP-EXPLICIT"
	h.tick(true, true, 5)
	if len(h.io.openCalls) != 1 || h.io.openCalls[0] != 5 {
		t.Fatalf("explicit opens = %v, want [5]", h.io.openCalls)
	}
	first := h.io.devices[0]

	h.advance(audioPreferredPollInterval)
	h.io.prefEP = "EP-OTHER"
	h.tick(true, true, 5)
	if first.released || len(h.io.openCalls) != 1 {
		t.Fatalf("default change disturbed an explicit selection: openCalls=%v released=%v", h.io.openCalls, first.released)
	}
	if len(h.notices) != 0 {
		t.Fatalf("explicit selection emitted notices on a default change: %v", h.notices)
	}
}

func TestOutputExplicitMappingFallbackAnnouncesOnceAndRecovers(t *testing.T) {
	h := newOutputHarness()
	h.io.endpoints[5] = "EP-EXPLICIT"
	h.tick(true, true, 5)
	first := h.io.devices[0]

	// Mapping changed (for example the WinMM index now names another device
	// after a hotplug): fall back to the system default.
	h.advance(audioPreferredPollInterval)
	h.io.endpoints[5] = "EP-REUSED"
	h.tick(true, true, 5)
	if !first.released {
		t.Fatalf("device opened for the stale explicit mapping was not released")
	}
	if len(h.io.openCalls) != 2 || h.io.openCalls[1] != -1 {
		t.Fatalf("fallback opens = %v, want [5 -1]", h.io.openCalls)
	}
	if !h.eng.hasFallback || h.eng.fallbackFor != 5 {
		t.Fatalf("fallback state = (%v, %d), want (true, 5)", h.eng.hasFallback, h.eng.fallbackFor)
	}
	if h.resets != 1 {
		t.Fatalf("explicit fallback release reset count = %d, want 1", h.resets)
	}
	if !sameStrings(h.notices, []string{noticeOutputFallback, noticeOutputDefaultActive}) {
		t.Fatalf("notices = %v, want fallback + active-on-default once", h.notices)
	}
	if h.eng.failing || h.eng.waitingNow {
		t.Fatalf("after fallback recovery: failing=%v waiting=%v, want false/false", h.eng.failing, h.eng.waitingNow)
	}
	if h.eng.openedEndpoint != "EP-DEFAULT" {
		t.Fatalf("fallback opened endpoint = %q, want EP-DEFAULT", h.eng.openedEndpoint)
	}

	// Further polls must not repeat the fallback notice.
	for i := 0; i < 3; i++ {
		h.advance(audioPreferredPollInterval)
		h.tick(true, true, 5)
	}
	if !sameStrings(h.notices, []string{noticeOutputFallback, noticeOutputDefaultActive}) {
		t.Fatalf("fallback notice repeated across polls: %v", h.notices)
	}

	// The user can take the explicit device back by first choosing the default
	// and then the explicit entry (a changed selection clears the fallback).
	// rc.9 does not jump back on its own, and picking the identical value again
	// produces no change event (a documented limitation).
	h.io.endpoints[5] = "EP-EXPLICIT"
	h.advance(8 * time.Millisecond)
	h.tick(true, true, -1) // select system default first
	h.advance(8 * time.Millisecond)
	h.tick(true, true, 5) // then explicit again
	if h.eng.hasFallback {
		t.Fatalf("reselecting the explicit device did not clear the fallback")
	}
	if got := h.io.openCalls[len(h.io.openCalls)-1]; got != 5 {
		t.Fatalf("last open = %d, want the reselected explicit device 5", got)
	}
	if h.eng.openedEndpoint != "EP-EXPLICIT" {
		t.Fatalf("reselect opened endpoint = %q, want EP-EXPLICIT", h.eng.openedEndpoint)
	}
	// Reselecting first the default and then the explicit device confirms each
	// new route, replacing the old fallback/default hint instead of leaving it
	// stale.
	wantNotices := []string{noticeOutputFallback, noticeOutputDefaultActive, noticeOutputDefaultSelected, noticeOutputSelected}
	if !sameStrings(h.notices, wantNotices) {
		t.Fatalf("reselecting devices emitted unexpected notices: %v, want %v", h.notices, wantNotices)
	}
}

func TestOutputExplicitMappingEmptyFallsBack(t *testing.T) {
	h := newOutputHarness()
	h.io.endpoints[7] = "" // index no longer maps to any endpoint
	h.tick(true, true, 7)
	if len(h.io.openCalls) != 1 || h.io.openCalls[0] != -1 {
		t.Fatalf("opens = %v, want fallback directly to -1", h.io.openCalls)
	}
	if !sameStrings(h.notices, []string{noticeOutputFallback, noticeOutputDefaultActive}) {
		t.Fatalf("notices = %v, want fallback + active-on-default", h.notices)
	}
}

func TestOutputOpenFailureBackoffSequenceAndRecovery(t *testing.T) {
	h := newOutputHarness()
	h.io.failOpens = 5
	base := h.now

	attempt := func(at time.Duration, wantOpens int) {
		t.Helper()
		h.now = base.Add(at)
		h.tick(true, true, -1)
		if len(h.io.openCalls) != wantOpens {
			t.Fatalf("at +%v open attempts = %d, want %d", at, len(h.io.openCalls), wantOpens)
		}
	}
	attempt(0, 1)
	if !sameStrings(h.notices, []string{noticeOutputRetrying}) {
		t.Fatalf("notices after first failure = %v, want one retry notice", h.notices)
	}
	attempt(249*time.Millisecond, 1)
	attempt(250*time.Millisecond, 2)
	attempt(749*time.Millisecond, 2)
	attempt(750*time.Millisecond, 3)
	attempt(1749*time.Millisecond, 3)
	attempt(1750*time.Millisecond, 4)
	attempt(3749*time.Millisecond, 4)
	attempt(3750*time.Millisecond, 5)
	attempt(5749*time.Millisecond, 5)
	attempt(5750*time.Millisecond, 6)

	if h.io.devices[0].submits != 1 {
		t.Fatalf("recovered device received %d frames, want 1", h.io.devices[0].submits)
	}
	if !sameStrings(h.notices, []string{noticeOutputRetrying, noticeOutputRecovered}) {
		t.Fatalf("notices = %v, want one retry + one recovery for the episode", h.notices)
	}
	if h.eng.failing || h.eng.waitingNow || h.eng.failures != 0 {
		t.Fatalf("after recovery: failing=%v waiting=%v failures=%d, want false/false/0", h.eng.failing, h.eng.waitingNow, h.eng.failures)
	}

	// Success resets the backoff: the next failure starts again at 250 ms.
	dev := h.io.devices[0]
	dev.failNext = true
	h.advance(8 * time.Millisecond)
	h.tick(true, true, -1)
	if !dev.released {
		t.Fatalf("device was not released after waveOutWrite failed")
	}
	if len(h.notices) != 3 || h.notices[2] != noticeOutputRetrying {
		t.Fatalf("notices after write failure = %v", h.notices)
	}
	h.advance(249 * time.Millisecond)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 6 {
		t.Fatalf("retried before the 250 ms reset backoff: opens=%v", h.io.openCalls)
	}
	h.advance(time.Millisecond)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 7 {
		t.Fatalf("did not retry after the reset 250 ms backoff: opens=%v", h.io.openCalls)
	}
	if len(h.notices) != 4 || h.notices[3] != noticeOutputRecovered {
		t.Fatalf("notices after second recovery = %v", h.notices)
	}
}

// TestOutputWriteFailureAfterOpenKeepsBackoff covers the case the reviewer
// caught: a device opens but its first waveOutWrite fails. The open must not
// reset the attempt counter, otherwise every retry waits only 250 ms instead of
// escalating 250 → 500 → 1000 → 2000 ms (capped).
func TestOutputWriteFailureAfterOpenKeepsBackoff(t *testing.T) {
	h := newOutputHarness()
	h.io.failNextOnOpen = true
	base := h.now

	attempt := func(at time.Duration, wantOpens int) {
		t.Helper()
		h.now = base.Add(at)
		h.tick(true, true, -1)
		if len(h.io.openCalls) != wantOpens {
			t.Fatalf("at +%v open attempts = %d, want %d", at, len(h.io.openCalls), wantOpens)
		}
	}
	attempt(0, 1) // open succeeds, first write fails → retry +250 ms
	if !h.eng.failing || h.eng.failures != 1 {
		t.Fatalf("after first write failure: failing=%v failures=%d, want true/1", h.eng.failing, h.eng.failures)
	}
	attempt(249*time.Millisecond, 1)
	attempt(250*time.Millisecond, 2) // +500 ms
	attempt(749*time.Millisecond, 2)
	attempt(750*time.Millisecond, 3) // +1000 ms
	attempt(1749*time.Millisecond, 3)
	attempt(1750*time.Millisecond, 4) // +2000 ms cap
	if h.eng.failures != 4 {
		t.Fatalf("failures after fourth write failure = %d, want 4", h.eng.failures)
	}
	attempt(3749*time.Millisecond, 4)
	attempt(3750*time.Millisecond, 5)
	attempt(5749*time.Millisecond, 5)
	if !sameStrings(h.notices, []string{noticeOutputRetrying}) {
		t.Fatalf("repeated write failures emitted extra notices: %v", h.notices)
	}

	// The next device accepts its first frame: only then does the backoff reset
	// and the single recovery notice appear.
	h.io.failNextOnOpen = false
	h.now = base.Add(5750 * time.Millisecond)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 6 {
		t.Fatalf("recovered open attempts = %d, want 6", len(h.io.openCalls))
	}
	if h.eng.failing || h.eng.waitingNow || h.eng.failures != 0 {
		t.Fatalf("after first accepted frame: failing=%v waiting=%v failures=%d, want false/false/0",
			h.eng.failing, h.eng.waitingNow, h.eng.failures)
	}
	if !sameStrings(h.notices, []string{noticeOutputRetrying, noticeOutputRecovered}) {
		t.Fatalf("notices after recovery = %v, want one retry + one recovery", h.notices)
	}
}

func TestOutputRetryWakesOnSelectionOrPreferredChange(t *testing.T) {
	t.Run("selection change", func(t *testing.T) {
		h := newOutputHarness()
		h.io.failOpens = 1
		h.tick(true, true, -1)
		if len(h.io.openCalls) != 1 {
			t.Fatalf("initial open attempts = %d, want 1", len(h.io.openCalls))
		}
		if h.eng.retryAt.IsZero() {
			t.Fatalf("open failure did not schedule a retry")
		}
		h.io.endpoints[2] = "EP-SECOND"
		h.advance(100 * time.Millisecond)
		h.tick(true, true, 2)
		if len(h.io.openCalls) != 2 || h.io.openCalls[1] != 2 {
			t.Fatalf("selection change did not wake the retry immediately: opens=%v", h.io.openCalls)
		}
		// A user selection supersedes the failed default attempt: the new
		// explicit route is confirmed when its first frame is accepted.
		if !sameStrings(h.notices, []string{noticeOutputRetrying, noticeOutputSelected}) {
			t.Fatalf("notices = %v, want retry + selected route", h.notices)
		}
	})

	t.Run("preferred endpoint change", func(t *testing.T) {
		h := newOutputHarness()
		h.io.failOpens = 3
		base := h.now
		h.tick(true, true, -1) // attempt 1 fails, retry at +250 ms
		h.now = base.Add(250 * time.Millisecond)
		h.tick(true, true, -1) // attempt 2 fails, retry at +750 ms
		h.now = base.Add(500 * time.Millisecond)
		h.tick(true, true, -1) // poll only; retry still pending
		h.now = base.Add(750 * time.Millisecond)
		h.tick(true, true, -1) // attempt 3 fails, retry at +1750 ms
		if len(h.io.openCalls) != 3 {
			t.Fatalf("open attempts before wake = %d, want 3", len(h.io.openCalls))
		}
		h.io.prefEP = "EP-WAKE"
		h.now = base.Add(1000 * time.Millisecond)
		h.tick(true, true, -1) // poll sees the new default and wakes the backoff
		if len(h.io.openCalls) != 4 {
			t.Fatalf("preferred change did not wake the retry: opens=%v", h.io.openCalls)
		}
		if h.eng.openedEndpoint != "EP-WAKE" {
			t.Fatalf("woke opening used endpoint %q, want EP-WAKE", h.eng.openedEndpoint)
		}
		if !sameStrings(h.notices, []string{noticeOutputRetrying, noticeOutputRecovered}) {
			t.Fatalf("notices = %v, want retry + recovery", h.notices)
		}
	})
}

func TestOutputQueueStallWatchdog(t *testing.T) {
	t.Run("stuck at waveMaxQueued", func(t *testing.T) {
		h := newOutputHarness()
		h.io.drain = false
		base := h.now
		h.tick(true, true, -1) // open + submit 1
		for i := 1; i < waveMaxQueued; i++ {
			h.advance(8 * time.Millisecond)
			h.tick(true, true, -1)
		}
		dev := h.io.devices[0]
		if dev.submits != waveMaxQueued || dev.queued() != waveMaxQueued {
			t.Fatalf("setup: submits=%d queued=%d, want %d stuck in flight", dev.submits, dev.queued(), waveMaxQueued)
		}
		stalledAt := base.Add(24 * time.Millisecond) // time of the last successful submit

		h.now = stalledAt.Add(audioOutputStallTimeout - time.Millisecond)
		h.tick(true, true, -1)
		if dev.released {
			t.Fatalf("queue stalled for less than 1.5 s was already recycled")
		}
		if len(h.notices) != 0 {
			t.Fatalf("stall watchdog fired early: %v", h.notices)
		}
		h.now = stalledAt.Add(audioOutputStallTimeout)
		h.tick(true, true, -1)
		if !dev.released {
			t.Fatalf("stuck queue was not recycled after 1.5 s")
		}
		if h.resets != 1 {
			t.Fatalf("stall watchdog release reset count = %d, want 1", h.resets)
		}
		if !sameStrings(h.notices, []string{noticeOutputRetrying}) {
			t.Fatalf("notices after stall = %v, want one retry notice", h.notices)
		}
		if !h.eng.waitingNow {
			t.Fatalf("output waiting state not published on stall")
		}

		// Recovery: backoff 250 ms, open a fresh device, first accepted frame
		// announces recovery once.
		h.advance(249 * time.Millisecond)
		h.tick(true, true, -1)
		if len(h.io.openCalls) != 1 {
			t.Fatalf("reopened before the 250 ms backoff: opens=%v", h.io.openCalls)
		}
		h.advance(time.Millisecond)
		h.tick(true, true, -1)
		if len(h.io.openCalls) != 2 {
			t.Fatalf("did not reopen after the stall backoff: opens=%v", h.io.openCalls)
		}
		if !sameStrings(h.notices, []string{noticeOutputRetrying, noticeOutputRecovered}) {
			t.Fatalf("notices after stall recovery = %v", h.notices)
		}
		if h.eng.failing || h.eng.waitingNow {
			t.Fatalf("after stall recovery: failing=%v waiting=%v", h.eng.failing, h.eng.waitingNow)
		}
	})

	t.Run("stuck with a smaller backlog", func(t *testing.T) {
		h := newOutputHarness()
		h.io.drain = false
		base := h.now
		h.tick(true, true, -1)
		dev := h.io.devices[0]
		dev.busy = true // driver owns the next ring slot, queue never drains
		if dev.queued() != 1 {
			t.Fatalf("setup queued = %d, want 1", dev.queued())
		}
		h.now = base.Add(audioOutputStallTimeout - time.Millisecond)
		h.tick(true, true, -1)
		if dev.released {
			t.Fatalf("queued>0 without progress recycled before 1.5 s")
		}
		h.now = base.Add(audioOutputStallTimeout)
		h.tick(true, true, -1)
		if !dev.released {
			t.Fatalf("queued>0 without progress was not recycled after 1.5 s")
		}
		if len(h.notices) != 1 || h.notices[0] != noticeOutputRetrying {
			t.Fatalf("notices = %v, want one retry notice", h.notices)
		}
	})

	t.Run("queue progress resets the watchdog", func(t *testing.T) {
		h := newOutputHarness()
		h.io.drain = false
		h.tick(true, true, -1) // submit 1
		for i := 1; i < waveMaxQueued; i++ {
			h.advance(8 * time.Millisecond)
			h.tick(true, true, -1)
		}
		dev := h.io.devices[0]
		// Drain one block at a time: each change counts as progress even though
		// the queue never becomes empty before the next submit.
		for i := 0; i < 10; i++ {
			dev.queuedCount = waveMaxQueued - 1
			h.advance(300 * time.Millisecond)
			h.tick(true, true, -1)
		}
		if dev.released {
			t.Fatalf("healthy queue progress was mistaken for a stall")
		}
		if len(h.notices) != 0 {
			t.Fatalf("progressing queue emitted notices: %v", h.notices)
		}
	})
}

func TestOutputIdleReleaseAndLazyReopen(t *testing.T) {
	h := newOutputHarness()
	base := h.now
	h.tick(true, true, -1)
	dev := h.io.devices[0]
	if h.eng.last != base {
		t.Fatalf("last ready tick = %v, want %v", h.eng.last, base)
	}
	// No ready audio, nothing queued: the existing 5 s idle release applies.
	h.now = base.Add(audioDeviceIdle)
	h.tick(false, false, -1)
	if dev.released {
		t.Fatalf("idle release fired at exactly 5 s; the rule is now-last > 5 s")
	}
	h.now = base.Add(audioDeviceIdle + time.Millisecond)
	h.tick(false, false, -1)
	if !dev.released || h.eng.dev != nil {
		t.Fatalf("idle device was not released after 5 s without ready audio")
	}
	if h.resets != 1 {
		t.Fatalf("idle release reset count = %d, want 1", h.resets)
	}
	if len(h.notices) != 0 {
		t.Fatalf("idle release emitted notices: %v", h.notices)
	}

	// While idle the preferred endpoint still changes. Nothing is opened until
	// audio is ready again, then the current default is used.
	h.io.prefID, h.io.prefEP = 1, "EP-IDLE-NEW"
	h.now = base.Add(audioDeviceIdle + 500*time.Millisecond)
	h.tick(false, false, -1)
	if len(h.io.openCalls) != 1 {
		t.Fatalf("idle mixer opened a device without ready audio: opens=%v", h.io.openCalls)
	}
	h.now = base.Add(audioDeviceIdle + 600*time.Millisecond)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 2 || h.io.openCalls[1] != -1 {
		t.Fatalf("lazy reopen calls = %v, want a WAVE_MAPPER open", h.io.openCalls)
	}
	if h.eng.openedEndpoint != "EP-IDLE-NEW" {
		t.Fatalf("lazy reopen endpoint = %q, want EP-IDLE-NEW", h.eng.openedEndpoint)
	}
	if len(h.notices) != 0 {
		t.Fatalf("normal idle release/reopen emitted notices: %v", h.notices)
	}
}

func TestOutputPreferredUnavailableWaitsThenRecovers(t *testing.T) {
	h := newOutputHarness()
	base := h.now
	// Idle with no preferred default: no notice and no open until audio needs it.
	h.io.prefOK = false
	h.tick(false, false, -1)
	h.tick(false, false, -1)
	if len(h.io.openCalls) != 0 || len(h.notices) != 0 || h.eng.waitingNow {
		t.Fatalf("idle unavailable default must stay silent: opens=%v notices=%v waiting=%v", h.io.openCalls, h.notices, h.eng.waitingNow)
	}
	// Ready audio with no default: announce once and keep polling.
	h.now = base.Add(8 * time.Millisecond)
	h.tick(true, true, -1)
	if len(h.notices) != 1 || h.notices[0] != noticeOutputRetrying {
		t.Fatalf("notices with ready audio and no default = %v", h.notices)
	}
	if !h.eng.waitingNow || !h.eng.failing || len(h.io.openCalls) != 0 {
		t.Fatalf("waiting state: waiting=%v failing=%v opens=%v", h.eng.waitingNow, h.eng.failing, h.io.openCalls)
	}
	h.now = base.Add(audioPreferredPollInterval)
	h.tick(true, true, -1)
	if len(h.notices) != 1 {
		t.Fatalf("unavailable default notice repeated while waiting: %v", h.notices)
	}
	// Default returns: open and recover, announcing recovery once.
	h.io.prefOK = true
	h.io.prefID, h.io.prefEP = 0, "EP-BACK"
	h.now = base.Add(2 * audioPreferredPollInterval)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 1 || h.eng.openedEndpoint != "EP-BACK" {
		t.Fatalf("reopen after default returned: opens=%v endpoint=%q", h.io.openCalls, h.eng.openedEndpoint)
	}
	if !sameStrings(h.notices, []string{noticeOutputRetrying, noticeOutputRecovered}) {
		t.Fatalf("notices = %v, want retry + recovery", h.notices)
	}
	if h.eng.failing || h.eng.waitingNow {
		t.Fatalf("after default recovered: failing=%v waiting=%v", h.eng.failing, h.eng.waitingNow)
	}
}

func TestOutputDefaultUnavailableWhilePlayingReleasesAndRecovers(t *testing.T) {
	h := newOutputHarness()
	h.tick(true, true, -1)
	dev := h.io.devices[0]
	h.advance(audioPreferredPollInterval)
	h.io.prefOK = false
	h.tick(true, true, -1)
	if !dev.released {
		t.Fatalf("open default was not released when the preferred endpoint disappeared")
	}
	if !sameStrings(h.notices, []string{noticeOutputRetrying}) {
		t.Fatalf("notices = %v, want one retry notice", h.notices)
	}
	if h.eng.dev != nil || !h.eng.waitingNow || !h.eng.failing {
		t.Fatalf("after default disappeared: dev=%v waiting=%v failing=%v", h.eng.dev, h.eng.waitingNow, h.eng.failing)
	}
	// It keeps waiting without hot-looping opens or repeating notices.
	for i := 0; i < 4; i++ {
		h.advance(audioPreferredPollInterval)
		h.tick(true, true, -1)
	}
	if len(h.io.openCalls) != 1 {
		t.Fatalf("opened a device while no default endpoint was available: %v", h.io.openCalls)
	}
	if len(h.notices) != 1 {
		t.Fatalf("notice repeated while core default was missing: %v", h.notices)
	}
	h.io.prefOK = true
	h.io.prefID, h.io.prefEP = 2, "EP-RESTORED"
	h.advance(audioPreferredPollInterval)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 2 || h.eng.openedEndpoint != "EP-RESTORED" {
		t.Fatalf("did not reopen the restored default: opens=%v endpoint=%q", h.io.openCalls, h.eng.openedEndpoint)
	}
	if !sameStrings(h.notices, []string{noticeOutputRetrying, noticeOutputRecovered}) {
		t.Fatalf("notices = %v, want retry + recovery", h.notices)
	}
}

func TestOutputExplicitMappingFallsBackWhileIdle(t *testing.T) {
	h := newOutputHarness()
	base := h.now
	h.io.endpoints[5] = "EP-IDLE-EXPLICIT"
	h.tick(false, false, 5) // idle: poll records the explicit mapping, no open
	if len(h.io.openCalls) != 0 {
		t.Fatalf("idle explicit selection opened a device: %v", h.io.openCalls)
	}
	h.advance(audioPreferredPollInterval)
	h.io.endpoints[5] = ""
	h.tick(false, false, 5)
	if len(h.notices) != 1 || h.notices[0] != noticeOutputFallback {
		t.Fatalf("idle fallback notices = %v, want fallback once", h.notices)
	}
	if len(h.io.openCalls) != 0 || !h.eng.hasFallback || !h.eng.waitingNow {
		t.Fatalf("idle fallback state: opens=%v fallback=%v waiting=%v", h.io.openCalls, h.eng.hasFallback, h.eng.waitingNow)
	}
	// Audio arrives: the default route opens and recovery is announced once.
	h.now = base.Add(audioPreferredPollInterval + 8*time.Millisecond)
	h.tick(true, true, 5)
	if len(h.io.openCalls) != 1 || h.io.openCalls[0] != -1 {
		t.Fatalf("fallback open = %v, want default", h.io.openCalls)
	}
	if !sameStrings(h.notices, []string{noticeOutputFallback, noticeOutputDefaultActive}) {
		t.Fatalf("notices = %v, want fallback + active-on-default", h.notices)
	}
}

// TestOutputIdleFallbackSelectionClearsWaiting covers the reviewer's idle case:
// a fallback announced while no audio ever played must not leave outputWaiting
// stuck after the user changes the selection back to the system default.
func TestOutputIdleFallbackSelectionClearsWaiting(t *testing.T) {
	h := newOutputHarness()
	base := h.now
	h.io.endpoints[5] = "EP-IDLE-EXPLICIT"
	h.tick(false, false, 5) // idle: remembers the explicit mapping, opens nothing
	h.advance(audioPreferredPollInterval)
	h.io.endpoints[5] = ""
	h.tick(false, false, 5) // mapping vanished while idle → fallback notice
	if !h.eng.hasFallback || !h.eng.failing || !h.eng.waitingNow {
		t.Fatalf("idle fallback state: fallback=%v failing=%v waiting=%v, want true/true/true",
			h.eng.hasFallback, h.eng.failing, h.eng.waitingNow)
	}

	// The user chooses the system default before any audio arrives. The old
	// failure episode and waiting flag must clear immediately, not only after
	// the first frame or a 5 s idle sweep (last is still zero here).
	h.advance(8 * time.Millisecond)
	h.tick(false, false, -1)
	if h.eng.hasFallback || h.eng.failing || h.eng.waitingNow {
		t.Fatalf("selection change left old fallback behind: fallback=%v failing=%v waiting=%v",
			h.eng.hasFallback, h.eng.failing, h.eng.waitingNow)
	}
	if len(h.notices) != 1 || h.notices[0] != noticeOutputFallback {
		t.Fatalf("selection change emitted unexpected notices: %v", h.notices)
	}

	// Audio arrives later: the default opens and the user's current choice is
	// confirmed, replacing the stale fallback hint.
	h.now = base.Add(audioPreferredPollInterval + 16*time.Millisecond)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 1 || h.io.openCalls[0] != -1 || h.eng.openedEndpoint != "EP-DEFAULT" {
		t.Fatalf("default open after reselect: opens=%v endpoint=%q", h.io.openCalls, h.eng.openedEndpoint)
	}
	if !sameStrings(h.notices, []string{noticeOutputFallback, noticeOutputDefaultSelected}) {
		t.Fatalf("notices after default selection took effect = %v", h.notices)
	}
}

// TestOutputRetryRouteAction covers the rc.12 settings-page "重试设备" button:
// an explicit device that came back after a fallback is retried immediately
// without switching the selection away and back, and a pending backoff is
// cancelled on an explicit user retry. Normal polling still does not jump back
// automatically; only this explicit action does.
func TestOutputRetryRouteAction(t *testing.T) {
	t.Run("retries explicit device after fallback", func(t *testing.T) {
		h := newOutputHarness()
		h.io.endpoints[5] = "EP-EXPLICIT"
		h.tick(true, true, 5)
		h.advance(audioPreferredPollInterval)
		h.io.endpoints[5] = ""
		h.tick(true, true, 5) // mapping vanished → fallback default
		if !h.eng.hasFallback || h.eng.openedEndpoint != "EP-DEFAULT" {
			t.Fatalf("setup fallback state: hasFallback=%v opened=%q", h.eng.hasFallback, h.eng.openedEndpoint)
		}
		if !sameStrings(h.notices, []string{noticeOutputFallback, noticeOutputDefaultActive}) {
			t.Fatalf("fallback notices = %v", h.notices)
		}
		// The device is back. Normal polling would not return to it; the retry
		// action clears the fallback and opens the explicit selection again.
		h.io.endpoints[5] = "EP-EXPLICIT"
		h.advance(8 * time.Millisecond)
		h.retry++
		h.tick(true, true, 5)
		if h.eng.hasFallback || h.eng.failing || h.eng.waitingNow {
			t.Fatalf("after retry: fallback=%v failing=%v waiting=%v, want false/false/false",
				h.eng.hasFallback, h.eng.failing, h.eng.waitingNow)
		}
		if h.eng.openedEndpoint != "EP-EXPLICIT" {
			t.Fatalf("after retry opened endpoint = %q, want EP-EXPLICIT", h.eng.openedEndpoint)
		}
		if got := h.io.openCalls[len(h.io.openCalls)-1]; got != 5 {
			t.Fatalf("after retry last open = %d, want explicit 5", got)
		}
		want := []string{noticeOutputFallback, noticeOutputDefaultActive, noticeOutputSelected}
		if !sameStrings(h.notices, want) {
			t.Fatalf("notices after retry = %v, want %v", h.notices, want)
		}
	})

	t.Run("cancels a pending backoff immediately", func(t *testing.T) {
		h := newOutputHarness()
		h.io.failOpens = 1
		h.tick(true, true, -1) // open fails → retry scheduled at +250 ms
		if len(h.io.openCalls) != 1 || h.eng.failures != 1 || h.eng.retryAt.IsZero() {
			t.Fatalf("setup failure state: opens=%v failures=%d retryAt=%v",
				h.io.openCalls, h.eng.failures, h.eng.retryAt)
		}
		if !sameStrings(h.notices, []string{noticeOutputRetrying}) {
			t.Fatalf("failure notices = %v", h.notices)
		}
		h.advance(100 * time.Millisecond)
		h.retry++
		h.tick(true, true, -1)
		if len(h.io.openCalls) != 2 {
			t.Fatalf("retry did not open immediately: opens=%v", h.io.openCalls)
		}
		if h.eng.failing || h.eng.waitingNow || h.eng.failures != 0 {
			t.Fatalf("after retry: failing=%v waiting=%v failures=%d", h.eng.failing, h.eng.waitingNow, h.eng.failures)
		}
		if want := []string{noticeOutputRetrying, noticeOutputDefaultSelected}; !sameStrings(h.notices, want) {
			t.Fatalf("notices after retry = %v, want %v", h.notices, want)
		}
	})
}

// TestOutputRetryRejectsReusedExplicitIndex covers the rc.13 safety fix: after
// an explicit output device disappears, the remembered endpoint identity is
// kept through fallback and retry. If the same WinMM index now maps to another
// device, retry must fall back again rather than opening the wrong hardware.
func TestOutputRetryRejectsReusedExplicitIndex(t *testing.T) {
	h := newOutputHarness()
	h.io.endpoints[5] = "EP-X"
	h.tick(true, true, 5) // opens X
	h.advance(audioPreferredPollInterval)
	h.io.endpoints[5] = "EP-Y" // the old index now names a different device
	h.tick(true, true, 5)      // mapping identity changed → fallback default
	if !h.eng.hasFallback || h.eng.selEndpoint != "EP-X" {
		t.Fatalf("fallback identity: hasFallback=%v selEndpoint=%q, want true/EP-X",
			h.eng.hasFallback, h.eng.selEndpoint)
	}
	if !sameStrings(h.notices, []string{noticeOutputFallback, noticeOutputDefaultActive}) {
		t.Fatalf("fallback notices = %v", h.notices)
	}
	opensBefore := len(h.io.openCalls)

	h.advance(8 * time.Millisecond)
	h.retry++
	h.tick(true, true, 5)
	if len(h.io.openCalls) != opensBefore+1 {
		t.Fatalf("retry open calls = %v, want one new default open and never index 5", h.io.openCalls)
	}
	if got := h.io.openCalls[len(h.io.openCalls)-1]; got != -1 {
		t.Fatalf("retry opened %d, want the system default (-1); it must not open reused index 5", got)
	}
	if count := countOpenID(h.io.openCalls, 5); count != 1 {
		t.Fatalf("reused explicit index 5 opened %d times, want only the original X open", count)
	}
	if h.eng.openedEndpoint != "EP-DEFAULT" {
		t.Fatalf("after rejected retry opened endpoint = %q, want EP-DEFAULT", h.eng.openedEndpoint)
	}
	want := []string{noticeOutputFallback, noticeOutputDefaultActive, noticeOutputFallback, noticeOutputDefaultActive}
	if !sameStrings(h.notices, want) {
		t.Fatalf("notices after rejected retry = %v, want %v", h.notices, want)
	}
}

func countOpenID(calls []int32, id int32) int {
	n := 0
	for _, v := range calls {
		if v == id {
			n++
		}
	}
	return n
}

// TestOutputRetryIdleDoesNotDeferSelectionNotice ensures a retry clicked while
// no audio is playing does not leave announceSelection set for a future call,
// which would otherwise surface a delayed "已切换到…" message much later.
func TestOutputRetryIdleDoesNotDeferSelectionNotice(t *testing.T) {
	h := newOutputHarness()
	h.tick(false, false, -1) // idle: poll only, no open
	h.retry++
	h.tick(false, false, -1) // idle retry: reset state, nothing to open
	if h.eng.announceSelection {
		t.Fatalf("idle retry left announceSelection set")
	}
	if len(h.io.openCalls) != 0 {
		t.Fatalf("idle retry opened a device: %v", h.io.openCalls)
	}
	if len(h.notices) != 0 {
		t.Fatalf("idle retry emitted notices: %v", h.notices)
	}
	h.advance(8 * time.Millisecond)
	h.tick(true, true, -1) // audio arrives later
	if len(h.io.openCalls) != 1 {
		t.Fatalf("audio after idle retry did not open a device: %v", h.io.openCalls)
	}
	if len(h.notices) != 0 {
		t.Fatalf("idle retry produced a delayed selection notice: %v", h.notices)
	}
}

// TestFallbackDefaultSelectionReusesHandle verifies that when the UI follows a
// disappeared explicit device back to the system default while the fallback
// default is already playing, the engine adopts it in place instead of
// releasing and reopening the same endpoint.
func TestFallbackDefaultSelectionReusesHandle(t *testing.T) {
	h := newOutputHarness()
	h.io.endpoints[5] = "EP-X"
	h.tick(true, true, 5)
	h.advance(audioPreferredPollInterval)
	h.io.endpoints[5] = ""
	h.tick(true, true, 5) // fallback default opens
	if len(h.io.openCalls) != 2 {
		t.Fatalf("setup opens = %v, want [5 -1]", h.io.openCalls)
	}
	fallbackDev := h.io.devices[1]
	opens, resets := len(h.io.openCalls), h.resets

	h.advance(8 * time.Millisecond)
	h.tick(true, true, -1) // UI selection follows to system default
	if len(h.io.openCalls) != opens {
		t.Fatalf("default adoption reopened the device: opens %v -> %v", opens, h.io.openCalls)
	}
	if fallbackDev.released {
		t.Fatalf("default adoption released the already-playing fallback device")
	}
	if h.resets != resets {
		t.Fatalf("default adoption reset the echo reference: %d -> %d", resets, h.resets)
	}
	if h.eng.hasFallback || h.eng.sel != -1 {
		t.Fatalf("after adoption: hasFallback=%v sel=%d, want false/-1", h.eng.hasFallback, h.eng.sel)
	}
	want := []string{noticeOutputFallback, noticeOutputDefaultActive, noticeOutputDefaultSelected}
	if !sameStrings(h.notices, want) {
		t.Fatalf("adoption notices = %v, want %v", h.notices, want)
	}
}

// TestRetryAfterListResetRestoresExplicitSelection models the rc.13 C# pending
// intent flow at the engine boundary: explicit X disappears, the UI follows the
// device list back to the system default, X reappears in the refreshed list and
// the retry action selects X again before bumping the retry generation. The
// engine must then reopen X (not stay on the default).
func TestRetryAfterListResetRestoresExplicitSelection(t *testing.T) {
	t.Run("output", func(t *testing.T) {
		h := newOutputHarness()
		h.io.endpoints[5] = "EP-X"
		h.tick(true, true, 5)
		h.advance(audioPreferredPollInterval)
		h.io.endpoints[5] = ""
		h.tick(true, true, 5) // fallback default
		h.advance(8 * time.Millisecond)
		h.tick(true, true, -1) // C# list reset selects system default
		if h.eng.sel != -1 {
			t.Fatalf("setup: sel=%d, want -1 after list reset", h.eng.sel)
		}

		h.io.endpoints[5] = "EP-X" // device X reappears
		h.advance(8 * time.Millisecond)
		h.retry++ // C# retry button selects pending X, Apply, then retryRoute
		h.tick(true, true, 5)
		if h.eng.hasFallback || h.eng.openedEndpoint != "EP-X" {
			t.Fatalf("after restored retry: fallback=%v endpoint=%q, want false/EP-X",
				h.eng.hasFallback, h.eng.openedEndpoint)
		}
		if got := h.io.openCalls[len(h.io.openCalls)-1]; got != 5 {
			t.Fatalf("after restored retry last open = %d, want 5", got)
		}
		want := []string{noticeOutputFallback, noticeOutputDefaultActive, noticeOutputDefaultSelected, noticeOutputSelected}
		if !sameStrings(h.notices, want) {
			t.Fatalf("notices = %v, want %v", h.notices, want)
		}
	})

	t.Run("input", func(t *testing.T) {
		h := newInputHarness(false)
		defer h.cancel()
		h.io.endpoints[3] = "EP-X"
		if !h.supervise(3) || !h.deliver() {
			t.Fatalf("initial explicit microphone did not work")
		}
		h.advance(audioPreferredPollInterval)
		h.io.endpoints[3] = ""
		if !h.supervise(3) || !h.deliver() {
			t.Fatalf("fallback default microphone did not work")
		}
		h.advance(8 * time.Millisecond)
		if h.supervise(-1) {
			t.Fatalf("list reset unexpectedly reopened the fallback default")
		}
		if !h.deliver() {
			t.Fatalf("fallback default stopped delivering during list reset")
		}
		if h.eng.sel != -1 {
			t.Fatalf("setup: sel=%d, want -1 after list reset", h.eng.sel)
		}

		h.io.endpoints[3] = "EP-X" // device X reappears
		h.advance(8 * time.Millisecond)
		h.retry++ // C# retry button selects pending X, Apply, then retryRoute
		if !h.supervise(3) || !h.deliver() {
			t.Fatalf("retry did not restore the explicit microphone")
		}
		if h.eng.hasFallback || h.eng.openedEndpoint != "EP-X" {
			t.Fatalf("after restored retry: fallback=%v endpoint=%q, want false/EP-X",
				h.eng.hasFallback, h.eng.openedEndpoint)
		}
		if got := h.io.openCalls[len(h.io.openCalls)-1]; got != 3 {
			t.Fatalf("after restored retry last open = %d, want 3", got)
		}
		want := []string{noticeInputFallback, noticeInputDefaultActive, noticeInputDefaultSelected, noticeInputSelected}
		if !sameStrings(h.notices, want) {
			t.Fatalf("notices = %v, want %v", h.notices, want)
		}
	})
}

// TestOutputReleaseResetsEchoReference pins the AEC safety hook: every path
// that releases the waveOut handle (default switch, explicit fallback, write
// failure, watchdog, idle release) must drop the old endpoint's reference
// frames. Otherwise the next device session could subtract audio that is not
// playing on it for up to the 230 ms reference window.
func TestOutputReleaseResetsEchoReference(t *testing.T) {
	h := newOutputHarness()
	h.tick(true, true, -1)
	if h.resets != 0 {
		t.Fatalf("initial open reset the reference: resets=%d", h.resets)
	}

	// Default switch: old endpoint released, new one opened.
	h.advance(audioPreferredPollInterval)
	h.io.prefID, h.io.prefEP = 1, "EP-OTHER"
	h.tick(true, true, -1)
	if h.resets != 1 {
		t.Fatalf("default switch reset count = %d, want 1", h.resets)
	}

	// Idle release after the existing 5 s window.
	h.advance(audioDeviceIdle + time.Millisecond)
	h.tick(false, false, -1)
	if h.resets != 2 {
		t.Fatalf("idle release reset count = %d, want 2", h.resets)
	}

	// Write failure on the next lazily opened device.
	h.advance(8 * time.Millisecond)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 3 {
		t.Fatalf("lazy reopen opens = %v, want three opens by now", h.io.openCalls)
	}
	dev := h.io.devices[2]
	dev.failNext = true
	h.advance(8 * time.Millisecond)
	h.tick(true, true, -1)
	if !dev.released {
		t.Fatalf("write-failed device was not released")
	}
	if h.resets != 3 {
		t.Fatalf("write-failure reset count = %d, want 3", h.resets)
	}
}

// TestOutputIdleClearsStaleFailureEpisode ensures a failure from before a long
// silence does not leave outputWaiting stuck on (the UI has no output label,
// but the optional controls field must be truthful) and does not later emit a
// recovery notice for an episode the user has already moved past.
func TestOutputIdleClearsStaleFailureEpisode(t *testing.T) {
	h := newOutputHarness()
	h.io.drain = false
	h.tick(true, true, -1) // open + submit one frame; the fake queue never drains
	h.advance(audioOutputStallTimeout)
	h.tick(true, true, -1)
	if !h.eng.failing || !h.eng.waitingNow {
		t.Fatalf("stall did not start a failure episode: failing=%v waiting=%v", h.eng.failing, h.eng.waitingNow)
	}
	if !sameStrings(h.notices, []string{noticeOutputRetrying}) {
		t.Fatalf("notices after stall = %v, want one retry notice", h.notices)
	}
	if h.eng.retryAt.IsZero() {
		t.Fatalf("stall did not schedule a retry")
	}

	// No audio for longer than the idle window: forget the stale episode.
	h.advance(audioDeviceIdle + time.Second)
	h.tick(false, false, -1)
	if h.eng.failing || h.eng.waitingNow || !h.eng.retryAt.IsZero() {
		t.Fatalf("stale failure survived idle: failing=%v waiting=%v retryAt=%v",
			h.eng.failing, h.eng.waitingNow, h.eng.retryAt)
	}
	if len(h.waits) == 0 || h.waits[len(h.waits)-1] {
		t.Fatalf("waiting state was not cleared after idle: %v", h.waits)
	}

	// Audio returns: the engine opens immediately and does not announce a
	// recovery for the forgotten episode.
	h.advance(8 * time.Millisecond)
	h.tick(true, true, -1)
	if len(h.io.openCalls) != 2 {
		t.Fatalf("opens after idle recovery = %v, want a fresh open", h.io.openCalls)
	}
	if !sameStrings(h.notices, []string{noticeOutputRetrying}) {
		t.Fatalf("stale recovery notice appeared: %v", h.notices)
	}
}

// --- fake input backend ----------------------------------------------------

type fakeCaptureDevice struct {
	pending   bool
	readdFail bool
	released  bool
	readPos   []int
	reads     int
}

func (d *fakeCaptureDevice) done(int) bool { return d.pending }
func (d *fakeCaptureDevice) frame(int) []int16 {
	d.reads++
	return []int16{int16(d.reads)}
}
func (d *fakeCaptureDevice) readd(pos int) bool {
	d.readPos = append(d.readPos, pos)
	if d.readdFail {
		d.readdFail = false
		return false
	}
	return true
}
func (d *fakeCaptureDevice) release() { d.released = true }

type fakeCaptureIO struct {
	prefID          int32
	prefEP          string
	prefOK          bool
	prefCalls       int
	endpoints       map[int32]string
	openCalls       []int32
	failOpens       int
	readdFailOnOpen bool
	devices         []*fakeCaptureDevice
	pending         bool
}

func (f *fakeCaptureIO) preferred() (int32, string, bool) {
	f.prefCalls++
	return f.prefID, f.prefEP, f.prefOK
}
func (f *fakeCaptureIO) endpoint(id int32) string { return f.endpoints[id] }
func (f *fakeCaptureIO) open(id int32) (captureDevice, error) {
	f.openCalls = append(f.openCalls, id)
	if f.failOpens > 0 {
		f.failOpens--
		return nil, errors.New("open failed")
	}
	// readdFailOnOpen models an endpoint that opens but whose first
	// waveInAddBuffer fails, so the backoff must survive open().
	d := &fakeCaptureDevice{pending: f.pending, readdFail: f.readdFailOnOpen}
	f.devices = append(f.devices, d)
	return d, nil
}

type inputStatus struct{ ready, waiting bool }

type inputHarness struct {
	eng       *inputEngine
	io        *fakeCaptureIO
	ctx       context.Context
	cancel    context.CancelFunc
	notices   []string
	statusLog []inputStatus
	now       time.Time
	retry     int32
}

func newInputHarness(monitor bool) *inputHarness {
	ctx, cancel := context.WithCancel(context.Background())
	io := &fakeCaptureIO{
		prefID:    0,
		prefEP:    "EP-MIC",
		prefOK:    true,
		endpoints: map[int32]string{},
		pending:   true,
	}
	h := &inputHarness{io: io, ctx: ctx, cancel: cancel, now: time.Unix(1700000000, 0)}
	h.eng = newInputEngine(ctx, io, monitor, captureHooks{
		notice: func(msg string) { h.notices = append(h.notices, msg) },
		status: func(ready, waiting bool) {
			h.statusLog = append(h.statusLog, inputStatus{ready: ready, waiting: waiting})
		},
	})
	return h
}

func (h *inputHarness) supervise(desired int32) bool {
	return h.eng.supervise(h.now, desired, h.retry)
}

func (h *inputHarness) deliver() bool {
	dst := make([]int16, audioOutFrameSamples)
	_, ok := h.eng.read(h.now, dst)
	return ok
}

func (h *inputHarness) advance(d time.Duration) { h.now = h.now.Add(d) }

func (h *inputHarness) statuses() []inputStatus { return append([]inputStatus(nil), h.statusLog...) }

func sameStatuses(got, want []inputStatus) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

// --- input tests -----------------------------------------------------------

func TestInputDefaultFollowsPreferredEndpoint(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	if !h.supervise(-1) {
		t.Fatalf("first supervise did not open the default microphone")
	}
	if len(h.io.openCalls) != 1 || h.io.openCalls[0] != -1 {
		t.Fatalf("opens = %v, want WAVE_MAPPER", h.io.openCalls)
	}
	if !h.deliver() {
		t.Fatalf("first capture block was not delivered")
	}
	h.advance(4 * time.Millisecond)
	if !h.deliver() {
		t.Fatalf("second capture block was not delivered")
	}
	first := h.io.devices[0]
	if len(h.notices) != 0 {
		t.Fatalf("initial capture emitted notices: %v", h.notices)
	}

	// System default microphone moves while recording.
	h.advance(audioPreferredPollInterval)
	h.io.prefID, h.io.prefEP = 1, "EP-MIC-2"
	if !h.supervise(-1) {
		t.Fatalf("default microphone change did not reopen")
	}
	if !first.released {
		t.Fatalf("old preferred microphone was not released")
	}
	if len(h.io.openCalls) != 2 || h.io.openCalls[1] != -1 {
		t.Fatalf("reopen calls = %v, want another WAVE_MAPPER open", h.io.openCalls)
	}
	if h.eng.openedEndpoint != "EP-MIC-2" {
		t.Fatalf("opened endpoint = %q, want EP-MIC-2", h.eng.openedEndpoint)
	}
	second := h.io.devices[1]
	h.advance(4 * time.Millisecond)
	if !h.deliver() {
		t.Fatalf("capture block after default switch was not delivered")
	}
	// The new session starts at ring index 0 again.
	if len(second.readPos) == 0 || second.readPos[0] != 0 {
		t.Fatalf("reopened session first read at %v, want ring index 0", second.readPos)
	}
	if first.readPos[0] != 0 || len(first.readPos) < 2 || first.readPos[1] != 1 {
		t.Fatalf("first session ring indices = %v, want 0 then 1", first.readPos)
	}
	if len(h.notices) != 0 {
		t.Fatalf("normal default microphone switch emitted notices: %v", h.notices)
	}
	// The initial state and a normal default follow are "opening" (not ready,
	// not waiting); waiting is reserved for failures/missing devices.
	want := []inputStatus{{false, false}, {true, false}, {false, false}, {true, false}}
	if got := h.statuses(); !sameStatuses(got, want) {
		t.Fatalf("status transitions = %v, want %v", got, want)
	}
}

func TestInputExplicitSelectionIgnoresDefaultChanges(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	h.io.endpoints[3] = "EP-USB"
	if !h.supervise(3) {
		t.Fatalf("explicit microphone did not open")
	}
	if !h.deliver() {
		t.Fatalf("explicit capture block was not delivered")
	}
	first := h.io.devices[0]
	h.advance(audioPreferredPollInterval)
	h.io.prefEP = "EP-OTHER"
	if h.supervise(3) {
		t.Fatalf("explicit microphone was reopened because the default changed")
	}
	if first.released || len(h.io.openCalls) != 1 {
		t.Fatalf("default change disturbed explicit microphone: opens=%v released=%v", h.io.openCalls, first.released)
	}
	if len(h.notices) != 0 {
		t.Fatalf("explicit microphone emitted notices on default change: %v", h.notices)
	}
}

func TestInputExplicitMappingFallback(t *testing.T) {
	t.Run("mapping changed", func(t *testing.T) {
		h := newInputHarness(false)
		defer h.cancel()
		h.io.endpoints[3] = "EP-USB"
		h.supervise(3)
		h.deliver()
		first := h.io.devices[0]

		h.advance(audioPreferredPollInterval)
		h.io.endpoints[3] = "EP-REUSED"
		if !h.supervise(3) {
			t.Fatalf("fallback default microphone did not open")
		}
		if !first.released {
			t.Fatalf("explicit microphone handle was not released on fallback")
		}
		if len(h.io.openCalls) != 2 || h.io.openCalls[1] != -1 {
			t.Fatalf("opens = %v, want [3 -1]", h.io.openCalls)
		}
		if !h.eng.hasFallback || h.eng.fallbackFor != 3 {
			t.Fatalf("fallback state = (%v, %d), want (true, 3)", h.eng.hasFallback, h.eng.fallbackFor)
		}
		if !sameStrings(h.notices, []string{noticeInputFallback}) {
			t.Fatalf("notices before first default block = %v, want fallback only", h.notices)
		}
		if !h.deliver() {
			t.Fatalf("fallback default microphone did not capture")
		}
		if !sameStrings(h.notices, []string{noticeInputFallback, noticeInputDefaultActive}) {
			t.Fatalf("notices after fallback recovery = %v", h.notices)
		}
		if h.eng.failing || h.eng.waitingNow || h.eng.ready == false {
			t.Fatalf("after fallback recovery: failing=%v waiting=%v ready=%v", h.eng.failing, h.eng.waitingNow, h.eng.ready)
		}
		// No repeated fallback notices on later polls.
		for i := 0; i < 3; i++ {
			h.advance(audioPreferredPollInterval)
			h.supervise(3)
			h.deliver()
		}
		if !sameStrings(h.notices, []string{noticeInputFallback, noticeInputDefaultActive}) {
			t.Fatalf("fallback notice repeated across polls: %v", h.notices)
		}

		// The user returns to the explicit device by switching to the default and
		// then back. (Selecting the identical value again produces no change
		// event; that is a documented rc.9 limitation, not tested as a retry.)
		h.io.endpoints[3] = "EP-USB"
		h.advance(4 * time.Millisecond)
		opensBefore := len(h.io.openCalls)
		// The fallback default is already capturing; following the UI back to the
		// system default adopts it in place without releasing/reopening it.
		if h.supervise(-1) || len(h.io.openCalls) != opensBefore {
			t.Fatalf("reselecting default reopened the already-active fallback capture (opens %v -> %v)",
				opensBefore, len(h.io.openCalls))
		}
		if !h.deliver() {
			t.Fatalf("the default microphone did not capture after reselect")
		}
		h.advance(4 * time.Millisecond)
		if !h.supervise(3) {
			t.Fatalf("reselecting explicit microphone did not restart capture")
		}
		if !h.deliver() {
			t.Fatalf("the explicit microphone did not capture after reselect")
		}
		if h.eng.hasFallback {
			t.Fatalf("reselecting explicit microphone did not clear fallback")
		}
		if got := h.io.openCalls[len(h.io.openCalls)-1]; got != 3 {
			t.Fatalf("last open = %d, want explicit 3", got)
		}
		if h.eng.openedEndpoint != "EP-USB" {
			t.Fatalf("reselect opened endpoint = %q, want EP-USB", h.eng.openedEndpoint)
		}
		// Each deliberate selection confirms the route that took effect, so the
		// old fallback/default hint does not remain on screen.
		wantNotices := []string{noticeInputFallback, noticeInputDefaultActive, noticeInputDefaultSelected, noticeInputSelected}
		if !sameStrings(h.notices, wantNotices) {
			t.Fatalf("reselect notices = %v, want %v", h.notices, wantNotices)
		}
	})

	t.Run("mapping empty", func(t *testing.T) {
		h := newInputHarness(false)
		defer h.cancel()
		h.io.endpoints[9] = "" // no endpoint for the explicit microphone
		if !h.supervise(9) {
			t.Fatalf("missing explicit microphone did not fall back to default")
		}
		if len(h.io.openCalls) != 1 || h.io.openCalls[0] != -1 {
			t.Fatalf("opens = %v, want default", h.io.openCalls)
		}
		if !sameStrings(h.notices, []string{noticeInputFallback}) {
			t.Fatalf("notices = %v, want fallback once", h.notices)
		}
		h.deliver()
		if !sameStrings(h.notices, []string{noticeInputFallback, noticeInputDefaultActive}) {
			t.Fatalf("notices after recovery = %v", h.notices)
		}
	})

	t.Run("monitor fallback uses the monitor default message", func(t *testing.T) {
		h := newInputHarness(true)
		defer h.cancel()
		if !h.supervise(9) {
			t.Fatalf("monitor with an invalid explicit mic did not fall back to default")
		}
		if !sameStrings(h.notices, []string{noticeInputFallback}) {
			t.Fatalf("notices before first block = %v, want fallback only", h.notices)
		}
		if !h.deliver() {
			t.Fatalf("fallback monitor device did not capture")
		}
		if !sameStrings(h.notices, []string{noticeInputFallback, noticeMonitorDefaultActive}) {
			t.Fatalf("monitor fallback notices = %v, want fallback + monitor default active", h.notices)
		}
	})
}

func TestInputOpenFailureBackoffSequenceAndRecovery(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	h.io.failOpens = 5
	base := h.now

	attempt := func(at time.Duration, wantOpens int, wantOpened bool) {
		t.Helper()
		h.now = base.Add(at)
		opened := h.supervise(-1)
		if opened != wantOpened {
			t.Fatalf("at +%v opened=%v, want %v", at, opened, wantOpened)
		}
		if len(h.io.openCalls) != wantOpens {
			t.Fatalf("at +%v open attempts = %d, want %d", at, len(h.io.openCalls), wantOpens)
		}
	}
	attempt(0, 1, false)
	if !sameStrings(h.notices, []string{noticeInputRetrying}) {
		t.Fatalf("notices after first failure = %v, want one retry notice", h.notices)
	}
	if !h.eng.waitingNow || h.eng.ready {
		t.Fatalf("open failure status: waiting=%v ready=%v, want waiting and not ready", h.eng.waitingNow, h.eng.ready)
	}
	attempt(249*time.Millisecond, 1, false)
	attempt(250*time.Millisecond, 2, false)
	attempt(749*time.Millisecond, 2, false)
	attempt(750*time.Millisecond, 3, false)
	attempt(1749*time.Millisecond, 3, false)
	attempt(1750*time.Millisecond, 4, false)
	attempt(3749*time.Millisecond, 4, false)
	attempt(3750*time.Millisecond, 5, false)
	attempt(5749*time.Millisecond, 5, false)
	attempt(5750*time.Millisecond, 6, true)

	if !h.deliver() {
		t.Fatalf("recovered microphone did not deliver a capture block")
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying, noticeInputRecovered}) {
		t.Fatalf("notices = %v, want one retry + one recovery", h.notices)
	}
	if h.eng.failing || h.eng.waitingNow || !h.eng.ready || h.eng.failures != 0 {
		t.Fatalf("after recovery: failing=%v waiting=%v ready=%v failures=%d", h.eng.failing, h.eng.waitingNow, h.eng.ready, h.eng.failures)
	}
}

func TestInputMissingDoneWatchdog(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	if !h.supervise(-1) {
		t.Fatalf("initial open failed")
	}
	if !h.deliver() {
		t.Fatalf("initial block was not delivered")
	}
	dev := h.io.devices[0]

	// A healthy device keeps completing blocks: each successful read refreshes
	// lastDone, so there is no watchdog even after several seconds.
	for i := 0; i < 4; i++ {
		h.advance(audioPreferredPollInterval)
		h.supervise(-1)
		if !h.deliver() {
			t.Fatalf("healthy capture stopped delivering at step %d", i)
		}
	}
	if dev.released {
		t.Fatalf("healthy capture was recycled")
	}

	// Driver stops completing buffers (no WHDR_DONE). The 1.2 s threshold is
	// measured from the last completed block.
	lastDelivery := h.now
	h.advance(audioInputDoneTimeout)
	if h.supervise(-1) {
		t.Fatalf("watchdog reopened a device that was not yet timed out")
	}
	if dev.released {
		t.Fatalf("watchdog fired at exactly 1.2 s; the rule is now-lastDone > 1.2 s")
	}
	h.advance(time.Millisecond)
	if h.supervise(-1) {
		t.Fatalf("watchdog released the stalled device and reopened in the same tick")
	}
	if !dev.released {
		t.Fatalf("stalled capture device was not recycled after 1.2 s without WHDR_DONE")
	}
	if h.eng.ready || !h.eng.waitingNow {
		t.Fatalf("after missing DONE: ready=%v waiting=%v, want false/true", h.eng.ready, h.eng.waitingNow)
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying}) {
		t.Fatalf("watchdog notices = %v, want one retry notice", h.notices)
	}

	// Backoff 250 ms, then a new session; its first block restores ready and
	// announces recovery once.
	h.now = lastDelivery.Add(audioInputDoneTimeout + time.Millisecond + 249*time.Millisecond)
	if h.supervise(-1) {
		t.Fatalf("reopened before the 250 ms backoff after missing DONE")
	}
	h.advance(time.Millisecond)
	if !h.supervise(-1) {
		t.Fatalf("did not reopen 250 ms after the missing-DONE failure")
	}
	if len(h.io.openCalls) != 2 || h.io.openCalls[1] != -1 {
		t.Fatalf("opens = %v, want [-1 -1]", h.io.openCalls)
	}
	h.deliver()
	if !sameStrings(h.notices, []string{noticeInputRetrying, noticeInputRecovered}) {
		t.Fatalf("notices after watchdog recovery = %v", h.notices)
	}
	if !h.eng.ready || h.eng.waitingNow || h.eng.failing {
		t.Fatalf("after watchdog recovery: ready=%v waiting=%v failing=%v", h.eng.ready, h.eng.waitingNow, h.eng.failing)
	}
}

func TestInputAddBufferFailureReopensWithBackoffAndResetsOnSuccess(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	base := h.now
	if !h.supervise(-1) {
		t.Fatalf("initial open failed")
	}
	first := h.io.devices[0]
	first.readdFail = true
	if h.deliver() {
		t.Fatalf("a frame whose waveInAddBuffer failed was still delivered")
	}
	if !first.released {
		t.Fatalf("device was not released after waveInAddBuffer failed")
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying}) {
		t.Fatalf("notices = %v, want one retry notice", h.notices)
	}
	if h.eng.dev != nil || h.eng.ready || !h.eng.waitingNow {
		t.Fatalf("after AddBuffer failure: dev=%v ready=%v waiting=%v, want no device, not ready, waiting", h.eng.dev, h.eng.ready, h.eng.waitingNow)
	}

	h.now = base.Add(249 * time.Millisecond)
	if h.supervise(-1) {
		t.Fatalf("reopened before the 250 ms backoff after AddBuffer failure")
	}
	h.now = base.Add(250 * time.Millisecond)
	if !h.supervise(-1) {
		t.Fatalf("did not reopen 250 ms after AddBuffer failure")
	}
	if len(h.io.openCalls) != 2 {
		t.Fatalf("opens = %v, want [-1 -1]", h.io.openCalls)
	}
	second := h.io.devices[1]
	if !h.deliver() {
		t.Fatalf("reopened microphone did not deliver")
	}
	if len(second.readPos) == 0 || second.readPos[0] != 0 {
		t.Fatalf("reopened session first read = %v, want ring index 0", second.readPos)
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying, noticeInputRecovered}) {
		t.Fatalf("notices after recovery = %v", h.notices)
	}

	// Success reset the backoff: the next AddBuffer failure waits 250 ms again.
	second.readdFail = true
	if h.deliver() {
		t.Fatalf("a frame whose waveInAddBuffer failed (second session) was delivered")
	}
	if !second.released {
		t.Fatalf("second device was not released after waveInAddBuffer failed")
	}
	if len(h.notices) != 3 || h.notices[2] != noticeInputRetrying {
		t.Fatalf("notices after second failure = %v", h.notices)
	}
	h.advance(249 * time.Millisecond)
	if h.supervise(-1) {
		t.Fatalf("retried before the reset 250 ms backoff")
	}
	h.advance(time.Millisecond)
	if !h.supervise(-1) {
		t.Fatalf("did not reopen after the reset 250 ms backoff")
	}
	h.deliver()
	if !sameStrings(h.notices, []string{noticeInputRetrying, noticeInputRecovered, noticeInputRetrying, noticeInputRecovered}) {
		t.Fatalf("notices after second recovery = %v", h.notices)
	}
}

// TestInputReaddFailureAfterOpenKeepsBackoff covers an endpoint that opens but
// never yields a usable first block (here its first waveInAddBuffer fails every
// time). The open must not reset the attempt counter: retries escalate
// 250 → 500 → 1000 → 2000 ms and recover only after a block is actually read.
func TestInputReaddFailureAfterOpenKeepsBackoff(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	h.io.readdFailOnOpen = true
	base := h.now

	openAt := func(at time.Duration, wantOpens int, wantOpened bool) {
		t.Helper()
		h.now = base.Add(at)
		if opened := h.supervise(-1); opened != wantOpened {
			t.Fatalf("at +%v supervise opened=%v, want %v", at, opened, wantOpened)
		}
		if len(h.io.openCalls) != wantOpens {
			t.Fatalf("at +%v open attempts = %d, want %d", at, len(h.io.openCalls), wantOpens)
		}
	}

	openAt(0, 1, true)
	if h.deliver() {
		t.Fatalf("a block whose first waveInAddBuffer failed was delivered")
	}
	if !h.eng.failing || h.eng.failures != 1 || h.eng.ready || !h.eng.waitingNow {
		t.Fatalf("after first readd failure: failing=%v failures=%d ready=%v waiting=%v, want true/1/false/true",
			h.eng.failing, h.eng.failures, h.eng.ready, h.eng.waitingNow)
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying}) {
		t.Fatalf("notices after first readd failure = %v", h.notices)
	}

	openAt(249*time.Millisecond, 1, false)
	openAt(250*time.Millisecond, 2, true) // retry after 250 ms
	if h.deliver() {
		t.Fatalf("second device's failed readd delivered a block")
	}
	if h.eng.failures != 2 {
		t.Fatalf("failures after second readd failure = %d, want 2", h.eng.failures)
	}
	openAt(749*time.Millisecond, 2, false)
	openAt(750*time.Millisecond, 3, true) // retry after 500 ms
	if h.deliver() {
		t.Fatalf("third device's failed readd delivered a block")
	}
	if h.eng.failures != 3 {
		t.Fatalf("failures after third readd failure = %d, want 3", h.eng.failures)
	}
	openAt(1749*time.Millisecond, 3, false)
	openAt(1750*time.Millisecond, 4, true) // retry after 1000 ms
	if h.deliver() {
		t.Fatalf("fourth device's failed readd delivered a block")
	}
	openAt(3749*time.Millisecond, 4, false)
	openAt(3750*time.Millisecond, 5, true) // retry after 2000 ms
	if h.deliver() {
		t.Fatalf("fifth device's failed readd delivered a block")
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying}) {
		t.Fatalf("repeated readd failures emitted extra notices: %v", h.notices)
	}

	// Only a real captured block resets the counter and announces recovery.
	h.io.readdFailOnOpen = false
	openAt(5750*time.Millisecond, 6, true)
	if !h.deliver() {
		t.Fatalf("recovered device did not deliver its first block")
	}
	if h.eng.failing || h.eng.failures != 0 || !h.eng.ready || h.eng.waitingNow {
		t.Fatalf("after accepted block: failing=%v failures=%d ready=%v waiting=%v, want false/0/true/false",
			h.eng.failing, h.eng.failures, h.eng.ready, h.eng.waitingNow)
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying, noticeInputRecovered}) {
		t.Fatalf("notices after recovery = %v, want one retry + one recovery", h.notices)
	}
}

func TestInputMonitorUsesMonitorNotices(t *testing.T) {
	h := newInputHarness(true)
	defer h.cancel()
	h.io.failOpens = 1
	if h.supervise(-1) {
		t.Fatalf("monitor reported an open despite waveInOpen failing")
	}
	if !sameStrings(h.notices, []string{noticeMonitorRetrying}) {
		t.Fatalf("monitor notices = %v, want monitor retry text", h.notices)
	}
	h.advance(250 * time.Millisecond)
	if !h.supervise(-1) {
		t.Fatalf("monitor did not reopen after backoff")
	}
	if !h.deliver() {
		t.Fatalf("monitor did not capture after reopen")
	}
	if !sameStrings(h.notices, []string{noticeMonitorRetrying, noticeMonitorRecovered}) {
		t.Fatalf("monitor notices = %v, want monitor retry + monitor recovery", h.notices)
	}
}

func TestInputRetryWakesOnSelectionOrPreferredChange(t *testing.T) {
	t.Run("selection change", func(t *testing.T) {
		h := newInputHarness(false)
		defer h.cancel()
		h.io.failOpens = 1
		base := h.now
		if h.supervise(-1) {
			t.Fatalf("initial open unexpectedly succeeded")
		}
		h.advance(100 * time.Millisecond)
		h.io.endpoints[4] = "EP-4"
		if !h.supervise(4) {
			t.Fatalf("selection change did not wake the retry immediately")
		}
		if len(h.io.openCalls) != 2 || h.io.openCalls[0] != -1 || h.io.openCalls[1] != 4 {
			t.Fatalf("opens = %v, want [-1 4]", h.io.openCalls)
		}
		if h.now.Sub(base) != 100*time.Millisecond {
			t.Fatalf("selection wake took an unexpected advance")
		}
		if !h.deliver() {
			t.Fatalf("woken microphone did not deliver a block")
		}
		// A user selection supersedes the failed default attempt: the new
		// explicit route is confirmed when its first block arrives.
		if !sameStrings(h.notices, []string{noticeInputRetrying, noticeInputSelected}) {
			t.Fatalf("notices = %v, want retry + selected route", h.notices)
		}
	})

	t.Run("preferred endpoint change", func(t *testing.T) {
		h := newInputHarness(false)
		defer h.cancel()
		h.io.failOpens = 3
		base := h.now
		h.supervise(-1) // attempt 1 fails, retry +250 ms
		h.now = base.Add(250 * time.Millisecond)
		h.supervise(-1) // attempt 2 fails, retry +750 ms
		h.now = base.Add(500 * time.Millisecond)
		h.supervise(-1) // poll only
		h.now = base.Add(750 * time.Millisecond)
		h.supervise(-1) // attempt 3 fails, retry +1750 ms
		if len(h.io.openCalls) != 3 {
			t.Fatalf("open attempts before wake = %d, want 3", len(h.io.openCalls))
		}
		h.io.prefEP = "EP-MIC-WAKE"
		h.now = base.Add(1000 * time.Millisecond)
		if !h.supervise(-1) {
			t.Fatalf("preferred microphone change did not wake the retry")
		}
		if len(h.io.openCalls) != 4 {
			t.Fatalf("opens after wake = %v, want 4 attempts", h.io.openCalls)
		}
		if h.eng.openedEndpoint != "EP-MIC-WAKE" {
			t.Fatalf("woke session endpoint = %q, want EP-MIC-WAKE", h.eng.openedEndpoint)
		}
		if !h.deliver() {
			t.Fatalf("woken microphone did not deliver a block")
		}
		if !sameStrings(h.notices, []string{noticeInputRetrying, noticeInputRecovered}) {
			t.Fatalf("notices = %v", h.notices)
		}
	})
}

func TestInputPreferredUnavailableWaitsThenRecovers(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	if !h.supervise(-1) {
		t.Fatalf("initial open failed")
	}
	if !h.deliver() {
		t.Fatalf("initial block not delivered")
	}
	first := h.io.devices[0]

	h.advance(audioPreferredPollInterval)
	h.io.prefOK = false
	if h.supervise(-1) {
		t.Fatalf("opened a microphone while no preferred input existed")
	}
	if !first.released {
		t.Fatalf("capture on the vanished default microphone was not released")
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying}) {
		t.Fatalf("notices = %v, want one retry notice", h.notices)
	}
	if h.eng.ready || !h.eng.waitingNow {
		t.Fatalf("waiting state: ready=%v waiting=%v", h.eng.ready, h.eng.waitingNow)
	}

	// While no preferred input exists there is nothing to open and no spam.
	for i := 0; i < 3; i++ {
		h.advance(audioPreferredPollInterval)
		if h.supervise(-1) {
			t.Fatalf("opened a microphone while preferred input was still missing")
		}
	}
	if len(h.io.openCalls) != 1 {
		t.Fatalf("open attempts while preferred missing = %v", h.io.openCalls)
	}
	if len(h.notices) != 1 {
		t.Fatalf("retry notice repeated while preferred missing: %v", h.notices)
	}

	h.io.prefOK = true
	h.io.prefID, h.io.prefEP = 2, "EP-MIC-BACK"
	h.advance(audioPreferredPollInterval)
	if !h.supervise(-1) {
		t.Fatalf("preferred microphone return did not reopen")
	}
	if h.eng.openedEndpoint != "EP-MIC-BACK" {
		t.Fatalf("reopened endpoint = %q, want EP-MIC-BACK", h.eng.openedEndpoint)
	}
	if !h.deliver() {
		t.Fatalf("reopened microphone delivered no block")
	}
	if !sameStrings(h.notices, []string{noticeInputRetrying, noticeInputRecovered}) {
		t.Fatalf("notices after recovery = %v", h.notices)
	}
	if !h.eng.ready || h.eng.waitingNow || h.eng.failing {
		t.Fatalf("after recovery: ready=%v waiting=%v failing=%v", h.eng.ready, h.eng.waitingNow, h.eng.failing)
	}
}

// TestInputRetryRouteAction covers the microphone side of the rc.12 "重试设备"
// action: after an explicit microphone fell back to the system default, retry
// clears the fallback and opens the explicit device immediately; a retry during
// open backoff also wakes immediately. Normal preferred polling still never
// jumps back on its own.
func TestInputRetryRouteAction(t *testing.T) {
	t.Run("retries explicit microphone after fallback", func(t *testing.T) {
		h := newInputHarness(false)
		defer h.cancel()
		h.io.endpoints[3] = "EP-USB"
		if !h.supervise(3) || !h.deliver() {
			t.Fatalf("initial explicit microphone did not work")
		}
		h.advance(audioPreferredPollInterval)
		h.io.endpoints[3] = ""
		if !h.supervise(3) || !h.deliver() {
			t.Fatalf("fallback default microphone did not work")
		}
		if !h.eng.hasFallback || h.eng.openedEndpoint != "EP-MIC" {
			t.Fatalf("setup fallback state: fallback=%v opened=%q", h.eng.hasFallback, h.eng.openedEndpoint)
		}
		if !sameStrings(h.notices, []string{noticeInputFallback, noticeInputDefaultActive}) {
			t.Fatalf("fallback notices = %v", h.notices)
		}

		h.io.endpoints[3] = "EP-USB"
		h.advance(8 * time.Millisecond)
		h.retry++
		if !h.supervise(3) || !h.deliver() {
			t.Fatalf("retry did not reopen the explicit microphone")
		}
		if h.eng.hasFallback || h.eng.failing || h.eng.waitingNow {
			t.Fatalf("after retry: fallback=%v failing=%v waiting=%v, want false/false/false",
				h.eng.hasFallback, h.eng.failing, h.eng.waitingNow)
		}
		if h.eng.openedEndpoint != "EP-USB" {
			t.Fatalf("after retry opened endpoint = %q, want EP-USB", h.eng.openedEndpoint)
		}
		if got := h.io.openCalls[len(h.io.openCalls)-1]; got != 3 {
			t.Fatalf("after retry last open = %d, want explicit 3", got)
		}
		want := []string{noticeInputFallback, noticeInputDefaultActive, noticeInputSelected}
		if !sameStrings(h.notices, want) {
			t.Fatalf("notices after retry = %v, want %v", h.notices, want)
		}
	})

	t.Run("cancels a pending backoff immediately", func(t *testing.T) {
		h := newInputHarness(false)
		defer h.cancel()
		h.io.failOpens = 1
		if h.supervise(-1) {
			t.Fatalf("first open unexpectedly succeeded")
		}
		if h.eng.failures != 1 || h.eng.retryAt.IsZero() {
			t.Fatalf("setup failure state: failures=%d retryAt=%v", h.eng.failures, h.eng.retryAt)
		}
		if !sameStrings(h.notices, []string{noticeInputRetrying}) {
			t.Fatalf("failure notices = %v", h.notices)
		}
		h.advance(100 * time.Millisecond)
		h.retry++
		if !h.supervise(-1) || !h.deliver() {
			t.Fatalf("retry did not open and deliver immediately")
		}
		if len(h.io.openCalls) != 2 {
			t.Fatalf("open attempts after retry = %v, want 2", h.io.openCalls)
		}
		if h.eng.failing || h.eng.waitingNow || h.eng.failures != 0 || !h.eng.ready {
			t.Fatalf("after retry: failing=%v waiting=%v failures=%d ready=%v",
				h.eng.failing, h.eng.waitingNow, h.eng.failures, h.eng.ready)
		}
		if want := []string{noticeInputRetrying, noticeInputDefaultSelected}; !sameStrings(h.notices, want) {
			t.Fatalf("notices after retry = %v, want %v", h.notices, want)
		}
	})
}

// TestInputRetryRejectsReusedExplicitIndex is the microphone safety counterpart
// of the output test: a retry must never capture/transmit a different device
// which reused the old WinMM index after the explicit microphone disappeared.
func TestInputRetryRejectsReusedExplicitIndex(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	h.io.endpoints[3] = "EP-X"
	if !h.supervise(3) || !h.deliver() {
		t.Fatalf("initial explicit microphone did not work")
	}
	h.advance(audioPreferredPollInterval)
	h.io.endpoints[3] = "EP-Y" // old index now maps to another microphone
	if !h.supervise(3) || !h.deliver() {
		t.Fatalf("fallback default microphone did not work")
	}
	if !h.eng.hasFallback || h.eng.selEndpoint != "EP-X" {
		t.Fatalf("fallback identity: hasFallback=%v selEndpoint=%q, want true/EP-X",
			h.eng.hasFallback, h.eng.selEndpoint)
	}
	if !sameStrings(h.notices, []string{noticeInputFallback, noticeInputDefaultActive}) {
		t.Fatalf("fallback notices = %v", h.notices)
	}
	opensBefore := len(h.io.openCalls)

	h.advance(8 * time.Millisecond)
	h.retry++
	if !h.supervise(3) || !h.deliver() {
		t.Fatalf("retry should open and capture the default again, not reused index 3")
	}
	if len(h.io.openCalls) != opensBefore+1 {
		t.Fatalf("retry open calls = %v, want one new default open and never index 3", h.io.openCalls)
	}
	if got := h.io.openCalls[len(h.io.openCalls)-1]; got != -1 {
		t.Fatalf("retry opened %d, want system default (-1); it must not capture reused index 3", got)
	}
	if count := countOpenID(h.io.openCalls, 3); count != 1 {
		t.Fatalf("reused explicit index 3 opened %d times, want only the original X open", count)
	}
	if h.eng.openedEndpoint != "EP-MIC" {
		t.Fatalf("after rejected retry opened endpoint = %q, want EP-MIC", h.eng.openedEndpoint)
	}
	want := []string{noticeInputFallback, noticeInputDefaultActive, noticeInputFallback, noticeInputDefaultActive}
	if !sameStrings(h.notices, want) {
		t.Fatalf("notices after rejected retry = %v, want %v", h.notices, want)
	}
}

// TestInputFallbackDefaultSelectionReusesHandle checks that following a
// disappeared explicit microphone back to the already-capturing fallback default
// adopts it in place: the device is not released and the AEC/encoder pipeline
// is not rebuilt just because the UI selection catches up.
func TestInputFallbackDefaultSelectionReusesHandle(t *testing.T) {
	h := newInputHarness(false)
	defer h.cancel()
	h.io.endpoints[3] = "EP-USB"
	if !h.supervise(3) || !h.deliver() {
		t.Fatalf("initial explicit microphone did not work")
	}
	h.advance(audioPreferredPollInterval)
	h.io.endpoints[3] = ""
	if !h.supervise(3) || !h.deliver() {
		t.Fatalf("fallback default microphone did not work")
	}
	if len(h.io.openCalls) != 2 {
		t.Fatalf("setup opens = %v, want [3 -1]", h.io.openCalls)
	}
	fallbackDev := h.io.devices[1]
	opens := len(h.io.openCalls)

	h.advance(8 * time.Millisecond)
	if h.supervise(-1) || len(h.io.openCalls) != opens {
		t.Fatalf("default adoption reopened the microphone: opens %v -> %v", opens, h.io.openCalls)
	}
	if fallbackDev.released {
		t.Fatalf("default adoption released the already-capturing fallback device")
	}
	if h.eng.hasFallback || h.eng.sel != -1 || !h.eng.ready {
		t.Fatalf("after adoption: hasFallback=%v sel=%d ready=%v, want false/-1/true",
			h.eng.hasFallback, h.eng.sel, h.eng.ready)
	}
	if !h.deliver() {
		t.Fatalf("adopted default microphone stopped delivering")
	}
	want := []string{noticeInputFallback, noticeInputDefaultActive, noticeInputDefaultSelected}
	if !sameStrings(h.notices, want) {
		t.Fatalf("adoption notices = %v, want %v", h.notices, want)
	}
}

func TestInputCancelStopsImmediatelyAndNeverReopens(t *testing.T) {
	t.Run("cancelled before opening", func(t *testing.T) {
		h := newInputHarness(false)
		h.cancel()
		if h.supervise(-1) {
			t.Fatalf("cancelled engine opened a device")
		}
		if len(h.io.openCalls) != 0 {
			t.Fatalf("opens = %v, want none", h.io.openCalls)
		}
		if h.deliver() {
			t.Fatalf("cancelled engine delivered a frame")
		}
		h.eng.close()
	})

	t.Run("cancelled while open", func(t *testing.T) {
		h := newInputHarness(false)
		if !h.supervise(-1) {
			t.Fatalf("initial open failed")
		}
		dev := h.io.devices[0]
		h.cancel()
		if h.supervise(-1) {
			t.Fatalf("cancelled engine reopened")
		}
		if h.deliver() {
			t.Fatalf("cancelled engine delivered a frame")
		}
		h.eng.close()
		if !dev.released {
			t.Fatalf("close did not release the capture device")
		}
		if len(h.io.openCalls) != 1 {
			t.Fatalf("opens after cancel = %v, want none beyond the first", h.io.openCalls)
		}
	})

	t.Run("cancelled during backoff", func(t *testing.T) {
		h := newInputHarness(false)
		h.io.failOpens = 5
		if h.supervise(-1) {
			t.Fatalf("open unexpectedly succeeded")
		}
		if len(h.io.openCalls) != 1 {
			t.Fatalf("initial open attempts = %d, want 1", len(h.io.openCalls))
		}
		h.cancel()
		h.advance(250 * time.Millisecond)
		if h.supervise(-1) {
			t.Fatalf("cancelled engine reopened after backoff")
		}
		if len(h.io.openCalls) != 1 {
			t.Fatalf("open attempts after cancel = %d, want 1", len(h.io.openCalls))
		}
		h.eng.close()
	})
}

// --- record() level tests with injected capture/DSP backends -----------------

type recordCounters struct {
	mu        sync.Mutex
	encOpen   int
	encClose  int
	encEncode int
	echoOpen  int
	echoClose int
	echoProc  int
	chainNew  int
	notices   []string
	agcLog    []bool
}

func (c *recordCounters) bump(p *int) {
	c.mu.Lock()
	*p++
	c.mu.Unlock()
}
func (c *recordCounters) get(p *int) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return *p
}
func (c *recordCounters) notice(msg string) {
	c.mu.Lock()
	c.notices = append(c.notices, msg)
	c.mu.Unlock()
}
func (c *recordCounters) noticeList() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.notices...)
}
func (c *recordCounters) echoAGC(enabled bool) {
	c.mu.Lock()
	c.agcLog = append(c.agcLog, enabled)
	c.mu.Unlock()
}
func (c *recordCounters) agcList() []bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]bool(nil), c.agcLog...)
}

type recEncoder struct{ c *recordCounters }

func (e *recEncoder) encode([]int16, []byte) []byte {
	e.c.bump(&e.c.encEncode)
	return []byte{0x01}
}
func (e *recEncoder) close() { e.c.bump(&e.c.encClose) }

type recEcho struct{ c *recordCounters }

func (e *recEcho) Process(mic, played []int16) ([]int16, error) {
	e.c.bump(&e.c.echoProc)
	return mic, nil
}
func (e *recEcho) Close() { e.c.bump(&e.c.echoClose) }
func (e *recEcho) SetAGC(enabled bool) error {
	e.c.echoAGC(enabled)
	return nil
}

type recCaptureDevice struct {
	io        *recCaptureIO
	index     int
	failAfter int
	readds    int
	readPos   []int
	released  bool
}

func (d *recCaptureDevice) done(int) bool { return true }
func (d *recCaptureDevice) frame(pos int) []int16 {
	f := make([]int16, audioOutFrameSamples)
	f[0] = int16(d.index*1000 + pos + 1)
	return f
}
func (d *recCaptureDevice) readd(pos int) bool {
	d.io.mu.Lock()
	defer d.io.mu.Unlock()
	d.readPos = append(d.readPos, pos)
	d.readds++
	if d.failAfter > 0 && d.readds >= d.failAfter {
		return false
	}
	return true
}
func (d *recCaptureDevice) release() {
	d.io.mu.Lock()
	d.released = true
	d.io.mu.Unlock()
}

type recCaptureIO struct {
	mu             sync.Mutex
	failOpens      int
	claimFailAfter int // readd failure index for the first device (0 = never)
	openCalls      int
	devices        []*recCaptureDevice
}

func (f *recCaptureIO) preferred() (int32, string, bool) { return 0, "EP-REC", true }
func (f *recCaptureIO) endpoint(id int32) string         { return "EP-REC" }
func (f *recCaptureIO) open(id int32) (captureDevice, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.openCalls++
	if f.failOpens > 0 {
		f.failOpens--
		return nil, errors.New("open failed")
	}
	failAfter := 0
	if len(f.devices) == 0 && f.claimFailAfter > 0 {
		failAfter = f.claimFailAfter
	}
	d := &recCaptureDevice{io: f, index: len(f.devices), failAfter: failAfter}
	f.devices = append(f.devices, d)
	return d, nil
}
func (f *recCaptureIO) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.openCalls
}
func (f *recCaptureIO) device(i int) *recCaptureDevice {
	f.mu.Lock()
	defer f.mu.Unlock()
	if i >= len(f.devices) {
		return nil
	}
	return f.devices[i]
}
func (d *recCaptureDevice) readPositions() []int {
	d.io.mu.Lock()
	defer d.io.mu.Unlock()
	return append([]int(nil), d.readPos...)
}
func (d *recCaptureDevice) isReleased() bool {
	d.io.mu.Lock()
	defer d.io.mu.Unlock()
	return d.released
}

func recordHooksFor(c *recordCounters, io captureIO, withPipeline bool) *recordHooks {
	h := &recordHooks{capture: io, notice: c.notice}
	if withPipeline {
		h.encoder = func() (voiceEncoder, error) {
			c.bump(&c.encOpen)
			return &recEncoder{c: c}, nil
		}
		h.echo = func() (echoSession, error) {
			c.bump(&c.echoOpen)
			return &recEcho{c: c}, nil
		}
		h.chain = func() *micChain {
			c.bump(&c.chainNew)
			return newMicChain()
		}
	}
	return h
}

func waitFor(t *testing.T, what string, timeout time.Duration, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func countNotices(list []string, msg string) int {
	n := 0
	for _, v := range list {
		if v == msg {
			n++
		}
	}
	return n
}

func TestRecordRebuildsPipelineOnDeviceFailureAndPreservesSettings(t *testing.T) {
	c := &recordCounters{}
	io := &recCaptureIO{claimFailAfter: 2}
	n := &nativeCall{inputHooks: recordHooksFor(c, io, true)}
	n.gain.Store(250)
	n.threshold.Store(-30)
	n.agc.Store(true)
	n.hold = true
	n.mix = newTestMix()
	n.mix.n = n
	n.micEnabled.Store(false)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- n.record(ctx, nil, false) }()

	waitFor(t, "first session pipeline", 2*time.Second, func() bool {
		return c.get(&c.encOpen) == 1 && c.get(&c.echoOpen) == 1 && c.get(&c.chainNew) == 1
	})
	waitFor(t, "initial AGC setting", 2*time.Second, func() bool {
		return sameBools(c.agcList(), []bool{true})
	})
	waitFor(t, "capture failure notice", 2*time.Second, func() bool {
		return countNotices(c.noticeList(), noticeInputRetrying) == 1
	})
	waitFor(t, "second session pipeline", 2*time.Second, func() bool {
		return c.get(&c.encOpen) == 2 && c.get(&c.echoOpen) == 2 && c.get(&c.chainNew) == 2
	})
	waitFor(t, "AGC kept enabled after rebuild", 2*time.Second, func() bool {
		return sameBools(c.agcList(), []bool{true, true})
	})
	waitFor(t, "capture ready after reopen", 2*time.Second, func() bool {
		return n.micReady.Load() && !n.micWaiting.Load()
	})
	waitFor(t, "recovery notice", 2*time.Second, func() bool {
		return countNotices(c.noticeList(), noticeInputRecovered) == 1
	})

	if got := c.get(&c.echoClose); got != 1 {
		t.Fatalf("old echo canceller close calls = %d, want 1 before the second session", got)
	}
	if got := c.get(&c.encClose); got != 1 {
		t.Fatalf("old encoder close calls = %d, want 1 before the second session", got)
	}
	if got := c.get(&c.encEncode); got != 0 {
		t.Fatalf("encoder was called %d times while micEnabled=false", got)
	}
	if n.gain.Load() != 250 || n.threshold.Load() != -30 || !n.hold {
		t.Fatalf("settings changed across reopen: gain=%d threshold=%d hold=%v", n.gain.Load(), n.threshold.Load(), n.hold)
	}
	if got := c.agcList(); !sameBools(got, []bool{true, true}) {
		t.Fatalf("AGC settings across reopen = %v, want [true true]", got)
	}

	first, second := io.device(0), io.device(1)
	if first == nil || second == nil {
		t.Fatalf("expected two capture devices, got %v and %v", first, second)
	}
	if got := first.readPositions(); len(got) < 2 || got[0] != 0 || got[1] != 1 {
		t.Fatalf("first session read indices = %v, want 0 then 1", got)
	}
	if got := second.readPositions(); len(got) == 0 || got[0] != 0 {
		t.Fatalf("reopened session read indices = %v, want ring index 0 first", got)
	}
	if !first.isReleased() || second.isReleased() {
		t.Fatalf("device release state: first=%v second=%v, want true/false", first.isReleased(), second.isReleased())
	}
	wantNotices := []string{noticeInputRetrying, noticeInputRecovered}
	if got := c.noticeList(); !sameStrings(got, wantNotices) {
		t.Fatalf("notices = %v, want %v", got, wantNotices)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("record returned %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("record did not stop after cancel")
	}
	if got := c.get(&c.echoClose); got != 2 {
		t.Fatalf("echo close calls after exit = %d, want 2", got)
	}
	if got := c.get(&c.encClose); got != 2 {
		t.Fatalf("encoder close calls after exit = %d, want 2", got)
	}
	if !second.isReleased() {
		t.Fatalf("capture device was not released when record exited")
	}
}

// TestRecordAppliesInitialAndLiveAGCToggle covers the rc.10 experimental AGC
// option at the record level: the startup value is applied to the echo session,
// toggling n.agc while the microphone is live calls SetAGC on the next captured
// frame without rebuilding the encoder or echo canceller, and cancellation
// still closes the per-session pipeline.
func TestRecordAppliesInitialAndLiveAGCToggle(t *testing.T) {
	c := &recordCounters{}
	io := &recCaptureIO{}
	n := &nativeCall{inputHooks: recordHooksFor(c, io, true)}
	n.agc.Store(true)
	n.mix = newTestMix()
	n.mix.n = n
	n.micEnabled.Store(false)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- n.record(ctx, nil, false) }()

	waitFor(t, "initial AGC applied", 2*time.Second, func() bool {
		return sameBools(c.agcList(), []bool{true})
	})
	n.agc.Store(false)
	waitFor(t, "live AGC off", 2*time.Second, func() bool {
		return sameBools(c.agcList(), []bool{true, false})
	})
	n.agc.Store(true)
	waitFor(t, "live AGC on", 2*time.Second, func() bool {
		return sameBools(c.agcList(), []bool{true, false, true})
	})
	if got := c.get(&c.encOpen); got != 1 {
		t.Fatalf("live AGC toggles rebuilt the encoder: encOpen=%d, want 1", got)
	}
	if got := c.get(&c.echoOpen); got != 1 {
		t.Fatalf("live AGC toggles rebuilt the echo session: echoOpen=%d, want 1", got)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("record returned %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("record did not stop after cancel")
	}
	if got := c.get(&c.echoClose); got != 1 {
		t.Fatalf("echo close calls after exit = %d, want 1", got)
	}
	if got := c.get(&c.encClose); got != 1 {
		t.Fatalf("encoder close calls after exit = %d, want 1", got)
	}
}

func TestRecordMonitorRebuildsWithoutAEC(t *testing.T) {
	c := &recordCounters{}
	io := &recCaptureIO{claimFailAfter: 2}
	n := &nativeCall{inputHooks: recordHooksFor(c, io, false)}
	n.mix = newTestMix()
	n.mix.n = n

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- n.record(ctx, nil, true) }()

	waitFor(t, "monitor failure notice", 2*time.Second, func() bool {
		return countNotices(c.noticeList(), noticeMonitorRetrying) == 1
	})
	waitFor(t, "monitor reopened", 2*time.Second, func() bool {
		return io.count() == 2
	})
	waitFor(t, "monitor ready after reopen", 2*time.Second, func() bool {
		return n.micReady.Load() && !n.micWaiting.Load()
	})
	waitFor(t, "monitor recovery notice", 2*time.Second, func() bool {
		return countNotices(c.noticeList(), noticeMonitorRecovered) == 1
	})

	if c.get(&c.encOpen) != 0 || c.get(&c.encClose) != 0 {
		t.Fatalf("monitor path created an Opus encoder: open=%d close=%d", c.get(&c.encOpen), c.get(&c.encClose))
	}
	if c.get(&c.echoOpen) != 0 || c.get(&c.echoClose) != 0 || c.get(&c.echoProc) != 0 {
		t.Fatalf("monitor path built an echo canceller: open=%d close=%d process=%d", c.get(&c.echoOpen), c.get(&c.echoClose), c.get(&c.echoProc))
	}
	if c.get(&c.chainNew) != 0 {
		t.Fatalf("monitor path built a mic chain: %d", c.get(&c.chainNew))
	}
	wantNotices := []string{noticeMonitorRetrying, noticeMonitorRecovered}
	if got := c.noticeList(); !sameStrings(got, wantNotices) {
		t.Fatalf("monitor notices = %v, want %v", got, wantNotices)
	}
	waitFor(t, "monitor audio in mixer", 2*time.Second, func() bool {
		ready, _ := n.mix.bufferState()
		return ready
	})
	first, second := io.device(0), io.device(1)
	if first == nil || second == nil || !first.isReleased() || second.isReleased() {
		t.Fatalf("monitor devices: first=%v second=%v", first, second)
	}
	if got := second.readPositions(); len(got) == 0 || got[0] != 0 {
		t.Fatalf("monitor reopened session read indices = %v, want ring index 0 first", got)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("monitor record returned %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("monitor record did not stop after cancel")
	}
	if !second.isReleased() {
		t.Fatalf("monitor capture device was not released on exit")
	}
	if c.get(&c.echoOpen) != 0 || c.get(&c.encOpen) != 0 {
		t.Fatalf("monitor path constructed DSP/codec instances")
	}
}

func TestRecordCancelWhileWaitingStopsWithoutReopen(t *testing.T) {
	c := &recordCounters{}
	io := &recCaptureIO{failOpens: 1000}
	n := &nativeCall{inputHooks: recordHooksFor(c, io, true)}
	n.mix = newTestMix()
	n.mix.n = n

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- n.record(ctx, nil, false) }()

	waitFor(t, "first failed open", 2*time.Second, func() bool { return io.count() >= 1 })
	waitFor(t, "retry notice", 2*time.Second, func() bool {
		return countNotices(c.noticeList(), noticeInputRetrying) == 1
	})
	if c.get(&c.encOpen) != 0 || c.get(&c.echoOpen) != 0 || c.get(&c.chainNew) != 0 {
		t.Fatalf("pipeline was built before any device opened")
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("record returned %v after cancel during backoff", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("record did not stop promptly after cancel during backoff")
	}
	// Past the first 250 ms backoff: cancellation must prevent any reopen.
	time.Sleep(350 * time.Millisecond)
	if got := io.count(); got != 1 {
		t.Fatalf("record opened %d times after cancellation, want 1", got)
	}
	if got := countNotices(c.noticeList(), noticeInputRetrying); got != 1 {
		t.Fatalf("retry notices after cancellation = %d, want 1", got)
	}
	if c.get(&c.encOpen) != 0 {
		t.Fatalf("encoder was constructed after a cancelled open")
	}
}

// gatedCaptureIO blocks inside open so a test can observe the "opening" state
// before any failure or first block occurs, like a slow real waveInOpen.
type gatedCaptureIO struct {
	*recCaptureIO
	gate chan struct{}
}

func (g *gatedCaptureIO) open(id int32) (captureDevice, error) {
	<-g.gate
	return g.recCaptureIO.open(id)
}

// TestStartInputShowsOpeningThenFailureThenReady covers the UI-facing state
// contract of startInput: a normal slow open publishes mic=true, ready=false,
// waiting=false ("正在开启麦克风…"), only an actual failed open publishes
// micWaiting (and one retry notice), and the first block clears it.
func TestStartInputShowsOpeningThenFailureThenReady(t *testing.T) {
	c := &recordCounters{}
	base := &recCaptureIO{failOpens: 1}
	gate := make(chan struct{})
	io := &gatedCaptureIO{recCaptureIO: base, gate: gate}
	n := &nativeCall{inbox: make(chan internal, 16), inputHooks: recordHooksFor(c, io, true)}
	n.mix = newTestMix()
	n.mix.n = n

	n.startInput(false)
	if n.stopMic == nil {
		t.Fatalf("startInput did not record the microphone intent")
	}
	time.Sleep(30 * time.Millisecond) // let the record loop enter the blocked open
	if n.micReady.Load() || n.micWaiting.Load() {
		t.Fatalf("while opening: ready=%v waiting=%v, want false/false (opening)",
			n.micReady.Load(), n.micWaiting.Load())
	}
	if got := countNotices(c.noticeList(), noticeInputRetrying); got != 0 {
		t.Fatalf("opening emitted %d failure notices", got)
	}

	close(gate) // the open now fails once, then the retry succeeds
	waitFor(t, "failed open to publish waiting", 2*time.Second, func() bool {
		return n.micWaiting.Load()
	})
	if n.micReady.Load() {
		t.Fatalf("micReady was true while the device open had failed")
	}
	if got := countNotices(c.noticeList(), noticeInputRetrying); got != 1 {
		t.Fatalf("retry notices after failure = %d, want 1", got)
	}
	waitFor(t, "retry to deliver the first block", 2*time.Second, func() bool {
		return n.micReady.Load() && !n.micWaiting.Load()
	})
	if got := countNotices(c.noticeList(), noticeInputRecovered); got != 1 {
		t.Fatalf("recovery notices = %d, want 1", got)
	}

	n.micOff()
	select {
	case evt := <-n.inbox:
		evt.fn()
	case <-time.After(2 * time.Second):
		t.Fatalf("record cleanup was not posted after micOff")
	}
	if n.stopMic != nil || n.micReady.Load() || n.micWaiting.Load() || n.micEnabled.Load() {
		t.Fatalf("micOff state leaked: stopMic=%v ready=%v waiting=%v enabled=%v",
			n.stopMic != nil, n.micReady.Load(), n.micWaiting.Load(), n.micEnabled.Load())
	}
}

// --- pure policy / constants / read-only WinMM integration ------------------

func TestAudioRetryDelaySequence(t *testing.T) {
	want := []time.Duration{
		250 * time.Millisecond,
		500 * time.Millisecond,
		time.Second,
		2 * time.Second,
		2 * time.Second,
		2 * time.Second,
	}
	for i, w := range want {
		if got := audioRetryDelay(i + 1); got != w {
			t.Errorf("audioRetryDelay(%d) = %v, want %v", i+1, got, w)
		}
	}
	if got := audioRetryDelay(0); got != 250*time.Millisecond {
		t.Errorf("audioRetryDelay(0) = %v, want 250ms", got)
	}
	if got := audioRetryDelay(-5); got != 250*time.Millisecond {
		t.Errorf("audioRetryDelay(-5) = %v, want 250ms", got)
	}
}

func TestMicTransmitOnRequiresReadyAndRespectsPTT(t *testing.T) {
	cases := []struct {
		name                   string
		hold, ptt, ready, want bool
	}{
		{"not hold, not ready", false, false, false, false},
		{"not hold, ready", false, false, true, true},
		{"hold, PTT up, ready", true, false, true, false},
		{"hold, PTT down, not ready", true, true, false, false},
		{"hold, PTT down, ready", true, true, true, true},
	}
	for _, tc := range cases {
		if got := micTransmitOn(tc.hold, tc.ptt, tc.ready); got != tc.want {
			t.Errorf("%s: micTransmitOn(%v,%v,%v) = %v, want %v", tc.name, tc.hold, tc.ptt, tc.ready, got, tc.want)
		}
	}
}

// TestControlsExposeOptionalCaptureHealth pins the controls protocol used by
// SoundIsle.cs to show "麦克风暂不可用，等待设备…" while capture is reopening and
// to restore the normal status once a block flows again. Legacy fields are kept.
func TestControlsExposeOptionalCaptureHealth(t *testing.T) {
	n := &nativeCall{}
	ev := n.controlsEvent()
	for _, key := range []string{"mic", "active", "deaf", "screen", "monitor", "watch", "sound", "micReady", "micWaiting", "outputWaiting"} {
		if _, ok := ev[key]; !ok {
			t.Fatalf("controls event is missing %q: %v", key, ev)
		}
	}
	if ev["mic"] != false || ev["active"] != false || ev["monitor"] != false {
		t.Fatalf("legacy control fields changed meaning: %v", ev)
	}
	if ev["micReady"] != false || ev["micWaiting"] != false || ev["outputWaiting"] != false {
		t.Fatalf("fresh controls event reported capture health: %v", ev)
	}

	// Waiting for a device: mic intent is on (mic=true) but nothing is live.
	n.stopMic = func() {}
	n.micWaiting.Store(true)
	ev = n.controlsEvent()
	if ev["mic"] != true || ev["active"] != false || ev["micWaiting"] != true || ev["micReady"] != false {
		t.Fatalf("waiting controls event = %v, want mic on, active off, micWaiting on", ev)
	}

	// Capture flows again: ready replaces waiting and output waiting is mirrored.
	n.micWaiting.Store(false)
	n.micReady.Store(true)
	n.micEnabled.Store(true)
	n.outputWaiting.Store(true)
	ev = n.controlsEvent()
	if ev["micReady"] != true || ev["micWaiting"] != false || ev["active"] != true || ev["outputWaiting"] != true {
		t.Fatalf("recovered controls event = %v, want micReady+active and outputWaiting", ev)
	}

	// Turning the mic off clears every capture-health flag synchronously so the
	// UI never keeps a stale "waiting" or "ready" label.
	n.micOff()
	if n.stopMic != nil || n.micEnabled.Load() || n.micReady.Load() || n.micWaiting.Load() {
		t.Fatalf("micOff left state behind: stopMic=%v enabled=%v ready=%v waiting=%v",
			n.stopMic != nil, n.micEnabled.Load(), n.micReady.Load(), n.micWaiting.Load())
	}
	if n.outputWaiting.Load() != true {
		t.Fatalf("micOff must not clear the independent output waiting state")
	}

	// Monitor stop also clears the shared capture-health flags.
	n.stopMonitor = func() {}
	n.micReady.Store(true)
	n.micWaiting.Store(true)
	n.stopPreview()
	if n.stopMonitor != nil || n.micReady.Load() || n.micWaiting.Load() {
		t.Fatalf("stopPreview left monitor health behind: stopMonitor=%v ready=%v waiting=%v",
			n.stopMonitor != nil, n.micReady.Load(), n.micWaiting.Load())
	}
}

// TestHealthSnapshotTracksDirectStatePublishes covers the UI edge-cache bug the
// reviewer found: state() is called directly from mic/monitor/move handlers and
// cleanup, so the last-published health snapshot must live on nativeCall and be
// refreshed by every state() call. A tick-local cache could otherwise miss the
// next real transition and leave the UI stuck on "正在开启…".
func TestHealthSnapshotTracksDirectStatePublishes(t *testing.T) {
	n := &nativeCall{inbox: make(chan internal, 8)}
	n.stopMic = func() {}

	// Old session publishes "waiting for device".
	n.micWaiting.Store(true)
	n.state()
	if n.healthChanged() {
		t.Fatalf("state() did not record the published waiting health")
	}

	// A direct state() after startInput-style reset publishes "opening" and must
	// update the snapshot, even though the failure cache used to say waiting.
	n.micWaiting.Store(false)
	n.micReady.Store(false)
	n.state()
	if n.healthChanged() {
		t.Fatalf("state() did not record the published opening health")
	}

	// The new session fails before the next tick: tick must see the transition
	// (old cache: ready=false/waiting=true was equal to its stale values).
	n.micWaiting.Store(true)
	if !n.healthChanged() {
		t.Fatalf("a failure after a direct state() publish would not be emitted")
	}
	n.state()
	if n.healthChanged() {
		t.Fatalf("state() did not refresh the snapshot after the failure")
	}

	// ready and outputWaiting are tracked independently.
	n.micReady.Store(true)
	if !n.healthChanged() {
		t.Fatalf("micReady change was not detected")
	}
	n.state()
	n.outputWaiting.Store(true)
	if !n.healthChanged() {
		t.Fatalf("outputWaiting change was not detected")
	}
	n.state()
	if n.healthChanged() {
		t.Fatalf("snapshot still differs after publishing outputWaiting")
	}
}

// TestDeviceRecoveryPolicyConstants pins the rc.9 tuning values and the
// unchanged frame/buffer parameters from the evaluation appendix A.2.
func TestDeviceRecoveryPolicyConstants(t *testing.T) {
	if audioPreferredPollInterval != 500*time.Millisecond {
		t.Errorf("preferred poll interval = %v, want 500ms", audioPreferredPollInterval)
	}
	if audioOutputStallTimeout < 1500*time.Millisecond || audioOutputStallTimeout > 2*time.Second {
		t.Errorf("output stall timeout = %v, want within 1.5–2s", audioOutputStallTimeout)
	}
	if audioInputDoneTimeout < time.Second || audioInputDoneTimeout > 1500*time.Millisecond {
		t.Errorf("input DONE timeout = %v, want within 1.0–1.5s", audioInputDoneTimeout)
	}
	if audioDeviceIdle != 5*time.Second {
		t.Errorf("idle release = %v, want the existing 5s", audioDeviceIdle)
	}
	if waveBufferCount != 8 || waveMaxQueued != 4 || wavePrebufferSamples != 2*audioOutFrameSamples {
		t.Errorf("buffer policy changed: count=%d maxQueued=%d prebuffer=%d", waveBufferCount, waveMaxQueued, wavePrebufferSamples)
	}
	if audioOutFrameSamples != 960 {
		t.Errorf("output frame = %d samples, want 960 (20ms at 48kHz)", audioOutFrameSamples)
	}
	// The device layer must not change AEC or adaptive-jitter targets.
	if audioEchoReferenceDelay != 80*time.Millisecond {
		t.Errorf("AEC reference delay = %v, want the existing 80ms", audioEchoReferenceDelay)
	}
	if audioJitterAdaptiveMin != 60*time.Millisecond || audioJitterAdaptiveMax != 140*time.Millisecond {
		t.Errorf("adaptive jitter bounds = %v..%v, want 60..140ms", audioJitterAdaptiveMin, audioJitterAdaptiveMax)
	}
	// The waiting text shown by SoundIsle.cs must match the notice text.
	if noticeInputRetrying != "麦克风暂不可用，等待设备…" {
		t.Errorf("input retry notice = %q, want the UI waiting text", noticeInputRetrying)
	}
	if noticeInputRecovered != "麦克风已恢复" {
		t.Errorf("input recovery notice = %q", noticeInputRecovered)
	}
}

// TestDeviceSnapshotEventAndEquality pins the rc.11 devices event contract and
// the change detector used by the main-loop refresh: names or stable endpoint
// keys changing in either direction must produce a new event, while identical
// snapshots stay silent.
func TestDeviceSnapshotEventAndEquality(t *testing.T) {
	s := deviceSnapshot{
		inputs:     []string{"系统默认设备", "麦克风 A"},
		outputs:    []string{"系统默认设备", "扬声器 B"},
		inputKeys:  []string{"", "ep:mic-a"},
		outputKeys: []string{"", "ep:spk-b"},
	}
	clone := func() deviceSnapshot {
		return deviceSnapshot{
			inputs:     append([]string(nil), s.inputs...),
			outputs:    append([]string(nil), s.outputs...),
			inputKeys:  append([]string(nil), s.inputKeys...),
			outputKeys: append([]string(nil), s.outputKeys...),
		}
	}
	if !s.same(clone()) {
		t.Fatalf("identical snapshot was reported as changed")
	}
	ev := s.event()
	if ev["t"] != "devices" {
		t.Fatalf("event type = %v, want devices", ev["t"])
	}
	for _, key := range []string{"inputs", "outputs", "inputKeys", "outputKeys"} {
		if _, ok := ev[key]; !ok {
			t.Fatalf("devices event is missing %q: %v", key, ev)
		}
	}

	tests := []struct {
		name   string
		mutate func(*deviceSnapshot)
	}{
		{"input name", func(d *deviceSnapshot) { d.inputs[1] = "麦克风 A2" }},
		{"output name", func(d *deviceSnapshot) { d.outputs[1] = "扬声器 B2" }},
		{"input key", func(d *deviceSnapshot) { d.inputKeys[1] = "ep:mic-a2" }},
		{"output key", func(d *deviceSnapshot) { d.outputKeys[1] = "ep:spk-b2" }},
		{"input length", func(d *deviceSnapshot) {
			d.inputs = append(d.inputs, "麦克风 C")
			d.inputKeys = append(d.inputKeys, "ep:mic-c")
		}},
		{"output length", func(d *deviceSnapshot) {
			d.outputs = append(d.outputs, "扬声器 C")
			d.outputKeys = append(d.outputKeys, "ep:spk-c")
		}},
	}
	for _, tc := range tests {
		got := clone()
		tc.mutate(&got)
		if s.same(got) {
			t.Errorf("%s change was not detected", tc.name)
		}
	}
}

// TestWinMMDeviceListReadOnly checks the real rc.11 refresh snapshot without
// opening or changing any device: the historical names array is unchanged, the
// key array is parallel, the default entry has the empty key, every concrete
// device has a non-empty stable key, and endpoint keys match the read-only
// endpoint query. It does not prove hotplug updates (that needs real devices).
func TestWinMMDeviceListReadOnly(t *testing.T) {
	numOut, _, _ := wm.NewProc("waveOutGetNumDevs").Call()
	numIn, _, _ := wm.NewProc("waveInGetNumDevs").Call()
	if numOut == 0 && numIn == 0 {
		t.Skip("no WinMM audio devices on this machine")
	}
	snap := currentDeviceSnapshot()
	check := func(label string, input bool, names, keys []string, num uintptr) {
		t.Helper()
		want := int(num)
		if want > 64 {
			want = 64
		}
		if len(names) != want+1 {
			t.Fatalf("%s names = %v, want default + %d devices", label, names, want)
		}
		if len(keys) != len(names) {
			t.Fatalf("%s keys len = %d, names len = %d", label, len(keys), len(names))
		}
		if names[0] != "系统默认设备" || keys[0] != "" {
			t.Fatalf("%s default entry = (%q, %q), want (系统默认设备, empty key)", label, names[0], keys[0])
		}
		for i := 1; i < len(keys); i++ {
			if keys[i] == "" {
				t.Fatalf("%s device %d (%q) has an empty stable key", label, i-1, names[i])
			}
			if strings.HasPrefix(keys[i], "ep:") {
				if ep := endpointForDevice(input, int32(i-1)); keys[i] != "ep:"+ep {
					t.Fatalf("%s device %d key = %q, want endpoint %q", label, i-1, keys[i], ep)
				}
			}
		}
	}
	check("render", false, snap.outputs, snap.outputKeys, numOut)
	check("capture", true, snap.inputs, snap.inputKeys, numIn)
}

// TestWinMMPreferredReadOnly exercises the real WinMM preferred/endpoint
// queries. It is strictly read-only: no device is opened, no audio is played or
// captured and the system default is never changed. On machines without WinMM
// devices (or where the mapper has no preferred endpoint) the hardware query is
// skipped rather than treated as a failure.
func TestWinMMPreferredReadOnly(t *testing.T) {
	numOut, _, _ := wm.NewProc("waveOutGetNumDevs").Call()
	numIn, _, _ := wm.NewProc("waveInGetNumDevs").Call()
	if numOut == 0 && numIn == 0 {
		t.Skip("no WinMM audio devices on this machine")
	}

	// WAVE_MAPPER is a mapper, not an identity: it must never be used to
	// compare the default. Its endpoint query is empty by measurement/design.
	for _, input := range []bool{false, true} {
		if got := endpointForDevice(input, -1); got != "" {
			t.Errorf("endpointForDevice(input=%v, WAVE_MAPPER) = %q, want empty", input, got)
		}
	}

	check := func(input bool, numDevs uintptr, label string) {
		t.Helper()
		if numDevs == 0 {
			t.Skipf("no WinMM %s devices on this machine", label)
		}
		id, ep, ok := winmmPreferred(input)
		if !ok {
			t.Skipf("WinMM %s preferred endpoint unavailable in this environment (deviceID=%d)", label, id)
		}
		if ep == "" {
			t.Fatalf("%s preferred endpoint is empty", label)
		}
		if strings.Contains(ep, "声音映射器") {
			t.Fatalf("%s preferred endpoint looks like the mapper name: %q", label, ep)
		}
		if id < 0 || uintptr(id) >= numDevs {
			t.Errorf("%s preferred deviceID = %d, want 0..%d", label, id, numDevs-1)
		}
		if mapped := endpointForDevice(input, id); mapped != ep {
			t.Errorf("%s endpointForDevice(%d) = %q, want preferred endpoint %q", label, id, mapped, ep)
		}
		// Two consecutive read-only queries must agree.
		id2, ep2, ok2 := winmmPreferred(input)
		if !ok2 || id2 != id || ep2 != ep {
			t.Errorf("%s preferred query not stable: (%d,%q,%v) then (%d,%q,%v)", label, id, ep, ok, id2, ep2, ok2)
		}
	}
	check(false, numOut, "render")
	check(true, numIn, "capture")
}
