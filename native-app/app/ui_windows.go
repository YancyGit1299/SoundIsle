package main

import (
	"os"
	"os/exec"
	"syscall"
	"unsafe"
)

const native = true

var ui = syscall.NewLazyDLL("user32.dll")
var key = ui.NewProc("GetAsyncKeyState")

func rightCtrl() bool { v, _, _ := key.Call(0xA3); return v&0x8000 != 0 }
func problem(s string) {
	msg, _ := syscall.UTF16PtrFromString("声岛启动失败，请检查端口。\n" + s)
	ui.NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(msg)), 0, 16)
}
func openApp() {
	for _, p := range []string{os.Getenv("PROGRAMFILES") + "/Google/Chrome/Application/chrome.exe", os.Getenv("PROGRAMFILES(X86)") + "/Microsoft/Edge/Application/msedge.exe", os.Getenv("LOCALAPPDATA") + "/Google/Chrome/Application/chrome.exe"} {
		if _, e := os.Stat(p); e == nil && exec.Command(p, "--app="+local, "--window-size=1210,840").Start() == nil {
			return
		}
	}
	exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", local).Start()
}
