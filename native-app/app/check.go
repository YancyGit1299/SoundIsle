package main

import (
	"fmt"
	"github.com/gorilla/websocket"
	"net"
	"net/http"
	"time"
)

func localCheck() (err error) {
	defer func() {
		if e := recover(); e != nil {
			err = fmt.Errorf("%v", e)
		}
	}()
	must := func(e error) {
		if e != nil {
			panic(e)
		}
	}
	origin = ""
	host := "127.0.0.1:17836"
	l, e := net.Listen("tcp4", host)
	must(e)
	defer l.Close()
	setup()
	go serve(l, host)
	client := http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}
	res, e := client.Get(local + "/")
	must(e)
	res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", res.StatusCode)
	}
	fmt.Println("通过 · 网页服务和媒体转发组件启动正常")
	read := func(c *websocket.Conn, want string) M {
		var m M
		c.SetReadDeadline(time.Now().Add(4 * time.Second))
		must(c.ReadJSON(&m))
		if m["t"] != want {
			panic(fmt.Sprintf("期望 %s，收到 %v", want, m["t"]))
		}
		return m
	}
	dial := func() *websocket.Conn {
		dialer := websocket.Dialer{HandshakeTimeout: 4 * time.Second}
		c, _, e := dialer.Dial("ws://"+host+"/ws", http.Header{"Origin": {local}})
		must(e)
		read(c, "hello")
		return c
	}
	a := dial()
	defer a.Close()
	b := dial()
	defer b.Close()
	must(a.WriteJSON(M{"t": "create", "name": "房主"}))
	room := read(a, "joined")
	if len(room["names"].([]any)) != squadCount {
		return fmt.Errorf("小队数量异常")
	}
	must(b.WriteJSON(M{"t": "join", "name": "队友", "code": room["code"], "ch": 4}))
	read(b, "joined")
	read(a, "peer")
	fmt.Println("通过 · 创建房间、5 个小队和第二位成员加入")
	must(a.WriteJSON(M{"t": "rename", "ch": 4, "text": "训练小队"}))
	read(a, "squads")
	if read(b, "squads")["names"].([]any)[4] != "训练小队" {
		return fmt.Errorf("队名未同步")
	}
	fmt.Println("通过 · 队名同步")
	fmt.Println("自检通过，测试服务已结束。未测试公网连通性和实际通话。")
	return nil
}
