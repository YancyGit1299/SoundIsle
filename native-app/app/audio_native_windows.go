//go:build windows && soundnative

package main

import (
	"context"
	"errors"
	"math"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/pion/webrtc/v4"
	"golang.org/x/sys/windows"
)

var wm = windows.NewLazySystemDLL("winmm.dll")
var loadAudio sync.Once
var opus *syscall.DLL
var oCreate, oFree, oPack, oDecodeNew, oDecode, oDecodeFree, oCtl *syscall.Proc

// libopus request numbers from opus_defines.h. Get requests write the current
// encoder configuration to an int32 through a pointer.
const (
	opusApplicationVoIP          = 2048
	opusSetBitrateRequest        = 4002
	opusSetComplexityRequest     = 4010
	opusSetInbandFECRequest      = 4012
	opusGetInbandFECRequest      = 4013
	opusSetPacketLossPercRequest = 4014
	opusGetPacketLossPercRequest = 4015
	opusSetDTXRequest            = 4016
	opusGetDTXRequest            = 4017
)

func audioLibrary() bool {
	loadAudio.Do(func() {
		d, e := syscall.LoadDLL(filepath.Join(homeDir, "libopus.dll"))
		if e != nil {
			return
		}
		for name, p := range map[string]**syscall.Proc{"opus_encoder_create": &oCreate, "opus_encoder_destroy": &oFree, "opus_encode": &oPack, "opus_decoder_create": &oDecodeNew, "opus_decode": &oDecode, "opus_decoder_destroy": &oDecodeFree, "opus_encoder_ctl": &oCtl} {
			*p, e = d.FindProc(name)
			if e != nil {
				return
			}
		}
		opus = d
	})
	return opus != nil
}
func waveNames(input bool) []string {
	v := "waveOut"
	size := uintptr(84)
	if input {
		v = "waveIn"
		size = 80
	}
	num, _, _ := wm.NewProc(v + "GetNumDevs").Call()
	out := []string{"系统默认设备"}
	for i := uintptr(0); i < num && i < 64; i++ {
		var data [48]uint16
		code, _, _ := wm.NewProc(v+"GetDevCapsW").Call(i, uintptr(unsafe.Pointer(&data)), size)
		name := windows.UTF16ToString(data[4:36])
		if code != 0 || name == "" {
			name = "音频设备"
		}
		out = append(out, name)
	}
	return out
}

type waveFormat struct {
	tag, channels      uint16
	rate, bps          uint32
	align, bits, extra uint16
}
type header struct {
	data           *int16
	size, n        uint32
	user           uintptr
	flags, loops   uint32
	next, reserved uintptr
}

const (
	audioOutFrameSamples = 960
	waveBufferCount      = 8
	waveMaxQueued        = 4
	wavePrebufferSamples = audioOutFrameSamples * 2 // about 40 ms of mixed audio
	playoutUnderrunTicks = 3
	primeTimeoutTicks    = 10 // ~80 ms at the 8 ms mixer tick
	audioDeviceIdle      = 5 * time.Second
)

type device struct {
	h                              uintptr
	api                            string
	pin                            runtime.Pinner
	buffers                        [waveBufferCount][audioOutFrameSamples]int16
	heads                          [waveBufferCount]header
	ready                          int
	write, unprepare, reset, close *windows.LazyProc
}

func newDevice(input bool, id int32) (*device, error) {
	name, send := "waveOut", "Write"
	if input {
		name, send = "waveIn", "AddBuffer"
	}
	d := &device{api: name, write: wm.NewProc(name + send), unprepare: wm.NewProc(name + "UnprepareHeader"), reset: wm.NewProc(name + "Reset"), close: wm.NewProc(name + "Close")}
	fmt := waveFormat{1, 1, 48000, 96000, 2, 16, 0}
	code, _, _ := wm.NewProc(name+"Open").Call(uintptr(unsafe.Pointer(&d.h)), uintptr(uint32(id)), uintptr(unsafe.Pointer(&fmt)), 0, 0, 0)
	if code != 0 {
		return nil, errors.New("音频设备打开失败，请检查设备、权限或占用")
	}
	d.pin.Pin(d)
	for i := range d.heads {
		h := &d.heads[i]
		h.data = &d.buffers[i][0]
		h.size = 1920
		code, _, _ = wm.NewProc(name+"PrepareHeader").Call(d.h, uintptr(unsafe.Pointer(h)), unsafe.Sizeof(*h))
		if code != 0 {
			d.release()
			return nil, errors.New("音频缓冲区初始化失败")
		}
		d.ready++
		if input && !d.submit(i) {
			d.release()
			return nil, errors.New("无法启动麦克风缓冲区")
		}
	}
	if input {
		code, _, _ = wm.NewProc("waveInStart").Call(d.h)
		if code != 0 {
			d.release()
			return nil, errors.New("麦克风无法启动")
		}
	}
	return d, nil
}
func (d *device) submit(i int) bool {
	h := &d.heads[i]
	h.n = 0
	r, _, _ := d.write.Call(d.h, uintptr(unsafe.Pointer(h)), unsafe.Sizeof(*h))
	return r == 0
}

// nextWaveBuffer advances the shared input/output ring. Keeping this in one
// place avoids an input loop hard-coded to a different buffer count than the
// device was opened with (which would skip slots and punch holes in capture).
func nextWaveBuffer(i int) int { return (i + 1) % waveBufferCount }

// queued reports how many output blocks the driver still owns. A block's flag
// is updated by Windows when playback completes, so polling gives us a cheap
// view of the live waveOut backlog without a callback.
func (d *device) queued() int {
	n := 0
	for i := range d.heads {
		if d.heads[i].flags&16 != 0 {
			n++
		}
	}
	return n
}

// slotBusy reports whether the ring slot at pos is still owned by the driver.
// It is the output half of the same WHDR_INQUEUE check queued() counts.
func (d *device) slotBusy(pos int) bool { return d.heads[pos].flags&16 != 0 }

// submitFrame copies one 20 ms frame into the ring and hands it to waveOut. A
// false return means waveOutWrite failed; the caller owns the recovery policy.
func (d *device) submitFrame(pos int, frame *[audioOutFrameSamples]int16) bool {
	copy(d.buffers[pos][:], frame[:])
	return d.submit(pos)
}

// done reports whether the capture buffer at pos has been filled by waveIn
// (WHDR_DONE). frame exposes the completed block; readd re-arms it with
// waveInAddBuffer and reports whether the driver accepted it.
func (d *device) done(pos int) bool     { return d.heads[pos].flags&1 != 0 }
func (d *device) frame(pos int) []int16 { return d.buffers[pos][:] }
func (d *device) readd(pos int) bool    { return d.submit(pos) }

func (d *device) release() {
	d.reset.Call(d.h)
	for i := 0; i < d.ready; i++ {
		h := &d.heads[i]
		d.unprepare.Call(d.h, uintptr(unsafe.Pointer(h)), unsafe.Sizeof(*h))
	}
	d.close.Call(d.h)
	d.pin.Unpin()
}

// voiceEncoder wraps the bundled Opus encoder so record() can rebuild codec
// state when the capture device is reopened. Tests inject a fake encoder to
// observe the lifecycle without loading libopus.
type voiceEncoder interface {
	encode(pcm []int16, dst []byte) []byte
	close()
}

type opusVoiceEncoder struct{ enc uintptr }

func openVoiceEncoder() (voiceEncoder, error) {
	enc := encodeVoice()
	if enc == 0 {
		return nil, errors.New("缺少 libopus.dll")
	}
	return &opusVoiceEncoder{enc: enc}, nil
}

func (e *opusVoiceEncoder) encode(pcm []int16, dst []byte) []byte {
	return encodePCM(e.enc, pcm, dst)
}

func (e *opusVoiceEncoder) close() {
	if e != nil && e.enc != 0 {
		oFree.Call(e.enc)
		e.enc = 0
	}
}

// echoSession is the per-capture-session echo canceller. *echoProcessor
// satisfies it; the interface lets record tests verify that every device
// reopen closes the old canceller and constructs a new one.
type echoSession interface {
	micEchoer
	Close()
}

// agcSetter is implemented by the real SpeexDSP session and by test fakes that
// observe the optional AGC setting. Other echoSession implementations remain
// valid without it.
type agcSetter interface {
	SetAGC(bool) error
}

// recordHooks lets tests substitute the capture backend and the stateful
// per-session DSP/codec constructors. Nil fields use the production WinMM,
// Opus and SpeexDSP implementations; production always leaves it nil.
type recordHooks struct {
	capture captureIO
	encoder func() (voiceEncoder, error)
	echo    func() (echoSession, error)
	chain   func() *micChain
	notice  func(string)
	// observe, when set by tests, receives the input engine's read-only route
	// state after each supervision step (the native soak harness uses it).
	// Production always leaves it nil.
	observe func(inputTickSnapshot)
}

func encodeVoice() uintptr {
	if !audioLibrary() {
		return 0
	}
	var e int32
	enc, _, _ := oCreate.Call(48000, 1, opusApplicationVoIP, uintptr(unsafe.Pointer(&e)))
	if enc != 0 {
		oCtl.Call(enc, opusSetBitrateRequest, 32000)
		oCtl.Call(enc, opusSetComplexityRequest, 5)
		oCtl.Call(enc, opusSetInbandFECRequest, 1)
		// 10% expected loss (up from 6%) makes the bundled libopus spend more
		// LBRR redundancy on 20 ms voice frames so a lost frame can usually be
		// recovered from the next packet. The FEC live tests measure the gain.
		oCtl.Call(enc, opusSetPacketLossPercRequest, 10)
		// DTX is voice-only. During silence libopus 1.6.1 emits 1-byte TOC-only
		// packets instead of ~20-90 byte frames; the receiver decodes them as
		// normal Opus frames, so RTP sequence/timestamp stay continuous.
		oCtl.Call(enc, opusSetDTXRequest, 1)
	}
	return enc
}
func encodePCM(enc uintptr, b []int16, dst []byte) []byte {
	r, _, _ := oPack.Call(enc, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)), uintptr(unsafe.Pointer(&dst[0])), uintptr(len(dst)))
	if r < 1 || r > uintptr(len(dst)) {
		return nil
	}
	return dst[:r]
}
func newDecoder() uintptr {
	if !audioLibrary() {
		return 0
	}
	var e int32
	dec, _, _ := oDecodeNew.Call(48000, 1, uintptr(unsafe.Pointer(&e)))
	return dec
}
func unpack(dec uintptr, b []byte, pcm []int16) []int16 {
	var ptr uintptr
	if len(b) > 0 {
		ptr = uintptr(unsafe.Pointer(&b[0]))
	}
	r, _, _ := oDecode.Call(dec, ptr, uintptr(len(b)), uintptr(unsafe.Pointer(&pcm[0])), uintptr(len(pcm)), 0)
	runtime.KeepAlive(b)
	if r < 1 || r > uintptr(len(pcm)) {
		return nil
	}
	return pcm[:r]
}

// unpackFEC asks libopus to reconstruct the previous lost frame from the
// in-band FEC (LBRR) carried by b, the packet that follows the loss. pcm's
// length is the exact missing-frame duration libopus requires for FEC decode.
// The decoder state advances as if the lost frame had been decoded, so b can
// afterwards be decoded normally (decode_fec=0) on its own playout slot.
// libopus cannot report whether b actually carries LBRR: when it does not, a
// successful return is libopus concealment rather than real redundancy.
func unpackFEC(dec uintptr, b []byte, pcm []int16) []int16 {
	if dec == 0 || len(b) == 0 || len(pcm) == 0 {
		return nil
	}
	r, _, _ := oDecode.Call(dec, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)), uintptr(unsafe.Pointer(&pcm[0])), uintptr(len(pcm)), 1)
	runtime.KeepAlive(b)
	if r < 1 || r > uintptr(len(pcm)) {
		return nil
	}
	return pcm[:r]
}

// sendVoicePacket hands one encoded Opus payload to Pion only when it carries
// bytes. libopus 1.6.1 DTX emits a 1-byte TOC-only packet every 20 ms during
// silence (not an empty payload); that packet must be sent so RTP sequence
// numbers and timestamps stay continuous for the receiver. A truly empty
// result (failed encode or an encoder that returns 0 bytes) must not be
// written: Pion's packetizer skips empty payloads while advancing only the RTP
// timestamp, which would desynchronise timing. Returning whether a payload was
// handed to write keeps this guard directly testable.
func sendVoicePacket(data []byte, write func([]byte) error) bool {
	if len(data) == 0 || write == nil {
		return false
	}
	return write(data) == nil
}

// decodeJitterFrame performs the libopus work and commit for one playout
// decision. audioIn uses this exact path, and the FEC/DTX live tests drive it
// with real packets, so the production decode order is exercised:
//   - Play decodes the packet normally (decode_fec=0) into the full PCM buffer,
//     which also preserves multi-frame packets (e.g. 60 ms).
//   - FEC reconstructs the missing previous frame from the following packet
//     (decode_fec=1, exactly the missing frame's duration). The following
//     packet stays queued and is decoded normally on its own slot. If the FEC
//     decode fails, the missing slot falls back to PLC and the reference
//     packet is still left untouched.
//   - PLC generates concealment for decision.samples with data=nil.
func decodeJitterFrame(j *audioJitter, dec uintptr, d audioJitterDecision, pcmBuf []int16) []int16 {
	frame := func(samples int) []int16 {
		if samples > 0 && samples <= len(pcmBuf) {
			return pcmBuf[:samples]
		}
		return pcmBuf
	}
	switch d.action {
	case audioJitterPlay:
		pcm := unpack(dec, d.payload, pcmBuf)
		if len(pcm) == 0 {
			j.commit(0, true)
			return nil
		}
		j.commit(len(pcm), false)
		return pcm
	case audioJitterFEC:
		if pcm := unpackFEC(dec, d.payload, frame(d.samples)); len(pcm) > 0 {
			j.commitFEC(len(pcm), true)
			return pcm
		}
		// No usable FEC in the reference packet: conceal this slot, count the
		// failed attempt and leave the reference packet queued for its slot.
		pcm := unpack(dec, nil, frame(d.samples))
		j.commitFEC(len(pcm), false)
		return pcm
	case audioJitterPLC:
		pcm := unpack(dec, nil, frame(d.samples))
		j.commit(len(pcm), true)
		return pcm
	default:
		return nil
	}
}

// Master bus soft limiter. Each source is converted from PCM16 to a full-scale
// float, multiplied by its 0..200% member volume and summed; the sum then goes
// through one soft limiter before PCM16 conversion for waveOut. There is no
// hard-clamp path: |x| <= 0.5 (-6 dBFS) is transparent, above it a C1
// (value- and slope-continuous) tanh knee approaches the 0.98 ceiling, so the
// int16 conversion can never reach the rails.
const (
	masterLimitThreshold = 0.5  // -6 dBFS: below this the bus is untouched
	masterLimitCeiling   = 0.98 // asymptotic ceiling of the soft knee
)

// masterSoftLimit maps a full-scale mixed sample to the limited bus output.
// The second result reports whether the soft knee engaged.
func masterSoftLimit(x float64) (float64, bool) {
	a := math.Abs(x)
	if a <= masterLimitThreshold {
		return x, false
	}
	span := masterLimitCeiling - masterLimitThreshold
	y := masterLimitThreshold + span*math.Tanh((a-masterLimitThreshold)/span)
	if x < 0 {
		y = -y
	}
	return y, true
}

// pcm16FromUnit converts a full-scale float sample to PCM16 with round-to-
// nearest. The limiters bound their output well inside ±1.0, so the rails are
// only a defensive invariant; hitting one is counted as hard clipping so the
// bus/mic statistics can prove it never happens.
func pcm16FromUnit(x float64) (int16, bool) {
	v := math.Round(x * 32768)
	if v > 32767 {
		return 32767, true
	}
	if v < -32768 {
		return -32768, true
	}
	return int16(v), false
}

// audioBusStats is a snapshot of the master bus that feeds waveOut. Peak, RMS
// and MixPeak are linear amplitudes where 1.0 is digital full scale.
type audioBusStats struct {
	Frames         uint64  // 20 ms output frames rendered
	Samples        uint64  // output samples rendered
	MixPeak        float64 // loudest source sum before the master limiter
	Peak           float64 // loudest final PCM output after the limiter
	RMS            float64 // RMS of the final PCM output over every rendered sample
	LimitedSamples uint64  // samples above 0.5 that entered the soft knee
	HardClip       uint64  // samples pinned to an int16 rail; 0 while the limiter holds
}

// PeakDBFS and RMSDBFS report the bus levels in dBFS.
func (s audioBusStats) PeakDBFS() float64 { return busDBFS(s.Peak) }
func (s audioBusStats) RMSDBFS() float64  { return busDBFS(s.RMS) }

func busDBFS(x float64) float64 {
	if x <= 0 {
		return -120
	}
	return 20 * math.Log10(x)
}

type audioMix struct {
	sync.Mutex
	sources map[*audioSource]bool
	n       *nativeCall
	echoRef *echoReference
	stats   audioBusStats
	sumSq   float64
	// testHooks is nil in production. The native soak test installs it to run
	// the real mixer/playout loop against fake devices and observe engine
	// telemetry; production never sets it and takes the unchanged WinMM path.
	testHooks *audioMixTestHooks
}

// audioMixTestHooks are the optional injection points for audioMix.run. They
// exist only so tests (the native soak harness) can drive the real
// playback/mixing/playout path with fake sinks and collect telemetry without
// exposing a test mode in the shipped binary. Every field is nil in production.
type audioMixTestHooks struct {
	outputIO  outputDeviceIO
	telemetry func(outputTickSnapshot)
	notice    func(string)
	refReset  func()
}
type audioSource struct {
	pcm     []int16
	monitor bool
	id      string
	// kind is the remote track kind: audioKindMic ("mic", voice) or
	// audioKindSound ("sound", shared system sound). Legacy sources without a
	// kind keep the original microphone/voice gain; monitor sources ignore
	// gains entirely (raw/3 ear-monitor path).
	kind string
}

func newAudioMix(n *nativeCall) *audioMix {
	m := &audioMix{sources: make(map[*audioSource]bool), n: n, echoRef: newEchoReference()}
	go m.run()
	return m
}
func (m *audioMix) enqueue(s *audioSource, b []int16) {
	if len(b) == 0 {
		return
	}
	m.Lock()
	defer m.Unlock()
	if m.n.mutedSink.Load() && !s.monitor {
		return
	}
	m.sources[s] = true
	if len(s.pcm) > 6720 {
		s.pcm = s.pcm[len(s.pcm)-1920:]
	}
	s.pcm = append(s.pcm, b...)
}
func (m *audioMix) drop(s *audioSource) { m.Lock(); delete(m.sources, s); m.Unlock() }

// takeFrameFloat consumes exactly one 20 ms output frame from every source that
// has a complete frame available, converts each PCM16 sample to a full-scale
// float32 and sums it scaled by that source's independent 0..200% gain (voice
// from peerVolume, shared sound from soundVolume with soundMuted as a 0% mute
// overlay). Keeping partial frames in place is important: WebRTC peers can send
// 10 ms Opus frames, and splitting one of those into a zero-filled output block
// would insert an audible hole every 20 ms. The caller's buffer is cleared
// first.
func (m *audioMix) takeFrameFloat(sum *[audioOutFrameSamples]float32) bool {
	m.Lock()
	defer m.Unlock()
	return m.takeFrameFloatLocked(sum)
}

// sourceGain resolves the playback gain for one remote source from the
// independent per-peer mic/sound state. Monitor sources never call this (they
// play raw/3); legacy sources without a kind, and any unknown kind, keep the
// original microphone/voice mapping. volumeMu is read on every 20 ms frame, so
// a volume/mute command takes effect on the next mixed frame; frames already
// buffered for a source are consumed with the new gain (muting never drops the
// timing of a live source).
func (n *nativeCall) sourceGain(id, kind string) int {
	n.volumeMu.RLock()
	defer n.volumeMu.RUnlock()
	return n.peerGainLocked(id, kind)
}

func (m *audioMix) takeFrameFloatLocked(sum *[audioOutFrameSamples]float32) bool {
	clear(sum[:])
	used := false
	muted := m.n.mutedSink.Load()
	for s := range m.sources {
		if muted && !s.monitor {
			s.pcm = nil
			continue
		}
		if len(s.pcm) < audioOutFrameSamples {
			continue
		}
		// Monitors stay at 100% (raw/3); remote sources use their own kind's
		// gain, clamped again inside peerGainLocked for direct map writers.
		gain := audioGainDefault
		if !s.monitor && s.id != "" {
			gain = m.n.sourceGain(s.id, s.kind)
		}
		scale := float32(gain) / float32(100*32768)
		for i, v := range s.pcm[:audioOutFrameSamples] {
			sum[i] += float32(v) * scale
		}
		s.pcm = s.pcm[audioOutFrameSamples:]
		used = true
	}
	return used
}

// takeFramePCM renders one 20 ms output frame end to end: float mix of all
// ready sources, master soft limiter, PCM16 conversion and bus statistics. It
// is the only path waveOut is fed from; the limiter's 0.98 ceiling keeps every
// sample inside int16, so no sample ever needs hard clamping.
func (m *audioMix) takeFramePCM(out *[audioOutFrameSamples]int16) bool {
	m.Lock()
	defer m.Unlock()
	var mix [audioOutFrameSamples]float32
	if !m.takeFrameFloatLocked(&mix) {
		return false
	}
	var limited, hardClip uint64
	var peak, sumSq float64
	for i, mx := range mix {
		x := float64(mx)
		if a := math.Abs(x); a > m.stats.MixPeak {
			m.stats.MixPeak = a
		}
		y, lim := masterSoftLimit(x)
		if lim {
			limited++
		}
		pcm, clipped := pcm16FromUnit(y)
		if clipped {
			hardClip++
		}
		out[i] = pcm
		o := float64(pcm) / 32768
		if a := math.Abs(o); a > peak {
			peak = a
		}
		sumSq += o * o
	}
	m.stats.Frames++
	m.stats.Samples += audioOutFrameSamples
	m.stats.LimitedSamples += limited
	m.stats.HardClip += hardClip
	if peak > m.stats.Peak {
		m.stats.Peak = peak
	}
	m.sumSq += sumSq
	m.stats.RMS = math.Sqrt(m.sumSq / float64(m.stats.Samples))
	return true
}

// busStats returns a copy of the master bus statistics.
func (m *audioMix) busStats() audioBusStats {
	m.Lock()
	defer m.Unlock()
	return m.stats
}

// publishEchoRef feeds the final limited PCM frame that was just handed to
// waveOut into the echo reference ring. The reference buffer compensates the
// output latency itself; the mixer only supplies the frame and the submission
// time. Nil-safe for tests and mixes without a reference.
func (m *audioMix) publishEchoRef(frame []int16, at time.Time) {
	if m == nil || m.echoRef == nil {
		return
	}
	m.echoRef.Push(frame, at)
}

// resetEchoRef invalidates all retained far-end frames. It is hooked into the
// output engine's device release, including route changes and failures.
func (m *audioMix) resetEchoRef() {
	if m != nil && m.echoRef != nil {
		m.echoRef.Reset()
	}
}

// echoFrameAt returns the echo-reference frame aligned with a microphone frame
// captured at t. It always returns audioOutFrameSamples samples (zeros when no
// reference/mix is available) so it can be passed straight to the AEC stage.
func (m *audioMix) echoFrameAt(t time.Time) []int16 {
	if m != nil && m.echoRef != nil {
		if ref := m.echoRef.FrameAt(t); len(ref) == audioOutFrameSamples {
			return ref
		}
	}
	return make([]int16, audioOutFrameSamples)
}

// bufferState reports whether any source has one playable 20 ms frame (ready)
// and whether there is enough surplus to start or resume with a small output
// lookahead (primed). Priming matters after an underrun or a pause: starting
// with a single frame gives waveOut only one block of margin against Go or OS
// scheduling delays.
func (m *audioMix) bufferState() (ready, primed bool) {
	m.Lock()
	defer m.Unlock()
	muted := m.n.mutedSink.Load()
	for s := range m.sources {
		if muted && !s.monitor {
			s.pcm = nil
			continue
		}
		if len(s.pcm) >= audioOutFrameSamples {
			ready = true
			if len(s.pcm) >= wavePrebufferSamples {
				primed = true
			}
		}
	}
	return ready, primed
}

// playoutGovernor decides when the mixer should wait to rebuild a small
// waveOut backlog. It is deliberately tiny and pure so its transitions can be
// tested without opening an audio device.
type playoutGovernor struct {
	waitingPrime bool
	emptyTicks   int
	primeTicks   int
}

func newPlayoutGovernor() *playoutGovernor {
	return &playoutGovernor{waitingPrime: true}
}

func (g *playoutGovernor) reset() {
	g.waitingPrime = true
	g.emptyTicks = 0
	g.primeTicks = 0
}

// update observes the current buffer and device state and reports whether
// playback should keep waiting for prebuffer. ready means at least one frame is
// available; primed means a prebuffer target is buffered; queued is the number
// of blocks still owned by waveOut.
func (g *playoutGovernor) update(ready, primed bool, queued int) bool {
	if !ready && queued == 0 {
		if g.emptyTicks < playoutUnderrunTicks {
			g.emptyTicks++
		}
		if g.emptyTicks >= playoutUnderrunTicks {
			g.waitingPrime = true
		}
	} else {
		g.emptyTicks = 0
	}
	if g.waitingPrime {
		switch {
		case primed:
			g.waitingPrime = false
			g.primeTicks = 0
		case ready:
			// Short isolated sounds (for example a single 20 ms system cue)
			// may never accumulate two frames. Do not hold them forever; after
			// a bounded wait, start with whatever is available.
			g.primeTicks++
			if g.primeTicks >= primeTimeoutTicks {
				g.waitingPrime = false
				g.primeTicks = 0
			}
		default:
			g.primeTicks = 0
		}
	} else {
		g.primeTicks = 0
	}
	return g.waitingPrime
}

func (m *audioMix) run() {
	if m.n.test {
		return
	}
	// The mixer goroutine is the only owner of the waveOut handle. The engine
	// keeps the existing 8 ms tick, 8-slot ring, 4 in-flight cap, 40 ms
	// prebuffer and 5 s idle release, and adds WinMM-only default following,
	// explicit-device fallback, a queue-progress watchdog and bounded backoff.
	var (
		io        outputDeviceIO = winmmOutputIO{}
		telemetry func(outputTickSnapshot)
		noticeFn  = note
		resetRef  = m.resetEchoRef
	)
	if h := m.testHooks; h != nil {
		if h.outputIO != nil {
			io = h.outputIO
		}
		telemetry = h.telemetry
		if h.notice != nil {
			noticeFn = h.notice
		}
		if h.refReset != nil {
			reset := m.resetEchoRef
			resetRef = func() { reset(); h.refReset() }
		}
	}
	eng := newOutputEngine(io, outputHooks{
		takeFrame: m.takeFramePCM,
		publish: func(frame *[audioOutFrameSamples]int16, at time.Time) {
			// Keep the original reference timestamp: the submit instant, not
			// the mixer tick's scheduled time (AEC aligns against 80 ms).
			m.publishEchoRef(frame[:], time.Now())
		},
		// Frames kept for the echo canceller belong to the old endpoint. Drop
		// them whenever the mixer releases its waveOut handle (default switch,
		// explicit fallback, write failure, watchdog or idle release) so the
		// AEC never subtracts a reference that the new endpoint is not playing.
		resetReference: resetRef,
		notice:         noticeFn,
		waiting:        m.n.outputWaiting.Store,
		telemetry:      telemetry,
	})
	ticker := time.NewTicker(8 * time.Millisecond)
	defer ticker.Stop()
	for now := range ticker.C {
		ready, primed := m.bufferState()
		eng.tick(now, ready, primed, m.n.output.Load(), m.n.outputRetry.Load())
	}
}

// micTransmitOn reports whether captured audio should be published as a live
// microphone: the user's intent must be on (not gated by push-to-talk/hold) and
// the capture session must actually be ready. A device that is still opening,
// waiting for its first block or retrying after a failure is never reported as
// an open microphone.
func micTransmitOn(hold, pttHeld, ready bool) bool {
	return ready && (!hold || pttHeld)
}

func (n *nativeCall) startInput(monitor bool) {
	ctx, stop := context.WithCancel(context.Background())
	n.inputGen++
	gen := n.inputGen
	l := n.media
	n.micReady.Store(false)
	// Normal opening is not a failure: let the UI show "正在开启…" until the
	// first captured block (micReady) or a device failure (micWaiting).
	n.micWaiting.Store(false)
	if monitor {
		n.stopMonitor = stop
	} else {
		n.stopMic = stop
		n.micEnabled.Store(false)
	}
	go func() {
		err := n.record(ctx, l, monitor)
		n.post(func() {
			// A newer mic/monitor session may already have replaced this one;
			// its state must not be clobbered by the old goroutine's cleanup.
			if n.inputGen != gen {
				return
			}
			if ctx.Err() != nil {
				// Cancelled by micOff/stopPreview/detach, which already cleared
				// the visible state. Never resurface a waiting flag here.
				n.micReady.Store(false)
				n.micWaiting.Store(false)
				return
			}
			n.micReady.Store(false)
			n.micWaiting.Store(false)
			if monitor {
				n.stopPreview()
			} else {
				n.micOff()
			}
			if err != nil {
				note(err.Error())
			}
			n.state()
		})
	}()
}
func (n *nativeCall) record(ctx context.Context, l *link, monitor bool) error {
	var src audioSource
	src.monitor = true
	defer n.mix.drop(&src)

	// Test hooks are nil in production; they let record tests substitute the
	// capture backend and the per-session codec/DSP constructors.
	hooks := n.inputHooks
	noticeFn := note
	makeEncoder := openVoiceEncoder
	makeEcho := func() (echoSession, error) { return newEchoProcessorWithAGC(n.agc.Load()) }
	makeChain := newMicChain
	var capture captureIO = winmmInputIO{}
	if hooks != nil {
		if hooks.notice != nil {
			noticeFn = hooks.notice
		}
		if hooks.encoder != nil {
			makeEncoder = hooks.encoder
		}
		if hooks.echo != nil {
			makeEcho = hooks.echo
		}
		if hooks.chain != nil {
			makeChain = hooks.chain
		}
		if hooks.capture != nil {
			capture = hooks.capture
		}
	}
	// Keep the old fail-fast behaviour when libopus is missing, unless a test
	// injected its own encoder.
	if !monitor && (hooks == nil || hooks.encoder == nil) && !audioLibrary() {
		return errors.New("缺少 libopus.dll")
	}

	var (
		enc                  voiceEncoder
		echoProc             echoSession
		chain                *micChain
		echo                 micEchoer
		reportedEchoFallback bool
		echoInitWarned       bool
		agcApplied           bool
		agcWarned            bool
	)
	defer func() {
		if echoProc != nil {
			echoProc.Close()
		}
		if enc != nil {
			enc.close()
		}
	}()
	// setup builds a fresh per-session pipeline: a new mic chain, a new Opus
	// encoder and (for real capture) a new echo canceller, closing the previous
	// instances first so no Speex/Opus state leaks across device sessions.
	// --simulate still skips AEC/NS so the synthetic loop stays deterministic;
	// high-pass, pre-gain, compressor, limiter and gate still run on it.
	setup := func() error {
		if echoProc != nil {
			echoProc.Close()
			echoProc = nil
			echo = nil
		}
		agcApplied = false
		if !monitor {
			chain = makeChain()
			if enc != nil {
				enc.close()
				enc = nil
			}
			e, err := makeEncoder()
			if err != nil {
				return err
			}
			enc = e
			if !n.test {
				proc, err := makeEcho()
				if err != nil {
					if !echoInitWarned {
						echoInitWarned = true
						noticeFn("回声消除/降噪初始化失败，已回退原始麦克风")
					}
				} else if proc != nil {
					echoProc = proc
					echo = proc
					// The production constructor already starts with the current
					// setting; this also applies it to injected test sessions and
					// keeps agcApplied in sync. SetAGC is a no-op when unchanged.
					if setter, ok := proc.(agcSetter); ok {
						want := n.agc.Load()
						if err := setter.SetAGC(want); err != nil {
							if !agcWarned {
								agcWarned = true
								noticeFn("自动增益初始化失败，已按关闭处理")
							}
						} else {
							agcApplied = want
						}
					}
				}
			}
		}
		reportedEchoFallback = false
		return nil
	}

	var eng *inputEngine
	if n.test {
		if err := setup(); err != nil {
			return err
		}
	} else {
		// record is the only goroutine holding the waveIn handle. The engine
		// keeps the "user wants the mic on" intent alive across device failures
		// and reports every new session so the pipeline is rebuilt above.
		ch := captureHooks{
			notice: noticeFn,
			status: func(ready, waiting bool) {
				n.micReady.Store(ready)
				n.micWaiting.Store(waiting)
				if waiting {
					// Do not leave a stale level meter on screen while capture
					// is waiting for a device or for its first block.
					emit(M{"t": "level", "value": 0})
				}
			},
		}
		if hooks != nil {
			ch.observe = hooks.observe
		}
		eng = newInputEngine(ctx, capture, monitor, ch)
		// A retry clicked while the mic was off is consumed by the previous
		// session; the fresh session starts from the current generation and
		// performs its normal first open without an extra forced retry.
		eng.lastRetry = n.inputRetry.Load()
		defer eng.close()
	}

	dt := time.Millisecond * 4
	if n.test {
		dt = 20 * time.Millisecond
	}
	tick := time.NewTicker(dt)
	defer tick.Stop()
	var packet [1500]byte
	var monitorBuf [audioOutFrameSamples]int16
	var frameBuf [audioOutFrameSamples]int16
	var frames int
	simReady := false
	for {
		select {
		case <-ctx.Done():
			return nil
		case now := <-tick.C:
			// Cancellation/mute/leave must win over a tick that was already
			// queued: never open, read, enqueue or send after ctx is done.
			if ctx.Err() != nil {
				return nil
			}
			if n.test {
				for i := range frameBuf {
					frameBuf[i] = int16(math.Sin(float64(i)*2*math.Pi/96) * 2400)
				}
				if !simReady {
					simReady = true
					n.micReady.Store(true)
					n.micWaiting.Store(false)
				}
			} else {
				if eng.supervise(now, n.input.Load(), n.inputRetry.Load()) {
					if err := setup(); err != nil {
						return err
					}
				}
				if ctx.Err() != nil {
					return nil
				}
				if _, ok := eng.read(now, frameBuf[:]); !ok {
					continue
				}
			}
			b := frameBuf[:]
			// Experimental AGC can be toggled while the microphone is live. The
			// switch rebuilds only the SpeexDSP preprocessor (same canceller), so
			// the learned echo path survives; the next captured frame uses it.
			if echoProc != nil {
				if setter, ok := echoProc.(agcSetter); ok {
					if want := n.agc.Load(); want != agcApplied {
						if err := setter.SetAGC(want); err != nil {
							if !agcWarned {
								agcWarned = true
								noticeFn("自动增益切换失败，已保持原设置")
							}
						} else {
							agcApplied = want
						}
					}
				}
			}
			frames++
			// The level meter keeps its original meaning: the raw capture peak
			// before any processing, so the UI reads exactly as it did before.
			peak := 0
			for _, v := range b {
				y := int(v)
				if y < 0 {
					y = -y
				}
				peak = max(peak, y)
			}
			if frames%8 == 0 {
				emit(M{"t": "level", "value": min(100, peak*100/12000)})
			}
			if monitor {
				// Ear monitor: untouched raw capture at the old /3 gain. No
				// AEC/NS, high-pass, pre-gain, compressor, limiter or gate.
				n.mix.enqueue(&src, monitorFrame(monitorBuf[:], b))
				continue
			}
			// Run the transmit chain on every captured frame, even while
			// push-to-talk has the mic gated off: the AEC/NS state and its
			// far-end history must stay aligned with live playback so echo is
			// cancelled from the first syllable after unmute (the AEC+NS stage
			// costs about 1% of one core). The result is simply not published
			// while the mic is disabled. Gain and gate are read live from the
			// settings atomics on every frame, so a device reopen preserves
			// the user's sliders; PTT/hold is re-evaluated by the main loop.
			var played []int16
			if echoProc != nil {
				played = n.mix.echoFrameAt(now)
			}
			out := chain.process(b, played, echo, int(n.gain.Load()), float64(n.threshold.Load()))
			if echoProc != nil && !reportedEchoFallback && chain.echoFailed() {
				reportedEchoFallback = true
				noticeFn("回声消除处理异常，已回退原始麦克风")
			}
			if !n.micEnabled.Load() {
				continue
			}
			// Voice DTX: libopus 1.6.1 emits a 1-byte TOC-only packet during
			// silence, which must still be sent so the RTP sequence number and
			// timestamp stay continuous. Truly empty encodes are dropped by
			// sendVoicePacket and never reach Pion.
			data := enc.encode(out, packet[:])
			sendVoicePacket(data, func(payload []byte) error {
				return sample(l.mic, payload, 20*time.Millisecond)
			})
		}
	}
}
func (l *link) audioIn(t *webrtc.TrackRemote, id, kind string) {
	dec := newDecoder()
	if dec == 0 {
		return
	}
	defer oDecodeFree.Call(dec)
	var pcmBuf [5760]int16
	s := audioSource{id: id, kind: kind}
	defer l.n.mix.drop(&s)

	// Keep reading independently of the playout clock: a packet that arrives
	// while libopus or the mixer is busy must still make it into the reorder
	// buffer before its playout slot is due.
	type incomingPacket struct {
		seq     uint16
		payload []byte
		at      time.Time
	}
	incoming := make(chan incomingPacket, 64)
	go func() {
		defer close(incoming)
		for {
			pkt, _, err := t.ReadRTP()
			if err != nil {
				return
			}
			// TrackRemote can reuse or release RTP storage after the next read.
			payload := append([]byte(nil), pkt.Payload...)
			select {
			case incoming <- incomingPacket{seq: pkt.SequenceNumber, payload: payload, at: time.Now()}:
			case <-l.ctx.Done():
				return
			}
		}
	}()

	watched := func() bool {
		if kind != "sound" {
			return true
		}
		l.lock.Lock()
		defer l.lock.Unlock()
		return id == l.watchID
	}

	jitter := newAdaptiveAudioJitter()
	// Recover an isolated lost packet from the following packet's in-band FEC
	// before falling back to PLC. Consecutive losses and tail loss keep the
	// existing PLC/resync behaviour.
	jitter.enableFEC()
	tick := time.NewTicker(audioJitterTick)
	defer tick.Stop()
	count := 0
	for {
		select {
		case <-l.ctx.Done():
			return
		case pkt, ok := <-incoming:
			if !ok {
				return
			}
			if watched() {
				jitter.push(pkt.seq, pkt.payload, pkt.at)
			}
		case now := <-tick.C:
			if !watched() {
				jitter.reset()
				continue
			}
			d := jitter.next(now)
			if d.action != audioJitterPlay && d.action != audioJitterFEC && d.action != audioJitterPLC {
				continue
			}
			// decodeJitterFrame decodes Play, FEC (with PLC fallback) or PLC and
			// commits the outcome. opus_decode with data=nil generates PLC for
			// exactly d.samples, which is also the duration nextAt advances by.
			pcm := decodeJitterFrame(jitter, dec, d, pcmBuf[:])
			if len(pcm) == 0 {
				continue
			}
			if l.n.test {
				// Only audible frames count toward the smoke-test total;
				// concealment does not. An FEC-recovered frame is audible and
				// advances the same counter as a normally played packet.
				if d.action != audioJitterPLC {
					count++
					if count == 30 {
						emit(M{"t": "gotAudio", "frames": count, "kind": kind})
					}
				}
				continue
			}
			l.n.mix.enqueue(&s, pcm)
		}
	}
}
