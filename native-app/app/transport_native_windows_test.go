//go:build windows && soundnative

package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestNativeTiming(t *testing.T) {
	if os.Getenv("SOUNDISLE_TIMING") != "1" {
		t.Skip()
	}
	homeDir = "native/runtime"
	if _, e := os.Stat(homeDir); e != nil {
		homeDir = "../native/runtime"
	}
	homeDir, _ = filepath.Abs(homeDir)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for _, name := range []string{"1080", "90"} {
		var buf bytes.Buffer
		mux := videoMux{}
		q := qualityMode(name)
		frames := 0
		var samples [][]byte
		if err := encodeDesktop(ctx, q, "amf", true, func(b []byte) error {
			samples = append(samples, bytes.Clone(b))
			return nil
		}, true); err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 3; i++ {
			for _, b := range samples {
				buf.Write(mux.wrap(b, uint32(frames*90000/q.fps)))
				frames++
			}
		}
		cmd := exec.CommandContext(ctx, filepath.Join(homeDir, "ffplay.exe"), "-hide_banner", "-loglevel", "info", "-x", "1100", "-y", "619", "-autoexit", "-flags", "low_delay", "-threads", "3", "-framedrop", "-sync", "ext", "-an", "-analyzeduration", "1", "-probesize", "32768", "-f", "mpegts", "-i", "pipe:0")
		cmd.Env = append(os.Environ(), "SDL_VIDEODRIVER=dummy", "SDL_AUDIODRIVER=dummy")
		cmd.Stdin = &buf
		stderr, e := cmd.StderrPipe()
		if e != nil {
			t.Fatal(e)
		}
		if e = cmd.Start(); e != nil {
			t.Fatal(e)
		}
		reader := bufio.NewReader(stderr)
		var log bytes.Buffer
		var first, last time.Time
		dropped := 0
		for {
			line, err := reader.ReadString('\r')
			log.WriteString(line)
			if strings.Contains(line, "M-V:") && !strings.Contains(line, "nan") {
				if first.IsZero() {
					first = time.Now()
				}
				last = time.Now()
				if _, s, ok := strings.Cut(line, "fd="); ok && len(strings.Fields(s)) > 0 {
					dropped, _ = strconv.Atoi(strings.Fields(s)[0])
				}
			}
			if err != nil {
				break
			}
		}
		err := cmd.Wait()
		out := log.Bytes()
		elapsed := last.Sub(first).Seconds()
		t.Logf("player dropped %d frames with dummy display", dropped)
		t.Logf("target %d fps, %d frames, player elapsed %.3fs", q.fps, frames, elapsed)
		if err != nil || !bytes.Contains(out, []byte("Video: h264")) || bytes.Contains(out, []byte("Invalid data")) || elapsed < float64(frames)/float64(q.fps)-.18 || elapsed > float64(frames)/float64(q.fps)+.5 {
			t.Error(fmt.Sprint(err), string(out[:min(len(out), 900)]))
		}
	}
}
