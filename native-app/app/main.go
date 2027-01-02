package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"

	"encoding/base64"
	"encoding/json"
	"fmt"
	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
	"golang.org/x/crypto/acme/autocert"
	"io/fs"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type M = map[string]any

var (
	origin     = strings.TrimRight(os.Getenv("VOICE_ORIGIN"), "/")
	pin        = os.Getenv("VOICE_PIN")
	ice        = json.RawMessage("[]")
	local      = "http://127.0.0.1:17836"
	api        *webrtc.API
	mu         sync.Mutex
	users      = map[*User]bool{}
	rooms      = map[string]*Room{}
	lan        M
	seen       bool
	last       = time.Now()
	serverMode = runsAsServer(origin, os.Args)
)

func runsAsServer(url string, args []string) bool {
	return url != "" || len(args) > 1 && (args[1] == "--serve" || args[1] == "--club")
}

func token(n int) string { b := make([]byte, n); rand.Read(b); return fmt.Sprintf("%X", b) }
func clean(s string, n int) string {
	a := []rune(strings.TrimSpace(s))
	if len(a) > n {
		a = a[:n]
	}
	return string(a)
}

const squadCount = 5

type Room struct {
	names       [squadCount]string
	manager     string
	title, code string
	members     map[string]*User
	empty       time.Time
}
type Person struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Avatar int    `json:"avatar"`
	Ch     int    `json:"ch"`
	Mic    bool   `json:"mic"`

	Screen bool `json:"screen"`
	Sound  bool `json:"sound"`
	Deaf   bool `json:"deaf"`
}
type Message struct {
	Person
	T, Title, Code, Pin, Text, Side, Manager string
	Ptt                                      bool
	SDP                                      webrtc.SessionDescription
	Candidate                                webrtc.ICECandidateInit
	Gen                                      int
	// rc.17 stateless image relay (protocol v1). The JSON tags are explicit:
	// "mid" must stay distinct from the embedded Person.ID ("id") and the
	// relayed field names are part of the cross-language protocol. Older
	// servers decode none of these and ignore t:"img"; older clients ignore
	// the relayed message type.
	Mid   string `json:"mid"`
	Mime  string `json:"mime"`
	W     int    `json:"w"`
	H     int    `json:"h"`
	Seq   int    `json:"seq"`
	Total int    `json:"total"`
	Data  string `json:"data"`
}
type User struct {
	Person
	admin               bool
	room                *Room
	desk, ptt, down     bool
	watch               string
	uploaded, forwarded atomic.Uint64
	lastUpload          uint64
	media               *Media
	q                   chan any
	done                chan struct{}
	conn                *websocket.Conn
}

func (u *User) send(m M) {
	select {
	case u.q <- m:
	default:
		u.conn.Close()
	}
}
func (u *User) err(s string) { u.send(M{"t": "error", "msg": s}) }
func (u *User) notify(m M) {
	for _, p := range u.room.members {
		if p != u {
			p.send(m)
		}
	}
}
func (u *User) leave() {
	if u.room == nil {
		return
	}
	u.ptt = false
	u.watch = ""
	delete(u.room.members, u.ID)
	u.notify(M{"t": "left", "id": u.ID})
	u.room.empty = time.Now()
	u.stop()
	u.room = nil
}

// rc.17 image relay limits (protocol v1). A sender splits one image into at
// most imgChunksMax chunks of at most imgRawMax raw bytes (2 MiB in total),
// each carried as standard base64 of at most imgBase64Max characters. The
// server validates each chunk on its own and forwards it once; it keeps no
// per-image or per-user state, assembles nothing, stores nothing on disk and
// sends no history.
const (
	imgMidMin    = 8
	imgMidMax    = 40
	imgDimMax    = 4096
	imgChunksMax = 64
	imgRawMax    = 32768
	imgBase64Max = 44000
)

func validImageMid(mid string) bool {
	if len(mid) < imgMidMin || len(mid) > imgMidMax {
		return false
	}
	for i := 0; i < len(mid); i++ {
		c := mid[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

// imageRelay validates one client image chunk and builds the message to relay
// to the other room members. It is deliberately pure: the same rules apply to
// every chunk independently, so chunks may arrive interleaved from several
// senders and an abandoned image simply stops. Invalid input returns ok=false
// and the caller silently ignores it (no error reply, no close, no broadcast).
// The sender id is always taken from the authenticated connection, never from
// the client payload.
func imageRelay(src string, m Message) (M, bool) {
	if src == "" || !validImageMid(m.Mid) || (m.Mime != "image/jpeg" && m.Mime != "image/png") {
		return nil, false
	}
	if m.W < 1 || m.W > imgDimMax || m.H < 1 || m.H > imgDimMax {
		return nil, false
	}
	if m.Total < 1 || m.Total > imgChunksMax || m.Seq < 0 || m.Seq >= m.Total {
		return nil, false
	}
	if m.Data == "" || len(m.Data) > imgBase64Max {
		return nil, false
	}
	b, e := base64.StdEncoding.DecodeString(m.Data)
	if e != nil || len(b) == 0 || len(b) > imgRawMax {
		return nil, false
	}
	return M{"t": "img", "src": src, "mid": m.Mid, "mime": m.Mime, "w": m.W, "h": m.H, "seq": m.Seq, "total": m.Total, "data": m.Data}, true
}

func (u *User) handle(m Message) {
	mu.Lock()
	defer mu.Unlock()
	switch m.T {
	case "lan":
		if u.desk {
			if lan == nil {
				lan = enableLAN()
			}
			if lan == nil {
				u.err("未找到局域网地址，或端口被占用。")
			} else {
				u.send(lan)
			}
		}
	case "leave":
		u.leave()
	case "create", "join":
		if clubMode {
			if m.T != "join" {
				u.err("请加入固定房间")
				return
			}
			m.Code = clubRoom.code
			m.Manager = ""
		}
		if u.room != nil {
			return
		}
		var room *Room
		if m.T == "create" {
			if !u.desk && (origin == "" || m.Pin != pin) {
				u.err("请使用主机创建房间，或核对建房口令。")
				return
			}
			if len(rooms) >= 60 {
				u.err("房间数量已达上限")
				return
			}
			title := clean(m.Title, 20)
			if title == "" {
				title = "开黑小队"
			}
			room = &Room{manager: token(24), names: [squadCount]string{"第一小队", "第二小队", "第三小队", "第四小队", "第五小队"}, title: title, code: token(6), members: map[string]*User{}}
			rooms[room.code] = room
		} else {
			room = rooms[m.Code]
		}
		if room == nil {
			u.err("未找到房间，请检查邀请码和服务器地址。")
			return
		}
		if len(room.members) >= 30 {
			u.err("本房间已满 30 人。")
			return
		}
		if m.Ch < 0 || m.Ch >= squadCount || m.Avatar < 0 || m.Avatar > 5 {
			return
		}
		u.Person = Person{ID: u.ID, Name: clean(m.Name, 14), Avatar: m.Avatar, Ch: m.Ch}
		if u.Name == "" {
			u.Name = "玩家"
		}
		u.room = room
		if !clubMode {
			u.admin = m.T == "create" || (m.Manager != "" && m.Manager == room.manager)
		}
		list := []Person{}
		for _, v := range room.members {
			list = append(list, v.Person)
		}
		welcome := M{"t": "joined", "members": list, "title": room.title, "code": room.code, "ice": ice, "names": room.names, "ch": u.Ch}
		if u.admin {
			if clubMode {
				welcome["manager"] = "owner"
			} else {
				welcome["manager"] = room.manager
			}
		}
		u.send(welcome)
		u.notify(M{"t": "peer", "info": u.Person})
		room.members[u.ID] = u
	default:
		if u.room == nil {
			return
		}
		switch m.T {
		case "rename":
			if !u.admin {
				u.err("只有房主可以修改队名。")
				return
			}
			if m.Ch < 0 || m.Ch >= squadCount {
				u.err("请选择有效的小队。")
				return
			}
			name := strings.Join(strings.Fields(m.Text), " ")
			if len([]rune(name)) < 1 || len([]rune(name)) > 12 {
				u.err("队名需要 1 到 12 个字符。")
				return
			}
			for i, n := range u.room.names {
				if i != m.Ch && strings.EqualFold(n, name) {
					u.err("这个队名已被使用，请换一个。")
					return
				}
			}
			names := u.room.names
			names[m.Ch] = name
			if clubMode && saveNames(names) != nil {
				u.err("队名保存失败")
				return
			}
			u.room.names = names
			for _, v := range u.room.members {
				v.send(M{"t": "squads", "names": u.room.names, "by": u.ID})
			}
		case "watch":
			u.watch = ""
			if p := u.room.members[m.Text]; p != nil && p != u && p.Ch == u.Ch && p.Screen {
				u.watch = m.Text
			}
		case "state":
			u.Mic = m.Mic
			if m.Screen && !u.Screen {
				u.uploaded.Store(0)
				u.forwarded.Store(0)
				u.lastUpload = 0
			}
			if !m.Screen {
				for _, v := range u.room.members {
					if v.watch == u.ID {
						v.watch = ""
					}
				}
			}
			u.Screen = m.Screen
			u.Sound = m.Screen && m.Sound
			u.Deaf = m.Deaf
			u.ptt = m.Ptt && u.desk
			u.notify(M{"t": "state", "info": u.Person})
		case "chat":
			if s := clean(m.Text, 300); s != "" {
				u.notify(M{"t": "chat", "src": u.ID, "text": s})
			}
		case "img":
			// rc.17: stateless one-shot relay. Only members of u.room (checked
			// above) receive it, and notify skips the sender, so the image is
			// never echoed back and nothing is retained after this call.
			if r, ok := imageRelay(u.ID, m); ok {
				u.notify(r)
			}
		case "start":
			if m.Ch < 0 || m.Ch >= squadCount {
				u.err("请选择有效的小队。")
				return
			}
			u.stop()
			u.watch = ""
			u.Ch = m.Ch
			u.notify(M{"t": "state", "info": u.Person})
			u.start(m.Gen)
		case "answer", "offer", "ice":
			if u.media != nil && u.media.gen == m.Gen {
				select {
				case u.media.in <- m:
				default:
					u.conn.Close()
				}
			}
		}
	}
}
func serveWS(w http.ResponseWriter, r *http.Request) {
	desk := origin == "" && r.TLS == nil
	o := origin
	if o == "" {
		o = local
		if !desk {
			o = "https://" + r.Host
		}
	}
	up := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == o }}
	c, e := up.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	u := &User{desk: desk, conn: c, q: make(chan any, 512), done: make(chan struct{})}
	u.ID = token(8)
	if clubMode {
		u.admin = r.Header.Get("Authorization") == "Bearer "+clubOwner
	}
	mu.Lock()
	if len(users) >= 120 {
		mu.Unlock()
		c.Close()
		return
	}
	users[u] = true
	hello := M{"t": "hello", "desktop": desk, "globalKey": desk && native, "id": u.ID, "public": origin != "", "h264": true}
	if desk {
		seen = true
		hello["lan"] = lan
	}
	u.send(hello)
	mu.Unlock()
	defer func() {
		mu.Lock()
		u.leave()
		delete(users, u)
		close(u.done)
		mu.Unlock()
		c.Close()
	}()
	go func() {
		defer c.Close()
		tick := time.NewTicker(12 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-tick.C:
				if c.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
					return
				}
			case msg := <-u.q:
				c.SetWriteDeadline(time.Now().Add(8 * time.Second))
				if c.WriteJSON(msg) != nil {
					return
				}
			case <-u.done:
				return
			}
		}
	}()
	c.SetReadLimit(160000)
	c.SetReadDeadline(time.Now().Add(35 * time.Second))
	c.SetPongHandler(func(string) error { return c.SetReadDeadline(time.Now().Add(35 * time.Second)) })
	n := 0
	t := time.Now()
	for {
		var m Message
		if c.ReadJSON(&m) != nil {
			return
		}
		if time.Since(t) > time.Second*5 {
			t = time.Now()
			n = 0
		}
		n++
		if n > 180 {
			return
		}
		u.handle(m)
	}
}
func handler(host string) http.Handler {
	sub, _ := fs.Sub(site, "web")
	assets := http.FileServer(http.FS(sub))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host {
			http.Error(w, "Host mismatch", 403)
			return
		}
		if edition == "pc" && r.URL.Path == "/pc/servers" {
			servers.serve(w, r)
			return
		}
		if edition == "pc" && r.URL.Path == "/pc/version" {
			w.Header().Set("X-SoundIsle", serverID(servers.base))
			w.WriteHeader(204)
			return
		}
		if r.URL.Path == "/ws" {
			if edition == "pc" {
				bridge(w, r)
				return
			}
			serveWS(w, r)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; connect-src 'self' wss://"+host+" ws://"+host+"; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		assets.ServeHTTP(w, r)
	})
}
func serve(l net.Listener, host string) {
	s := http.Server{Handler: handler(host), ReadHeaderTimeout: 6 * time.Second, IdleTimeout: 60 * time.Second}
	s.Serve(l)
}
func enableLAN() M {
	var ips []net.IP
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		if v, ok := a.(*net.IPNet); ok && v.IP.To4() != nil && v.IP.IsPrivate() {
			ips = append(ips, v.IP)
		}
	}
	if len(ips) == 0 {
		return nil
	}
	key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		return nil
	}
	cert := &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), IPAddresses: ips, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(720 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, e := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	if e != nil {
		return nil
	}
	cfg := &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}, MinVersion: tls.VersionTLS12}
	links := []string{}
	for _, ip := range ips {
		host := ip.String() + ":17837"
		if l, e := tls.Listen("tcp", host, cfg); e == nil {
			go serve(l, host)
			links = append(links, "https://"+host)
		}
	}
	if len(links) == 0 {
		return nil
	}
	return M{"t": "lan", "links": links, "fingerprint": fmt.Sprintf("%X", sha256.Sum256(der))}
}
func usage() {
	lastSample := time.Now()
	for now := range time.Tick(time.Second) {
		dt := now.Sub(lastSample).Seconds()
		lastSample = now
		mu.Lock()
		for u := range users {
			if u.room == nil || !u.Screen {
				continue
			}
			watchers := 0
			for _, v := range u.room.members {
				if v.watch == u.ID && v.Ch == u.Ch {
					watchers++
				}
			}
			n := u.uploaded.Load()
			u.send(M{"t": "usage", "viewers": watchers, "rate": float64(n-u.lastUpload) * 8 / 1e6 / dt, "sent": n, "out": u.forwarded.Load()})
			u.lastUpload = n
		}
		mu.Unlock()
	}
}
func monitor() {
	for {
		time.Sleep(time.Millisecond * 35)
		mu.Lock()
		for u := range users {
			if u.desk {
				last = time.Now()
			}
			if u.ptt {
				if pressed := rightCtrl(); pressed != u.down {
					u.down = pressed
					u.send(M{"t": "key", "down": pressed})
				}
			} else {
				u.down = false
			}
		}
		for k, v := range rooms {
			if v != clubRoom && len(v.members) == 0 && time.Since(v.empty) > 90*time.Second {
				delete(rooms, k)
			}
		}
		exit := !serverMode && (time.Since(last) > 120*time.Second || seen && time.Since(last) > 35*time.Second)
		mu.Unlock()
		if exit {
			os.Exit(0)
		}
	}
}

var checkOnly = len(os.Args) > 1 && os.Args[1] == "--check"

var platformClient func()

func main() {
	// rc.18: `SoundCore.exe --fetch ...` is the updater's fetch helper mode
	// (see update_fetch.go). Handle it before any platform/server setup so it
	// has no side effects beyond the requested download.
	if len(os.Args) > 1 && os.Args[1] == "--fetch" {
		os.Exit(runUpdateFetchCLI(os.Args[2:], os.Stdout, os.Stderr))
	}
	if platformClient != nil {
		platformClient()
		return
	}
	if clubMode {
		startClub()
		return
	}
	if edition == "pc" {
		startPC()
		return
	}
	if checkOnly {
		if e := localCheck(); e != nil {
			fmt.Println("自检失败", e)
			os.Exit(1)
		}
		return
	}
	if !serverMode {
		defer func() {
			if x := recover(); x != nil {
				problem(fmt.Sprint(x))
			}
		}()
	}
	host := "127.0.0.1:17836"
	bind := host
	autoTLS := origin != "" && os.Getenv("VOICE_TLS") == "auto"
	if autoTLS {
		bind = ":443"
	}
	l, e := net.Listen("tcp", bind)
	if e != nil {
		if !serverMode {
			openApp()
			return
		}
		panic(e)
	}
	if origin != "" {
		if !strings.HasPrefix(origin, "https://") || len(pin) < 10 {
			panic("Set VOICE_ORIGIN=https://domain and VOICE_PIN (10+ characters)")
		}
		host = strings.TrimPrefix(origin, "https://")
	}
	if s := os.Getenv("VOICE_ICE"); s != "" {
		if !json.Valid([]byte(s)) {
			panic("Invalid VOICE_ICE")
		}
		ice = json.RawMessage(s)
	}
	setup()
	go monitor()
	go usage()
	if !serverMode {
		go openApp()
	} else {
		log.Println("SoundIsle listening on", bind, origin)
	}
	if autoTLS {
		manager := &autocert.Manager{Prompt: autocert.AcceptTOS, HostPolicy: autocert.HostWhitelist(host), Cache: autocert.DirCache("/var/lib/soundisle/certs")}
		httpServer := http.Server{Addr: ":80", Handler: manager.HTTPHandler(nil), ReadHeaderTimeout: 8 * time.Second}
		go func() { log.Fatal(httpServer.ListenAndServe()) }()
		https := http.Server{Handler: handler(host), TLSConfig: manager.TLSConfig(), ReadHeaderTimeout: 18 * time.Second, IdleTimeout: 60 * time.Second}
		log.Fatal(https.ServeTLS(l, "", ""))
	}
	serve(l, host)
}
