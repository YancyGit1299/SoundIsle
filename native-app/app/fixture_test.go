package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestNativeLoop(t *testing.T) {
	if os.Getenv("SOUNDISLE_QA") != "1" {
		t.Skip()
	}
	dir := t.TempDir()
	t.Setenv("VOICE_IP", "127.0.0.1")
	t.Setenv("STATE_DIRECTORY", dir)
	checkOnly = true
	clubMode = true
	serverMode = true
	go startClub()
	path := filepath.Join(dir, "guest.team")
	for i := 0; i < 100; i++ {
		if b, e := os.ReadFile(filepath.Join(dir, "team.json")); e == nil {
			if e = os.WriteFile(path, b, 0600); e != nil {
				t.Fatal(e)
			}
			break
		}
		time.Sleep(time.Millisecond * 30)
	}
	script := "native/qa.py"
	if _, e := os.Stat(script); e != nil {
		script = "../native/qa.py"
	}
	cmd := exec.Command("python", "-X", "utf8", script, path)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if e := cmd.Run(); e != nil {
		t.Fatal(e)
	}
}
