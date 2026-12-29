//go:build windows && soundnative

package main

import (
	"bytes"
	"math"
	"testing"
)

func TestRTPDeltaMillisHandlesWrap(t *testing.T) {
	if got := rtpDeltaMillis(1000, 2500); math.Abs(got-16.6667) > 0.01 {
		t.Fatalf("1500 ticks = %.4f ms, want about 16.67 ms", got)
	}
	if got := rtpDeltaMillis(0xFFFFFF00, 0x100); got <= 0 {
		t.Fatalf("RTP timestamp wrap produced non-positive delta: %.3f ms", got)
	}
	if got := rtpDeltaMillis(0x100, 0xFFFFFF00); got >= 0 {
		t.Fatalf("backwards RTP timestamp should produce a negative delta, got %.3f ms", got)
	}
}

func TestSplitDiagLinesHandlesCRLFStatus(t *testing.T) {
	input := []byte("header\r   1.00 M-V:  0.001 fd=   0 aq=    0KB vq=   12KB sq=    0B \r\nnext\n")
	var lines []string
	for len(input) > 0 {
		advance, token, err := splitDiagLines(input, true)
		if err != nil {
			t.Fatal(err)
		}
		if advance == 0 {
			break
		}
		if len(token) > 0 {
			lines = append(lines, string(token))
		}
		input = input[advance:]
	}
	if len(lines) != 3 {
		t.Fatalf("got %d lines (%q), want 3", len(lines), lines)
	}
	if !bytes.Contains([]byte(lines[1]), []byte("M-V:")) {
		t.Fatalf("status line was not preserved: %q", lines[1])
	}
	if !ansiEscape.MatchString("\x1b[2K\rstatus") || ansiEscape.MatchString("plain M-V: 0.001") {
		t.Fatalf("ANSI escape filter matched the wrong strings")
	}
}
