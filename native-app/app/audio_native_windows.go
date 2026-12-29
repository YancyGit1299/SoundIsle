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

func (d *device) release() {
	d.reset.Call(d.h)
	for i := 0; i < d.ready; i++ {
		h := &d.heads[i]
		d.unprepare.Call(d.h, uintptr(unsafe.Pointer(h)), unsafe.Sizeof(*h))
	}
	d.close.Call(d.h)
	d.pin.Unpin()
}
func encodeVoice() uintptr {
	if !audioLibrary() {
		return 0
	}
	var e int32
	enc, _, _ := oCreate.Call(48000, 1, 2048, uintptr(unsafe.Pointer(&e)))
	if enc != 0 {
		oCtl.Call(enc, 4002, 32000)
		oCtl.Call(enc, 4010, 5)
		oCtl.Call(enc, 4012, 1)
		oCtl.Call(enc, 4014, 6)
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
func clamp16(v int) int16 { return int16(max(-32768, min(32767, v))) }

type audioMix struct {
	sync.Mutex
	sources map[*audioSource]bool
	n       *nativeCall
}
type audioSource struct {
	pcm     []int16
	monitor bool
	id      string
}

func newAudioMix(n *nativeCall) *audioMix {
	m := &audioMix{sources: make(map[*audioSource]bool), n: n}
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

// takeFrame consumes exactly one 20 ms output frame from every source that has
// a complete frame available. Keeping partial frames in place is important:
// WebRTC peers can send 10 ms Opus frames, and splitting one of those into a
// zero-filled output block would insert an audible hole every 20 ms.
func (m *audioMix) takeFrame(sum *[audioOutFrameSamples]int) bool {
	m.Lock()
	defer m.Unlock()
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
		gain := 100
		if !s.monitor && s.id != "" {
			m.n.volumeMu.RLock()
			if v, ok := m.n.peerVolume[s.id]; ok {
				gain = v
			}
			m.n.volumeMu.RUnlock()
		}
		for i, v := range s.pcm[:audioOutFrameSamples] {
			sum[i] += int(v) * gain / 100
		}
		s.pcm = s.pcm[audioOutFrameSamples:]
		used = true
	}
	return used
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
	var d *device
	var dev int32
	var pos int
	var retry, last time.Time
	gov := newPlayoutGovernor()
	for now := range time.Tick(time.Millisecond * 8) {
		ready, primed := m.bufferState()
		queued := 0
		if d != nil {
			queued = d.queued()
		}
		if d != nil && (dev != m.n.output.Load() || (!ready && queued == 0 && now.Sub(last) > audioDeviceIdle)) {
			d.release()
			d = nil
			queued = 0
			gov.reset()
		}
		if gov.update(ready, primed, queued) || !ready || now.Before(retry) {
			continue
		}
		last = now
		if d == nil {
			dev = m.n.output.Load()
			var err error
			d, err = newDevice(false, dev)
			if err != nil {
				note("请检查扬声器，或在设置中切换输出设备")
				retry = now.Add(time.Second * 8)
				gov.reset()
				continue
			}
			pos = 0
			queued = 0
		}
		// Keep at most waveMaxQueued blocks in flight. Startup and recovery
		// prebuffering gives the driver a couple of extra blocks, while this
		// cap bounds latency and keeps the ring from lapping itself.
		if queued >= waveMaxQueued || d.heads[pos].flags&16 != 0 {
			continue
		}
		var sum [audioOutFrameSamples]int
		if !m.takeFrame(&sum) {
			continue
		}
		for i, v := range sum {
			d.buffers[pos][i] = clamp16(v)
		}
		if !d.submit(pos) {
			d.release()
			d = nil
			gov.reset()
			continue
		}
		pos = nextWaveBuffer(pos)
	}
}
func (n *nativeCall) startInput(monitor bool) {
	ctx, stop := context.WithCancel(context.Background())
	l := n.media
	if monitor {
		n.stopMonitor = stop
	} else {
		n.stopMic = stop
		n.micEnabled.Store(!n.hold || rightCtrl())
	}
	go func() {
		err := n.record(ctx, l, monitor)
		n.post(func() {
			if ctx.Err() != nil {
				return
			}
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
	var enc uintptr
	if !monitor {
		enc = encodeVoice()
		if enc == 0 {
			return errors.New("缺少 libopus.dll")
		}
		defer oFree.Call(enc)
	}
	var dev *device
	var err error
	if !n.test {
		dev, err = newDevice(true, n.input.Load())
		if err != nil {
			return err
		}
		defer dev.release()
	}
	dt := time.Millisecond * 4
	if n.test {
		dt = 20 * time.Millisecond
	}
	tick := time.NewTicker(dt)
	defer tick.Stop()
	var packet [1500]byte
	var index, frames, hold int
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
			var b [960]int16
			if n.test {
				for i := range b {
					b[i] = int16(math.Sin(float64(i)*2*math.Pi/96) * 2400)
				}
			} else {
				if dev.heads[index].flags&1 == 0 {
					continue
				}
				copy(b[:], dev.buffers[index][:])
				if !dev.submit(index) {
					return errors.New("输入设备已断开")
				}
				index = nextWaveBuffer(index)
			}
			frames++
			peak := 0
			gain := int(n.gain.Load())
			for i, v := range b {
				y := int(v)
				if y < 0 {
					y = -y
				}
				peak = max(peak, y)
				if monitor {
					b[i] = v / 3
				} else {
					b[i] = clamp16(int(v) * gain / 100)
				}
			}
			if frames%8 == 0 {
				emit(M{"t": "level", "value": min(100, peak*100/12000)})
			}
			if monitor {
				n.mix.enqueue(&src, b[:])
				continue
			}
			if !n.micEnabled.Load() {
				continue
			}
			gate := n.threshold.Load()
			if gate <= -65 || float64(peak) > 32768*math.Pow(10, float64(gate)/20) {
				hold = 11
			} else if hold > 0 {
				hold--
			} else {
				clear(b[:])
			}
			if data := encodePCM(enc, b[:], packet[:]); len(data) > 0 {
				sample(l.mic, data, 20*time.Millisecond)
			}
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
	s := audioSource{id: id}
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

	jitter := newAudioJitter(audioJitterDelay)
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
			switch d.action {
			case audioJitterPlay:
				pcm := unpack(dec, d.payload, pcmBuf[:])
				samples := len(pcm)
				if samples == 0 {
					jitter.commit(0, true)
					continue
				}
				jitter.commit(samples, false)
				if l.n.test {
					count++
					if count == 30 {
						emit(M{"t": "gotAudio", "frames": count, "kind": kind})
					}
					continue
				}
				l.n.mix.enqueue(&s, pcm)
			case audioJitterPLC:
				// opus_decode with data=nil generates PLC for frame_size samples.
				// Request exactly the duration that nextAt will advance by.
				pcm := unpack(dec, nil, pcmBuf[:d.samples])
				jitter.commit(len(pcm), true)
				if len(pcm) == 0 || l.n.test {
					continue
				}
				l.n.mix.enqueue(&s, pcm)
			}
		}
	}
}
