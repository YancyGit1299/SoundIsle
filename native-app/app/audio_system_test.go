//go:build windows && soundnative

package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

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
	err = (&nativeCall{}).captureSystemSound(ctx, &link{sound: track})
	if err != nil {
		t.Fatalf("captureSystemSound: %v", err)
	}
	if elapsed := time.Since(start); elapsed < 450*time.Millisecond {
		t.Fatalf("helper ended too early (%v); expected it to stay active until cancellation", elapsed)
	}
}
