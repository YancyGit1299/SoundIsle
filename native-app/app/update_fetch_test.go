package main

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var updateFetchProgressLineRE = regexp.MustCompile(`^P [0-9]+ -?[0-9]+$`)

func runUpdateFetchForTest(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := runUpdateFetchCLI(args, &stdout, &stderr)
	return code, stdout.String(), stderr.String()
}

func updateFetchProgressLines(t *testing.T, stdout string) [][2]int64 {
	t.Helper()
	lines := strings.Split(strings.TrimSpace(stdout), "\n")
	var out [][2]int64
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if !updateFetchProgressLineRE.MatchString(line) {
			t.Fatalf("unexpected stdout line %q", line)
		}
		var done, total int64
		if _, err := fmt.Sscanf(line, "P %d %d", &done, &total); err != nil {
			t.Fatalf("cannot parse progress line %q: %v", line, err)
		}
		out = append(out, [2]int64{done, total})
	}
	return out
}

func dirEntries(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir(%s): %v", dir, err)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

func TestUpdateFetchURLPolicy(t *testing.T) {
	cases := []struct {
		name     string
		url      string
		allowEnv string
		ok       bool
	}{
		{"https primary", "https://wwryuyin.online/updates/native/latest.json", "", true},
		{"https github", "https://github.com/YancyGit1299/SoundIsle/releases/latest/download/native-update.json", "", true},
		{"https with env", "https://example.com/a.zip", "1", true},
		{"plain http public", "http://example.com/a.zip", "", false},
		{"plain http public with env", "http://example.com/a.zip", "1", false},
		{"plain http loopback without env", "http://127.0.0.1:8080/a.zip", "", false},
		{"plain http loopback with other env", "http://127.0.0.1:8080/a.zip", "true", false},
		{"plain http loopback", "http://127.0.0.1:8080/a.zip", "1", true},
		{"plain http localhost", "http://localhost:8080/a.zip", "1", true},
		{"plain http ipv6 loopback", "http://[::1]:8080/a.zip", "1", true},
		{"plain http loopback-lookalike host", "http://127.0.0.1.evil.example/a.zip", "1", false},
		{"plain http localhost-lookalike host", "http://localhost.evil.example/a.zip", "1", false},
		{"plain http unspecified host", "http://0.0.0.0:8080/a.zip", "1", false},
		{"ftp scheme", "ftp://example.com/a.zip", "1", false},
		{"file scheme", "file:///C:/Windows/win.ini", "1", false},
		{"missing host", "https://", "", false},
		{"not a url", "not a url", "1", false},
		{"empty", "", "1", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv(updateFetchAllowLoopbackEnv, c.allowEnv)
			u, err := updateFetchURLAllowed(c.url)
			if c.ok {
				if err != nil {
					t.Fatalf("expected %q to be allowed, got %v", c.url, err)
				}
				if u == nil {
					t.Fatalf("expected parsed URL for %q", c.url)
				}
				return
			}
			if err == nil {
				t.Fatalf("expected %q to be rejected", c.url)
			}
		})
	}
}

func TestUpdateFetchProgressRateLimit(t *testing.T) {
	var buf bytes.Buffer
	base := time.Unix(1700000000, 0)
	now := base
	p := &updateFetchProgress{out: &buf, total: 100, now: func() time.Time { return now }}
	p.emit(0, true) // first line always emitted
	p.emit(10, false)
	now = base.Add(100 * time.Millisecond)
	p.emit(20, false)
	now = base.Add(299 * time.Millisecond)
	p.emit(30, false)
	now = base.Add(300 * time.Millisecond)
	p.emit(40, false) // 300 ms after the first line -> emitted
	now = base.Add(350 * time.Millisecond)
	p.emit(50, false)
	now = base.Add(360 * time.Millisecond)
	p.emit(60, true) // final line is forced
	got := strings.TrimSpace(buf.String())
	want := "P 0 100\nP 40 100\nP 60 100"
	if got != want {
		t.Fatalf("progress output = %q, want %q", got, want)
	}
}

func TestUpdateFetchSuccessAndAtomicRename(t *testing.T) {
	payload := bytes.Repeat([]byte("SoundIsle update payload 0123456789\n"), 4096)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/payload.zip" {
			http.NotFound(w, r)
			return
		}
		if ua := r.Header.Get("User-Agent"); ua != updateFetchUserAgent {
			t.Errorf("unexpected User-Agent %q", ua)
		}
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		_, _ = w.Write(payload)
	}))
	defer srv.Close()
	t.Setenv(updateFetchAllowLoopbackEnv, "1")

	// Parent directories are created, the destination is replaced atomically
	// and no temp file is left behind.
	root := t.TempDir()
	out := filepath.Join(root, "nested", "dir", "payload.zip")
	if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(out, []byte("old-content"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr := runUpdateFetchForTest(t, srv.URL+"/payload.zip", out, "10", strconv.Itoa(len(payload)))
	if code != updateFetchExitOK {
		t.Fatalf("exit=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	got, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("downloaded %d bytes, want %d identical bytes", len(got), len(payload))
	}
	lines := updateFetchProgressLines(t, stdout)
	if len(lines) < 2 {
		t.Fatalf("expected progress lines, got %q", stdout)
	}
	last := lines[len(lines)-1]
	if last[0] != int64(len(payload)) || last[1] != int64(len(payload)) {
		t.Fatalf("last progress line = %v, want done=total=%d", last, len(payload))
	}
	entries := dirEntries(t, filepath.Dir(out))
	if len(entries) != 1 || entries[0] != "payload.zip" {
		t.Fatalf("unexpected files after success: %v", entries)
	}

	// A fresh nested destination (parent does not exist yet) also works.
	out2 := filepath.Join(root, "brand", "new", "dir", "payload.zip")
	code, _, stderr = runUpdateFetchForTest(t, srv.URL+"/payload.zip", out2)
	if code != updateFetchExitOK {
		t.Fatalf("nested fetch exit=%d stderr=%q", code, stderr)
	}
	got, err = os.ReadFile(out2)
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("nested fetch bytes mismatch: %v", err)
	}
}

func TestUpdateFetchHTTPStatusFailure(t *testing.T) {
	for _, status := range []int{404, 500, 403} {
		t.Run(fmt.Sprintf("HTTP %d", status), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Error(w, "status fixture", status)
			}))
			defer srv.Close()
			t.Setenv(updateFetchAllowLoopbackEnv, "1")
			dir := t.TempDir()
			out := filepath.Join(dir, "out.zip")
			code, stdout, stderr := runUpdateFetchForTest(t, srv.URL+"/x.zip", out)
			if code != updateFetchExitNetwork {
				t.Fatalf("exit=%d stdout=%q stderr=%q", code, stdout, stderr)
			}
			want := fmt.Sprintf("HTTP %d", status)
			if !strings.Contains(stderr, want) {
				t.Fatalf("stderr %q does not mention %q", stderr, want)
			}
			if entries := dirEntries(t, dir); len(entries) != 0 {
				t.Fatalf("unexpected files after HTTP failure: %v", entries)
			}
		})
	}
}

func TestUpdateFetchNetworkFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	deadURL := srv.URL + "/latest.json"
	srv.Close()
	t.Setenv(updateFetchAllowLoopbackEnv, "1")
	dir := t.TempDir()
	out := filepath.Join(dir, "out.bin")
	code, stdout, stderr := runUpdateFetchForTest(t, deadURL, out)
	if code != updateFetchExitNetwork {
		t.Fatalf("exit=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	if strings.TrimSpace(stderr) == "" {
		t.Fatal("expected a stderr message for a refused connection")
	}
	if strings.TrimSpace(stdout) != "" {
		t.Fatalf("expected no progress output before a connection, got %q", stdout)
	}
	if entries := dirEntries(t, dir); len(entries) != 0 {
		t.Fatalf("unexpected files after network failure: %v", entries)
	}
}

// The helper must keep Go's default certificate verification: a self-signed
// test certificate is rejected even though the URL is HTTPS.
func TestUpdateFetchVerifiesTLS(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("should not be trusted"))
	}))
	defer srv.Close()
	dir := t.TempDir()
	out := filepath.Join(dir, "out.bin")
	code, stdout, stderr := runUpdateFetchForTest(t, srv.URL+"/x.bin", out, "5")
	if code != updateFetchExitNetwork {
		t.Fatalf("exit=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	if !strings.Contains(strings.ToLower(stderr), "certificate") && !strings.Contains(strings.ToLower(stderr), "x509") {
		t.Fatalf("expected certificate verification error, got %q", stderr)
	}
	if entries := dirEntries(t, dir); len(entries) != 0 {
		t.Fatalf("unexpected files after TLS failure: %v", entries)
	}
}

func TestUpdateFetchOversizeRejected(t *testing.T) {
	payload := bytes.Repeat([]byte("x"), 64*1024)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/chunked" {
			flusher, _ := w.(http.Flusher)
			for i := 0; i < 4; i++ {
				_, _ = w.Write(payload[i*16*1024 : (i+1)*16*1024])
				if flusher != nil {
					flusher.Flush()
				}
			}
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		_, _ = w.Write(payload)
	}))
	defer srv.Close()
	t.Setenv(updateFetchAllowLoopbackEnv, "1")
	for _, path := range []string{"/length", "/chunked"} {
		t.Run(strings.TrimPrefix(path, "/"), func(t *testing.T) {
			dir := t.TempDir()
			out := filepath.Join(dir, "out.zip")
			if err := os.WriteFile(out, []byte("old-content"), 0o600); err != nil {
				t.Fatal(err)
			}
			code, stdout, stderr := runUpdateFetchForTest(t, srv.URL+path, out, "10", "4096")
			if code != updateFetchExitFile {
				t.Fatalf("exit=%d stdout=%q stderr=%q", code, stdout, stderr)
			}
			if !strings.Contains(stderr, "too large") {
				t.Fatalf("stderr %q does not mention size limit", stderr)
			}
			got, err := os.ReadFile(out)
			if err != nil || string(got) != "old-content" {
				t.Fatalf("existing destination was modified on oversize failure: %q, %v", string(got), err)
			}
			entries := dirEntries(t, dir)
			if len(entries) != 1 || entries[0] != "out.zip" {
				t.Fatalf("unexpected files after oversize failure: %v", entries)
			}
		})
	}
}

func TestUpdateFetchRedirectPolicy(t *testing.T) {
	var publicHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/to-public-http":
			http.Redirect(w, r, "http://example.com/evil.zip", http.StatusFound)
		case "/loop":
			http.Redirect(w, r, "/loop", http.StatusFound)
		case "/to-ok":
			http.Redirect(w, r, "/final", http.StatusFound)
		default:
			atomic.AddInt32(&publicHits, 1)
			_, _ = w.Write([]byte("ok"))
		}
	}))
	defer srv.Close()
	t.Setenv(updateFetchAllowLoopbackEnv, "1")
	dir := t.TempDir()

	code, _, stderr := runUpdateFetchForTest(t, srv.URL+"/to-public-http", filepath.Join(dir, "a.bin"))
	if code != updateFetchExitNetwork {
		t.Fatalf("redirect to public HTTP: exit=%d stderr=%q", code, stderr)
	}
	if !strings.Contains(stderr, "redirect") {
		t.Fatalf("expected redirect error, got %q", stderr)
	}
	if entries := dirEntries(t, dir); len(entries) != 0 {
		t.Fatalf("unexpected files after blocked redirect: %v", entries)
	}

	code, _, stderr = runUpdateFetchForTest(t, srv.URL+"/loop", filepath.Join(dir, "b.bin"))
	if code != updateFetchExitNetwork {
		t.Fatalf("redirect loop: exit=%d stderr=%q", code, stderr)
	}
	if !strings.Contains(stderr, "redirect") {
		t.Fatalf("expected redirect limit error, got %q", stderr)
	}
	if entries := dirEntries(t, dir); len(entries) != 0 {
		t.Fatalf("unexpected files after redirect loop: %v", entries)
	}

	// An allowed loopback redirect still works.
	out := filepath.Join(dir, "c.bin")
	code, _, stderr = runUpdateFetchForTest(t, srv.URL+"/to-ok", out)
	if code != updateFetchExitOK {
		t.Fatalf("allowed redirect: exit=%d stderr=%q", code, stderr)
	}
	if got, err := os.ReadFile(out); err != nil || string(got) != "ok" {
		t.Fatalf("allowed redirect body = %q, %v", string(got), err)
	}
}

func TestUpdateFetchProgressHTTP(t *testing.T) {
	const chunks = 6
	chunk := bytes.Repeat([]byte("a"), 8192)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, _ := w.(http.Flusher)
		if r.URL.Path == "/known" {
			w.Header().Set("Content-Length", strconv.Itoa(len(chunk)*chunks))
		}
		for i := 0; i < chunks; i++ {
			_, _ = w.Write(chunk)
			if flusher != nil {
				flusher.Flush()
			}
			time.Sleep(120 * time.Millisecond)
		}
	}))
	defer srv.Close()
	t.Setenv(updateFetchAllowLoopbackEnv, "1")
	wantBytes := int64(len(chunk) * chunks)
	for _, tc := range []struct {
		path      string
		wantTotal int64
	}{
		{"/known", wantBytes},
		{"/unknown", -1},
	} {
		t.Run(strings.TrimPrefix(tc.path, "/"), func(t *testing.T) {
			dir := t.TempDir()
			out := filepath.Join(dir, "p.bin")
			code, stdout, stderr := runUpdateFetchForTest(t, srv.URL+tc.path, out, "10", strconv.FormatInt(wantBytes+10, 10))
			if code != updateFetchExitOK {
				t.Fatalf("exit=%d stdout=%q stderr=%q", code, stdout, stderr)
			}
			info, err := os.Stat(out)
			if err != nil || info.Size() != wantBytes {
				t.Fatalf("size=%v err=%v want %d", info, err, wantBytes)
			}
			lines := updateFetchProgressLines(t, stdout)
			if len(lines) < 2 || len(lines) > 10 {
				t.Fatalf("expected a throttled set of progress lines, got %q", stdout)
			}
			last := lines[len(lines)-1]
			if last[0] != wantBytes || last[1] != tc.wantTotal {
				t.Fatalf("last progress line = %v, want done=%d total=%d", last, wantBytes, tc.wantTotal)
			}
			for _, l := range lines {
				if l[1] != tc.wantTotal {
					t.Fatalf("progress line %v has total %d, want %d", l, l[1], tc.wantTotal)
				}
				if l[0] < 0 || l[0] > wantBytes {
					t.Fatalf("progress line %v has out-of-range done", l)
				}
			}
		})
	}
}

func TestUpdateFetchCLIArguments(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	defer srv.Close()
	t.Setenv(updateFetchAllowLoopbackEnv, "1")
	dir := t.TempDir()
	validOut := filepath.Join(dir, "ok.bin")
	cases := []struct {
		name string
		args []string
	}{
		{"no args", nil},
		{"one arg", []string{srv.URL}},
		{"too many args", []string{srv.URL, validOut, "5", "100", "extra"}},
		{"bad timeout", []string{srv.URL, validOut, "abc"}},
		{"zero timeout", []string{srv.URL, validOut, "0"}},
		{"negative timeout", []string{srv.URL, validOut, "-3"}},
		{"huge timeout", []string{srv.URL, validOut, "99999"}},
		{"bad maxBytes", []string{srv.URL, validOut, "5", "abc"}},
		{"zero maxBytes", []string{srv.URL, validOut, "5", "0"}},
		{"negative maxBytes", []string{srv.URL, validOut, "5", "-1"}},
		{"huge maxBytes", []string{srv.URL, validOut, "5", "999999999999"}},
		{"http public host", []string{"http://example.com/x.zip", validOut}},
		{"ftp scheme", []string{"ftp://example.com/x.zip", validOut}},
		{"file scheme", []string{"file:///C:/Windows/win.ini", validOut}},
		{"empty output", []string{srv.URL, ""}},
		{"output is directory", []string{srv.URL, dir}},
		{"output trailing separator", []string{srv.URL, validOut + string(os.PathSeparator)}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			code, stdout, stderr := runUpdateFetchForTest(t, c.args...)
			if code != updateFetchExitUsage {
				t.Fatalf("exit=%d stdout=%q stderr=%q", code, stdout, stderr)
			}
			if strings.TrimSpace(stderr) == "" {
				t.Fatal("expected an error message on stderr")
			}
			if strings.TrimSpace(stdout) != "" {
				t.Fatalf("unexpected stdout on invalid arguments: %q", stdout)
			}
		})
	}
	if entries := dirEntries(t, dir); len(entries) != 0 {
		t.Fatalf("invalid invocations wrote files: %v", entries)
	}
}

func TestUpdateFetchOutputErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	defer srv.Close()
	t.Setenv(updateFetchAllowLoopbackEnv, "1")
	dir := t.TempDir()
	blocker := filepath.Join(dir, "blocker")
	if err := os.WriteFile(blocker, []byte("i am a file"), 0o600); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(blocker, "cannot-create", "out.bin")
	code, stdout, stderr := runUpdateFetchForTest(t, srv.URL+"/x", out)
	if code != updateFetchExitFile {
		t.Fatalf("exit=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	if strings.TrimSpace(stderr) == "" {
		t.Fatal("expected stderr message when the output directory cannot be created")
	}
	if strings.TrimSpace(stdout) != "" {
		t.Fatalf("unexpected progress output before output path failure: %q", stdout)
	}
}
