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
	systemAudioFrameMS    = 20
	systemAudioSampleRate = 48000
	systemAudioSamples    = systemAudioSampleRate * systemAudioFrameMS / 1000
	systemAudioFrameBytes = systemAudioSamples * 2
)

// systemSoundRun identifies one capture helper process so a late exit can never
// clear a newer run's state.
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

// encodeSystemSound creates a dedicated 64 kbps Opus audio encoder for system
// sound. It is intentionally separate from the 32 kbps voice encoder.
func encodeSystemSound() uintptr {
	if !audioLibrary() {
		return 0
	}
	var e int32
	enc, _, _ := oCreate.Call(48000, 1, 2049, uintptr(unsafe.Pointer(&e)))
	if enc != 0 {
		oCtl.Call(enc, 4002, 64000)
		oCtl.Call(enc, 4010, 5)
		oCtl.Call(enc, 4012, 1)
		oCtl.Call(enc, 4014, 6)
	}
	return enc
}

// startSystemSound starts the Windows 11 process-loopback helper only while
// screen sharing, the shared-sound preference and at least one viewer are all
// present. The helper excludes SoundCore's own process tree, so remote voices
// played by this client are not sent back to the room.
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
		err := n.captureSystemSound(ctx, l)
		n.post(func() {
			if n.sysSound == run {
				n.sysSound = nil
			}
			if err != nil && n.media == l && n.sharing && n.sound && !n.soundWarned {
				n.soundWarned = true
				note("系统共享声音暂不可用：" + err.Error())
			}
			n.state()
		})
	}()
}

func (n *nativeCall) stopSystemSound() {
	if n.sysSound != nil {
		n.sysSound.cancel()
		n.sysSound = nil
	}
}

// captureSystemSound spawns LoopbackCapture.exe, reads fixed 20 ms PCM frames
// (48 kHz mono s16le) from stdout and publishes them as Opus on the existing
// "sound" track. Stdout carries only PCM; helper diagnostics go to stderr.
func (n *nativeCall) captureSystemSound(ctx context.Context, l *link) error {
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
	}
}
