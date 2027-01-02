package main

// rc.18: update fetch helper mode.
//
// The Windows app's updater (native/UpdateClient.cs) normally downloads update
// manifests and packages with HttpWebRequest. On some Windows machines
// Schannel resets TLS connections to the primary update host during the
// handshake, while Go's TLS stack still works. The already-shipped Go core is
// therefore also usable as a tiny fetch helper:
//
//	SoundCore.exe --fetch <url> <outputPath> [timeoutSeconds] [maxBytes]
//
// The mode is handled at the very start of main(), before any UI/server state
// is created, and exits with:
//
//	0 success
//	2 bad arguments / unsafe URL / unsafe output path
//	3 network, TLS, redirect or HTTP status failure
//	4 local file failure or response larger than maxBytes
//
// Progress lines on stdout: "P <done> <total>" (total -1 when unknown), at
// most every ~300 ms and once at the end. Errors are one concise line on
// stderr. Downloads stream to "<outputPath>.tmp" in the destination directory
// and are atomically renamed into place; the temporary file is removed on
// error. HTTPS is required; plain HTTP is only accepted for loopback hosts
// when SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP=1, matching the C# updater's
// test-only override.

import (
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	updateFetchAllowLoopbackEnv = "SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP"
	updateFetchUserAgent        = "SoundIsleUpdater/1.0"
	updateFetchDefaultTimeout   = 20 // seconds
	updateFetchMaxTimeout       = 3600
	updateFetchDefaultMaxBytes  = 160 << 20 // 160 MiB, enough for a full package
	updateFetchMaxAllowedBytes  = 1 << 30   // upper bound accepted for the optional maxBytes arg
	updateFetchMaxRedirects     = 10
	updateFetchProgressInterval = 300 * time.Millisecond
)

const (
	updateFetchExitOK      = 0
	updateFetchExitUsage   = 2
	updateFetchExitNetwork = 3
	updateFetchExitFile    = 4
)

// updateFetchURLAllowed validates the URL policy without touching the network.
// It returns the parsed URL on success and a concise error otherwise.
func updateFetchURLAllowed(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, errors.New("invalid URL")
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return nil, fmt.Errorf("unsupported URL scheme %q", u.Scheme)
	}
	host := u.Hostname()
	if host == "" {
		return nil, errors.New("URL has no host")
	}
	if u.Scheme == "http" {
		if os.Getenv(updateFetchAllowLoopbackEnv) != "1" || !updateFetchIsLoopbackHost(host) {
			return nil, errors.New("only HTTPS URLs are allowed")
		}
	}
	return u, nil
}

func updateFetchIsLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback()
	}
	return false
}

// updateFetchValidateOutput resolves the output path and refuses directories
// or paths that cannot name a file. The absolute form is used so the temp
// file is always created next to the destination (same volume for rename).
func updateFetchValidateOutput(path string) (string, error) {
	if path == "" {
		return "", errors.New("empty output path")
	}
	if os.IsPathSeparator(path[len(path)-1]) {
		return "", errors.New("output path is a directory")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", errors.New("invalid output path")
	}
	if info, err := os.Stat(abs); err == nil && info.IsDir() {
		return "", errors.New("output path is a directory")
	}
	return abs, nil
}

// updateFetchSanitizeError keeps helper error output to one short line.
func updateFetchSanitizeError(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) && ue.Err != nil {
		err = ue.Err
	}
	s := err.Error()
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.TrimSpace(s)
	if len(s) > 300 {
		s = s[:300] + "..."
	}
	return s
}

// updateFetchProgress emits throttled "P <done> <total>" lines. The clock is a
// field so tests can exercise the rate limit without sleeping.
type updateFetchProgress struct {
	out   io.Writer
	total int64
	last  time.Time
	now   func() time.Time
}

func (p *updateFetchProgress) emit(done int64, force bool) {
	now := p.now()
	if !force && !p.last.IsZero() && now.Sub(p.last) < updateFetchProgressInterval {
		return
	}
	p.last = now
	fmt.Fprintf(p.out, "P %d %d\n", done, p.total)
}

// updateFetchClient builds a Go-TLS HTTP client (default certificate
// verification, env proxy support) whose redirects stay inside the same URL
// policy and are limited to updateFetchMaxRedirects.
func updateFetchClient(timeout time.Duration) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	return &http.Client{
		Transport: transport,
		Timeout:   timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= updateFetchMaxRedirects {
				return fmt.Errorf("stopped after %d redirects", updateFetchMaxRedirects)
			}
			if _, err := updateFetchURLAllowed(req.URL.String()); err != nil {
				return fmt.Errorf("redirect target not allowed: %v", err)
			}
			return nil
		},
	}
}

func updateFetchDownload(rawURL, outputPath string, timeout time.Duration, maxBytes int64, stdout, stderr io.Writer) int {
	u, err := updateFetchURLAllowed(rawURL)
	if err != nil {
		fmt.Fprintln(stderr, "fetch:", err)
		return updateFetchExitUsage
	}
	out, err := updateFetchValidateOutput(outputPath)
	if err != nil {
		fmt.Fprintln(stderr, "fetch:", err)
		return updateFetchExitUsage
	}
	dir := filepath.Dir(out)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		fmt.Fprintf(stderr, "fetch: cannot create output directory: %v\n", updateFetchSanitizeError(err))
		return updateFetchExitFile
	}
	req, err := http.NewRequest(http.MethodGet, u.String(), nil)
	if err != nil {
		fmt.Fprintf(stderr, "fetch: invalid URL: %v\n", updateFetchSanitizeError(err))
		return updateFetchExitUsage
	}
	req.Header.Set("User-Agent", updateFetchUserAgent)
	req.Header.Set("Accept", "*/*")
	req.Header.Set("Cache-Control", "no-cache")
	resp, err := updateFetchClient(timeout).Do(req)
	if err != nil {
		fmt.Fprintf(stderr, "fetch: request failed: %v\n", updateFetchSanitizeError(err))
		return updateFetchExitNetwork
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		fmt.Fprintf(stderr, "fetch: HTTP %d\n", resp.StatusCode)
		return updateFetchExitNetwork
	}
	if resp.ContentLength > maxBytes {
		fmt.Fprintf(stderr, "fetch: response too large (%d bytes, limit %d)\n", resp.ContentLength, maxBytes)
		return updateFetchExitFile
	}
	total := resp.ContentLength
	if total < 0 {
		total = -1
	}
	tmp := out + ".tmp"
	_ = os.Remove(tmp) // stale temp from an interrupted earlier run
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		fmt.Fprintf(stderr, "fetch: cannot create temp file: %v\n", updateFetchSanitizeError(err))
		return updateFetchExitFile
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = f.Close()
			_ = os.Remove(tmp)
		}
	}()

	progress := &updateFetchProgress{out: stdout, total: total, now: time.Now}
	progress.emit(0, true)
	buf := make([]byte, 128*1024)
	var done int64
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if done+int64(n) > maxBytes {
				fmt.Fprintf(stderr, "fetch: response too large (limit %d bytes)\n", maxBytes)
				return updateFetchExitFile
			}
			if _, werr := f.Write(buf[:n]); werr != nil {
				fmt.Fprintf(stderr, "fetch: write failed: %v\n", updateFetchSanitizeError(werr))
				return updateFetchExitFile
			}
			done += int64(n)
			progress.emit(done, false)
		}
		if rerr != nil {
			if rerr == io.EOF {
				break
			}
			fmt.Fprintf(stderr, "fetch: read failed: %v\n", updateFetchSanitizeError(rerr))
			return updateFetchExitNetwork
		}
	}
	progress.emit(done, true)
	if err := f.Sync(); err != nil {
		fmt.Fprintf(stderr, "fetch: sync failed: %v\n", updateFetchSanitizeError(err))
		return updateFetchExitFile
	}
	if err := f.Close(); err != nil {
		fmt.Fprintf(stderr, "fetch: close failed: %v\n", updateFetchSanitizeError(err))
		return updateFetchExitFile
	}
	if err := os.Rename(tmp, out); err != nil {
		fmt.Fprintf(stderr, "fetch: rename failed: %v\n", updateFetchSanitizeError(err))
		return updateFetchExitFile
	}
	cleanup = false
	return updateFetchExitOK
}

// runUpdateFetchCLI implements `--fetch <url> <outputPath> [timeoutSeconds]
// [maxBytes]`. It never calls os.Exit; main does that with the returned code.
func runUpdateFetchCLI(args []string, stdout, stderr io.Writer) int {
	if len(args) < 2 || len(args) > 4 {
		fmt.Fprintln(stderr, "usage: SoundCore --fetch <url> <outputPath> [timeoutSeconds] [maxBytes]")
		return updateFetchExitUsage
	}
	timeout := updateFetchDefaultTimeout * time.Second
	if len(args) >= 3 {
		secs, err := strconv.Atoi(args[2])
		if err != nil || secs < 1 || secs > updateFetchMaxTimeout {
			fmt.Fprintf(stderr, "fetch: invalid timeout seconds (1..%d)\n", updateFetchMaxTimeout)
			return updateFetchExitUsage
		}
		timeout = time.Duration(secs) * time.Second
	}
	maxBytes := int64(updateFetchDefaultMaxBytes)
	if len(args) == 4 {
		v, err := strconv.ParseInt(args[3], 10, 64)
		if err != nil || v < 1 || v > updateFetchMaxAllowedBytes {
			fmt.Fprintf(stderr, "fetch: invalid maxBytes (1..%d)\n", updateFetchMaxAllowedBytes)
			return updateFetchExitUsage
		}
		maxBytes = v
	}
	return updateFetchDownload(args[0], args[1], timeout, maxBytes, stdout, stderr)
}
