//go:build windows && soundnative

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/sys/windows"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"github.com/gorilla/websocket"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

var homeDir string
var eventMu sync.Mutex

func emit(v M)        { eventMu.Lock(); defer eventMu.Unlock(); json.NewEncoder(os.Stdout).Encode(v) }
func note(msg string) { emit(M{"t": "notice", "msg": msg}) }
func init()           { platformClient = runNative }

type op struct {
	T, Name, Text, ID, Encoder, Quality, File, Source, Kind string
	// rc.17 image relay chunk fields, one image chunk per stdin JSON line.
	Mid, Mime, Data                 string
	Ch, Volume, Gate, Input, Output int
	W, H, Seq, Total                int
	Value, Test, Sound, AGC, Muted  bool
}

// commandScanner reads one JSON command per stdin line. The default scanner
// limit is 64 KiB; an rc.17 image chunk line carries up to 44,000 base64
// characters plus the other fields, so the token limit is raised to 1 MiB
// (the protocol itself caps a line well below that).
func commandScanner(r io.Reader) *bufio.Scanner {
	s := bufio.NewScanner(r)
	s.Buffer(make([]byte, 64*1024), 1024*1024)
	return s
}

type feed struct {
	source *websocket.Conn
	msg    M
}
type internal struct{ fn func() }

// Remote playback gains are independent per member and per kind:
//
//	mic   - the member's microphone/voice playback (the legacy peerVolume map)
//	sound - the member's shared system-sound playback (soundVolume + soundMuted)
//
// Values are percentages clamped to 0..200 with a 100% default. The mixer
// applies them under volumeMu in audio_native_windows.go; the volume/mute
// control messages below update the same state under the write lock.
const (
	audioKindMic     = "mic"
	audioKindSound   = "sound"
	audioGainMin     = 0
	audioGainMax     = 200
	audioGainDefault = 100
)

// peerKind normalizes the kind of a volume/mute control message. Only an
// explicit "sound" selects shared-sound playback; anything else (including the
// legacy rc.14 {t:"volume",id,volume} message without a kind) is the member's
// microphone/voice gain, so old C# clients and tests keep their meaning.
func peerKind(kind string) string {
	if strings.EqualFold(kind, audioKindSound) {
		return audioKindSound
	}
	return audioKindMic
}

func clampPlaybackGain(v int) int { return max(audioGainMin, min(audioGainMax, v)) }

// volumeEvent and muteEvent build the confirmations emitted after a control
// message. Volume events keep the legacy {t,id,value} fields (rc.14 consumers
// ignore the extras) and add kind/volume/muted; mute events are new in rc.15.
// The reported volume is the remembered level; while muted the effective gain
// is 0. The C# UI only updates its dictionaries from these events, never posts
// back, so confirmations cannot loop.
func volumeEvent(id, kind string, volume int, muted bool) M {
	return M{"t": "volume", "id": id, "kind": kind, "volume": volume, "value": volume, "muted": muted}
}
func muteEvent(id, kind string, muted bool, volume int) M {
	return M{"t": "mute", "id": id, "kind": kind, "muted": muted, "volume": volume}
}

type nativeCall struct {
	c                                                  *websocket.Conn
	inbox                                              chan internal
	media                                              *link
	gen, ch                                            int
	joined, muted, sharing, h264, talking, hold, sound bool
	capture                                            string
	watching, quality, encoder                         string
	viewerCount                                        int
	stopMic, stopCast, stopMonitor                     context.CancelFunc
	sysSound                                           *systemSoundRun
	soundWarned                                        bool
	systemSoundOK                                      bool
	mutedSink                                          atomic.Bool
	mix                                                *audioMix
	gain, threshold, input, output                     atomic.Int32
	agc                                                atomic.Bool
	// Route retry generations. The settings-page retry button increments both;
	// each engine clears its fallback/backoff and retries its current selection
	// when its generation changes. Main loop only.
	inputRetry, outputRetry atomic.Int32
	volumeMu                sync.RWMutex
	peerVolume              map[string]int  // microphone/voice playback gain, 0..200 (kept name for rc.14 compat)
	micMuted                map[string]bool // optional per-member voice mute overlay (protocol kind:"mic"; no rc.15 UI)
	soundVolume             map[string]int  // shared-sound playback gain, 0..200
	soundMuted              map[string]bool // shared-sound mute overlay, independent of deaf and of the mic gain
	micEnabled              atomic.Bool
	// Capture health for the UI. micReady means the input session has actually
	// delivered a block since its last open; micWaiting means a failure episode
	// or a missing preferred device is keeping capture from running. Neither
	// flag set while the mic intent is on means the device is opening normally
	// (the UI shows "正在开启…", not the failure text). micEnabled is only ever
	// set while micReady is true. outputWaiting mirrors the output failure
	// episode. All three are optional controls fields for the UI.
	micReady, micWaiting, outputWaiting atomic.Bool
	// Last capture/output health actually published to the UI. Main-goroutine
	// only: state() refreshes this snapshot on every controls emit, and
	// runNative's tick compares the atomics against it. Keeping the snapshot
	// here (rather than in tick-local variables) means direct state() calls
	// from mic/monitor/move/cleanup cannot leave a stale edge cache that
	// suppresses the next genuinely changed controls event.
	publishedReady, publishedWaiting, publishedOutputWaiting bool
	// inputGen numbers mic/monitor sessions so a cancelled goroutine can never
	// clear the status of the session that replaced it. Main-goroutine only.
	inputGen int
	// inputHooks is set only by tests to substitute capture/DSP constructors.
	inputHooks *recordHooks
	test       bool
}

// peerVolumeLocked returns the remembered (clamped, default 100) gain for one
// peer/kind without applying its mute overlay. The caller must hold volumeMu.
func (n *nativeCall) peerVolumeLocked(id, kind string) int {
	volumes := n.peerVolume
	if kind == audioKindSound {
		volumes = n.soundVolume
	}
	if v, ok := volumes[id]; ok {
		return clampPlaybackGain(v)
	}
	return audioGainDefault
}

// peerMutedLocked reports whether the kind's mute overlay is set for one peer.
// The caller must hold volumeMu.
func (n *nativeCall) peerMutedLocked(id, kind string) bool {
	if kind == audioKindSound {
		return n.soundMuted[id]
	}
	return n.micMuted[id]
}

// peerGainLocked resolves the effective gain used by the mixer: the remembered
// volume, or 0 while the kind's mute overlay is set. Mute never overwrites the
// remembered volume, so clearing it restores the previous level. The caller
// must hold volumeMu (shared or exclusive).
func (n *nativeCall) peerGainLocked(id, kind string) int {
	if n.peerMutedLocked(id, kind) {
		return 0
	}
	return n.peerVolumeLocked(id, kind)
}

// clearPeerAudio forgets every per-peer playback gain and mute overlay. It runs
// when this client goes offline so a later session starts from 100% defaults;
// the mixer reads the same maps under volumeMu.
func (n *nativeCall) clearPeerAudio() {
	n.volumeMu.Lock()
	clear(n.peerVolume)
	clear(n.micMuted)
	clear(n.soundVolume)
	clear(n.soundMuted)
	n.volumeMu.Unlock()
}

// forgetPeerAudio drops one departed peer's gains and mute overlays when the
// server reports "left". Buffered frames are discarded separately by audioIn.
func (n *nativeCall) forgetPeerAudio(id string) {
	if id == "" {
		return
	}
	n.volumeMu.Lock()
	delete(n.peerVolume, id)
	delete(n.micMuted, id)
	delete(n.soundVolume, id)
	delete(n.soundMuted, id)
	n.volumeMu.Unlock()
}

func (n *nativeCall) post(f func()) { n.inbox <- internal{f} }
func (n *nativeCall) signal(v M) {
	if n.c != nil {
		n.c.SetWriteDeadline(time.Now().Add(6 * time.Second))
		if n.c.WriteJSON(v) != nil {
			n.c.Close()
		}
	}
}

// controlsEvent is the local UI state published after every control change.
// micReady/micWaiting/outputWaiting are optional additions: mic/monitor/active
// keep their original meaning so an older UI build ignores the new fields, and
// an older core without them keeps the old text in SoundIsle.cs.
func (n *nativeCall) controlsEvent() M {
	return n.controlsEventValues(n.micReady.Load(), n.micWaiting.Load(), n.outputWaiting.Load())
}

// controlsEventValues builds the event from one captured health sample. state()
// uses the same sample for the published snapshot, so the event and snapshot
// can never disagree if an atomic flips while the event is being emitted.
func (n *nativeCall) controlsEventValues(ready, waiting, outputWaiting bool) M {
	return M{"t": "controls", "mic": n.stopMic != nil, "active": n.micEnabled.Load(), "deaf": n.muted, "screen": n.sharing, "monitor": n.stopMonitor != nil, "watch": n.watching, "sound": n.sysSound != nil,
		"micReady": ready, "micWaiting": waiting, "outputWaiting": outputWaiting}
}
func (n *nativeCall) state() {
	ready, waiting, outWaiting := n.micReady.Load(), n.micWaiting.Load(), n.outputWaiting.Load()
	n.publishedReady = ready
	n.publishedWaiting = waiting
	n.publishedOutputWaiting = outWaiting
	if n.joined {
		n.signal(M{"t": "state", "screen": n.sharing, "sound": n.sysSound != nil, "mic": n.micEnabled.Load(), "deaf": n.muted})
	}
	emit(n.controlsEventValues(ready, waiting, outWaiting))
}

// healthChanged reports whether the capture/output health differs from the
// last published controls event. The caller publishes via state(), which also
// refreshes the snapshot.
func (n *nativeCall) healthChanged() bool {
	return n.micReady.Load() != n.publishedReady ||
		n.micWaiting.Load() != n.publishedWaiting ||
		n.outputWaiting.Load() != n.publishedOutputWaiting
}
func (n *nativeCall) stopPreview() {
	if n.stopMonitor != nil {
		n.stopMonitor()
		n.stopMonitor = nil
	}
	n.micReady.Store(false)
	n.micWaiting.Store(false)
}
func (n *nativeCall) micOff() {
	if n.stopMic != nil {
		n.stopMic()
		n.stopMic = nil
	}
	n.micEnabled.Store(false)
	n.micReady.Store(false)
	n.micWaiting.Store(false)
}
func (n *nativeCall) stopVideo() {
	if n.stopCast != nil {
		n.stopCast()
		n.stopCast = nil
	}
}
func (n *nativeCall) shareOff() {
	n.stopVideo()
	n.sharing = false
	n.viewerCount = 0
	n.stopSystemSound()
}
func (n *nativeCall) detach() {
	n.stopPreview()
	n.micOff()
	n.shareOff()
	n.sound = false
	n.soundWarned = false
	n.capture = "screen"
	n.watching = ""
	if n.media != nil {
		n.media.close()
		n.media = nil
	}
}
func (n *nativeCall) bye() {
	n.detach()
	// Per-peer playback gains/mutes are session state: clear them offline so a
	// rejoin starts from the 100%/unmuted defaults (C# clears its maps too).
	n.clearPeerAudio()
	n.joined = false
	if n.c != nil {
		n.c.Close()
		n.c = nil
	}
	n.state()
	emit(M{"t": "offline"})
}
func (n *nativeCall) connect(f op) {
	n.stopPreview()
	n.state()
	p, ok := servers.selected(f.ID)
	if !ok || p.Host == "" {
		n.bye()
		note("请先导入小队配置")
		return
	}
	c, e := cloudDial(p)
	if e != nil {
		n.bye()
		note("连接失败，请核对服务器与配对文件")
		return
	}
	n.c = c
	c.SetReadLimit(1024 * 1024)
	n.ch = f.Ch
	c.SetPingHandler(func(v string) error {
		c.SetReadDeadline(time.Now().Add(48 * time.Second))
		return c.WriteControl(websocket.PongMessage, []byte(v), time.Now().Add(4*time.Second))
	})
	go func() {
		for {
			c.SetReadDeadline(time.Now().Add(48 * time.Second))
			var m M
			if e := c.ReadJSON(&m); e != nil {
				n.post(func() {
					if n.c == c {
						n.bye()
						note("连接中断，请重新加入")
					}
				})
				return
			}
			n.post(func() {
				if n.c == c {
					n.receive(m, f)
				}
			})
		}
	}()
}
func (n *nativeCall) begin() {
	n.gen++
	l, e := newLink(n, n.gen, n.h264 && n.encoder != "vp8")
	if e != nil {
		n.bye()
		note("创建媒体连接失败")
		return
	}
	n.media = l
	n.signal(M{"t": "start", "gen": n.gen, "ch": n.ch})
	emit(M{"t": "transport", "codec": l.codec, "ch": n.ch})
	go func() {
		offer, e := l.up.CreateOffer(nil)
		if e == nil {
			e = localDesc(l.up, offer)
		}
		n.post(func() {
			if l != n.media {
				return
			}
			if e != nil {
				n.bye()
				note("无法创建音视频通道")
				return
			}
			n.signal(M{"t": "offer", "gen": l.gen, "side": "up", "sdp": l.up.LocalDescription()})
		})
	}()
}
func localDesc(pc *webrtc.PeerConnection, d webrtc.SessionDescription) error {
	ready := webrtc.GatheringCompletePromise(pc)
	if e := pc.SetLocalDescription(d); e != nil {
		return e
	}
	select {
	case <-ready:
	case <-time.After(2400 * time.Millisecond):
	}
	return nil
}
func (n *nativeCall) receive(m M, f op) {
	t, _ := m["t"].(string)
	switch t {
	case "hello":
		n.h264, _ = m["h264"].(bool)
		emit(M{"t": "hello", "id": m["id"], "h264": n.h264})
		n.signal(M{"t": "join", "name": clean(f.Name, 14), "ch": f.Ch})
	case "joined":
		n.joined = true
		emit(M{"t": "joined", "title": m["title"], "owner": m["manager"] == "owner", "members": m["members"], "names": m["names"]})
		n.begin()
		n.state()
	case "answer", "offer":
		l := n.media
		if l == nil || m["gen"] != float64(l.gen) {
			return
		}
		var d webrtc.SessionDescription
		b, _ := json.Marshal(m["sdp"])
		if json.Unmarshal(b, &d) != nil {
			return
		}
		var e error
		if t == "answer" {
			e = l.up.SetRemoteDescription(d)
		} else {
			e = l.down.SetRemoteDescription(d)
			if e == nil {
				var a webrtc.SessionDescription
				a, e = l.down.CreateAnswer(nil)
				if e == nil {
					e = localDesc(l.down, a)
				}
				if e == nil {
					n.signal(M{"t": "answer", "gen": l.gen, "side": "down", "sdp": l.down.LocalDescription()})
				}
			}
		}
		if e != nil {
			n.bye()
			note("媒体协商失败，请改用 VP8 重新进入")
		}
	case "usage":
		if !n.sharing || n.media == nil {
			return
		}
		count, _ := m["viewers"].(float64)
		n.viewerCount = int(count)
		if count < 1 {
			n.stopVideo()
			n.stopSystemSound()
		} else {
			if n.stopCast == nil {
				n.startVideo()
			}
			n.startSystemSound()
		}
		emit(m)
	case "error":
		note(fmt.Sprint(m["msg"]))
		if !n.joined {
			n.bye()
		}
	case "left", "state", "peer", "squads", "chat":
		if t == "left" {
			if id, ok := m["id"].(string); ok {
				n.forgetPeerAudio(id)
			}
		}
		if n.watching != "" {
			if t == "left" && m["id"] == n.watching {
				n.watch("")
			}
			if v, ok := m["info"].(map[string]any); ok && v["id"] == n.watching && (v["ch"] != float64(n.ch) || v["screen"] != true) {
				n.watch("")
			}
		}
		emit(m)
	case "img":
		// rc.17: image chunks are opaque to the bridge. Forward the server
		// payload (t, src, mid, mime, w, h, seq, total, data) to the C# UI,
		// which owns validation and reassembly; the bridge keeps no state.
		emit(m)
	case "fail":
		n.bye()
		note("服务器无法建立媒体通道，请重试")
	}
}
func (n *nativeCall) watch(id string) {
	if n.media == nil {
		return
	}
	n.watching = id
	n.media.setWatch(id)
	n.signal(M{"t": "watch", "text": id})
	n.state()
}
func (n *nativeCall) handle(f op) {
	switch f.T {
	case "list", "select", "add", "remove", "renameServer":
		if n.joined || n.c != nil {
			note("请先退出通话再管理服务器")
			return
		}
		if f.T != "list" {
			r := modification{Op: f.T, Name: f.Name, ID: f.ID}
			if f.T == "renameServer" {
				r.Op = "rename"
			}
			if f.T == "add" {
				p, e := readPair(f.File)
				if e != nil {
					note("配置文件无效，请选择有效的 .team 文件")
					return
				}
				r.Profile = p
			}
			if e := servers.modify(r); e != nil {
				note(e.Error())
				return
			}
		}
		v := servers.view()
		v["t"] = "servers"
		emit(v)
	case "settings":
		// Microphone pre-gain is 0–400% (default 100%, matching the web beta and
		// the C# slider); member playback volume stays 0–200 below.
		n.gain.Store(int32(max(0, min(400, f.Volume))))
		n.threshold.Store(int32(max(-65, min(0, f.Gate))))
		n.input.Store(int32(f.Input))
		n.output.Store(int32(f.Output))
		n.hold = f.Value
		// Experimental, default-off SpeexDSP AGC. The record loop applies a
		// change to the live microphone on its next tick.
		n.agc.Store(f.AGC)
	case "retryRoute":
		// The settings-page "重试设备" button asks both engines to forget any
		// fallback/backoff and try the current selection again on their next tick.
		n.inputRetry.Add(1)
		n.outputRetry.Add(1)
		// Give immediate feedback even when the output is idle or the mic is off;
		// the engines replace this with the active-route/failure notice when they
		// actually retry.
		note(noticeRetryRequested)
	case "join":
		if n.c != nil || f.Ch < 0 || f.Ch >= 5 {
			return
		}
		n.encoder = normalizeEncoderRequest(f.Encoder)
		n.quality = f.Quality
		n.connect(f)
	case "leave":
		n.bye()
	case "volume":
		// v1: {t:"volume",id,volume}                   -> microphone/voice gain
		// v2: {t:"volume",id,kind:"mic"|"sound",volume} -> independent gain
		if f.ID == "" {
			return
		}
		kind := peerKind(f.Kind)
		v := clampPlaybackGain(f.Volume)
		n.volumeMu.Lock()
		if kind == audioKindSound {
			if n.soundVolume == nil {
				n.soundVolume = map[string]int{}
			}
			n.soundVolume[f.ID] = v
		} else {
			if n.peerVolume == nil {
				n.peerVolume = map[string]int{}
			}
			n.peerVolume[f.ID] = v
		}
		muted := n.peerMutedLocked(f.ID, kind)
		n.volumeMu.Unlock()
		emit(volumeEvent(f.ID, kind, v, muted))
	case "mute":
		// {t:"mute",id,kind:"mic"|"sound",muted:true|false}. Mute is an overlay:
		// the remembered volume is kept and restored once muted becomes false.
		if f.ID == "" {
			return
		}
		kind := peerKind(f.Kind)
		n.volumeMu.Lock()
		if kind == audioKindSound {
			if n.soundMuted == nil {
				n.soundMuted = map[string]bool{}
			}
			if f.Muted {
				n.soundMuted[f.ID] = true
			} else {
				delete(n.soundMuted, f.ID)
			}
		} else {
			if n.micMuted == nil {
				n.micMuted = map[string]bool{}
			}
			if f.Muted {
				n.micMuted[f.ID] = true
			} else {
				delete(n.micMuted, f.ID)
			}
		}
		muted := n.peerMutedLocked(f.ID, kind)
		volume := n.peerVolumeLocked(f.ID, kind)
		n.volumeMu.Unlock()
		emit(muteEvent(f.ID, kind, muted, volume))
	case "deaf":
		n.muted = !n.muted
		n.mutedSink.Store(n.muted)
		n.state()
	case "monitor":
		if n.stopMonitor != nil {
			n.stopPreview()
		} else if n.stopMic == nil {
			n.startInput(true)
		}
		n.state()
	case "mic":
		if n.media == nil {
			return
		}
		n.stopPreview()
		if n.stopMic != nil {
			n.micOff()
		} else {
			n.startInput(false)
		}
		n.state()
	case "move":
		if n.joined && f.Ch != n.ch && f.Ch >= 0 && f.Ch < 5 {
			back := n.stopMic != nil
			n.detach()
			n.ch = f.Ch
			n.begin()
			if back && n.media != nil {
				n.startInput(false)
			}
			n.state()
		}
	case "rename", "chat":
		if n.joined {
			n.signal(M{"t": f.T, "ch": f.Ch, "text": f.Text})
		}
	case "img":
		// rc.17: relay one pre-encoded image chunk to the joined room. The main
		// loop is the only writer here, so this cannot interleave with state or
		// chat writes. Chunks posted before join or after leave are dropped; the
		// server validates the protocol limits and silently ignores bad chunks.
		if n.joined && n.c != nil {
			n.signal(M{"t": "img", "mid": f.Mid, "mime": f.Mime, "w": f.W, "h": f.H, "seq": f.Seq, "total": f.Total, "data": f.Data})
		}
	case "watch":
		n.watch(f.ID)
	case "share":
		if n.media == nil {
			return
		}
		if n.sharing {
			n.shareOff()
		} else {
			n.quality = f.Quality
			n.capture = captureSource(f.Source)
			n.sound = f.Sound && n.systemSoundOK
			n.soundWarned = false
			if f.Sound && !n.systemSoundOK {
				note("当前系统不支持无回声系统声音，画面共享继续。")
			}
			n.sharing = true
		}
		n.state()
	case "quality":
		n.quality = f.Quality
		if n.sharing {
			n.stopVideo()
			if n.viewerCount > 0 {
				n.startVideo()
			}
		}
	}
}
func readPair(path string) (Pair, error) {
	var p Pair
	if !strings.EqualFold(filepath.Ext(path), ".team") {
		return p, errors.New("extension")
	}
	stat, e := os.Stat(path)
	if e != nil || stat.Size() > 16384 {
		return p, errors.New("profile")
	}
	b, e := os.ReadFile(path)
	if e != nil || json.Unmarshal(b, &p) != nil {
		return p, errors.New("profile")
	}
	return p, validateProfile(p)
}
func runNative() {
	// Kernel closes the job handle when the core exits, including on crashes.
	job, err := windows.CreateJobObject(nil, nil)
	if err == nil {
		var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
		info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
		_, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)))
		if err == nil {
			err = windows.AssignProcessToJobObject(job, windows.CurrentProcess())
		}
	}
	if err != nil {
		note("无法管理采集进程，请直接从解压目录运行")
		return
	}

	exe, _ := os.Executable()
	homeDir = filepath.Dir(exe)
	if len(os.Args) > 1 && os.Args[1] == "--codec-test" {
		if !localCodecTest() {
			os.Exit(1)
		}
		return
	}
	root, _ := os.UserCacheDir()
	p, _ := readPair(filepath.Join(homeDir, "SoundIsle.team"))
	servers.init(p, filepath.Join(root, "SoundIsle", "servers", serverID(p)+".bin"))
	n := &nativeCall{inbox: make(chan internal, 128)}
	n.gain.Store(100)
	n.input.Store(-1)
	n.output.Store(-1)
	n.threshold.Store(-48)
	n.test = len(os.Args) > 1 && os.Args[1] == "--simulate"
	n.peerVolume = map[string]int{}
	n.micMuted = map[string]bool{}
	n.soundVolume = map[string]int{}
	n.soundMuted = map[string]bool{}
	n.mix = newAudioMix(n)
	defer n.bye()
	n.systemSoundOK = systemAudioSupport()
	emit(M{"t": "capabilities", "systemSound": n.systemSoundOK})
	devices := currentDeviceSnapshot()
	emit(devices.event())
	lastDeviceList := time.Now()
	commands := make(chan op, 12)
	go func() {
		defer close(commands)
		s := commandScanner(os.Stdin)
		for s.Scan() {
			var f op
			if json.Unmarshal(s.Bytes(), &f) == nil {
				commands <- f
			}
		}
	}()
	tick := time.NewTicker(35 * time.Millisecond)
	defer tick.Stop()
	// Controls are emitted only on an actual transition so the 35 ms tick stays
	// silent while steady. The last-published health snapshot lives on
	// nativeCall and is refreshed by every state() call, including direct ones
	// from mic/monitor/move handlers.
	for {
		select {
		case cmd, ok := <-commands:
			if !ok {
				return
			}
			n.handle(cmd)
		case evt := <-n.inbox:
			evt.fn()
		case <-tick.C:
			changed := false
			if n.stopMic != nil {
				// The user's PTT/hold intent is preserved, but the mic is only
				// reported/sent as live while capture is actually ready.
				on := micTransmitOn(n.hold, rightCtrl(), n.micReady.Load())
				if on != n.micEnabled.Swap(on) {
					changed = true
				}
			}
			if n.healthChanged() {
				changed = true
			}
			if changed {
				n.state()
			}
			// Refresh the settings-page device lists on hotplug. This is separate
			// from route recovery (which polls every 500 ms): the list is only
			// presentation, and a refresh is emitted only when names or stable
			// endpoint keys actually change.
			if time.Since(lastDeviceList) >= audioDeviceListRefreshInterval {
				lastDeviceList = time.Now()
				if current := currentDeviceSnapshot(); !devices.same(current) {
					devices = current
					emit(devices.event())
				}
			}
		}
	}
}

type link struct {
	ctx               context.Context
	cancel            context.CancelFunc
	n                 *nativeCall
	gen               int
	up, down          *webrtc.PeerConnection
	mic, sound, video *webrtc.TrackLocalStaticSample
	codec             string
	lock              sync.Mutex
	watchID           string
	watchCtx          context.Context
	watchCancel       context.CancelFunc
}

func (l *link) close() { l.cancel(); l.setWatch(""); l.up.Close(); l.down.Close() }
func (l *link) setWatch(id string) {
	l.lock.Lock()
	defer l.lock.Unlock()
	if l.watchCancel != nil {
		l.watchCancel()
	}
	l.watchID = id
	l.watchCtx, l.watchCancel = context.WithCancel(l.ctx)
}
func newLink(n *nativeCall, g int, h bool) (*link, error) {
	l := &link{n: n, gen: g, codec: webrtc.MimeTypeVP8}
	if h {
		l.codec = webrtc.MimeTypeH264
	}
	l.ctx, l.cancel = context.WithCancel(context.Background())
	var e error
	var se webrtc.SettingEngine
	if n.test {
		se.SetIncludeLoopbackCandidate(true)
	}
	engine := webrtc.NewAPI(webrtc.WithSettingEngine(se))
	l.up, e = engine.NewPeerConnection(webrtc.Configuration{})
	if e != nil {
		l.cancel()
		return nil, e
	}
	l.down, e = engine.NewPeerConnection(webrtc.Configuration{})
	if e != nil {
		l.cancel()
		l.up.Close()
		return nil, e
	}
	l.up.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		n.post(func() {
			if n.media != l {
				return
			}
			emit(M{"t": "connection", "status": s.String()})
			if s == webrtc.PeerConnectionStateFailed {
				n.bye()
				note("媒体连接失败，请检查 UDP 17838")
			}
		})
	})
	l.down.OnTrack(func(t *webrtc.TrackRemote, r *webrtc.RTPReceiver) { go l.onTrack(t) })
	for _, k := range []string{"mic", "screen", "sound"} {
		codec := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}
		if k == "screen" {
			codec = webrtc.RTPCodecCapability{MimeType: l.codec, ClockRate: 90000}
			if h {
				codec.SDPFmtpLine = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"
			}
		}
		track, err := webrtc.NewTrackLocalStaticSample(codec, k, "voice")
		if err != nil {
			l.close()
			return nil, err
		}
		if k == "screen" {
			l.video = track
		} else if k == "mic" {
			l.mic = track
		} else if k == "sound" {
			l.sound = track
		}
		tr, err := l.up.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
		if err != nil {
			l.close()
			return nil, err
		}
		if k == "screen" {
			pt := webrtc.PayloadType(96)
			if h {
				pt = 106
			}
			codec.RTCPFeedback = []webrtc.RTCPFeedback{{Type: "nack"}, {Type: "nack", Parameter: "pli"}}
			if err := tr.SetCodecPreferences([]webrtc.RTPCodecParameters{{RTPCodecCapability: codec, PayloadType: pt}}); err != nil {
				l.close()
				return nil, err
			}
		}
		go func(s *webrtc.RTPSender) {
			for {
				if _, _, e := s.ReadRTCP(); e != nil {
					return
				}
			}
		}(tr.Sender())
	}
	return l, nil
}
func (l *link) onTrack(t *webrtc.TrackRemote) {
	id, kind, _ := strings.Cut(t.StreamID(), "-")
	if kind == "mic" || kind == "sound" {
		l.audioIn(t, id, kind)
		return
	}
	if kind != "screen" {
		return
	}
	l.lock.Lock()
	ctx, ok := l.watchCtx, id == l.watchID
	l.lock.Unlock()
	if !ok || ctx == nil {
		return
	}
	l.down.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: uint32(t.SSRC())}})
	l.receiveVideo(ctx, t, id)
}
func sample(tr *webrtc.TrackLocalStaticSample, b []byte, d time.Duration) error {
	return tr.WriteSample(media.Sample{Data: b, Duration: d})
}
