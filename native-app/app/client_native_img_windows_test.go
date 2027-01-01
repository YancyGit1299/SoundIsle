//go:build windows && soundnative

package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const imgBridgeMid = "0123456789abcdef0123456789abcdef"

// TestNativeImageStdinLine mirrors the JSON line the C# UI writes to
// SoundCore.exe's stdin for one full-size image chunk. The raised
// commandScanner buffer must accept the ~43.8 KB line and op must map every
// protocol field; legacy commands must keep decoding as before.
func TestNativeImageStdinLine(t *testing.T) {
	data := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x5a}, imgRawMax))
	line := fmt.Sprintf(`{"t":"img","mid":"%s","mime":"image/jpeg","w":1600,"h":900,"seq":3,"total":8,"data":"%s"}`, imgBridgeMid, data)
	if len(line) < 43000 || len(line) > 45000 {
		t.Fatalf("unexpected fixture line length %d", len(line))
	}
	s := commandScanner(strings.NewReader(line + "\n"))
	if !s.Scan() {
		t.Fatalf("commandScanner rejected the %d-byte image line: %v", len(line), s.Err())
	}
	var f op
	if e := json.Unmarshal(s.Bytes(), &f); e != nil {
		t.Fatalf("image line is not a valid op: %v", e)
	}
	if f.T != "img" || f.Mid != imgBridgeMid || f.Mime != "image/jpeg" || f.W != 1600 || f.H != 900 || f.Seq != 3 || f.Total != 8 || f.Data != data {
		t.Fatalf("op decoded incorrectly: T=%q Mid=%q Mime=%q W=%d H=%d Seq=%d Total=%d dataLen=%d", f.T, f.Mid, f.Mime, f.W, f.H, f.Seq, f.Total, len(f.Data))
	}

	var legacy op
	if e := json.Unmarshal([]byte(`{"t":"chat","ch":4,"text":"old","volume":120}`), &legacy); e != nil {
		t.Fatalf("legacy command no longer decodes: %v", e)
	}
	if legacy.T != "chat" || legacy.Ch != 4 || legacy.Text != "old" || legacy.Volume != 120 || legacy.Mid != "" || legacy.Mime != "" || legacy.Data != "" || legacy.W != 0 || legacy.H != 0 || legacy.Seq != 0 || legacy.Total != 0 {
		t.Fatalf("legacy command decoded incorrectly: %+v", legacy)
	}
}

// TestNativeImageForwardToWebSocket drives the real nativeCall.handle("img")
// path against a local WebSocket peer: a joined bridge forwards exactly
// t,mid,mime,w,h,seq,total,data (no src, no extra fields) and a bridge that is
// not joined drops the chunk. The connection must stay usable afterwards.
func TestNativeImageForwardToWebSocket(t *testing.T) {
	up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	got := make(chan M, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, e := up.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		defer c.Close()
		c.SetReadLimit(160000)
		for {
			var m M
			if c.ReadJSON(&m) != nil {
				return
			}
			got <- m
		}
	}))
	defer srv.Close()
	c, _, e := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()

	data := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x5a}, imgRawMax))
	n := &nativeCall{c: c, joined: true}
	n.handle(op{T: "img", Mid: imgBridgeMid, Mime: "image/jpeg", W: 1600, H: 900, Seq: 3, Total: 8, Data: data})
	want := M{"t": "img", "mid": imgBridgeMid, "mime": "image/jpeg", "w": float64(1600), "h": float64(900), "seq": float64(3), "total": float64(8), "data": data}
	select {
	case m := <-got:
		if !reflect.DeepEqual(m, want) {
			t.Fatalf("forwarded chunk =\n %s\nwant %s", imgTestBrief(m), imgTestBrief(want))
		}
	case <-time.After(5 * time.Second):
		t.Fatal("joined image chunk was not forwarded to the websocket")
	}

	// Not joined: the chunk is dropped before any websocket write.
	n.joined = false
	n.handle(op{T: "img", Mid: imgBridgeMid, Mime: "image/jpeg", W: 1600, H: 900, Seq: 4, Total: 8, Data: data})
	select {
	case m := <-got:
		t.Fatalf("image chunk forwarded while not joined: %s", imgTestBrief(m))
	case <-time.After(300 * time.Millisecond):
	}

	// Joined but without a connection must be a silent no-op, not a panic.
	(&nativeCall{joined: true}).handle(op{T: "img", Mid: imgBridgeMid, Mime: "image/png", W: 1, H: 1, Seq: 0, Total: 1, Data: "aGk="})

	// The websocket survived both dropped chunks.
	n.joined = true
	n.signal(M{"t": "chat", "text": "still-alive"})
	select {
	case m := <-got:
		if m["t"] != "chat" || m["text"] != "still-alive" {
			t.Fatalf("unexpected signal after dropped chunks: %s", imgTestBrief(m))
		}
	case <-time.After(5 * time.Second):
		t.Fatal("websocket did not receive the following chat signal")
	}
}

// TestNativeImageReceiveEmitsToUI verifies the server->UI half of the bridge:
// receive("img") emits the server payload unchanged as one JSON line on stdout,
// which is what the C# UI parses. os.Stdout is swapped only for the duration
// of the synchronous receive call and restored before any assertion.
func TestNativeImageReceiveEmitsToUI(t *testing.T) {
	const wire = `{"t":"img","src":"peer-1","mid":"0123456789abcdef0123456789abcdef","mime":"image/jpeg","w":1600,"h":900,"seq":0,"total":2,"data":"aGVsbG8="}`
	var m M
	if e := json.Unmarshal([]byte(wire), &m); e != nil {
		t.Fatal(e)
	}
	r, w, e := os.Pipe()
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	old := os.Stdout
	os.Stdout = w
	n := &nativeCall{}
	func() {
		defer func() { os.Stdout = old }()
		n.receive(m, op{})
	}()
	if e := w.Close(); e != nil {
		t.Fatal(e)
	}
	out, e := io.ReadAll(r)
	if e != nil {
		t.Fatal(e)
	}
	var got M
	if e := json.Unmarshal(bytes.TrimSpace(out), &got); e != nil {
		t.Fatalf("bridge emitted %q: %v", out, e)
	}
	if !reflect.DeepEqual(got, m) {
		t.Fatalf("bridge forwarded %s, want %s", imgTestBrief(got), imgTestBrief(m))
	}
}
