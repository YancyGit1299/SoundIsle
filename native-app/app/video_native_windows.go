//go:build windows && soundnative

package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media/samplebuilder"
)

type setting struct{ w, h, fps, kbps int }

// videoSampleBufferPackets bounds Pion's samplebuilder reorder buffer. It must
// fit a complete high-bitrate keyframe: at 1080p60 a keyframe can easily span
// hundreds of RTP packets. The old value (96) silently cut large access units
// apart, which showed up as missing blocks/black areas in the native player.
// WithMaxTimeDelay still bounds how long missing packets may hold up playout.
const videoSampleBufferPackets uint16 = 2048

// qualityMode maps the stable capture-quality keys shared with the web client
// and SoundIsle.cs to encoder settings. Unknown keys fall back to 720p60.
func qualityMode(name string) setting {
	switch name {
	case "720":
		return setting{1280, 720, 60, 2800}
	case "1080":
		return setting{1920, 1080, 60, 4500}
	case "72090":
		return setting{1280, 720, 90, 4000}
	case "90":
		return setting{1920, 1080, 90, 7000}
	case "30":
		return setting{1280, 720, 30, 1500}
	default:
		return setting{1280, 720, 60, 2800}
	}
}

// captureSource normalizes the source picked in the share dialog. An empty
// selection (or "window:" without a title) falls back to full-screen capture;
// every other non-empty value is passed through unchanged.
func captureSource(source string) string {
	s := strings.TrimSpace(source)
	if s == "" || s == "window:" {
		return "screen"
	}
	return s
}

var encoderAutoOrder = []string{"amf", "nvenc", "qsv", "amfcpu", "x264"}

var encoderExplicitOrder = map[string][]string{
	"amf":   {"amf", "amfcpu", "x264"},
	"nvenc": {"nvenc", "x264"},
	"qsv":   {"qsv", "x264"},
	"x264":  {"x264"},
}

// normalizeEncoderRequest keeps the existing explicit-selection semantics:
// only the exact keys offered by the UI are explicit; empty or unknown values
// behave like "auto" (hardware first, then software).
func normalizeEncoderRequest(name string) string {
	switch name {
	case "auto", "amf", "nvenc", "qsv", "x264", "vp8":
		return name
	default:
		return "auto"
	}
}

// encoderPlan returns the normalized request, the encoder attempt order and
// the final transport codec ("h264" or "vp8"). VP8 is used when the server
// does not offer H.264 or when the user explicitly picked VP8; auto keeps the
// hardware-first order and explicit choices keep their fallback chains.
func encoderPlan(requested string, h264Supported bool) (string, []string, string) {
	req := normalizeEncoderRequest(requested)
	if req == "vp8" || !h264Supported {
		return req, []string{"vp8"}, "vp8"
	}
	if req == "auto" {
		return req, append([]string(nil), encoderAutoOrder...), "h264"
	}
	return req, append([]string(nil), encoderExplicitOrder[req]...), "h264"
}

func hardwareEncoder(name string) bool {
	switch name {
	case "amf", "amfcpu", "nvenc", "qsv":
		return true
	}
	return false
}

// encoderFallback reports whether the actual encoder is a fallback from the
// request. Explicit choices fall back whenever the actual encoder differs.
// Auto may pick any hardware encoder without being a fallback; ending on a
// software encoder (or on VP8) is reported as a fallback.
func encoderFallback(requested, actual, codec string) bool {
	req := normalizeEncoderRequest(requested)
	if req == "vp8" {
		return actual != "vp8"
	}
	if codec == "vp8" {
		return true
	}
	if req == "auto" {
		return !hardwareEncoder(actual)
	}
	return actual != req
}

func encoderLabel(name string) string {
	switch name {
	case "amf":
		return "AMD AMF 硬件编码（amf）"
	case "amfcpu":
		return "AMD AMF CPU 上传（amfcpu）"
	case "nvenc":
		return "NVIDIA NVENC 硬件编码（nvenc）"
	case "qsv":
		return "Intel Quick Sync 硬件编码（qsv）"
	case "x264":
		return "H.264 软件编码（x264）"
	case "vp8":
		return "VP8 兼容编码（vp8）"
	}
	return name
}

// encoderNotice explains an encoder or codec fallback to the user. Explicitly
// selecting a hardware/software encoder never falls back silently; auto may
// fall back quietly (the encoder event still reports requested/fallback), and
// a server that cannot do H.264 always gets an explicit VP8 notice.
func encoderNotice(requested, actual, codec string, h264Supported bool) string {
	req := normalizeEncoderRequest(requested)
	if req == "vp8" {
		return ""
	}
	if codec == "vp8" {
		if !h264Supported {
			return "服务器不支持 H.264，已改用 VP8 兼容模式。"
		}
		return "已改用 VP8 兼容模式。"
	}
	if req == "auto" || actual == req {
		return ""
	}
	return fmt.Sprintf("所选 %s无法启动，已回退为 %s。", encoderLabel(req), encoderLabel(actual))
}

func process(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, filepath.Join(homeDir, name+".exe"), args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
	cmd.WaitDelay = time.Second * 2
	return cmd
}
func localCodecTest() bool {
	e, d := encodeVoice(), newDecoder()
	if e == 0 || d == 0 {
		return false
	}
	defer oFree.Call(e)
	defer oDecodeFree.Call(d)
	var b, dst [960]int16
	var buf [1500]byte
	for i := range b {
		b[i] = int16(2600 * math.Sin(float64(i)*2*math.Pi/96))
	}
	pcm := unpack(d, encodePCM(e, b[:], buf[:]), dst[:])
	peak := int16(0)
	for _, v := range pcm {
		if v > peak {
			peak = v
		}
	}
	emit(M{"t": "opus", "decoded": len(pcm), "peak": peak})
	if len(pcm) != 960 || peak < 100 {
		return false
	}
	for _, enc := range []string{"amf", "nvenc", "qsv", "x264", "vp8"} {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		q := qualityMode("1080")
		start := time.Now()
		total := 0
		err := encodeDesktop(ctx, q, enc, true, func(frame []byte) error { total++; return nil }, true, "screen")
		cancel()
		emit(M{"t": "codec", "encoder": enc, "frames": total, "elapsed": time.Since(start).Milliseconds(), "ok": err == nil && total >= 55})
	}
	return true
}
func splitAccess(data []byte, eof bool) (int, []byte, error) {
	count := 0
	for i := 0; i+4 <= len(data); i++ {
		if data[i] == 0 && data[i+1] == 0 && data[i+2] == 1 && data[i+3]&31 == 9 {
			count++
			if count == 2 {
				if i > 0 && data[i-1] == 0 {
					i--
				}
				return i, data[:i], nil
			}
		}
	}
	if eof && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

// Video event contract (consumed by SoundIsle.cs; field names are stable):
//
//	encoder: name, requested, fallback, hardware, source, codec, width, height, target
//	sent:    fps, name, source, codec
//	capture: fps, frames, target, name, source, codec
//	encode:  fps, frames, bitrate, speed, target, name, source, codec
//	notice:  msg
//
// source is "screen" or "window:<title>"; codec is "h264" or "vp8".
// sent is the client delivery rate; capture comes from FFmpeg showinfo at the
// head of the filter graph; encode comes from FFmpeg -progress output.
//
// streamTrace is the event metadata for one encoder attempt. A nil trace means
// no telemetry is collected or emitted (benchmarks, codec and transport tests).
type streamTrace struct {
	name      string
	requested string
	source    string
	codec     string
	target    int
	active    atomic.Bool // set once the first encoded frame is delivered
}

type encodeConfig struct {
	q      setting
	kind   string
	fake   bool
	bench  bool
	source string
	trace  *streamTrace
}

// videoEncodeConfig builds the config for one encoder attempt. startVideo
// passes the source snapshot taken from n.capture so a "window:<title>"
// selection reaches FFmpeg instead of always capturing the full screen.
func videoEncodeConfig(source string, simulate bool, q setting, kind, requested, codec string) encodeConfig {
	source = captureSource(source)
	return encodeConfig{
		q:      q,
		kind:   kind,
		fake:   simulate,
		source: source,
		trace: &streamTrace{
			name:      kind,
			requested: requested,
			source:    source,
			codec:     codec,
			target:    q.fps,
		},
	}
}

// buildEncodeArgs builds FFmpeg's argv for one capture+encode attempt. Full
// screen uses ddagrab (hardware frames), window/gdi sources use gdigrab, and
// the video filter chain follows the actual capture path. It is pure so the
// routing can be unit tested without starting a process.
func buildEncodeArgs(cfg encodeConfig) []string {
	q := cfg.q
	kind := cfg.kind
	source := captureSource(cfg.source)
	isWindow := strings.HasPrefix(source, "window:")
	gpu := kind == "amf"
	trace := cfg.trace
	if cfg.bench {
		trace = nil
	}
	loglevel := "error"
	if trace != nil {
		loglevel = "info"
	}
	args := []string{"-hide_banner", "-nostdin", "-loglevel", loglevel, "-filter_threads", "3"}
	add := func(s string) { args = append(args, strings.Fields(s)...) }
	if trace != nil {
		// Progress goes to stderr; stdout carries the encoded stream. Both
		// streams are consumed concurrently, so telemetry never stalls video.
		add("-nostats -stats_period 1 -progress pipe:2")
	}
	rate := strconv.Itoa(q.fps)
	if gpu && (cfg.fake || isWindow) {
		// ddagrab creates its own D3D11 frames; testsrc2 and gdigrab frames
		// must be uploaded explicitly before vpp_amf.
		add("-init_hw_device d3d11va=cap:0 -filter_hw_device cap")
	}
	if cfg.fake {
		if !cfg.bench {
			add("-re -readrate_initial_burst 0.01")
		}
		add("-f lavfi -i testsrc2=size=2560x1440:rate=" + rate)
	} else if isWindow || kind == "gdi" || kind == "gdivp8" {
		title := "desktop"
		if isWindow {
			title = "title=" + strings.TrimPrefix(source, "window:")
		}
		args = append(args, "-f", "gdigrab", "-draw_mouse", "1", "-framerate", rate, "-i", title)
	} else {
		add("-f lavfi -i ddagrab=output_idx=0:draw_mouse=1:framerate=" + rate + ":dup_frames=1")
	}
	vf := ""
	if gpu {
		if cfg.fake || isWindow {
			vf = "format=bgra,hwupload,"
		}
		vf += fmt.Sprintf("vpp_amf=w=%d:h=%d:format=nv12", q.w, q.h)
	} else {
		if !cfg.fake && !isWindow && kind != "gdi" && kind != "gdivp8" {
			// Only ddagrab produces D3D11 frames; gdigrab already delivers
			// software frames and must not be passed to hwdownload.
			vf = "hwdownload,format=bgra,"
		}
		vf += fmt.Sprintf("scale=%d:%d:flags=fast_bilinear,format=", q.w, q.h)
		if kind == "amfcpu" || kind == "qsv" || kind == "nvenc" {
			vf += "nv12"
		} else {
			vf += "yuv420p"
		}
	}
	if trace != nil {
		// Count captured frames at the head of the graph. checksum=0 keeps
		// showinfo from hashing pixels, so it only logs frame timing.
		vf = "showinfo=checksum=0," + vf
	}
	add("-vf " + vf + " -an")
	if cfg.bench {
		add("-frames:v 60")
	}
	switch kind {
	case "amf", "amfcpu":
		// Keep the usage preset at "lowlatency": with "ultralowlatency" AMF's
		// CBR overshot -b:v by 12-19% in lavfi measurements (720p60 ~3.16M vs
		// 2.8M, 1080p60 ~5.03M vs 4.5M, 720p90 ~4.57M vs 4.0M, 1080p90 ~7.89M
		// vs 7.0M). "lowlatency" with the same CBR/maxrate/bufsize args
		// converges to within ~1% while keeping fps, pipeline lag, 1s IDR
		// cadence and Constrained Baseline output. Changing minrate/bufsize,
		// enforce_hrd, filler_data, fps_mode cfr or async_depth did not fix
		// the overshoot; vbr_peak also converges but spends less on
		// low/medium-motion content. Re-measure before changing this preset.
		add("-c:v h264_amf -usage lowlatency -quality speed -profile:v constrained_baseline -rc cbr -aud 0 -forced_idr 1 -force_key_frames expr:gte(t,n_forced*1) -header_spacing " + rate)
	case "nvenc":
		add("-c:v h264_nvenc -preset p2 -tune ull -rc cbr -zerolatency 1 -profile:v baseline")
	case "qsv":
		add("-c:v h264_qsv -preset veryfast -look_ahead 0 -async_depth 1 -profile:v baseline")
	case "vp8", "gdivp8":
		add("-c:v libvpx -deadline realtime -cpu-used 8 -lag-in-frames 0 -threads 4 -auto-alt-ref 0 -error-resilient 1")
	default:
		add("-c:v libx264 -preset ultrafast -profile:v baseline -tune zerolatency -threads 3 -x264-params scenecut=0:repeat-headers=1")
	}
	add(fmt.Sprintf("-b:v %dk -maxrate %dk -bufsize %dk -g %d -bf 0 -flush_packets 1", q.kbps, q.kbps, q.kbps/2, q.fps))
	if kind == "vp8" || kind == "gdivp8" {
		add("-f ivf pipe:1")
	} else {
		add("-bsf:v h264_metadata=aud=insert -f h264 pipe:1")
	}
	return args
}

// encodeDesktop keeps the original test/benchmark entry point. Production
// capture goes through encodeStream with a streamTrace and the real source.
func encodeDesktop(ctx context.Context, q setting, kind string, fake bool, deliver func([]byte) error, bench bool, source ...string) error {
	src := ""
	if len(source) > 0 {
		src = source[0]
	}
	return encodeStream(ctx, encodeConfig{q: q, kind: kind, fake: fake, bench: bench, source: src}, deliver)
}

func encodeStream(ctx context.Context, cfg encodeConfig, deliver func([]byte) error) error {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	cmd := process(ctx, "ffmpeg", buildEncodeArgs(cfg)...)
	out, e := cmd.StdoutPipe()
	if e != nil {
		return e
	}
	trace := cfg.trace
	if cfg.bench {
		trace = nil
	}
	var errlog bytes.Buffer
	var statsPipe io.ReadCloser
	if cfg.bench {
		cmd.Stderr = &errlog
	} else if trace != nil {
		if statsPipe, e = cmd.StderrPipe(); e != nil {
			return e
		}
	}
	if e = cmd.Start(); e != nil {
		if statsPipe != nil {
			statsPipe.Close()
		}
		return e
	}
	statsDone := make(chan struct{})
	if statsPipe != nil {
		go func() {
			defer close(statsDone)
			readEncodeStats(statsPipe, trace)
		}()
	} else {
		close(statsDone)
	}
	frames := 0
	deliverOne := func(b []byte) error { frames++; return deliver(b) }
	vp8 := cfg.kind == "vp8" || cfg.kind == "gdivp8"
	if vp8 {
		var hdr [32]byte
		if _, e = io.ReadFull(out, hdr[:]); e == nil && string(hdr[:4]) == "DKIF" {
			for {
				_, e = io.ReadFull(out, hdr[:12])
				if e != nil {
					break
				}
				size := binary.LittleEndian.Uint32(hdr[:4])
				if size == 0 || size > 8<<20 {
					e = errors.New("bad frame")
					break
				}
				b := make([]byte, size)
				if _, e = io.ReadFull(out, b); e != nil {
					break
				}
				if e = deliverOne(b); e != nil {
					break
				}
			}
		}
	} else {
		reader := bufio.NewScanner(out)
		reader.Split(splitAccess)
		reader.Buffer(make([]byte, 96<<10), 8<<20)
		for reader.Scan() {
			if e = deliverOne(reader.Bytes()); e != nil {
				break
			}
		}
		if e == nil {
			e = reader.Err()
		}
	}
	if e != nil && e != io.EOF {
		stop()
	}
	// Drain the stderr reader before Wait closes the pipes.
	<-statsDone
	err := cmd.Wait()
	if err != nil || frames == 0 {
		if cfg.bench {
			emit(M{"t": "unsupported", "encoder": cfg.kind, "reason": strings.Split(errlog.String(), "\n")[0]})
		}
		return errors.New("capture or encoder unavailable")
	}
	if e == io.EOF {
		return nil
	}
	return e
}

// captureMeter derives a capture-side fps from showinfo frame arrivals. It
// uses (count-1)/elapsed between the first and last frame of each window so
// startup delay and encoder queueing do not inflate the number. A gap over 2s
// restarts the window instead of averaging across a stall.
type captureMeter struct {
	first, last time.Time
	count       int
}

func (m *captureMeter) add(now time.Time) (fps, frames int, ok bool) {
	if m.count > 0 && now.Sub(m.last) > 2*time.Second {
		*m = captureMeter{}
	}
	if m.count == 0 {
		m.first = now
	}
	m.last = now
	m.count++
	if m.count < 2 || m.last.Sub(m.first) < time.Second {
		return 0, 0, false
	}
	span := m.last.Sub(m.first).Seconds()
	if span <= 0 {
		return 0, 0, false
	}
	fps = int(math.Round(float64(m.count-1) / span))
	frames = m.count
	*m = captureMeter{}
	return fps, frames, true
}

func isShowinfoFrame(line string) bool {
	return strings.Contains(line, "Parsed_showinfo") && strings.Contains(line, "] n:")
}

type encodeProgress struct {
	Frame    int
	FPS      float64
	HasFrame bool
	HasFPS   bool
	Bitrate  string
	Speed    string
}

// parseProgressLine consumes one line of `ffmpeg -progress` output and reports
// whether a complete block (terminated by progress=continue|end) is ready.
func parseProgressLine(line string, p *encodeProgress) bool {
	line = strings.TrimSpace(line)
	switch {
	case strings.HasPrefix(line, "frame="):
		if v, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "frame="))); err == nil {
			p.Frame, p.HasFrame = v, true
		}
	case strings.HasPrefix(line, "fps="):
		if v, err := strconv.ParseFloat(strings.TrimSpace(strings.TrimPrefix(line, "fps=")), 64); err == nil {
			p.FPS, p.HasFPS = v, true
		}
	case strings.HasPrefix(line, "bitrate="):
		p.Bitrate = strings.TrimSpace(strings.TrimPrefix(line, "bitrate="))
	case strings.HasPrefix(line, "speed="):
		p.Speed = strings.TrimSpace(strings.TrimPrefix(line, "speed="))
	case line == "progress=continue" || line == "progress=end":
		return true
	}
	return false
}

// usableProgress rejects incomplete blocks and the fps=0/N/A reports FFmpeg
// can print at startup or shutdown, so an encode event always carries a real
// measured rate.
func usableProgress(p encodeProgress) bool {
	return p.HasFrame && p.Frame > 0 && p.HasFPS && p.FPS > 0 && p.FPS < 10000
}

// readEncodeStats drains FFmpeg stderr for the lifetime of one encoder. It
// turns showinfo frame lines into capture events and -progress blocks into
// encode events; sent events (delivery fps) are emitted by startVideo's
// deliver callback. Running here in its own goroutine guarantees stderr can
// never fill the pipe buffer and stall encoding.
func readEncodeStats(r io.Reader, tr *streamTrace) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 16<<10), 1<<20)
	var meter captureMeter
	var prog encodeProgress
	for scanner.Scan() {
		line := scanner.Text()
		if isShowinfoFrame(line) {
			if fps, frames, ok := meter.add(time.Now()); ok && tr.active.Load() {
				emit(M{"t": "capture", "fps": fps, "frames": frames, "target": tr.target, "name": tr.name, "source": tr.source, "codec": tr.codec})
			}
			continue
		}
		if parseProgressLine(line, &prog) {
			if usableProgress(prog) && tr.active.Load() {
				emit(M{"t": "encode", "fps": int(math.Round(prog.FPS)), "frames": prog.Frame, "bitrate": prog.Bitrate, "speed": prog.Speed, "target": tr.target, "name": tr.name, "source": tr.source, "codec": tr.codec})
			}
			prog = encodeProgress{}
		}
	}
}

// videoSource is the capture source actually used for the next encoder
// attempt: the "window:<title>" picked in the share dialog, or "screen" when
// nothing (or only "window:") was selected.
func (n *nativeCall) videoSource() string { return captureSource(n.capture) }

func (n *nativeCall) startVideo() {
	l := n.media
	if l == nil || n.stopCast != nil || !n.sharing {
		return
	}
	ctx, cancel := context.WithCancel(l.ctx)
	n.stopCast = cancel
	q := qualityMode(n.quality)
	requested, order, codec := encoderPlan(n.encoder, n.h264)
	source := n.videoSource()
	simulate := n.test
	h264Supported := n.h264
	go func() {
		for _, kind := range order {
			if ctx.Err() != nil {
				return
			}
			last := time.Now()
			count := 0
			started := false
			cfg := videoEncodeConfig(source, simulate, q, kind, requested, codec)
			tr := cfg.trace
			fallback := encoderFallback(tr.requested, tr.name, tr.codec)
			notice := encoderNotice(tr.requested, tr.name, tr.codec, h264Supported)
			err := encodeStream(ctx, cfg, func(b []byte) error {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				if !started {
					started = true
					last = time.Now()
					emit(M{"t": "encoder", "name": tr.name, "requested": tr.requested, "fallback": fallback, "hardware": hardwareEncoder(tr.name), "source": tr.source, "codec": tr.codec, "width": q.w, "height": q.h, "target": tr.target})
					if notice != "" {
						note(notice)
					}
					tr.active.Store(true)
				}
				count++
				if dt := time.Since(last); dt >= time.Second {
					emit(M{"t": "sent", "fps": int(math.Round(float64(count) / dt.Seconds())), "name": tr.name, "source": tr.source, "codec": tr.codec})
					last = time.Now()
					count = 0
				}
				return sample(l.video, b, time.Second/time.Duration(q.fps))
			})
			if ctx.Err() != nil {
				return
			}
			if started || err == nil {
				break
			}
		}
		n.post(func() {
			if ctx.Err() == nil && l == n.media {
				n.shareOff()
				n.state()
				if strings.HasPrefix(source, "window:") {
					note("窗口捕获已结束。请确认目标窗口仍打开且未最小化，再试一次。")
				} else {
					note("屏幕捕获已结束。请检查驱动和桌面权限，再试一次。")
				}
			}
		})
	}()
}

func containsNAL(data []byte, kind byte) bool {
	for i := 0; i+3 < len(data); i++ {
		if data[i] == 0 && data[i+1] == 0 && data[i+2] == 1 && data[i+3]&31 == kind {
			return true
		}
	}
	return false
}
func (l *link) receiveVideo(ctx context.Context, t *webrtc.TrackRemote, id string) {
	h := strings.EqualFold(t.Codec().MimeType, webrtc.MimeTypeH264)
	codecName := "vp8"
	if h {
		codecName = "h264"
	}
	var diag *videoDiag
	if !l.n.test {
		diag = newVideoDiag()
		if diag != nil {
			defer diag.close()
		}
	}
	var dep rtp.Depacketizer = &codecs.VP8Packet{}
	format := "ivf"
	if h {
		dep = &codecs.H264Packet{}
		format = "mpegts"
	}
	builder := samplebuilder.New(videoSampleBufferPackets, dep, 90000, samplebuilder.WithMaxTimeDelay(130*time.Millisecond))
	procCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	ffLevel := "error"
	if diag != nil {
		ffLevel = "info"
	}
	cmd := process(procCtx, "ffplay", "-hide_banner", "-loglevel", ffLevel, "-window_title", "声岛 · 共享画面（双击全屏）", "-x", "1100", "-y", "619", "-autoexit", "-flags", "low_delay", "-threads", "3", "-framedrop", "-sync", "ext", "-an", "-analyzeduration", "1", "-probesize", "32768", "-f", format, "-i", "pipe:0")
	if l.n.test {
		cmd = process(procCtx, "ffmpeg", "-v", "error", "-analyzeduration", "1", "-probesize", "32768", "-f", format, "-i", "pipe:0", "-threads", "2", "-stats_period", "0.5", "-progress", "pipe:1", "-f", "null", "-")

		reader, _ := cmd.StdoutPipe()
		go func() {
			s := bufio.NewScanner(reader)
			for s.Scan() {
				if strings.HasPrefix(s.Text(), "frame=") {
					emit(M{"t": "decoded", "count": strings.TrimPrefix(s.Text(), "frame=")})
				}
			}
		}()
	}
	var ffStderr io.ReadCloser
	if diag != nil {
		var se error
		ffStderr, se = cmd.StderrPipe()
		if se != nil {
			diag.log("diag-error", map[string]any{"where": "stderr-pipe", "error": se.Error()})
			ffStderr = nil
		}
	}
	in, e := cmd.StdinPipe()
	if e != nil {
		if ffStderr != nil {
			_ = ffStderr.Close()
		}
		return
	}
	if e = cmd.Start(); e != nil {
		if ffStderr != nil {
			_ = ffStderr.Close()
		}
		note("播放器启动失败，请完整解压")
		return
	}
	defer in.Close()
	statusDone := make(chan struct{})
	if diag != nil && ffStderr != nil {
		go func() {
			defer close(statusDone)
			diag.readFFplayStatus(procCtx, ffStderr)
		}()
	} else {
		close(statusDone)
	}
	go func() {
		<-statusDone
		cmd.Wait()
		l.n.post(func() {
			if ctx.Err() == nil && l.n.media == l && l.n.watching == id {
				l.n.watch("")
			}
		})
	}()
	if diag != nil {
		diag.log("video-start", map[string]any{"codec": codecName, "format": format, "ffplay_loglevel": ffLevel, "samplebuffer_packets": videoSampleBufferPackets})
		go diag.logPionStats(procCtx, l.down, 2*time.Second)
	}
	var mux videoMux
	var seq uint64
	var offset uint32
	var previous uint32
	var (
		diagFirstAt          time.Time
		diagFirstStamp       uint32
		diagLastSummary      time.Time
		diagFrames           uint64
		diagBytes            int64
		diagWriteTotal       time.Duration
		diagSlow20           uint64
		diagSlow100          uint64
		diagIntervalFrames   uint64
		diagIntervalBytes    int64
		diagIntervalWrite    time.Duration
		diagIntervalWriteMax time.Duration
		diagIntervalSlow20   uint64
		diagIntervalSlow100  uint64
		diagIntervalMaxFrame int
		diagMaxFrame         int
		diagLargeFrames      uint64
	)
	count := 0
	last := time.Now()
	for {
		pkt, _, err := t.ReadRTP()
		if err != nil || ctx.Err() != nil {
			return
		}
		builder.Push(pkt)
		for s := builder.Pop(); s != nil; s = builder.Pop() {
			if h && seq == 0 && !containsNAL(s.Data, 7) {
				continue
			}
			if !h {
				if seq == 0 {
					if len(s.Data) < 10 || s.Data[0]&1 != 0 {
						continue
					}
					var hdr [32]byte
					copy(hdr[:], "DKIF")
					hdr[6] = 32
					copy(hdr[8:], "VP80")
					copy(hdr[12:16], s.Data[6:10])
					binary.LittleEndian.PutUint32(hdr[16:], 90000)
					hdr[20] = 1
					if _, err = in.Write(hdr[:]); err != nil {
						return
					}
				} else {
					offset += s.PacketTimestamp - previous
				}
				previous = s.PacketTimestamp
				var frame [12]byte
				binary.LittleEndian.PutUint32(frame[:4], uint32(len(s.Data)))
				binary.LittleEndian.PutUint64(frame[4:], uint64(offset))
				if _, err = in.Write(frame[:]); err != nil {
					return
				}
			}
			data := s.Data
			var frameAt time.Time
			if diag != nil {
				frameAt = time.Now()
				if diagFirstAt.IsZero() {
					diagFirstAt = frameAt
					diagFirstStamp = s.PacketTimestamp
					diagLastSummary = frameAt
					diag.log("video-first-frame", map[string]any{"codec": codecName, "rtp_timestamp": s.PacketTimestamp})
				}
			}
			if h {
				data = mux.wrap(data, s.PacketTimestamp)
			}
			var writeStart time.Time
			if diag != nil {
				writeStart = time.Now()
			}
			if _, err = in.Write(data); err != nil {
				return
			}
			if diag != nil {
				writeDur := time.Since(writeStart)
				now := time.Now()
				diagFrames++
				diagIntervalFrames++
				diagBytes += int64(len(data))
				diagIntervalBytes += int64(len(data))
				if n := len(s.Data); n > diagIntervalMaxFrame {
					diagIntervalMaxFrame = n
				}
				if len(s.Data) > diagMaxFrame {
					diagMaxFrame = len(s.Data)
				}
				if len(s.Data) >= 100<<10 {
					diagLargeFrames++
					// The old samplebuilder limit was 96 RTP packets; logging
					// large access units lets a real capture confirm how often
					// a frame needs more than that.
					if diagLargeFrames <= 100 {
						diag.log("video-large-frame", map[string]any{
							"bytes":                 len(s.Data),
							"estimated_rtp_packets": (len(s.Data) + 1199) / 1200,
							"total_frames":          diagFrames,
						})
					}
				}
				diagWriteTotal += writeDur
				diagIntervalWrite += writeDur
				if writeDur > diagIntervalWriteMax {
					diagIntervalWriteMax = writeDur
				}
				if writeDur >= 20*time.Millisecond {
					diagSlow20++
					diagIntervalSlow20++
				}
				if writeDur >= 100*time.Millisecond {
					diagSlow100++
					diagIntervalSlow100++
				}
				if elapsed := now.Sub(diagLastSummary); elapsed >= time.Second {
					wallMS := float64(now.Sub(diagFirstAt).Microseconds()) / 1000.0
					rtpMS := rtpDeltaMillis(diagFirstStamp, s.PacketTimestamp)
					seconds := elapsed.Seconds()
					fps := float64(diagIntervalFrames) / seconds
					avgWriteMS := float64(diagIntervalWrite.Microseconds()) / float64(max(1, int64(diagIntervalFrames))) / 1000.0
					diag.log("video-summary", map[string]any{
						"codec":                    codecName,
						"total_frames":             diagFrames,
						"interval_frames":          diagIntervalFrames,
						"interval_fps":             math.Round(fps*10) / 10,
						"wall_since_first_ms":      math.Round(wallMS),
						"rtp_since_first_ms":       math.Round(rtpMS),
						"rtp_lead_ms":              math.Round(rtpMS - wallMS),
						"interval_bytes":           diagIntervalBytes,
						"interval_max_frame_bytes": diagIntervalMaxFrame,
						"interval_avg_write_ms":    math.Round(avgWriteMS*10) / 10,
						"interval_max_write_ms":    diagIntervalWriteMax.Milliseconds(),
						"interval_slow20":          diagIntervalSlow20,
						"interval_slow100":         diagIntervalSlow100,
						"total_bytes":              diagBytes,
						"total_max_frame_bytes":    diagMaxFrame,
						"large_frames":             diagLargeFrames,
						"total_avg_write_ms":       math.Round(float64(diagWriteTotal.Microseconds())/float64(max(1, int64(diagFrames)))/1000.0*10) / 10,
						"total_slow20":             diagSlow20,
						"total_slow100":            diagSlow100,
					})
					diagLastSummary = now
					diagIntervalFrames = 0
					diagIntervalBytes = 0
					diagIntervalWrite = 0
					diagIntervalWriteMax = 0
					diagIntervalSlow20 = 0
					diagIntervalSlow100 = 0
					diagIntervalMaxFrame = 0
				}
			}
			seq++
			count++
			if dt := time.Since(last); dt >= time.Second {
				emit(M{"t": "received", "fps": int(math.Round(float64(count) / dt.Seconds()))})
				last = time.Now()
				count = 0
			}
		}
	}
}
