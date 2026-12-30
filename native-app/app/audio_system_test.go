//go:build windows && soundnative

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
	"unsafe"

	"github.com/pion/webrtc/v4"
)

// opusGetBitrateRequest is OPUS_GET_BITRATE_REQUEST from opus_defines.h.
const opusGetBitrateRequest = 4003

// TestSystemSoundRetryPolicy pins the documented backoff (3 s, 10 s, 30 s; three
// retries) and the user-visible Chinese notices without touching a helper.
func TestSystemSoundRetryPolicy(t *testing.T) {
	want := []time.Duration{3 * time.Second, 10 * time.Second, 30 * time.Second}
	if !reflect.DeepEqual(systemSoundRetryDelays[:], want) {
		t.Fatalf("systemSoundRetryDelays = %v, want %v", systemSoundRetryDelays[:], want)
	}
	if len(systemSoundRetryDelays) != 3 {
		t.Fatalf("retry count = %d, want 3", len(systemSoundRetryDelays))
	}
	wantNotices := []string{
		"系统共享声音中断，3 秒后重试 (1/3)…",
		"系统共享声音中断，10 秒后重试 (2/3)…",
		"系统共享声音中断，30 秒后重试 (3/3)…",
	}
	for i, d := range want {
		if got := systemSoundRetryNotice(d, i+1, len(want)); got != wantNotices[i] {
			t.Errorf("retry notice %d = %q, want %q", i+1, got, wantNotices[i])
		}
	}
	final := systemSoundFinalNotice(errors.New("设备已断开"))
	for _, part := range []string{"系统共享声音暂不可用：设备已断开", "已自动重试 3 次", "重新共享或重新勾选系统声音后可再试"} {
		if !strings.Contains(final, part) {
			t.Errorf("final notice %q is missing %q", final, part)
		}
	}
}

// TestSystemSoundLoopBackoffAndExhaustion drives a helper that never becomes
// healthy. It must be started once initially plus three retries, waiting
// 3 s -> 10 s -> 30 s, and only then surface the last error as final.
func TestSystemSoundLoopBackoffAndExhaustion(t *testing.T) {
	sentinel := errors.New("设备已断开")
	var attempts int
	var waits []time.Duration
	var notices []string
	err, cancelled := runSystemSoundLoop(context.Background(), systemSoundLoop{
		capture: func(context.Context, func()) error {
			attempts++
			return fmt.Errorf("attempt %d: %w", attempts, sentinel)
		},
		notice: func(msg string) { notices = append(notices, msg) },
		wait: func(_ context.Context, d time.Duration) bool {
			waits = append(waits, d)
			return true
		},
	})
	if cancelled {
		t.Fatal("exhausted retries reported cancellation")
	}
	if attempts != 4 {
		t.Fatalf("helper starts = %d, want 4 (initial + 3 retries)", attempts)
	}
	if want := []time.Duration{3 * time.Second, 10 * time.Second, 30 * time.Second}; !reflect.DeepEqual(waits, want) {
		t.Fatalf("backoff waits = %v, want %v", waits, want)
	}
	wantNotices := []string{
		"系统共享声音中断，3 秒后重试 (1/3)…",
		"系统共享声音中断，10 秒后重试 (2/3)…",
		"系统共享声音中断，30 秒后重试 (3/3)…",
	}
	if !reflect.DeepEqual(notices, wantNotices) {
		t.Fatalf("notices = %q, want %q", notices, wantNotices)
	}
	if err == nil || !errors.Is(err, sentinel) || err.Error() != "attempt 4: 设备已断开" {
		t.Fatalf("final error = %v, want the error from the last attempt", err)
	}
}

// TestSystemSoundLoopHealthyAttemptAndCleanStop covers a capture that produced
// audio and then ended because its context was cancelled (the real helper's
// clean-shutdown path): no retry and no error notice.
func TestSystemSoundLoopHealthyAttemptAndCleanStop(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var attempts, waits, notices int
	err, cancelled := runSystemSoundLoop(ctx, systemSoundLoop{
		capture: func(c context.Context, ready func()) error {
			attempts++
			ready()
			cancel()
			return nil
		},
		notice: func(string) { notices++ },
		wait: func(context.Context, time.Duration) bool {
			waits++
			return true
		},
	})
	if err != nil || !cancelled {
		t.Fatalf("result = (%v, %v), want (nil, true)", err, cancelled)
	}
	if attempts != 1 || waits != 0 || notices != 0 {
		t.Fatalf("attempts=%d waits=%d notices=%d, want 1/0/0", attempts, waits, notices)
	}
}

// TestSystemSoundLoopCancelDuringRetryWait cancels while the first 3 s backoff
// is pending. The injected wait returns false immediately, so the supervisor
// must not start another helper, must not emit further notices and must not
// report a terminal error.
func TestSystemSoundLoopCancelDuringRetryWait(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var attempts, waits, notices int
	err, cancelled := runSystemSoundLoop(ctx, systemSoundLoop{
		capture: func(context.Context, func()) error {
			attempts++
			return errors.New("中断")
		},
		notice: func(string) { notices++ },
		wait: func(_ context.Context, d time.Duration) bool {
			waits++
			if d != 3*time.Second {
				t.Errorf("first backoff = %v, want 3s", d)
			}
			cancel()
			return false
		},
	})
	if !cancelled || err != nil {
		t.Fatalf("result = (%v, %v), want (nil, true)", err, cancelled)
	}
	if attempts != 1 || waits != 1 || notices != 1 {
		t.Fatalf("attempts=%d waits=%d notices=%d, want 1/1/1", attempts, waits, notices)
	}
}

// TestSystemSoundLoopCancelDuringCapture cancels while a helper is running. The
// supervisor must exit promptly without retrying; the helper's own cancellation
// path is what waits for LoopbackCapture.exe to exit.
func TestSystemSoundLoopCancelDuringCapture(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started := make(chan struct{})
	done := make(chan struct{})
	var err error
	var cancelled bool
	go func() {
		defer close(done)
		err, cancelled = runSystemSoundLoop(ctx, systemSoundLoop{
			capture: func(c context.Context, ready func()) error {
				close(started)
				<-c.Done()
				return nil // matches captureSystemSound after cancellation
			},
			notice: func(string) { t.Error("cancelled capture must not emit a retry notice") },
			wait: func(context.Context, time.Duration) bool {
				t.Error("cancelled capture must not wait for a retry")
				return false
			},
		})
	}()
	<-started
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("cancellation did not end the supervisor promptly")
	}
	if err != nil || !cancelled {
		t.Fatalf("result = (%v, %v), want (nil, true)", err, cancelled)
	}
}

// TestWaitSystemSoundCancelIsImmediate proves a pending long backoff wakes on
// cancellation instead of waiting out the 30 s delay. It uses a real timer but
// cancels after 20 ms, so the test itself never sleeps for the backoff.
func TestWaitSystemSoundCancelIsImmediate(t *testing.T) {
	// Already-cancelled context returns before starting any timer.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if waitSystemSound(ctx, 30*time.Second) {
		t.Fatal("pre-cancelled wait reported that the full delay elapsed")
	}
	// Cancellation during a 30 s wait returns promptly.
	ctx, cancel = context.WithCancel(context.Background())
	defer cancel()
	done := make(chan bool, 1)
	go func() { done <- waitSystemSound(ctx, 30*time.Second) }()
	time.Sleep(20 * time.Millisecond)
	cancel()
	select {
	case ok := <-done:
		if ok {
			t.Fatal("cancelled wait reported that the full delay elapsed")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("waitSystemSound did not stop when its context was cancelled")
	}
}

// TestSystemSoundLoopRecoveryResetsBackoff covers "failure then success, then
// failure again": two failed starts back off 3 s then 10 s; the third attempt
// becomes healthy (first frame published), so its later death must restart the
// budget at 3 s instead of continuing to 30 s. Recovery notices are emitted for
// retries that start producing audio, and the final healthy attempt stops
// cleanly without an error.
func TestSystemSoundLoopRecoveryResetsBackoff(t *testing.T) {
	stop := errors.New("helper stopped")
	var attempts int
	var waits []time.Duration
	var notices []string
	err, cancelled := runSystemSoundLoop(context.Background(), systemSoundLoop{
		capture: func(_ context.Context, ready func()) error {
			attempts++
			switch attempts {
			case 1, 2:
				return stop // never produced audio
			case 3:
				ready()     // produced the first frame...
				return stop // ...then the helper died later
			default:
				ready()
				return nil // healthy and then a clean stop
			}
		},
		notice: func(msg string) { notices = append(notices, msg) },
		wait: func(_ context.Context, d time.Duration) bool {
			waits = append(waits, d)
			return true
		},
	})
	if err != nil || cancelled {
		t.Fatalf("result = (%v, %v), want (nil, false)", err, cancelled)
	}
	if attempts != 4 {
		t.Fatalf("helper starts = %d, want 4", attempts)
	}
	if want := []time.Duration{3 * time.Second, 10 * time.Second, 3 * time.Second}; !reflect.DeepEqual(waits, want) {
		t.Fatalf("backoff waits = %v, want %v (recovery must reset the budget to 3s)", waits, want)
	}
	wantNotices := []string{
		"系统共享声音中断，3 秒后重试 (1/3)…",
		"系统共享声音中断，10 秒后重试 (2/3)…",
		"系统共享声音已恢复",
		"系统共享声音中断，3 秒后重试 (1/3)…",
		"系统共享声音已恢复",
	}
	if !reflect.DeepEqual(notices, wantNotices) {
		t.Fatalf("notices = %q, want %q", notices, wantNotices)
	}
}

// TestFinishSystemSound covers the main-loop epilogue: only a current session
// whose retries were exhausted marks soundWarned and emits the final error.
// Cancellation, a stale session or a non-sharing state must not lock out future
// attempts; a clean stop must clear the session without warning.
func TestFinishSystemSound(t *testing.T) {
	t.Run("exhausted retries warn once and clear the session", func(t *testing.T) {
		run := &systemSoundRun{cancel: func() {}}
		l := &link{}
		n := &nativeCall{media: l, sharing: true, sound: true, sysSound: run}
		n.finishSystemSound(run, l, errors.New("设备已断开"), false)
		if !n.soundWarned {
			t.Fatal("soundWarned = false, want true after retries are exhausted")
		}
		if n.sysSound != nil {
			t.Fatal("sysSound is still set after the final failure")
		}
		// A second epilogue for the same exhausted session must be harmless.
		n.finishSystemSound(run, l, errors.New("设备已断开"), false)
		if !n.soundWarned || n.sysSound != nil {
			t.Fatal("repeated epilogue changed final-failure state")
		}
	})
	t.Run("cancelled session does not warn", func(t *testing.T) {
		run := &systemSoundRun{cancel: func() {}}
		l := &link{}
		n := &nativeCall{media: l, sharing: true, sound: true, sysSound: run}
		n.finishSystemSound(run, l, errors.New("helper exited"), true)
		if n.soundWarned {
			t.Fatal("soundWarned = true for a cancelled session")
		}
		if n.sysSound != nil {
			t.Fatal("sysSound is still set after cancellation")
		}
	})
	t.Run("stale session cannot clear a newer run", func(t *testing.T) {
		oldRun := &systemSoundRun{cancel: func() {}}
		newRun := &systemSoundRun{cancel: func() {}}
		l := &link{}
		n := &nativeCall{media: l, sharing: true, sound: true, sysSound: newRun}
		n.finishSystemSound(oldRun, l, errors.New("old helper exited"), false)
		if n.sysSound != newRun {
			t.Fatal("stale session cleared the newer system-sound run")
		}
		if n.soundWarned {
			t.Fatal("stale session set soundWarned")
		}
	})
	t.Run("failure after sharing stopped does not warn", func(t *testing.T) {
		run := &systemSoundRun{cancel: func() {}}
		l := &link{}
		n := &nativeCall{media: l, sharing: false, sound: true, sysSound: run}
		n.finishSystemSound(run, l, errors.New("设备已断开"), false)
		if n.soundWarned {
			t.Fatal("soundWarned = true although screen sharing already stopped")
		}
		if n.sysSound != nil {
			t.Fatal("sysSound is still set after the epilogue")
		}
	})
	t.Run("clean stop clears without warning", func(t *testing.T) {
		run := &systemSoundRun{cancel: func() {}}
		l := &link{}
		n := &nativeCall{media: l, sharing: true, sound: true, sysSound: run}
		n.finishSystemSound(run, l, nil, false)
		if n.soundWarned {
			t.Fatal("soundWarned = true for a clean stop")
		}
		if n.sysSound != nil {
			t.Fatal("sysSound is still set after a clean stop")
		}
	})
}

// TestNativeGainAndMemberVolumeClamp covers the settings path in the native
// client: microphone pre-gain accepts 0–400%, while member playback volume stays
// at 0–200% and must not inherit the wider microphone range.
func TestNativeGainAndMemberVolumeClamp(t *testing.T) {
	n := &nativeCall{}
	for _, tc := range []struct {
		in   int
		want int32
	}{{-20, 0}, {0, 0}, {100, 100}, {250, 250}, {400, 400}, {999, 400}} {
		n.handle(op{T: "settings", Volume: tc.in})
		if got := n.gain.Load(); got != tc.want {
			t.Errorf("settings volume=%d: gain=%d, want %d", tc.in, got, tc.want)
		}
	}
	for _, tc := range []struct {
		in   int
		want int
	}{{-20, 0}, {0, 0}, {100, 100}, {200, 200}, {999, 200}} {
		n.handle(op{T: "volume", ID: "peer", Volume: tc.in})
		if got := n.peerVolume["peer"]; got != tc.want {
			t.Errorf("member volume=%d: stored=%d, want %d", tc.in, got, tc.want)
		}
	}
}

// TestNativeSettingsAGC pins the rc.10 experimental AGC setting path: it is off
// by default, follows the settings message both ways, and does not disturb the
// existing gain/gate/hold values carried by the same message.
func TestNativeSettingsAGC(t *testing.T) {
	n := &nativeCall{}
	if n.agc.Load() {
		t.Fatalf("AGC is enabled before any settings message, want default off")
	}
	n.handle(op{T: "settings", Volume: 180, Gate: -42, Value: true, AGC: true})
	if !n.agc.Load() {
		t.Fatalf("settings AGC=true was not stored")
	}
	if n.gain.Load() != 180 || n.threshold.Load() != -42 || !n.hold {
		t.Fatalf("settings with AGC changed other fields: gain=%d gate=%d hold=%v",
			n.gain.Load(), n.threshold.Load(), n.hold)
	}
	n.handle(op{T: "settings", Volume: 100, Gate: -48, AGC: false})
	if n.agc.Load() {
		t.Fatalf("settings AGC=false did not clear the option")
	}
	if n.gain.Load() != 100 || n.threshold.Load() != -48 || n.hold {
		t.Fatalf("settings with AGC=false changed other fields: gain=%d gate=%d hold=%v",
			n.gain.Load(), n.threshold.Load(), n.hold)
	}
}

// TestNativeRetryRouteCommand pins the rc.12 settings-page retry action: one
// command increments the input and output retry generations so both engines
// clear their fallback/backoff and retry the current selection. No other
// setting is changed by this message.
func TestNativeRetryRouteCommand(t *testing.T) {
	n := &nativeCall{}
	n.gain.Store(150)
	n.threshold.Store(-40)
	n.agc.Store(true)
	n.handle(op{T: "retryRoute"})
	if n.inputRetry.Load() != 1 || n.outputRetry.Load() != 1 {
		t.Fatalf("retry generations after one command = input %d output %d, want 1/1",
			n.inputRetry.Load(), n.outputRetry.Load())
	}
	n.handle(op{T: "retryRoute"})
	if n.inputRetry.Load() != 2 || n.outputRetry.Load() != 2 {
		t.Fatalf("retry generations after two commands = input %d output %d, want 2/2",
			n.inputRetry.Load(), n.outputRetry.Load())
	}
	if n.gain.Load() != 150 || n.threshold.Load() != -40 || !n.agc.Load() {
		t.Fatalf("retry command changed settings: gain=%d gate=%d agc=%v",
			n.gain.Load(), n.threshold.Load(), n.agc.Load())
	}
}

// TestNativeControlJSONDecoding covers the exact lowercase JSON written by
// SoundIsle.cs (settings with agc, and retryRoute) through encoding/json and the
// real op/handle path. It closes the gap between Go struct tests and the C#
// wire format without starting the UI.
func TestNativeControlJSONDecoding(t *testing.T) {
	var settings op
	if err := json.Unmarshal([]byte(`{"t":"settings","volume":250,"gate":-35,"input":2,"output":-1,"agc":true,"value":true}`), &settings); err != nil {
		t.Fatalf("decode settings JSON: %v", err)
	}
	if settings.T != "settings" || settings.Volume != 250 || settings.Gate != -35 ||
		settings.Input != 2 || settings.Output != -1 || !settings.AGC || !settings.Value {
		t.Fatalf("decoded settings = %+v", settings)
	}
	n := &nativeCall{}
	n.handle(settings)
	if n.gain.Load() != 250 || n.threshold.Load() != -35 || n.input.Load() != 2 ||
		n.output.Load() != -1 || !n.hold || !n.agc.Load() {
		t.Fatalf("settings after JSON decode: gain=%d gate=%d input=%d output=%d hold=%v agc=%v",
			n.gain.Load(), n.threshold.Load(), n.input.Load(), n.output.Load(), n.hold, n.agc.Load())
	}

	var retry op
	if err := json.Unmarshal([]byte(`{"t":"retryRoute"}`), &retry); err != nil {
		t.Fatalf("decode retryRoute JSON: %v", err)
	}
	if retry.T != "retryRoute" {
		t.Fatalf("decoded retry T = %q, want retryRoute", retry.T)
	}
	n.handle(retry)
	if n.inputRetry.Load() != 1 || n.outputRetry.Load() != 1 {
		t.Fatalf("retry generations after JSON retryRoute = %d/%d, want 1/1",
			n.inputRetry.Load(), n.outputRetry.Load())
	}
}

// TestSystemSoundOpusBitrate asks the real bundled libopus encoder for its
// configured bitrate: shared system sound must be 96 kbps while the voice
// encoder stays at 32 kbps. It creates encoders only; no helper process or
// audio device is touched.
func TestSystemSoundOpusBitrate(t *testing.T) {
	rt, err := filepath.Abs(filepath.Join("..", "native", "runtime"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(rt, "libopus.dll")); err != nil {
		t.Skip("libopus.dll not present in native/runtime")
	}
	oldHome := homeDir
	homeDir = rt
	defer func() { homeDir = oldHome }()
	if !audioLibrary() {
		t.Skip("libopus.dll could not be loaded")
	}
	bitrate := func(t *testing.T, name string, enc uintptr) int32 {
		t.Helper()
		if enc == 0 {
			t.Fatalf("%s returned 0", name)
		}
		defer oFree.Call(enc)
		var got int32
		if code, _, _ := oCtl.Call(enc, opusGetBitrateRequest, uintptr(unsafe.Pointer(&got))); code != 0 {
			t.Fatalf("%s: opus_encoder_ctl(GET_BITRATE) returned %d", name, int32(code))
		}
		return got
	}
	if got := bitrate(t, "encodeSystemSound", encodeSystemSound()); got != systemAudioOpusBitrate {
		t.Errorf("system sound Opus bitrate = %d, want %d", got, systemAudioOpusBitrate)
	}
	if got := bitrate(t, "encodeVoice", encodeVoice()); got != 32000 {
		t.Errorf("voice Opus bitrate = %d, want 32000", got)
	}
}

// TestSystemSoundWarnedResetOnReShare covers the recovery path after retries are
// exhausted: starting a new share clears soundWarned and re-enables the
// preference, so the next viewer can trigger a fresh retry session. Merely
// starting the share does not spawn a helper before viewers arrive.
func TestSystemSoundWarnedResetOnReShare(t *testing.T) {
	n := &nativeCall{media: &link{}, systemSoundOK: true}
	run := &systemSoundRun{cancel: func() {}}
	n.sysSound = run
	n.sharing = true
	n.sound = true
	n.finishSystemSound(run, n.media, errors.New("设备已断开"), false)
	if !n.soundWarned {
		t.Fatal("precondition: final failure did not set soundWarned")
	}
	if n.sysSound != nil {
		t.Fatal("precondition: final failure did not clear sysSound")
	}
	// The user stops sharing (the C# button posts share while sharing)...
	n.handle(op{T: "share"})
	if n.sharing {
		t.Fatal("precondition: share did not stop an active share")
	}
	// ...and shares again with system sound checked.
	n.handle(op{T: "share", Quality: "720", Source: "screen", Sound: true})
	if n.soundWarned {
		t.Fatal("soundWarned was not reset by starting a new share")
	}
	if !n.sharing || !n.sound {
		t.Fatalf("share state: sharing=%v sound=%v, want true/true", n.sharing, n.sound)
	}
	if n.sysSound != nil {
		t.Fatal("share alone must not start system audio before viewers are present")
	}
}

// TestSystemSoundUnsupportedKeepsPreferenceOff covers the Win10/no
// process-loopback branch: the shared-sound preference must remain off and no
// default-device loopback capture may be armed; screen sharing still starts.
func TestSystemSoundUnsupportedKeepsPreferenceOff(t *testing.T) {
	n := &nativeCall{media: &link{}, systemSoundOK: false}
	n.handle(op{T: "share", Quality: "720", Source: "screen", Sound: true})
	if !n.sharing {
		t.Fatal("screen sharing should still start without system-audio support")
	}
	if n.sound {
		t.Fatal("system sound preference enabled on an unsupported system")
	}
	if n.soundWarned {
		t.Fatal("unsupported system sound must not be treated as a retry failure")
	}
	if n.sysSound != nil {
		t.Fatal("system sound session started on an unsupported system")
	}
}

// TestSystemAudioCaptureLoopLive exercises the real helper spawn, fixed-size
// 20 ms frame reader, Opus encoder and clean cancellation path. It does not
// prove WebRTC delivery or audible content; those need a two-account call.
func TestSystemAudioCaptureLoopLive(t *testing.T) {
	if os.Getenv("SOUNDISLE_AUDIO_LIVE") != "1" {
		t.Skip("set SOUNDISLE_AUDIO_LIVE=1 to spawn the loopback helper")
	}
	rt, err := filepath.Abs(filepath.Join("..", "native", "runtime"))
	if err != nil {
		t.Fatal(err)
	}
	oldHome := homeDir
	homeDir = rt
	defer func() { homeDir = oldHome }()

	track, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{
		MimeType:  webrtc.MimeTypeOpus,
		ClockRate: 48000,
		Channels:  2,
	}, "sound", "voice")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 800*time.Millisecond)
	defer cancel()
	start := time.Now()
	err = (&nativeCall{}).captureSystemSound(ctx, &link{sound: track}, nil)
	if err != nil {
		t.Fatalf("captureSystemSound: %v", err)
	}
	if elapsed := time.Since(start); elapsed < 450*time.Millisecond {
		t.Fatalf("helper ended too early (%v); expected it to stay active until cancellation", elapsed)
	}
}
