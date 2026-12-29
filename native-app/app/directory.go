package main

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// The bundled profile is read from SoundIsle.team at every start. Only extra
// profiles and the user's choices go into the per-user history.
type savedServer struct {
	Name    string
	Profile Pair
}
type history struct {
	Current, BaseName string
	HideBase          bool
	Extras            []savedServer
}
type directory struct {
	sync.Mutex
	base    Pair
	path    string
	data    history
	warning string
}

var servers directory

func serverID(p Pair) string {
	if p.Host == "" {
		return "preview"
	}
	h := sha256.Sum256([]byte(fmt.Sprintf("%s/%t/%x", p.Host, p.Owner, p.Cert)))
	return hex.EncodeToString(h[:16])
}
func validateProfile(p Pair) error {
	ip, port, e := net.SplitHostPort(p.Host)
	addr := net.ParseIP(ip)
	access, err := hex.DecodeString(p.Access)
	if e != nil || port != "17839" || addr.To4() == nil || addr.String() != ip || addr.IsUnspecified() || addr.IsMulticast() || err != nil || len(access) < 16 || len(access) > 128 {
		return errors.New("配置中的地址、端口或邀请信息无效")
	}
	cert, e := x509.ParseCertificate(p.Cert)
	if e != nil || cert.VerifyHostname(ip) != nil || cert.IsCA {
		return errors.New("配置证书与服务器地址不匹配")
	}
	if time.Now().Before(cert.NotBefore) || time.Now().After(cert.NotAfter) {
		return errors.New("证书不在有效期内，请检查系统时间或索取新配置")
	}
	return nil
}
func (d *directory) init(base Pair, path string) {
	d.base = base
	d.path = path
	d.data = history{Current: serverID(base)}
	b, e := os.ReadFile(path)
	if os.IsNotExist(e) {
		return
	}
	var h history
	if e == nil {
		b, e = unprotectHistory(b)
	}
	if e != nil || json.Unmarshal(b, &h) != nil || len(h.Extras) > 50 {
		d.warning = "历史记录无法读取，已使用随包配置。为避免覆盖，暂时禁止修改记录。"
		return
	}
	d.data = h
	if _, ok := d.lookup(h.Current); !ok {
		d.data.HideBase = false
		d.data.Current = serverID(base)
	}
}
func (d *directory) lookup(id string) (Pair, bool) {
	if id == serverID(d.base) && !d.data.HideBase {
		return d.base, true
	}
	for _, s := range d.data.Extras {
		if serverID(s.Profile) == id {
			return s.Profile, true
		}
	}
	return Pair{}, false
}
func (d *directory) selected(id string) (Pair, bool) {
	d.Lock()
	defer d.Unlock()
	if id == "" {
		id = d.data.Current
	}
	return d.lookup(id)
}
func (d *directory) view() M {
	items := []M{}
	add := func(p Pair, name string, base bool) {
		if name == "" {
			name = strings.TrimSuffix(p.Host, ":17839")
			if name == "" {
				name = "云端测试"
			} else if name == "8.138.206.208" {
				name = "广州小队"
			}
		}
		items = append(items, M{"id": serverID(p), "name": name, "host": p.Host, "owner": p.Owner, "base": base})
	}
	if !d.data.HideBase {
		add(d.base, d.data.BaseName, true)
	}
	for _, s := range d.data.Extras {
		add(s.Profile, s.Name, false)
	}
	return M{"current": d.data.Current, "items": items, "warning": d.warning}
}

type modification struct {
	Op, ID, Name string
	Profile      Pair
}

func (d *directory) modify(req modification) error {
	if d.warning != "" {
		return errors.New(d.warning)
	}
	name := strings.TrimSpace(req.Name)
	if utf8.RuneCountInString(name) > 24 || strings.ContainsAny(name, "\r\n\t") {
		return errors.New("名称最多 24 个字符")
	}
	h := d.data
	h.Extras = append([]savedServer(nil), h.Extras...)
	idx := -1
	for i, s := range h.Extras {
		if serverID(s.Profile) == req.ID {
			idx = i
		}
	}
	switch req.Op {
	case "add":
		if e := validateProfile(req.Profile); e != nil {
			return e
		}
		id := serverID(req.Profile)
		if h.HideBase && id == serverID(d.base) && req.Profile.Access == d.base.Access {
			h.HideBase = false
			h.BaseName = name
			h.Current = id
			break
		}
		if _, ok := d.lookup(id); ok {
			return errors.New("该服务器和身份已在列表中，直接选择即可")
		}
		if len(h.Extras) >= 50 {
			return errors.New("已保存 50 个配置，请先移除不用的记录")
		}
		h.Extras = append(h.Extras, savedServer{name, req.Profile})
		h.Current = id
	case "select":
		if _, ok := d.lookup(req.ID); !ok {
			return errors.New("该记录已移除，请刷新页面")
		}
		h.Current = req.ID
	case "rename":
		if name == "" {
			return errors.New("请填写名称")
		}
		if req.ID == serverID(d.base) {
			h.BaseName = name
		} else if idx >= 0 {
			h.Extras[idx].Name = name
		} else {
			return errors.New("记录不存在")
		}
	case "remove":
		if h.Current == req.ID {
			return errors.New("请先切换到其他服务器。")
		}
		if req.ID == serverID(d.base) && d.base.Host != "" {
			h.HideBase = true
			h.BaseName = ""
			break
		}
		if idx < 0 {
			return errors.New("该记录不可移除")
		}
		h.Extras = append(h.Extras[:idx], h.Extras[idx+1:]...)
	default:
		return errors.New("不支持的操作")
	}
	b, e := json.Marshal(h)
	if e == nil {
		b, e = protectHistory(b)
	}
	if e != nil || os.MkdirAll(filepath.Dir(d.path), 0700) != nil || putFile(d.path, b) != nil {
		return errors.New("保存失败，请检查本机用户目录是否可写")
	}
	d.data = h
	return nil
}
func (d *directory) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if r.Method != "POST" || r.Header.Get("Origin") != local || r.Header.Get("Content-Type") != "application/json" {
		w.WriteHeader(403)
		return
	}
	var req modification
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 24576)).Decode(&req) != nil {
		w.WriteHeader(400)
		return
	}
	d.Lock()
	defer d.Unlock()
	if req.Op != "list" {
		if e := d.modify(req); e != nil {
			w.WriteHeader(400)
			json.NewEncoder(w).Encode(M{"error": e.Error()})
			return
		}
	}
	json.NewEncoder(w).Encode(d.view())
}
