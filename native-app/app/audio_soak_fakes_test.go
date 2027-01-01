//go:build windows && soundnative

package main

import (
	"context"
	"errors"
	"math"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"
)

// This file contains the test-only fake devices, synthetic Opus sources and
// telemetry used by TestNativeSoakFakeEngine (audio_soak_test.go). Nothing
// here is compiled into SoundCore.exe: the production binary never exposes the
// fake mode, and the production seams it drives (audioMix.testHooks,
// outputHooks.telemetry, captureHooks.observe) are nil in production.

const (
	soakMicToneHz     = 500.0
	soakSoundToneHz   = 750.0
	soakMonitorToneHz = 1600.0
	soakMicAmp        = 2200.0
	soakSoundAmp      = 2200.0
	soakMonitorAmp    = 2400.0
	soakFrameDur      = 20 * time.Millisecond
)

// --- band meter -------------------------------------------------------------

// bandMeter measures the per-source tone energy in the PCM frames actually
// handed to the fake output sink. The three synthetic sources sit on exact
// 50 Hz Goertzel bins (500/750/1600 Hz); a Hann window keeps leakage between
// bins negligible. Ratios of band power between scenario windows verify the
// real mixer's per-kind gains, mutes, global deaf and the raw/3 monitor path.
type bandMeter struct {
	mu      sync.Mutex
	bands   []float64
	coeff   []float64
	hann    []float64
	energy  []float64
	samples uint64
	frames  uint64
	sumSq   float64
	peak    float64
}

func newBandMeter(bands []float64) *bandMeter {
	m := &bandMeter{
		bands:  append([]float64(nil), bands...),
		hann:   make([]float64, audioOutFrameSamples),
		coeff:  make([]float64, len(bands)),
		energy: make([]float64, len(bands)),
	}
	for i := range m.hann {
		m.hann[i] = 0.5 - 0.5*math.Cos(2*math.Pi*float64(i)/float64(len(m.hann)-1))
	}
	for i, f := range bands {
		m.coeff[i] = 2 * math.Cos(2*math.Pi*f/48000)
	}
	return m
}

// observePCM accounts one 20 ms output frame.
func (m *bandMeter) observePCM(frame []int16) {
	if len(frame) == 0 {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var sq float64
	pk := m.peak
	for _, v := range frame {
		f := float64(v) / 32768
		sq += f * f
		if a := math.Abs(f); a > pk {
			pk = a
		}
	}
	m.sumSq += sq
	m.peak = pk
	m.samples += uint64(len(frame))
	m.frames++
	for bi, c := range m.coeff {
		var s1, s2 float64
		for i, v := range frame {
			w := m.hann[i]
			s0 := float64(v)/32768*w + c*s1 - s2
			s2 = s1
			s1 = s0
		}
		e := s1*s1 + s2*s2 - s1*s2*c
		if e < 0 {
			e = 0
		}
		m.energy[bi] += e
	}
}

type bandSnapshot struct {
	Bands   []float64
	Energy  []float64
	Samples uint64
	Frames  uint64
	RMS     float64
	Peak    float64
}

func (m *bandMeter) snapshot() bandSnapshot {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := bandSnapshot{
		Bands:   append([]float64(nil), m.bands...),
		Energy:  append([]float64(nil), m.energy...),
		Samples: m.samples,
		Frames:  m.frames,
		Peak:    m.peak,
	}
	if m.samples > 0 {
		s.RMS = math.Sqrt(m.sumSq / float64(m.samples))
	}
	return s
}

// meanPower returns the per-band mean windowed energy per sample between two
// snapshots (a and b, b later). Windowed absolute values are not comparable to
// unwindowed power, which is fine: only ratios of these values are used.
func meanPower(a, b bandSnapshot) []float64 {
	dn := b.Samples - a.Samples
	out := make([]float64, len(b.Energy))
	if dn == 0 {
		return out
	}
	for i := range out {
		var av float64
		if i < len(a.Energy) {
			av = a.Energy[i]
		}
		de := b.Energy[i] - av
		if de < 0 {
			de = 0
		}
		out[i] = de / float64(dn)
	}
	return out
}

// --- fake output device -----------------------------------------------------

// soakOutputIO is a scripted, real-time fake waveOut backend. The playout
// engine, governor, limiter and mixer are the production implementations; only
// the driver underneath them (and the device clock) is fake.
type soakOutputIO struct {
	mu        sync.Mutex
	prefID    int32
	prefEP    string
	prefOK    bool
	endpoints map[int32]string

	failOpens  int
	failWrites int
	stall      bool

	opens          []soakOpenAttempt
	openFailures   int
	releases       int
	submitAttempts int
	submitOK       int
	writeFailures  int
	maxQueued      int
	devices        []*soakOutputDevice
	current        *soakOutputDevice
	meter          *bandMeter
}

type soakOpenAttempt struct {
	At time.Time
	ID int32
	OK bool
}

type soakOutputDevice struct {
	io         *soakOutputIO
	id         int32
	session    int
	slotDue    [waveBufferCount]time.Time
	due        []time.Time
	submits    int
	writeFails int
	released   bool
	openedAt   time.Time
}

func newSoakOutputIO(meter *bandMeter) *soakOutputIO {
	return &soakOutputIO{
		prefID:    0,
		prefEP:    "EP-SPK1",
		prefOK:    true,
		endpoints: map[int32]string{3: "EP-USB", 4: "EP-HDMI"},
		meter:     meter,
	}
}

func (f *soakOutputIO) preferred() (int32, string, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.prefID, f.prefEP, f.prefOK
}

func (f *soakOutputIO) endpoint(id int32) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.endpoints[id]
}

func (f *soakOutputIO) open(id int32) (outputDevice, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := time.Now()
	if f.failOpens > 0 {
		f.failOpens--
		f.openFailures++
		f.opens = append(f.opens, soakOpenAttempt{At: now, ID: id, OK: false})
		return nil, errors.New("fake output open failed")
	}
	d := &soakOutputDevice{io: f, id: id, session: len(f.devices) + 1, openedAt: now}
	f.devices = append(f.devices, d)
	f.current = d
	f.opens = append(f.opens, soakOpenAttempt{At: now, ID: id, OK: true})
	return d, nil
}

// expireLocked drops completed driver blocks. A stall freezes completions so
// queued() stops making progress, which is what the 1.5 s queue watchdog sees.
func (d *soakOutputDevice) expireLocked(now time.Time) {
	if d.io.stall {
		return
	}
	for len(d.due) > 0 && !d.due[0].After(now) {
		d.due = d.due[1:]
	}
}

func (d *soakOutputDevice) queued() int {
	f := d.io
	f.mu.Lock()
	defer f.mu.Unlock()
	d.expireLocked(time.Now())
	return len(d.due)
}

func (d *soakOutputDevice) slotBusy(pos int) bool {
	f := d.io
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.stall {
		return true
	}
	now := time.Now()
	d.expireLocked(now)
	return !d.slotDue[pos].IsZero() && d.slotDue[pos].After(now)
}

// submitFrame copies the final limited PCM frame into the fake ring and models
// a 20 ms waveOut block. A successfully accepted frame is delivered to the band
// meter, exactly the PCM that a real waveOut driver would play.
func (d *soakOutputDevice) submitFrame(pos int, frame *[audioOutFrameSamples]int16) bool {
	f := d.io
	f.mu.Lock()
	defer f.mu.Unlock()
	f.submitAttempts++
	if f.failWrites > 0 {
		f.failWrites--
		f.writeFailures++
		d.writeFails++
		return false
	}
	now := time.Now()
	d.expireLocked(now)
	base := now
	if n := len(d.due); n > 0 && d.due[n-1].After(base) {
		base = d.due[n-1]
	}
	doneAt := base.Add(soakFrameDur)
	d.due = append(d.due, doneAt)
	d.slotDue[pos] = doneAt
	d.submits++
	f.submitOK++
	if len(d.due) > f.maxQueued {
		f.maxQueued = len(d.due)
	}
	if f.meter != nil {
		f.meter.observePCM(frame[:])
	}
	return true
}

func (d *soakOutputDevice) release() {
	f := d.io
	f.mu.Lock()
	defer f.mu.Unlock()
	if d.released {
		return
	}
	d.released = true
	d.due = nil
	f.releases++
	if f.current == d {
		f.current = nil
	}
}

func (f *soakOutputIO) setStall(v bool) {
	f.mu.Lock()
	f.stall = v
	f.mu.Unlock()
}
func (f *soakOutputIO) setFailWrites(n int) {
	f.mu.Lock()
	f.failWrites = n
	f.mu.Unlock()
}
func (f *soakOutputIO) setFailOpens(n int) {
	f.mu.Lock()
	f.failOpens = n
	f.mu.Unlock()
}
func (f *soakOutputIO) setPreferred(id int32, ep string, ok bool) {
	f.mu.Lock()
	f.prefID, f.prefEP, f.prefOK = id, ep, ok
	f.mu.Unlock()
}
func (f *soakOutputIO) setEndpoint(id int32, ep string) {
	f.mu.Lock()
	if ep == "" {
		delete(f.endpoints, id)
	} else {
		f.endpoints[id] = ep
	}
	f.mu.Unlock()
}
func (f *soakOutputIO) clearFaults() {
	f.mu.Lock()
	f.stall = false
	f.failWrites = 0
	f.failOpens = 0
	f.mu.Unlock()
}

type soakIOSnapshot struct {
	PreferredID       int32
	PreferredEndpoint string
	PreferredOK       bool
	OpenedDevices     int
	OpenFailures      int
	Releases          int
	SubmitAttempts    int
	SubmitOK          int
	WriteFailures     int
	MaxQueue          int
	CurrentOpen       bool
	CurrentSubmits    int
	CurrentWriteFails int
	CurrentReleased   bool
}

func (f *soakOutputIO) snapshot() soakIOSnapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := soakIOSnapshot{
		PreferredID:       f.prefID,
		PreferredEndpoint: f.prefEP,
		PreferredOK:       f.prefOK,
		OpenedDevices:     len(f.devices),
		OpenFailures:      f.openFailures,
		Releases:          f.releases,
		SubmitAttempts:    f.submitAttempts,
		SubmitOK:          f.submitOK,
		WriteFailures:     f.writeFailures,
		MaxQueue:          f.maxQueued,
		CurrentOpen:       f.current != nil,
	}
	if f.current != nil {
		s.CurrentSubmits = f.current.submits
		s.CurrentWriteFails = f.current.writeFails
		s.CurrentReleased = f.current.released
	}
	return s
}

func (f *soakOutputIO) openAttempts() []soakOpenAttempt {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]soakOpenAttempt(nil), f.opens...)
}

// --- fake capture device ----------------------------------------------------

// soakCaptureIO is a scripted, real-time fake waveIn backend for the real
// inputEngine/record path. Each open session delivers one 20 ms synthetic tone
// block per device read and can inject AddBuffer failures, missing WHDR_DONE
// and preferred-device changes.
type soakCaptureIO struct {
	mu        sync.Mutex
	prefID    int32
	prefEP    string
	prefOK    bool
	endpoints map[int32]string

	failOpens     int
	noDone        bool
	failReaddOnce bool

	opens         []soakOpenAttempt
	openFailures  int
	releases      int
	readds        int
	readdFailures int
	blocks        int
	devices       []*soakCaptureDevice
	current       *soakCaptureDevice
	toneHz        float64
	toneAmp       float64
}

type soakCaptureDevice struct {
	io       *soakCaptureIO
	id       int32
	session  int
	nextDue  time.Time
	released bool
	readds   int
	openedAt time.Time
}

func newSoakCaptureIO(prefEP string, toneHz, toneAmp float64) *soakCaptureIO {
	return &soakCaptureIO{
		prefID:    0,
		prefEP:    prefEP,
		prefOK:    true,
		endpoints: map[int32]string{1: prefEP},
		toneHz:    toneHz,
		toneAmp:   toneAmp,
	}
}

func (f *soakCaptureIO) preferred() (int32, string, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.prefID, f.prefEP, f.prefOK
}

func (f *soakCaptureIO) endpoint(id int32) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.endpoints[id]
}

func (f *soakCaptureIO) open(id int32) (captureDevice, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := time.Now()
	if f.current != nil && !f.current.released {
		// Production never opens a second handle while one session is open; make
		// an accidental double-open visible instead of silently masking it.
		f.openFailures++
		f.opens = append(f.opens, soakOpenAttempt{At: now, ID: id, OK: false})
		return nil, errors.New("fake capture open while previous session still open")
	}
	if f.failOpens > 0 {
		f.failOpens--
		f.openFailures++
		f.opens = append(f.opens, soakOpenAttempt{At: now, ID: id, OK: false})
		return nil, errors.New("fake capture open failed")
	}
	f.blocks = 0
	d := &soakCaptureDevice{
		io:       f,
		id:       id,
		session:  len(f.devices) + 1,
		nextDue:  now.Add(soakFrameDur),
		openedAt: now,
	}
	f.devices = append(f.devices, d)
	f.current = d
	f.opens = append(f.opens, soakOpenAttempt{At: now, ID: id, OK: true})
	return d, nil
}

func (d *soakCaptureDevice) done(int) bool {
	f := d.io
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.noDone {
		return false
	}
	return !time.Now().Before(d.nextDue)
}

func (d *soakCaptureDevice) frame(int) []int16 {
	f := d.io
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]int16, audioOutFrameSamples)
	phase := float64(f.blocks) * 2 * math.Pi * f.toneHz / 48000
	for i := range out {
		out[i] = int16(f.toneAmp * math.Sin(phase+float64(i)*2*math.Pi*f.toneHz/48000))
	}
	return out
}

func (d *soakCaptureDevice) readd(int) bool {
	f := d.io
	f.mu.Lock()
	defer f.mu.Unlock()
	f.readds++
	d.readds++
	if f.failReaddOnce {
		f.failReaddOnce = false
		f.readdFailures++
		return false
	}
	f.blocks++
	d.nextDue = time.Now().Add(soakFrameDur)
	return true
}

func (d *soakCaptureDevice) release() {
	f := d.io
	f.mu.Lock()
	defer f.mu.Unlock()
	if d.released {
		return
	}
	d.released = true
	f.releases++
	if f.current == d {
		f.current = nil
	}
}

func (f *soakCaptureIO) setNoDone(v bool) {
	f.mu.Lock()
	f.noDone = v
	f.mu.Unlock()
}
func (f *soakCaptureIO) setFailReaddOnce() {
	f.mu.Lock()
	f.failReaddOnce = true
	f.mu.Unlock()
}
func (f *soakCaptureIO) setPreferred(id int32, ep string, ok bool) {
	f.mu.Lock()
	f.prefID, f.prefEP, f.prefOK = id, ep, ok
	f.mu.Unlock()
}
func (f *soakCaptureIO) clearFaults() {
	f.mu.Lock()
	f.noDone = false
	f.failReaddOnce = false
	f.failOpens = 0
	f.mu.Unlock()
}

type soakCaptureIOSnapshot struct {
	PreferredID       int32
	PreferredEndpoint string
	PreferredOK       bool
	OpenedDevices     int
	OpenFailures      int
	Releases          int
	Readds            int
	ReaddFailures     int
	Blocks            int
	CurrentOpen       bool
	CurrentBlocks     int
}

func (f *soakCaptureIO) snapshot() soakCaptureIOSnapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := soakCaptureIOSnapshot{
		PreferredID:       f.prefID,
		PreferredEndpoint: f.prefEP,
		PreferredOK:       f.prefOK,
		OpenedDevices:     len(f.devices),
		OpenFailures:      f.openFailures,
		Releases:          f.releases,
		Readds:            f.readds,
		ReaddFailures:     f.readdFailures,
		Blocks:            f.blocks,
		CurrentOpen:       f.current != nil,
	}
	if f.current != nil {
		s.CurrentBlocks = f.current.readds
	}
	return s
}

// --- synthetic Opus-fed audio sources ---------------------------------------

// soakToneSource produces a continuous synthetic tone, round-trips every 20 ms
// frame through the bundled libopus encoder/decoder (32 kbps general-audio mode
// for the mic feed, 96 kbps system-sound mode for the shared-sound feed; DTX is
// disabled on both so the tone energy is stationary) and feeds the decoded PCM
// into the real audioMix exactly as audioIn would after decode. The mixer
// therefore sees real decoded Opus frames; its gain/mute/deaf state and the
// output sink are real.
type soakToneSource struct {
	id   string
	kind string
	hz   float64
	amp  float64
	enc  uintptr
	dec  uintptr

	packet []byte
	decBuf [5760]int16
	src    *audioSource
	mix    *audioMix

	paused atomic.Bool

	mu          sync.Mutex
	phase       float64
	encoded     int
	decoded     int
	enqueued    int
	decodeFails int
}

func newSoakToneSource(mix *audioMix, id, kind string, hz, amp float64) (*soakToneSource, error) {
	// The synthetic sources round-trip through the bundled libopus encoder and
	// decoder. DTX is disabled for BOTH soak sources so a steady tone produces a
	// stationary reference for the band-energy checks: the production voice
	// encoder's DTX=1 (and FEC/loss settings) is exercised separately by
	// record() and by the two real SoundCore --simulate clients on the local SFU.
	// Both synthetic feeds use Opus' general audio mode so a pure tone stays a
	// stationary test signal; the mic feed keeps the production voice bitrate.
	// The voice encoder (VoIP mode, DTX/FEC) is exercised by record() and by
	// the two real SoundCore --simulate clients on the local SFU.
	bitrate, application := 32000, 2049
	if kind == audioKindSound {
		bitrate, application = systemAudioOpusBitrate, 2049
	}
	enc := newSoakOpusEncoder(bitrate, application, false)
	if enc == 0 {
		return nil, errors.New("libopus encoder unavailable")
	}
	dec := newDecoder()
	if dec == 0 {
		oFree.Call(enc)
		return nil, errors.New("libopus decoder unavailable")
	}
	return &soakToneSource{
		id:     id,
		kind:   kind,
		hz:     hz,
		amp:    amp,
		enc:    enc,
		dec:    dec,
		packet: make([]byte, 1500),
		src:    &audioSource{id: id, kind: kind},
		mix:    mix,
	}, nil
}

// newSoakOpusEncoder mirrors the production encoder configuration (48 kHz
// mono, complexity 5, in-band FEC, 10% expected loss) with DTX selectable, so
// the synthetic sources can keep stationary tone energy while still using real
// libopus packets. It is test-only and never used by the shipped client.
func newSoakOpusEncoder(bitrate, application int, dtx bool) uintptr {
	if !audioLibrary() {
		return 0
	}
	var e int32
	enc, _, _ := oCreate.Call(48000, 1, uintptr(application), uintptr(unsafe.Pointer(&e)))
	if enc != 0 {
		oCtl.Call(enc, opusSetBitrateRequest, uintptr(bitrate))
		oCtl.Call(enc, opusSetComplexityRequest, 5)
		oCtl.Call(enc, opusSetInbandFECRequest, 1)
		oCtl.Call(enc, opusSetPacketLossPercRequest, 10)
		if dtx {
			oCtl.Call(enc, opusSetDTXRequest, 1)
		}
	}
	return enc
}

func (s *soakToneSource) close() {
	if s.enc != 0 {
		oFree.Call(s.enc)
		s.enc = 0
	}
	if s.dec != 0 {
		oDecodeFree.Call(s.dec)
		s.dec = 0
	}
}

// makeFrameLocked renders one tone frame, encodes it with the production Opus
// configuration for the kind, decodes it again and returns the decoded 20 ms
// PCM frame. The caller holds s.mu.
func (s *soakToneSource) makeFrameLocked() []int16 {
	pcm := make([]int16, audioOutFrameSamples)
	for i := range pcm {
		pcm[i] = int16(s.amp * math.Sin(s.phase+float64(i)*2*math.Pi*s.hz/48000))
	}
	s.phase += float64(audioOutFrameSamples) * 2 * math.Pi * s.hz / 48000
	if s.phase > 2*math.Pi*1000 {
		s.phase = math.Mod(s.phase, 2*math.Pi)
	}
	data := encodePCM(s.enc, pcm, s.packet[:])
	if len(data) == 0 {
		s.decodeFails++
		return nil
	}
	s.encoded++
	out := unpack(s.dec, data, s.decBuf[:])
	if len(out) < audioOutFrameSamples {
		s.decodeFails++
		return nil
	}
	s.decoded++
	return append([]int16(nil), out[:audioOutFrameSamples]...)
}

func (s *soakToneSource) tick() {
	if s.paused.Load() {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if frame := s.makeFrameLocked(); frame != nil {
		s.mix.enqueue(s.src, frame)
		s.enqueued++
	}
}

// burst enqueues n frames back-to-back (used to inject backlog bursts).
func (s *soakToneSource) burst(n int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := 0; i < n; i++ {
		if frame := s.makeFrameLocked(); frame != nil {
			s.mix.enqueue(s.src, frame)
			s.enqueued++
		}
	}
}

func (s *soakToneSource) run(ctx context.Context) {
	t := time.NewTicker(soakFrameDur)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.tick()
		}
	}
}

type soakSourceStats struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Enqueued    int    `json:"enqueued"`
	Encoded     int    `json:"encoded"`
	Decoded     int    `json:"decoded"`
	DecodeFails int    `json:"decodeFails"`
	Paused      bool   `json:"paused"`
}

func (s *soakToneSource) stats() soakSourceStats {
	s.mu.Lock()
	defer s.mu.Unlock()
	return soakSourceStats{
		ID:          s.id,
		Kind:        s.kind,
		Enqueued:    s.enqueued,
		Encoded:     s.encoded,
		Decoded:     s.decoded,
		DecodeFails: s.decodeFails,
		Paused:      s.paused.Load(),
	}
}

// --- pipeline wrappers for record() -----------------------------------------

// soakPipeline counts the real per-session DSP/codec objects that record()
// builds and closes, so device-failure recovery can be checked for a rebuild
// without changing record's production behaviour.
type soakPipeline struct {
	mu          sync.Mutex
	encOpen     int
	encClose    int
	encEncode   int
	echoOpen    int
	echoClose   int
	echoProcess int
	echoErrors  int
	chainNew    int
}

func (p *soakPipeline) bump(dst *int) {
	p.mu.Lock()
	*dst++
	p.mu.Unlock()
}

type soakEncoder struct {
	inner voiceEncoder
	p     *soakPipeline
}

func (e *soakEncoder) encode(pcm []int16, dst []byte) []byte {
	e.p.bump(&e.p.encEncode)
	return e.inner.encode(pcm, dst)
}
func (e *soakEncoder) close() {
	e.p.bump(&e.p.encClose)
	e.inner.close()
}

type soakEchoSession struct {
	inner echoSession
	p     *soakPipeline
}

func (e *soakEchoSession) Process(mic, played []int16) ([]int16, error) {
	out, err := e.inner.Process(mic, played)
	e.p.mu.Lock()
	e.p.echoProcess++
	if err != nil {
		e.p.echoErrors++
	}
	e.p.mu.Unlock()
	return out, err
}
func (e *soakEchoSession) Close() {
	e.p.bump(&e.p.echoClose)
	e.inner.Close()
}
func (e *soakEchoSession) SetAGC(enabled bool) error {
	if s, ok := e.inner.(agcSetter); ok {
		return s.SetAGC(enabled)
	}
	return nil
}

type soakPipelineStats struct {
	EncOpen     int `json:"encOpen"`
	EncClose    int `json:"encClose"`
	EncEncode   int `json:"encEncode"`
	EchoOpen    int `json:"echoOpen"`
	EchoClose   int `json:"echoClose"`
	EchoProcess int `json:"echoProcess"`
	EchoErrors  int `json:"echoErrors"`
	ChainNew    int `json:"chainNew"`
}

func (p *soakPipeline) stats() soakPipelineStats {
	p.mu.Lock()
	defer p.mu.Unlock()
	return soakPipelineStats{
		EncOpen:     p.encOpen,
		EncClose:    p.encClose,
		EncEncode:   p.encEncode,
		EchoOpen:    p.echoOpen,
		EchoClose:   p.echoClose,
		EchoProcess: p.echoProcess,
		EchoErrors:  p.echoErrors,
		ChainNew:    p.chainNew,
	}
}

// --- telemetry --------------------------------------------------------------

type soakNotice struct {
	At     float64 `json:"tSec"`
	Source string  `json:"source"`
	Msg    string  `json:"msg"`
}

type soakRouteEvent struct {
	At     float64 `json:"tSec"`
	Stream string  `json:"stream"`
	Event  string  `json:"event"`
}

type soakUnderrunEvent struct {
	At         float64 `json:"tSec"`
	Kind       string  `json:"kind"`
	Queued     int     `json:"queued"`
	Ready      bool    `json:"ready"`
	Primed     bool    `json:"primed"`
	EmptyTicks int     `json:"emptyTicks"`
	PrimeTicks int     `json:"primeTicks"`
}

type outputStateJSON struct {
	Ready            bool   `json:"ready"`
	Primed           bool   `json:"primed"`
	Queued           int    `json:"queued"`
	WaitingPrime     bool   `json:"waitingPrime"`
	EmptyTicks       int    `json:"emptyTicks"`
	PrimeTicks       int    `json:"primeTicks"`
	DeviceOpen       bool   `json:"deviceOpen"`
	Selection        int32  `json:"selection"`
	HasFallback      bool   `json:"hasFallback"`
	Failing          bool   `json:"failing"`
	Failures         int    `json:"failures"`
	RetryPending     bool   `json:"retryPending"`
	RetryRemainingMS int64  `json:"retryRemainingMs"`
	Waiting          bool   `json:"waiting"`
	OpenedEndpoint   string `json:"openedEndpoint"`
}

func outputStateOf(s outputTickSnapshot) outputStateJSON {
	return outputStateJSON{
		Ready:            s.Ready,
		Primed:           s.Primed,
		Queued:           s.Queued,
		WaitingPrime:     s.WaitingPrime,
		EmptyTicks:       s.EmptyTicks,
		PrimeTicks:       s.PrimeTicks,
		DeviceOpen:       s.DeviceOpen,
		Selection:        s.Selection,
		HasFallback:      s.HasFallback,
		Failing:          s.Failing,
		Failures:         s.Failures,
		RetryPending:     s.RetryPending,
		RetryRemainingMS: s.RetryRemaining.Milliseconds(),
		Waiting:          s.Waiting,
		OpenedEndpoint:   s.OpenedEndpoint,
	}
}

type inputStateJSON struct {
	DeviceOpen        bool   `json:"deviceOpen"`
	Selection         int32  `json:"selection"`
	HasFallback       bool   `json:"hasFallback"`
	Failing           bool   `json:"failing"`
	Failures          int    `json:"failures"`
	RetryPending      bool   `json:"retryPending"`
	RetryRemainingMS  int64  `json:"retryRemainingMs"`
	Ready             bool   `json:"ready"`
	Waiting           bool   `json:"waiting"`
	OpenedEndpoint    string `json:"openedEndpoint"`
	PreferredOK       bool   `json:"preferredOk"`
	PreferredEndpoint string `json:"preferredEndpoint"`
	LastDoneAgeMS     int64  `json:"lastDoneAgeMs"`
}

func inputStateOf(s inputTickSnapshot) inputStateJSON {
	return inputStateJSON{
		DeviceOpen:        s.DeviceOpen,
		Selection:         s.Selection,
		HasFallback:       s.HasFallback,
		Failing:           s.Failing,
		Failures:          s.Failures,
		RetryPending:      s.RetryPending,
		RetryRemainingMS:  s.RetryRemaining.Milliseconds(),
		Ready:             s.Ready,
		Waiting:           s.Waiting,
		OpenedEndpoint:    s.OpenedEndpoint,
		PreferredOK:       s.PreferredOK,
		PreferredEndpoint: s.PreferredEndpoint,
		LastDoneAgeMS:     s.LastDoneAge.Milliseconds(),
	}
}

type outputCounters struct {
	Ticks                  int      `json:"ticks"`
	ReadyTicks             int      `json:"readyTicks"`
	NotReadyTicks          int      `json:"notReadyTicks"`
	EmptyTicks             int      `json:"emptyTicks"`
	QueuedZeroTicks        int      `json:"queuedZeroTicks"`
	QueuedSum              int      `json:"queuedSum"`
	QueuedMax              int      `json:"queuedMax"`
	WaitingPrimeTicks      int      `json:"waitingPrimeTicks"`
	PrebufferWaitTicks     int      `json:"prebufferWaitTicks"`
	UnderrunEvents         int      `json:"underrunEvents"`
	RouteResetEvents       int      `json:"routeResetEvents"`
	PrebufferResumeEvents  int      `json:"prebufferResumeEvents"`
	PrimeTimeoutEvents     int      `json:"primeTimeoutEvents"`
	DeviceOpenTicks        int      `json:"deviceOpenTicks"`
	DeviceOpenTransitions  int      `json:"deviceOpenTransitions"`
	DeviceOpensObserved    int      `json:"deviceOpensObserved"`
	DeviceReleasesObserved int      `json:"deviceReleasesObserved"`
	FailingTicks           int      `json:"failingTicks"`
	MaxFailures            int      `json:"maxFailures"`
	RetryPendingTicks      int      `json:"retryPendingTicks"`
	WaitingTicks           int      `json:"waitingTicks"`
	FallbackTicks          int      `json:"fallbackTicks"`
	FailureEpisodes        int      `json:"failureEpisodes"`
	RecoveryEpisodes       int      `json:"recoveryEpisodes"`
	FallbackEpisodes       int      `json:"fallbackEpisodes"`
	SelectionChanges       int      `json:"selectionChanges"`
	OpenedEndpointChanges  int      `json:"openedEndpointChanges"`
	Endpoints              []string `json:"endpoints"`
}

type inputCounters struct {
	Ticks             int      `json:"ticks"`
	ReadyTicks        int      `json:"readyTicks"`
	WaitingTicks      int      `json:"waitingTicks"`
	FailingTicks      int      `json:"failingTicks"`
	RetryPendingTicks int      `json:"retryPendingTicks"`
	FallbackTicks     int      `json:"fallbackTicks"`
	OpenedTicks       int      `json:"openedTicks"`
	MaxFailures       int      `json:"maxFailures"`
	FailureEpisodes   int      `json:"failureEpisodes"`
	RecoveryEpisodes  int      `json:"recoveryEpisodes"`
	FallbackEpisodes  int      `json:"fallbackEpisodes"`
	SelectionChanges  int      `json:"selectionChanges"`
	DeviceOpenChanges int      `json:"deviceOpenChanges"`
	Endpoints         []string `json:"endpoints"`
}

// soakTelemetry aggregates every 8 ms output tick and 4 ms input supervision
// tick into counters, bounded event histories and the latest state.
type soakTelemetry struct {
	mu    sync.Mutex
	start time.Time

	out       outputCounters
	outLast   outputTickSnapshot
	outHave   bool
	outEvents []soakRouteEvent

	inputs     map[string]*inputCounters
	inputsLast map[string]inputTickSnapshot
	inputsHave map[string]bool

	underruns []soakUnderrunEvent
	notices   []soakNotice
	refResets int
}

func newSoakTelemetry(start time.Time) *soakTelemetry {
	return &soakTelemetry{
		start:      start,
		inputs:     map[string]*inputCounters{},
		inputsLast: map[string]inputTickSnapshot{},
		inputsHave: map[string]bool{},
	}
}

func (t *soakTelemetry) at(now time.Time) float64 {
	return now.Sub(t.start).Seconds()
}

func (t *soakTelemetry) addEndpoint(list []string, ep string) []string {
	if ep == "" {
		return list
	}
	for _, v := range list {
		if v == ep {
			return list
		}
	}
	return append(list, ep)
}

func (t *soakTelemetry) appendRoute(ev soakRouteEvent) {
	if len(t.outEvents) < 4000 {
		t.outEvents = append(t.outEvents, ev)
	}
}

func (t *soakTelemetry) observeOutput(s outputTickSnapshot) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := s.At
	if now.IsZero() {
		now = time.Now()
	}
	c := &t.out
	c.Ticks++
	if s.Ready {
		c.ReadyTicks++
	} else {
		c.NotReadyTicks++
	}
	if !s.Ready && s.Queued == 0 {
		c.EmptyTicks++
	}
	if s.Queued == 0 {
		c.QueuedZeroTicks++
	}
	c.QueuedSum += s.Queued
	if s.Queued > c.QueuedMax {
		c.QueuedMax = s.Queued
	}
	if s.DeviceOpen {
		c.DeviceOpenTicks++
	}
	if s.WaitingPrime {
		c.WaitingPrimeTicks++
		if s.Ready && !s.Primed {
			c.PrebufferWaitTicks++
		}
	}
	if s.Failing {
		c.FailingTicks++
	}
	if s.RetryPending {
		c.RetryPendingTicks++
	}
	if s.Waiting {
		c.WaitingTicks++
	}
	if s.HasFallback {
		c.FallbackTicks++
	}
	if s.Failures > c.MaxFailures {
		c.MaxFailures = s.Failures
	}
	if s.OpenedEndpoint != "" {
		c.Endpoints = t.addEndpoint(c.Endpoints, s.OpenedEndpoint)
	}
	if t.outHave {
		p := t.outLast
		if !p.WaitingPrime && s.WaitingPrime {
			// A waitingPrime transition has two distinct causes. Only a real
			// empty-buffer expiry (ready=false, queue empty, >=3 empty ticks) is
			// a playback underrun. A transition caused by the engine releasing
			// its device (write failure, stall watchdog, route failure, fallback
			// or idle release) is a route reset: audio was interrupted by the
			// route, not by source starvation.
			kind := "routeReset"
			if !s.Ready && s.Queued == 0 && s.EmptyTicks >= playoutUnderrunTicks {
				kind = "underrun"
				c.UnderrunEvents++
			} else {
				c.RouteResetEvents++
			}
			if len(t.underruns) < 5000 {
				t.underruns = append(t.underruns, soakUnderrunEvent{
					At: t.at(now), Kind: kind, Queued: s.Queued, Ready: s.Ready,
					Primed: s.Primed, EmptyTicks: s.EmptyTicks, PrimeTicks: s.PrimeTicks,
				})
			}
		}
		if p.WaitingPrime && !s.WaitingPrime {
			switch {
			case s.Primed:
				c.PrebufferResumeEvents++
				if len(t.underruns) < 5000 {
					t.underruns = append(t.underruns, soakUnderrunEvent{At: t.at(now), Kind: "prebufferResume", Queued: s.Queued, Ready: s.Ready, Primed: s.Primed, EmptyTicks: s.EmptyTicks, PrimeTicks: s.PrimeTicks})
				}
			case p.Ready && p.PrimeTicks >= primeTimeoutTicks-1:
				c.PrimeTimeoutEvents++
				if len(t.underruns) < 5000 {
					t.underruns = append(t.underruns, soakUnderrunEvent{At: t.at(now), Kind: "primeTimeout", Queued: s.Queued, Ready: s.Ready, Primed: s.Primed, EmptyTicks: s.EmptyTicks, PrimeTicks: s.PrimeTicks})
				}
			}
		}
		if p.Failing != s.Failing {
			if s.Failing {
				c.FailureEpisodes++
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "failureStart"})
			} else {
				c.RecoveryEpisodes++
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "failureEnd"})
			}
		}
		if p.HasFallback != s.HasFallback {
			if s.HasFallback {
				c.FallbackEpisodes++
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "fallbackStart"})
			} else {
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "fallbackEnd"})
			}
		}
		if p.Selection != s.Selection {
			c.SelectionChanges++
			t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "selectionChange"})
		}
		if p.DeviceOpen != s.DeviceOpen {
			c.DeviceOpenTransitions++
			if s.DeviceOpen {
				c.DeviceOpensObserved++
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "deviceOpen"})
			} else {
				c.DeviceReleasesObserved++
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "deviceRelease"})
			}
		}
		if p.OpenedEndpoint != s.OpenedEndpoint {
			c.OpenedEndpointChanges++
			t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "openedEndpoint"})
		}
		if !p.RetryPending && s.RetryPending {
			t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "retryScheduled"})
		}
		if p.Waiting != s.Waiting {
			if s.Waiting {
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "waitingStart"})
			} else {
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "waitingEnd"})
			}
		}
	} else {
		if s.DeviceOpen {
			c.DeviceOpenTransitions++
			c.DeviceOpensObserved++
			t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "output", Event: "deviceOpen"})
		}
	}
	t.outLast = s
	t.outHave = true
}

func (t *soakTelemetry) observeInput(name string, s inputTickSnapshot) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := s.At
	if now.IsZero() {
		now = time.Now()
	}
	c := t.inputs[name]
	if c == nil {
		c = &inputCounters{}
		t.inputs[name] = c
	}
	c.Ticks++
	if s.Ready {
		c.ReadyTicks++
	}
	if s.Waiting {
		c.WaitingTicks++
	}
	if s.Failing {
		c.FailingTicks++
	}
	if s.RetryPending {
		c.RetryPendingTicks++
	}
	if s.HasFallback {
		c.FallbackTicks++
	}
	if s.DeviceOpen {
		c.OpenedTicks++
	}
	if s.Failures > c.MaxFailures {
		c.MaxFailures = s.Failures
	}
	if s.OpenedEndpoint != "" {
		c.Endpoints = t.addEndpoint(c.Endpoints, s.OpenedEndpoint)
	}
	if t.inputsHave[name] {
		p := t.inputsLast[name]
		if p.Failing != s.Failing {
			if s.Failing {
				c.FailureEpisodes++
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "failureStart"})
			} else {
				c.RecoveryEpisodes++
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "failureEnd"})
			}
		}
		if p.HasFallback != s.HasFallback {
			if s.HasFallback {
				c.FallbackEpisodes++
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "fallbackStart"})
			} else {
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "fallbackEnd"})
			}
		}
		if p.Selection != s.Selection {
			c.SelectionChanges++
			t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "selectionChange"})
		}
		if p.DeviceOpen != s.DeviceOpen {
			c.DeviceOpenChanges++
			if s.DeviceOpen {
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "deviceOpen"})
			} else {
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "deviceRelease"})
			}
		}
		if p.Waiting != s.Waiting {
			if s.Waiting {
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "waitingStart"})
			} else {
				t.appendRoute(soakRouteEvent{At: t.at(now), Stream: "input:" + name, Event: "waitingEnd"})
			}
		}
	}
	t.inputsLast[name] = s
	t.inputsHave[name] = true
}

func (t *soakTelemetry) notice(source, msg string, at time.Time) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.notices) < 5000 {
		t.notices = append(t.notices, soakNotice{At: t.at(at), Source: source, Msg: msg})
	}
}

func (t *soakTelemetry) refReset(at time.Time) {
	t.mu.Lock()
	t.refResets++
	t.mu.Unlock()
}

func (t *soakTelemetry) refResetCount() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.refResets
}

func (t *soakTelemetry) noticeCount(source, msg string) int {
	t.mu.Lock()
	defer t.mu.Unlock()
	n := 0
	for _, v := range t.notices {
		if v.Source == source && v.Msg == msg {
			n++
		}
	}
	return n
}

func (t *soakTelemetry) noticeCountAny(msg string) int {
	t.mu.Lock()
	defer t.mu.Unlock()
	n := 0
	for _, v := range t.notices {
		if v.Msg == msg {
			n++
		}
	}
	return n
}

func (t *soakTelemetry) allNotices() []soakNotice {
	t.mu.Lock()
	defer t.mu.Unlock()
	return append([]soakNotice(nil), t.notices...)
}

func (t *soakTelemetry) outputSnapshot() (outputTickSnapshot, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.outLast, t.outHave
}

func (t *soakTelemetry) inputSnapshot(name string) (inputTickSnapshot, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.inputsLast[name], t.inputsHave[name]
}

func (t *soakTelemetry) counters() (outputCounters, map[string]inputCounters) {
	t.mu.Lock()
	defer t.mu.Unlock()
	oc := t.out
	oc.Endpoints = append([]string(nil), t.out.Endpoints...)
	ic := map[string]inputCounters{}
	for k, v := range t.inputs {
		c := *v
		c.Endpoints = append([]string(nil), v.Endpoints...)
		ic[k] = c
	}
	return oc, ic
}

func (t *soakTelemetry) underrunEvents() []soakUnderrunEvent {
	t.mu.Lock()
	defer t.mu.Unlock()
	return append([]soakUnderrunEvent(nil), t.underruns...)
}

func (t *soakTelemetry) routeEvents() []soakRouteEvent {
	t.mu.Lock()
	defer t.mu.Unlock()
	return append([]soakRouteEvent(nil), t.outEvents...)
}
