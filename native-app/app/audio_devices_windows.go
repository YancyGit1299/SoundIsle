//go:build windows && soundnative

package main

import (
	"context"
	"fmt"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// WinMM-only device routing for the native Windows audio path.
//
// Everything in the query section is read-only with respect to the system
// default device: the preferred endpoints are obtained with
// waveOutMessage/waveInMessage(WAVE_MAPPER, DRVM_MAPPER_PREFERRED_GET, ...) and
// mapped to stable Core Audio endpoint ids with DRV_QUERYFUNCTIONINSTANCEID.
// No device is opened for probing and no system default is ever changed.
//
// WAVE_MAPPER itself cannot be used as an identity: its DRV_QUERYFUNCTIONINSTANCEID
// returns an empty string and its GetDevCaps name is the mapper ("Microsoft
// 声音映射器"), not the current default (measured in the rc.8 evaluation).
//
// The outputEngine and inputEngine below own the recovery policy. They are
// deliberately free of raw WinMM handles so the full behaviour matrix (default
// following, explicit fallback, open/write failures, queue stall, missing
// WHDR_DONE, AddBuffer failure, 5 s idle release, backoff and status
// transitions) can be driven with fake devices and a synthetic clock in tests.
// Only the goroutine that owns the waveOut/waveIn handle (audioMix.run and
// record) calls these methods, so open/release stays single-threaded.

const (
	waveMapper = uint32(0xFFFFFFFF)

	drvmMapperPreferredGet         = 0x2015 // DRVM_MAPPER (0x2000) + 21
	drvQueryFunctionInstanceIDSIZE = 0x0812 // DRV_RESERVED (0x0800) + 18
	drvQueryFunctionInstanceID     = 0x0811 // DRV_RESERVED + 17
)

// Polling and watchdog thresholds. They are deliberately much larger than the
// normal device cadence (4 blocks x 20 ms queued / 8 x 20 ms capture buffers)
// so they only fire when the driver or endpoint has actually stopped.
const (
	audioPreferredPollInterval = 500 * time.Millisecond
	audioOutputStallTimeout    = 1500 * time.Millisecond
	audioInputDoneTimeout      = 1200 * time.Millisecond
)

// Retry backoff: 250 ms, 500 ms, 1 s, then 2 s capped. The attempt counter is
// reset only by the first accepted frame (output) or first captured block
// (input), or by a selection / preferred-endpoint change (which wakes a
// pending wait immediately). Opening a device does not reset it.
var audioRetryDelays = [...]time.Duration{
	250 * time.Millisecond,
	500 * time.Millisecond,
	time.Second,
	2 * time.Second,
}

func audioRetryDelay(attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	if attempt > len(audioRetryDelays) {
		attempt = len(audioRetryDelays)
	}
	return audioRetryDelays[attempt-1]
}

// User-visible notices. Each failure episode emits one failure notice and one
// recovery notice; explicit-device fallback is announced once per fallback.
const (
	noticeOutputRetrying  = "输出设备不可用，正在重试…"
	noticeOutputRecovered = "输出设备已恢复"
	// "将使用" rather than "已切到": the preferred default may itself be absent
	// right now; the active-default notice is emitted only once a frame flows.
	noticeOutputFallback = "所选输出设备不可用，将使用系统默认设备"
	// After an explicit-device fallback the selected device is still missing;
	// say that audio is flowing on the default instead of claiming the selected
	// device recovered. The cause is repeated because the notice area only
	// shows the latest message and this one quickly follows the fallback notice.
	noticeOutputDefaultActive   = "所选输出设备不可用，正在使用系统默认输出设备播放"
	noticeOutputSelected        = "已切换到所选输出设备"
	noticeOutputDefaultSelected = "已切换到系统默认输出设备"

	noticeInputRetrying          = "麦克风暂不可用，等待设备…"
	noticeInputRecovered         = "麦克风已恢复"
	noticeInputFallback          = "所选麦克风不可用，将使用系统默认麦克风"
	noticeInputDefaultActive     = "所选麦克风不可用，正在使用系统默认麦克风"
	noticeInputSelected          = "已切换到所选麦克风"
	noticeInputDefaultSelected   = "已切换到系统默认麦克风"
	noticeMonitorRecovered       = "耳返已恢复"
	noticeMonitorDefaultActive   = "所选麦克风不可用，耳返正在使用系统默认麦克风"
	noticeMonitorSelected        = "耳返已切换到所选麦克风"
	noticeMonitorDefaultSelected = "耳返已切换到系统默认麦克风"

	noticeMonitorRetrying = "耳返暂不可用，等待设备…"
	noticeRetryRequested  = "已请求重试所选设备"
)

var (
	waveOutMessageProc = wm.NewProc("waveOutMessage")
	waveInMessageProc  = wm.NewProc("waveInMessage")
	winmmEnumerated    sync.Once
)

func waveMessageProc(input bool) *windows.LazyProc {
	if input {
		return waveInMessageProc
	}
	return waveOutMessageProc
}

// queryWaveMapperPreferred asks the mapper for the preferred device id without
// opening a device. The message is intercepted by the system; both parameters
// are pointers to DWORDs (device id and flags). A negative id or a non-zero
// MMRESULT means there is no usable preferred device.
func queryWaveMapperPreferred(input bool) (deviceID int32, flags uint32, ok bool) {
	var id, fl uint32 = 0xFFFFFFFF, 0
	r, _, _ := waveMessageProc(input).Call(
		uintptr(waveMapper),
		uintptr(drvmMapperPreferredGet),
		uintptr(unsafe.Pointer(&id)),
		uintptr(unsafe.Pointer(&fl)),
	)
	if r != 0 {
		return -1, 0, false
	}
	return int32(id), fl, true
}

// endpointForDevice maps a concrete WinMM device index to its Core Audio
// endpoint id (read-only, the device is not opened). WAVE_MAPPER (-1) returns
// an empty string by design, so callers must pass the concrete id obtained
// from queryWaveMapperPreferred or the device index itself.
func endpointForDevice(input bool, deviceID int32) string {
	if deviceID < 0 {
		return ""
	}
	// Some WinMM implementations reject DRV_QUERYFUNCTIONINSTANCEID as the
	// very first WinMM call. Enumerate once before the first mapping query;
	// the rc.8 probe used the same order (GetNumDevs/GetDevCaps first).
	winmmEnumerated.Do(func() {
		waveNames(false)
		waveNames(true)
	})
	proc := waveMessageProc(input)
	// DRV_QUERYFUNCTIONINSTANCEIDSIZE returns a size_t (DWORD_PTR) byte count:
	// 8 bytes on amd64. Receiving it in a uint32 would overwrite the adjacent
	// stack; Microsoft's sample uses size_t cbEndpointId and Wine's waveform.c
	// writes DWORD_PTR *len. Keep the full pointer-width value and validate it.
	var cb uintptr
	r, _, _ := proc.Call(
		uintptr(uint32(deviceID)),
		uintptr(drvQueryFunctionInstanceIDSIZE),
		uintptr(unsafe.Pointer(&cb)),
		0,
	)
	if r != 0 || cb < 2 || cb > 4096 || cb%2 != 0 {
		return ""
	}
	buf := make([]uint16, cb/2+1)
	r, _, _ = proc.Call(
		uintptr(uint32(deviceID)),
		uintptr(drvQueryFunctionInstanceID),
		uintptr(unsafe.Pointer(&buf[0])),
		cb,
	)
	if r != 0 {
		return ""
	}
	return windows.UTF16ToString(buf)
}

// winmmPreferred returns the current preferred (default) WinMM device for the
// requested flow together with its stable endpoint id. ok is false when the
// mapper has no preferred device or its endpoint cannot be resolved. It never
// opens a device and never changes the system default.
func winmmPreferred(input bool) (deviceID int32, endpoint string, ok bool) {
	id, _, fine := queryWaveMapperPreferred(input)
	if !fine || id < 0 {
		return id, "", false
	}
	ep := endpointForDevice(input, id)
	if ep == "" {
		return id, "", false
	}
	return id, ep, true
}

// --- output engine ---------------------------------------------------------

// outputDevice is the slice of a waveOut session the mixer uses. *device
// implements it; tests substitute a fake.
type outputDevice interface {
	queued() int
	slotBusy(pos int) bool
	submitFrame(pos int, frame *[audioOutFrameSamples]int16) bool
	release()
}

// outputDeviceIO is the WinMM surface of the output engine. The production
// adapter opens real waveOut devices; tests inject scripted devices.
type outputDeviceIO interface {
	preferred() (deviceID int32, endpoint string, ok bool)
	endpoint(id int32) string
	open(id int32) (outputDevice, error)
}

type winmmOutputIO struct{}

func (winmmOutputIO) preferred() (int32, string, bool) { return winmmPreferred(false) }
func (winmmOutputIO) endpoint(id int32) string         { return endpointForDevice(false, id) }
func (winmmOutputIO) open(id int32) (outputDevice, error) {
	d, err := newDevice(false, id)
	if err != nil {
		return nil, err
	}
	return d, nil
}

// outputHooks connects the engine to the mixer and the UI state. takeFrame and
// publish are required in production; notice/waiting are optional.
type outputHooks struct {
	takeFrame      func(dst *[audioOutFrameSamples]int16) bool
	publish        func(frame *[audioOutFrameSamples]int16, at time.Time)
	resetReference func()
	notice         func(string)
	waiting        func(bool)
	// telemetry, when non-nil, receives a read-only snapshot after every tick.
	// Production passes nil; the native soak harness is the only consumer, so
	// no snapshot is built and the playout path is unchanged without it.
	telemetry func(outputTickSnapshot)
}

// outputTickSnapshot is a read-only view of the output engine published after
// one 8 ms tick when outputHooks.telemetry is set. It can only be observed
// through the optional hook: the shipped client passes nil and exposes no way
// to enable it. Fields mirror the playout governor and route/retry state so the
// soak harness can count underruns, empty ticks, prebuffer waits, queued blocks,
// fallback/backoff episodes and idle releases without reaching into the engine.
type outputTickSnapshot struct {
	At             time.Time
	Ready          bool
	Primed         bool
	Queued         int
	WaitingPrime   bool
	EmptyTicks     int
	PrimeTicks     int
	DeviceOpen     bool
	Selection      int32
	HasFallback    bool
	FallbackFor    int32
	Failing        bool
	Failures       int
	RetryPending   bool
	RetryRemaining time.Duration
	Waiting        bool
	OpenedEndpoint string
	LastQueued     int
}

// outputEngine implements the rc.9 WinMM-only output route recovery inside
// audioMix.run. It keeps the existing playout governor, 8-slot ring, 4 in-flight
// cap, 40 ms prebuffer and 5 s idle release; it only adds default following,
// explicit fallback, failure watchdog and bounded retry backoff.
type outputEngine struct {
	io        outputDeviceIO
	takeFrame func(dst *[audioOutFrameSamples]int16) bool
	publish   func(frame *[audioOutFrameSamples]int16, at time.Time)
	resetRef  func()
	notice    func(string)
	waiting   func(bool)
	telemetry func(outputTickSnapshot)

	gov *playoutGovernor
	dev outputDevice
	pos int

	// Selection state. sel is what the user asked for (n.output); hasFallback
	// records that an explicit selection's endpoint mapping vanished or changed
	// and the engine is temporarily using the system default instead.
	sel            int32
	selSet         bool
	selEndpoint    string
	hasFallback    bool
	fallbackFor    int32
	openedEndpoint string
	// announceSelection is set by a user selection change and cleared by the
	// first accepted frame (or by a failure notice). It emits a route
	// confirmation so a stale "using default" hint is replaced when the user
	// moves back to an explicit device.
	announceSelection bool

	// Idle release and queue-progress watchdog.
	last         time.Time
	lastProgress time.Time
	lastQueued   int

	// 500 ms read-only preferred query.
	lastPoll         time.Time
	polled           bool
	prefID           int32
	prefEndpoint     string
	prefOK           bool
	lastPrefOK       bool
	lastPrefEndpoint string

	// Failure episode and retry backoff.
	failures   int
	retryAt    time.Time
	failing    bool
	waitingNow bool
	lastRetry  int32
}

func newOutputEngine(io outputDeviceIO, hooks outputHooks) *outputEngine {
	e := &outputEngine{
		io:        io,
		takeFrame: hooks.takeFrame,
		publish:   hooks.publish,
		resetRef:  hooks.resetReference,
		notice:    hooks.notice,
		waiting:   hooks.waiting,
		telemetry: hooks.telemetry,
		gov:       newPlayoutGovernor(),
	}
	if e.notice == nil {
		e.notice = func(string) {}
	}
	return e
}

func (e *outputEngine) setWaiting(w bool) {
	if e.waitingNow == w {
		return
	}
	e.waitingNow = w
	if e.waiting != nil {
		e.waiting(w)
	}
}

func (e *outputEngine) effectiveDefault() bool { return e.hasFallback || e.sel == -1 }

// releaseDevice releases the waveOut handle and resets playout state so the
// next open primes two frames again (the existing 40 ms prebuffer).
func (e *outputEngine) releaseDevice() {
	if e.dev != nil {
		e.dev.release()
		e.dev = nil
		if e.resetRef != nil {
			e.resetRef()
		}
	}
	e.pos = 0
	e.openedEndpoint = ""
	e.lastQueued = 0
	e.lastProgress = time.Time{}
	e.gov.reset()
}

// resolveExplicit validates the explicit selection's endpoint mapping. The
// first non-empty mapping is remembered; an empty or changed mapping means the
// WinMM index no longer identifies the device the user picked (removed, or an
// index reused after hotplug).
func (e *outputEngine) resolveExplicit() (string, bool) {
	ep := e.io.endpoint(e.sel)
	if ep == "" {
		return "", false
	}
	if e.selEndpoint == "" {
		e.selEndpoint = ep
		return ep, true
	}
	if ep != e.selEndpoint {
		return "", false
	}
	return ep, true
}

// selectionChanged reacts immediately to a user selection change: the old
// handle is released, any retry wait is cancelled and any explicit fallback is
// cleared so the new choice is attempted on this tick.
func (e *outputEngine) selectionChanged(desired int32) {
	// If the UI follows a disappeared explicit device back to the system default
	// while the fallback default is already playing, adopt it in place instead of
	// releasing/reopening the same endpoint (avoids a short audible gap).
	if desired == -1 && e.hasFallback && e.dev != nil && !e.failing && e.openedEndpoint == e.prefEndpoint {
		e.sel = -1
		e.hasFallback = false
		e.fallbackFor = 0
		e.selEndpoint = ""
		e.failures = 0
		e.retryAt = time.Time{}
		e.announceSelection = true
		e.setWaiting(false)
		e.lastPoll = time.Time{}
		return
	}
	e.sel = desired
	if e.hasFallback && e.fallbackFor != desired {
		e.hasFallback = false
	}
	e.selEndpoint = ""
	e.failures = 0
	e.retryAt = time.Time{}
	e.failing = false
	e.announceSelection = true
	e.setWaiting(false)
	if e.dev != nil {
		e.releaseDevice()
	}
	e.lastPoll = time.Time{}
}

func (e *outputEngine) selectionNotice() string {
	if e.effectiveDefault() {
		return noticeOutputDefaultSelected
	}
	return noticeOutputSelected
}

// forceRetry handles the settings-page "重试设备" action. It forgets the current
// fallback/failure episode and releases any open handle so the current selection
// is resolved and opened from scratch, and confirms the route once a frame is
// accepted when audio is actually playing. The remembered explicit endpoint is
// kept: if the WinMM index now maps to another device, the retry rejects it and
// falls back instead of silently opening the wrong hardware. It is intentionally
// explicit: normal preferred-endpoint polling still does not jump back.
func (e *outputEngine) forceRetry(ready bool) {
	e.failures = 0
	e.retryAt = time.Time{}
	e.failing = false
	e.hasFallback = false
	e.fallbackFor = 0
	e.announceSelection = ready
	if e.dev != nil {
		e.releaseDevice()
	}
	e.setWaiting(false)
	e.lastPoll = time.Time{}
}

// fallbackToDefault switches an explicit selection whose endpoint mapping is
// unusable to the system default. It announces the fallback once; recovery is
// announced once when the default route actually accepts a frame. The user's
// selection value is kept, but the engine does not automatically jump back to
// the explicit device (avoids flapping on flaky Bluetooth/USB endpoints).
func (e *outputEngine) fallbackToDefault(now time.Time) {
	if e.hasFallback && e.fallbackFor == e.sel {
		return
	}
	e.hasFallback = true
	e.fallbackFor = e.sel
	// Keep selEndpoint: it is the remembered identity of the selected explicit
	// device. forceRetry must only accept that same endpoint, never a different
	// device which happens to reuse the old WinMM index.
	e.failures = 0
	e.retryAt = time.Time{}
	e.announceSelection = false
	if e.dev != nil {
		e.releaseDevice()
	}
	e.failing = true
	// Publish the cause and the waiting flag together, notice first, so an
	// observer that sees outputWaiting=true can already see why.
	e.notice(noticeOutputFallback)
	e.setWaiting(true)
}

// startFailure opens (or continues) a failure episode. The first failure emits
// one notice; further failures in the same episode only extend the backoff.
func (e *outputEngine) startFailure(now time.Time, msg string, backoff bool) {
	if !e.failing {
		e.failing = true
		e.announceSelection = false
		e.notice(msg)
		e.setWaiting(true)
	}
	if backoff {
		e.failures++
		e.retryAt = now.Add(audioRetryDelay(e.failures))
	}
}

// pollPreferred refreshes the read-only preferred endpoint and applies the
// routing rules: default selection follows a changed or unavailable preferred
// endpoint (releasing the old handle immediately), explicit selection is only
// disturbed when its own mapping becomes invalid.
func (e *outputEngine) pollPreferred(now time.Time, ready bool) {
	id, ep, ok := e.io.preferred()
	first := !e.polled
	prevOK, prevEP := e.lastPrefOK, e.lastPrefEndpoint
	e.polled = true
	e.lastPoll = now
	e.prefID, e.prefEndpoint, e.prefOK = id, ep, ok
	e.lastPrefOK, e.lastPrefEndpoint = ok, ep

	if e.effectiveDefault() {
		changed := !first && (ok != prevOK || (ok && prevOK && ep != prevEP))
		if changed {
			// A new default (or its return) wakes a pending retry backoff.
			e.failures = 0
			e.retryAt = time.Time{}
		}
		wasOpen := e.dev != nil
		if wasOpen && (!ok || ep != e.openedEndpoint) {
			e.releaseDevice()
		}
		if !ok && (wasOpen || ready) {
			// Preferred endpoint unavailable: release and wait for it to return
			// rather than retrying an open that cannot succeed.
			e.startFailure(now, noticeOutputRetrying, false)
		}
		return
	}
	if _, valid := e.resolveExplicit(); !valid {
		e.fallbackToDefault(now)
	}
}

// failOutput handles a write failure or a stalled queue. When the explicit
// selection's mapping is already invalid it falls back to the default and
// announces that instead of a generic retry; otherwise it backs off.
func (e *outputEngine) failOutput(now time.Time) {
	explicitInvalid := false
	if !e.hasFallback && e.sel >= 0 {
		if _, ok := e.resolveExplicit(); !ok {
			explicitInvalid = true
		}
	}
	if e.dev != nil {
		e.releaseDevice()
	}
	if explicitInvalid {
		e.fallbackToDefault(now)
		return
	}
	e.startFailure(now, noticeOutputRetrying, true)
}

// open tries to open the effective selection. It only runs while audio is
// ready (the lazy-open rule is preserved), after the governor/backoff checks.
func (e *outputEngine) open(now time.Time, ready bool) bool {
	eff := e.sel
	if e.hasFallback {
		eff = -1
	}
	openedEP := ""
	if eff >= 0 {
		ep, valid := e.resolveExplicit()
		if !valid {
			e.fallbackToDefault(now)
			eff = -1
		} else {
			openedEP = ep
		}
	}
	if eff == -1 {
		if !e.prefOK {
			if ready {
				e.startFailure(now, noticeOutputRetrying, false)
			}
			return false
		}
		openedEP = e.prefEndpoint
	}
	d, err := e.io.open(eff)
	if err != nil {
		e.gov.reset()
		if eff >= 0 {
			if _, valid := e.resolveExplicit(); !valid {
				e.fallbackToDefault(now)
				return false
			}
		}
		e.startFailure(now, noticeOutputRetrying, true)
		return false
	}
	e.dev = d
	e.pos = 0
	e.openedEndpoint = openedEP
	e.lastProgress = now
	e.lastQueued = 0
	return true
}

// tick is one 8 ms mixer step. ready/primed come from audioMix.bufferState and
// desired from nativeCall.output; now is the tick timestamp. Tests call tick
// directly with synthetic times, so all timeouts and backoff are deterministic.
// step contains the real transition; tick wraps it only to publish the optional
// test-only telemetry snapshot after the transition. Production leaves the hook
// nil, so observe() is never called there.
func (e *outputEngine) tick(now time.Time, ready, primed bool, desired int32, retry int32) {
	e.step(now, ready, primed, desired, retry)
	if e.telemetry != nil {
		e.telemetry(e.observe(now, ready, primed))
	}
}

// observe builds the telemetry snapshot for one tick. It does not mutate engine
// state; the only call into the device is the read-only queued() flag poll the
// engine itself already performs.
func (e *outputEngine) observe(now time.Time, ready, primed bool) outputTickSnapshot {
	s := outputTickSnapshot{
		At:             now,
		Ready:          ready,
		Primed:         primed,
		WaitingPrime:   e.gov.waitingPrime,
		EmptyTicks:     e.gov.emptyTicks,
		PrimeTicks:     e.gov.primeTicks,
		DeviceOpen:     e.dev != nil,
		Selection:      e.sel,
		HasFallback:    e.hasFallback,
		FallbackFor:    e.fallbackFor,
		Failing:        e.failing,
		Failures:       e.failures,
		Waiting:        e.waitingNow,
		OpenedEndpoint: e.openedEndpoint,
		LastQueued:     e.lastQueued,
	}
	if e.dev != nil {
		s.Queued = e.dev.queued()
	}
	if !e.retryAt.IsZero() {
		if rem := e.retryAt.Sub(now); rem > 0 {
			s.RetryPending = true
			s.RetryRemaining = rem
		}
	}
	return s
}

// step is the real 8 ms mixer transition (see tick).
func (e *outputEngine) step(now time.Time, ready, primed bool, desired int32, retry int32) {
	if retry != e.lastRetry {
		e.lastRetry = retry
		e.forceRetry(ready)
	}
	if !e.selSet {
		e.sel = desired
		e.selSet = true
	}
	if desired != e.sel {
		e.selectionChanged(desired)
	}
	if !e.polled || now.Sub(e.lastPoll) >= audioPreferredPollInterval {
		e.pollPreferred(now, ready)
	}

	queued := 0
	if e.dev != nil {
		queued = e.dev.queued()
		if ready {
			if queued != e.lastQueued {
				e.lastQueued = queued
				e.lastProgress = now
			}
			// Watchdog: no queue progress for 1.5 s while audio is waiting to
			// be played (covers a driver stuck at 4 in-flight blocks and any
			// other permanent backlog). Normal playout drains far faster.
			if queued > 0 && now.Sub(e.lastProgress) >= audioOutputStallTimeout {
				e.failOutput(now)
				queued = 0
			}
		}
	}

	// Keep the existing 5 s idle release: only when there is no ready audio,
	// nothing queued and the last ready tick is older than 5 s.
	if e.dev != nil && !ready && queued == 0 && now.Sub(e.last) > audioDeviceIdle {
		e.releaseDevice()
		queued = 0
	}
	// Playback has been idle past the same 5 s window: a failure episode from
	// before the silence is stale. Forget it (and its pending retry) so the next
	// call opens cleanly instead of announcing a recovery the user stopped
	// waiting for. A new failure after audio returns is announced again.
	if !ready && !e.last.IsZero() && now.Sub(e.last) > audioDeviceIdle && e.failing {
		e.failing = false
		e.failures = 0
		e.retryAt = time.Time{}
		e.setWaiting(false)
	}

	if e.gov.update(ready, primed, queued) || !ready {
		return
	}
	if !e.retryAt.IsZero() && now.Before(e.retryAt) {
		return
	}
	e.last = now
	if e.dev == nil {
		if !e.open(now, ready) {
			return
		}
		queued = 0
	}

	queued = e.dev.queued()
	if queued >= waveMaxQueued || e.dev.slotBusy(e.pos) {
		return
	}
	var frame [audioOutFrameSamples]int16
	if e.takeFrame == nil || !e.takeFrame(&frame) {
		return
	}
	if !e.dev.submitFrame(e.pos, &frame) {
		e.failOutput(now)
		return
	}
	if e.publish != nil {
		e.publish(&frame, now)
	}
	e.pos = nextWaveBuffer(e.pos)
	e.lastQueued = queued + 1
	e.lastProgress = now
	// Backoff resets only when a frame is actually accepted, never on open():
	// an endpoint that opens but fails every write keeps escalating.
	e.failures = 0
	e.retryAt = time.Time{}
	// Recovery is only announced once a frame has actually been accepted by
	// the driver; opening the device alone is not proof that audio flows.
	if e.failing {
		e.failing = false
		e.announceSelection = false
		if e.hasFallback {
			// The explicit selection is still absent: report the active default
			// route rather than a recovery of the selected device.
			e.notice(noticeOutputDefaultActive)
		} else {
			e.notice(noticeOutputRecovered)
		}
		e.setWaiting(false)
	} else if e.announceSelection {
		// A user selection took effect without any failure; replace a stale
		// fallback/default hint with the active route.
		e.announceSelection = false
		e.notice(e.selectionNotice())
	}
}

// --- input engine ----------------------------------------------------------

// captureDevice is the slice of a waveIn session the recorder uses. *device
// implements it; tests substitute a fake.
type captureDevice interface {
	done(pos int) bool
	frame(pos int) []int16
	readd(pos int) bool
	release()
}

// captureIO is the WinMM surface of the input engine.
type captureIO interface {
	preferred() (deviceID int32, endpoint string, ok bool)
	endpoint(id int32) string
	open(id int32) (captureDevice, error)
}

type winmmInputIO struct{}

func (winmmInputIO) preferred() (int32, string, bool) { return winmmPreferred(true) }
func (winmmInputIO) endpoint(id int32) string         { return endpointForDevice(true, id) }
func (winmmInputIO) open(id int32) (captureDevice, error) {
	d, err := newDevice(true, id)
	if err != nil {
		return nil, err
	}
	return d, nil
}

type captureHooks struct {
	notice func(string)
	status func(ready, waiting bool)
	// observe, when non-nil, receives a read-only route snapshot after every
	// supervision step. Production leaves it nil; the native soak harness uses
	// it to count input route/fallback/backoff states.
	observe func(inputTickSnapshot)
}

// inputTickSnapshot is a read-only view of the input engine published after one
// supervision step when captureHooks.observe is set. Like outputTickSnapshot it
// is test-only: the shipped client never installs an observer.
type inputTickSnapshot struct {
	At                time.Time
	DeviceOpen        bool
	Selection         int32
	HasFallback       bool
	FallbackFor       int32
	Failing           bool
	Failures          int
	RetryPending      bool
	RetryRemaining    time.Duration
	Ready             bool
	Waiting           bool
	OpenedEndpoint    string
	PreferredID       int32
	PreferredEndpoint string
	PreferredOK       bool
	LastDoneAge       time.Duration
}

// inputEngine implements the rc.9 WinMM-only microphone route recovery. It
// runs inside record(), the only goroutine holding the waveIn handle, and
// rebuilds nothing itself: record() rebuilds the mic chain, echo canceller and
// encoder whenever supervise reports that a new device session was opened.
type inputEngine struct {
	ctx     context.Context
	io      captureIO
	monitor bool
	notice  func(string)
	status  func(ready, waiting bool)
	observe func(inputTickSnapshot)

	dev captureDevice
	pos int

	// Selection and fallback.
	sel            int32
	selSet         bool
	selEndpoint    string
	hasFallback    bool
	fallbackFor    int32
	openedEndpoint string
	// User selection confirmation, emitted with the first delivered block and
	// cleared by any failure notice. See outputEngine.announceSelection.
	announceSelection bool

	// Capture watchdog.
	lastDone time.Time

	// 500 ms read-only preferred query.
	lastPoll         time.Time
	polled           bool
	prefID           int32
	prefEndpoint     string
	prefOK           bool
	lastPrefOK       bool
	lastPrefEndpoint string

	// Failure episode and retry backoff.
	failures   int
	retryAt    time.Time
	failing    bool
	ready      bool
	waitingNow bool
	closed     bool
	lastRetry  int32
}

func newInputEngine(ctx context.Context, io captureIO, monitor bool, hooks captureHooks) *inputEngine {
	e := &inputEngine{
		ctx:     ctx,
		io:      io,
		monitor: monitor,
		notice:  hooks.notice,
		status:  hooks.status,
		observe: hooks.observe,
	}
	if e.notice == nil {
		e.notice = func(string) {}
	}
	// A new capture session starts out opening: the UI must not claim the mic
	// is live until the first block has actually been captured, but a normal
	// open is not a failure either. waiting is reserved for a failure episode
	// (or a missing preferred device); ready=false/waiting=false means the UI
	// should show "opening…" rather than "unavailable, waiting for a device…".
	// Publish the initial state explicitly because setStatus suppresses the
	// zero-value (not ready, not waiting) transition.
	if e.status != nil {
		e.status(false, false)
	}
	return e
}

func (e *inputEngine) setStatus(ready, waiting bool) {
	if e.ready == ready && e.waitingNow == waiting {
		return
	}
	e.ready = ready
	e.waitingNow = waiting
	if e.status != nil {
		e.status(ready, waiting)
	}
}

func (e *inputEngine) effectiveDefault() bool { return e.hasFallback || e.sel == -1 }

func (e *inputEngine) retryNotice() string {
	if e.monitor {
		return noticeMonitorRetrying
	}
	return noticeInputRetrying
}

func (e *inputEngine) recoverNotice() string {
	if e.monitor {
		return noticeMonitorRecovered
	}
	return noticeInputRecovered
}

func (e *inputEngine) selectionNotice() string {
	if e.effectiveDefault() {
		if e.monitor {
			return noticeMonitorDefaultSelected
		}
		return noticeInputDefaultSelected
	}
	if e.monitor {
		return noticeMonitorSelected
	}
	return noticeInputSelected
}

// forceRetry handles the settings-page "重试设备" action for the microphone (or
// ear monitor): clear fallback/failure/backoff, release the current device and
// let the normal supervise path resolve and open the current selection again.
// The remembered explicit endpoint is kept, so a different device which reused
// the old WinMM index is rejected instead of being captured by mistake. Success
// is confirmed after the first block.
func (e *inputEngine) forceRetry() {
	e.failures = 0
	e.retryAt = time.Time{}
	e.failing = false
	e.hasFallback = false
	e.fallbackFor = 0
	e.announceSelection = true
	if e.dev != nil {
		e.releaseDevice()
	}
	e.setStatus(false, false)
	e.lastPoll = time.Time{}
}

func (e *inputEngine) releaseDevice() {
	if e.dev != nil {
		e.dev.release()
		e.dev = nil
	}
	e.pos = 0
	e.openedEndpoint = ""
}

func (e *inputEngine) resolveExplicit() (string, bool) {
	ep := e.io.endpoint(e.sel)
	if ep == "" {
		return "", false
	}
	if e.selEndpoint == "" {
		e.selEndpoint = ep
		return ep, true
	}
	if ep != e.selEndpoint {
		return "", false
	}
	return ep, true
}

// beginFailure releases the current capture device, publishes the waiting
// status and emits the failure notice once per episode. backoff schedules the
// next open attempt; a missing preferred default has no timed backoff because
// polling the preferred endpoint is what wakes it.
func (e *inputEngine) beginFailure(now time.Time, backoff bool) {
	if e.dev != nil {
		e.releaseDevice()
	}
	if !e.failing {
		e.failing = true
		e.announceSelection = false
		e.notice(e.retryNotice())
	}
	// Publish the waiting state after the notice: a test or UI that observes
	// micWaiting must already be able to see the message explaining why.
	e.setStatus(false, true)
	if backoff {
		e.failures++
		e.retryAt = now.Add(audioRetryDelay(e.failures))
	}
}

// selectionChanged restarts the session immediately for a new user choice,
// preserving the "user wants the mic on" intent while the device is reopened.
func (e *inputEngine) selectionChanged(desired int32) {
	// Following a disappeared explicit microphone back to the default while the
	// fallback default is already capturing: adopt it in place, keeping the
	// current session/AEC/encoder instead of rebuilding the whole pipeline.
	if desired == -1 && e.hasFallback && e.dev != nil && !e.failing && e.openedEndpoint == e.prefEndpoint {
		e.sel = -1
		e.hasFallback = false
		e.fallbackFor = 0
		e.selEndpoint = ""
		e.failures = 0
		e.retryAt = time.Time{}
		e.announceSelection = true
		e.lastPoll = time.Time{}
		return
	}
	e.sel = desired
	if e.hasFallback && e.fallbackFor != desired {
		e.hasFallback = false
	}
	e.selEndpoint = ""
	e.failures = 0
	e.retryAt = time.Time{}
	e.failing = false
	e.announceSelection = true
	if e.dev != nil {
		e.releaseDevice()
	}
	// Reopening for a new user choice is a transition, not a failure; this also
	// clears a stale waiting flag when the engine was idle in fallback/backoff.
	e.setStatus(false, false)
	e.lastPoll = time.Time{}
}

// fallbackToDefault switches an invalid explicit microphone to the system
// default and announces it once. The user's selection value is kept; the
// engine does not automatically jump back (avoids flapping).
func (e *inputEngine) fallbackToDefault(now time.Time) {
	if e.hasFallback && e.fallbackFor == e.sel {
		return
	}
	e.hasFallback = true
	e.fallbackFor = e.sel
	// Keep selEndpoint as the remembered identity of the selected microphone so
	// a retry can never open a different device that reused the old index.
	e.failures = 0
	e.retryAt = time.Time{}
	e.announceSelection = false
	if e.dev != nil {
		e.releaseDevice()
	}
	e.failing = true
	e.notice(noticeInputFallback)
	e.setStatus(false, true)
}

// failCapture handles a missing WHDR_DONE or a failed waveInAddBuffer. It never
// ends the capture intent: the old handle is released and a reopen is scheduled
// with the bounded backoff. An invalid explicit mapping falls back to default.
func (e *inputEngine) failCapture(now time.Time) {
	if !e.hasFallback && e.sel >= 0 {
		if _, valid := e.resolveExplicit(); !valid {
			e.fallbackToDefault(now)
			return
		}
	}
	e.beginFailure(now, true)
}

// poll refreshes the read-only preferred endpoint and applies the routing
// rules: default selection follows a changed or unavailable preferred endpoint;
// explicit selection only reacts to its own mapping becoming invalid.
func (e *inputEngine) poll(now time.Time) {
	id, ep, ok := e.io.preferred()
	first := !e.polled
	prevOK, prevEP := e.lastPrefOK, e.lastPrefEndpoint
	e.polled = true
	e.lastPoll = now
	e.prefID, e.prefEndpoint, e.prefOK = id, ep, ok
	e.lastPrefOK, e.lastPrefEndpoint = ok, ep

	if e.effectiveDefault() {
		changed := !first && (ok != prevOK || (ok && prevOK && ep != prevEP))
		if changed {
			e.failures = 0
			e.retryAt = time.Time{}
		}
		if e.dev != nil && (!ok || ep != e.openedEndpoint) {
			e.releaseDevice()
			// A normal default-device follow is not a failure episode.
			e.setStatus(false, false)
		}
		if !ok {
			e.beginFailure(now, false)
		}
		return
	}
	if _, valid := e.resolveExplicit(); !valid {
		e.fallbackToDefault(now)
	}
}

// open tries to start a capture session. A new session always starts at ring
// index 0 and is reported as "opened" so record rebuilds its DSP/codec state.
func (e *inputEngine) open(now time.Time) bool {
	if e.closed || (e.ctx != nil && e.ctx.Err() != nil) {
		return false
	}
	eff := e.sel
	if e.hasFallback {
		eff = -1
	}
	wantEP := ""
	if eff >= 0 {
		ep, valid := e.resolveExplicit()
		if !valid {
			e.fallbackToDefault(now)
			eff = -1
		} else {
			wantEP = ep
		}
	}
	if eff == -1 {
		if !e.prefOK {
			if !e.failing {
				e.beginFailure(now, false)
			}
			return false
		}
		wantEP = e.prefEndpoint
	}
	d, err := e.io.open(eff)
	if e.ctx != nil && e.ctx.Err() != nil {
		if d != nil {
			d.release()
		}
		return false
	}
	if err != nil {
		if d != nil {
			d.release()
		}
		if eff >= 0 {
			if _, valid := e.resolveExplicit(); !valid {
				e.fallbackToDefault(now)
				return false
			}
		}
		e.beginFailure(now, true)
		return false
	}
	e.dev = d
	e.pos = 0
	e.openedEndpoint = wantEP
	e.lastDone = now
	// The device is open but capture is not confirmed until the first block;
	// report "opening…" (ready=false, waiting=false), not "unavailable".
	e.setStatus(false, false)
	return true
}

// markReady marks the session as actually capturing after the first completed
// block and announces recovery once.
func (e *inputEngine) markReady(now time.Time) {
	wasFailing := e.failing
	e.failing = false
	e.failures = 0
	e.retryAt = time.Time{}
	if wasFailing {
		if e.hasFallback {
			if e.monitor {
				e.notice(noticeMonitorDefaultActive)
			} else {
				e.notice(noticeInputDefaultActive)
			}
		} else {
			e.notice(e.recoverNotice())
		}
	} else if e.announceSelection {
		// The user's new choice took effect without a failure; confirm the
		// active route so a stale default/fallback hint is replaced.
		e.notice(e.selectionNotice())
	}
	e.announceSelection = false
	// Ready is published last so observing micReady implies the notice (or the
	// default-route message) for this transition has already been emitted.
	e.setStatus(true, false)
}

// supervise advances device supervision (selection, preferred polling, the
// missing-WHDR_DONE watchdog and reopen/backoff). It reports whether a new
// capture session was opened, in which case record() rebuilds micChain,
// echoProcessor and the Opus encoder and resets its per-session state. step is
// the real transition; the optional telemetry snapshot is only built when a
// test installed captureHooks.observe.
func (e *inputEngine) supervise(now time.Time, desired int32, retry int32) bool {
	opened := e.step(now, desired, retry)
	if e.observe != nil {
		e.observe(e.observeState(now))
	}
	return opened
}

// observeState builds the telemetry snapshot for one supervision step. It is
// read-only and never calls into the capture device.
func (e *inputEngine) observeState(now time.Time) inputTickSnapshot {
	s := inputTickSnapshot{
		At:                now,
		DeviceOpen:        e.dev != nil,
		Selection:         e.sel,
		HasFallback:       e.hasFallback,
		FallbackFor:       e.fallbackFor,
		Failing:           e.failing,
		Failures:          e.failures,
		Ready:             e.ready,
		Waiting:           e.waitingNow,
		OpenedEndpoint:    e.openedEndpoint,
		PreferredID:       e.prefID,
		PreferredEndpoint: e.prefEndpoint,
		PreferredOK:       e.prefOK,
	}
	if !e.retryAt.IsZero() {
		if rem := e.retryAt.Sub(now); rem > 0 {
			s.RetryPending = true
			s.RetryRemaining = rem
		}
	}
	if e.dev != nil && !e.lastDone.IsZero() {
		s.LastDoneAge = now.Sub(e.lastDone)
	}
	return s
}

// step is the real supervision transition (see supervise).
func (e *inputEngine) step(now time.Time, desired int32, retry int32) bool {
	if e.closed || (e.ctx != nil && e.ctx.Err() != nil) {
		return false
	}
	if retry != e.lastRetry {
		e.lastRetry = retry
		e.forceRetry()
	}
	if !e.selSet {
		e.sel = desired
		e.selSet = true
	}
	if desired != e.sel {
		e.selectionChanged(desired)
	}
	if !e.polled || now.Sub(e.lastPoll) >= audioPreferredPollInterval {
		e.poll(now)
	}
	// Watchdog: the 8 x 20 ms capture ring must complete a block far more
	// often than 1.2 s. Missing DONE means the driver/endpoint stopped even
	// though the handle is still open (USB unplug, Bluetooth drop).
	if e.dev != nil && now.Sub(e.lastDone) > audioInputDoneTimeout {
		e.failCapture(now)
	}
	if e.dev == nil && (e.retryAt.IsZero() || !now.Before(e.retryAt)) {
		if e.open(now) {
			return true
		}
	}
	return false
}

// read copies one completed capture block into dst and re-arms its buffer.
// A failed waveInAddBuffer is treated as a device failure (released + retried
// with backoff) rather than as the end of the microphone session.
func (e *inputEngine) read(now time.Time, dst []int16) ([]int16, bool) {
	if e.closed || e.dev == nil || (e.ctx != nil && e.ctx.Err() != nil) {
		return nil, false
	}
	if !e.dev.done(e.pos) {
		return nil, false
	}
	n := copy(dst, e.dev.frame(e.pos))
	if !e.dev.readd(e.pos) {
		e.failCapture(now)
		return nil, false
	}
	e.pos = nextWaveBuffer(e.pos)
	e.lastDone = now
	if n == 0 {
		return nil, false
	}
	e.markReady(now)
	return dst[:n], true
}

func (e *inputEngine) close() {
	if e.closed {
		return
	}
	e.closed = true
	e.releaseDevice()
}

// --- device list refresh (rc.11) -------------------------------------------

// audioDeviceListRefreshInterval controls how often the main loop re-enumerates
// WinMM devices for the settings-page lists. It is deliberately slower than the
// 500 ms route-recovery poll: the list is for presentation/selection only and
// must not add endpoint queries to every mixer tick. Device list changes are
// therefore visible within about 2 s.
const audioDeviceListRefreshInterval = 2 * time.Second

// deviceSnapshot is the device list sent to the UI. inputs/outputs keep the
// historical ["系统默认设备", concrete names...] shape. inputKeys/outputKeys
// run in parallel: key 0 is "" for the system default, each concrete device is
// "ep:<Core Audio endpoint>" when resolvable or "idx:<WinMM index>" otherwise.
// Stable keys let the UI preserve an explicit selection across hotplug index
// changes and detect that a selected device disappeared.
type deviceSnapshot struct {
	inputs, outputs       []string
	inputKeys, outputKeys []string
}

// deviceKeys builds the stable identity list for a names slice returned by
// waveNames. It is read-only: no device is opened and no default is changed.
func deviceKeys(input bool, names []string) []string {
	keys := make([]string, len(names))
	for i := 1; i < len(names); i++ {
		if ep := endpointForDevice(input, int32(i-1)); ep != "" {
			keys[i] = "ep:" + ep
		} else {
			keys[i] = fmt.Sprintf("idx:%d", i-1)
		}
	}
	return keys
}

// currentDeviceSnapshot enumerates both directions once. It must be called from
// the main goroutine (or a test), never from the audio handle-owning goroutines.
func currentDeviceSnapshot() deviceSnapshot {
	inputs := waveNames(true)
	outputs := waveNames(false)
	return deviceSnapshot{
		inputs:     inputs,
		outputs:    outputs,
		inputKeys:  deviceKeys(true, inputs),
		outputKeys: deviceKeys(false, outputs),
	}
}

// event is the wire representation. inputKeys/outputKeys are optional additions:
// old UIs ignore them; new UIs use them to preserve selection and to fix the
// duplicate-append/reset bug when a refresh arrives (H6).
func (s deviceSnapshot) event() M {
	return M{
		"t":          "devices",
		"inputs":     s.inputs,
		"outputs":    s.outputs,
		"inputKeys":  s.inputKeys,
		"outputKeys": s.outputKeys,
	}
}

// same reports whether a fresh snapshot carries exactly the same names and
// stable keys, so the main loop emits a devices event only on a real change.
func (s deviceSnapshot) same(o deviceSnapshot) bool {
	if len(s.inputs) != len(o.inputs) || len(s.outputs) != len(o.outputs) ||
		len(s.inputKeys) != len(o.inputKeys) || len(s.outputKeys) != len(o.outputKeys) {
		return false
	}
	for i := range s.inputs {
		if s.inputs[i] != o.inputs[i] {
			return false
		}
	}
	for i := range s.outputs {
		if s.outputs[i] != o.outputs[i] {
			return false
		}
	}
	for i := range s.inputKeys {
		if s.inputKeys[i] != o.inputKeys[i] {
			return false
		}
	}
	for i := range s.outputKeys {
		if s.outputKeys[i] != o.outputKeys[i] {
			return false
		}
	}
	return true
}
