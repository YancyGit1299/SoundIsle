//go:build windows && soundnative

package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"
	"unsafe"
)

const (
	systemAudioFrameMS     = 20
	systemAudioSampleRate  = 48000
	systemAudioSamples     = systemAudioSampleRate * systemAudioFrameMS / 1000
	systemAudioFrameBytes  = systemAudioSamples * 2
	systemAudioOpusBitrate = 96000
)

// systemSoundRetryDelays is the backoff before each automatic restart of the
// system-audio helper: up to three retries, waiting 3 s, 10 s and 30 s. Each
// retry spawns a fresh LoopbackCapture.exe; process loopback is not tied to a
// specific physical/default audio endpoint, so a restart re-initialises the
// capture session rather than "re-detecting the default output device".
// Screen sharing keeps running throughout.
var systemSoundRetryDelays = [...]time.Duration{3 * time.Second, 10 * time.Second, 30 * time.Second}

// systemSoundRun identifies one supervised system-sound session (a helper plus
// its automatic restart loop) so a late exit can never clear a newer session's
// state. Its cancel function aborts both a running helper and a pending retry
// wait.
type systemSoundRun struct {
	cancel context.CancelFunc
}

// systemAudioSupport checks the helper and the Windows build before the UI
// offers shared system audio. Consumers must not fall back to default-device
// loopback on unsupported systems: that would send remote voices back.
func systemAudioSupport() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	return process(ctx, "LoopbackCapture", "--check-support").Run() == nil && ctx.Err() == nil
}

// encodeSystemSound creates a dedicated 96 kbps Opus audio encoder for shared
// system sound, separate from the 32 kbps voice encoder. The helper still
// delivers 48 kHz mono PCM (average downmix of the shared output device), so
// this remains a mono stream; the existing server SDP/voice path also limits
// end-to-end stereo, so this must not be described as native stereo sound.
func encodeSystemSound() uintptr {
	if !audioLibrary() {
		return 0
	}
	var e int32
	enc, _, _ := oCreate.Call(48000, 1, 2049, uintptr(unsafe.Pointer(&e)))
	if enc != 0 {
		oCtl.Call(enc, 4002, systemAudioOpusBitrate)
		oCtl.Call(enc, 4010, 5)
		oCtl.Call(enc, 4012, 1)
		oCtl.Call(enc, 4014, 6)
	}
	return enc
}

// systemSoundLoop is the injectable supervisor behind shared system audio.
// capture runs one helper attempt and must call ready once that attempt has
// produced its first Opus frame; it returns the helper error when the capture
// stops (nil only when ctx ended a clean shutdown). notice publishes
// user-visible Chinese status messages. wait blocks for a backoff and reports
// whether the full delay elapsed, returning false when ctx ended the wait
// immediately. Every dependency can be injected, so retries, cancellation and
// recovery are tested without spawning a helper or sleeping real backoff delays.
type systemSoundLoop struct {
	capture func(ctx context.Context, ready func()) error
	notice  func(string)
	wait    func(ctx context.Context, d time.Duration) bool
	delays  []time.Duration
}

// systemSoundDelayLabel renders a backoff for the retry notice, for example
// "3 秒". The configured delays are whole seconds.
func systemSoundDelayLabel(d time.Duration) string {
	if d%time.Second == 0 {
		return fmt.Sprintf("%d 秒", int(d/time.Second))
	}
	return d.String()
}

// systemSoundRetryNotice is the message shown before each automatic retry.
func systemSoundRetryNotice(d time.Duration, attempt, total int) string {
	return fmt.Sprintf("系统共享声音中断，%s后重试 (%d/%d)…", systemSoundDelayLabel(d), attempt, total)
}

// systemSoundFinalNotice is the terminal message shown once all automatic
// retries are exhausted; re-sharing or re-enabling system sound lets the user
// try again.
func systemSoundFinalNotice(err error) string {
	return fmt.Sprintf("系统共享声音暂不可用：%s（已自动重试 %d 次，重新共享或重新勾选系统声音后可再试）", err.Error(), len(systemSoundRetryDelays))
}

// waitSystemSound waits for d or until ctx is cancelled, whichever comes first.
// It reports whether the full delay elapsed; false means cancellation ended the
// wait immediately, so stop/share-off never waits out a backoff.
func waitSystemSound(ctx context.Context, d time.Duration) bool {
	if d <= 0 {
		return ctx.Err() == nil
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// runSystemSoundLoop keeps shared system audio alive across helper failures. It
// runs one helper attempt and, after a failure, waits 3 s, 10 s and 30 s (each
// followed by a fresh helper attempt) before giving up. An attempt that produced
// at least one Opus frame counts as healthy and resets the retry budget, so a
// later failure starts again with the 3 s backoff; a retry that starts producing
// audio emits a recovery notice. cancelled means the session was stopped (ctx
// cancelled) and no error should be reported. err is non-nil only when all
// retries were exhausted.
func runSystemSoundLoop(ctx context.Context, loop systemSoundLoop) (err error, cancelled bool) {
	delays := loop.delays
	if len(delays) == 0 {
		delays = systemSoundRetryDelays[:]
	}
	notice := loop.notice
	if notice == nil {
		notice = func(string) {}
	}
	wait := loop.wait
	if wait == nil {
		wait = waitSystemSound
	}
	// failures counts consecutive failed starts since the last healthy attempt.
	failures := 0
	for {
		if ctx.Err() != nil {
			return nil, true
		}
		ready := false
		err = loop.capture(ctx, func() {
			if ready {
				return // only the first frame of an attempt counts
			}
			ready = true
			if failures > 0 {
				notice("系统共享声音已恢复")
			}
			failures = 0
		})
		if ctx.Err() != nil {
			return nil, true
		}
		if err == nil {
			// Clean stop without cancellation: there is nothing to retry. A
			// running helper only ends this way when the session is cancelled.
			return nil, false
		}
		if failures >= len(delays) {
			return err, false
		}
		delay := delays[failures]
		failures++
		notice(systemSoundRetryNotice(delay, failures, len(delays)))
		if !wait(ctx, delay) {
			return nil, true
		}
	}
}

// startSystemSound starts the Windows 11 process-loopback helper only while
// screen sharing, the shared-sound preference and at least one viewer are all
// present. The helper excludes SoundCore's own process tree, so remote voices
// played by this client are not sent back to the room.
//
// A failed helper is restarted automatically with 3/10/30 second backoff while
// screen sharing continues. Each retry spawns a fresh LoopbackCapture.exe, so
// the current default output device is detected again. Only after the third
// retry fails does the failure become final (soundWarned) until sharing starts
// again; Win10 (no process-loopback support) never reaches this path and never
// falls back to default-device loopback.
func (n *nativeCall) startSystemSound() {
	l := n.media
	if l == nil || l.sound == nil || !n.sharing || !n.sound || n.sysSound != nil || n.soundWarned {
		return
	}
	ctx, cancel := context.WithCancel(l.ctx)
	run := &systemSoundRun{cancel: cancel}
	n.sysSound = run
	n.state()
	go func() {
		defer cancel()
		err, cancelled := runSystemSoundLoop(ctx, systemSoundLoop{
			capture: func(c context.Context, ready func()) error {
				return n.captureSystemSound(c, l, ready)
			},
			notice: note,
			wait:   waitSystemSound,
		})
		n.post(func() { n.finishSystemSound(run, l, err, cancelled) })
	}()
}

// finishSystemSound is the main-loop epilogue of a retry loop. It clears the
// session, reports a terminal failure only once retries are exhausted, and keeps
// that failure from re-arming until the user shares again or re-enables system
// sound. A cancelled session or a late exit from a superseded session never
// emits the terminal error.
func (n *nativeCall) finishSystemSound(run *systemSoundRun, l *link, err error, cancelled bool) {
	if n.sysSound == run {
		n.sysSound = nil
		if !cancelled && err != nil && n.media == l && n.sharing && n.sound && !n.soundWarned {
			n.soundWarned = true
			note(systemSoundFinalNotice(err))
		}
	}
	n.state()
}

// stopSystemSound aborts the helper or an in-flight retry wait immediately. The
// supervisor goroutine exits on its own and clears its state through
// finishSystemSound.
func (n *nativeCall) stopSystemSound() {
	if n.sysSound != nil {
		n.sysSound.cancel()
		n.sysSound = nil
	}
}

// captureSystemSound spawns LoopbackCapture.exe, reads fixed 20 ms PCM frames
// (48 kHz mono s16le) from stdout and publishes them as Opus on the existing
// "sound" track. Stdout carries only PCM; helper diagnostics go to stderr.
// ready, when non-nil, is called once after the first Opus frame was published,
// which tells the retry supervisor that this attempt is healthy.
func (n *nativeCall) captureSystemSound(ctx context.Context, l *link, ready func()) error {
	if l.sound == nil {
		return errors.New("共享声音轨道尚未就绪")
	}
	enc := encodeSystemSound()
	if enc == 0 {
		return errors.New("缺少 libopus.dll")
	}
	defer oFree.Call(enc)

	cmd := process(ctx, "LoopbackCapture", "--exclude", strconv.Itoa(os.Getpid()), "--stdout", "--stdin-stop", "--quiet")
	in, err := cmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("无法创建声音采集输入：%v", err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		_ = in.Close()
		return fmt.Errorf("无法创建声音采集输出：%v", err)
	}
	var errlog bytes.Buffer
	cmd.Stderr = &errlog
	if err := cmd.Start(); err != nil {
		_ = in.Close()
		return fmt.Errorf("未找到系统声音采集组件 LoopbackCapture.exe：%v", err)
	}
	stopIn := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = in.Close()
		case <-stopIn:
		}
	}()
	defer func() {
		close(stopIn)
		_ = in.Close()
		_ = out.Close()
	}()

	fail := func(readErr error) error {
		waitErr := cmd.Wait()
		if ctx.Err() != nil {
			return nil
		}
		detail := strings.TrimSpace(errlog.String())
		if detail == "" && waitErr != nil {
			detail = waitErr.Error()
		}
		if detail == "" && readErr != nil {
			detail = readErr.Error()
		}
		if detail == "" {
			detail = "采集器已结束"
		}
		lines := strings.Split(detail, "\n")
		for i := len(lines) - 1; i >= 0; i-- {
			if line := strings.TrimSpace(lines[i]); line != "" {
				detail = line
				break
			}
		}
		detail = strings.TrimPrefix(detail, "[LoopbackCapture] ERROR: ")
		if len(detail) > 180 {
			detail = detail[:180] + "…"
		}
		return errors.New(detail)
	}

	var frame [systemAudioFrameBytes]byte
	var pcm [systemAudioSamples]int16
	var packet [1500]byte
	readySent := false
	for {
		if _, err := io.ReadFull(out, frame[:]); err != nil {
			if ctx.Err() != nil {
				_ = cmd.Wait()
				return nil
			}
			return fail(err)
		}
		for i := range pcm {
			pcm[i] = int16(binary.LittleEndian.Uint16(frame[2*i:]))
		}
		data := encodePCM(enc, pcm[:], packet[:])
		if len(data) == 0 {
			continue
		}
		if ctx.Err() != nil {
			_ = cmd.Wait()
			return nil
		}
		_ = sample(l.sound, data, systemAudioFrameMS*time.Millisecond)
		if !readySent {
			readySent = true
			if ready != nil {
				ready()
			}
		}
	}
}
