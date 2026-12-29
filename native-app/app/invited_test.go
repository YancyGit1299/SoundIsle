package main

import (
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestInvitedCall(t *testing.T) {
	f := os.Getenv("SOUNDISLE_TEST_INVITE")
	if f == "" {
		t.Skip("Optional two-client test with guest configuration")
	}
	b, e := os.ReadFile(f)
	if e != nil {
		t.Fatal(e)
	}
	var p Pair
	if json.Unmarshal(b, &p) != nil || validateProfile(p) != nil || p.Owner {
		t.Fatal("expected a guest profile")
	}
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	edition = "pc"
	host := l.Addr().String()
	local = "http://" + host
	servers.init(p, filepath.Join(t.TempDir(), "test.bin"))
	srv := &http.Server{Handler: handler(host)}
	go srv.Serve(l)
	defer srv.Close()
	c := exec.Command("node", "../test/new-live.cjs")
	c.Env = append(os.Environ(), "APP_TEST_URL="+local)
	c.Stdout = os.Stdout
	c.Stderr = os.Stderr
	if e = c.Run(); e != nil {
		t.Fatal(e)
	}
}
func TestClubCapability(t *testing.T) {
	f := os.Getenv("SOUNDISLE_TEST_INVITE")
	if f == "" {
		t.Skip("optional live capability check")
	}
	b, e := os.ReadFile(f)
	if e != nil {
		t.Fatal(e)
	}
	var p Pair
	if json.Unmarshal(b, &p) != nil || p.Owner || validateProfile(p) != nil {
		t.Fatal("invalid guest profile")
	}
	c, e := cloudDial(p)
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	var v struct {
		T    string
		H264 bool
	}
	if c.ReadJSON(&v) != nil || v.T != "hello" {
		t.Fatal("unexpected reply")
	}
	t.Log("connected, H264 support", v.H264)
}
