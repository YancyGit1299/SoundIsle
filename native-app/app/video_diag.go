//go:build windows && soundnative

package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

// Viewer-side latency diagnostics. This is local-only metadata (timestamps,
// queue sizes, RTP counters); it never records screen pixels or audio content
// and never uploads anything. Enable it by placing a VIDEO-DIAG marker file
// next to SoundIsle.exe (or setting SOUNDISLE_VIDEO_LOG=1).
const (
	videoDiagMarker    = "VIDEO-DIAG"
	videoDiagLogFile   = "video-latency.log"
	videoDiagMaxBytes  = 4 << 20
	videoDiagStatusGap = 300 * time.Millisecond
)

var ansiEscape = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]`)

type videoDiag struct {
	mu      sync.Mutex
	f       *os.File
	started time.Time
}

func videoDiagEnabled() bool {
	if os.Getenv("SOUNDISLE_VIDEO_LOG") != "" {
		return true
	}
	if homeDir == "" {
		return false
	}
	st, err := os.Stat(filepath.Join(homeDir, videoDiagMarker))
	return err == nil && !st.IsDir()
}

func newVideoDiag() *videoDiag {
	if !videoDiagEnabled() {
		return nil
	}
	base, err := os.UserCacheDir()
	if err != nil || base == "" {
		base = homeDir
	}
	if base == "" {
		base = os.TempDir()
	}
	dir := filepath.Join(base, "SoundIsle", "logs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil
	}
	path := filepath.Join(dir, videoDiagLogFile)
	if st, err := os.Stat(path); err == nil && st.Size() > videoDiagMaxBytes {
		_ = os.Remove(path + ".old")
		_ = os.Rename(path, path+".old")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil
	}
	d := &videoDiag{f: f, started: time.Now()}
	d.log("session-start", map[string]any{"log": path})
	return d
}

func (d *videoDiag) log(event string, fields map[string]any) {
	if d == nil {
		return
	}
	rec := map[string]any{
		"t":       time.Now().Format(time.RFC3339Nano),
		"ev":      event,
		"wall_ms": time.Since(d.started).Milliseconds(),
	}
	for k, v := range fields {
		rec[k] = v
	}
	line, err := json.Marshal(rec)
	if err != nil {
		return
	}
	line = append(line, '\n')
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.f != nil {
		_, _ = d.f.Write(line)
	}
}

func (d *videoDiag) close() {
	if d == nil {
		return
	}
	d.log("session-end", nil)
	d.mu.Lock()
	if d.f != nil {
		_ = d.f.Sync()
		_ = d.f.Close()
		d.f = nil
	}
	d.mu.Unlock()
}

// logPionStats records the native receiver's own WebRTC view of loss and
// jitter, so a slow FFplay consumer can be distinguished from a lossy path.
func (d *videoDiag) logPionStats(ctx context.Context, pc *webrtc.PeerConnection, every time.Duration) {
	if d == nil || pc == nil {
		return
	}
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			report := pc.GetStats()
			for _, stat := range report {
				in, ok := stat.(webrtc.InboundRTPStreamStats)
				if !ok || in.Kind != "video" {
					continue
				}
				d.log("pion-video", map[string]any{
					"packetsReceived":          in.PacketsReceived,
					"packetsLost":              in.PacketsLost,
					"jitter":                   in.Jitter,
					"nackCount":                in.NACKCount,
					"pliCount":                 in.PLICount,
					"firCount":                 in.FIRCount,
					"jitterBufferDelay":        in.JitterBufferDelay,
					"jitterBufferEmittedCount": in.JitterBufferEmittedCount,
					"totalProcessingDelay":     in.TotalProcessingDelay,
				})
			}
		}
	}
}

func splitDiagLines(data []byte, atEOF bool) (advance int, token []byte, err error) {
	if i := bytes.IndexAny(data, "\r\n"); i >= 0 {
		return i + 1, data[:i], nil
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

// readFFplayStatus keeps FFplay's status lines (media clock, dropped frames
// and video queue) alongside wall-clock timestamps. FFplay writes its status
// line on stderr when loglevel is info; the lines are separated by CR.
func (d *videoDiag) readFFplayStatus(ctx context.Context, r io.Reader) {
	if d == nil || r == nil {
		return
	}
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 4096), 64<<10)
	scanner.Split(splitDiagLines)
	lastStatus := time.Time{}
	infoLines := 0
	messageLines := 0
	for scanner.Scan() {
		if ctx.Err() != nil {
			return
		}
		line := strings.TrimSpace(ansiEscape.ReplaceAllString(scanner.Text(), ""))
		if line == "" {
			continue
		}
		if strings.Contains(line, "M-V:") || strings.Contains(line, "M-A:") {
			if !lastStatus.IsZero() && time.Since(lastStatus) < videoDiagStatusGap {
				continue
			}
			lastStatus = time.Now()
			d.log("ffplay", map[string]any{"line": line})
			continue
		}
		lower := strings.ToLower(line)
		if infoLines < 12 && (strings.Contains(line, "Input #0") || strings.Contains(line, "Duration:") ||
			strings.Contains(line, "Stream #0") || strings.Contains(line, "Video:") ||
			strings.Contains(line, "Failed to")) {
			infoLines++
			d.log("ffplay-info", map[string]any{"line": line})
			continue
		}
		if messageLines < 500 && ffplayMessageInteresting(lower) {
			messageLines++
			d.log("ffplay-msg", map[string]any{"line": line})
		}
	}
}

func ffplayMessageInteresting(lower string) bool {
	for _, word := range []string{
		"error", "conceal", "invalid", "corrupt", "missing", "failed", "failure",
		"discontinuity", "continuity", "pes packet", "sps", "pps", "no frame",
		"decode_slice", "non-existing", "truncat",
	} {
		if strings.Contains(lower, word) {
			return true
		}
	}
	return false
}

func rtpDeltaMillis(from, to uint32) float64 {
	return float64(int32(to-from)) / 90.0
}
