package main

import (
	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestServerLifetime(t *testing.T) {
	for _, mode := range []string{"--serve", "--club"} {
		if !runsAsServer("", []string{"soundisle", mode}) {
			t.Fatalf("%s must stay alive without a browser or VOICE_ORIGIN", mode)
		}
	}
	if runsAsServer("", []string{"soundisle"}) || !runsAsServer("https://example.org", nil) {
		t.Fatal("incorrect desktop or web server lifetime")
	}
}

func TestPublicAddress(t *testing.T) {
	t.Setenv("VOICE_IP", "203.0.113.25")
	setup()
	pc, e := api.NewPeerConnection(webrtc.Configuration{})
	if e != nil {
		t.Fatal(e)
	}
	defer pc.Close()
	pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio)
	offer, e := pc.CreateOffer(nil)
	if e != nil {
		t.Fatal(e)
	}
	desc := localSDP(pc, offer)
	if desc == nil || !strings.Contains(desc.SDP, "203.0.113.25 17838 typ host") {
		t.Fatal("ICE address mismatch", desc)
	}
}
func TestHostAndInvite(t *testing.T) {
	old, oldPin := origin, pin
	defer func() { origin = old; pin = oldPin }()
	origin = "https://voice.example.com"
	pin = "test-setting-only"
	ts := httptest.NewServer(handler("voice.example.com"))
	defer ts.Close()
	dial := func() *websocket.Conn {
		c, _, e := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ts.URL, "http")+"/ws", http.Header{"Host": {"voice.example.com"}, "Origin": {origin}})
		if e != nil {
			t.Fatal(e)
		}
		var hi M
		if c.ReadJSON(&hi) != nil || hi["desktop"] != false || hi["public"] != true {
			t.Fatal(hi)
		}
		return c
	}
	u := dial()
	defer u.Close()
	u.WriteJSON(M{"t": "create", "pin": "wrong"})
	var m M
	u.ReadJSON(&m)
	if m["t"] != "error" {
		t.Fatal(m)
	}
	u.WriteJSON(M{"t": "create", "pin": pin})
	u.ReadJSON(&m)
	if m["t"] != "joined" {
		t.Fatal(m)
	}
	v := dial()
	defer v.Close()
	v.WriteJSON(M{"t": "join", "code": m["code"]})
	var j M
	v.ReadJSON(&j)
	if j["t"] != "joined" {
		t.Fatal(j)
	}
}

func TestSquadNames(t *testing.T) {
	owner := &User{Person: Person{ID: "owner"}, desk: true, q: make(chan any, 32)}
	guest := &User{Person: Person{ID: "guest"}, q: make(chan any, 32)}
	owner.handle(Message{T: "create"})
	defer delete(rooms, owner.room.code)
	greeting := (<-owner.q).(M)
	if len(greeting["names"].([squadCount]string)) != 5 || greeting["manager"] == nil {
		t.Fatal(greeting)
	}
	guest.handle(Message{T: "join", Code: owner.room.code, Person: Person{Ch: 4}})
	if (<-guest.q).(M)["manager"] != nil || guest.Ch != 4 {
		t.Fatal("guest permissions or team")
	}
	<-owner.q
	change := Message{T: "rename", Person: Person{Ch: 4}, Text: "竞速组"}
	guest.handle(change)
	if (<-guest.q).(M)["t"] != "error" {
		t.Fatal("guest rename")
	}
	owner.handle(change)
	for _, user := range []*User{owner, guest} {
		if (<-user.q).(M)["names"].([5]string)[4] != "竞速组" {
			t.Fatal("update")
		}
	}
	change.Ch = 1
	owner.handle(change)
	if (<-owner.q).(M)["t"] != "error" {
		t.Fatal("duplicate name")
	}
	change.Ch = 5
	owner.handle(change)
	if (<-owner.q).(M)["t"] != "error" {
		t.Fatal("sixth team")
	}
	owner.handle(Message{T: "leave"})
	owner.handle(Message{T: "join", Code: guest.room.code, Manager: greeting["manager"].(string)})
	if (<-owner.q).(M)["manager"] != greeting["manager"] {
		t.Fatal("reconnect")
	}
}
