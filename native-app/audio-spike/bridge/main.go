// FrameBridge is a spike prototype of the SoundCore-side consumer for system audio.
//
// It spawns LoopbackCapture.exe (Windows 11 process-tree loopback helper), reads
// exact 20 ms mono s16le frames (960 samples / 1920 bytes) from the helper's
// stdout, writes them to a WAV and stops the helper gracefully by closing its
// stdin (--stdin-stop). In the real SoundCore integration these frames are
// handed to libopus (20 ms packets) and written to the existing "sound"
// TrackLocalStaticSample, instead of a WAV.
//
// Build (no third-party modules):
//   go build -o bin/FrameBridge.exe .
// Run:
//   FrameBridge.exe --helper <LoopbackCapture.exe> --include-pid 1234 \
//       --wav out.wav --max-frames 150 --stats helper_stats.json
package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"time"
)

const (
	sampleRate  = 48000
	channels    = 1
	frameMS     = 20
	frameBytes  = sampleRate * frameMS / 1000 * 2 // 960 samples * 2 bytes = 1920
	frameSamples = frameBytes / 2
)

type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	if l.max <= 0 {
		l.max = 64 * 1024
	}
	if l.buf.Len() < l.max {
		room := l.max - l.buf.Len()
		if len(p) > room {
			l.buf.Write(p[:room])
			return len(p), nil
		}
		l.buf.Write(p)
	}
	return len(p), nil
}

func percentile(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(float64(len(sorted))*p + 0.999999) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

func writeWAVHeader(w io.Writer, dataBytes uint32) error {
	h := make([]byte, 44)
	copy(h[0:], "RIFF")
	binary.LittleEndian.PutUint32(h[4:], dataBytes+36)
	copy(h[8:], "WAVE")
	copy(h[12:], "fmt ")
	binary.LittleEndian.PutUint32(h[16:], 16)
	binary.LittleEndian.PutUint16(h[20:], 1) // PCM
	binary.LittleEndian.PutUint16(h[22:], channels)
	binary.LittleEndian.PutUint32(h[24:], sampleRate)
	binary.LittleEndian.PutUint32(h[28:], sampleRate*channels*2)
	binary.LittleEndian.PutUint16(h[32:], channels*2)
	binary.LittleEndian.PutUint16(h[34:], 16)
	copy(h[36:], "data")
	binary.LittleEndian.PutUint32(h[40:], dataBytes)
	_, err := w.Write(h)
	return err
}

func dbfs(v float64) float64 {
	if v <= 0 {
		return -120
	}
	return 20 * math.Log10(v/32768.0)
}

func main() {
	helper := flag.String("helper", "", "path to LoopbackCapture.exe")
	includePID := flag.Int("include-pid", 0, "capture only this process tree")
	excludePID := flag.Int("exclude-pid", 0, "capture everything except this process tree (SoundCore passes its own PID)")
	wavPath := flag.String("wav", "", "write the received mono 48 kHz frames to this WAV")
	statsPath := flag.String("stats", "", "pass --stats <path> to the helper")
	maxFrames := flag.Int("max-frames", 0, "close helper stdin after N frames (0 = until helper exits)")
	seconds := flag.Float64("seconds", 0, "optional --seconds passed to the helper")
	flag.Parse()

	if *helper == "" {
		fatal("--helper is required")
	}
	if (*includePID > 0) == (*excludePID > 0) {
		fatal("specify exactly one of --include-pid or --exclude-pid")
	}
	if _, err := os.Stat(*helper); err != nil {
		fatal("helper not found: %v", err)
	}

	args := []string{"--stdout", "--stdin-stop", "--quiet"}
	if *includePID > 0 {
		args = append(args, "--include", strconv.Itoa(*includePID))
	} else {
		args = append(args, "--exclude", strconv.Itoa(*excludePID))
	}
	if *seconds > 0 {
		args = append(args, "--seconds", strconv.FormatFloat(*seconds, 'f', 3, 64))
	}
	if *statsPath != "" {
		args = append(args, "--stats", *statsPath)
	}

	cmd := exec.Command(*helper, args...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		fatal("stdin pipe: %v", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		fatal("stdout pipe: %v", err)
	}
	var stderr limitedBuffer
	cmd.Stderr = &stderr

	start := time.Now()
	if err := cmd.Start(); err != nil {
		fatal("start helper: %v", err)
	}

	var wavFile *os.File
	var wavBytes uint32
	if *wavPath != "" {
		if err := os.MkdirAll(filepath.Dir(*wavPath), 0o755); err != nil {
			_ = cmd.Process.Kill()
			fatal("mkdir for wav: %v", err)
		}
		wavFile, err = os.Create(*wavPath)
		if err != nil {
			_ = cmd.Process.Kill()
			fatal("create wav: %v", err)
		}
		defer wavFile.Close()
		if err := writeWAVHeader(wavFile, 0); err != nil {
			_ = cmd.Process.Kill()
			fatal("write wav header: %v", err)
		}
	}

	frame := make([]byte, frameBytes)
	frames := 0
	stopRequestedAt := -1
	framesAfterStop := 0
	peak := 0
	var sumSquares float64
	var arrivals []float64
	var partialBytes int
	var readErr error
	stopped := false

	for {
		n, rerr := io.ReadFull(stdout, frame)
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			if errors.Is(rerr, io.ErrUnexpectedEOF) {
				partialBytes = n
				break
			}
			readErr = rerr
			break
		}
		frames++
		elapsed := float64(time.Since(start).Microseconds()) / 1000.0
		arrivals = append(arrivals, elapsed)
		if stopRequestedAt >= 0 {
			framesAfterStop++
		}
		for i := 0; i < frameSamples; i++ {
			v := int(int16(binary.LittleEndian.Uint16(frame[2*i:])))
			a := v
			if a < 0 {
				a = -a
			}
			if a > peak {
				peak = a
			}
			sumSquares += float64(v) * float64(v)
		}
		if wavFile != nil {
			if _, werr := wavFile.Write(frame); werr != nil && readErr == nil {
				readErr = werr
			}
			wavBytes += uint32(len(frame))
		}
		if *maxFrames > 0 && frames >= *maxFrames && !stopped {
			stopped = true
			stopRequestedAt = frames
			_ = stdin.Close() // helper sees stdin EOF and stops within ~one frame
		}
	}
	if !stopped {
		_ = stdin.Close()
	}
	_ = stdout.Close()

	// Wait for the helper, but never hang the caller if it misbehaves.
	waitCh := make(chan error, 1)
	go func() { waitCh <- cmd.Wait() }()
	var waitErr error
	select {
	case waitErr = <-waitCh:
	case <-time.After(4 * time.Second):
		_ = cmd.Process.Kill()
		waitErr = <-waitCh
	}
	wallMS := float64(time.Since(start).Microseconds()) / 1000.0
	if wavFile != nil {
		if _, err := wavFile.Seek(0, io.SeekStart); err == nil {
			_ = writeWAVHeader(wavFile, wavBytes)
		}
	}

	// Arrival cadence in the Go consumer.
	intervalMin, intervalMax, intervalMean, intervalP95 := 0.0, 0.0, 0.0, 0.0
	intervals := make([]float64, 0, len(arrivals))
	for i := 1; i < len(arrivals); i++ {
		intervals = append(intervals, arrivals[i]-arrivals[i-1])
	}
	if len(intervals) > 0 {
		sorted := append([]float64(nil), intervals...)
		sort.Float64s(sorted)
		intervalMin = sorted[0]
		intervalMax = sorted[len(sorted)-1]
		intervalP95 = percentile(sorted, 0.95)
		sum := 0.0
		for _, v := range sorted {
			sum += v
		}
		intervalMean = sum / float64(len(sorted))
	}

	rms := 0.0
	if frames > 0 {
		rms = math.Sqrt(sumSquares / float64(frames*frameSamples))
	}
	firstMS, lastMS := 0.0, 0.0
	if len(arrivals) > 0 {
		firstMS = arrivals[0]
		lastMS = arrivals[len(arrivals)-1]
	}

	helperExit := 0
	if waitErr != nil {
		var ee *exec.ExitError
		if errors.As(waitErr, &ee) {
			helperExit = ee.ExitCode()
		} else {
			helperExit = -1
		}
	}
	if readErr == nil && helperExit != 0 {
		readErr = fmt.Errorf("helper exited with code %d", helperExit)
	}

	result := map[string]any{
		"tool":                "FrameBridge",
		"spike_version":       "1.0.0",
		"helper":              *helper,
		"helper_args":         args,
		"frame_bytes":         frameBytes,
		"frames":              frames,
		"audio_ms":            frames * frameMS,
		"wav_bytes":           wavBytes,
		"wav":                 *wavPath,
		"stop_requested_after_frames": stopRequestedAt,
		"frames_after_stop_request":   framesAfterStop,
		"partial_tail_bytes":  partialBytes,
		"wall_ms":             round2(wallMS),
		"arrival_cadence": map[string]any{
			"first_frame_ms":  round2(firstMS),
			"last_frame_ms":   round2(lastMS),
			"min_interval_ms": round2(intervalMin),
			"mean_interval_ms": round2(intervalMean),
			"p95_interval_ms": round2(intervalP95),
			"max_interval_ms": round2(intervalMax),
			"intervals_samples": len(intervals),
		},
		"levels": map[string]any{
			"peak":      peak,
			"peak_dbfs": round2(dbfs(float64(peak))),
			"rms":       round2(rms),
			"rms_dbfs":  round2(dbfs(rms)),
		},
		"helper_exit_code":  helperExit,
		"helper_stderr":     stderr.buf.String(),
		"error":             nil,
	}
	if readErr != nil {
		result["error"] = readErr.Error()
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	_ = enc.Encode(result)
	if readErr != nil {
		os.Exit(1)
	}
}

func round2(v float64) float64 {
	return float64(int64(v*100+0.5)) / 100
}

func fatal(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "[FrameBridge] ERROR: "+format+"\n", args...)
	os.Exit(2)
}
