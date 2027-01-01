//go:build windows && soundnative

package main

import (
	"fmt"
	"time"
)

// Fault injection plan for the fake-engine soak. Each fault drives the real
// engine/record/mixer code through a failure and verifies both the observable
// notices/telemetry and the recovery. All faults are real code paths; the only
// fakes are the device drivers and the synthetic input/source signals.

type soakFault struct {
	Name    string
	Timeout time.Duration
	Start   func(f *faultCtx)
	Check   func(f *faultCtx) bool
	Verify  func(f *faultCtx) error
	Cleanup func(f *faultCtx)
}

type faultCtx struct {
	h     *soakHarness
	start time.Time
	data  map[string]float64
	snaps map[string]bandSnapshot
}

type activeFault struct {
	fault    *soakFault
	ctx      *faultCtx
	started  time.Time
	deadline time.Time
}

var soakNoticeMessages = []string{
	noticeOutputRetrying, noticeOutputRecovered, noticeOutputFallback,
	noticeOutputDefaultActive, noticeOutputSelected, noticeOutputDefaultSelected,
	noticeInputRetrying, noticeInputRecovered, noticeInputFallback,
	noticeInputDefaultActive, noticeInputSelected, noticeInputDefaultSelected,
	noticeMonitorRetrying, noticeMonitorRecovered, noticeMonitorDefaultActive,
	noticeMonitorSelected, noticeMonitorDefaultSelected, noticeRetryRequested,
}

func (f *faultCtx) rel(now time.Time) float64 { return now.Sub(f.start).Seconds() }
func (f *faultCtx) phase() int                { return int(f.data["phase"]) }
func (f *faultCtx) setPhase(p int)            { f.data["phase"] = float64(p) }

func (f *faultCtx) snapNotices(sources ...string) {
	for _, src := range sources {
		for _, msg := range soakNoticeMessages {
			f.data["n:"+src+":"+msg] = float64(f.h.tel.noticeCount(src, msg))
		}
	}
}

func (f *faultCtx) noticeDelta(src, msg string) int {
	return f.h.tel.noticeCount(src, msg) - int(f.data["n:"+src+":"+msg])
}

func (f *faultCtx) refResets() int { return f.h.tel.refResetCount() }

func (f *faultCtx) outState() outputStateJSON {
	s, _ := f.h.tel.outputSnapshot()
	return outputStateOf(s)
}

func (f *faultCtx) inState(name string) (inputStateJSON, bool) {
	s, ok := f.h.tel.inputSnapshot(name)
	if !ok {
		return inputStateJSON{}, false
	}
	return inputStateOf(s), true
}

func (f *faultCtx) outHealthy() bool {
	s, ok := f.h.tel.outputSnapshot()
	return ok && s.DeviceOpen && !s.Failing && !s.Waiting && !s.RetryPending && !s.WaitingPrime
}

func (f *faultCtx) inputHealthy(name string) bool {
	s, ok := f.h.tel.inputSnapshot(name)
	return ok && s.DeviceOpen && s.Ready && !s.Failing && !s.Waiting && !s.RetryPending
}

func (f *faultCtx) micLive() bool { return f.h.n.micReady.Load() && !f.h.n.micWaiting.Load() }

func (f *faultCtx) outCounters() outputCounters {
	oc, _ := f.h.tel.counters()
	return oc
}

func (f *faultCtx) inCounters() map[string]inputCounters {
	_, ic := f.h.tel.counters()
	return ic
}

func (f *faultCtx) outSnap() soakIOSnapshot { return f.h.outIO.snapshot() }

func (f *faultCtx) pipe() soakPipelineStats { return f.h.pipeline.stats() }

func (f *faultCtx) bandRefRatio(power []float64, band int) float64 {
	if !f.h.refSet || band >= len(f.h.refPower) || f.h.refPower[band] <= 0 {
		return -1
	}
	return power[band] / f.h.refPower[band]
}

// buildFaultPlan builds the ordered fault list for the soak harness.
func (h *soakHarness) buildFaultPlan() {
	h.faultPlan = []*soakFault{
		soakFaultWriteFailure(),
		soakFaultQueueStall(),
		soakFaultOutputDefaultDisappears(),
		soakFaultOutputExplicitFallback(),
		soakFaultOutputOpenFailures(),
		soakFaultInputReaddFailure(),
		soakFaultInputDefaultChange(),
		soakFaultInputNoDone(),
		soakFaultInputDisappears(),
		soakFaultMonitorNoDone(),
		soakFaultUnderrunPrebuffer(),
		soakFaultSourceStarvation(),
		soakFaultBacklogBurst(),
		soakFaultIdleRelease(),
	}
}

// 1. A rejected waveOutWrite (twice: the reopen's first write is rejected too).
func soakFaultWriteFailure() *soakFault {
	return &soakFault{
		Name: "output_write_failure_backoff", Timeout: 8 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			s := f.outSnap()
			f.data["writeFailures"] = float64(s.WriteFailures)
			f.data["releases"] = float64(s.Releases)
			f.data["refResets"] = float64(f.refResets())
			f.data["failureEpisodes"] = float64(f.outCounters().FailureEpisodes)
			f.h.outIO.setFailWrites(2)
		},
		Check: func(f *faultCtx) bool {
			if !f.outHealthy() {
				return false
			}
			return f.noticeDelta("output", noticeOutputRetrying) == 1 &&
				f.noticeDelta("output", noticeOutputRecovered) == 1 &&
				float64(f.refResets()) >= f.data["refResets"]+2
		},
		Verify: func(f *faultCtx) error {
			s := f.outSnap()
			if got := float64(s.WriteFailures) - f.data["writeFailures"]; got < 2 {
				return fmt.Errorf("write failures delta=%.0f want >=2", got)
			}
			if got := float64(s.Releases) - f.data["releases"]; got < 2 {
				return fmt.Errorf("device releases delta=%.0f want >=2", got)
			}
			if f.noticeDelta("output", noticeOutputFallback) != 0 || f.noticeDelta("output", noticeOutputSelected) != 0 {
				return fmt.Errorf("unexpected fallback/selection notice during a plain write failure")
			}
			if f.outCounters().FailureEpisodes <= int(f.data["failureEpisodes"]) {
				return fmt.Errorf("failure episode was not recorded")
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.outIO.clearFaults() },
	}
}

// 2. Queue-progress watchdog: the fake driver stops completing blocks while
// queued>0; the 1.5 s watchdog must reclaim and reopen the device.
func soakFaultQueueStall() *soakFault {
	return &soakFault{
		Name: "output_queue_stall_watchdog", Timeout: 8 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			s := f.outSnap()
			f.data["releases"] = float64(s.Releases)
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["writeFailures"] = float64(s.WriteFailures)
			f.data["refResets"] = float64(f.refResets())
			f.setPhase(0)
			f.h.outIO.setStall(true)
		},
		Check: func(f *faultCtx) bool {
			s := f.outSnap()
			if f.phase() == 0 {
				if s.Releases > int(f.data["releases"]) {
					f.data["releasedRel"] = f.rel(time.Now())
					f.h.outIO.setStall(false)
					f.setPhase(1)
				}
				return false
			}
			if !f.outHealthy() {
				return false
			}
			return f.noticeDelta("output", noticeOutputRetrying) == 1 &&
				f.noticeDelta("output", noticeOutputRecovered) == 1
		},
		Verify: func(f *faultCtx) error {
			s := f.outSnap()
			rel := f.data["releasedRel"]
			if rel < 1.25 {
				return fmt.Errorf("stall watchdog released after %.2fs, want >=1.25s (1.5s timeout minus scheduling slack)", rel)
			}
			if rel > 4 {
				return fmt.Errorf("stall watchdog released too late: %.2fs", rel)
			}
			if got := float64(s.WriteFailures) - f.data["writeFailures"]; got != 0 {
				return fmt.Errorf("queue stall caused write failures=%v, want 0", got)
			}
			if got := float64(s.Releases) - f.data["releases"]; got < 1 {
				return fmt.Errorf("device releases delta=%.0f want >=1", got)
			}
			if got := float64(s.OpenedDevices) - f.data["opens"]; got < 1 {
				return fmt.Errorf("device opens delta=%.0f want >=1", got)
			}
			if float64(f.refResets()) <= f.data["refResets"] {
				return fmt.Errorf("echo reference was not reset on watchdog release")
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.outIO.setStall(false) },
	}
}

// 3. System default output disappears, then a different endpoint becomes the
// default; a default selection must release/wait and then follow the new one.
func soakFaultOutputDefaultDisappears() *soakFault {
	return &soakFault{
		Name: "output_default_disappears_and_changes", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			oc := f.outCounters()
			s := f.outSnap()
			f.data["releases"] = float64(s.Releases)
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["refResets"] = float64(f.refResets())
			f.data["failureEpisodes"] = float64(oc.FailureEpisodes)
			f.data["waitingTicks"] = float64(oc.WaitingTicks)
			f.data["openFailures"] = float64(s.OpenFailures)
			f.setPhase(0)
			f.h.outIO.setPreferred(0, "EP-SPK1", false)
		},
		Check: func(f *faultCtx) bool {
			st := f.outState()
			switch f.phase() {
			case 0:
				if st.Failing && st.Waiting && !st.DeviceOpen && f.noticeDelta("output", noticeOutputRetrying) == 1 {
					f.data["downRel"] = f.rel(time.Now())
					f.setPhase(1)
				}
				return false
			case 1:
				if f.rel(time.Now()) < f.data["downRel"]+0.7 {
					return false
				}
				f.h.outIO.setPreferred(2, "EP-SPK2", true)
				f.setPhase(2)
				return false
			default:
				if !f.outHealthy() {
					return false
				}
				return st.OpenedEndpoint == "EP-SPK2" && f.noticeDelta("output", noticeOutputRecovered) == 1
			}
		},
		Verify: func(f *faultCtx) error {
			s := f.outSnap()
			oc := f.outCounters()
			if got := float64(s.Releases) - f.data["releases"]; got < 1 {
				return fmt.Errorf("releases delta=%.0f want >=1", got)
			}
			if got := float64(s.OpenedDevices) - f.data["opens"]; got < 1 {
				return fmt.Errorf("opens delta=%.0f want >=1", got)
			}
			if got := float64(s.OpenFailures) - f.data["openFailures"]; got != 0 {
				return fmt.Errorf("unexpected open failures=%v", got)
			}
			if float64(f.refResets()) <= f.data["refResets"] {
				return fmt.Errorf("echo reference was not reset on default loss")
			}
			if oc.FailureEpisodes <= int(f.data["failureEpisodes"]) || oc.WaitingTicks <= int(f.data["waitingTicks"]) {
				return fmt.Errorf("failure/waiting state was not observed (episodes %d->%d waitingTicks %d->%d)", int(f.data["failureEpisodes"]), oc.FailureEpisodes, int(f.data["waitingTicks"]), oc.WaitingTicks)
			}
			if f.noticeDelta("output", noticeOutputFallback) != 0 {
				return fmt.Errorf("default disappearance must not emit the explicit-fallback notice")
			}
			if !containsString(oc.Endpoints, "EP-SPK2") {
				return fmt.Errorf("new default endpoint EP-SPK2 was never opened: %v", oc.Endpoints)
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.outIO.setPreferred(2, "EP-SPK2", true) },
	}
}

// 4. Explicit selection → endpoint mapping disappears → fallback to default
// (announced once, no auto-jump-back) → user switches back to default and the
// engine adopts the already-playing default endpoint in place.
func soakFaultOutputExplicitFallback() *soakFault {
	return &soakFault{
		Name: "output_explicit_fallback_and_adopt", Timeout: 12 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			s := f.outSnap()
			oc := f.outCounters()
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["releases"] = float64(s.Releases)
			f.data["refResets"] = float64(f.refResets())
			f.data["openFailures"] = float64(s.OpenFailures)
			f.data["fallbackEpisodes"] = float64(oc.FallbackEpisodes)
			f.data["selectionChanges"] = float64(oc.SelectionChanges)
			f.setPhase(0)
			f.h.setOutputSelection(3) // explicit EP-USB
		},
		Check: func(f *faultCtx) bool {
			st := f.outState()
			switch f.phase() {
			case 0:
				if st.Selection == 3 && st.DeviceOpen && st.OpenedEndpoint == "EP-USB" && f.noticeDelta("output", noticeOutputSelected) == 1 {
					f.h.outIO.setEndpoint(3, "") // WinMM index now maps to no endpoint
					f.setPhase(1)
				}
				return false
			case 1:
				prefEP := f.outSnap().PreferredEndpoint
				if st.HasFallback && st.DeviceOpen && !st.Failing && !st.Waiting && st.OpenedEndpoint == prefEP &&
					f.noticeDelta("output", noticeOutputFallback) == 1 && f.noticeDelta("output", noticeOutputDefaultActive) == 1 {
					f.data["opensAtFallback"] = float64(f.outSnap().OpenedDevices)
					f.setPhase(2)
					f.h.setOutputSelection(-1)
				}
				return false
			default:
				prefEP := f.outSnap().PreferredEndpoint
				return st.Selection == -1 && !st.HasFallback && st.DeviceOpen && st.OpenedEndpoint == prefEP &&
					f.noticeDelta("output", noticeOutputDefaultSelected) == 1
			}
		},
		Verify: func(f *faultCtx) error {
			s := f.outSnap()
			oc := f.outCounters()
			prefEP := s.PreferredEndpoint
			if got := float64(s.OpenedDevices) - f.data["opens"]; got != 2 {
				return fmt.Errorf("device opens delta=%.0f want 2 (explicit open + fallback default; adopt must not reopen)", got)
			}
			if got := float64(s.Releases) - f.data["releases"]; got != 2 {
				return fmt.Errorf("device releases delta=%.0f want 2 (old default on selection, explicit on fallback)", got)
			}
			if got := float64(s.OpenFailures) - f.data["openFailures"]; got != 0 {
				return fmt.Errorf("unexpected open failures=%.0f", got)
			}
			want := map[string]int{
				noticeOutputSelected: 1, noticeOutputFallback: 1,
				noticeOutputDefaultActive: 1, noticeOutputDefaultSelected: 1,
				noticeOutputRetrying: 0, noticeOutputRecovered: 0,
			}
			for msg, n := range want {
				if got := f.noticeDelta("output", msg); got != n {
					return fmt.Errorf("notice %q delta=%d want %d", msg, got, n)
				}
			}
			if oc.FallbackEpisodes <= int(f.data["fallbackEpisodes"]) {
				return fmt.Errorf("fallback episode not recorded")
			}
			if oc.SelectionChanges < int(f.data["selectionChanges"])+2 {
				return fmt.Errorf("selection changes=%d want >= %d", oc.SelectionChanges, int(f.data["selectionChanges"])+2)
			}
			if got := float64(f.refResets()) - f.data["refResets"]; got < 2 {
				return fmt.Errorf("echo reference resets delta=%.0f want >=2", got)
			}
			if !containsString(oc.Endpoints, "EP-USB") || !containsString(oc.Endpoints, prefEP) {
				return fmt.Errorf("endpoints=%v want EP-USB and %s", oc.Endpoints, prefEP)
			}
			if s.OpenedDevices != int(f.data["opensAtFallback"]) {
				return fmt.Errorf("adopting the default reopened a device: opens %d -> %d", int(f.data["opensAtFallback"]), s.OpenedDevices)
			}
			return nil
		},
		Cleanup: func(f *faultCtx) {
			f.h.outIO.setEndpoint(3, "EP-USB")
			if f.h.n.output.Load() != -1 {
				f.h.setOutputSelection(-1)
			}
			f.h.outIO.clearFaults()
		},
	}
}

// 5. Two failed opens after a default change: the 250 ms then 500 ms backoff
// must be honoured before the third attempt succeeds and recovery is announced.
func soakFaultOutputOpenFailures() *soakFault {
	return &soakFault{
		Name: "output_open_failures_backoff", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			s := f.outSnap()
			oc := f.outCounters()
			f.data["attempts"] = float64(len(f.h.outIO.openAttempts()))
			f.data["openFailures"] = float64(s.OpenFailures)
			f.data["releases"] = float64(s.Releases)
			f.data["failureEpisodes"] = float64(oc.FailureEpisodes)
			f.h.outIO.setFailOpens(2)
			f.h.outIO.setPreferred(3, "EP-SPK3", true)
		},
		Check: func(f *faultCtx) bool {
			if !f.outHealthy() {
				return false
			}
			st := f.outState()
			return st.OpenedEndpoint == "EP-SPK3" &&
				f.noticeDelta("output", noticeOutputRetrying) == 1 &&
				f.noticeDelta("output", noticeOutputRecovered) == 1
		},
		Verify: func(f *faultCtx) error {
			s := f.outSnap()
			att := f.h.outIO.openAttempts()
			start := int(f.data["attempts"])
			if start > len(att) {
				return fmt.Errorf("open attempt bookkeeping lost")
			}
			after := att[start:]
			if len(after) != 3 || after[0].OK || after[1].OK || !after[2].OK {
				return fmt.Errorf("open attempts after default change = %+v, want fail,fail,ok", after)
			}
			if gap := after[1].At.Sub(after[0].At); gap < 200*time.Millisecond {
				return fmt.Errorf("first backoff gap=%s want >=200ms (250ms delay)", gap)
			}
			if gap := after[2].At.Sub(after[1].At); gap < 420*time.Millisecond {
				return fmt.Errorf("second backoff gap=%s want >=420ms (500ms delay)", gap)
			}
			if got := float64(s.OpenFailures) - f.data["openFailures"]; got != 2 {
				return fmt.Errorf("open failures delta=%.0f want 2", got)
			}
			if got := float64(s.Releases) - f.data["releases"]; got < 1 {
				return fmt.Errorf("releases delta=%.0f want >=1", got)
			}
			if got := float64(f.refResets()) - f.data["refResets"]; got < 1 {
				return fmt.Errorf("echo reference reset delta=%.0f want >=1", got)
			}
			if f.outCounters().FailureEpisodes <= int(f.data["failureEpisodes"]) {
				return fmt.Errorf("failure episode not recorded")
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.outIO.clearFaults() },
	}
}

// 6. waveInAddBuffer failure during capture: the mic session must rebuild
// micChain/AEC/encoder and recover while preserving the mic intent.
func soakFaultInputReaddFailure() *soakFault {
	return &soakFault{
		Name: "input_addbuffer_failure_pipeline_rebuild", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("mic")
			s := f.h.micIO.snapshot()
			ps := f.pipe()
			ic := f.inCounters()["mic"]
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["openFailures"] = float64(s.OpenFailures)
			f.data["readdFailures"] = float64(s.ReaddFailures)
			f.data["failureEpisodes"] = float64(ic.FailureEpisodes)
			f.data["retryPendingTicks"] = float64(ic.RetryPendingTicks)
			f.data["encOpen"] = float64(ps.EncOpen)
			f.data["encClose"] = float64(ps.EncClose)
			f.data["echoOpen"] = float64(ps.EchoOpen)
			f.data["echoClose"] = float64(ps.EchoClose)
			f.data["chainNew"] = float64(ps.ChainNew)
			f.setPhase(0)
			f.h.micIO.setFailReaddOnce()
		},
		Check: func(f *faultCtx) bool {
			st, ok := f.inState("mic")
			switch f.phase() {
			case 0:
				if ok && st.Failing && f.noticeDelta("mic", noticeInputRetrying) == 1 {
					f.setPhase(1)
				}
				return false
			default:
				if !f.inputHealthy("mic") || !f.micLive() {
					return false
				}
				return f.noticeDelta("mic", noticeInputRecovered) == 1
			}
		},
		Verify: func(f *faultCtx) error {
			s := f.h.micIO.snapshot()
			ps := f.pipe()
			ic := f.inCounters()["mic"]
			if got := float64(s.ReaddFailures) - f.data["readdFailures"]; got != 1 {
				return fmt.Errorf("AddBuffer failures delta=%.0f want 1", got)
			}
			if got := float64(s.OpenedDevices) - f.data["opens"]; got != 1 {
				return fmt.Errorf("capture session opens delta=%.0f want 1 (one reopen after the AddBuffer failure)", got)
			}
			if got := float64(s.OpenFailures) - f.data["openFailures"]; got != 0 {
				return fmt.Errorf("unexpected capture open failures=%.0f", got)
			}
			check := func(name string, got, base float64, want float64) error {
				if got-base != want {
					return fmt.Errorf("%s delta=%.0f want %.0f", name, got-base, want)
				}
				return nil
			}
			for _, c := range []struct {
				name string
				got  float64
				want float64
			}{
				{"encOpen", float64(ps.EncOpen), 1},
				{"encClose", float64(ps.EncClose), 1},
				{"echoOpen", float64(ps.EchoOpen), 1},
				{"echoClose", float64(ps.EchoClose), 1},
				{"chainNew", float64(ps.ChainNew), 1},
			} {
				if err := check(c.name, c.got, f.data[c.name], c.want); err != nil {
					return fmt.Errorf("pipeline rebuild: %w", err)
				}
			}
			if ic.FailureEpisodes <= int(f.data["failureEpisodes"]) {
				return fmt.Errorf("mic failure episode not recorded")
			}
			if ic.RetryPendingTicks <= int(f.data["retryPendingTicks"]) {
				return fmt.Errorf("mic retry/backoff ticks not observed")
			}
			if ps.EchoErrors != 0 {
				return fmt.Errorf("AEC fell back to raw capture: echoErrors=%d", ps.EchoErrors)
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.micIO.clearFaults() },
	}
}

// 7. System default microphone changes while recording: the default selection
// must release and reopen the new endpoint without a failure notice, and the
// per-session DSP/codec pipeline must be rebuilt for the new session.
func soakFaultInputDefaultChange() *soakFault {
	return &soakFault{
		Name: "input_default_change_follow", Timeout: 7 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("mic")
			s := f.h.micIO.snapshot()
			ps := f.pipe()
			ic := f.inCounters()["mic"]
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["releases"] = float64(s.Releases)
			f.data["failureEpisodes"] = float64(ic.FailureEpisodes)
			f.data["retryPendingTicks"] = float64(ic.RetryPendingTicks)
			f.data["encOpen"] = float64(ps.EncOpen)
			f.h.micIO.setPreferred(1, "EP-MIC2", true)
		},
		Check: func(f *faultCtx) bool {
			st, ok := f.inState("mic")
			if !ok || !st.Ready || !st.DeviceOpen || st.OpenedEndpoint != "EP-MIC2" || !f.micLive() {
				return false
			}
			return f.h.micIO.snapshot().OpenedDevices > int(f.data["opens"])
		},
		Verify: func(f *faultCtx) error {
			s := f.h.micIO.snapshot()
			ps := f.pipe()
			ic := f.inCounters()["mic"]
			if got := float64(s.Releases) - f.data["releases"]; got < 1 {
				return fmt.Errorf("capture releases delta=%.0f want >=1 (normal default follow)", got)
			}
			if got := float64(s.OpenedDevices) - f.data["opens"]; got != 1 {
				return fmt.Errorf("capture opens delta=%.0f want 1", got)
			}
			if got := float64(ps.EncOpen) - f.data["encOpen"]; got != 1 {
				return fmt.Errorf("pipeline encOpen delta=%.0f want 1 (rebuilt for new session)", got)
			}
			if f.noticeDelta("mic", noticeInputRetrying) != 0 || f.noticeDelta("mic", noticeInputRecovered) != 0 {
				return fmt.Errorf("normal default change emitted failure/recovery notices: retry=%d recovered=%d", f.noticeDelta("mic", noticeInputRetrying), f.noticeDelta("mic", noticeInputRecovered))
			}
			if ic.FailureEpisodes != int(f.data["failureEpisodes"]) {
				return fmt.Errorf("normal default change created a failure episode")
			}
			return nil
		},
		Cleanup: func(f *faultCtx) {},
	}
}

// 8. Missing WHDR_DONE: after >1.2 s the capture watchdog must release, back
// off 250 ms, reopen, rebuild the pipeline and announce recovery.
func soakFaultInputNoDone() *soakFault {
	return &soakFault{
		Name: "input_no_done_watchdog", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("mic")
			s := f.h.micIO.snapshot()
			ps := f.pipe()
			ic := f.inCounters()["mic"]
			f.data["releases"] = float64(s.Releases)
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["openFailures"] = float64(s.OpenFailures)
			f.data["failureEpisodes"] = float64(ic.FailureEpisodes)
			f.data["retryPendingTicks"] = float64(ic.RetryPendingTicks)
			f.data["encOpen"] = float64(ps.EncOpen)
			f.data["encClose"] = float64(ps.EncClose)
			f.data["echoOpen"] = float64(ps.EchoOpen)
			f.data["echoClose"] = float64(ps.EchoClose)
			f.data["chainNew"] = float64(ps.ChainNew)
			f.setPhase(0)
			f.h.micIO.setNoDone(true)
		},
		Check: func(f *faultCtx) bool {
			st, ok := f.inState("mic")
			if f.phase() == 0 {
				if f.h.micIO.snapshot().Releases > int(f.data["releases"]) || (ok && st.Failing && !st.DeviceOpen) {
					f.data["releasedRel"] = f.rel(time.Now())
					f.h.micIO.setNoDone(false)
					f.setPhase(1)
				}
				return false
			}
			if !f.inputHealthy("mic") || !f.micLive() {
				return false
			}
			return f.noticeDelta("mic", noticeInputRetrying) == 1 && f.noticeDelta("mic", noticeInputRecovered) == 1
		},
		Verify: func(f *faultCtx) error {
			s := f.h.micIO.snapshot()
			ps := f.pipe()
			ic := f.inCounters()["mic"]
			if f.data["releasedRel"] < 1.1 {
				return fmt.Errorf("no-DONE watchdog released after %.2fs, want >=1.1s (1.2s timeout minus slack)", f.data["releasedRel"])
			}
			if got := float64(s.Releases) - f.data["releases"]; got < 1 {
				return fmt.Errorf("capture releases delta=%.0f want >=1", got)
			}
			if got := float64(s.OpenedDevices) - f.data["opens"]; got != 1 {
				return fmt.Errorf("capture opens delta=%.0f want 1", got)
			}
			if got := float64(s.OpenFailures) - f.data["openFailures"]; got != 0 {
				return fmt.Errorf("unexpected capture open failures=%.0f", got)
			}
			for _, c := range []struct {
				name string
				got  float64
				want float64
			}{
				{"encOpen", float64(ps.EncOpen), 1},
				{"encClose", float64(ps.EncClose), 1},
				{"echoOpen", float64(ps.EchoOpen), 1},
				{"echoClose", float64(ps.EchoClose), 1},
				{"chainNew", float64(ps.ChainNew), 1},
			} {
				if c.got-f.data[c.name] != c.want {
					return fmt.Errorf("pipeline rebuild %s delta=%.0f want %.0f", c.name, c.got-f.data[c.name], c.want)
				}
			}
			if ic.FailureEpisodes <= int(f.data["failureEpisodes"]) {
				return fmt.Errorf("mic failure episode not recorded")
			}
			if ic.RetryPendingTicks <= int(f.data["retryPendingTicks"]) {
				return fmt.Errorf("mic retry/backoff ticks not observed")
			}
			if ps.EchoErrors != 0 {
				return fmt.Errorf("AEC fell back to raw capture: echoErrors=%d", ps.EchoErrors)
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.micIO.clearFaults() },
	}
}

// 9. Selected/default microphone disappears for ~0.6 s then a new default
// appears: release+waiting, then recover on the new endpoint.
func soakFaultInputDisappears() *soakFault {
	return &soakFault{
		Name: "input_device_disappears_and_changes", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("mic")
			s := f.h.micIO.snapshot()
			ic := f.inCounters()["mic"]
			f.data["releases"] = float64(s.Releases)
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["openFailures"] = float64(s.OpenFailures)
			f.data["failureEpisodes"] = float64(ic.FailureEpisodes)
			f.data["waitingTicks"] = float64(ic.WaitingTicks)
			f.setPhase(0)
			f.h.micIO.setPreferred(1, "EP-MIC2", false)
		},
		Check: func(f *faultCtx) bool {
			st, ok := f.inState("mic")
			switch f.phase() {
			case 0:
				if ok && st.Failing && st.Waiting && !st.DeviceOpen && f.noticeDelta("mic", noticeInputRetrying) == 1 {
					f.data["downRel"] = f.rel(time.Now())
					f.setPhase(1)
				}
				return false
			case 1:
				if f.rel(time.Now()) < f.data["downRel"]+0.6 {
					return false
				}
				f.h.micIO.setPreferred(2, "EP-MIC3", true)
				f.setPhase(2)
				return false
			default:
				if !f.inputHealthy("mic") || !f.micLive() {
					return false
				}
				st, _ := f.inState("mic")
				return st.OpenedEndpoint == "EP-MIC3" && f.noticeDelta("mic", noticeInputRecovered) == 1
			}
		},
		Verify: func(f *faultCtx) error {
			s := f.h.micIO.snapshot()
			ic := f.inCounters()["mic"]
			if got := float64(s.Releases) - f.data["releases"]; got < 1 {
				return fmt.Errorf("capture releases delta=%.0f want >=1", got)
			}
			if got := float64(s.OpenedDevices) - f.data["opens"]; got < 1 {
				return fmt.Errorf("capture opens delta=%.0f want >=1", got)
			}
			if got := float64(s.OpenFailures) - f.data["openFailures"]; got != 0 {
				return fmt.Errorf("unexpected capture open failures=%.0f", got)
			}
			if ic.FailureEpisodes <= int(f.data["failureEpisodes"]) {
				return fmt.Errorf("mic failure episode not recorded")
			}
			if ic.WaitingTicks <= int(f.data["waitingTicks"]) {
				return fmt.Errorf("mic waiting ticks not observed")
			}
			if !containsString(ic.Endpoints, "EP-MIC2") || !containsString(ic.Endpoints, "EP-MIC3") {
				return fmt.Errorf("mic endpoints=%v want EP-MIC2 and EP-MIC3", ic.Endpoints)
			}
			if f.noticeDelta("mic", noticeInputFallback) != 0 {
				return fmt.Errorf("default-mic disappearance emitted an explicit fallback notice")
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.micIO.setPreferred(2, "EP-MIC3", true) },
	}
}

// 10. Ear-monitor route loses WHDR_DONE: the monitor engine must release,
// reopen and recover (monitor notices), and monitor frames must resume flowing
// into the mixer.
func soakFaultMonitorNoDone() *soakFault {
	return &soakFault{
		Name: "monitor_no_done_watchdog", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("monitor")
			s := f.h.monIO.snapshot()
			ic := f.inCounters()["monitor"]
			f.data["releases"] = float64(s.Releases)
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["failureEpisodes"] = float64(ic.FailureEpisodes)
			f.data["retryPendingTicks"] = float64(ic.RetryPendingTicks)
			f.setPhase(0)
			f.h.monIO.setNoDone(true)
		},
		Check: func(f *faultCtx) bool {
			st, ok := f.inState("monitor")
			if f.phase() == 0 {
				if f.h.monIO.snapshot().Releases > int(f.data["releases"]) || (ok && st.Failing && !st.DeviceOpen) {
					f.data["releasedRel"] = f.rel(time.Now())
					f.data["enqAtRelease"] = float64(f.h.monEnqueued.Load())
					f.h.monIO.setNoDone(false)
					f.setPhase(1)
				}
				return false
			}
			if !f.inputHealthy("monitor") {
				return false
			}
			return f.noticeDelta("monitor", noticeMonitorRetrying) == 1 && f.noticeDelta("monitor", noticeMonitorRecovered) == 1
		},
		Verify: func(f *faultCtx) error {
			s := f.h.monIO.snapshot()
			ic := f.inCounters()["monitor"]
			if f.data["releasedRel"] < 1.1 {
				return fmt.Errorf("monitor no-DONE released after %.2fs, want >=1.1s", f.data["releasedRel"])
			}
			if got := float64(s.Releases) - f.data["releases"]; got < 1 {
				return fmt.Errorf("monitor releases delta=%.0f want >=1", got)
			}
			if got := float64(s.OpenedDevices) - f.data["opens"]; got < 1 {
				return fmt.Errorf("monitor opens delta=%.0f want >=1", got)
			}
			if ic.FailureEpisodes <= int(f.data["failureEpisodes"]) {
				return fmt.Errorf("monitor failure episode not recorded")
			}
			if ic.RetryPendingTicks <= int(f.data["retryPendingTicks"]) {
				return fmt.Errorf("monitor retry/backoff ticks not observed")
			}
			if float64(f.h.monEnqueued.Load()) <= f.data["enqAtRelease"] {
				return fmt.Errorf("monitor frames did not resume after recovery (enqueued=%d at release=%d)", f.h.monEnqueued.Load(), int(f.data["enqAtRelease"]))
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.monIO.clearFaults() },
	}
}

// 11. All sources stop (feeders paused, monitor frames discarded while its
// device stays healthy): the output must drain, report empty ticks, enter the
// prebuffer wait and resume through the 40 ms prebuffer without any route reset.
func soakFaultUnderrunPrebuffer() *soakFault {
	return &soakFault{
		Name: "underrun_empty_ticks_prebuffer_recovery", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			oc := f.outCounters()
			s := f.outSnap()
			f.data["underrun"] = float64(oc.UnderrunEvents)
			f.data["routeReset"] = float64(oc.RouteResetEvents)
			f.data["prebufferResume"] = float64(oc.PrebufferResumeEvents)
			f.data["prebufferWait"] = float64(oc.PrebufferWaitTicks)
			f.data["emptyTicks"] = float64(oc.EmptyTicks)
			f.data["primeTimeout"] = float64(oc.PrimeTimeoutEvents)
			f.data["submitOK"] = float64(s.SubmitOK)
			f.data["encOpen"] = float64(f.pipe().EncOpen)
			f.data["echoOpen"] = float64(f.pipe().EchoOpen)
			f.setPhase(0)
			f.h.micSrc.paused.Store(true)
			f.h.soundSrc.paused.Store(true)
			f.h.monDiscard.Store(true)
		},
		Check: func(f *faultCtx) bool {
			oc := f.outCounters()
			now := time.Now()
			rel := f.rel(now)
			switch f.phase() {
			case 0:
				if oc.UnderrunEvents <= int(f.data["underrun"]) {
					return false
				}
				if f.data["detectRel"] == 0 {
					f.data["detectRel"] = rel
				}
				if rel < f.data["detectRel"]+0.35 {
					return false
				}
				f.h.micSrc.paused.Store(false)
				f.h.soundSrc.paused.Store(false)
				f.h.monDiscard.Store(false)
				f.data["resumeRel"] = rel
				f.setPhase(1)
				return false
			default:
				out := f.outState()
				if !f.outHealthy() || out.WaitingPrime {
					return false
				}
				if oc.PrebufferResumeEvents <= int(f.data["prebufferResume"]) {
					return false
				}
				return rel >= f.data["resumeRel"]+0.9
			}
		},
		Verify: func(f *faultCtx) error {
			oc := f.outCounters()
			s := f.outSnap()
			if got := oc.UnderrunEvents - int(f.data["underrun"]); got < 1 {
				return fmt.Errorf("underrun events delta=%d want >=1", got)
			}
			if got := oc.EmptyTicks - int(f.data["emptyTicks"]); got < playoutUnderrunTicks {
				return fmt.Errorf("empty ticks delta=%d want >=%d", got, playoutUnderrunTicks)
			}
			if got := oc.PrebufferWaitTicks - int(f.data["prebufferWait"]); got < 1 {
				return fmt.Errorf("prebuffer wait ticks delta=%d want >=1", got)
			}
			if got := oc.PrebufferResumeEvents - int(f.data["prebufferResume"]); got < 1 {
				return fmt.Errorf("prebuffer resume events delta=%d want >=1", got)
			}
			if got := oc.RouteResetEvents - int(f.data["routeReset"]); got != 0 {
				return fmt.Errorf("pure source pause caused route reset events=%d, want 0 (device must stay open, no idle release)", got)
			}
			if got := oc.PrimeTimeoutEvents - int(f.data["primeTimeout"]); got != 0 {
				return fmt.Errorf("prebuffer resumed through the 80 ms prime timeout instead of the 40 ms prebuffer: %d", got)
			}
			if f.noticeDelta("output", noticeOutputRetrying) != 0 || f.noticeDelta("output", noticeOutputRecovered) != 0 {
				return fmt.Errorf("underrun recovery emitted device failure notices")
			}
			if got := s.SubmitOK - int(f.data["submitOK"]); got < 30 {
				return fmt.Errorf("only %d frames accepted after resume, want >=30", got)
			}
			ps := f.pipe()
			if ps.EncOpen != int(f.data["encOpen"]) || ps.EchoOpen != int(f.data["echoOpen"]) {
				return fmt.Errorf("underrun recovery rebuilt the microphone pipeline")
			}
			return nil
		},
		Cleanup: func(f *faultCtx) {
			f.h.micSrc.paused.Store(false)
			f.h.soundSrc.paused.Store(false)
			f.h.monDiscard.Store(false)
		},
	}
}

// 12. Pausing only the mic source must remove the 500 Hz band while the shared
// sound 750 Hz and monitor 1600 Hz bands keep playing: source independence and
// no underrun when other sources are ready.
func soakFaultSourceStarvation() *soakFault {
	return &soakFault{
		Name: "source_starvation_independence", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			oc := f.outCounters()
			s := f.outSnap()
			f.data["underrun"] = float64(oc.UnderrunEvents)
			f.data["routeReset"] = float64(oc.RouteResetEvents)
			f.data["failureEpisodes"] = float64(oc.FailureEpisodes)
			f.data["submitOK"] = float64(s.SubmitOK)
			f.setPhase(0)
			f.h.micSrc.paused.Store(true)
		},
		Check: func(f *faultCtx) bool {
			rel := f.rel(time.Now())
			switch f.phase() {
			case 0:
				if rel < 0.5 {
					return false
				}
				f.snaps["duringStart"] = f.h.meter.snapshot()
				f.data["duringStartRel"] = rel
				f.setPhase(1)
				return false
			case 1:
				if rel < f.data["duringStartRel"]+0.9 {
					return false
				}
				f.snaps["duringEnd"] = f.h.meter.snapshot()
				f.h.micSrc.paused.Store(false)
				f.snaps["resume"] = f.h.meter.snapshot()
				f.data["resumeRel"] = rel
				f.setPhase(2)
				return false
			default:
				if rel < f.data["resumeRel"]+1.0 {
					return false
				}
				f.snaps["afterEnd"] = f.h.meter.snapshot()
				return true
			}
		},
		Verify: func(f *faultCtx) error {
			if !f.h.refSet {
				return fmt.Errorf("no reference band power available")
			}
			during := meanPower(f.snaps["duringStart"], f.snaps["duringEnd"])
			after := meanPower(f.snaps["resume"], f.snaps["afterEnd"])
			rMicDuring := f.bandRefRatio(during, 0)
			rSoundDuring := f.bandRefRatio(during, 1)
			rMonDuring := f.bandRefRatio(during, 2)
			rMicAfter := f.bandRefRatio(after, 0)
			if rMicDuring < 0 || rSoundDuring < 0 || rMonDuring < 0 || rMicAfter < 0 {
				return fmt.Errorf("reference band power missing")
			}
			if rMicDuring >= 0.08 {
				return fmt.Errorf("paused mic source still has 500 Hz power ratio=%.3f (want <0.08)", rMicDuring)
			}
			if rSoundDuring < 0.5 || rSoundDuring > 1.9 {
				return fmt.Errorf("shared sound 750 Hz ratio during mic pause=%.3f, want 0.5..1.9 (must be independent)", rSoundDuring)
			}
			if rMonDuring < 0.5 || rMonDuring > 1.9 {
				return fmt.Errorf("monitor 1600 Hz ratio during mic pause=%.3f, want 0.5..1.9", rMonDuring)
			}
			if rMicAfter < 0.5 || rMicAfter > 2.0 {
				return fmt.Errorf("mic 500 Hz ratio after resume=%.3f, want 0.5..2.0", rMicAfter)
			}
			oc := f.outCounters()
			if oc.UnderrunEvents != int(f.data["underrun"]) {
				return fmt.Errorf("pausing one source caused %d underrun event(s); sound+monitor were ready", oc.UnderrunEvents-int(f.data["underrun"]))
			}
			if oc.RouteResetEvents != int(f.data["routeReset"]) {
				return fmt.Errorf("pausing one source caused route resets")
			}
			if oc.FailureEpisodes != int(f.data["failureEpisodes"]) {
				return fmt.Errorf("pausing one source caused output failure episodes")
			}
			if f.noticeDelta("output", noticeOutputRetrying) != 0 {
				return fmt.Errorf("unexpected output retry notice")
			}
			if got := f.outSnap().SubmitOK - int(f.data["submitOK"]); got < 60 {
				return fmt.Errorf("playback stalled while only the mic source was paused: accepted frames=%d", got)
			}
			return nil
		},
		Cleanup: func(f *faultCtx) { f.h.micSrc.paused.Store(false) },
	}
}

// 13. Backlog burst: pause both Opus feeders briefly, enqueue six frames each
// back-to-back (real Opus encode/decode), resume; source buffers must stay
// within the production 6720-sample trim cap and playback must continue.
func soakFaultBacklogBurst() *soakFault {
	return &soakFault{
		Name: "backlog_burst_bounded", Timeout: 8 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			oc := f.outCounters()
			s := f.outSnap()
			f.data["submitOK"] = float64(s.SubmitOK)
			f.data["routeReset"] = float64(oc.RouteResetEvents)
			f.data["failureEpisodes"] = float64(oc.FailureEpisodes)
			f.data["micEnq"] = float64(f.h.micSrc.stats().Enqueued)
			f.data["soundEnq"] = float64(f.h.soundSrc.stats().Enqueued)
			f.setPhase(0)
			f.h.micSrc.paused.Store(true)
			f.h.soundSrc.paused.Store(true)
		},
		Check: func(f *faultCtx) bool {
			rel := f.rel(time.Now())
			switch f.phase() {
			case 0:
				if rel < 0.15 {
					return false
				}
				f.h.micSrc.burst(6)
				f.h.soundSrc.burst(6)
				f.setPhase(1)
				return false
			case 1:
				if rel < 0.35 {
					return false
				}
				f.h.micSrc.paused.Store(false)
				f.h.soundSrc.paused.Store(false)
				f.data["resumeRel"] = rel
				f.setPhase(2)
				return false
			default:
				return rel >= f.data["resumeRel"]+1.1
			}
		},
		Verify: func(f *faultCtx) error {
			f.h.bufMu.Lock()
			maxTotal := f.h.maxBufferedTotal
			bySource := map[string]int{}
			for k, v := range f.h.maxBuffered {
				bySource[k] = v
			}
			f.h.bufMu.Unlock()
			if maxTotal > 7680 {
				return fmt.Errorf("source buffer high-water mark=%d exceeds the 7680-sample bound (trim cap 6720 + one 960 frame): %v", maxTotal, bySource)
			}
			if maxTotal < 1920 {
				return fmt.Errorf("no buffered lookahead observed (max=%d), burst may not have been enqueued", maxTotal)
			}
			mic := f.h.micSrc.stats()
			sound := f.h.soundSrc.stats()
			if got := float64(mic.Enqueued) - f.data["micEnq"]; got < 36 {
				return fmt.Errorf("mic enqueued delta=%.0f want >=36 (6 burst + resumed ticks)", got)
			}
			if got := float64(sound.Enqueued) - f.data["soundEnq"]; got < 36 {
				return fmt.Errorf("sound enqueued delta=%.0f want >=36 (6 burst + resumed ticks)", got)
			}
			if got := f.outSnap().SubmitOK - int(f.data["submitOK"]); got < 40 {
				return fmt.Errorf("playback stalled during backlog burst: accepted frames=%d", got)
			}
			if f.noticeDelta("output", noticeOutputRetrying) != 0 {
				return fmt.Errorf("backlog burst caused a retry notice")
			}
			if f.outCounters().RouteResetEvents != int(f.data["routeReset"]) {
				return fmt.Errorf("backlog burst caused a route reset")
			}
			if f.outCounters().FailureEpisodes != int(f.data["failureEpisodes"]) {
				return fmt.Errorf("backlog burst caused an output failure episode")
			}
			return nil
		},
		Cleanup: func(f *faultCtx) {
			f.h.micSrc.paused.Store(false)
			f.h.soundSrc.paused.Store(false)
		},
	}
}

// 14. 5 s idle release: with no ready audio the output engine must release the
// idle waveOut handle after ~5 s without a failure notice, and reopen on the
// next audio. Underrun/prebuffer state must recover with no failure episode.
func soakFaultIdleRelease() *soakFault {
	return &soakFault{
		Name: "idle_release_then_resume", Timeout: 9 * time.Second,
		Start: func(f *faultCtx) {
			f.snapNotices("output")
			oc := f.outCounters()
			s := f.outSnap()
			f.data["releases"] = float64(s.Releases)
			f.data["opens"] = float64(s.OpenedDevices)
			f.data["refResets"] = float64(f.refResets())
			f.data["failureEpisodes"] = float64(oc.FailureEpisodes)
			f.data["underrun"] = float64(oc.UnderrunEvents)
			f.data["prebufferResume"] = float64(oc.PrebufferResumeEvents)
			f.data["submitOK"] = float64(s.SubmitOK)
			f.setPhase(0)
			f.h.micSrc.paused.Store(true)
			f.h.soundSrc.paused.Store(true)
			f.h.monDiscard.Store(true)
		},
		Check: func(f *faultCtx) bool {
			st := f.outState()
			s := f.outSnap()
			oc := f.outCounters()
			rel := f.rel(time.Now())
			switch f.phase() {
			case 0:
				if !st.DeviceOpen && s.Releases > int(f.data["releases"]) {
					f.data["releasedRel"] = rel
					f.h.micSrc.paused.Store(false)
					f.h.soundSrc.paused.Store(false)
					f.h.monDiscard.Store(false)
					f.data["resumeRel"] = rel
					f.setPhase(1)
				}
				return false
			default:
				if !f.outHealthy() {
					return false
				}
				if oc.PrebufferResumeEvents <= int(f.data["prebufferResume"]) {
					return false
				}
				return rel >= f.data["resumeRel"]+0.9
			}
		},
		Verify: func(f *faultCtx) error {
			s := f.outSnap()
			oc := f.outCounters()
			if f.data["releasedRel"] < 4.5 {
				return fmt.Errorf("idle release happened after %.2fs, want >=4.5s (5s idle window)", f.data["releasedRel"])
			}
			if got := float64(s.Releases) - f.data["releases"]; got < 1 {
				return fmt.Errorf("idle releases delta=%.0f want >=1", got)
			}
			if got := float64(s.OpenedDevices) - f.data["opens"]; got < 1 {
				return fmt.Errorf("devices opened after idle delta=%.0f want >=1", got)
			}
			if float64(f.refResets()) <= f.data["refResets"] {
				return fmt.Errorf("echo reference was not reset on idle release")
			}
			if oc.FailureEpisodes != int(f.data["failureEpisodes"]) {
				return fmt.Errorf("idle release created a failure episode: %d -> %d", int(f.data["failureEpisodes"]), oc.FailureEpisodes)
			}
			if f.noticeDelta("output", noticeOutputRetrying) != 0 || f.noticeDelta("output", noticeOutputRecovered) != 0 {
				return fmt.Errorf("idle release emitted failure/recovery notices")
			}
			if oc.UnderrunEvents <= int(f.data["underrun"]) {
				return fmt.Errorf("expected an empty-buffer underrun during the idle pause")
			}
			if got := s.SubmitOK - int(f.data["submitOK"]); got < 25 {
				return fmt.Errorf("only %d frames accepted after idle resume, want >=25", got)
			}
			return nil
		},
		Cleanup: func(f *faultCtx) {
			f.h.micSrc.paused.Store(false)
			f.h.soundSrc.paused.Store(false)
			f.h.monDiscard.Store(false)
		},
	}
}
