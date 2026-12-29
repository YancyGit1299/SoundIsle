package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDirectoryPrivacy(t *testing.T) {
	c, e := clubIdentityForTest(t, "127.0.0.1")
	if e != nil {
		t.Fatal(e)
	}
	p := Pair{c.Host, c.Cert, c.Invite, false}
	q := Pair{c.Host, c.Cert, c.Owner, true}
	if validateProfile(p) != nil {
		t.Fatal("generated profile rejected")
	}
	bad := p
	bad.Host = "127.0.0.2:17839"
	if validateProfile(bad) == nil {
		t.Fatal("wrong certificate accepted")
	}
	var d directory
	path := filepath.Join(t.TempDir(), "history.bin")
	d.init(p, path)
	if d.modify(modification{Op: "add", Profile: p}) == nil {
		t.Fatal("duplicate accepted")
	}
	r := httptest.NewRequest(http.MethodPost, "http://localhost/pc/servers", strings.NewReader("{}"))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "https://other.example")
	w := httptest.NewRecorder()
	d.serve(w, r)
	if w.Code != 403 {
		t.Fatal("foreign origin")
	}
	if !native {
		return
	}
	if err := d.modify(modification{Op: "add", Profile: q, Name: "本地测试"}); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	if bytes.Contains(raw, []byte(q.Access)) {
		t.Fatal("stored in plaintext")
	}
	var restored directory
	restored.init(p, path)
	if restored.data.Current != serverID(q) {
		t.Fatal("didn't restore")
	}
	view, _ := json.Marshal(restored.view())
	if bytes.Contains(view, []byte(q.Access)) || bytes.Contains(view, []byte(p.Access)) || bytes.Contains(view, []byte("Cert")) {
		t.Fatal("sensitive response")
	}
	if restored.modify(modification{Op: "remove", ID: serverID(q)}) == nil {
		t.Fatal("removed current")
	}
	if restored.modify(modification{Op: "select", ID: serverID(p)}) != nil || restored.modify(modification{Op: "remove", ID: serverID(q)}) != nil {
		t.Fatal("switch and remove")
	}
	if restored.modify(modification{Op: "remove", ID: serverID(p)}) == nil {
		t.Fatal("removed base")
	}
}
func clubIdentityForTest(t *testing.T, ip string) (serverConfig, error) {
	old := clubDir
	defer func() { clubDir = old }()
	clubDir = t.TempDir()
	return clubIdentity(ip)
}
