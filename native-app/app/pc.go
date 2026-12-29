package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/gorilla/websocket"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

var edition = "standard"
var clubMode = len(os.Args) > 1 && os.Args[1] == "--club"
var clubDir string
var clubRoom *Room
var clubPass, clubOwner string
var initialNames = [squadCount]string{"第一小队", "第二小队", "第三小队", "第四小队", "第五小队"}

type Pair struct {
	Host   string
	Cert   []byte
	Access string
	Owner  bool
}
type serverConfig struct {
	Host          string
	Cert, Key     []byte
	Invite, Owner string
}

func putFile(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".save-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	e := f.Close()
	if err != nil {
		return err
	}
	if e != nil {
		return e
	}
	return os.Rename(f.Name(), path)
}
func saveNames(names [squadCount]string) error {
	data, _ := json.Marshal(names)
	return putFile(filepath.Join(clubDir, "teams.json"), data)
}
func clubIdentity(ip string) (serverConfig, error) {
	var c serverConfig
	path := filepath.Join(clubDir, "private.json")
	data, e := os.ReadFile(path)
	if e == nil {
		if json.Unmarshal(data, &c) != nil || c.Host != ip+":17839" || len(c.Owner) < 32 || len(c.Invite) < 32 || c.Owner == c.Invite {
			return c, errors.New("invalid server profile or IP changed")
		}
		return c, nil
	}
	if !os.IsNotExist(e) {
		return c, e
	}
	key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		return c, e
	}
	now := time.Now()
	cert := &x509.Certificate{SerialNumber: big.NewInt(now.UnixNano()), IPAddresses: []net.IP{net.ParseIP(ip)}, NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(3, 0, 0), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	c.Host = ip + ":17839"
	c.Invite = token(24)
	c.Owner = token(32)
	c.Cert, e = x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	if e != nil {
		return c, e
	}
	c.Key, e = x509.MarshalECPrivateKey(key)
	if e != nil {
		return c, e
	}
	data, _ = json.Marshal(c)
	return c, putFile(path, data)
}
func startClub() {
	ip := os.Getenv("VOICE_IP")
	if net.ParseIP(ip).To4() == nil {
		panic("VOICE_IP must be IPv4")
	}
	clubDir = os.Getenv("STATE_DIRECTORY")
	if clubDir == "" {
		panic("missing STATE_DIRECTORY")
	}
	c, e := clubIdentity(ip)
	if e != nil {
		panic(e)
	}
	key, e := x509.ParseECPrivateKey(c.Key)
	if e != nil {
		panic(e)
	}
	clubPass = c.Invite
	clubOwner = c.Owner
	origin = "https://" + c.Host
	names := initialNames
	data, e := os.ReadFile(filepath.Join(clubDir, "teams.json"))
	if e == nil {
		if json.Unmarshal(data, &names) != nil {
			panic("invalid teams")
		}
	} else if !os.IsNotExist(e) {
		panic(e)
	}
	clubRoom = &Room{manager: token(24), names: names, title: "开黑小队", code: token(6), members: map[string]*User{}}
	rooms[clubRoom.code] = clubRoom
	setup()
	if e := startSFUStats(os.Getenv("VOICE_STATS_ADDR")); e != nil {
		panic(e)
	}
	bind := ":17839"
	if checkOnly {
		bind = "127.0.0.1:17839"
	}
	ln, e := tls.Listen("tcp4", bind, &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{{Certificate: [][]byte{c.Cert}, PrivateKey: key}}})
	if e != nil {
		panic(e)
	}
	for _, item := range []struct{ name, pass string }{{"team", c.Invite}, {"owner", c.Owner}} {
		b, _ := json.Marshal(Pair{c.Host, c.Cert, item.pass, item.name == "owner"})
		if e := putFile(filepath.Join(clubDir, item.name+".json"), b); e != nil {
			panic(e)
		}
	}
	go monitor()
	go usage()
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != c.Host || r.URL.Path != "/ws" {
			http.NotFound(w, r)
			return
		}
		auth := r.Header.Get("Authorization")
		if auth == "" {
			auth = "Bearer " + r.URL.Query().Get("access")
		}
		if auth != "Bearer "+clubPass && auth != "Bearer "+clubOwner {
			http.Error(w, "Forbidden", 403)
			return
		}
		serveWS(w, r)
	}), ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 30 * time.Second}
	if e := srv.Serve(ln); e != nil {
		panic(e)
	}
}

var pcUsers atomic.Int32
var pcHost string

func cloudDial(pair Pair) (*websocket.Conn, error) {
	d := websocket.Dialer{HandshakeTimeout: 7 * time.Second}
	url := "ws://127.0.0.1:17836/ws"
	h := http.Header{"Origin": {"http://127.0.0.1:17836"}}
	if pair.Host != "" {
		ip, port, e := net.SplitHostPort(pair.Host)
		if e != nil || port != "17839" || net.ParseIP(ip).To4() == nil || len(pair.Access) < 32 {
			return nil, errors.New("invalid profile")
		}
		cert, e := x509.ParseCertificate(pair.Cert)
		if e != nil {
			return nil, e
		}
		pool := x509.NewCertPool()
		pool.AddCert(cert)
		d.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS13, RootCAs: pool, ServerName: ip}
		url = "wss://" + pair.Host + "/ws"
		h.Set("Origin", "https://"+pair.Host)
		h.Set("Authorization", "Bearer "+pair.Access)
	}
	c, _, e := d.Dial(url, h)
	return c, e
}
func bridge(w http.ResponseWriter, r *http.Request) {
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == local }}
	c, e := upgrader.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	defer c.Close()
	pcUsers.Add(1)
	defer pcUsers.Add(-1)
	pair, ok := servers.selected(r.URL.Query().Get("server"))
	if !ok {
		c.WriteJSON(M{"t": "offline", "msg": "服务器记录已移除，请刷新或重新选择。"})
		return
	}
	upstream, e := cloudDial(pair)
	if e != nil {
		msg := "请先打开云端测试工具并登录，再回到这里。"
		if pair.Host != "" {
			msg = "连接未成功，请检查网络、客户端配置和服务器 TCP 17839。"
		}
		c.WriteJSON(M{"t": "offline", "msg": msg})
		return
	}
	defer upstream.Close()
	c.SetReadLimit(160000)
	upstream.SetReadLimit(256000)
	var ptt atomic.Bool
	var write sync.Mutex
	send := func(v M) error {
		write.Lock()
		defer write.Unlock()
		c.SetWriteDeadline(time.Now().Add(6 * time.Second))
		return c.WriteJSON(v)
	}
	done := make(chan struct{})
	defer close(done)
	go func() {
		defer c.Close()
		t := time.NewTicker(35 * time.Millisecond)
		defer t.Stop()
		down := false
		for {
			select {
			case <-done:
				return
			case <-t.C:
				next := ptt.Load() && rightCtrl()
				if down != next {
					down = next
					if send(M{"t": "key", "down": next}) != nil {
						return
					}
				}
			}
		}
	}()
	go func() {
		defer upstream.Close()
		for {
			var m M
			if c.ReadJSON(&m) != nil {
				return
			}
			switch m["t"] {
			case "state":
				ptt.Store(m["ptt"] == true)
				m["ptt"] = false
			case "leave":
				ptt.Store(false)
			case "lan":
				continue
			}
			upstream.SetWriteDeadline(time.Now().Add(7 * time.Second))
			if upstream.WriteJSON(m) != nil {
				return
			}
		}
	}()
	upstream.SetPongHandler(func(s string) error { return upstream.SetReadDeadline(time.Now().Add(42 * time.Second)) })
	upstream.SetPingHandler(func(s string) error {
		upstream.SetReadDeadline(time.Now().Add(42 * time.Second))
		return upstream.WriteControl(websocket.PongMessage, []byte(s), time.Now().Add(5*time.Second))
	})
	for {
		var msg M
		upstream.SetReadDeadline(time.Now().Add(42 * time.Second))
		if upstream.ReadJSON(&msg) != nil {
			return
		}
		if msg["t"] == "hello" {
			msg["pc"] = true
			msg["globalKey"] = native
			msg["lan"] = nil
			msg["club"] = pair.Host != ""
		}
		if send(msg) != nil {
			return
		}
	}
}
func startPC() {
	exe, e := os.Executable()
	if e != nil {
		problem("找不到程序目录")
		return
	}
	var pair Pair
	b, e := os.ReadFile(filepath.Join(filepath.Dir(exe), "SoundIsle.team"))
	if e == nil {
		if json.Unmarshal(b, &pair) != nil || pair.Host == "" || len(pair.Cert) == 0 {
			problem("SoundIsle.team 无效，请重新解压。")
			return
		}
	} else if !os.IsNotExist(e) {
		problem(e.Error())
		return
	}
	dir, e := os.UserCacheDir()
	if e != nil {
		problem("无法打开本机用户目录")
		return
	}
	id := serverID(pair)
	servers.init(pair, filepath.Join(dir, "SoundIsle", "servers", id+".bin"))
	// Keep separate app origins for each bundle, including owner and guest.
	sum := sha256.Sum256([]byte(id))
	port := 20000 + (int(sum[0])*256+int(sum[1]))%27000
	pcHost = fmt.Sprintf("127.0.0.1:%d", port)
	local = "http://" + pcHost
	ln, e := net.Listen("tcp4", pcHost)
	if e != nil {
		cl := http.Client{Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		res, err := cl.Get(local + "/pc/version")
		if err == nil {
			res.Body.Close()
			if res.Header.Get("X-SoundIsle") == id {
				openApp()
				return
			}
		}
		problem("本机客户端端口已占用，请关闭冲突程序再试。")
		return
	}
	if len(os.Args) == 1 {
		go openApp()
	} else {
		fmt.Println(local)
	}
	go func() {
		last := time.Now()
		for {
			time.Sleep(time.Second)
			if pcUsers.Load() > 0 {
				last = time.Now()
			}
			if time.Since(last) > 120*time.Second {
				os.Exit(0)
			}
		}
	}()
	serve(ln, pcHost)
}
