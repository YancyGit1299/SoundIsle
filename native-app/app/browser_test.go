package main

import (
	"net"
	"net/http"
	"os"
	"os/exec"
	"testing"
)

// Run in a dedicated test process. No production profile or cloud login is needed.
func TestBrowserMedia(t *testing.T) {
	if os.Getenv("SOUNDISLE_BROWSER_TEST") != "1" {
		t.Skip("set SOUNDISLE_BROWSER_TEST=1 to enable browser tests")
	}
	t.Setenv("VOICE_IP", "")
	origin = ""
	serverMode = true
	const host = "127.0.0.1:17836"
	ln, err := net.Listen("tcp4", host)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	setup()
	go usage()
	srv := &http.Server{Handler: handler(host)}
	go srv.Serve(ln)
	defer srv.Close()
	for _, name := range []string{"monitor", "media"} {
		t.Run(name, func(t *testing.T) {
			cmd := exec.Command("node", "tests/"+name+".cjs")
			cmd.Stdout = os.Stdout
			cmd.Stderr = os.Stderr
			if err := cmd.Run(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
