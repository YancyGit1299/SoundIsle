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
type device struct {
	h                              uintptr
	api                            string
	pin                            runtime.Pinner
	buffers                        [6][960]int16
	heads                          [6]header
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
func (m *audioMix) run() {
	if m.n.test {
		return
	}
	var d *device
	var dev int32
	var pos int
	var retry, last time.Time
	for now := range time.Tick(time.Millisecond * 8) {
		m.Lock()
		waiting := false
		for s := range m.sources {
			if m.n.mutedSink.Load() && !s.monitor {
				s.pcm = nil
			}
			if len(s.pcm) > 0 {
				waiting = true
			}
		}
		m.Unlock()
		if d != nil && (dev != m.n.output.Load() || !waiting && now.Sub(last) > time.Second) {
			d.release()
			d = nil
		}
		if !waiting || now.Before(retry) {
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
				continue
			}
			pos = 0
		}
		// Only two queued blocks, 40 ms maximum driver buffering.
		if d.heads[pos].flags&16 != 0 || d.heads[(pos+4)%6].flags&16 != 0 {
			continue
		}
		var sum [960]int
		m.Lock()
		for s := range m.sources {
			n := min(len(s.pcm), 960)
			gain := 100
			if !s.monitor && s.id != "" {
				m.n.volumeMu.RLock()
				if v, ok := m.n.peerVolume[s.id]; ok {
					gain = v
				}
				m.n.volumeMu.RUnlock()
			}
			for i, v := range s.pcm[:n] {
				sum[i] += int(v) * gain / 100
			}
			s.pcm = s.pcm[n:]
		}
		m.Unlock()
		for i, v := range sum {
			d.buffers[pos][i] = clamp16(v)
		}
		if !d.submit(pos) {
			d.release()
			d = nil
			continue
		}
		pos = (pos + 1) % 6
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
				index = (index + 1) % 6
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
	var b [5760]int16
	s := audioSource{id: id}
	defer l.n.mix.drop(&s)
	seq := uint16(0)
	seen := false
	count := 0
	for {
		pkt, _, err := t.ReadRTP()
		if err != nil || l.ctx.Err() != nil {
			return
		}
		if kind == "sound" {
			l.lock.Lock()
			ok := id == l.watchID
			l.lock.Unlock()
			if !ok {
				continue
			}
		}
		if seen {
			gap := int(int16(pkt.SequenceNumber - seq))
			if gap <= 0 {
				continue
			}
			if gap > 1 && gap <= 3 {
				l.n.mix.enqueue(&s, unpack(dec, nil, b[:960]))
			}
		}
		seq = pkt.SequenceNumber
		seen = true
		pcm := unpack(dec, pkt.Payload, b[:])
		if len(pcm) == 0 {
			continue
		}
		if l.n.test {
			count++
			if count == 30 {
				emit(M{"t": "gotAudio", "frames": count})
			}
		} else {
			l.n.mix.enqueue(&s, pcm)
		}
	}
}
