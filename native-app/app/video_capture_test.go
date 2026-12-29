//go:build windows && soundnative

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

func TestQualityMode(t *testing.T) {
	cases := []struct {
		name string
		want setting
	}{
		{"720", setting{1280, 720, 60, 2800}},
		{"1080", setting{1920, 1080, 60, 4500}},
		{"72090", setting{1280, 720, 90, 4000}},
		{"90", setting{1920, 1080, 90, 7000}},
		{"30", setting{1280, 720, 30, 1500}},
		{"", setting{1280, 720, 60, 2800}},
		{"unknown", setting{1280, 720, 60, 2800}},
		{"1080p", setting{1280, 720, 60, 2800}},
		{"720p90", setting{1280, 720, 60, 2800}},
		{"72090 ", setting{1280, 720, 60, 2800}},
	}
	for _, c := range cases {
		if got := qualityMode(c.name); got != c.want {
			t.Errorf("qualityMode(%q) = %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestCaptureSource(t *testing.T) {
	cases := map[string]string{
		"":             "screen",
		"   ":          "screen",
		"window:":      "screen",
		"  window:   ": "screen",
		"screen":       "screen",
		"desktop":      "desktop",
		"window:SoundIsle Probe - 文档: 测试, v1": "window:SoundIsle Probe - 文档: 测试, v1",
		"window: Notepad ": "window: Notepad",
	}
	for in, want := range cases {
		if got := captureSource(in); got != want {
			t.Errorf("captureSource(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestNormalizeEncoderRequest(t *testing.T) {
	for _, key := range []string{"auto", "amf", "nvenc", "qsv", "x264", "vp8"} {
		if got := normalizeEncoderRequest(key); got != key {
			t.Errorf("normalizeEncoderRequest(%q) = %q, want unchanged", key, got)
		}
	}
	// Existing semantics are exact-key based: empty/unknown/internal keys
	// behaved like auto before, and must keep doing so.
	for _, key := range []string{"", "amfcpu", "AMF", "nvidia", "gdi", "vp8 "} {
		if got := normalizeEncoderRequest(key); got != "auto" {
			t.Errorf("normalizeEncoderRequest(%q) = %q, want auto", key, got)
		}
	}
}

func TestEncoderPlan(t *testing.T) {
	auto := []string{"amf", "nvenc", "qsv", "amfcpu", "x264"}
	cases := []struct {
		name      string
		requested string
		h264      bool
		wantReq   string
		wantOrder []string
		wantCodec string
	}{
		{"auto-h264", "auto", true, "auto", auto, "h264"},
		{"empty-is-auto", "", true, "auto", auto, "h264"},
		{"unknown-is-auto", "bogus", true, "auto", auto, "h264"},
		{"amfcpu-is-auto", "amfcpu", true, "auto", auto, "h264"},
		{"amf", "amf", true, "amf", []string{"amf", "amfcpu", "x264"}, "h264"},
		{"nvenc", "nvenc", true, "nvenc", []string{"nvenc", "x264"}, "h264"},
		{"qsv", "qsv", true, "qsv", []string{"qsv", "x264"}, "h264"},
		{"x264", "x264", true, "x264", []string{"x264"}, "h264"},
		{"vp8-explicit", "vp8", true, "vp8", []string{"vp8"}, "vp8"},
		{"vp8-server-vp8", "vp8", false, "vp8", []string{"vp8"}, "vp8"},
		{"auto-server-vp8", "auto", false, "auto", []string{"vp8"}, "vp8"},
		{"amf-server-vp8", "amf", false, "amf", []string{"vp8"}, "vp8"},
		{"x264-server-vp8", "x264", false, "x264", []string{"vp8"}, "vp8"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			req, order, codec := encoderPlan(c.requested, c.h264)
			if req != c.wantReq || codec != c.wantCodec || !reflect.DeepEqual(order, c.wantOrder) {
				t.Fatalf("encoderPlan(%q, %v) = (%q, %v, %q), want (%q, %v, %q)", c.requested, c.h264, req, order, codec, c.wantReq, c.wantOrder, c.wantCodec)
			}
		})
	}
	// Returned orders must be copies; callers cannot corrupt the defaults.
	_, order, _ := encoderPlan("auto", true)
	order[0] = "broken"
	if _, again, _ := encoderPlan("auto", true); again[0] != "amf" {
		t.Fatal("encoderPlan returned a shared order slice")
	}
}

func TestEncoderFallbackAndNotice(t *testing.T) {
	const (
		vp8Notice   = "服务器不支持 H.264，已改用 VP8 兼容模式。"
		amfToCPU    = "所选 AMD AMF 硬件编码（amf）无法启动，已回退为 AMD AMF CPU 上传（amfcpu）。"
		amfToX264   = "所选 AMD AMF 硬件编码（amf）无法启动，已回退为 H.264 软件编码（x264）。"
		nvencToX264 = "所选 NVIDIA NVENC 硬件编码（nvenc）无法启动，已回退为 H.264 软件编码（x264）。"
		qsvToX264   = "所选 Intel Quick Sync 硬件编码（qsv）无法启动，已回退为 H.264 软件编码（x264）。"
	)
	cases := []struct {
		name         string
		requested    string
		actual       string
		codec        string
		h264         bool
		wantFallback bool
		wantNotice   string
	}{
		{"auto-amf", "auto", "amf", "h264", true, false, ""},
		{"auto-amfcpu", "auto", "amfcpu", "h264", true, false, ""},
		{"auto-nvenc", "auto", "nvenc", "h264", true, false, ""},
		{"auto-qsv", "auto", "qsv", "h264", true, false, ""},
		{"auto-x264-fallback-is-quiet", "auto", "x264", "h264", true, true, ""},
		{"empty-request-is-auto", "", "x264", "h264", true, true, ""},
		{"unknown-request-is-auto", "bogus", "x264", "h264", true, true, ""},
		{"auto-server-vp8", "auto", "vp8", "vp8", false, true, vp8Notice},
		{"amf-server-vp8", "amf", "vp8", "vp8", false, true, vp8Notice},
		{"x264-server-vp8", "x264", "vp8", "vp8", false, true, vp8Notice},
		{"amf-ok", "amf", "amf", "h264", true, false, ""},
		{"amf-to-amfcpu", "amf", "amfcpu", "h264", true, true, amfToCPU},
		{"amf-to-x264", "amf", "x264", "h264", true, true, amfToX264},
		{"nvenc-ok", "nvenc", "nvenc", "h264", true, false, ""},
		{"nvenc-to-x264", "nvenc", "x264", "h264", true, true, nvencToX264},
		{"qsv-ok", "qsv", "qsv", "h264", true, false, ""},
		{"qsv-to-x264", "qsv", "x264", "h264", true, true, qsvToX264},
		{"x264-ok", "x264", "x264", "h264", true, false, ""},
		{"vp8-explicit", "vp8", "vp8", "vp8", true, false, ""},
		{"vp8-explicit-server-vp8", "vp8", "vp8", "vp8", false, false, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := encoderFallback(c.requested, c.actual, c.codec); got != c.wantFallback {
				t.Errorf("encoderFallback(%q, %q, %q) = %v, want %v", c.requested, c.actual, c.codec, got, c.wantFallback)
			}
			if got := encoderNotice(c.requested, c.actual, c.codec, c.h264); got != c.wantNotice {
				t.Errorf("encoderNotice(%q, %q, %q, %v) = %q, want %q", c.requested, c.actual, c.codec, c.h264, got, c.wantNotice)
			}
		})
	}
}

func argAfter(args []string, flag string) (string, bool) {
	for i := 0; i+1 < len(args); i++ {
		if args[i] == flag {
			return args[i+1], true
		}
	}
	return "", false
}

func containsSeq(args []string, seq ...string) bool {
	for i := 0; i+len(seq) <= len(args); i++ {
		match := true
		for j := range seq {
			if args[i+j] != seq[j] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

func hasArg(args []string, want string) bool {
	for _, a := range args {
		if a == want {
			return true
		}
	}
	return false
}

func anyArgContains(args []string, sub string) bool {
	for _, a := range args {
		if strings.Contains(a, sub) {
			return true
		}
	}
	return false
}

func mustVF(t *testing.T, args []string) string {
	t.Helper()
	vf, ok := argAfter(args, "-vf")
	if !ok {
		t.Fatalf("no -vf in args: %v", args)
	}
	return vf
}

func TestBuildEncodeArgsWindowX264(t *testing.T) {
	const title = "SoundIsle Probe - 文档: 测试, v1"
	cfg := videoEncodeConfig("window:"+title, false, qualityMode("72090"), "x264", "auto", "h264")
	args := buildEncodeArgs(cfg)

	// The chosen window title must reach gdigrab as one intact argv element.
	if !containsSeq(args, "-f", "gdigrab", "-draw_mouse", "1", "-framerate", "90", "-i", "title="+title) {
		t.Fatalf("window source did not reach gdigrab as expected: %v", args)
	}
	if anyArgContains(args, "ddagrab") {
		t.Fatalf("window capture must not use ddagrab: %v", args)
	}
	if hasArg(args, "-init_hw_device") {
		t.Fatalf("software window capture must not initialise a hw device: %v", args)
	}
	wantVF := "showinfo=checksum=0,scale=1280:720:flags=fast_bilinear,format=yuv420p"
	if vf := mustVF(t, args); vf != wantVF {
		t.Fatalf("window x264 vf = %q, want %q", vf, wantVF)
	}
	if !containsSeq(args, "-c:v", "libx264") {
		t.Fatalf("missing libx264: %v", args)
	}
	if !containsSeq(args, "-b:v", "4000k", "-maxrate", "4000k", "-bufsize", "2000k", "-g", "90", "-bf", "0", "-flush_packets", "1") {
		t.Fatalf("72090 bitrate/gop settings wrong: %v", args)
	}
	if !containsSeq(args, "-f", "h264", "pipe:1") {
		t.Fatalf("missing h264 pipe output: %v", args)
	}
	if !containsSeq(args, "-loglevel", "info") || !containsSeq(args, "-progress", "pipe:2") || !containsSeq(args, "-stats_period", "1") {
		t.Fatalf("telemetry flags missing: %v", args)
	}
}

func TestBuildEncodeArgsWindowAMF(t *testing.T) {
	const title = "SoundIsle QA Synthetic 60fps"
	cfg := videoEncodeConfig("window:"+title, false, qualityMode("720"), "amf", "amf", "h264")
	args := buildEncodeArgs(cfg)

	if !containsSeq(args, "-init_hw_device", "d3d11va=cap:0", "-filter_hw_device", "cap", "-f", "gdigrab", "-draw_mouse", "1", "-framerate", "60", "-i", "title="+title) {
		t.Fatalf("window AMF must upload gdigrab frames to the d3d11 device: %v", args)
	}
	wantVF := "showinfo=checksum=0,format=bgra,hwupload,vpp_amf=w=1280:h=720:format=nv12"
	if vf := mustVF(t, args); vf != wantVF {
		t.Fatalf("window AMF vf = %q, want %q", vf, wantVF)
	}
	if strings.Contains(mustVF(t, args), "hwdownload") {
		t.Fatal("window AMF vf must not contain hwdownload")
	}
	if !containsSeq(args, "-c:v", "h264_amf") || !containsSeq(args, "-b:v", "2800k", "-maxrate", "2800k", "-bufsize", "1400k", "-g", "60") {
		t.Fatalf("window AMF encoder/bitrate settings wrong: %v", args)
	}
}

// TestAMFRateControlArgs locks the bitrate-calibration choice for h264_amf:
// both the GPU-frame path (amf) and the CPU-upload path (amfcpu) must use the
// "lowlatency" usage preset with CBR. The previous "ultralowlatency" preset
// overshot the configured -b:v by 12-19% in lavfi measurements (720p60 ~3.16M
// vs 2.8M, 1080p60 ~5.03M vs 4.5M, 720p90 ~4.57M vs 4.0M, 1080p90 ~7.89M vs
// 7.0M); "lowlatency" converged to within ~1% at the same fps, pipeline lag,
// 1s IDR cadence and Constrained Baseline output. x264/VP8 and the NVENC/QSV
// paths must stay completely unaffected by this AMF-only setting.
func TestAMFRateControlArgs(t *testing.T) {
	amf := []struct {
		name string
		cfg  encodeConfig
	}{
		{"window-amf", videoEncodeConfig("window:标题", false, qualityMode("720"), "amf", "amf", "h264")},
		{"screen-amf", videoEncodeConfig("screen", false, qualityMode("1080"), "amf", "amf", "h264")},
		{"window-amfcpu", videoEncodeConfig("window:标题", false, qualityMode("72090"), "amfcpu", "amf", "h264")},
		{"simulate-amf", videoEncodeConfig("screen", true, qualityMode("90"), "amf", "amf", "h264")},
	}
	for _, c := range amf {
		args := buildEncodeArgs(c.cfg)
		if !containsSeq(args, "-c:v", "h264_amf", "-usage", "lowlatency", "-quality", "speed", "-profile:v", "constrained_baseline", "-rc", "cbr", "-aud", "0", "-forced_idr", "1") {
			t.Fatalf("%s: h264_amf rate-control args changed: %v", c.name, args)
		}
		if hasArg(args, "ultralowlatency") || anyArgContains(args, "vbr_peak") {
			t.Fatalf("%s: unexpected AMF rate-control preset: %v", c.name, args)
		}
	}
	for _, kind := range []string{"x264", "vp8", "nvenc", "qsv"} {
		args := buildEncodeArgs(videoEncodeConfig("window:标题", false, qualityMode("720"), kind, "auto", "h264"))
		if anyArgContains(args, "h264_amf") || hasArg(args, "-usage") || hasArg(args, "lowlatency") {
			t.Fatalf("%s must not inherit AMF-only rate-control flags: %v", kind, args)
		}
	}
	// NVENC's own rate-control flags are pre-existing and must stay untouched.
	nvenc := buildEncodeArgs(videoEncodeConfig("window:标题", false, qualityMode("720"), "nvenc", "nvenc", "h264"))
	if !containsSeq(nvenc, "-c:v", "h264_nvenc", "-preset", "p2", "-tune", "ull", "-rc", "cbr", "-zerolatency", "1", "-profile:v", "baseline") {
		t.Fatalf("nvenc encoder args changed: %v", nvenc)
	}
}

func TestBuildEncodeArgsFullScreen(t *testing.T) {
	// Full-screen AMF keeps the original ddagrab hardware-frame path:
	// ddagrab -> vpp_amf, with no hwdownload and no explicit hwupload.
	cfg := videoEncodeConfig("screen", false, qualityMode("1080"), "amf", "amf", "h264")
	args := buildEncodeArgs(cfg)
	if !containsSeq(args, "-f", "lavfi", "-i", "ddagrab=output_idx=0:draw_mouse=1:framerate=60:dup_frames=1") {
		t.Fatalf("full-screen AMF must use ddagrab: %v", args)
	}
	if hasArg(args, "-init_hw_device") || anyArgContains(args, "gdigrab") {
		t.Fatalf("full-screen AMF path changed unexpectedly: %v", args)
	}
	wantVF := "showinfo=checksum=0,vpp_amf=w=1920:h=1080:format=nv12"
	if vf := mustVF(t, args); vf != wantVF {
		t.Fatalf("full-screen AMF vf = %q, want %q", vf, wantVF)
	}
	if strings.Contains(mustVF(t, args), "hwdownload") || strings.Contains(mustVF(t, args), "hwupload") {
		t.Fatal("full-screen AMF vf must not download or upload frames")
	}
	if !containsSeq(args, "-c:v", "h264_amf") || !containsSeq(args, "-b:v", "4500k", "-maxrate", "4500k", "-bufsize", "2250k", "-g", "60") {
		t.Fatalf("1080 AMF encoder/bitrate settings wrong: %v", args)
	}

	// Full-screen software encoding: ddagrab frames must be downloaded before
	// scaling. An empty source must mean full screen, not window capture.
	for _, source := range []string{"screen", "", "window:"} {
		cfg := videoEncodeConfig(source, false, qualityMode("720"), "x264", "auto", "h264")
		args := buildEncodeArgs(cfg)
		if !containsSeq(args, "-f", "lavfi", "-i", "ddagrab=output_idx=0:draw_mouse=1:framerate=60:dup_frames=1") {
			t.Fatalf("source %q must use ddagrab: %v", source, args)
		}
		wantVF := "showinfo=checksum=0,hwdownload,format=bgra,scale=1280:720:flags=fast_bilinear,format=yuv420p"
		if vf := mustVF(t, args); vf != wantVF {
			t.Fatalf("source %q vf = %q, want %q", source, vf, wantVF)
		}
		if anyArgContains(args, "gdigrab") {
			t.Fatalf("source %q must not use gdigrab: %v", source, args)
		}
		if !containsSeq(args, "-f", "h264", "pipe:1") {
			t.Fatalf("source %q missing h264 output: %v", source, args)
		}
	}
}

func TestBuildEncodeArgsWindowNonAMF(t *testing.T) {
	const title = "Notepad - 文档.txt"
	cases := []struct {
		kind    string
		wantEnc []string
		wantVF  string
		wantOut []string
	}{
		{
			"amfcpu", []string{"-c:v", "h264_amf"},
			"showinfo=checksum=0,scale=1280:720:flags=fast_bilinear,format=nv12",
			[]string{"-f", "h264", "pipe:1"},
		},
		{
			"nvenc", []string{"-c:v", "h264_nvenc"},
			"showinfo=checksum=0,scale=1280:720:flags=fast_bilinear,format=nv12",
			[]string{"-f", "h264", "pipe:1"},
		},
		{
			"qsv", []string{"-c:v", "h264_qsv"},
			"showinfo=checksum=0,scale=1280:720:flags=fast_bilinear,format=nv12",
			[]string{"-f", "h264", "pipe:1"},
		},
		{
			"vp8", []string{"-c:v", "libvpx"},
			"showinfo=checksum=0,scale=1280:720:flags=fast_bilinear,format=yuv420p",
			[]string{"-f", "ivf", "pipe:1"},
		},
	}
	for _, c := range cases {
		t.Run(c.kind, func(t *testing.T) {
			cfg := videoEncodeConfig("window:"+title, false, qualityMode("720"), c.kind, "auto", "h264")
			args := buildEncodeArgs(cfg)
			if !containsSeq(args, "-f", "gdigrab", "-draw_mouse", "1", "-framerate", "60", "-i", "title="+title) {
				t.Fatalf("window %s must use gdigrab with the title: %v", c.kind, args)
			}
			if anyArgContains(args, "ddagrab") {
				t.Fatalf("window %s must not use ddagrab: %v", c.kind, args)
			}
			if vf := mustVF(t, args); vf != c.wantVF {
				t.Fatalf("window %s vf = %q, want %q", c.kind, vf, c.wantVF)
			}
			if strings.Contains(mustVF(t, args), "hwdownload") {
				t.Fatalf("window %s must not use hwdownload (gdigrab frames are software frames)", c.kind)
			}
			if hasArg(args, "-init_hw_device") {
				t.Fatalf("window %s must not initialise a hw device: %v", c.kind, args)
			}
			if !containsSeq(args, c.wantEnc...) || !containsSeq(args, c.wantOut...) {
				t.Fatalf("window %s encoder/output args wrong: %v", c.kind, args)
			}
		})
	}
}

func TestBuildEncodeArgsFakeAndBench(t *testing.T) {
	// --simulate uses a synthetic source, but must still report telemetry.
	cfg := videoEncodeConfig("window:ignored-in-simulate", true, qualityMode("720"), "amf", "amf", "h264")
	args := buildEncodeArgs(cfg)
	if !containsSeq(args, "-f", "lavfi", "-i", "testsrc2=size=2560x1440:rate=60") {
		t.Fatalf("simulate must use testsrc2: %v", args)
	}
	if anyArgContains(args, "gdigrab") || anyArgContains(args, "window:") {
		t.Fatalf("simulate must not capture a real window: %v", args)
	}
	if !containsSeq(args, "-init_hw_device", "d3d11va=cap:0", "-filter_hw_device", "cap") {
		t.Fatalf("simulate AMF must init the d3d11 device: %v", args)
	}
	wantVF := "showinfo=checksum=0,format=bgra,hwupload,vpp_amf=w=1280:h=720:format=nv12"
	if vf := mustVF(t, args); vf != wantVF {
		t.Fatalf("simulate AMF vf = %q, want %q", vf, wantVF)
	}
	if !containsSeq(args, "-re", "-readrate_initial_burst", "0.01") {
		t.Fatalf("simulate must be realtime-paced: %v", args)
	}

	// Benchmarks (codec/timing tests) must stay quiet and fixed-length.
	bench := encodeConfig{q: qualityMode("1080"), kind: "amf", fake: true, bench: true, source: "screen", trace: &streamTrace{name: "amf"}}
	args = buildEncodeArgs(bench)
	if !containsSeq(args, "-loglevel", "error") || !containsSeq(args, "-frames:v", "60") {
		t.Fatalf("benchmark flags wrong: %v", args)
	}
	if anyArgContains(args, "showinfo") || hasArg(args, "-progress") || hasArg(args, "-re") {
		t.Fatalf("benchmark must not collect telemetry or pace to realtime: %v", args)
	}
	if !containsSeq(args, "-f", "h264", "pipe:1") {
		t.Fatalf("benchmark output wrong: %v", args)
	}
}

func TestVideoSourceWiring(t *testing.T) {
	// The window title picked by the UI lives in nativeCall.capture. This is
	// the exact chain startVideo uses: capture -> videoSource() -> config ->
	// FFmpeg argv. If n.capture is ever dropped again, this test fails.
	n := &nativeCall{capture: "window:SoundIsle QA Synthetic 60fps"}
	if got := n.videoSource(); got != "window:SoundIsle QA Synthetic 60fps" {
		t.Fatalf("videoSource() = %q, want the selected window", got)
	}
	cfg := videoEncodeConfig(n.videoSource(), n.test, qualityMode("720"), "x264", "auto", "h264")
	if cfg.source != "window:SoundIsle QA Synthetic 60fps" || cfg.trace.source != cfg.source {
		t.Fatalf("config lost the window source: %+v", cfg)
	}
	args := buildEncodeArgs(cfg)
	if !containsSeq(args, "-f", "gdigrab", "-draw_mouse", "1", "-framerate", "60", "-i", "title=SoundIsle QA Synthetic 60fps") {
		t.Fatalf("selected window title did not reach gdigrab: %v", args)
	}

	n.capture = ""
	if got := n.videoSource(); got != "screen" {
		t.Fatalf("empty capture must fall back to screen, got %q", got)
	}
	cfg = videoEncodeConfig(n.videoSource(), n.test, qualityMode("720"), "x264", "auto", "h264")
	if cfg.source != "screen" || cfg.trace.source != "screen" {
		t.Fatalf("empty source must be reported as screen: %+v", cfg)
	}
	args = buildEncodeArgs(cfg)
	if !containsSeq(args, "-f", "lavfi", "-i", "ddagrab=output_idx=0:draw_mouse=1:framerate=60:dup_frames=1") {
		t.Fatalf("empty capture must fall back to ddagrab: %v", args)
	}
}

func TestCaptureMeter(t *testing.T) {
	base := time.Unix(1000, 0)

	// 60 fps: the 61st frame (1s after the first) closes the window.
	var m captureMeter
	var fps, frames int
	var ok bool
	for i := 0; i <= 60; i++ {
		fps, frames, ok = m.add(base.Add(time.Duration(i) * time.Second / 60))
		if i < 60 && ok {
			t.Fatalf("reported before a full second at frame %d", i)
		}
	}
	if !ok || fps != 60 || frames != 61 {
		t.Fatalf("60fps meter = (%d, %d, %v), want (60, 61, true)", fps, frames, ok)
	}
	// A second window starts from scratch.
	for i := 0; i <= 60; i++ {
		fps, frames, ok = m.add(base.Add(time.Second + time.Duration(i)*time.Second/60))
	}
	if !ok || fps != 60 || frames != 61 {
		t.Fatalf("second 60fps window = (%d, %d, %v), want (60, 61, true)", fps, frames, ok)
	}

	// 90 fps: 91 frames over exactly one second.
	var m90 captureMeter
	for i := 0; i <= 90; i++ {
		fps, frames, ok = m90.add(base.Add(time.Duration(i) * time.Second / 90))
	}
	if !ok || fps != 90 || frames != 91 {
		t.Fatalf("90fps meter = (%d, %d, %v), want (90, 91, true)", fps, frames, ok)
	}

	// 30 fps: 31 frames over exactly one second.
	var m30 captureMeter
	for i := 0; i <= 30; i++ {
		fps, frames, ok = m30.add(base.Add(time.Duration(i) * time.Second / 30))
	}
	if !ok || fps != 30 || frames != 31 {
		t.Fatalf("30fps meter = (%d, %d, %v), want (30, 31, true)", fps, frames, ok)
	}

	// A stall longer than 2s restarts the window; old frames are not averaged.
	var gap captureMeter
	for i := 0; i < 60; i++ {
		if _, _, ok := gap.add(base.Add(time.Duration(i) * time.Second / 60)); ok {
			t.Fatal("unexpected report before stall")
		}
	}
	start := base.Add(5 * time.Second)
	for i := 0; i <= 60; i++ {
		fps, frames, ok = gap.add(start.Add(time.Duration(i) * time.Second / 60))
		if i < 60 && ok {
			t.Fatalf("gap window reported early at frame %d", i)
		}
	}
	if !ok || fps != 60 || frames != 61 {
		t.Fatalf("post-stall window = (%d, %d, %v), want (60, 61, true)", fps, frames, ok)
	}

	// One frame alone is never reported as an fps.
	var one captureMeter
	if _, _, ok := one.add(base); ok {
		t.Fatal("a single frame must not be reported as fps")
	}
}

func TestIsShowinfoFrame(t *testing.T) {
	cases := []struct {
		line string
		want bool
	}{
		{"[Parsed_showinfo_0 @ 000002196067d900] n:   0 pts:      0 pts_time:0       duration:      0 duration_time:0       fmt:bgra cl:unspecified sar:0/1 s:520x300 i:P iskey:1 type:I ", true},
		{"[Parsed_showinfo_0 @ 000002196067d900] config in time_base: 1/1000000, frame_rate: 60/1", false},
		{"[Parsed_showinfo_3 @ 000001f75df74d80] n:  12 pts: 200000 pts_time:0.2 duration: 16667 duration_time:0.016667 fmt:yuv420p", true},
		{"[Parsed_scale_0 @ 000002196067d900] n: 5 pts: 0", false},
		{"frame=65", false},
		{"fps=64.05", false},
		{"frame=  116 fps= 62 q=-0.0 Lsize=N/A time=00:00:01.98 bitrate=N/A speed=1.06x", false},
		{"", false},
	}
	for _, c := range cases {
		if got := isShowinfoFrame(c.line); got != c.want {
			t.Errorf("isShowinfoFrame(%q) = %v, want %v", c.line, got, c.want)
		}
	}
}

func TestParseProgressLine(t *testing.T) {
	var p encodeProgress
	block := []string{
		"frame=65",
		"fps=64.05",
		"bitrate= 328.9kbits/s",
		"total_size=46591",
		"out_time_us=1116667",
		"speed= 1.1x",
	}
	for _, line := range block {
		if parseProgressLine(line, &p) {
			t.Fatalf("unexpected block end on %q", line)
		}
	}
	if !p.HasFrame || p.Frame != 65 || !p.HasFPS || p.FPS != 64.05 || p.Bitrate != "328.9kbits/s" || p.Speed != "1.1x" {
		t.Fatalf("parsed progress = %+v", p)
	}
	if !parseProgressLine("progress=continue", &p) {
		t.Fatal("progress=continue must terminate a block")
	}

	// The human-readable stats line FFmpeg also prints starts with "frame="
	// but is not a progress block and must be ignored.
	var q encodeProgress
	stats := "frame=  116 fps= 62 q=-0.0 Lsize=N/A time=00:00:01.98 bitrate=N/A speed=1.06x elapsed=0:00:01.87    "
	if parseProgressLine(stats, &q) {
		t.Fatal("stats line must not terminate a progress block")
	}
	if q.HasFrame || q.HasFPS {
		t.Fatalf("stats line polluted progress state: %+v", q)
	}

	// N/A values must not fabricate numbers.
	if parseProgressLine("fps=N/A", &q) {
		t.Fatal("unexpected block end on fps=N/A")
	}
	if parseProgressLine("frame=N/A", &q) {
		t.Fatal("unexpected block end on frame=N/A")
	}
	if q.HasFPS || q.HasFrame {
		t.Fatalf("N/A values polluted progress state: %+v", q)
	}

	// A later real block still parses after the noise.
	if parseProgressLine("fps=61.88", &q) {
		t.Fatal("unexpected block end on fps=61.88")
	}
	if parseProgressLine("frame=116", &q) {
		t.Fatal("unexpected block end on frame=116")
	}
	if !parseProgressLine("progress=end", &q) {
		t.Fatal("progress=end must terminate a block")
	}
	if !q.HasFPS || q.FPS != 61.88 || !q.HasFrame || q.Frame != 116 {
		t.Fatalf("final block = %+v", q)
	}
}

func TestUsableProgress(t *testing.T) {
	cases := []struct {
		name string
		p    encodeProgress
		want bool
	}{
		{"measured", encodeProgress{Frame: 65, FPS: 64.05, HasFrame: true, HasFPS: true}, true},
		{"zero-fps-at-shutdown", encodeProgress{Frame: 53, FPS: 0, HasFrame: true, HasFPS: true}, false},
		{"zero-frames", encodeProgress{Frame: 0, FPS: 60, HasFrame: true, HasFPS: true}, false},
		{"missing-fps", encodeProgress{Frame: 65, HasFrame: true}, false},
		{"missing-frame", encodeProgress{FPS: 60, HasFPS: true}, false},
		{"nan-fps", encodeProgress{Frame: 65, FPS: math.NaN(), HasFrame: true, HasFPS: true}, false},
		{"absurd-fps", encodeProgress{Frame: 65, FPS: 1e9, HasFrame: true, HasFPS: true}, false},
	}
	for _, c := range cases {
		if got := usableProgress(c.p); got != c.want {
			t.Errorf("%s: usableProgress(%+v) = %v, want %v", c.name, c.p, got, c.want)
		}
	}
}

func eventsOf(events []M, kind string) []M {
	var out []M
	for _, ev := range events {
		if ev["t"] == kind {
			out = append(out, ev)
		}
	}
	return out
}

func eventInt(ev M, key string) int {
	v, _ := ev[key].(float64)
	return int(v)
}

func findRuntimeDir(t *testing.T) string {
	t.Helper()
	dir := "native/runtime"
	if _, err := os.Stat(dir); err != nil {
		dir = "../native/runtime"
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		t.Fatal(err)
	}
	return abs
}

// stdoutCapture temporarily redirects emit() output (os.Stdout) into a buffer
// so live tests can inspect the JSON events production would print.
type stdoutCapture struct {
	old  *os.File
	r, w *os.File
	buf  bytes.Buffer
	done chan struct{}
}

func beginStdoutCapture(t *testing.T) *stdoutCapture {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	c := &stdoutCapture{old: os.Stdout, r: r, w: w, done: make(chan struct{})}
	os.Stdout = w
	go func() {
		io.Copy(&c.buf, r)
		close(c.done)
	}()
	return c
}

// end stops the capture, restores stdout and returns the parsed events. It is
// idempotent so callers can also defer it as a safety net.
func (c *stdoutCapture) end(t *testing.T) []M {
	t.Helper()
	if c.old == nil {
		return nil
	}
	c.w.Close()
	os.Stdout = c.old
	c.old = nil
	<-c.done
	c.r.Close()
	return parseEvents(t, c.buf.String())
}

func parseEvents(t *testing.T, s string) []M {
	t.Helper()
	var events []M
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var ev M
		if json.Unmarshal([]byte(line), &ev) != nil {
			t.Fatalf("event is not JSON: %q", line)
		}
		events = append(events, ev)
	}
	return events
}

// liveEncode runs encodeStream against the bundled FFmpeg for a few seconds,
// captures the JSON events that production would print on stdout, and returns
// them together with the number of delivered (encoded) frames.
func liveEncode(t *testing.T, cfg encodeConfig, timeout time.Duration) ([]M, int) {
	t.Helper()
	homeDir = findRuntimeDir(t)
	c := beginStdoutCapture(t)
	defer c.end(t)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cfg.trace.active.Store(true) // startVideo sets this when its first frame is delivered
	frames := 0
	err := encodeStream(ctx, cfg, func(b []byte) error { frames++; return nil })
	events := c.end(t)
	if frames == 0 {
		t.Fatalf("encodeStream delivered no frames (err=%v, events=%v)", err, events)
	}
	t.Logf("encodeStream: frames=%d err=%v events=%d", frames, err, len(events))
	return events, frames
}

// TestEncodeStreamTelemetryLive exercises the real encodeStream path (showinfo
// capture meter + -progress encode meter on stderr) with a synthetic lavfi
// source. It needs no visible window and no network; run it explicitly with
// SOUNDISLE_CAPTURE_LIVE=1. SOUNDISLE_CAPTURE_LIVE_ENCODER may select "amf" on
// an AMD machine; it defaults to x264 so the test is portable.
// SOUNDISLE_CAPTURE_LIVE_QUALITY selects a quality key (default 720) so the
// 72090/90 profiles can be checked too.
func TestEncodeStreamTelemetryLive(t *testing.T) {
	if os.Getenv("SOUNDISLE_CAPTURE_LIVE") != "1" {
		t.Skip("set SOUNDISLE_CAPTURE_LIVE=1 to run a short local FFmpeg/lavfi telemetry test")
	}
	enc := os.Getenv("SOUNDISLE_CAPTURE_LIVE_ENCODER")
	if enc == "" {
		enc = "x264"
	}
	qname := os.Getenv("SOUNDISLE_CAPTURE_LIVE_QUALITY")
	if qname == "" {
		qname = "720"
	}
	q := qualityMode(qname)
	req, _, codec := encoderPlan(enc, true)
	cfg := videoEncodeConfig("screen", true, q, enc, req, codec)
	events, frames := liveEncode(t, cfg, 3200*time.Millisecond)
	if frames < q.fps/2 {
		t.Fatalf("only %d frames delivered in ~3s for target %d: %v", frames, q.fps, events)
	}
	captures := eventsOf(events, "capture")
	if len(captures) == 0 {
		t.Fatalf("no capture events emitted; got %v", events)
	}
	for _, ev := range captures {
		if ev["source"] != "screen" || ev["name"] != enc || ev["codec"] != codec || eventInt(ev, "target") != q.fps {
			t.Fatalf("capture event metadata wrong: %v", ev)
		}
		if fps := eventInt(ev, "fps"); fps < q.fps/2 || fps > q.fps*3/2+10 {
			t.Fatalf("capture fps %d outside plausible range for target %d: %v", fps, q.fps, ev)
		}
		if eventInt(ev, "frames") < 2 {
			t.Fatalf("capture window has too few frames to be a rate: %v", ev)
		}
	}
	encodes := eventsOf(events, "encode")
	if len(encodes) == 0 {
		t.Fatalf("no encode events emitted; got %v", events)
	}
	for _, ev := range encodes {
		if ev["source"] != "screen" || ev["name"] != enc || ev["codec"] != codec || eventInt(ev, "target") != q.fps {
			t.Fatalf("encode event metadata wrong: %v", ev)
		}
		if fps := eventInt(ev, "fps"); fps <= 0 || fps > q.fps*2+10 {
			t.Fatalf("encode fps %d is not a usable rate: %v", fps, ev)
		}
		if eventInt(ev, "frames") <= 0 {
			t.Fatalf("encode event has no frame count: %v", ev)
		}
	}
	for _, ev := range events {
		t.Logf("event: %v", ev)
	}
}

// TestWindowCaptureLive drives the production window capture path
// (window:<title> -> gdigrab -> showinfo -> encoder) against an already
// visible, small QA/test window. It never opens a window itself and is skipped
// unless SOUNDISLE_CAPTURE_LIVE=1 and SOUNDISLE_WINDOW_TITLE are set. Never
// point it at a user application, browser call or the SoundIsle window.
// SOUNDISLE_CAPTURE_LIVE_ENCODER may be "amf" to exercise gdigrab + hwupload;
// the default x264 keeps it dependency-free.
func TestWindowCaptureLive(t *testing.T) {
	if os.Getenv("SOUNDISLE_CAPTURE_LIVE") != "1" {
		t.Skip("set SOUNDISLE_CAPTURE_LIVE=1 and SOUNDISLE_WINDOW_TITLE to run a short window capture test")
	}
	title := os.Getenv("SOUNDISLE_WINDOW_TITLE")
	if title == "" {
		t.Skip("SOUNDISLE_WINDOW_TITLE must name an already-visible, small QA/test window")
	}
	enc := os.Getenv("SOUNDISLE_CAPTURE_LIVE_ENCODER")
	if enc == "" {
		enc = "x264"
	}
	req, _, codec := encoderPlan(enc, true)
	cfg := videoEncodeConfig("window:"+title, false, qualityMode("720"), enc, req, codec)
	args := buildEncodeArgs(cfg)
	if !containsSeq(args, "-f", "gdigrab", "-draw_mouse", "1", "-framerate", "60", "-i", "title="+title) {
		t.Fatalf("window title did not reach gdigrab: %v", args)
	}
	events, frames := liveEncode(t, cfg, 3500*time.Millisecond)
	if frames < 30 {
		t.Fatalf("only %d frames delivered from window %q: %v", frames, title, events)
	}
	captures := eventsOf(events, "capture")
	if len(captures) == 0 {
		t.Fatalf("no capture events for window %q; got %v", title, events)
	}
	for _, ev := range captures {
		if ev["source"] != "window:"+title {
			t.Fatalf("capture event lost the window source: %v", ev)
		}
		if fps := eventInt(ev, "fps"); fps < 20 || fps > 120 {
			t.Fatalf("window capture fps %d outside plausible range: %v", fps, ev)
		}
	}
	t.Logf("window %q: %d encoded frames, capture events %v", title, frames, captures)
}

// startVideoLive runs the real startVideo goroutine for ~3s with fake capture
// (n.test=true, lavfi testsrc2), so no window, desktop, network or production
// server is involved. It returns the events emitted while sharing.
func startVideoLive(t *testing.T, encoder string, h264 bool, capture string) []M {
	t.Helper()
	homeDir = findRuntimeDir(t)
	mime := webrtc.MimeTypeH264
	if !h264 || encoder == "vp8" {
		mime = webrtc.MimeTypeVP8
	}
	track, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: mime, ClockRate: 90000}, "screen", "voice")
	if err != nil {
		t.Fatal(err)
	}
	n := &nativeCall{inbox: make(chan internal, 128), sharing: true, test: true, encoder: normalizeEncoderRequest(encoder), quality: "720", capture: capture, h264: h264}
	lctx, lcancel := context.WithCancel(context.Background())
	defer lcancel()
	l := &link{n: n, video: track, ctx: lctx, cancel: lcancel}
	n.media = l
	c := beginStdoutCapture(t)
	defer c.end(t)
	n.startVideo()
	time.Sleep(3200 * time.Millisecond)
	n.stopVideo()
	time.Sleep(800 * time.Millisecond)
	events := c.end(t)
	t.Logf("startVideo encoder=%s h264=%v: %d events", encoder, h264, len(events))
	for _, ev := range events {
		t.Logf("event: %v", ev)
	}
	return events
}

func noticeTexts(events []M) []string {
	var out []string
	for _, ev := range eventsOf(events, "notice") {
		if msg, ok := ev["msg"].(string); ok {
			out = append(out, msg)
		}
	}
	return out
}

// TestStartVideoEventsLive verifies the event contract emitted by startVideo:
// encoder{name,requested,fallback,hardware,source,codec,width,height,target},
// sent{fps,name,source,codec}, plus capture/encode telemetry and fallback
// notices. Fake capture keeps it local and window-free; gated like the other
// live tests.
func TestStartVideoEventsLive(t *testing.T) {
	if os.Getenv("SOUNDISLE_CAPTURE_LIVE") != "1" {
		t.Skip("set SOUNDISLE_CAPTURE_LIVE=1 to run short local startVideo event tests")
	}

	checkEncoder := func(t *testing.T, events []M, name, requested, codec string, fallback, hardware bool) {
		t.Helper()
		encs := eventsOf(events, "encoder")
		if len(encs) != 1 {
			t.Fatalf("want exactly one encoder event, got %v", encs)
		}
		ev := encs[0]
		if ev["name"] != name || ev["requested"] != requested || ev["fallback"] != fallback || ev["hardware"] != hardware || ev["source"] != "screen" || ev["codec"] != codec || eventInt(ev, "width") != 1280 || eventInt(ev, "height") != 720 || eventInt(ev, "target") != 60 {
			t.Fatalf("encoder event = %v, want name=%s requested=%s codec=%s fallback=%v hardware=%v source=screen 1280x720@60", ev, name, requested, codec, fallback, hardware)
		}
		sents := eventsOf(events, "sent")
		if len(sents) == 0 {
			t.Fatalf("no sent events: %v", events)
		}
		for _, se := range sents {
			if se["name"] != name || se["source"] != "screen" || se["codec"] != codec {
				t.Fatalf("sent event metadata wrong: %v", se)
			}
			if fps := eventInt(se, "fps"); fps <= 0 || fps > 120 {
				t.Fatalf("sent fps %d not plausible: %v", fps, se)
			}
		}
		caps := eventsOf(events, "capture")
		if len(caps) == 0 {
			t.Fatalf("no capture events: %v", events)
		}
		for _, ce := range caps {
			if ce["name"] != name || ce["source"] != "screen" || ce["codec"] != codec || eventInt(ce, "target") != 60 {
				t.Fatalf("capture event metadata wrong: %v", ce)
			}
		}
		encs2 := eventsOf(events, "encode")
		if len(encs2) == 0 {
			t.Fatalf("no encode events: %v", events)
		}
		for _, ee := range encs2 {
			if ee["name"] != name || ee["source"] != "screen" || ee["codec"] != codec || eventInt(ee, "target") != 60 || eventInt(ee, "fps") <= 0 {
				t.Fatalf("encode event metadata wrong: %v", ee)
			}
		}
	}

	t.Run("explicit-x264-honored", func(t *testing.T) {
		events := startVideoLive(t, "x264", true, "screen")
		checkEncoder(t, events, "x264", "x264", "h264", false, false)
		if notes := noticeTexts(events); len(notes) != 0 {
			t.Fatalf("explicit x264 should not emit a fallback notice, got %v", notes)
		}
	})

	t.Run("explicit-nvenc-fallback-visible", func(t *testing.T) {
		events := startVideoLive(t, "nvenc", true, "screen")
		encs := eventsOf(events, "encoder")
		if len(encs) != 1 {
			t.Fatalf("want exactly one encoder event, got %v", encs)
		}
		if encs[0]["name"] == "nvenc" {
			t.Skip("NVENC is available on this machine; explicit fallback was not exercised")
		}
		// On the QA machine (AMD only) nvenc is unavailable, so the existing
		// nvenc -> x264 chain must be reported as a fallback plus a notice.
		checkEncoder(t, events, "x264", "nvenc", "h264", true, false)
		notes := noticeTexts(events)
		if len(notes) == 0 {
			t.Fatalf("explicit nvenc fallback must emit a notice, got events %v", events)
		}
		if !strings.Contains(notes[0], "NVIDIA NVENC") || !strings.Contains(notes[0], "x264") {
			t.Fatalf("fallback notice does not name requested and actual encoders: %q", notes[0])
		}
	})

	t.Run("server-without-h264-uses-vp8-with-notice", func(t *testing.T) {
		events := startVideoLive(t, "auto", false, "screen")
		checkEncoder(t, events, "vp8", "auto", "vp8", true, false)
		notes := noticeTexts(events)
		if len(notes) == 0 || !strings.Contains(notes[0], "服务器不支持 H.264") || !strings.Contains(notes[0], "VP8") {
			t.Fatalf("missing server-VP8 notice, got %v", notes)
		}
	})
}
