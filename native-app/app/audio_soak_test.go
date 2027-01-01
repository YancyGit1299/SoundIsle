//go:build windows && soundnative

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

// NATIVE-SOAK-30M fake-engine part (phase 4b).
//
// TestNativeSoakFakeEngine is gated by SOUNDISLE_SOAK_SECONDS so the normal
// `go test ./...` run stays fast (it skips without the env var). With the env
// set, it runs the REAL playback/mixing/playout path for the requested
// wall-clock duration:
//
//   - audioMix.run() with the real outputEngine, playoutGovernor, 8-slot ring
//     (4 in-flight cap), 40 ms prebuffer, echo-reference publish/reset and
//     master soft limiter, driven by fake real-time waveOut devices;
//   - real inputEngine + record() for the microphone (fake real-time waveIn,
//     real micChain, real SpeexDSP AEC/NS with AGC off, real libopus encode)
//     and a real inputEngine for the raw/3 ear-monitor path;
//   - synthetic mic (500 Hz) and shared-sound (750 Hz) sources round-tripped
//     through the real bundled libopus encoders/decoders before entering the
//     mixer, plus a 1600 Hz monitor tone, so band-energy checks on the PCM
//     actually submitted to the fake output sink verify per-kind gains/mutes,
//     global deaf and the earbud path;
//   - scheduled real failures: write failure, queue-stall watchdog, default
//     device disappearance/default change, explicit-selection fallback,
//     open-failure backoff, AddBuffer failure, no-DONE watchdog, mic device
//     disappearance, monitor no-DONE, all-source underrun/prebuffer recovery,
//     source starvation, backlog burst and 5 s idle release.
//
// It never opens a real audio device, never plays an audible tone, never binds
// a network port and never modifies production defaults. The socket/SFU/RTP
// part of NATIVE-SOAK-30M is run separately by qa/native_soak.py.
//
// Env:
//
//	SOUNDISLE_SOAK_SECONDS    required to enable; e.g. 1800 for the full soak
//	SOUNDISLE_SOAK_OUT        file to write the JSON telemetry summary to
//	SOUNDISLE_SOAK_SAMPLE_MS  resource/state sample interval (default 10000)
//	SOUNDISLE_SOAK_LABEL      optional label recorded in the summary

const (
	soakEnvSeconds  = "SOUNDISLE_SOAK_SECONDS"
	soakEnvOut      = "SOUNDISLE_SOAK_OUT"
	soakEnvSampleMS = "SOUNDISLE_SOAK_SAMPLE_MS"
	soakEnvLabel    = "SOUNDISLE_SOAK_LABEL"
)

// --- JSON result types ------------------------------------------------------

type soakCheck struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail,omitempty"`
}

type bandCheck struct {
	State     string    `json:"state"`
	Cycle     int       `json:"cycle"`
	Skipped   bool      `json:"skipped,omitempty"`
	Reason    string    `json:"reason,omitempty"`
	OK        bool      `json:"ok"`
	Ratios    []float64 `json:"ratios,omitempty"`
	Expected  []string  `json:"expected,omitempty"`
	MicGain   int       `json:"micGain"`
	SoundGain int       `json:"soundGain"`
	Deaf      bool      `json:"deaf"`
	Samples   uint64    `json:"samples"`
	Detail    string    `json:"detail,omitempty"`
}

type faultResult struct {
	Name        string  `json:"name"`
	OK          bool    `json:"ok"`
	StartSec    float64 `json:"startSec"`
	EndSec      float64 `json:"endSec"`
	DurationSec float64 `json:"durationSec"`
	Detail      string  `json:"detail,omitempty"`
}

type busJSON struct {
	Frames         uint64  `json:"frames"`
	Samples        uint64  `json:"samples"`
	MixPeak        float64 `json:"mixPeak"`
	Peak           float64 `json:"peak"`
	RMS            float64 `json:"rms"`
	PeakDBFS       float64 `json:"peakDbfs"`
	RMSDBFS        float64 `json:"rmsDbfs"`
	LimitedSamples uint64  `json:"limitedSamples"`
	HardClip       uint64  `json:"hardClip"`
}

func busOf(s audioBusStats) busJSON {
	return busJSON{
		Frames:         s.Frames,
		Samples:        s.Samples,
		MixPeak:        s.MixPeak,
		Peak:           s.Peak,
		RMS:            s.RMS,
		PeakDBFS:       s.PeakDBFS(),
		RMSDBFS:        s.RMSDBFS(),
		LimitedSamples: s.LimitedSamples,
		HardClip:       s.HardClip,
	}
}

type gainState struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Volume    int    `json:"volume"`
	Muted     bool   `json:"muted"`
	Effective int    `json:"effective"`
}

type sourceState struct {
	Key             string `json:"key"`
	ID              string `json:"id,omitempty"`
	Kind            string `json:"kind,omitempty"`
	Monitor         bool   `json:"monitor,omitempty"`
	BufferedSamples int    `json:"bufferedSamples"`
}

type soakSample struct {
	TSec              float64                   `json:"tSec"`
	Goroutines        int                       `json:"goroutines"`
	HeapAllocMB       float64                   `json:"heapAllocMB"`
	HeapInuseMB       float64                   `json:"heapInuseMB"`
	HeapSysMB         float64                   `json:"heapSysMB"`
	StackInuseMB      float64                   `json:"stackInuseMB"`
	NumGC             uint32                    `json:"numGc"`
	BusFrames         uint64                    `json:"busFrames"`
	BusPeakDBFS       float64                   `json:"busPeakDbfs"`
	BusRMSDBFS        float64                   `json:"busRmsDbfs"`
	BusLimitedSamples uint64                    `json:"busLimitedSamples"`
	BusHardClip       uint64                    `json:"busHardClip"`
	SinkFrames        uint64                    `json:"sinkFrames"`
	SinkWriteFailures int                       `json:"sinkWriteFailures"`
	SinkQueue         int                       `json:"sinkQueue"`
	SinkOpen          bool                      `json:"sinkOpen"`
	Output            outputStateJSON           `json:"output"`
	Inputs            map[string]inputStateJSON `json:"inputs"`
	Sources           []sourceState             `json:"sources"`
	Gains             []gainState               `json:"gains"`
}

type finalState struct {
	Output          outputStateJSON                  `json:"output"`
	Inputs          map[string]inputStateJSON        `json:"inputs"`
	Bus             busJSON                          `json:"bus"`
	Sink            soakIOSnapshot                   `json:"sink"`
	Capture         map[string]soakCaptureIOSnapshot `json:"capture"`
	Sources         []sourceState                    `json:"sources"`
	Gains           []gainState                      `json:"gains"`
	MicReady        bool                             `json:"micReady"`
	MicWaiting      bool                             `json:"micWaiting"`
	OutputWaiting   bool                             `json:"outputWaiting"`
	Deaf            bool                             `json:"deaf"`
	Agc             bool                             `json:"agc"`
	BandPower       []float64                        `json:"bandPower"`
	BandRMSDBFS     float64                          `json:"bandRmsDbfs"`
	BandPeak        float64                          `json:"bandPeak"`
	MonitorEnqueued int64                            `json:"monitorEnqueuedFrames"`
}

type runtimeSummary struct {
	GoroutinesBaseline        int     `json:"goroutinesBaseline"`
	GoroutinesAfterShutdown   int     `json:"goroutinesAfterShutdown"`
	GoroutinesMax             int     `json:"goroutinesMax"`
	HeapAllocMBFinal          float64 `json:"heapAllocMBFinal"`
	HeapInuseMBFinal          float64 `json:"heapInuseMBFinal"`
	HeapSysMBFinal            float64 `json:"heapSysMBFinal"`
	StackInuseMBFinal         float64 `json:"stackInuseMBFinal"`
	NumGCFinal                uint32  `json:"numGcFinal"`
	MixRunGoroutinePersistent bool    `json:"mixRunGoroutinePersistent"`
	MaxSourceBufferedSamples  int     `json:"maxSourceBufferedSamples"`
	MaxQueuedBlocks           int     `json:"maxQueuedBlocks"`
}

type soakResult struct {
	OK                       bool                             `json:"ok"`
	Label                    string                           `json:"label,omitempty"`
	DurationRequestedSeconds float64                          `json:"durationRequestedSeconds"`
	DurationMeasuredSeconds  float64                          `json:"durationMeasuredSeconds"`
	StartedUTC               string                           `json:"startedUtc"`
	EndedUTC                 string                           `json:"endedUtc"`
	ShortMode                bool                             `json:"shortMode"`
	Failures                 []string                         `json:"failures"`
	Checks                   []soakCheck                      `json:"checks"`
	BandChecks               []bandCheck                      `json:"bandChecks"`
	Faults                   []faultResult                    `json:"faults"`
	Underruns                []soakUnderrunEvent              `json:"underruns"`
	RouteEvents              []soakRouteEvent                 `json:"routeEvents"`
	Notices                  []soakNotice                     `json:"notices"`
	OutputCounters           outputCounters                   `json:"outputCounters"`
	InputCounters            map[string]inputCounters         `json:"inputCounters"`
	Sink                     soakIOSnapshot                   `json:"sink"`
	Capture                  map[string]soakCaptureIOSnapshot `json:"capture"`
	Pipeline                 soakPipelineStats                `json:"pipeline"`
	Sources                  []soakSourceStats                `json:"sources"`
	Bus                      busJSON                          `json:"bus"`
	Final                    finalState                       `json:"final"`
	Samples                  []soakSample                     `json:"samples"`
	Runtime                  runtimeSummary                   `json:"runtime"`
}

// --- scenario definition ----------------------------------------------------

type bandRange struct {
	Band     int
	Min, Max float64
}

type soakAudioSetting struct {
	Name       string
	MicVol     int
	SoundVol   int
	MicMuted   bool
	SoundMuted bool
	Deaf       bool
	Expect     []bandRange
}

// Band indices: 0 = mic 500 Hz, 1 = shared sound 750 Hz, 2 = monitor 1600 Hz.
// Ranges are ratios against the first clean baseline measurement; the wide
// margins absorb Opus round-trip level differences (the ratios themselves are
// exact: 2x gain = 4x tone power, 50% gain = 0.25x, mute = 0).
var soakScenarioStates = []soakAudioSetting{
	{Name: "baseline", MicVol: 100, SoundVol: 100, Expect: []bandRange{{0, 0.55, 1.8}, {1, 0.55, 1.8}, {2, 0.55, 1.8}}},
	{Name: "mic200_sound50", MicVol: 200, SoundVol: 50, Expect: []bandRange{{0, 2.4, 6.5}, {1, 0.10, 0.45}, {2, 0.55, 1.8}}},
	{Name: "sound_muted", MicVol: 100, SoundVol: 100, SoundMuted: true, Expect: []bandRange{{0, 0.55, 1.8}, {1, 0, 0.03}, {2, 0.55, 1.8}}},
	{Name: "mic_muted_sound200", MicVol: 100, SoundVol: 200, MicMuted: true, Expect: []bandRange{{0, 0, 0.03}, {1, 2.4, 6.5}, {2, 0.55, 1.8}}},
	{Name: "deaf_global", MicVol: 100, SoundVol: 100, Deaf: true, Expect: []bandRange{{0, 0, 0.03}, {1, 0, 0.03}, {2, 0.55, 1.8}}},
	{Name: "restored", MicVol: 100, SoundVol: 100, Expect: []bandRange{{0, 0.55, 1.8}, {1, 0.55, 1.8}, {2, 0.55, 1.8}}},
}

// --- harness ----------------------------------------------------------------

type soakHarness struct {
	t           *testing.T
	duration    time.Duration
	sampleEvery time.Duration
	label       string
	shortMode   bool
	start       time.Time
	ended       time.Time

	n        *nativeCall
	mix      *audioMix
	meter    *bandMeter
	outIO    *soakOutputIO
	micIO    *soakCaptureIO
	monIO    *soakCaptureIO
	micSrc   *soakToneSource
	soundSrc *soakToneSource
	monSrc   *audioSource

	micEng *inputEngine
	monEng *inputEngine

	feedCtx        context.Context
	feedCancel     context.CancelFunc
	micCtx         context.Context
	micCancel      context.CancelFunc
	micDone        chan error
	monCtx         context.Context
	monCancel      context.CancelFunc
	monDone        chan struct{}
	feedWait       sync.WaitGroup
	monDiscard     atomic.Bool
	telemetryMuted atomic.Bool
	monEnqueued    atomic.Int64
	monReady       atomic.Bool
	monWaiting     atomic.Bool

	pipeline *soakPipeline
	tel      *soakTelemetry

	baselineGoroutines int
	goroutinesMax      int
	goroutinesAfter    int
	memFinal           runtime.MemStats
	nextSampleAt       time.Time

	// Audio control state currently applied through the real handle() path.
	micVol, soundVol     int
	micMuted, soundMuted bool
	deaf                 bool

	// Scenario bookkeeping (controller goroutine only).
	scenarioLen     time.Duration
	stateLen        time.Duration
	settle          time.Duration
	stateIdx        int
	cycle           int
	stateStart      time.Time
	stateMeasured   bool
	stateBandStart  bandSnapshot
	stateFaulty     bool
	scenarioActive  bool
	baselineApplied bool

	// Fault bookkeeping (controller goroutine only).
	faultPlan       []*soakFault
	faults          []faultResult
	faultDone       map[string]bool
	nextFault       int
	nextFaultAt     time.Time
	active          *activeFault
	lastFaultEnd    time.Time
	expectedWindows [][2]float64

	// Reference band powers from the first clean baseline window.
	refPower []float64
	refSet   bool

	// Source buffer high-water marks (protected by bufMu; updated from the
	// mixer goroutine's telemetry callback and read by the controller).
	bufMu            sync.Mutex
	maxBuffered      map[string]int
	maxBufferedTotal int

	failures   []string
	checks     []soakCheck
	bandChecks []bandCheck
	samples    []soakSample
	final      finalState
}

func newSoakHarness(t *testing.T, duration, sampleEvery time.Duration, label string) *soakHarness {
	h := &soakHarness{
		t:           t,
		duration:    duration,
		sampleEvery: sampleEvery,
		label:       label,
		shortMode:   duration < 600*time.Second,
		maxBuffered: map[string]int{},
		faultDone:   map[string]bool{},
		micVol:      100,
		soundVol:    100,
		stateIdx:    -1,
	}
	if h.shortMode {
		h.scenarioLen = duration * 2 / 5
		if h.scenarioLen > 30*time.Second {
			h.scenarioLen = 30 * time.Second
		}
		if h.scenarioLen < 12*time.Second {
			h.scenarioLen = 12 * time.Second
		}
		h.stateLen = h.scenarioLen / time.Duration(len(soakScenarioStates))
		h.settle = time.Duration(float64(h.stateLen) * 0.24)
		if h.settle > 2*time.Second {
			h.settle = 2 * time.Second
		}
		if h.settle < 700*time.Millisecond {
			h.settle = 700 * time.Millisecond
		}
	} else {
		h.stateLen = 10 * time.Second
		h.scenarioLen = h.stateLen * time.Duration(len(soakScenarioStates))
		h.settle = 2 * time.Second
	}
	return h
}

// prepare installs the test hooks and starts the real mixer, microphone record
// session, monitor route and synthetic Opus sources. It returns an error instead
// of calling t.Fatal so a caller can clean up.
func (h *soakHarness) prepare() error {
	// libopus must be loadable from native/runtime for the real Opus paths.
	rt, err := filepath.Abs(filepath.Join("..", "native", "runtime"))
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(rt, "libopus.dll")); err != nil {
		return fmt.Errorf("libopus.dll not present in native/runtime: %w", err)
	}
	oldHome := homeDir
	homeDir = rt
	h.t.Cleanup(func() { homeDir = oldHome })
	if !audioLibrary() {
		return fmt.Errorf("libopus.dll could not be loaded from native/runtime")
	}

	h.start = time.Now()
	h.tel = newSoakTelemetry(h.start)
	h.meter = newBandMeter([]float64{soakMicToneHz, soakSoundToneHz, soakMonitorToneHz})
	h.outIO = newSoakOutputIO(h.meter)
	h.micIO = newSoakCaptureIO("EP-MIC", 350, 2600)
	h.monIO = newSoakCaptureIO("EP-MON", soakMonitorToneHz, soakMonitorAmp)

	n := &nativeCall{
		inbox:       make(chan internal, 32),
		peerVolume:  map[string]int{"peerA": 100},
		micMuted:    map[string]bool{},
		soundVolume: map[string]int{"peerA": 100},
		soundMuted:  map[string]bool{},
	}
	n.gain.Store(100)
	n.threshold.Store(-48)
	n.input.Store(-1)
	n.output.Store(-1)
	n.micEnabled.Store(true)
	h.n = n
	h.monSrc = &audioSource{monitor: true}

	mix := &audioMix{
		sources: map[*audioSource]bool{},
		n:       n,
		echoRef: newEchoReference(),
		testHooks: &audioMixTestHooks{
			outputIO:  h.outIO,
			telemetry: h.onOutputTick,
			notice:    func(msg string) { h.tel.notice("output", msg, time.Now()) },
			refReset:  func() { h.tel.refReset(time.Now()) },
		},
	}
	h.mix = mix
	n.mix = mix

	micSrc, err := newSoakToneSource(mix, "peerA", audioKindMic, soakMicToneHz, soakMicAmp)
	if err != nil {
		return fmt.Errorf("mic Opus source: %w", err)
	}
	h.micSrc = micSrc
	soundSrc, err := newSoakToneSource(mix, "peerA", audioKindSound, soakSoundToneHz, soakSoundAmp)
	if err != nil {
		return fmt.Errorf("sound Opus source: %w", err)
	}
	h.soundSrc = soundSrc

	// Baseline goroutine count before starting the mixer/feeders/input loops.
	runtime.GC()
	h.baselineGoroutines = runtime.NumGoroutine()

	// Real mixer/playout loop with the fake waveOut backend.
	go mix.run()

	// Feeders (synthetic Opus round-trip sources).
	h.feedCtx, h.feedCancel = context.WithCancel(context.Background())
	h.feedWait.Add(2)
	go func() { defer h.feedWait.Done(); micSrc.run(h.feedCtx) }()
	go func() { defer h.feedWait.Done(); soundSrc.run(h.feedCtx) }()

	// Real microphone record() path: fake capture + real AEC/NS/micChain/Opus.
	h.pipeline = &soakPipeline{}
	micTrack, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "mic", "voice")
	if err != nil {
		return fmt.Errorf("mic track: %w", err)
	}
	h.n.inputHooks = &recordHooks{
		capture: h.micIO,
		notice:  func(msg string) { h.tel.notice("mic", msg, time.Now()) },
		observe: func(s inputTickSnapshot) { h.tel.observeInput("mic", s) },
		encoder: func() (voiceEncoder, error) {
			enc, err := openVoiceEncoder()
			if err != nil {
				return nil, err
			}
			h.pipeline.bump(&h.pipeline.encOpen)
			return &soakEncoder{inner: enc, p: h.pipeline}, nil
		},
		echo: func() (echoSession, error) {
			proc, err := newEchoProcessorWithAGC(false) // AGC stays off
			if err != nil {
				return nil, err
			}
			h.pipeline.bump(&h.pipeline.echoOpen)
			return &soakEchoSession{inner: proc, p: h.pipeline}, nil
		},
		chain: func() *micChain {
			h.pipeline.bump(&h.pipeline.chainNew)
			return newMicChain()
		},
	}
	h.micCtx, h.micCancel = context.WithCancel(context.Background())
	h.micDone = make(chan error, 1)
	l := &link{mic: micTrack}
	go func() { h.micDone <- n.record(h.micCtx, l, false) }()

	// Real inputEngine driving the raw/3 ear-monitor path into the same mixer.
	h.monCtx, h.monCancel = context.WithCancel(context.Background())
	h.monEng = newInputEngine(h.monCtx, h.monIO, true, captureHooks{
		notice: func(msg string) { h.tel.notice("monitor", msg, time.Now()) },
		status: func(ready, waiting bool) {
			h.monReady.Store(ready)
			h.monWaiting.Store(waiting)
		},
		observe: func(s inputTickSnapshot) { h.tel.observeInput("monitor", s) },
	})
	h.monDone = make(chan struct{})
	go h.monitorLoop()

	// Apply the initial baseline through the real control path (no-op values,
	// but it also sets h.deaf and the remembered control state consistently).
	h.applyAudioState(soakScenarioStates[0])
	h.baselineApplied = true

	h.buildFaultPlan()
	return nil
}

func (h *soakHarness) monitorLoop() {
	defer close(h.monDone)
	t := time.NewTicker(4 * time.Millisecond)
	defer t.Stop()
	var buf [audioOutFrameSamples]int16
	var dst [audioOutFrameSamples]int16
	for {
		select {
		case <-h.monCtx.Done():
			h.monEng.close()
			return
		case now := <-t.C:
			if h.monCtx.Err() != nil {
				h.monEng.close()
				return
			}
			h.monEng.supervise(now, -1, 0)
			if _, ok := h.monEng.read(now, buf[:]); ok {
				if !h.monDiscard.Load() {
					h.mix.enqueue(h.monSrc, monitorFrame(dst[:], buf[:]))
					h.monEnqueued.Add(1)
				}
			}
		}
	}
}

func (h *soakHarness) onOutputTick(s outputTickSnapshot) {
	if h.telemetryMuted.Load() {
		// Teardown stops the feeders/monitor before audioMix.run is abandoned;
		// that expected drain is not part of the soak measurement window.
		return
	}
	h.tel.observeOutput(s)
	h.trackSourceBuffers()
}

func (h *soakHarness) trackSourceBuffers() {
	srcs := h.readSources()
	h.bufMu.Lock()
	for _, s := range srcs {
		if s.BufferedSamples > h.maxBuffered[s.Key] {
			h.maxBuffered[s.Key] = s.BufferedSamples
		}
		if s.BufferedSamples > h.maxBufferedTotal {
			h.maxBufferedTotal = s.BufferedSamples
		}
	}
	h.bufMu.Unlock()
}

func sourceKey(id, kind string, monitor bool) string {
	if monitor {
		return "monitor:earbud"
	}
	return kind + ":" + id
}

func (h *soakHarness) readSources() []sourceState {
	h.mix.Lock()
	out := make([]sourceState, 0, len(h.mix.sources))
	for s := range h.mix.sources {
		out = append(out, sourceState{
			Key:             sourceKey(s.id, s.kind, s.monitor),
			ID:              s.id,
			Kind:            s.kind,
			Monitor:         s.monitor,
			BufferedSamples: len(s.pcm),
		})
	}
	h.mix.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out
}

func (h *soakHarness) gainsState() []gainState {
	h.n.volumeMu.RLock()
	defer h.n.volumeMu.RUnlock()
	makeOne := func(kind string) gainState {
		vol := h.n.peerVolumeLocked("peerA", kind)
		muted := h.n.peerMutedLocked("peerA", kind)
		eff := vol
		if muted {
			eff = 0
		}
		return gainState{ID: "peerA", Kind: kind, Volume: vol, Muted: muted, Effective: eff}
	}
	return []gainState{makeOne(audioKindMic), makeOne(audioKindSound)}
}

func (h *soakHarness) captureSnapshots() map[string]soakCaptureIOSnapshot {
	return map[string]soakCaptureIOSnapshot{
		"mic":     h.micIO.snapshot(),
		"monitor": h.monIO.snapshot(),
	}
}

// applyAudioState drives the real control path (nativeCall.handle) toward the
// requested mic/sound gains, independent mutes and global deaf state.
func (h *soakHarness) applyAudioState(st soakAudioSetting) {
	if h.deaf != st.Deaf {
		h.n.handle(op{T: "deaf"})
		h.deaf = st.Deaf
	}
	if st.MicVol != h.micVol {
		h.n.handle(op{T: "volume", ID: "peerA", Kind: audioKindMic, Volume: st.MicVol})
		h.micVol = st.MicVol
	}
	if st.SoundVol != h.soundVol {
		h.n.handle(op{T: "volume", ID: "peerA", Kind: audioKindSound, Volume: st.SoundVol})
		h.soundVol = st.SoundVol
	}
	if st.SoundMuted != h.soundMuted {
		h.n.handle(op{T: "mute", ID: "peerA", Kind: audioKindSound, Muted: st.SoundMuted})
		h.soundMuted = st.SoundMuted
	}
	if st.MicMuted != h.micMuted {
		h.n.handle(op{T: "mute", ID: "peerA", Kind: audioKindMic, Muted: st.MicMuted})
		h.micMuted = st.MicMuted
	}
}

func (h *soakHarness) setOutputSelection(v int32) {
	h.n.handle(op{
		T:      "settings",
		Volume: int(h.n.gain.Load()),
		Gate:   int(h.n.threshold.Load()),
		Input:  int(h.n.input.Load()),
		Output: int(v),
		Value:  h.n.hold,
		AGC:    h.n.agc.Load(),
	})
}

func (h *soakHarness) fail(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	h.failures = append(h.failures, msg)
	h.t.Logf("SOAK FAIL: %s", msg)
}

// --- band evaluation --------------------------------------------------------

func ratioString(r bandRange) string {
	return fmt.Sprintf("[%.2f,%.2f]", r.Min, r.Max)
}

func (h *soakHarness) evaluateBand(stateName string, cycle int, st soakAudioSetting, start, end bandSnapshot) {
	power := meanPower(start, end)
	bc := bandCheck{State: stateName, Cycle: cycle, Expected: make([]string, len(st.Expect)), Samples: end.Samples - start.Samples}
	for i, r := range st.Expect {
		bc.Expected[i] = ratioString(r)
	}
	micGain := h.n.sourceGain("peerA", audioKindMic)
	soundGain := h.n.sourceGain("peerA", audioKindSound)
	bc.MicGain, bc.SoundGain = micGain, soundGain
	bc.Deaf = h.n.mutedSink.Load()
	wantMic, wantSound := st.MicVol, st.SoundVol
	if st.MicMuted {
		wantMic = 0
	}
	if st.SoundMuted {
		wantSound = 0
	}
	var errs []string
	if micGain != wantMic {
		errs = append(errs, fmt.Sprintf("mic gain=%d want %d", micGain, wantMic))
	}
	if soundGain != wantSound {
		errs = append(errs, fmt.Sprintf("sound gain=%d want %d", soundGain, wantSound))
	}
	if bc.Deaf != st.Deaf {
		errs = append(errs, fmt.Sprintf("deaf=%v want %v", bc.Deaf, st.Deaf))
	}
	if end.Samples <= start.Samples || end.Frames-start.Frames < 20 {
		errs = append(errs, fmt.Sprintf("too few measured frames: %d", end.Frames-start.Frames))
	}
	bc.Ratios = make([]float64, len(st.Expect))
	if !h.refSet {
		if stateName != "baseline" {
			errs = append(errs, "reference band power not established by a clean baseline window")
		} else {
			for i := range power {
				if power[i] <= 1e-12 {
					errs = append(errs, fmt.Sprintf("baseline band %d has no energy", i))
				}
			}
			h.refPower = append([]float64(nil), power...)
			h.refSet = true
			for i := range bc.Ratios {
				bc.Ratios[i] = 1
			}
		}
	}
	if h.refSet {
		ref := h.refPower
		for i, r := range st.Expect {
			var ratio float64
			if i < len(ref) && ref[i] > 0 {
				ratio = power[i] / ref[i]
			}
			bc.Ratios[i] = ratio
			if ratio < r.Min || ratio > r.Max {
				errs = append(errs, fmt.Sprintf("%s band ratio=%.3f outside %s", bandName(i), ratio, ratioString(r)))
			}
		}
	}
	bc.OK = len(errs) == 0
	bc.Detail = strings.Join(errs, "; ")
	h.bandChecks = append(h.bandChecks, bc)
	if !bc.OK {
		h.fail("band check %s cycle %d: %s (ratios=%v, micGain=%d soundGain=%d deaf=%v, frames=%d)",
			stateName, cycle, bc.Detail, fmtFloats(bc.Ratios), micGain, soundGain, bc.Deaf, end.Frames-start.Frames)
	}
}

func bandName(i int) string {
	switch i {
	case 0:
		return "mic500"
	case 1:
		return "sound750"
	case 2:
		return "monitor1600"
	}
	return fmt.Sprintf("band%d", i)
}

func fmtFloats(v []float64) string {
	parts := make([]string, len(v))
	for i, x := range v {
		parts[i] = fmt.Sprintf("%.3f", x)
	}
	return "[" + strings.Join(parts, ",") + "]"
}

func (h *soakHarness) evaluateBandState(stateIdx int, end bandSnapshot) {
	st := soakScenarioStates[stateIdx]
	if h.stateFaulty {
		h.bandChecks = append(h.bandChecks, bandCheck{State: st.Name, Cycle: h.cycle, Skipped: true, Reason: "fault injection window"})
		return
	}
	if !h.stateMeasured {
		h.bandChecks = append(h.bandChecks, bandCheck{State: st.Name, Cycle: h.cycle, Skipped: true, Reason: "measurement start missed"})
		h.fail("band measurement start missed for state %s cycle %d", st.Name, h.cycle)
		return
	}
	h.evaluateBand(st.Name, h.cycle, st, h.stateBandStart, end)
}

func (h *soakHarness) evaluateBandFinal(name string, start, end bandSnapshot) {
	st := soakScenarioStates[0]
	if !h.refSet {
		h.fail("final band check: no reference band power from a clean baseline window")
		return
	}
	power := meanPower(start, end)
	bc := bandCheck{State: name, Cycle: h.cycle, Expected: make([]string, len(st.Expect)), Samples: end.Samples - start.Samples}
	for i, r := range st.Expect {
		bc.Expected[i] = ratioString(r)
		bc.Ratios = append(bc.Ratios, power[i]/h.refPower[i])
	}
	bc.MicGain = h.n.sourceGain("peerA", audioKindMic)
	bc.SoundGain = h.n.sourceGain("peerA", audioKindSound)
	bc.Deaf = h.n.mutedSink.Load()
	var errs []string
	for i, r := range st.Expect {
		ratio := bc.Ratios[i]
		if ratio < r.Min || ratio > r.Max {
			errs = append(errs, fmt.Sprintf("%s band ratio=%.3f outside %s", bandName(i), ratio, ratioString(r)))
		}
	}
	if bc.MicGain != 100 || bc.SoundGain != 100 || bc.Deaf {
		errs = append(errs, fmt.Sprintf("final gains not baseline: mic=%d sound=%d deaf=%v", bc.MicGain, bc.SoundGain, bc.Deaf))
	}
	if end.Samples-start.Samples < 960*30 {
		errs = append(errs, fmt.Sprintf("final clean window too short: %d samples", end.Samples-start.Samples))
	}
	bc.OK = len(errs) == 0
	bc.Detail = strings.Join(errs, "; ")
	h.bandChecks = append(h.bandChecks, bc)
	if !bc.OK {
		h.fail("final band check: %s (ratios=%v)", bc.Detail, fmtFloats(bc.Ratios))
	}
}

// --- scenario / fault controller --------------------------------------------

func (h *soakHarness) stepScenario(now time.Time, elapsed time.Duration) {
	if !h.scenarioActive {
		if !h.baselineApplied {
			h.applyAudioState(soakScenarioStates[0])
			h.baselineApplied = true
		}
		return
	}
	stateEnd := h.stateStart.Add(h.stateLen)
	if !h.stateMeasured && !now.Before(h.stateStart.Add(h.settle)) && now.Before(stateEnd) {
		h.stateBandStart = h.meter.snapshot()
		h.stateMeasured = true
	}
	if now.Before(stateEnd) {
		return
	}
	h.evaluateBandState(h.stateIdx, h.meter.snapshot())
	if h.shortMode {
		if h.stateIdx >= len(soakScenarioStates)-1 {
			h.stateIdx = -1
			h.scenarioActive = false
			h.stateFaulty = false
			h.applyAudioState(soakScenarioStates[0])
			h.baselineApplied = true
			return
		}
		h.stateIdx++
	} else {
		next := h.stateIdx + 1
		if next >= len(soakScenarioStates) {
			next = 0
			h.cycle++
		}
		h.stateIdx = next
	}
	h.stateStart = stateEnd
	h.stateMeasured = false
	h.stateFaulty = h.active != nil
	h.applyAudioState(soakScenarioStates[h.stateIdx])
}

func (h *soakHarness) startFault(now time.Time) {
	f := h.faultPlan[h.nextFault]
	ctx := &faultCtx{h: h, start: now, data: map[string]float64{}, snaps: map[string]bandSnapshot{}}
	af := &activeFault{fault: f, ctx: ctx, started: now}
	deadline := now.Add(f.Timeout)
	if h.shortMode {
		remaining := h.duration - now.Sub(h.start)
		if remaining-1500*time.Millisecond < f.Timeout {
			deadline = now.Add(remaining - 1500*time.Millisecond)
		}
	} else if h.stateIdx == 0 {
		end := h.stateStart.Add(h.stateLen).Add(-200 * time.Millisecond)
		if end.Before(deadline) {
			deadline = end
		}
	}
	af.deadline = deadline
	h.active = af
	if h.scenarioActive && h.stateIdx >= 0 {
		h.stateFaulty = true
	}
	f.Start(ctx)
}

func (h *soakHarness) stepFaults(now time.Time, elapsed time.Duration) {
	if h.active != nil {
		af := h.active
		if af.fault.Check(af.ctx) {
			var verr error
			if af.fault.Verify != nil {
				verr = af.fault.Verify(af.ctx)
			}
			h.finishFault(af, verr)
		} else if !now.Before(af.deadline) {
			h.finishFault(af, fmt.Errorf("timeout after %.2fs waiting for recovery/verification", now.Sub(af.started).Seconds()))
		}
	}
	if h.active != nil || h.nextFault >= len(h.faultPlan) {
		return
	}
	canStart := false
	if h.shortMode {
		canStart = !h.scenarioActive && now.After(h.nextFaultAt) && h.duration-now.Sub(h.start) > 2500*time.Millisecond
	} else {
		canStart = h.stateIdx == 0 && h.cycle >= 1 &&
			now.Sub(h.stateStart) >= 900*time.Millisecond &&
			now.Sub(h.stateStart) <= h.stateLen-1500*time.Millisecond
	}
	if canStart {
		h.startFault(now)
	}
}

func (h *soakHarness) finishFault(af *activeFault, err error) {
	done := time.Now()
	if af.fault.Cleanup != nil {
		af.fault.Cleanup(af.ctx)
		done = time.Now()
	}
	res := faultResult{
		Name:        af.fault.Name,
		OK:          err == nil,
		StartSec:    af.started.Sub(h.start).Seconds(),
		EndSec:      done.Sub(h.start).Seconds(),
		DurationSec: done.Sub(af.started).Seconds(),
	}
	if err != nil {
		res.Detail = err.Error()
		h.fail("fault %s failed: %v", af.fault.Name, err)
	}
	h.faults = append(h.faults, res)
	h.faultDone[af.fault.Name] = err == nil
	h.expectedWindows = append(h.expectedWindows, [2]float64{res.StartSec, res.EndSec + 1.5})
	h.lastFaultEnd = done
	h.nextFault++
	h.active = nil
	h.nextFaultAt = done.Add(350 * time.Millisecond)
}

// --- run loop ---------------------------------------------------------------

func (h *soakHarness) run() {
	h.t.Logf("soak start: duration=%s sample=%s shortMode=%v stateLen=%s settle=%s", h.duration, h.sampleEvery, h.shortMode, h.stateLen, h.settle)
	// Scenario starts in baseline state 0 with an epoch aligned to the first tick.
	h.stateIdx = 0
	h.cycle = 0
	h.stateStart = h.start
	h.stateMeasured = false
	h.stateFaulty = false
	h.scenarioActive = true
	h.applyAudioState(soakScenarioStates[0])
	h.baselineApplied = true
	h.nextFaultAt = h.start.Add(h.scenarioLen + 300*time.Millisecond)
	h.nextSampleAt = h.start

	h.collectSample(h.start)
	for {
		now := time.Now()
		elapsed := now.Sub(h.start)
		h.stepFaults(now, elapsed)
		h.stepScenario(now, elapsed)
		if elapsed >= h.duration {
			break
		}
		if !now.Before(h.nextSampleAt) {
			h.collectSample(now)
			for !now.Before(h.nextSampleAt) {
				h.nextSampleAt = h.nextSampleAt.Add(h.sampleEvery)
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if h.active != nil {
		h.finishFault(h.active, fmt.Errorf("soak window ended before this fault completed"))
	}
}

func (h *soakHarness) finishMeasurements() {
	now := time.Now()
	if !h.lastFaultEnd.IsZero() {
		need := h.lastFaultEnd.Add(3500 * time.Millisecond)
		if now.Before(need) {
			time.Sleep(need.Sub(now))
		}
	}
	h.applyAudioState(soakScenarioStates[0])
	time.Sleep(700 * time.Millisecond)
	start := h.meter.snapshot()
	time.Sleep(1300 * time.Millisecond)
	end := h.meter.snapshot()
	h.evaluateBandFinal("final_clean_tail", start, end)
	h.ended = time.Now()

	inputs := map[string]inputStateJSON{}
	for _, name := range []string{"mic", "monitor"} {
		if s, ok := h.tel.inputSnapshot(name); ok {
			inputs[name] = inputStateOf(s)
		}
	}
	out, _ := h.tel.outputSnapshot()
	bus := h.mix.busStats()
	h.final = finalState{
		Output:          outputStateOf(out),
		Inputs:          inputs,
		Bus:             busOf(bus),
		Sink:            h.outIO.snapshot(),
		Capture:         h.captureSnapshots(),
		Sources:         h.readSources(),
		Gains:           h.gainsState(),
		MicReady:        h.n.micReady.Load(),
		MicWaiting:      h.n.micWaiting.Load(),
		OutputWaiting:   h.n.outputWaiting.Load(),
		Deaf:            h.n.mutedSink.Load(),
		Agc:             h.n.agc.Load(),
		BandPower:       meanPower(start, end),
		BandRMSDBFS:     busDBFS(end.RMS),
		BandPeak:        end.Peak,
		MonitorEnqueued: h.monEnqueued.Load(),
	}
	h.collectSample(time.Now())
}

func (h *soakHarness) shutdown() {
	h.telemetryMuted.Store(true)
	h.feedCancel()
	h.feedWait.Wait()
	h.micCancel()
	select {
	case err := <-h.micDone:
		if err != nil {
			h.fail("record() returned error on shutdown: %v", err)
		}
	case <-time.After(4 * time.Second):
		h.fail("record() did not stop within 4s of cancellation")
	}
	h.monCancel()
	select {
	case <-h.monDone:
	case <-time.After(4 * time.Second):
		h.fail("monitor loop did not stop within 4s of cancellation")
	}
	// Let record's deferred engine.close()/device releases run and stray
	// goroutines unwind. audioMix.run has no stop API in production; it stays
	// for the process lifetime, so the leak check allows exactly one goroutine.
	time.Sleep(400 * time.Millisecond)
	runtime.GC()
	h.goroutinesAfter = runtime.NumGoroutine()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	h.memFinal = ms
	if h.micSrc != nil {
		h.micSrc.close()
	}
	if h.soundSrc != nil {
		h.soundSrc.close()
	}
}

// --- sampling ---------------------------------------------------------------

func bytesMB(v uint64) float64 { return float64(v) / (1024 * 1024) }

func (h *soakHarness) collectSample(now time.Time) {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	bus := h.mix.busStats()
	sink := h.outIO.snapshot()
	out, _ := h.tel.outputSnapshot()
	inputs := map[string]inputStateJSON{}
	for _, name := range []string{"mic", "monitor"} {
		if s, ok := h.tel.inputSnapshot(name); ok {
			inputs[name] = inputStateOf(s)
		}
	}
	s := soakSample{
		TSec:              now.Sub(h.start).Seconds(),
		Goroutines:        runtime.NumGoroutine(),
		HeapAllocMB:       bytesMB(ms.HeapAlloc),
		HeapInuseMB:       bytesMB(ms.HeapInuse),
		HeapSysMB:         bytesMB(ms.HeapSys),
		StackInuseMB:      bytesMB(ms.StackInuse),
		NumGC:             ms.NumGC,
		BusFrames:         bus.Frames,
		BusPeakDBFS:       bus.PeakDBFS(),
		BusRMSDBFS:        bus.RMSDBFS(),
		BusLimitedSamples: bus.LimitedSamples,
		BusHardClip:       bus.HardClip,
		SinkFrames:        uint64(sink.SubmitOK),
		SinkWriteFailures: sink.WriteFailures,
		SinkQueue:         out.Queued,
		SinkOpen:          sink.CurrentOpen,
		Output:            outputStateOf(out),
		Inputs:            inputs,
		Sources:           h.readSources(),
		Gains:             h.gainsState(),
	}
	h.samples = append(h.samples, s)
	if s.Goroutines > h.goroutinesMax {
		h.goroutinesMax = s.Goroutines
	}
}

// --- assertions / result ----------------------------------------------------

func containsString(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}

func (h *soakHarness) evaluateAssertions() {
	oc, ic := h.tel.counters()
	allFaultsRan := len(h.faults) == len(h.faultPlan)
	measured := h.ended.Sub(h.start)
	evs := h.tel.underrunEvents()
	notices := h.tel.allNotices()

	add := func(name string, ok bool, detail string) {
		h.checks = append(h.checks, soakCheck{Name: name, OK: ok, Detail: detail})
		if !ok {
			h.fail("check %s: %s", name, detail)
		}
	}

	// 1. Duration.
	add("wall_clock_duration", measured >= h.duration-250*time.Millisecond,
		fmt.Sprintf("measured=%.3fs requested=%.3fs", measured.Seconds(), h.duration.Seconds()))

	// 2. All planned faults executed and verified.
	faultNames := make([]string, 0, len(h.faults))
	for _, fr := range h.faults {
		faultNames = append(faultNames, fmt.Sprintf("%s:%v", fr.Name, fr.OK))
	}
	add("all_planned_faults_executed", allFaultsRan && len(h.faults) == len(h.faultPlan),
		fmt.Sprintf("executed=%d planned=%d %v", len(h.faults), len(h.faultPlan), faultNames))
	allFaultsOK := len(h.faults) == len(h.faultPlan) && len(h.faults) > 0
	for _, fr := range h.faults {
		if !fr.OK {
			allFaultsOK = false
		}
	}
	add("all_faults_recovered_and_verified", allFaultsOK, fmt.Sprintf("%d faults", len(h.faults)))

	// 3. Band checks: each state has at least one clean check; all clean checks pass.
	cleanByState := map[string]int{}
	skipped := 0
	badBands := 0
	for _, bc := range h.bandChecks {
		if bc.Skipped {
			skipped++
			continue
		}
		cleanByState[bc.State]++
		if !bc.OK {
			badBands++
		}
	}
	for _, st := range soakScenarioStates {
		add("band_state_"+st.Name, cleanByState[st.Name] >= 1, fmt.Sprintf("clean checks=%d", cleanByState[st.Name]))
	}
	add("band_final_clean_tail", cleanByState["final_clean_tail"] >= 1, fmt.Sprintf("clean checks=%d", cleanByState["final_clean_tail"]))
	add("band_checks_all_pass", badBands == 0, fmt.Sprintf("clean=%d bad=%d skipped=%d", len(h.bandChecks)-skipped, badBands, skipped))
	add("band_skipped_bounded", skipped <= len(h.faults), fmt.Sprintf("skipped=%d faults=%d", skipped, len(h.faults)))

	// 4. Expected notices and no unexpected ones.
	if allFaultsRan {
		wantOut := map[string]int{
			noticeOutputRetrying: 4, noticeOutputRecovered: 4,
			noticeOutputFallback: 1, noticeOutputDefaultActive: 1,
			noticeOutputSelected: 1, noticeOutputDefaultSelected: 1,
		}
		for msg, want := range wantOut {
			got := h.tel.noticeCount("output", msg)
			add("notice_output_"+noticeKey(msg), got == want, fmt.Sprintf("got=%d want=%d (%s)", got, want, msg))
		}
		wantIn := map[string]int{noticeInputRetrying: 3, noticeInputRecovered: 3}
		for msg, want := range wantIn {
			got := h.tel.noticeCount("mic", msg)
			add("notice_mic_"+noticeKey(msg), got == want, fmt.Sprintf("got=%d want=%d (%s)", got, want, msg))
		}
		wantMon := map[string]int{noticeMonitorRetrying: 1, noticeMonitorRecovered: 1}
		for msg, want := range wantMon {
			got := h.tel.noticeCount("monitor", msg)
			add("notice_monitor_"+noticeKey(msg), got == want, fmt.Sprintf("got=%d want=%d (%s)", got, want, msg))
		}
		if got := h.tel.noticeCountAny(noticeRetryRequested); got != 0 {
			add("notice_retry_route_unused", false, fmt.Sprintf("retryRequested notice count=%d", got))
		}
	}
	allowed := map[string]map[string]bool{
		"output": {
			noticeOutputRetrying: true, noticeOutputRecovered: true, noticeOutputFallback: true,
			noticeOutputDefaultActive: true, noticeOutputSelected: true, noticeOutputDefaultSelected: true,
		},
		"mic": {
			noticeInputRetrying: true, noticeInputRecovered: true, noticeInputFallback: true,
			noticeInputDefaultActive: true, noticeInputSelected: true, noticeInputDefaultSelected: true,
		},
		"monitor": {
			noticeMonitorRetrying: true, noticeMonitorRecovered: true, noticeMonitorDefaultActive: true,
			noticeMonitorSelected: true, noticeMonitorDefaultSelected: true, noticeInputFallback: true,
		},
	}
	unexpected := []string{}
	for _, nt := range notices {
		if !allowed[nt.Source][nt.Msg] {
			unexpected = append(unexpected, fmt.Sprintf("%s@%.1fs:%s", nt.Source, nt.At, nt.Msg))
		}
	}
	add("no_unexpected_notices", len(unexpected) == 0, fmt.Sprintf("unexpected=%v", unexpected))
	pairing := h.tel.noticeCount("output", noticeOutputRetrying) == h.tel.noticeCount("output", noticeOutputRecovered) &&
		h.tel.noticeCount("mic", noticeInputRetrying) == h.tel.noticeCount("mic", noticeInputRecovered) &&
		h.tel.noticeCount("monitor", noticeMonitorRetrying) == h.tel.noticeCount("monitor", noticeMonitorRecovered)
	add("failure_recovery_notices_paired", pairing,
		fmt.Sprintf("output %d/%d mic %d/%d monitor %d/%d",
			h.tel.noticeCount("output", noticeOutputRetrying), h.tel.noticeCount("output", noticeOutputRecovered),
			h.tel.noticeCount("mic", noticeInputRetrying), h.tel.noticeCount("mic", noticeInputRecovered),
			h.tel.noticeCount("monitor", noticeMonitorRetrying), h.tel.noticeCount("monitor", noticeMonitorRecovered)))

	// 5. Underruns / route resets only inside injected fault windows.
	expectedUnderruns := 0
	if allFaultsRan {
		expectedUnderruns = 2 // all-source pause + 5 s idle release
	}
	unexpectedEvents := []string{}
	underruns, routeResets := 0, 0
	for _, ev := range evs {
		if ev.Kind != "underrun" && ev.Kind != "routeReset" {
			continue
		}
		if ev.Kind == "underrun" {
			underruns++
		} else {
			routeResets++
		}
		covered := false
		for _, w := range h.expectedWindows {
			if ev.At >= w[0]-0.15 && ev.At <= w[1]+0.15 {
				covered = true
				break
			}
		}
		if !covered {
			unexpectedEvents = append(unexpectedEvents, fmt.Sprintf("%s@%.2fs", ev.Kind, ev.At))
		}
	}
	add("underruns_only_in_injected_windows", len(unexpectedEvents) == 0, fmt.Sprintf("unexpected=%v", unexpectedEvents))
	add("underrun_events_observed", underruns >= expectedUnderruns && underruns > 0, fmt.Sprintf("underrun=%d routeReset=%d expectedUnderrun>=%d", underruns, routeResets, expectedUnderruns))
	add("route_reset_events_observed", routeResets >= 1, fmt.Sprintf("routeReset=%d", routeResets))
	add("prebuffer_resume_events", oc.PrebufferResumeEvents >= underruns && oc.PrebufferResumeEvents >= 1,
		fmt.Sprintf("prebufferResume=%d underrun=%d prebufferWaitTicks=%d primeTimeout=%d", oc.PrebufferResumeEvents, underruns, oc.PrebufferWaitTicks, oc.PrimeTimeoutEvents))
	add("prebuffer_wait_ticks_observed", oc.PrebufferWaitTicks >= 1, fmt.Sprintf("prebufferWaitTicks=%d", oc.PrebufferWaitTicks))

	// 6. Output engine counters / bounded queues.
	add("output_queued_bounded", oc.QueuedMax <= waveMaxQueued && oc.QueuedMax > 0, fmt.Sprintf("queuedMax=%d cap=%d queuedZeroTicks=%d avg=%.2f", oc.QueuedMax, waveMaxQueued, oc.QueuedZeroTicks, float64(oc.QueuedSum)/float64(max(1, oc.Ticks))))
	// Four failure episodes emit a retry notice (write, stall, default loss, open
	// failures). The explicit-selection fallback emits fallback/default-active
	// notices and may recover inside a single 8 ms tick (its Failing=true state is
	// then never sampled), so the observed snapshot-episode count is 4 or 5.
	// Notices are the authoritative per-episode record and are asserted exactly
	// above; here we only require the observed route state to cover every episode
	// that was visible for at least one tick.
	add("output_route_states_observed", oc.FailureEpisodes >= 4 && oc.FailureEpisodes <= 5 && oc.RecoveryEpisodes == oc.FailureEpisodes && oc.FallbackEpisodes >= 1 && oc.SelectionChanges >= 2,
		fmt.Sprintf("failureEpisodes=%d recoveryEpisodes=%d fallbackEpisodes=%d selectionChanges=%d maxFailures=%d", oc.FailureEpisodes, oc.RecoveryEpisodes, oc.FallbackEpisodes, oc.SelectionChanges, oc.MaxFailures))
	add("output_endpoints_exercised", containsString(oc.Endpoints, "EP-SPK1") && containsString(oc.Endpoints, "EP-SPK2") && containsString(oc.Endpoints, "EP-SPK3") && containsString(oc.Endpoints, "EP-USB"),
		fmt.Sprintf("endpoints=%v", oc.Endpoints))

	// 7. Input route states.
	if allFaultsRan {
		micIC := ic["mic"]
		monIC := ic["monitor"]
		add("mic_input_route_states", micIC.FailureEpisodes >= 3 && micIC.MaxFailures >= 1 && containsString(micIC.Endpoints, "EP-MIC2") && containsString(micIC.Endpoints, "EP-MIC3"),
			fmt.Sprintf("failureEpisodes=%d recoveryEpisodes=%d maxFailures=%d endpoints=%v", micIC.FailureEpisodes, micIC.RecoveryEpisodes, micIC.MaxFailures, micIC.Endpoints))
		add("monitor_route_states", monIC.FailureEpisodes >= 1 && monIC.Endpoints != nil,
			fmt.Sprintf("failureEpisodes=%d recoveryEpisodes=%d endpoints=%v", monIC.FailureEpisodes, monIC.RecoveryEpisodes, monIC.Endpoints))
	}

	// 8. Final live state healthy.
	fo := h.final.Output
	add("final_output_healthy", fo.DeviceOpen && !fo.Failing && !fo.Waiting && !fo.RetryPending && !fo.HasFallback && fo.Selection == -1 && fo.OpenedEndpoint == "EP-SPK3",
		fmt.Sprintf("%+v", fo))
	fm, mok := h.final.Inputs["mic"]
	mon, monok := h.final.Inputs["monitor"]
	add("final_mic_healthy", mok && fm.DeviceOpen && fm.Ready && !fm.Failing && !fm.Waiting && h.final.MicReady && !h.final.MicWaiting,
		fmt.Sprintf("%+v micReady=%v micWaiting=%v", fm, h.final.MicReady, h.final.MicWaiting))
	add("final_monitor_healthy", monok && mon.DeviceOpen && mon.Ready && !mon.Failing && !mon.Waiting,
		fmt.Sprintf("%+v", mon))
	add("final_controls_baseline", !h.final.Deaf && !h.final.Agc && !h.final.OutputWaiting && len(h.final.Gains) == 2 &&
		h.final.Gains[0].Effective == 100 && h.final.Gains[1].Effective == 100 && !h.final.Gains[0].Muted && !h.final.Gains[1].Muted,
		fmt.Sprintf("deaf=%v agc=%v outputWaiting=%v gains=%+v", h.final.Deaf, h.final.Agc, h.final.OutputWaiting, h.final.Gains))

	// 9. Mix bus / sink invariants.
	bus := h.final.Bus
	sink := h.final.Sink
	add("mix_no_hard_clip", bus.HardClip == 0, fmt.Sprintf("hardClip=%d limitedSamples=%d", bus.HardClip, bus.LimitedSamples))
	add("mix_real_audio_level", bus.Peak > 0.05 && bus.Peak <= 0.98+1e-9,
		fmt.Sprintf("peak=%.5f (%.2f dBFS) rms=%.2f dBFS mixPeak=%.5f", bus.Peak, bus.PeakDBFS, bus.RMSDBFS, bus.MixPeak))
	minFrames := uint64(h.duration.Seconds() * 50 * 0.70)
	add("mix_frames_rendered", bus.Frames >= minFrames, fmt.Sprintf("frames=%d min=%d", bus.Frames, minFrames))
	diff := int64(bus.Frames) - int64(sink.SubmitOK)
	add("sink_matches_mixer_frames", diff >= 0 && diff <= 10, fmt.Sprintf("busFrames=%d sinkAccepted=%d diff=%d writeFailures=%d", bus.Frames, sink.SubmitOK, diff, sink.WriteFailures))
	add("sink_write_failures_match_attempts", sink.SubmitAttempts-sink.SubmitOK == sink.WriteFailures,
		fmt.Sprintf("attempts=%d accepted=%d writeFailures=%d releases=%d maxQueue=%d", sink.SubmitAttempts, sink.SubmitOK, sink.WriteFailures, sink.Releases, sink.MaxQueue))
	add("sink_max_queue_bounded", sink.MaxQueue <= waveMaxQueued && sink.MaxQueue > 0, fmt.Sprintf("maxQueue=%d cap=%d releases=%d", sink.MaxQueue, waveMaxQueued, sink.Releases))
	if allFaultsRan {
		add("sink_open_failures_observed", sink.OpenFailures == 2, fmt.Sprintf("openFailures=%d", sink.OpenFailures))
		add("sink_device_releases_observed", sink.Releases >= 7, fmt.Sprintf("releases=%d", sink.Releases))
		add("echo_reference_resets", h.tel.refResetCount() >= 6, fmt.Sprintf("refResets=%d", h.tel.refResetCount()))
	}

	// 10. Sources / Opus / pipeline.
	srcStats := []soakSourceStats{}
	for _, s := range []*soakToneSource{h.micSrc, h.soundSrc} {
		if s != nil {
			srcStats = append(srcStats, s.stats())
		}
	}
	minEnq := int(h.duration.Seconds() * 50 * 0.6)
	srcOK := true
	srcDetail := []string{}
	for _, s := range srcStats {
		srcDetail = append(srcDetail, fmt.Sprintf("%s:%s enqueued=%d encoded=%d decoded=%d decodeFails=%d", s.Kind, s.ID, s.Enqueued, s.Encoded, s.Decoded, s.DecodeFails))
		if s.Enqueued < minEnq || s.DecodeFails != 0 || s.Encoded != s.Decoded || s.Encoded < s.Enqueued {
			srcOK = false
		}
	}
	add("opus_sources_healthy", srcOK && len(srcStats) == 2, fmt.Sprintf("%v minEnqueued=%d", srcDetail, minEnq))
	ps := h.pipeline.stats()
	wantOpens := 1
	if allFaultsRan {
		wantOpens = 5 // initial + readd + default change + no-DONE + mic disappearance
	}
	add("mic_pipeline_sessions", ps.EncOpen >= wantOpens && ps.EchoOpen == ps.EncOpen && ps.ChainNew == ps.EncOpen,
		fmt.Sprintf("encOpen=%d echoOpen=%d chainNew=%d (want >=%d)", ps.EncOpen, ps.EchoOpen, ps.ChainNew, wantOpens))
	add("mic_pipeline_closed_cleanly", ps.EncClose == ps.EncOpen && ps.EchoClose == ps.EchoOpen,
		fmt.Sprintf("encClose=%d echoClose=%d open=%d", ps.EncClose, ps.EchoClose, ps.EncOpen))
	add("mic_pipeline_no_aec_fallback", ps.EchoErrors == 0 && ps.EchoProcess == ps.EncEncode && ps.EncEncode > 0,
		fmt.Sprintf("echoErrors=%d echoProcess=%d encEncode=%d", ps.EchoErrors, ps.EchoProcess, ps.EncEncode))
	add("monitor_frames_flowed", h.monEnqueued.Load() >= int64(h.duration.Seconds()*50*0.5),
		fmt.Sprintf("monitorEnqueued=%d", h.monEnqueued.Load()))

	// 11. Bounded resources.
	h.bufMu.Lock()
	maxBufferedTotal := h.maxBufferedTotal
	maxBuffered := map[string]int{}
	for k, v := range h.maxBuffered {
		maxBuffered[k] = v
	}
	h.bufMu.Unlock()
	add("source_buffers_bounded", maxBufferedTotal <= 7680 && maxBufferedTotal >= 1920,
		fmt.Sprintf("max=%d cap=7680 bySource=%v", maxBufferedTotal, maxBuffered))
	add("goroutines_bounded", h.goroutinesAfter <= h.baselineGoroutines+3 && h.goroutinesMax <= h.baselineGoroutines+25,
		fmt.Sprintf("baseline=%d maxDuringRun=%d afterShutdown=%d (mix.run persistent=1)", h.baselineGoroutines, h.goroutinesMax, h.goroutinesAfter))
	add("heap_bounded", bytesMB(h.memFinal.HeapAlloc) < 128 && len(h.samples) >= 2,
		fmt.Sprintf("heapAlloc=%.2fMB heapInuse=%.2fMB heapSys=%.2fMB stack=%.2fMB numGC=%d samples=%d", bytesMB(h.memFinal.HeapAlloc), bytesMB(h.memFinal.HeapInuse), bytesMB(h.memFinal.HeapSys), bytesMB(h.memFinal.StackInuse), h.memFinal.NumGC, len(h.samples)))
	if h.sampleEvery > 0 {
		wantSamples := int(h.duration/h.sampleEvery) + 1
		add("sample_series_coverage", len(h.samples) >= wantSamples-1, fmt.Sprintf("samples=%d want>=%d interval=%s", len(h.samples), wantSamples-1, h.sampleEvery))
	}

	// 12. No failures recorded.
	add("no_recorded_failures", len(h.failures) == 0, fmt.Sprintf("failures=%d", len(h.failures)))
}

func noticeKey(msg string) string {
	switch msg {
	case noticeOutputRetrying:
		return "retrying"
	case noticeOutputRecovered:
		return "recovered"
	case noticeOutputFallback:
		return "fallback"
	case noticeOutputDefaultActive:
		return "default_active"
	case noticeOutputSelected:
		return "selected"
	case noticeOutputDefaultSelected:
		return "default_selected"
	case noticeInputRetrying:
		return "retrying"
	case noticeInputRecovered:
		return "recovered"
	case noticeMonitorRetrying:
		return "retrying"
	case noticeMonitorRecovered:
		return "recovered"
	}
	return "notice"
}

func (h *soakHarness) buildResult() *soakResult {
	h.evaluateAssertions()
	oc, ic := h.tel.counters()
	srcStats := []soakSourceStats{}
	for _, s := range []*soakToneSource{h.micSrc, h.soundSrc} {
		if s != nil {
			srcStats = append(srcStats, s.stats())
		}
	}
	measured := 0.0
	if !h.ended.IsZero() {
		measured = h.ended.Sub(h.start).Seconds()
	}
	res := &soakResult{
		OK:                       len(h.failures) == 0,
		Label:                    h.label,
		DurationRequestedSeconds: h.duration.Seconds(),
		DurationMeasuredSeconds:  measured,
		StartedUTC:               h.start.UTC().Format(time.RFC3339Nano),
		EndedUTC:                 h.ended.UTC().Format(time.RFC3339Nano),
		ShortMode:                h.shortMode,
		Failures:                 append([]string(nil), h.failures...),
		Checks:                   append([]soakCheck(nil), h.checks...),
		BandChecks:               append([]bandCheck(nil), h.bandChecks...),
		Faults:                   append([]faultResult(nil), h.faults...),
		Underruns:                h.tel.underrunEvents(),
		RouteEvents:              h.tel.routeEvents(),
		Notices:                  h.tel.allNotices(),
		OutputCounters:           oc,
		InputCounters:            ic,
		Sink:                     h.outIO.snapshot(),
		Capture:                  h.captureSnapshots(),
		Pipeline:                 h.pipeline.stats(),
		Sources:                  srcStats,
		Bus:                      busOf(h.mix.busStats()),
		Final:                    h.final,
		Samples:                  append([]soakSample(nil), h.samples...),
		Runtime: runtimeSummary{
			GoroutinesBaseline:        h.baselineGoroutines,
			GoroutinesAfterShutdown:   h.goroutinesAfter,
			GoroutinesMax:             h.goroutinesMax,
			HeapAllocMBFinal:          bytesMB(h.memFinal.HeapAlloc),
			HeapInuseMBFinal:          bytesMB(h.memFinal.HeapInuse),
			HeapSysMBFinal:            bytesMB(h.memFinal.HeapSys),
			StackInuseMBFinal:         bytesMB(h.memFinal.StackInuse),
			NumGCFinal:                h.memFinal.NumGC,
			MixRunGoroutinePersistent: true,
			MaxSourceBufferedSamples:  h.maxBufferedTotal,
			MaxQueuedBlocks:           oc.QueuedMax,
		},
	}
	if res.Failures == nil {
		res.Failures = []string{}
	}
	if res.Notices == nil {
		res.Notices = []soakNotice{}
	}
	if res.Underruns == nil {
		res.Underruns = []soakUnderrunEvent{}
	}
	if res.RouteEvents == nil {
		res.RouteEvents = []soakRouteEvent{}
	}
	if res.Samples == nil {
		res.Samples = []soakSample{}
	}
	return res
}

// runFakeEngineSoak runs one wall-clock fake-engine soak session end to end.
func runFakeEngineSoak(t *testing.T, duration, sampleEvery time.Duration, label string) *soakResult {
	t.Helper()
	h := newSoakHarness(t, duration, sampleEvery, label)
	if err := h.prepare(); err != nil {
		h.shutdown()
		t.Fatalf("fake-engine soak setup: %v", err)
	}
	h.run()
	h.finishMeasurements()
	h.shutdown()
	return h.buildResult()
}

func writeSoakResult(path string, res *soakResult) error {
	b, err := json.MarshalIndent(res, "", "  ")
	if err != nil {
		return err
	}
	b = append(b, '\n')
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// TestNativeSoakFakeEngine is the NATIVE-SOAK-30M fake-engine session. It is
// skipped unless SOUNDISLE_SOAK_SECONDS is set (1800 for the real soak; values
// under 600 run the same harness in a compressed short-validation mode).
func TestNativeSoakFakeEngine(t *testing.T) {
	raw := os.Getenv(soakEnvSeconds)
	if raw == "" {
		t.Skip("set SOUNDISLE_SOAK_SECONDS (e.g. 1800) to run the native fake-engine soak")
	}
	secs, err := strconv.Atoi(raw)
	if err != nil || secs <= 0 {
		t.Fatalf("%s must be a positive integer number of seconds, got %q", soakEnvSeconds, raw)
	}
	sampleMS := 10000
	if v := os.Getenv(soakEnvSampleMS); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 1000 {
			sampleMS = n
		}
	}
	label := os.Getenv(soakEnvLabel)
	if label == "" {
		label = "fake-engine"
	}
	res := runFakeEngineSoak(t, time.Duration(secs)*time.Second, time.Duration(sampleMS)*time.Millisecond, label)
	if out := os.Getenv(soakEnvOut); out != "" {
		if err := writeSoakResult(out, res); err != nil {
			t.Fatalf("write soak telemetry: %v", err)
		}
	}
	t.Logf("SOAK RESULT ok=%v duration=%.2fs faults=%d checks=%d failed=%d samples=%d busFrames=%d hardClip=%d",
		res.OK, res.DurationMeasuredSeconds, len(res.Faults), len(res.Checks), len(res.Failures), len(res.Samples), res.Bus.Frames, res.Bus.HardClip)
	if !res.OK {
		for _, f := range res.Failures {
			t.Errorf("soak failure: %s", f)
		}
		t.FailNow()
	}
}

// --- fast deterministic tests for the soak helpers ---------------------------

// TestSoakBandMeterMeasuresSyntheticTones checks the Goertzel band meter used to
// verify per-kind mixer gains: independent tones must land in their own bins
// with the expected power ratio when one tone is doubled in amplitude.
func TestSoakBandMeterMeasuresSyntheticTones(t *testing.T) {
	m := newBandMeter([]float64{500, 750, 1600})
	mk := func(amp500, amp750, amp1600 float64, frames int) {
		for f := 0; f < frames; f++ {
			frame := make([]int16, audioOutFrameSamples)
			for i := range frame {
				phase := float64(f*audioOutFrameSamples+i) * 2 * math.Pi / 48000
				v := amp500*math.Sin(phase*500) + amp750*math.Sin(phase*750) + amp1600*math.Sin(phase*1600)
				frame[i] = int16(v)
			}
			m.observePCM(frame)
		}
	}
	mk(2200, 2200, 800, 50)
	a := m.snapshot()
	p1 := meanPower(bandSnapshot{}, a)
	if p1[0] <= p1[2]*4 || p1[1] <= p1[2]*4 {
		t.Fatalf("500/750 Hz tones not dominant over 1600 Hz: power=%v", p1)
	}
	if p1[0] < p1[1]*0.6 || p1[0] > p1[1]*1.6 {
		t.Fatalf("equal-amplitude 500/750 tones should have similar power: %v", p1)
	}
	mk(4400, 1100, 800, 50)
	b := m.snapshot()
	p2 := meanPower(a, b)
	r500, r750 := p2[0]/p1[0], p2[1]/p1[1]
	if r500 < 3.2 || r500 > 4.8 {
		t.Fatalf("2x amplitude 500 Hz tone should be ~4x power, got %.3f", r500)
	}
	if r750 < 0.19 || r750 > 0.32 {
		t.Fatalf("0.5x amplitude 750 Hz tone should be ~0.25x power, got %.3f", r750)
	}
}

// TestSoakTelemetryClassifiesEvents drives the telemetry state machine with
// synthetic output ticks: an empty-buffer waitingPrime transition must be
// counted as an underrun, a device-release transition as a route reset, and a
// primed resume as a prebuffer resume.
func TestSoakTelemetryClassifiesEvents(t *testing.T) {
	start := time.Unix(1700000000, 0)
	tel := newSoakTelemetry(start)
	at := func(ms int) time.Time { return start.Add(time.Duration(ms) * time.Millisecond) }
	base := outputTickSnapshot{At: at(0), Ready: true, Primed: true, DeviceOpen: true, Queued: 1}
	tel.observeOutput(base)
	if c, _ := tel.counters(); c.Ticks != 1 || c.UnderrunEvents != 0 || c.PrebufferResumeEvents != 0 {
		t.Fatalf("initial tick counters = %+v", c)
	}
	// Empty ticks: 3 consecutive not-ready, empty-queue ticks flip waitingPrime.
	for i := 1; i <= 3; i++ {
		tel.observeOutput(outputTickSnapshot{At: at(i * 8), Ready: false, Queued: 0, DeviceOpen: true, WaitingPrime: false, EmptyTicks: i})
	}
	tel.observeOutput(outputTickSnapshot{At: at(32), Ready: false, Queued: 0, DeviceOpen: true, WaitingPrime: true, EmptyTicks: 3})
	// One frame arrives: waitingPrime stays, ready without lookahead -> prebuffer wait.
	tel.observeOutput(outputTickSnapshot{At: at(40), Ready: true, Primed: false, Queued: 0, DeviceOpen: true, WaitingPrime: true, PrimeTicks: 1})
	// Second frame arrives: primed -> waitingPrime clears.
	tel.observeOutput(outputTickSnapshot{At: at(48), Ready: true, Primed: true, Queued: 0, DeviceOpen: true, WaitingPrime: false})
	// Device released while playing: waitingPrime resets without empty ticks -> route reset.
	tel.observeOutput(outputTickSnapshot{At: at(56), Ready: true, Primed: true, Queued: 2, DeviceOpen: true})
	tel.observeOutput(outputTickSnapshot{At: at(64), Ready: true, Primed: true, Queued: 0, DeviceOpen: false, WaitingPrime: true})
	c, _ := tel.counters()
	if c.UnderrunEvents != 1 {
		t.Fatalf("underrun events = %d, want 1", c.UnderrunEvents)
	}
	if c.RouteResetEvents != 1 {
		t.Fatalf("route reset events = %d, want 1", c.RouteResetEvents)
	}
	if c.PrebufferWaitTicks != 1 || c.PrebufferResumeEvents != 1 {
		t.Fatalf("prebuffer wait/resume = %d/%d, want 1/1", c.PrebufferWaitTicks, c.PrebufferResumeEvents)
	}
	if c.MaxFailures != 0 || c.DeviceOpenTransitions != 2 || c.DeviceOpensObserved != 1 || c.DeviceReleasesObserved != 1 {
		t.Fatalf("unexpected route counters: %+v", c)
	}
	evs := tel.underrunEvents()
	if len(evs) != 3 || evs[0].Kind != "underrun" || evs[1].Kind != "prebufferResume" || evs[2].Kind != "routeReset" {
		t.Fatalf("underrun events = %+v", evs)
	}
}

// TestOutputEngineTelemetryObserver drives the real outputEngine with the
// existing fake backend and a synthetic clock, proving the optional telemetry
// hook sees real underrun/playback/failure state (and that the hook is inert
// for the production path, which never installs it).
func TestOutputEngineTelemetryObserver(t *testing.T) {
	io := &fakeOutputIO{
		prefID: 0, prefEP: "EP-DEFAULT", prefOK: true,
		endpoints: map[int32]string{5: "EP-EXPLICIT"},
	}
	var snaps []outputTickSnapshot
	var notices []string
	var frames int
	eng := newOutputEngine(io, outputHooks{
		takeFrame: func(dst *[audioOutFrameSamples]int16) bool { frames++; dst[0] = int16(frames); return true },
		publish:   func(*[audioOutFrameSamples]int16, time.Time) {},
		notice:    func(msg string) { notices = append(notices, msg) },
		telemetry: func(s outputTickSnapshot) { snaps = append(snaps, s) },
	})
	now := time.Unix(1700000000, 0)
	eng.tick(now, false, false, -1, 0)
	now = now.Add(8 * time.Millisecond)
	eng.tick(now, true, true, -1, 0)
	if len(snaps) != 2 {
		t.Fatalf("telemetry snapshots = %d, want 2", len(snaps))
	}
	if snaps[0].Ready || !snaps[0].WaitingPrime || snaps[0].EmptyTicks != 1 || snaps[0].DeviceOpen {
		t.Fatalf("first snapshot = %+v", snaps[0])
	}
	if !snaps[1].DeviceOpen || !snaps[1].Ready || !snaps[1].Primed || snaps[1].OpenedEndpoint != "EP-DEFAULT" || snaps[1].Queued != 1 || snaps[1].WaitingPrime {
		t.Fatalf("second snapshot = %+v", snaps[1])
	}
	if len(io.openCalls) != 1 || io.openCalls[0] != -1 || frames != 1 {
		t.Fatalf("real engine did not play a frame: opens=%v frames=%d", io.openCalls, frames)
	}

	// Inject a first-write failure on the open fake device: the engine releases,
	// backs off 250 ms, reopens and emits the failure/recovery notices.
	now = now.Add(8 * time.Millisecond)
	io.devices[0].failNext = true
	eng.tick(now, true, true, -1, 0)
	last := snaps[len(snaps)-1]
	if !last.Failing || last.DeviceOpen || !last.RetryPending || last.Failures != 1 {
		t.Fatalf("failure snapshot = %+v", last)
	}
	if !io.devices[0].released {
		t.Fatalf("engine did not release the failed device")
	}
	if !sameStrings(notices, []string{noticeOutputRetrying}) {
		t.Fatalf("notices after failure = %v", notices)
	}
	now = now.Add(250 * time.Millisecond)
	eng.tick(now, true, true, -1, 0) // reopen (250 ms backoff elapsed)
	now = now.Add(8 * time.Millisecond)
	eng.tick(now, true, true, -1, 0) // submit accepted -> recovered
	last = snaps[len(snaps)-1]
	if last.Failing || !last.DeviceOpen || last.Waiting || last.Failures != 0 {
		t.Fatalf("recovery snapshot = %+v", last)
	}
	if !sameStrings(notices, []string{noticeOutputRetrying, noticeOutputRecovered}) {
		t.Fatalf("notices after recovery = %v", notices)
	}
}
