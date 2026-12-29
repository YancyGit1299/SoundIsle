//go:build windows && soundnative

package main

import (
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestOpusPLCRespectsRequestedFrameSize guards the interaction between libopus
// and audioJitter. With data=nil, opus_decode generates frame_size samples, not
// the duration of the previous packet. Asking it to fill the entire 120 ms
// decode buffer would inject 120 ms of audio into a 20 ms slot.
func TestOpusPLCRespectsRequestedFrameSize(t *testing.T) {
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

	enc := encodeVoice()
	if enc == 0 {
		t.Fatal("encodeVoice returned 0")
	}
	defer oFree.Call(enc)
	pcm := make([]int16, 960)
	for i := range pcm {
		pcm[i] = int16(8000 * math.Sin(float64(i)*2*math.Pi/120))
	}
	var packet [1500]byte
	data := encodePCM(enc, pcm, packet[:])
	if len(data) == 0 {
		t.Fatal("encoding a 20 ms frame produced no packet")
	}
	dec := newDecoder()
	if dec == 0 {
		t.Fatal("newDecoder returned 0")
	}
	defer oDecodeFree.Call(dec)

	var out [5760]int16
	if n := len(unpack(dec, data, out[:])); n != 960 {
		t.Fatalf("real 20 ms frame decoded to %d samples, want 960", n)
	}
	if n := len(unpack(dec, nil, out[:960])); n != 960 {
		t.Fatalf("960-sample PLC request returned %d samples, want 960", n)
	}
	// The full buffer is 120 ms; this is what the old code accidentally
	// produced while its clock advanced only 20 ms.
	if n := len(unpack(dec, nil, out[:])); n != 5760 {
		t.Fatalf("full-buffer PLC request returned %d samples, want 5760 (test assumption changed)", n)
	}

	now := time.Unix(1, 0)
	j := newAudioJitter(0)
	j.push(0, data, now)
	d := j.next(now)
	if d.action != audioJitterPlay {
		t.Fatalf("first frame: %+v, want play", d)
	}
	j.commit(960, false)
	d = j.next(now.Add(20 * time.Millisecond))
	if d.action != audioJitterPLC || d.samples != 960 {
		t.Fatalf("loss decision: %+v, want PLC with 960 samples", d)
	}
	if n := len(unpack(dec, nil, out[:d.samples])); n != 960 {
		t.Fatalf("production PLC decision produced %d samples, want 960", n)
	}
}
