//go:build windows && soundnative

// Native echo cancellation, noise suppression and echo-reference alignment for
// SoundIsle's 48 kHz mono call audio (20 ms / 960-sample frames).
//
// This file is intentionally self-contained behind two types:
//
//   - echoReference keeps the frames the speaker path handed to waveOut and
//     maps a microphone capture time to the far-end frame that best matches
//     what the microphone can be hearing right now (about 80 ms of output
//     latency compensation).
//   - echoProcessor removes the echo of that far-end signal from the
//     microphone, then suppresses noise and residual echo. It is the only
//     place that knows how the DSP is implemented.
//
// The DSP is github.com/androiddrew/go-speexdsp v0.2.0 (BSD-3-Clause), a pure
// Go port of the SpeexDSP 1.2.1 echo canceller (MDF adaptive filter, float
// build) and preprocessor (Ephraim-Malah noise suppression, residual echo
// suppression, optional AGC). It needs no cgo and starts no goroutines, so it
// builds without a C++ toolchain. It is NOT WebRTC APM: there is no AEC3 and
// no AGC2 here. If a future build can ship WebRTC's audio processing module,
// replacing echoProcessor's internals (and keeping the API below) is enough;
// nothing else in the app depends on SpeexDSP.
//
// # Echo reference and output latency
//
// native-app/app/audio_native_windows.go hands each final PCM16 frame to
// waveOut and pushes that same frame here at hand-off time. waveOut keeps up
// to four 20 ms blocks in flight before the driver's own latency, so the
// microphone hears a frame roughly 80-160 ms after Push. FrameAt(t) returns
// the newest frame pushed no later than t-80 ms, so the reference stream is
// already shifted by audioEchoReferenceDelay (80 ms) and the caller must pass
// the raw microphone capture time with no further offset.
//
// The adaptive filter then models the remaining delay plus the room response.
// audioEchoFilterSamples is 300 ms, so the total of (real output latency -
// 80 ms) and the audible room tail must fit in 300 ms; with a short tail that
// means real output latencies of roughly 80-380 ms. The compensation is
// deliberately the low end of that range: a reference frame that is *newer*
// than the echo cannot be used by a causal adaptive filter. If the real
// speaker path ever runs with less than 80 ms latency, lower
// audioEchoReferenceDelay; do not raise it without checking the measured
// latency.
//
// A frame pushed at at is mapped to capture times from at+80 ms until a newer
// frame takes over. If no frame has been pushed for a while, the last one
// stays valid for audioEchoReferenceStale (150 ms) beyond that, so the tail
// of the last played frame is still cancelled; after that FrameAt returns
// zeros. That keeps the AEC from adapting against a stale reference once
// playback has stopped. The ring holds the last 16 frames (about 31 KB), so
// memory is bounded regardless of call length.
//
// # Processing chain and latency
//
// Process consumes one microphone frame and the aligned reference frame:
//
//	PCM16 mic + PCM16 played
//	  -> echo.Canceller  (linear AEC, 300 ms adaptive path; bypassed when
//	                      played is all zeros, see below)
//	  -> preprocess.Preprocessor (noise suppression + residual echo suppression)
//	  -> PCM16
//
// The SpeexDSP canceller passes the microphone through a DC notch (and
// pre-emphasis/de-emphasis) even when its far-end reference is silent, which
// audibly dulls near-end speech when there is nothing to cancel: on the
// synthetic near-end-only test the output correlates 0.90 with the talker
// through the canceller vs 0.97 without it. Therefore, when the reference
// frame is entirely zero, Process still calls the canceller so its far-end
// history and learned path advance in step with the microphone, but it feeds
// the raw microphone frame (not the canceller's output) to the linked
// preprocessor. Noise suppression and residual echo suppression still run;
// only the canceller's always-on notch is skipped. A room tail from audio
// that stopped more than the reference hold (80 ms + 150 ms) ago is no longer
// cancelled (only residual echo/noise suppression covers what is left); this
// is one of the known limits of a fixed 150 ms hold. When any sample of
// played is non-zero the canceller output is used as usual. This is a policy
// in echoProcessor, not a change to SpeexDSP.
//
// Automatic gain control is disabled by default (Config.AGC false). The
// downstream chain already applies manual gain, compression and limiting;
// stacking Speex's AGC on top can pump and fight those stages. rc.10 exposes it
// as an explicit, default-off experimental setting for quiet microphones via
// newEchoProcessorWithAGC / SetAGC; the default remains off. The preprocessor
// also runs residual echo suppression: it is linked to
// the same canceller and attenuates what the linear filter left behind
// (EchoSuppressDB 40 when the near end is silent, EchoSuppressActiveDB 15
// while it talks). Noise suppression is capped at 15 dB.
//
// Latency: the SpeexDSP preprocessor overlaps each frame with the previous
// one, so its output (and therefore Process's output) lags its input by
// exactly one frame = 20 ms / 960 samples. The AEC itself does not add
// alignment delay beyond the causal filter tail; its output is aligned with
// the microphone. Callers that need sample-accurate alignment must shift the
// output of frame k back by one frame, or simply accept the extra 20 ms:
// audio_native_windows.go encodes each output frame as the voice packet for
// that instant. TestEchoProcessorLatency pins this down.
//
// Process is strict: both frames must be exactly 960 samples. Passing zeros
// for played when the speaker is silent is valid. A frame with the wrong
// length returns an error before any DSP state is touched, and the next valid
// call works normally. Sample values are int16 and therefore always finite;
// full-scale boundaries (-32768/32767) are handled. The returned slice is
// freshly allocated, exactly 960 samples, and belongs to the caller.
//
// Concurrency: echoReference is safe for concurrent Push and FrameAt calls
// (the playback goroutine pushes while the capture goroutine reads).
// echoProcessor is also mutex-protected, although it is designed to be driven
// by the single capture goroutine. Neither starts goroutines; Close is
// idempotent, releases the DSP state and makes later Process calls return an
// error.
package main

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"

	"github.com/androiddrew/go-speexdsp/echo"
	"github.com/androiddrew/go-speexdsp/preprocess"
)

// audioEchoFrameSamples is the fixed 20 ms frame size at 48 kHz used by the
// echo path. It must match the native audio mixer/output and Opus frame size.
const audioEchoFrameSamples = audioOutFrameSamples

const (
	audioEchoSampleRate = 48000
	// echoFullScale maps float32 [-1, 1] samples to 16-bit units. The
	// go-speexdsp preprocessor and canceller saturate their output to the
	// int16 range, so the int16 -> float32 -> int16 round trip is lossless up
	// to rounding.
	echoFullScale = 32768.0

	// audioEchoReferenceDelay compensates the output path latency from
	// waveOut hand-off to the microphone: FrameAt(t) returns the newest frame
	// pushed at or before t-80 ms. See the file comment for why this is a
	// lower bound and how the 300 ms adaptive filter covers the rest.
	audioEchoReferenceDelay = 80 * time.Millisecond
	// audioEchoReferenceStale is how long after its compensated time the last
	// pushed frame remains usable as a reference when no newer frame arrives.
	// Older frames indicate playback stopped; FrameAt then returns zeros.
	audioEchoReferenceStale = 150 * time.Millisecond
	// audioEchoReferenceSlots bounds the reference ring. 16 frames = 320 ms,
	// enough to cover delay + stale (230 ms) with margin, at about 31 KB.
	audioEchoReferenceSlots = 16

	// audioEchoFilterSamples is the modelled echo path after reference
	// alignment: 15 frames = 300 ms. With the 80 ms reference compensation
	// this covers real speaker-to-mic latencies of roughly 80-380 ms plus the
	// room response.
	audioEchoFilterSamples = 15 * audioEchoFrameSamples

	// Preprocessor settings. Upstream limits are 15 dB noise attenuation,
	// 40 dB residual echo attenuation while the near end is silent and 15 dB
	// while it talks. AGC stays off by default (see file comment); the app's
	// optional experimental AGC setting builds the processor with it enabled.
	audioEchoNoiseSuppressDB      = 15
	audioEchoEchoSuppressDB       = 40
	audioEchoEchoSuppressActiveDB = 15
)

var (
	// errEchoClosed reports use of a processor after Close (or a nil one).
	errEchoClosed = errors.New("audio echo processor is closed")
	// errEchoInput reports Process frames that are not both 960 samples.
	errEchoInput = errors.New("audio echo processor needs two 960-sample frames")
)

// echoReferenceFrame is one 20 ms far-end frame and the moment it was handed
// to the speaker path. pcm is stored by value so callers can reuse their
// buffers and can never alias the ring.
type echoReferenceFrame struct {
	at  time.Time
	pcm [audioEchoFrameSamples]int16
}

// echoReference is a bounded, concurrency-safe ring of recently played output
// frames. Push is called from the playback goroutine; FrameAt is called from
// the capture goroutine. The zero value is not usable; call newEchoReference.
type echoReference struct {
	mu     sync.Mutex
	frames []echoReferenceFrame // sorted oldest to newest by at
}

// newEchoReference returns an empty reference buffer with the bounded ring
// already allocated.
func newEchoReference() *echoReference {
	return &echoReference{frames: make([]echoReferenceFrame, 0, audioEchoReferenceSlots)}
}

// Push records one played output frame at the moment it was handed to waveOut
// (or to whatever actually renders audio). The frame is copied, so the caller
// may reuse it immediately. A frame that is not exactly 960 samples is
// ignored and leaves the existing reference untouched: a malformed playback
// buffer must not poison alignment for the following frames. A zero at is
// treated as time.Now() so a forgotten timestamp cannot silently disable
// cancellation; real callers should pass the hand-off time explicitly.
//
// Out-of-order timestamps are kept sorted; a frame pushed later with an
// earlier timestamp simply joins at its place. Only the newest 16 timestamps
// are retained.
func (r *echoReference) Push(frame []int16, at time.Time) {
	if r == nil || len(frame) != audioEchoFrameSamples {
		return
	}
	if at.IsZero() {
		at = time.Now()
	}
	var next echoReferenceFrame
	next.at = at
	copy(next.pcm[:], frame)
	r.mu.Lock()
	defer r.mu.Unlock()
	// The normal case is strictly increasing timestamps: a plain append keeps
	// the sort allocation-free for the audio hot path. Equal timestamps also
	// append so the latest push wins. Out-of-order timestamps are inserted at
	// their sorted position.
	if n := len(r.frames); n == 0 || !next.at.Before(r.frames[n-1].at) {
		r.frames = append(r.frames, next)
	} else {
		idx := sort.Search(n, func(i int) bool { return r.frames[i].at.After(next.at) })
		r.frames = append(r.frames, echoReferenceFrame{})
		copy(r.frames[idx+1:], r.frames[idx:len(r.frames)-1])
		r.frames[idx] = next
	}
	if extra := len(r.frames) - audioEchoReferenceSlots; extra > 0 {
		r.frames = append(r.frames[:0], r.frames[extra:]...)
	}
}

// Reset drops every retained far-end frame. The output engine calls it when it
// releases a waveOut handle (device switch, failure, explicit fallback or idle
// release), so the capture side cannot align the echo canceller against audio
// that belonged to an old endpoint. Push and FrameAt remain usable afterwards,
// and a nil receiver is safe.
func (r *echoReference) Reset() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.frames = r.frames[:0]
	r.mu.Unlock()
}

// FrameAt returns the 960-sample reference frame aligned with a microphone
// frame captured at t. The internal 80 ms output-latency compensation is
// already applied: t is the raw capture timestamp and the caller must not
// subtract an offset itself.
//
// The result is always a fresh slice of length audioEchoFrameSamples. When no
// frame was pushed yet, when t is before the first frame's compensated time,
// or when the newest usable frame is older than the compensation plus the
// stale window, the result is all zeros. Zeros are a valid reference (silent
// playback) and let the AEC keep running without adapting to a wrong frame.
func (r *echoReference) FrameAt(t time.Time) []int16 {
	out := make([]int16, audioEchoFrameSamples)
	if r == nil {
		return out
	}
	target := t.Add(-audioEchoReferenceDelay)
	r.mu.Lock()
	defer r.mu.Unlock()
	// Newest frame whose hand-off time is at or before the compensated time.
	i := sort.Search(len(r.frames), func(i int) bool { return r.frames[i].at.After(target) }) - 1
	if i < 0 {
		return out
	}
	age := t.Sub(r.frames[i].at)
	if age < audioEchoReferenceDelay || age > audioEchoReferenceDelay+audioEchoReferenceStale {
		return out
	}
	copy(out, r.frames[i].pcm[:])
	return out
}

// echoProcessor removes echo, noise and residual echo from 48 kHz microphone
// frames using an aligned far-end reference. It is safe for concurrent use
// (mutex-protected) but is meant for one capture goroutine, like the audio
// pipeline it serves. Create it with newEchoProcessor and release it with
// Close; no goroutines are started.
type echoProcessor struct {
	mu        sync.Mutex
	closed    bool
	agc       bool
	canceller *echo.Canceller
	pre       *preprocess.Preprocessor
	micF      []float32 // scratch: current mic frame in [-1, 1]
	farF      []float32 // scratch: current far-end frame in [-1, 1]
	aecF      []float32 // scratch: canceller output in [-1, 1]
}

// newEchoProcessor creates the SpeexDSP echo canceller and preprocessor for
// 960-sample, 48 kHz mono frames with AGC off. Echo cancellation, noise
// suppression and residual echo suppression are on. It returns an error only
// if the fixed configuration is rejected, which the tests treat as a hard
// failure of the DSP dependency. No audio device or goroutine is touched.
func newEchoProcessor() (*echoProcessor, error) {
	return newEchoProcessorWithAGC(false)
}

// newEchoProcessorWithAGC is newEchoProcessor with the SpeexDSP AGC enabled or
// disabled from the start. The app builds it with the user's experimental AGC
// setting (default off); SetAGC can still change it later. Enabling AGC may
// raise the noise floor and works alongside the manual gain/compressor/limiter
// stages, so it is deliberately opt-in.
func newEchoProcessorWithAGC(agc bool) (*echoProcessor, error) {
	canceller, err := echo.New(audioEchoFrameSamples, audioEchoFilterSamples, audioEchoSampleRate)
	if err != nil {
		return nil, fmt.Errorf("audio echo canceller init: %w", err)
	}
	pre, err := newEchoPreprocessor(canceller, agc)
	if err != nil {
		return nil, fmt.Errorf("audio echo preprocessor init: %w", err)
	}
	return &echoProcessor{
		agc:       agc,
		canceller: canceller,
		pre:       pre,
		micF:      make([]float32, audioEchoFrameSamples),
		farF:      make([]float32, audioEchoFrameSamples),
		aecF:      make([]float32, audioEchoFrameSamples),
	}, nil
}

// newEchoPreprocessor builds the SpeexDSP preprocessor for the fixed
// SoundIsle frame format. It is linked to canceller so residual echo
// suppression sees the AEC's leak estimate; AGC is enabled only when agc is
// true.
func newEchoPreprocessor(canceller *echo.Canceller, agc bool) (*preprocess.Preprocessor, error) {
	return preprocess.New(preprocess.Config{
		FrameSize:            audioEchoFrameSamples,
		SampleRate:           audioEchoSampleRate,
		NoiseSuppressDB:      audioEchoNoiseSuppressDB,
		EchoSuppressDB:       audioEchoEchoSuppressDB,
		EchoSuppressActiveDB: audioEchoEchoSuppressActiveDB,
		AGC:                  agc,
		Echo:                 canceller,
	})
}

// Process cleans one 20 ms frame. mic and played must both be exactly 960
// samples; played is the aligned reference from echoReference.FrameAt (zeros
// are valid when the speaker is silent). The result is a fresh 960-sample
// PCM16 frame with echo, noise and residual echo suppressed. AGC is applied
// only when the processor was created with newEchoProcessorWithAGC(true) or
// SetAGC(true) was called; the default remains off.
//
// When played is entirely zero the canceller is still advanced (so its echo
// path does not go stale), but its output is bypassed and the raw microphone
// goes to the preprocessor: there is nothing to cancel, and this avoids the
// canceller's DC notch dulling near-end speech. See the file comment.
//
// The output corresponds to the input frame one frame earlier (20 ms): the
// SpeexDSP preprocessor overlaps consecutive frames. See the file comment.
//
// Inputs are validated before the canceller or preprocessor sees anything.
// A wrong length returns an error and leaves the DSP state untouched, so the
// next valid frame is processed normally. After Close, Process returns
// errEchoClosed.
func (p *echoProcessor) Process(mic, played []int16) ([]int16, error) {
	if p == nil {
		return nil, errEchoClosed
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil, errEchoClosed
	}
	if len(mic) != audioEchoFrameSamples || len(played) != audioEchoFrameSamples {
		return nil, fmt.Errorf("%w: mic has %d samples, played has %d, want %d each",
			errEchoInput, len(mic), len(played), audioEchoFrameSamples)
	}
	// Convert both frames before touching the DSP. int16 values are finite
	// and map exactly into [-1, 1], so go-speexdsp's validation cannot reject
	// a frame here; if it ever does, its state is left unchanged and the next
	// call keeps working.
	for i, v := range mic {
		p.micF[i] = float32(v) / echoFullScale
	}
	farSilent := true
	for i, v := range played {
		p.farF[i] = float32(v) / echoFullScale
		if v != 0 {
			farSilent = false
		}
	}
	// Always advance the canceller so its far-end history and learned echo
	// path stay continuous across pauses. Its output stays in [-1, 1].
	if err := p.canceller.Cancel(p.micF, p.farF, p.aecF); err != nil {
		return nil, fmt.Errorf("audio echo canceller: %w", err)
	}
	// With a silent reference there is nothing to cancel, so skip the
	// canceller's always-on DC notch and hand the raw microphone frame to the
	// preprocessor (see the file comment). Noise and residual echo suppression
	// are still applied by the linked preprocessor.
	frame := p.aecF
	if farSilent {
		frame = p.micF
	}
	// Noise suppression + residual echo suppression; AGC only if explicitly
	// enabled. The preprocessor works in place and saturates to int16 range.
	if _, err := p.pre.Run(frame); err != nil {
		return nil, fmt.Errorf("audio echo preprocessor: %w", err)
	}
	out := make([]int16, audioEchoFrameSamples)
	for i, v := range frame {
		out[i] = echoPCM16(v)
	}
	return out, nil
}

// SetAGC turns the SpeexDSP automatic gain control on or off. It is off by
// default; the app's optional experimental AGC setting may enable it while its
// own manual gain, compression and limiter remain in the chain. Enabling or
// disabling rebuilds the preprocessor with the same canceller, so the learned
// echo path survives but the preprocessor's noise estimate starts over (a
// short re-adaptation). A no-op when the setting already has the requested
// value. It returns an error after Close.
func (p *echoProcessor) SetAGC(enabled bool) error {
	if p == nil {
		return errEchoClosed
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return errEchoClosed
	}
	if p.agc == enabled {
		return nil
	}
	pre, err := newEchoPreprocessor(p.canceller, enabled)
	if err != nil {
		return fmt.Errorf("audio echo preprocessor (AGC=%t): %w", enabled, err)
	}
	p.pre = pre
	p.agc = enabled
	return nil
}

// Close releases the DSP state. It is idempotent, safe on a nil receiver and
// safe to call concurrently with Process. After Close, Process and SetAGC
// return errEchoClosed. goroutines: none are created by the processor or the
// SpeexDSP packages it uses, so closing cannot leak any.
func (p *echoProcessor) Close() {
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return
	}
	p.closed = true
	p.pre = nil
	p.canceller = nil
	p.micF = nil
	p.farF = nil
	p.aecF = nil
}

// echoPCM16 rounds a go-speexdsp float sample in [-1, 1] (already saturated to
// the int16 range) to PCM16. The float build keeps sub-LSB precision; rounding
// here matches the rounding a 16-bit int16 pipeline would apply when writing
// the frame back for Opus.
func echoPCM16(v float32) int16 {
	scaled := math.Round(float64(v) * echoFullScale)
	if scaled > math.MaxInt16 {
		return math.MaxInt16
	}
	if scaled < math.MinInt16 {
		return math.MinInt16
	}
	return int16(scaled)
}
