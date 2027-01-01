package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const imgTestMid = "img-0123456789abcdef0123456789ab" // 32 chars from the allowed alphabet

func imgTestMessage() Message {
	return Message{T: "img", Mid: imgTestMid, Mime: "image/jpeg", W: 1600, H: 900, Seq: 0, Total: 2, Data: base64.StdEncoding.EncodeToString([]byte("rc17-image-chunk-zero"))}
}

// imgTestInflated returns the base64 encoding of one maximum-sized raw chunk
// with newlines inserted every ten characters. StdEncoding would ignore the
// newlines and decode all 32768 bytes, but the wire text is longer than the
// 44,000-character protocol cap, so the server must reject it.
func imgTestInflated() string {
	maxData := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x5a}, imgRawMax))
	var b strings.Builder
	for i := 0; i < len(maxData); i += 10 {
		end := i + 10
		if end > len(maxData) {
			end = len(maxData)
		}
		b.WriteString(maxData[i:end])
		b.WriteByte('\n')
	}
	return b.String()
}

func TestImageRelayValidation(t *testing.T) {
	maxData := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x5a}, imgRawMax))
	inflated := imgTestInflated()
	if len(inflated) <= imgBase64Max || len(inflated) > 160000 {
		t.Fatalf("bad fixture: inflated base64 is %d chars, want in (%d,160000]", len(inflated), imgBase64Max)
	}

	valid := []struct {
		name string
		edit func(*Message)
	}{
		{"jpeg first of two chunks", func(m *Message) {}},
		{"png single small chunk", func(m *Message) {
			m.Mime, m.W, m.H, m.Seq, m.Total = "image/png", 1, 1, 0, 1
		}},
		{"shortest mid", func(m *Message) { m.Mid = "abcdEF12" }},
		{"longest mid with - and _", func(m *Message) { m.Mid = strings.Repeat("aB3_-", 8) }},
		{"last of 64 chunks", func(m *Message) { m.Seq, m.Total = 63, 64 }},
		{"max dimensions", func(m *Message) { m.W, m.H = 4096, 4096 }},
		{"raw chunk of exactly 32768 bytes", func(m *Message) { m.Data = maxData }},
	}
	for _, tc := range valid {
		m := imgTestMessage()
		tc.edit(&m)
		got, ok := imageRelay("sender-1", m)
		if !ok {
			t.Errorf("%s: rejected valid chunk %+v", tc.name, m.Mid)
			continue
		}
		want := M{"t": "img", "src": "sender-1", "mid": m.Mid, "mime": m.Mime, "w": m.W, "h": m.H, "seq": m.Seq, "total": m.Total, "data": m.Data}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s: relay = %s, want %s", tc.name, imgTestBrief(got), imgTestBrief(want))
		}
	}

	invalid := []struct {
		name string
		edit func(*Message)
	}{
		{"empty mid", func(m *Message) { m.Mid = "" }},
		{"mid of 7 chars", func(m *Message) { m.Mid = "1234567" }},
		{"mid of 41 chars", func(m *Message) { m.Mid = strings.Repeat("a", 41) }},
		{"mid with space", func(m *Message) { m.Mid = "abc def12" }},
		{"mid with slash", func(m *Message) { m.Mid = "abc/def12" }},
		{"mid with plus", func(m *Message) { m.Mid = "abc+def12" }},
		{"mid with non-ASCII byte", func(m *Message) { m.Mid = "abcdef1\u00e9" }},
		{"empty mime", func(m *Message) { m.Mime = "" }},
		{"gif mime", func(m *Message) { m.Mime = "image/gif" }},
		{"uppercase mime", func(m *Message) { m.Mime = "IMAGE/JPEG" }},
		{"mime with parameter", func(m *Message) { m.Mime = "image/jpeg; charset=utf-8" }},
		{"width zero", func(m *Message) { m.W = 0 }},
		{"width negative", func(m *Message) { m.W = -1 }},
		{"width above 4096", func(m *Message) { m.W = 4097 }},
		{"height zero", func(m *Message) { m.H = 0 }},
		{"height negative", func(m *Message) { m.H = -1 }},
		{"height above 4096", func(m *Message) { m.H = 4097 }},
		{"total zero", func(m *Message) { m.Total, m.Seq = 0, 0 }},
		{"total above 64", func(m *Message) { m.Total = 65 }},
		{"seq negative", func(m *Message) { m.Seq = -1 }},
		{"seq equals total", func(m *Message) { m.Seq, m.Total = 2, 2 }},
		{"seq beyond total", func(m *Message) { m.Seq, m.Total = 7, 2 }},
		{"empty data", func(m *Message) { m.Data = "" }},
		{"non-base64 data", func(m *Message) { m.Data = "not-base64!!!" }},
		{"bad base64 padding", func(m *Message) { m.Data = "YWJj=" }},
		{"base64 of 32769 raw bytes", func(m *Message) {
			m.Data = base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x5a}, imgRawMax+1))
		}},
		{"whitespace-inflated base64 over 44000 chars", func(m *Message) { m.Data = inflated }},
	}
	for _, tc := range invalid {
		m := imgTestMessage()
		tc.edit(&m)
		got, ok := imageRelay("sender-1", m)
		if ok || got != nil {
			t.Errorf("%s: invalid chunk was accepted: %s", tc.name, imgTestBrief(got))
		}
	}

	if got, ok := imageRelay("", imgTestMessage()); ok || got != nil {
		t.Fatalf("chunk without an authenticated sender was accepted: %s", imgTestBrief(got))
	}
}

// TestImageMessageJSONFields locks the wire tags: "mid" must not collide with
// the embedded Person.ID ("id"), and numbers/strings decode into the fields
// the relay validates.
func TestImageMessageJSONFields(t *testing.T) {
	var m Message
	raw := []byte(`{"t":"img","mid":"0123456789abcdef0123456789abcdef","mime":"image/png","w":1600,"h":900,"seq":2,"total":5,"data":"aGVsbG8="}`)
	if e := json.Unmarshal(raw, &m); e != nil {
		t.Fatal(e)
	}
	if m.T != "img" || m.Mid != "0123456789abcdef0123456789abcdef" || m.Mime != "image/png" || m.W != 1600 || m.H != 900 || m.Seq != 2 || m.Total != 5 || m.Data != "aGVsbG8=" {
		t.Fatalf("image fields decoded incorrectly: %+v", m)
	}
	if m.ID != "" {
		t.Fatalf("mid populated the embedded Person.ID: %q", m.ID)
	}
	var idOnly Message
	if e := json.Unmarshal([]byte(`{"t":"img","id":"peer-1"}`), &idOnly); e != nil {
		t.Fatal(e)
	}
	if idOnly.ID != "peer-1" || idOnly.Mid != "" {
		t.Fatalf("id decoded incorrectly: ID=%q Mid=%q", idOnly.ID, idOnly.Mid)
	}
}

// TestImageRelayOutsideRoomIgnored covers a chunk from a connection that has
// not joined: the relay must not panic or send anything, and no error is sent.
func TestImageRelayOutsideRoomIgnored(t *testing.T) {
	u := &User{Person: Person{ID: "lobby-user"}, q: make(chan any, 8)}
	u.handle(imgTestMessage())
	if len(u.q) != 0 {
		t.Fatalf("image relayed outside a room: %s", imgTestBrief((<-u.q).(M)))
	}
	if u.room != nil {
		t.Fatal("handle created a room for the lobby user")
	}
}

func imgTestBrief(m M) string {
	out := make(M, len(m))
	for k, v := range m {
		if k == "data" {
			if s, ok := v.(string); ok {
				out[k] = fmt.Sprintf("<%d chars>", len(s))
				continue
			}
		}
		out[k] = v
	}
	return fmt.Sprintf("%v", out)
}

func imgTestDial(t *testing.T, ts *httptest.Server, origin string) (*websocket.Conn, string) {
	t.Helper()
	c, _, e := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ts.URL, "http")+"/ws", http.Header{"Host": {"voice.example.com"}, "Origin": {origin}})
	if e != nil {
		t.Fatalf("dial: %v", e)
	}
	hello := imgTestRead(t, c, "hello")
	id, _ := hello["id"].(string)
	if id == "" {
		t.Fatalf("hello without id: %v", hello)
	}
	return c, id
}

func imgTestRead(t *testing.T, c *websocket.Conn, want string) M {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	var m M
	if e := c.ReadJSON(&m); e != nil {
		t.Fatalf("read %q: %v", want, e)
	}
	if m["t"] != want {
		t.Fatalf("read %q: got %s", want, imgTestBrief(m))
	}
	return m
}

func imgTestExpect(t *testing.T, c *websocket.Conn, label string, want M) {
	t.Helper()
	got := imgTestRead(t, c, "img")
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%s:\n got  %s\n want %s", label, imgTestBrief(got), imgTestBrief(want))
	}
}

// imgTestExpectSilence asserts that the connection receives nothing until the
// short read deadline. It intentionally leaves the connection unusable for
// further reads; callers only use it at the end of a test.
func imgTestExpectSilence(t *testing.T, c *websocket.Conn, label string) {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	var m M
	e := c.ReadJSON(&m)
	if e == nil {
		t.Fatalf("%s: unexpected message after image traffic: %s", label, imgTestBrief(m))
	}
	var ne net.Error
	if !errors.As(e, &ne) || !ne.Timeout() {
		t.Fatalf("%s: connection failed while waiting for silence: %v", label, e)
	}
}

// TestImageRelayWebSocket exercises the real handler over an ephemeral
// httptest WebSocket server: protocol v1 chunks are relayed verbatim to every
// other member of the room, never echoed to the sender, and invalid or unknown
// input is silently ignored without closing any connection.
func TestImageRelayWebSocket(t *testing.T) {
	oldOrigin, oldPin := origin, pin
	defer func() { origin, pin = oldOrigin, oldPin }()
	origin, pin = "https://voice.example.com", "test-image-relay-pin"
	ts := httptest.NewServer(handler("voice.example.com"))
	defer ts.Close()

	sender, senderID := imgTestDial(t, ts, origin)
	defer sender.Close()
	recvA, recvAID := imgTestDial(t, ts, origin)
	defer recvA.Close()
	recvB, _ := imgTestDial(t, ts, origin)
	defer recvB.Close()
	lobby, _ := imgTestDial(t, ts, origin)
	defer lobby.Close()
	receivers := []*websocket.Conn{recvA, recvB}

	if e := sender.WriteJSON(M{"t": "create", "pin": pin, "name": "sender"}); e != nil {
		t.Fatal(e)
	}
	room := imgTestRead(t, sender, "joined")
	code, _ := room["code"].(string)
	if code == "" {
		t.Fatalf("joined without code: %v", room)
	}
	defer func() { mu.Lock(); delete(rooms, code); mu.Unlock() }()
	join := func(c *websocket.Conn, name string) {
		t.Helper()
		if e := c.WriteJSON(M{"t": "join", "code": code, "name": name, "ch": 1}); e != nil {
			t.Fatal(e)
		}
		imgTestRead(t, c, "joined")
	}
	join(recvA, "recv-a")
	imgTestRead(t, sender, "peer")
	join(recvB, "recv-b")
	imgTestRead(t, sender, "peer")
	imgTestRead(t, recvA, "peer")

	send := func(c *websocket.Conn, m M) {
		t.Helper()
		if e := c.WriteJSON(m); e != nil {
			t.Fatalf("send %v: %v", m["t"], e)
		}
	}
	relay := func(mid, mime string, w, h, seq, total int, data string) M {
		return M{"t": "img", "src": senderID, "mid": mid, "mime": mime, "w": float64(w), "h": float64(h), "seq": float64(seq), "total": float64(total), "data": data}
	}

	// 1. Valid multi-chunk image: two chunks with the same mid, including a
	// maximum-sized (32768 raw bytes / 43692 base64 chars) second chunk. Every
	// other room member receives both exact chunks; nothing is reassembled or
	// stored by the server.
	raw0 := make([]byte, 1000)
	for i := range raw0 {
		raw0[i] = byte(i*31 + 7)
	}
	raw1 := make([]byte, imgRawMax)
	for i := range raw1 {
		raw1[i] = byte(i*13 + 5)
	}
	data0 := base64.StdEncoding.EncodeToString(raw0)
	data1 := base64.StdEncoding.EncodeToString(raw1)
	mid := imgTestMid
	if len(mid) != 32 {
		t.Fatalf("bad fixture mid length %d", len(mid))
	}
	send(sender, M{"t": "img", "mid": mid, "mime": "image/jpeg", "w": 1600, "h": 900, "seq": 0, "total": 2, "data": data0})
	send(sender, M{"t": "img", "mid": mid, "mime": "image/jpeg", "w": 1600, "h": 900, "seq": 1, "total": 2, "data": data1})
	for _, c := range receivers {
		imgTestExpect(t, c, "multi-chunk seq 0", relay(mid, "image/jpeg", 1600, 900, 0, 2, data0))
		imgTestExpect(t, c, "multi-chunk seq 1", relay(mid, "image/jpeg", 1600, 900, 1, 2, data1))
	}

	// 2. Boundary values at the far end of the protocol: PNG, 40-char mid,
	// 1x1 dims, seq 63 of 64, and the largest legal raw chunk.
	maxMid := strings.Repeat("aB3_-", 8)
	send(sender, M{"t": "img", "mid": maxMid, "mime": "image/png", "w": 1, "h": 1, "seq": 63, "total": 64, "data": data1})
	for _, c := range receivers {
		imgTestExpect(t, c, "boundary chunk", relay(maxMid, "image/png", 1, 1, 63, 64, data1))
	}

	// 3. The sender id is taken from the authenticated connection; spoofed
	// src/id fields in the client JSON are ignored and not forwarded.
	send(sender, M{"t": "img", "mid": "spoofmid-0123456789abcdef0123", "mime": "image/png", "w": 32, "h": 24, "seq": 0, "total": 1, "data": base64.StdEncoding.EncodeToString([]byte("spoof-test")), "src": "someone-else", "id": "someone-else"})
	for _, c := range receivers {
		imgTestExpect(t, c, "spoofed src", relay("spoofmid-0123456789abcdef0123", "image/png", 32, 24, 0, 1, base64.StdEncoding.EncodeToString([]byte("spoof-test"))))
	}

	// 4. Chat is still relayed unchanged, with its legacy {t,src,text} shape.
	chat := "rc17 chat relay unchanged"
	send(sender, M{"t": "chat", "text": chat})
	wantChat := M{"t": "chat", "src": senderID, "text": chat}
	for _, c := range receivers {
		if got := imgTestRead(t, c, "chat"); !reflect.DeepEqual(got, wantChat) {
			t.Fatalf("chat changed: got %s, want %s", imgTestBrief(got), imgTestBrief(wantChat))
		}
	}

	// 5. Every invalid chunk is followed by a valid marker chunk. Because the
	// server handles one connection's messages in order, the next message a
	// receiver sees must be the marker: if an invalid chunk had been relayed,
	// it would arrive first. The marker also proves the sender's connection was
	// not closed by the bad input.
	base := func() M {
		return M{"t": "img", "mid": "validbase-0123456789abcdef0123", "mime": "image/jpeg", "w": 640, "h": 480, "seq": 0, "total": 1, "data": base64.StdEncoding.EncodeToString([]byte("base-chunk"))}
	}
	inflated := imgTestInflated()
	invalid := []struct {
		name string
		edit func(M)
	}{
		{"mid too short", func(m M) { m["mid"] = "1234567" }},
		{"mid too long", func(m M) { m["mid"] = strings.Repeat("a", 41) }},
		{"mid invalid character", func(m M) { m["mid"] = "abc/def12" }},
		{"mid missing", func(m M) { delete(m, "mid") }},
		{"mime image/gif", func(m M) { m["mime"] = "image/gif" }},
		{"mime uppercase", func(m M) { m["mime"] = "IMAGE/JPEG" }},
		{"mime with parameter", func(m M) { m["mime"] = "image/jpeg; charset=utf-8" }},
		{"mime missing", func(m M) { delete(m, "mime") }},
		{"width zero", func(m M) { m["w"] = 0 }},
		{"width negative", func(m M) { m["w"] = -1 }},
		{"width too large", func(m M) { m["w"] = 4097 }},
		{"width missing", func(m M) { delete(m, "w") }},
		{"height zero", func(m M) { m["h"] = 0 }},
		{"height too large", func(m M) { m["h"] = 4097 }},
		{"height missing", func(m M) { delete(m, "h") }},
		{"total zero", func(m M) { m["total"] = 0; m["seq"] = 0 }},
		{"total above 64", func(m M) { m["total"] = 65 }},
		{"seq negative", func(m M) { m["seq"] = -1 }},
		{"seq equals total", func(m M) { m["total"] = 1; m["seq"] = 1 }},
		{"seq beyond total", func(m M) { m["total"] = 2; m["seq"] = 7 }},
		{"empty data", func(m M) { m["data"] = "" }},
		{"data missing", func(m M) { delete(m, "data") }},
		{"data not base64", func(m M) { m["data"] = "not-base64!!!" }},
		{"data bad padding", func(m M) { m["data"] = "YWJj=" }},
		{"data oversized 32769 raw bytes", func(m M) {
			m["data"] = base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x5a}, imgRawMax+1))
		}},
		{"data oversized base64 text", func(m M) { m["data"] = inflated }},
		{"unknown type carrying image fields", func(m M) { m["t"] = "future-image-v2" }},
		{"unknown old message type", func(m M) { clear(m); m["t"] = "ping" }},
	}
	for i, tc := range invalid {
		m := base()
		tc.edit(m)
		send(sender, m)
		markerMid := fmt.Sprintf("marker-%02d-0123456789abcdef", i)
		markerData := base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("marker-%02d", i)))
		send(sender, M{"t": "img", "mid": markerMid, "mime": "image/png", "w": 1, "h": 1, "seq": 0, "total": 1, "data": markerData})
		want := relay(markerMid, "image/png", 1, 1, 0, 1, markerData)
		for _, c := range receivers {
			imgTestExpect(t, c, "invalid case: "+tc.name, want)
		}
	}

	// 6. A connection that never joined a room cannot inject an image into it;
	// its chunk is dropped silently and nothing is relayed to the room.
	send(lobby, base())
	send(sender, M{"t": "img", "mid": "postlobby-0123456789abcdef01", "mime": "image/jpeg", "w": 10, "h": 10, "seq": 0, "total": 1, "data": base64.StdEncoding.EncodeToString([]byte("after-lobby"))})
	for _, c := range receivers {
		imgTestExpect(t, c, "lobby injection ignored", relay("postlobby-0123456789abcdef01", "image/jpeg", 10, 10, 0, 1, base64.StdEncoding.EncodeToString([]byte("after-lobby"))))
	}

	// 7. Sender gets no echo: after all image sends, a receiver sends chat and
	// the sender's next message must be that chat (any echoed image would have
	// been queued before it). The final silence checks below also rule out an
	// echo or error message arriving afterwards.
	reply := "receiver chat to sender"
	send(recvA, M{"t": "chat", "text": reply})
	if got := imgTestRead(t, sender, "chat"); !reflect.DeepEqual(got, M{"t": "chat", "src": recvAID, "text": reply}) {
		t.Fatalf("sender did not get the receiver chat: %s", imgTestBrief(got))
	}
	if got := imgTestRead(t, recvB, "chat"); !reflect.DeepEqual(got, M{"t": "chat", "src": recvAID, "text": reply}) {
		t.Fatalf("other receiver did not get the receiver chat: %s", imgTestBrief(got))
	}

	// 8. The sender never received an image of its own, no invalid chunk
	// triggered an error reply, the lobby connection received nothing, and no
	// connection was closed by the invalid input (a close would fail the
	// timeout check). Read deadlines leave these connections unusable, so this
	// is the last step.
	for _, tc := range []struct {
		name string
		c    *websocket.Conn
	}{
		{"sender (no echo, no error)", sender},
		{"receiver A (no extra relay)", recvA},
		{"receiver B (no extra relay)", recvB},
		{"lobby (never joined)", lobby},
	} {
		imgTestExpectSilence(t, tc.c, tc.name)
	}
}
