package main

import (
	"bufio"
	"bytes"
	"fmt"
	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const addr = "127.0.0.1:17836"
const home = "http://" + addr
const cloud = "8.138.206.208"

type M = map[string]any
type event struct {
	T, Code, Msg string
	Names        []string
	SDP          webrtc.SessionDescription
}

func must(e error) {
	if e != nil {
		panic(e)
	}
}
func read(c *websocket.Conn, kind string) event {
	c.SetReadDeadline(time.Now().Add(12 * time.Second))
	for {
		var msg event
		must(c.ReadJSON(&msg))
		if msg.T == kind {
			return msg
		}
		if msg.T == "error" || msg.T == "fail" {
			panic("服务器返回错误 " + msg.Msg)
		}
	}
}
func dial() *websocket.Conn {
	d := websocket.Dialer{HandshakeTimeout: 6 * time.Second}
	c, _, e := d.Dial("ws://"+addr+"/ws", http.Header{"Origin": {home}})
	must(e)
	return c
}
func desc(pc *webrtc.PeerConnection, offer bool) *webrtc.SessionDescription {
	var d webrtc.SessionDescription
	var e error
	if offer {
		d, e = pc.CreateOffer(nil)
	} else {
		d, e = pc.CreateAnswer(nil)
	}
	must(e)
	ready := webrtc.GatheringCompletePromise(pc)
	must(pc.SetLocalDescription(d))
	select {
	case <-ready:
	case <-time.After(6 * time.Second):
		panic("本机媒体连接准备超时")
	}
	return pc.LocalDescription()
}
func streamTest() (err error) {
	defer func() {
		if e := recover(); e != nil {
			err = fmt.Errorf("%v", e)
		}
	}()
	a := dial()
	defer a.Close()
	read(a, "hello")
	b := dial()
	defer b.Close()
	read(b, "hello")
	must(a.WriteJSON(M{"t": "create", "name": "声岛测试甲", "title": "连接测试"}))
	room := read(a, "joined")
	if len(room.Names) != 5 || room.Code == "" {
		return fmt.Errorf("请使用五小队版服务器")
	}
	must(b.WriteJSON(M{"t": "join", "name": "声岛测试乙", "code": room.Code}))
	read(b, "joined")
	fmt.Println("  ✓  两个测试成员已进入同一房间，5 个小队正常")
	must(a.WriteJSON(M{"t": "start", "gen": 1}))
	must(b.WriteJSON(M{"t": "start", "gen": 1}))
	pub, e := webrtc.NewPeerConnection(webrtc.Configuration{})
	must(e)
	defer pub.Close()
	sub, e := webrtc.NewPeerConnection(webrtc.Configuration{})
	must(e)
	defer sub.Close()
	samples := make(chan struct{}, 64)
	sub.OnTrack(func(t *webrtc.TrackRemote, r *webrtc.RTPReceiver) {
		for {
			pkt, _, e := t.ReadRTP()
			if e != nil {
				return
			}
			if bytes.Equal(pkt.Payload, []byte{0xf8, 0xff, 0xfe}) {
				select {
				case samples <- struct{}{}:
				default:
				}
			}
		}
	})
	tr, e := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "mic", "voice")
	must(e)
	_, e = pub.AddTrack(tr)
	must(e)
	for _, k := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeVideo, webrtc.RTPCodecTypeAudio} {
		_, e = pub.AddTransceiverFromKind(k, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
		must(e)
	}
	must(a.WriteJSON(M{"t": "offer", "gen": 1, "side": "up", "sdp": desc(pub, true)}))
	must(pub.SetRemoteDescription(read(a, "answer").SDP))
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		tick := time.NewTicker(20 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				tr.WriteSample(media.Sample{Data: []byte{0xf8, 0xff, 0xfe}, Duration: 20 * time.Millisecond})
			}
		}
	}()
	must(sub.SetRemoteDescription(read(b, "offer").SDP))
	must(b.WriteJSON(M{"t": "answer", "gen": 1, "side": "down", "sdp": desc(sub, false)}))
	deadline := time.After(12 * time.Second)
	for i := 0; i < 40; i++ {
		select {
		case <-deadline:
			return fmt.Errorf("未收到足够的音频数据包")
		case <-samples:
		}
	}
	fmt.Println("  ✓  40 个静音测试包已通过 WebRTC 从甲转发到乙")
	return nil
}
func ready() bool {
	client := http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
	r, e := client.Get(home + "/")
	if e != nil {
		return false
	}
	defer r.Body.Close()
	p, _ := io.ReadAll(io.LimitReader(r.Body, 2048))
	return r.StatusCode == 200 && bytes.Contains(p, []byte("SoundIsle"))
}
func run() {
	l, e := net.Listen("tcp4", addr)
	if e != nil {
		fmt.Println("本机端口 17836 正在使用。请关掉声岛本地版及其他测试窗口，等待 40 秒后重试。")
		return
	}
	l.Close()
	fmt.Println("声岛 · 广州云端通话测试     " + cloud)
	fmt.Println("请确认这是你的实例公网 IP，且服务器正在运行 ./soundisle --serve。")
	fmt.Println("首次连接，请在 Workbench 另开终端运行以下命令核对主机指纹。")
	fmt.Println("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub")
	fmt.Println("仅在 SHA256 指纹与 SSH 显示一致时输入 yes。系统提示 password 时输入服务器密码，输入不回显。")
	fmt.Println("此工具通过 Windows OpenSSH 建立本机转发，不在远端执行命令。")
	fmt.Println("核对服务器地址后按回车启动 SSH，取消请直接关窗。此处不要输入密码。")
	if _, err := bufio.NewReader(os.Stdin).ReadString(10); err != nil {
		return
	}
	fmt.Println()
	ssh := filepath.Join(os.Getenv("SystemRoot"), "System32", "OpenSSH", "ssh.exe")
	cmd := exec.Command(ssh, "-N", "-T", "-o", "HostKeyAlgorithms=ssh-ed25519", "-o", "StrictHostKeyChecking=ask", "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=25", "-o", "ServerAliveCountMax=3", "-o", "ForwardAgent=no", "-L", addr+":"+addr, "root@"+cloud)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if e = cmd.Start(); e != nil {
		fmt.Println("未能启动 Windows OpenSSH 客户端", e)
		return
	}
	defer cmd.Process.Kill()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	for {
		select {
		case <-done:
			fmt.Println("SSH 连接已结束。请检查登录提示、账号与服务器状态。")
			return
		case <-time.After(750 * time.Millisecond):
			c, err := net.DialTimeout("tcp4", addr, 350*time.Millisecond)
			if err != nil {
				continue
			}
			c.Close()
			if !ready() {
				fmt.Println("未读到声岛网页。请确认 Workbench 中的服务仍在运行，再重试。")
				return
			}
		}
		break
	}
	fmt.Println("  ✓  已通过临时连接打开云端服务")
	fmt.Println("正在检测语音转发，不使用真实麦克风或屏幕…")
	if e := streamTest(); e != nil {
		fmt.Println("语音检查未完成", e)
		fmt.Println("请检查 UDP 17838 和服务启动时设置的 VOICE_IP。")
	} else {
		fmt.Println("云端语音转发测试通过。仍需手动验证麦克风和屏幕共享。")
	}
	fmt.Println("测试地址 " + home + "  请保持此窗口开启，结束时关闭窗口。")
	fmt.Println("页面显示本机就绪是正常的。不要向其他人分享 SSH 登录信息或本机链接。")
	for _, candidate := range []string{os.Getenv("ProgramFiles") + "/Google/Chrome/Application/chrome.exe", os.Getenv("ProgramFiles(x86)") + "/Microsoft/Edge/Application/msedge.exe"} {
		if _, e := os.Stat(candidate); e == nil && exec.Command(candidate, "--app="+home).Start() == nil {
			break
		}
	}
	<-done
}
func main() {
	if len(os.Args) == 2 && strings.EqualFold(os.Args[1], "--local-test") {
		if !ready() {
			fmt.Println("本机未启动")
			os.Exit(1)
		}
		if e := streamTest(); e != nil {
			fmt.Println(e)
			os.Exit(1)
		}
		return
	}
	run()
	fmt.Println("按回车退出。")
	bufio.NewReader(os.Stdin).ReadString('\n')
}
