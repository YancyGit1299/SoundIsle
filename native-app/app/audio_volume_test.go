//go:build windows && soundnative

package main

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// renderPeerFrame mixes one 20 ms frame from a mic source (constant 1000) and a
// shared-sound source (constant 400) belonging to the same peer "p" and returns
// the first output sample. A new mixer is used per call so every case starts
// from empty buffers and only the requested gains/mutes differ.
func renderPeerFrame(t *testing.T, micGain, soundGain int, soundMuted, micMuted bool) (float32, *audioMix, *audioSource) {
	t.Helper()
	m := newTestMix()
	m.n.peerVolume = map[string]int{"p": micGain}
	m.n.soundVolume = map[string]int{"p": soundGain}
	if soundMuted {
		m.n.soundMuted = map[string]bool{"p": true}
	}
	if micMuted {
		m.n.micMuted = map[string]bool{"p": true}
	}
	mic := &audioSource{id: "p", kind: audioKindMic}
	sound := &audioSource{id: "p", kind: audioKindSound}
	m.enqueue(mic, makeFrameWith(1000))
	m.enqueue(sound, makeFrameWith(400))
	var sum [audioOutFrameSamples]float32
	if !m.takeFrameFloat(&sum) {
		t.Fatalf("expected a mixed frame for gains mic=%d sound=%d", micGain, soundGain)
	}
	// The frames are constant, so every sample must be identical.
	for i, got := range sum {
		if got != sum[0] {
			t.Fatalf("sample %d = %v, want constant %v", i, got, sum[0])
		}
	}
	return sum[0], m, mic
}

func nearFloat32(got, want float32) bool {
	return math.Abs(float64(got-want)) < 1e-9
}

// expectedPeerSample mirrors the mixer arithmetic for the constant frames used
// by renderPeerFrame: a 1000-amplitude mic source and a 400-amplitude shared
// sound source for the same peer, each scaled by its own 0..200% gain.
func expectedPeerSample(micGain, soundGain int) float32 {
	const micAmp, soundAmp = float32(1000), float32(400)
	return micAmp*(float32(micGain)/float32(100*32768)) + soundAmp*(float32(soundGain)/float32(100*32768))
}

// TestAudioMixIndependentMicAndSoundGains is the core rc.15 mixer invariant:
// one peer's mic and shared-sound tracks carry independent 0..200% gains. The
// expected samples are computed directly from the two gains; swapping them must
// change the output in exactly the predicted way (no shared map or source-kind
// mix-up). Real PCM frames go through audioMix.takeFrameFloat, not --simulate.
func TestAudioMixIndependentMicAndSoundGains(t *testing.T) {
	for _, tc := range []struct {
		name      string
		micGain   int
		soundGain int
		want      float32
	}{
		{"defaults", 100, 100, expectedPeerSample(100, 100)},
		{"mic 200 sound 50", 200, 50, expectedPeerSample(200, 50)},
		{"mic 50 sound 200", 50, 200, expectedPeerSample(50, 200)},
		{"mic 200 sound 0", 200, 0, expectedPeerSample(200, 0)},
		{"mic 0 sound 200", 0, 200, expectedPeerSample(0, 200)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, m, mic := renderPeerFrame(t, tc.micGain, tc.soundGain, false, false)
			if !nearFloat32(got, tc.want) {
				t.Fatalf("mixed sample = %v, want %v (mic=%d%% sound=%d%%)", got, tc.want, tc.micGain, tc.soundGain)
			}
			if len(m.sources) != 2 {
				t.Fatalf("expected both sources still registered, got %d", len(m.sources))
			}
			if len(mic.pcm) != 0 {
				t.Fatalf("mic frame was not consumed: %d samples left", len(mic.pcm))
			}
		})
	}
}

// TestAudioMixSoundMuteZeroesOnlySound pins the shared-sound mute overlay: the
// muted sound frame is consumed silently (timing preserved) while the same
// peer's mic keeps its gain, and clearing the mute restores the remembered
// sound volume exactly.
func TestAudioMixSoundMuteZeroesOnlySound(t *testing.T) {
	got, _, _ := renderPeerFrame(t, 150, 100, true, false)
	if want := expectedPeerSample(150, 0); !nearFloat32(got, want) {
		t.Fatalf("sound-muted mix = %v, want only mic at 150%% (%v)", got, want)
	}
	// Unmuting restores the remembered 100% sound gain; voice is untouched.
	got, m, _ := renderPeerFrame(t, 150, 100, false, false)
	if want := expectedPeerSample(150, 100); !nearFloat32(got, want) {
		t.Fatalf("unmuted mix = %v, want %v", got, want)
	}
	// Muting sound twice or separately must not leak into the mic map.
	m.n.soundMuted = map[string]bool{"p": true}
	if got := m.n.sourceGain("p", audioKindSound); got != 0 {
		t.Fatalf("muted sound gain = %d, want 0", got)
	}
	if got := m.n.sourceGain("p", audioKindMic); got != 150 {
		t.Fatalf("mic gain after sound mute = %d, want 150", got)
	}

	// The same check through the public control path (handle -> maps -> mixer).
	n := &nativeCall{}
	n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: 150})
	n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: 100})
	n.handle(op{T: "mute", ID: "p", Kind: "sound", Muted: true})
	m2 := &audioMix{sources: make(map[*audioSource]bool), n: n}
	mic := &audioSource{id: "p", kind: audioKindMic}
	sound := &audioSource{id: "p", kind: audioKindSound}
	m2.enqueue(mic, makeFrameWith(1000))
	m2.enqueue(sound, makeFrameWith(400))
	var sum [audioOutFrameSamples]float32
	if !m2.takeFrameFloat(&sum) {
		t.Fatal("expected a mixed frame after mute command")
	}
	if want := expectedPeerSample(150, 0); !nearFloat32(sum[0], want) {
		t.Fatalf("control-path muted mix = %v, want %v", sum[0], want)
	}
	n.handle(op{T: "mute", ID: "p", Kind: "sound", Muted: false})
	if got := n.sourceGain("p", audioKindSound); got != 100 {
		t.Fatalf("sound gain after unmute command = %d, want remembered 100", got)
	}
}

// TestAudioMixMicMuteIsIndependentOfSound is the symmetric overlay check: a
// mic mute (protocol kind:"mic", no rc.15 UI) zeroes only the voice source while
// shared sound keeps playing at its own gain.
func TestAudioMixMicMuteIsIndependentOfSound(t *testing.T) {
	got, _, _ := renderPeerFrame(t, 150, 100, false, true)
	if want := expectedPeerSample(0, 100); !nearFloat32(got, want) {
		t.Fatalf("mic-muted mix = %v, want only sound at 100%% (%v)", got, want)
	}
	// A different sound gain still applies while the mic is muted.
	got, _, _ = renderPeerFrame(t, 150, 50, false, true)
	if want := expectedPeerSample(0, 50); !nearFloat32(got, want) {
		t.Fatalf("mic-muted mix with sound 50%% = %v, want %v", got, want)
	}
}

// TestAudioMixGainClampsAndMonitorBypass makes sure both kinds clamp stored
// values to 0..200 (including values written directly into the maps, as rc.14
// mixer tests do), missing peers default to 100, and monitor sources stay at
// 100% regardless of either kind's gain/mute.
func TestAudioMixGainClampsAndMonitorBypass(t *testing.T) {
	// sound 500 -> 200, sound -10 -> 0, missing sound -> 100.
	for _, tc := range []struct {
		name      string
		micGain   int
		soundGain int
		want      float32
	}{
		{"sound above range clamps to 200", 100, 500, expectedPeerSample(100, 200)},
		{"sound below range clamps to 0", 100, -10, expectedPeerSample(100, 0)},
		{"mic above range clamps to 200", 500, 100, expectedPeerSample(200, 100)},
		{"mic below range clamps to 0", -10, 100, expectedPeerSample(0, 100)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, m, _ := renderPeerFrame(t, tc.micGain, tc.soundGain, false, false)
			if !nearFloat32(got, tc.want) {
				t.Fatalf("clamped mix = %v, want %v", got, tc.want)
			}
			if got := m.n.sourceGain("p", audioKindSound); got < 0 || got > 200 {
				t.Fatalf("sound gain out of range: %d", got)
			}
		})
	}
	// A peer with no entry in either map defaults to 100%, and an unknown kind
	// is treated like the legacy microphone/voice source.
	m := newTestMix()
	m.n.peerVolume = map[string]int{"p": 80}
	if got := m.n.sourceGain("q", audioKindSound); got != 100 {
		t.Fatalf("missing peer sound gain = %d, want 100", got)
	}
	if got := m.n.sourceGain("q", audioKindMic); got != 100 {
		t.Fatalf("missing peer mic gain = %d, want 100", got)
	}
	if got := m.n.sourceGain("p", ""); got != 80 {
		t.Fatalf("unknown/legacy kind gain = %d, want mic 80", got)
	}

	// Monitor sources ignore the peer's sound gain and mute and play at 100%.
	m2 := newTestMix()
	m2.n.peerVolume = map[string]int{"p": 0}
	m2.n.soundVolume = map[string]int{"p": 0}
	m2.n.soundMuted = map[string]bool{"p": true}
	m2.n.micMuted = map[string]bool{"p": true}
	monitor := &audioSource{id: "p", kind: audioKindSound, monitor: true}
	m2.enqueue(monitor, makeFrameWith(300))
	var sum [audioOutFrameSamples]float32
	if !m2.takeFrameFloat(&sum) {
		t.Fatal("expected monitor frame")
	}
	if want := float32(300) / 32768; !nearFloat32(sum[0], want) {
		t.Fatalf("monitor sample = %v, want %v (gain/mute must not apply)", sum[0], want)
	}

	// The shared-sound path goes through the same master soft limiter as the
	// microphone path: a hot 200% sound source must match the mic rendering
	// sample for sample, engage the limiter and never hard-clip.
	renderHot := func(kind string) ([audioOutFrameSamples]int16, audioBusStats) {
		mh := newTestMix()
		mh.n.peerVolume = map[string]int{"p": 200}
		mh.n.soundVolume = map[string]int{"p": 200}
		mh.enqueue(&audioSource{id: "p", kind: kind}, sineFrame(12000))
		var out [audioOutFrameSamples]int16
		if !mh.takeFramePCM(&out) {
			t.Fatalf("expected a hot %s frame", kind)
		}
		return out, mh.busStats()
	}
	micOut, micStats := renderHot(audioKindMic)
	soundOut, soundStats := renderHot(audioKindSound)
	if micOut != soundOut {
		t.Fatal("hot sound source rendered differently from the identical mic source through the limiter")
	}
	if micStats.LimitedSamples == 0 || soundStats.LimitedSamples != micStats.LimitedSamples {
		t.Fatalf("limiter counts differ between kinds: mic limited=%d sound limited=%d", micStats.LimitedSamples, soundStats.LimitedSamples)
	}
	if micStats.HardClip != 0 || soundStats.HardClip != 0 {
		t.Fatalf("hot 200%% sources hard-clipped: mic=%d sound=%d", micStats.HardClip, soundStats.HardClip)
	}
}

// TestAudioMixGlobalDeafStillZeroesBothKinds verifies the existing global
// "闭耳" sink mute still gates both mic and shared-sound sources, that monitor
// audio bypasses it, and that toggling deaf leaves the per-peer sound/mic state
// untouched.
func TestAudioMixGlobalDeafStillZeroesBothKinds(t *testing.T) {
	n := &nativeCall{}
	n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: 150})
	n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: 60})
	m := &audioMix{sources: make(map[*audioSource]bool), n: n}
	mic := &audioSource{id: "p", kind: audioKindMic}
	sound := &audioSource{id: "p", kind: audioKindSound}
	monitor := &audioSource{monitor: true}

	n.handle(op{T: "deaf"})
	if !n.muted || !n.mutedSink.Load() {
		t.Fatal("deaf toggle did not mute the sink")
	}
	m.enqueue(mic, makeFrameWith(1000))
	m.enqueue(sound, makeFrameWith(400))
	if len(mic.pcm) != 0 || len(sound.pcm) != 0 {
		t.Fatalf("deaf sink accepted remote data: mic=%d sound=%d", len(mic.pcm), len(sound.pcm))
	}
	m.enqueue(monitor, makeFrameWith(300))
	var sum [audioOutFrameSamples]float32
	if !m.takeFrameFloat(&sum) {
		t.Fatal("monitor should still play while deaf")
	}
	if want := float32(300) / 32768; !nearFloat32(sum[0], want) {
		t.Fatalf("deaf monitor mix = %v, want %v", sum[0], want)
	}

	// Pre-buffered remote audio (both kinds) must be cleared by the muted sink,
	// not replayed after undeafening, while per-peer settings are preserved.
	n.handle(op{T: "deaf"})
	m.enqueue(mic, makeFrameWith(1000))
	m.enqueue(sound, makeFrameWith(400))
	n.handle(op{T: "deaf"})
	if m.takeFrameFloat(&sum) {
		t.Fatal("pre-deaf buffered mic/sound audio leaked through")
	}
	if n.sourceGain("p", audioKindMic) != 150 || n.sourceGain("p", audioKindSound) != 60 {
		t.Fatalf("deaf changed per-peer gains: mic=%d sound=%d", n.sourceGain("p", audioKindMic), n.sourceGain("p", audioKindSound))
	}
	n.handle(op{T: "deaf"})
	m.enqueue(mic, makeFrameWith(1000))
	m.enqueue(sound, makeFrameWith(400))
	if !m.takeFrameFloat(&sum) {
		t.Fatal("expected a mixed frame after undeafening")
	}
	if want := expectedPeerSample(150, 60); !nearFloat32(sum[0], want) {
		t.Fatalf("post-deaf mix = %v, want %v", sum[0], want)
	}
}

// TestNativeVolumeProtocolByKind covers the control state for both new kind
// messages and the legacy message without a kind: each updates exactly one
// kind, values clamp to 0..200, unknown kinds stay on the microphone path, and
// empty ids are ignored.
func TestNativeVolumeProtocolByKind(t *testing.T) {
	n := &nativeCall{}
	if got := n.sourceGain("p", audioKindMic); got != 100 {
		t.Fatalf("default mic gain = %d, want 100", got)
	}
	if got := n.sourceGain("p", audioKindSound); got != 100 {
		t.Fatalf("default sound gain = %d, want 100", got)
	}

	// Legacy rc.14 message (no kind) is the microphone/voice gain only.
	n.handle(op{T: "volume", ID: "p", Volume: 130})
	if n.peerVolume["p"] != 130 {
		t.Fatalf("legacy volume stored mic=%d, want 130", n.peerVolume["p"])
	}
	if _, ok := n.soundVolume["p"]; ok {
		t.Fatalf("legacy volume must not create a sound entry: %v", n.soundVolume)
	}
	if got := n.sourceGain("p", audioKindSound); got != 100 {
		t.Fatalf("legacy volume changed sound gain to %d", got)
	}

	// Explicit kind:"mic" touches only the mic map.
	n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: 80})
	if n.peerVolume["p"] != 80 || n.sourceGain("p", audioKindMic) != 80 {
		t.Fatalf("mic message: stored=%d effective=%d, want 80", n.peerVolume["p"], n.sourceGain("p", audioKindMic))
	}
	if _, ok := n.soundVolume["p"]; ok {
		t.Fatalf("mic message must not create a sound entry: %v", n.soundVolume)
	}

	// Explicit kind:"sound" touches only the sound map.
	n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: 60})
	if n.soundVolume["p"] != 60 || n.sourceGain("p", audioKindSound) != 60 {
		t.Fatalf("sound message: stored=%d effective=%d, want 60", n.soundVolume["p"], n.sourceGain("p", audioKindSound))
	}
	if n.peerVolume["p"] != 80 || n.sourceGain("p", audioKindMic) != 80 {
		t.Fatalf("sound message changed mic: stored=%d effective=%d, want 80", n.peerVolume["p"], n.sourceGain("p", audioKindMic))
	}

	// Both kinds clamp out-of-range values to 0..200.
	for _, tc := range []struct {
		in   int
		want int
	}{{-20, 0}, {0, 0}, {100, 100}, {200, 200}, {999, 200}} {
		n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: tc.in})
		if n.soundVolume["p"] != tc.want || n.sourceGain("p", audioKindSound) != tc.want {
			t.Errorf("sound volume=%d: stored=%d effective=%d, want %d", tc.in, n.soundVolume["p"], n.sourceGain("p", audioKindSound), tc.want)
		}
		if n.peerVolume["p"] != 80 {
			t.Errorf("sound volume=%d changed mic to %d", tc.in, n.peerVolume["p"])
		}
	}
	n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: 60})
	for _, tc := range []struct {
		in   int
		want int
	}{{-20, 0}, {0, 0}, {200, 200}, {999, 200}} {
		n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: tc.in})
		if n.peerVolume["p"] != tc.want || n.sourceGain("p", audioKindMic) != tc.want {
			t.Errorf("mic volume=%d: stored=%d effective=%d, want %d", tc.in, n.peerVolume["p"], n.sourceGain("p", audioKindMic), tc.want)
		}
		if n.soundVolume["p"] != 60 {
			t.Errorf("mic volume=%d changed sound to %d", tc.in, n.soundVolume["p"])
		}
	}

	// Unknown kinds (and "SOUND" case variants) are normalized: only exact
	// "sound" selects shared sound; an unknown kind stays on the legacy mic path.
	n.handle(op{T: "volume", ID: "p", Kind: "weird", Volume: 77})
	if n.peerVolume["p"] != 77 || n.soundVolume["p"] != 60 {
		t.Fatalf("unknown kind: mic=%d sound=%d, want 77/60", n.peerVolume["p"], n.soundVolume["p"])
	}
	n.handle(op{T: "volume", ID: "p", Kind: "SOUND", Volume: 55})
	if n.soundVolume["p"] != 55 || n.peerVolume["p"] != 77 {
		t.Fatalf("uppercase kind: mic=%d sound=%d, want 77/55", n.peerVolume["p"], n.soundVolume["p"])
	}

	// Empty id is ignored for both kinds.
	n.handle(op{T: "volume", ID: "", Kind: "sound", Volume: 10})
	if _, ok := n.soundVolume[""]; ok {
		t.Fatal("empty id created a sound entry")
	}
	if len(n.soundVolume) != 1 || len(n.peerVolume) != 1 {
		t.Fatalf("unexpected peer state: mic=%v sound=%v", n.peerVolume, n.soundVolume)
	}
}

// TestNativeMuteProtocolAndRestore covers the dedicated {t:"mute"} message:
// sound mute is an overlay independent of the global deaf flag and of the mic
// gain, the remembered volume survives both muting and volume changes while
// muted, unmuting restores it, and the symmetric kind:"mic" overlay behaves the
// same way for voice.
func TestNativeMuteProtocolAndRestore(t *testing.T) {
	n := &nativeCall{}

	// Mute an untouched peer: effective 0, remembered default 100, mic/deaf
	// untouched.
	n.handle(op{T: "mute", ID: "p", Kind: "sound", Muted: true})
	if !n.soundMuted["p"] {
		t.Fatal("sound mute flag was not stored")
	}
	if got := n.sourceGain("p", audioKindSound); got != 0 {
		t.Fatalf("muted sound gain = %d, want 0", got)
	}
	if n.peerVolumeLocked("p", audioKindSound) != 100 {
		t.Fatalf("muted remembered volume = %d, want default 100", n.peerVolumeLocked("p", audioKindSound))
	}
	if got := n.sourceGain("p", audioKindMic); got != 100 {
		t.Fatalf("sound mute changed mic gain to %d", got)
	}
	if n.muted || n.mutedSink.Load() {
		t.Fatal("sound mute must not toggle the global deaf sink")
	}

	// Changing the sound volume while muted updates the remembered level but
	// playback stays silent; mic volume stays independent.
	n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: 80})
	if n.soundVolume["p"] != 80 {
		t.Fatalf("sound volume while muted = %d, want 80", n.soundVolume["p"])
	}
	if got := n.sourceGain("p", audioKindSound); got != 0 {
		t.Fatalf("muted sound gain after volume change = %d, want 0", got)
	}
	n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: 150})
	if got := n.sourceGain("p", audioKindMic); got != 150 {
		t.Fatalf("mic gain = %d, want 150", got)
	}

	// Unmute restores the remembered 80% (not 100%), leaving the mic alone.
	n.handle(op{T: "mute", ID: "p", Kind: "sound", Muted: false})
	if _, ok := n.soundMuted["p"]; ok {
		t.Fatal("sound mute flag was not cleared")
	}
	if got := n.sourceGain("p", audioKindSound); got != 80 {
		t.Fatalf("unmuted sound gain = %d, want remembered 80", got)
	}
	if got := n.sourceGain("p", audioKindMic); got != 150 {
		t.Fatalf("sound unmute changed mic gain to %d", got)
	}

	// Mic mute overlay: only voice goes silent; sound keeps playing at 80%.
	n.handle(op{T: "mute", ID: "p", Kind: "mic", Muted: true})
	if got := n.sourceGain("p", audioKindMic); got != 0 {
		t.Fatalf("muted mic gain = %d, want 0", got)
	}
	if got := n.sourceGain("p", audioKindSound); got != 80 {
		t.Fatalf("mic mute changed sound gain to %d, want 80", got)
	}
	n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: 120})
	if got := n.sourceGain("p", audioKindMic); got != 0 {
		t.Fatalf("mic gain while muted = %d, want 0", got)
	}
	n.handle(op{T: "mute", ID: "p", Kind: "mic", Muted: false})
	if got := n.sourceGain("p", audioKindMic); got != 120 {
		t.Fatalf("unmuted mic gain = %d, want remembered 120", got)
	}
	if got := n.sourceGain("p", audioKindSound); got != 80 {
		t.Fatalf("mic unmute changed sound gain to %d, want 80", got)
	}

	// A mute without a kind follows the same legacy default as volume: mic.
	n.handle(op{T: "mute", ID: "q", Muted: true})
	if !n.micMuted["q"] || n.sourceGain("q", audioKindMic) != 0 {
		t.Fatal("mute without kind did not apply to the mic path")
	}
	if n.sourceGain("q", audioKindSound) != 100 {
		t.Fatalf("legacy mute changed sound gain to %d", n.sourceGain("q", audioKindSound))
	}

	// Empty ids are ignored; an explicit unmute of an unknown peer is harmless.
	before := len(n.soundMuted) + len(n.micMuted)
	n.handle(op{T: "mute", ID: "", Kind: "sound", Muted: true})
	n.handle(op{T: "mute", ID: "ghost", Kind: "sound", Muted: false})
	if got := len(n.soundMuted) + len(n.micMuted); got != before {
		t.Fatalf("empty/unmute-unknown changed mute map size from %d to %d", before, got)
	}
	if n.sourceGain("ghost", audioKindSound) != 100 {
		t.Fatalf("unknown peer sound gain = %d, want 100", n.sourceGain("ghost", audioKindSound))
	}
}

// TestNativeVolumeMuteJSONDecoding sends the exact lowercase JSON written by
// SoundIsle.cs (JavaScriptSerializer) through encoding/json into op and then
// through the real handle path, in both normal and --simulate modes. This
// closes the C# -> JSON -> Go field-name gap for kind/muted without relying on
// real devices: --simulate only changes the capture/playout paths, never this
// control state.
func TestNativeVolumeMuteJSONDecoding(t *testing.T) {
	// Decode-only assertions, including that "muted" never leaks into the legacy
	// Value/hold field used by the settings message.
	var soundVolume op
	if err := json.Unmarshal([]byte(`{"t":"volume","id":"peer","kind":"sound","volume":80}`), &soundVolume); err != nil {
		t.Fatalf("decode sound volume JSON: %v", err)
	}
	if soundVolume.T != "volume" || soundVolume.ID != "peer" || soundVolume.Kind != "sound" || soundVolume.Volume != 80 || soundVolume.Muted {
		t.Fatalf("decoded sound volume = %+v", soundVolume)
	}
	var soundMute op
	if err := json.Unmarshal([]byte(`{"t":"mute","id":"peer","kind":"sound","muted":true}`), &soundMute); err != nil {
		t.Fatalf("decode sound mute JSON: %v", err)
	}
	if soundMute.T != "mute" || soundMute.ID != "peer" || soundMute.Kind != "sound" || !soundMute.Muted || soundMute.Volume != 0 || soundMute.Value {
		t.Fatalf("decoded sound mute = %+v", soundMute)
	}
	var micVolume op
	if err := json.Unmarshal([]byte(`{"t":"volume","id":"peer","kind":"mic","volume":130}`), &micVolume); err != nil {
		t.Fatalf("decode mic volume JSON: %v", err)
	}
	if micVolume.T != "volume" || micVolume.Kind != "mic" || micVolume.Volume != 130 || micVolume.Muted {
		t.Fatalf("decoded mic volume = %+v", micVolume)
	}
	var legacy op
	if err := json.Unmarshal([]byte(`{"t":"volume","id":"peer","volume":70}`), &legacy); err != nil {
		t.Fatalf("decode legacy volume JSON: %v", err)
	}
	if legacy.T != "volume" || legacy.ID != "peer" || legacy.Kind != "" || legacy.Volume != 70 || legacy.Muted {
		t.Fatalf("decoded legacy volume = %+v", legacy)
	}
	var unmute op
	if err := json.Unmarshal([]byte(`{"t":"mute","id":"peer","kind":"sound","muted":false}`), &unmute); err != nil {
		t.Fatalf("decode unmute JSON: %v", err)
	}
	if unmute.T != "mute" || unmute.Kind != "sound" || unmute.Muted {
		t.Fatalf("decoded unmute = %+v", unmute)
	}

	for _, simulate := range []bool{false, true} {
		t.Run(fmt.Sprintf("simulate=%v", simulate), func(t *testing.T) {
			n := &nativeCall{test: simulate}

			// Legacy message: mic only, sound stays at its 100% default.
			n.handle(legacy)
			if n.peerVolume["peer"] != 70 || n.sourceGain("peer", audioKindMic) != 70 {
				t.Fatalf("legacy JSON: mic=%d effective=%d, want 70", n.peerVolume["peer"], n.sourceGain("peer", audioKindMic))
			}
			if n.sourceGain("peer", audioKindSound) != 100 {
				t.Fatalf("legacy JSON changed sound gain to %d", n.sourceGain("peer", audioKindSound))
			}

			// New mic message: still mic only.
			n.handle(micVolume)
			if n.peerVolume["peer"] != 130 || n.sourceGain("peer", audioKindMic) != 130 {
				t.Fatalf("mic JSON: mic=%d effective=%d, want 130", n.peerVolume["peer"], n.sourceGain("peer", audioKindMic))
			}
			if n.sourceGain("peer", audioKindSound) != 100 {
				t.Fatalf("mic JSON changed sound gain to %d", n.sourceGain("peer", audioKindSound))
			}

			// New sound message: sound only, mic keeps 130.
			n.handle(soundVolume)
			if n.soundVolume["peer"] != 80 || n.sourceGain("peer", audioKindSound) != 80 {
				t.Fatalf("sound JSON: sound=%d effective=%d, want 80", n.soundVolume["peer"], n.sourceGain("peer", audioKindSound))
			}
			if n.peerVolume["peer"] != 130 || n.sourceGain("peer", audioKindMic) != 130 {
				t.Fatalf("sound JSON changed mic: stored=%d effective=%d, want 130", n.peerVolume["peer"], n.sourceGain("peer", audioKindMic))
			}

			// Sound mute: only sound goes silent, remembered 80% kept.
			n.handle(soundMute)
			if n.sourceGain("peer", audioKindSound) != 0 {
				t.Fatalf("sound mute JSON: effective sound=%d, want 0", n.sourceGain("peer", audioKindSound))
			}
			if n.peerVolumeLocked("peer", audioKindSound) != 80 {
				t.Fatalf("sound mute JSON forgot volume: remembered=%d, want 80", n.peerVolumeLocked("peer", audioKindSound))
			}
			if n.sourceGain("peer", audioKindMic) != 130 {
				t.Fatalf("sound mute JSON changed mic to %d", n.sourceGain("peer", audioKindMic))
			}

			// Unmute: restores the remembered 80%.
			n.handle(unmute)
			if n.sourceGain("peer", audioKindSound) != 80 {
				t.Fatalf("unmute JSON restored %d, want 80", n.sourceGain("peer", audioKindSound))
			}

			// A settings message carrying "muted" must not leak into hold/agc or
			// the per-peer maps.
			var settings op
			if err := json.Unmarshal([]byte(`{"t":"settings","volume":100,"gate":-48,"value":false,"muted":true,"agc":false}`), &settings); err != nil {
				t.Fatalf("decode settings JSON: %v", err)
			}
			n.handle(settings)
			if n.hold || n.agc.Load() || n.gain.Load() != 100 || n.threshold.Load() != -48 {
				t.Fatalf("settings with muted field: hold=%v agc=%v gain=%d gate=%d", n.hold, n.agc.Load(), n.gain.Load(), n.threshold.Load())
			}
			if n.sourceGain("peer", audioKindSound) != 80 || n.sourceGain("peer", audioKindMic) != 130 {
				t.Fatal("settings message changed per-peer playback state")
			}
		})
	}
}

// captureControlEvents runs fn with os.Stdout redirected to a pipe and decodes
// each emitted JSON line. emit is the only writer of these confirmation events
// and no test in this package runs in parallel, so the temporary swap is safe.
func captureControlEvents(t *testing.T, fn func()) []M {
	t.Helper()
	old := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatalf("create pipe: %v", err)
	}
	os.Stdout = w
	defer func() { os.Stdout = old }()
	fn()
	if err := w.Close(); err != nil {
		t.Fatalf("close pipe writer: %v", err)
	}
	os.Stdout = old
	data, err := io.ReadAll(r)
	r.Close()
	if err != nil {
		t.Fatalf("read pipe: %v", err)
	}
	var events []M
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		if line == "" {
			continue
		}
		var m M
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("decode emitted event %q: %v", line, err)
		}
		events = append(events, m)
	}
	return events
}

// TestVolumeMuteConfirmationEvents pins the additive confirmation schema emitted
// by the real handle path: legacy {t,id,value} stays on volume events, while
// kind/volume/muted let the rc.15 C# UI update the correct per-peer state. Mute
// confirmations carry the remembered volume.
func TestVolumeMuteConfirmationEvents(t *testing.T) {
	n := &nativeCall{}
	events := captureControlEvents(t, func() {
		n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: 80})
		n.handle(op{T: "mute", ID: "p", Kind: "sound", Muted: true})
		n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: 130})
		n.handle(op{T: "volume", ID: "p", Volume: 70}) // legacy, no kind
		n.handle(op{T: "mute", ID: "p", Kind: "mic", Muted: false})
		n.handle(op{T: "mute", ID: "p", Kind: "sound", Muted: false})
	})
	if len(events) != 6 {
		t.Fatalf("emitted %d events, want 6: %v", len(events), events)
	}
	// 0: sound volume 80, unmuted, additive fields + legacy value.
	e := events[0]
	if e["t"] != "volume" || e["id"] != "p" || e["kind"] != "sound" || e["volume"] != float64(80) || e["value"] != float64(80) || e["muted"] != false {
		t.Fatalf("sound volume event = %v", e)
	}
	// 1: sound mute true; remembered volume 80; no value confusion.
	e = events[1]
	if e["t"] != "mute" || e["id"] != "p" || e["kind"] != "sound" || e["muted"] != true || e["volume"] != float64(80) {
		t.Fatalf("sound mute event = %v", e)
	}
	// 2: mic volume 130.
	e = events[2]
	if e["t"] != "volume" || e["kind"] != "mic" || e["volume"] != float64(130) || e["value"] != float64(130) || e["muted"] != false {
		t.Fatalf("mic volume event = %v", e)
	}
	// 3: legacy volume without kind reports kind:"mic" and keeps {t,id,value}.
	e = events[3]
	if e["t"] != "volume" || e["id"] != "p" || e["kind"] != "mic" || e["volume"] != float64(70) || e["value"] != float64(70) || e["muted"] != false {
		t.Fatalf("legacy volume event = %v", e)
	}
	// 4: mic unmute confirmation (kind mic, volume 70).
	e = events[4]
	if e["t"] != "mute" || e["kind"] != "mic" || e["muted"] != false || e["volume"] != float64(70) {
		t.Fatalf("mic unmute event = %v", e)
	}
	// 5: sound unmute restores remembered 80, not mic 70.
	e = events[5]
	if e["t"] != "mute" || e["kind"] != "sound" || e["muted"] != false || e["volume"] != float64(80) {
		t.Fatalf("sound unmute event = %v", e)
	}
}

// TestPeerAudioStateClearedOnLeftAndOffline pins the reset semantics: "left"
// drops only the departed peer's gains/mutes, going offline clears every
// peer's state, and late mixer reads fall back to 100% / unmuted defaults. It
// also checks the maps remain usable for the next session.
func TestPeerAudioStateClearedOnLeftAndOffline(t *testing.T) {
	n := &nativeCall{}
	n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: 150})
	n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: 60})
	n.handle(op{T: "mute", ID: "p", Kind: "sound", Muted: true})
	n.handle(op{T: "volume", ID: "q", Kind: "mic", Volume: 120})
	n.handle(op{T: "volume", ID: "q", Kind: "sound", Volume: 70})

	// The server reports p left: p returns to defaults, q keeps its settings.
	n.receive(M{"t": "left", "id": "p"}, op{})
	if len(n.peerVolume) != 1 || len(n.soundVolume) != 1 || len(n.soundMuted) != 0 {
		t.Fatalf("after left: mic=%v sound=%v muted=%v", n.peerVolume, n.soundVolume, n.soundMuted)
	}
	if n.sourceGain("p", audioKindMic) != 100 || n.sourceGain("p", audioKindSound) != 100 {
		t.Fatalf("departed peer not reset: mic=%d sound=%d", n.sourceGain("p", audioKindMic), n.sourceGain("p", audioKindSound))
	}
	if n.sourceGain("q", audioKindMic) != 120 || n.sourceGain("q", audioKindSound) != 70 {
		t.Fatalf("left cleared another peer: mic=%d sound=%d", n.sourceGain("q", audioKindMic), n.sourceGain("q", audioKindSound))
	}

	// Going offline clears everything; a late mixer read sees defaults.
	n.bye()
	if len(n.peerVolume) != 0 || len(n.micMuted) != 0 || len(n.soundVolume) != 0 || len(n.soundMuted) != 0 {
		t.Fatalf("after offline: mic=%v micMuted=%v sound=%v soundMuted=%v", n.peerVolume, n.micMuted, n.soundVolume, n.soundMuted)
	}
	if n.sourceGain("q", audioKindMic) != 100 || n.sourceGain("q", audioKindSound) != 100 {
		t.Fatalf("offline did not restore defaults: mic=%d sound=%d", n.sourceGain("q", audioKindMic), n.sourceGain("q", audioKindSound))
	}

	// The maps are reusable for the next session without stale values.
	n.handle(op{T: "volume", ID: "q", Kind: "sound", Volume: 45})
	if got := n.sourceGain("q", audioKindSound); got != 45 {
		t.Fatalf("sound gain after rejoin = %d, want 45", got)
	}
	if got := n.sourceGain("q", audioKindMic); got != 100 {
		t.Fatalf("mic gain after rejoin = %d, want default 100", got)
	}
}

// TestPeerAudioStateConcurrentMixAndControl exercises the volumeMu contract:
// control messages write the per-kind maps while the real mixer reads them for
// 20 ms frames. Run with -count=5 (and -race where available) to catch data
// races; every mixed sample must stay bounded, no goroutine may panic, and the
// final known settings must be exact.
func TestPeerAudioStateConcurrentMixAndControl(t *testing.T) {
	n := &nativeCall{}
	m := &audioMix{sources: make(map[*audioSource]bool), n: n}
	mic := &audioSource{id: "p", kind: audioKindMic}
	sound := &audioSource{id: "p", kind: audioKindSound}
	var bad atomic.Int64
	var frames atomic.Int64

	stop := make(chan struct{})
	var mixWG, writers sync.WaitGroup
	mixWG.Add(1)
	go func() {
		defer mixWG.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			m.enqueue(mic, makeFrameWith(1000))
			m.enqueue(sound, makeFrameWith(400))
			var sum [audioOutFrameSamples]float32
			if m.takeFrameFloat(&sum) {
				frames.Add(1)
				// Max possible mix: 200% * (1000 + 400) / 32768, well under 1.0.
				for _, v := range sum {
					if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) || v < -1 || v > 1 {
						bad.Add(1)
					}
				}
			}
		}
	}()
	// Writer 1: alternating mic/sound volume commands across the whole range.
	writers.Add(2)
	go func() {
		defer writers.Done()
		for i := 0; i < 120; i++ {
			kind := audioKindMic
			if i%2 == 1 {
				kind = audioKindSound
			}
			n.handle(op{T: "volume", ID: "p", Kind: kind, Volume: (i * 37) % 240})
		}
	}()
	// Writer 2: mute toggles on both kinds and deaf toggles.
	go func() {
		defer writers.Done()
		for i := 0; i < 60; i++ {
			kind := audioKindSound
			if i%2 == 1 {
				kind = audioKindMic
			}
			n.handle(op{T: "mute", ID: "p", Kind: kind, Muted: i%2 == 0})
			if i%10 == 0 {
				n.handle(op{T: "deaf"})
			}
		}
	}()
	// The mixer goroutine runs until stop closes; wait for the two writers first
	// so the final state is deterministic.
	writers.Wait()
	close(stop)
	mixWG.Wait()
	if bad.Load() != 0 {
		t.Fatalf("%d mixed samples were out of range", bad.Load())
	}
	if frames.Load() == 0 {
		t.Fatal("mixer never produced a frame during the concurrent run")
	}
	// The state must still be exact and usable after the race: set known
	// settings, unmute both kinds, undeafen, and verify the effective gains.
	if n.mutedSink.Load() {
		n.handle(op{T: "deaf"})
	}
	n.handle(op{T: "volume", ID: "p", Kind: "mic", Volume: 60})
	n.handle(op{T: "volume", ID: "p", Kind: "sound", Volume: 40})
	n.handle(op{T: "mute", ID: "p", Kind: "mic", Muted: false})
	n.handle(op{T: "mute", ID: "p", Kind: "sound", Muted: false})
	if got := n.sourceGain("p", audioKindMic); got != 60 {
		t.Fatalf("final mic gain = %d, want 60", got)
	}
	if got := n.sourceGain("p", audioKindSound); got != 40 {
		t.Fatalf("final sound gain = %d, want 40", got)
	}
	for _, v := range []int{n.peerVolume["p"], n.soundVolume["p"]} {
		if v < audioGainMin || v > audioGainMax {
			t.Fatalf("stored gain out of range after concurrent run: %d", v)
		}
	}
}
