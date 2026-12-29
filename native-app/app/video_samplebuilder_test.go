//go:build windows && soundnative

package main

import (
	"bytes"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4/pkg/media/samplebuilder"
)

// buildLargeH264Frame returns one Annex-B IDR access unit whose RTP
// fragmentation needs well over 96 packets, plus a following tiny packet so
// samplebuilder can finish the sample.
func buildLargeH264Frame(t *testing.T, payloadBytes int) (packets []*rtp.Packet, expected []byte) {
	t.Helper()
	nalu := append([]byte{0x65}, bytes.Repeat([]byte{0x5a}, payloadBytes)...)
	expected = append([]byte{0, 0, 0, 1}, nalu...)
	payloader := &codecs.H264Payloader{}
	frags := payloader.Payload(1200, nalu)
	if len(frags) <= 96 {
		t.Fatalf("test frame is only %d packets; need >96", len(frags))
	}
	for i, frag := range frags {
		packets = append(packets, &rtp.Packet{
			Header: rtp.Header{
				Version:        2,
				Marker:         i == len(frags)-1,
				SequenceNumber: uint16(1000 + i),
				Timestamp:      90000,
				PayloadType:    96,
			},
			Payload: frag,
		})
	}
	nextSeq := uint16(1000 + len(frags))
	packets = append(packets, &rtp.Packet{
		Header: rtp.Header{
			Version: 2, Marker: true, SequenceNumber: nextSeq, Timestamp: 91500, PayloadType: 96,
		},
		Payload: []byte{0x09, 0xf0}, // AUD NAL ends the previous access unit
	})
	return packets, expected
}

func runLargeFrameThroughSampleBuilder(t *testing.T, maxLate uint16) (samples [][]byte) {
	t.Helper()
	packets, _ := buildLargeH264Frame(t, 180_000)
	builder := samplebuilder.New(maxLate, &codecs.H264Packet{}, 90000, samplebuilder.WithMaxTimeDelay(130*time.Millisecond))
	for _, p := range packets {
		builder.Push(p)
		for s := builder.Pop(); s != nil; s = builder.Pop() {
			samples = append(samples, append([]byte(nil), s.Data...))
		}
	}
	builder.Flush()
	for s := builder.Pop(); s != nil; s = builder.Pop() {
		samples = append(samples, append([]byte(nil), s.Data...))
	}
	return samples
}

func TestSampleBuilderLargeFrameNeedsMoreThan96Packets(t *testing.T) {
	packets, expected := buildLargeH264Frame(t, 180_000)
	t.Logf("large IDR fragmented into %d packets (%d bytes)", len(packets)-1, len(expected))

	old := runLargeFrameThroughSampleBuilder(t, 96)
	oldComplete := false
	oldBytes := 0
	for _, s := range old {
		oldBytes += len(s)
		if bytes.Equal(s, expected) {
			oldComplete = true
		}
	}
	t.Logf("maxLate=96: samples=%d total_bytes=%d complete=%v", len(old), oldBytes, oldComplete)

	fixed := runLargeFrameThroughSampleBuilder(t, videoSampleBufferPackets)
	fixedComplete := false
	fixedBytes := 0
	for _, s := range fixed {
		fixedBytes += len(s)
		if bytes.Equal(s, expected) {
			fixedComplete = true
		}
	}
	t.Logf("maxLate=%d: samples=%d total_bytes=%d complete=%v", videoSampleBufferPackets, len(fixed), fixedBytes, fixedComplete)

	if !fixedComplete {
		t.Fatalf("with a large maxLate the samplebuilder should emit the complete IDR")
	}
}
