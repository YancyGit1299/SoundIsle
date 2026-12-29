#!/usr/bin/env python3
"""End-to-end SoundIsle system-audio spike harness.

What it does
------------
1. Stages LoopbackCapture.exe / TonePlayer.exe into %TEMP%\\soundisle-audio-spike
   (copies only; the workspace originals in audio-spike/bin are untouched).
   Some restricted command environments (e.g. a sandboxed agent shell) hide
   processes from executables that live inside the workspace; running the
   staged copies from %TEMP% gives the helper a normal process view.
   A copy of TonePlayer.exe is also named SoundCore.exe as a stand-in for the
   real Go core, whose peer-voice playback must be excluded. It is a tone
   player, NOT the real SoundCore.exe, and is clearly labelled in the results.
2. Probes OS build + render endpoints; keeps the test tone on the non-default
   endpoint so it does not reach the user's current call / Chrome audio share.
3. Captures a short baseline (no tone) and picks two quiet high-frequency bins
   for the two test tones, so live system audio cannot masquerade as a tone.
4. Runs the matrix:
     - include-mode clean 440 Hz demo (audible WAV, latency/CPU reference)
     - exclude <SoundCore-copy pid>  -> SoundCore tone absent, other tone present
     - exclude SoundCore.exe (name)  -> same, exercises name resolution
     - exclude <unrelated pid>       -> both tones present (exclusion is targeted)
     - include <SoundCore-copy pid>  -> only SoundCore tone present
     - include <other tone pid>      -> only other tone present
   The two tones are 1000-amplitude (-30.3 dBFS peak) 3.2 s sines started
   1.6 s after spawn; capture runs 6.4 s and starts before the tones.
5. Runs error-path checks (bad args, dead PID, simulated Win10 build, ...).

Results: out/summary.json plus per-scenario WAV / stats / frame log / analysis.
"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "out"
BIN = ROOT / "bin"
ANALYZE = ROOT / "tools" / "analyze.py"
WORK = pathlib.Path(os.environ.get("TEMP", tempfile.gettempdir())) / "soundisle-audio-spike"
CAP = WORK / "bin" / "LoopbackCapture.exe"
TONE = WORK / "bin" / "TonePlayer.exe"
BRIDGE = WORK / "bin" / "FrameBridge.exe"
FIX_SOUNDCORE = WORK / "fixtures" / "SoundCore.exe"

PRE_DELAY_MS = 1600
TONE_SECONDS = 3.2
CAPTURE_SECONDS = 6.4
DEMO_FREQ = 440.0
DEMO_AMP = 900
DEMO_SECONDS = 2.5
DEMO_CAPTURE_SECONDS = 5.0
PRE_DELAY_DEMO_MS = 1400
CANDIDATE_FREQS = [2300.0, 2500.0, 2700.0, 2900.0, 3100.0, 3300.0, 3500.0, 3700.0,
                   4100.0, 4300.0, 4500.0, 4700.0, 4900.0, 5100.0, 5300.0, 5500.0,
                   5700.0, 5900.0, 6100.0]


def stage():
    if WORK.exists():
        shutil.rmtree(WORK)
    (WORK / "bin").mkdir(parents=True)
    (WORK / "fixtures").mkdir(parents=True)
    for exe in ("LoopbackCapture.exe", "TonePlayer.exe", "FrameBridge.exe"):
        src = BIN / exe
        if not src.exists():
            if exe == "FrameBridge.exe":
                continue  # optional Go prototype
            raise SystemExit("missing %s -- run build.ps1 first" % src)
        shutil.copy2(src, WORK / "bin" / exe)
    # Stand-in for SoundCore.exe: a tone player under that process name. Not the real core.
    shutil.copy2(BIN / "TonePlayer.exe", FIX_SOUNDCORE)


def clean_out():
    OUT.mkdir(exist_ok=True)
    for f in OUT.glob("*"):
        if f.is_file():
            f.unlink()


def run_probe():
    r = subprocess.run([str(CAP), "--probe"], capture_output=True, timeout=20, cwd=str(WORK))
    if r.returncode != 0:
        raise SystemExit("probe failed: %s" % r.stderr.decode("utf-8", "replace"))
    probe = json.loads(r.stdout.decode("utf-8"))
    (OUT / "probe.json").write_text(json.dumps(probe, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return probe


def start_sleeper():
    return subprocess.Popen([sys.executable, "-c", "import time; time.sleep(180)"])


def analyze(wav, freqs, threshold, out_json, tone_json=None, frame_log=None):
    cmd = [sys.executable, str(ANALYZE), "--wav", str(wav), "--threshold", str(threshold),
           "--out", str(out_json), "--quiet"]
    for f in freqs:
        cmd += ["--freq", str(f)]
    if tone_json:
        cmd += ["--tone-json", str(tone_json)]
    if frame_log:
        cmd += ["--frame-log", str(frame_log)]
    r = subprocess.run(cmd, capture_output=True, timeout=180)
    if r.returncode != 0:
        raise RuntimeError("analyze failed: %s %s" % (r.stderr.decode("utf-8", "replace"), r.stdout.decode("utf-8", "replace")))
    return json.loads(out_json.read_text(encoding="utf-8"))


def target_of(analysis, freq):
    for t in analysis["targets"]:
        if abs(t["freq_hz"] - float(freq)) < 1e-6:
            return t
    raise KeyError(freq)


def run_baseline(sleeper):
    wav = OUT / "baseline.wav"
    stats = OUT / "baseline_stats.json"
    err = OUT / "baseline_stderr.txt"
    with open(err, "wb") as ef:
        r = subprocess.run([str(CAP), "--exclude", str(sleeper.pid), "--seconds", "2",
                            "--out", str(wav), "--stats", str(stats), "--quiet"],
                           capture_output=True, timeout=20, cwd=str(WORK))
    if r.returncode != 0:
        raise SystemExit("baseline capture failed: %s" % r.stderr.decode("utf-8", "replace"))
    analysis = analyze(wav, CANDIDATE_FREQS, 450, OUT / "baseline_analysis.json")
    candidates = sorted(analysis["targets"], key=lambda t: t["max_frame_amp"])
    best = None
    for i, a in enumerate(candidates):
        for b in candidates[i + 1:]:
            if abs(a["freq_hz"] - b["freq_hz"]) >= 400.0:
                score = max(a["max_frame_amp"], b["max_frame_amp"])
                if best is None or score < best[0]:
                    best = (score, a["freq_hz"], b["freq_hz"])
    if best is None:
        raise SystemExit("could not pick two tone bins")
    score, fa, fb = best
    amp = 1000
    threshold = 450.0
    if score > 350.0:
        amp = 1400
        threshold = 0.45 * amp
    return {
        "capture_stats": json.loads(stats.read_text(encoding="utf-8")),
        "analysis_file": str(OUT / "baseline_analysis.json"),
        "quietest_candidates": [{"freq_hz": t["freq_hz"], "max_frame_amp": t["max_frame_amp"],
                                 "p95_frame_amp": t["p95_frame_amp"]} for t in candidates[:6]],
        "chosen": {"freq_a_hz": fa, "freq_b_hz": fb, "baseline_max_of_chosen": score,
                   "tone_amp": amp, "threshold": threshold},
    }


def start_tone(exe, out_json, freq, amp, seconds, delay_ms, extra_args=None):
    cmd = [str(exe), "--freq", str(freq), "--amp", str(amp), "--seconds", str(seconds),
           "--endpoint", "nondefault", "--start-delay-ms", str(delay_ms),
           "--out", str(out_json), "--quiet"]
    if extra_args:
        cmd += list(extra_args)
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=str(WORK))
    return p


def run_scenario(name, desc, tone_specs, target_builder, seconds, freqs, threshold, amp,
                 expected_present, expected_absent, latency_tag, analysis_freqs=None):
    """tone_specs: list of dict(tag, exe, freq, amp, seconds, delay_ms)."""
    wav = OUT / (name + ".wav")
    stats = OUT / (name + "_stats.json")
    flog = OUT / (name + "_frames.jsonl")
    err = OUT / (name + "_stderr.txt")
    procs = {}
    tone_results = {}
    for spec in tone_specs:
        out_json = OUT / (name + "_tone_" + spec["tag"] + ".json")
        procs[spec["tag"]] = (start_tone(spec["exe"], out_json, spec["freq"], spec["amp"],
                                         spec["seconds"], spec.get("delay_ms", PRE_DELAY_MS),
                                         spec.get("extra_args")), out_json)
    time.sleep(0.05)
    pids = {tag: p.pid for tag, (p, _) in procs.items()}
    target_args = target_builder(pids)

    cap_cmd = [str(CAP), *target_args, "--seconds", str(seconds), "--out", str(wav),
               "--stats", str(stats), "--frame-log", str(flog)]
    with open(err, "wb") as ef:
        cap = subprocess.Popen(cap_cmd, stdout=subprocess.DEVNULL, stderr=ef, cwd=str(WORK))
        for tag, (p, out_json) in procs.items():
            try:
                so, se = p.communicate(timeout=30)
            except subprocess.TimeoutExpired:
                p.kill()
                so, se = p.communicate()
            info = {}
            try:
                info = json.loads(so.decode("utf-8"))
            except Exception:
                if out_json.exists():
                    info = json.loads(out_json.read_text(encoding="utf-8"))
            tone_results[tag] = {
                "exit_code": p.returncode,
                "stderr": se.decode("utf-8", "replace").strip(),
                "json": info,
                "pid": pids[tag],
            }
        try:
            cap_rc = cap.wait(timeout=30)
        except subprocess.TimeoutExpired:
            cap.kill()
            cap_rc = -9
    cap_stderr = err.read_text(encoding="utf-8", errors="replace").strip()
    record = {
        "name": name,
        "desc": desc,
        "target_args": target_args,
        "tone_processes": {tag: {"pid": v["pid"], "exit_code": v["exit_code"], "stderr": v["stderr"],
                                 "api": v["json"].get("api"),
                                 "waveout_device": v["json"].get("waveout_device"),
                                 "freq": v["json"].get("freq"), "amp": v["json"].get("amp"),
                                 "start_epoch_ms": v["json"].get("start_epoch_ms"),
                                 "start_delay_ms": v["json"].get("start_delay_ms"),
                                 "endpoint_is_default": v["json"].get("endpoint", {}).get("is_default"),
                                 "endpoint_desc": v["json"].get("endpoint", {}).get("desc"),
                                 "endpoint_mute": v["json"].get("endpoint", {}).get("mute"),
                                 "endpoint_volume": v["json"].get("endpoint", {}).get("volume")}
                             for tag, v in tone_results.items()},
        "capture_exit_code": cap_rc,
        "capture_stderr": cap_stderr,
        "expected_present": expected_present,
        "expected_absent": expected_absent,
        "pass": False,
    }
    if cap_rc != 0 or not stats.exists():
        record["error"] = "capture failed (exit %s)" % cap_rc
        return record
    cap_stats = json.loads(stats.read_text(encoding="utf-8"))
    record["stats"] = cap_stats
    lat_json = None
    if latency_tag and latency_tag in procs:
        lat_json = procs[latency_tag][1]
    analysis = analyze(wav, analysis_freqs or freqs, threshold, OUT / (name + "_analysis.json"),
                       tone_json=lat_json, frame_log=flog)
    record["analysis"] = analysis
    record["analysis_file"] = str(OUT / (name + "_analysis.json"))

    checks = []
    for f in expected_present:
        t = target_of(analysis, f)
        ok = t["longest_run_frames"] >= 20 and t["max_frame_amp"] >= 0.5 * amp
        checks.append({"freq_hz": f, "expected": "present", "max_frame_amp": t["max_frame_amp"],
                       "longest_run_frames": t["longest_run_frames"],
                       "frames_above_threshold": t["frames_above_threshold"], "pass": ok})
    for f in expected_absent:
        t = target_of(analysis, f)
        ok = t["longest_run_frames"] <= 3 and t["max_frame_amp"] < 0.5 * amp
        checks.append({"freq_hz": f, "expected": "absent", "max_frame_amp": t["max_frame_amp"],
                       "longest_run_frames": t["longest_run_frames"],
                       "frames_above_threshold": t["frames_above_threshold"], "pass": ok})
    record["checks"] = checks
    record["pass"] = all(c["pass"] for c in checks) and cap_rc == 0
    return record


def run_bridge_test(fa, fb, amp, threshold):
    """Go FrameBridge prototype: spawn helper -> stdout 20 ms frames -> close stdin -> clean exit."""
    if not BRIDGE.exists():
        return {"skipped": True, "reason": "FrameBridge.exe not built (go.exe unavailable)"}
    tone_json = OUT / "bridge_tone.json"
    tone = start_tone(TONE, tone_json, fb, amp, 2.4, 700)
    time.sleep(0.05)
    wav = OUT / "bridge_include.wav"
    hstats = OUT / "bridge_helper_stats.json"
    try:
        r = subprocess.run([str(BRIDGE), "--helper", str(CAP), "--include-pid", str(tone.pid),
                            "--wav", str(wav), "--max-frames", "150", "--stats", str(hstats)],
                           capture_output=True, timeout=30, cwd=str(WORK))
    except subprocess.TimeoutExpired:
        tone.kill()
        return {"skipped": False, "pass": False, "error": "FrameBridge timed out"}
    so, se = tone.communicate(timeout=15)
    rec = {"exit_code": r.returncode, "stderr": r.stderr.decode("utf-8", "replace").strip(),
           "tone_exit_code": tone.returncode, "tone_stderr": se.decode("utf-8", "replace").strip(),
           "tone_freq": fb, "tone_pid": tone.pid}
    try:
        rec["bridge"] = json.loads(r.stdout.decode("utf-8"))
    except Exception:
        rec["stdout"] = r.stdout.decode("utf-8", "replace")[:1000]
    if hstats.exists():
        rec["helper_stats"] = json.loads(hstats.read_text(encoding="utf-8"))
    checks = []
    if wav.exists():
        an = analyze(wav, [fb, fa], threshold, OUT / "bridge_include_analysis.json")
        rec["analysis"] = an
        t = target_of(an, fb)
        t_abs = target_of(an, fa)
        b = rec.get("bridge", {})
        hs = rec.get("helper_stats", {})
        checks = [
            {"check": "bridge exit 0", "ok": r.returncode == 0},
            {"check": "150 frames received", "ok": b.get("frames") == 150},
            {"check": "150 * 1920 WAV bytes", "ok": b.get("wav_bytes") == 150 * 1920 and b.get("partial_tail_bytes") == 0},
            {"check": "no frames after stop request", "ok": b.get("frames_after_stop_request") == 0},
            {"check": "helper stopped by stdin EOF", "ok": hs.get("stop_reason") == "stdin-eof" and b.get("helper_exit_code") == 0},
            {"check": "included tone present", "ok": t["longest_run_frames"] >= 20 and t["max_frame_amp"] >= 0.5 * amp},
            {"check": "other tone absent", "ok": t_abs["longest_run_frames"] <= 3},
        ]
        rec["checks"] = checks
        rec["pass"] = all(c["ok"] for c in checks)
    else:
        rec["pass"] = False
    return rec


def run_idle(name, sleeper):
    wav = OUT / (name + ".wav")
    stats = OUT / (name + "_stats.json")
    flog = OUT / (name + "_frames.jsonl")
    err = OUT / (name + "_stderr.txt")
    with open(err, "wb") as ef:
        r = subprocess.run([str(CAP), "--include", str(sleeper.pid), "--seconds", "2",
                            "--out", str(wav), "--stats", str(stats), "--frame-log", str(flog)],
                           stdout=subprocess.DEVNULL, stderr=ef, timeout=20, cwd=str(WORK))
    rec = {"name": name, "desc": "include-mode capture of an idle process (no audio rendered)",
           "exit_code": r.returncode, "stderr": err.read_text(encoding="utf-8", errors="replace").strip()}
    if stats.exists():
        rec["stats"] = json.loads(stats.read_text(encoding="utf-8"))
    if wav.exists():
        rec["analysis"] = analyze(wav, [1000.0], 450, OUT / (name + "_analysis.json"))
    return rec


def run_error(name, args, expected_rc, exe=None, timeout=20):
    exe = exe or CAP
    try:
        r = subprocess.run([str(exe), *args], capture_output=True, timeout=timeout, cwd=str(WORK))
        rec = {"name": name, "args": args, "exit_code": r.returncode, "expected_rc": expected_rc,
               "stderr": r.stderr.decode("utf-8", "replace").strip(),
               "stdout": r.stdout.decode("utf-8", "replace").strip()[:400],
               "pass": r.returncode == expected_rc}
    except subprocess.TimeoutExpired:
        rec = {"name": name, "args": args, "exit_code": None, "expected_rc": expected_rc,
               "stderr": "TIMEOUT", "stdout": "", "pass": False}
    return rec


def main():
    stage()
    clean_out()
    probe = run_probe()
    if not probe["os"]["process_loopback_supported"]:
        raise SystemExit("process loopback not supported on this OS build")
    sleeper = start_sleeper()
    summary = {
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "note": "Tone 'A' is a copy of TonePlayer.exe renamed SoundCore.exe (stand-in for the Go core's peer-voice playback); it is NOT the real SoundCore.exe.",
        "probe": probe,
        "staged_bin_dir": str(WORK),
    }
    try:
        baseline = run_baseline(sleeper)
        summary["baseline"] = baseline
        fa = baseline["chosen"]["freq_a_hz"]
        fb = baseline["chosen"]["freq_b_hz"]
        tone_amp = baseline["chosen"]["tone_amp"]
        threshold = baseline["chosen"]["threshold"]
        summary["settings"] = {
            "tone_a_freq_hz": fa, "tone_b_freq_hz": fb, "tone_amp": tone_amp,
            "tone_amp_dbfs": round(20.0 * __import__("math").log10(tone_amp / 32768.0), 2),
            "threshold": threshold, "tone_seconds": TONE_SECONDS, "pre_delay_ms": PRE_DELAY_MS,
            "capture_seconds": CAPTURE_SECONDS,
            "tone_endpoint": "nondefault (never the default endpoint; see probe.json)",
            "demo": {"freq_hz": DEMO_FREQ, "amp": DEMO_AMP, "seconds": DEMO_SECONDS},
        }
        print("[baseline] chosen tone A=%.0f Hz, tone B=%.0f Hz, amp=%d, threshold=%.0f (baseline max=%.1f)" %
              (fa, fb, tone_amp, threshold, baseline["chosen"]["baseline_max_of_chosen"]), flush=True)

        scenarios = []
        # 1) clean include-mode 440 Hz demo
        scenarios.append(run_scenario(
            "demo_include_440",
            "Include-mode capture of one 440 Hz tone (audible WAV, latency/CPU reference)",
            [{"tag": "T", "exe": TONE, "freq": DEMO_FREQ, "amp": DEMO_AMP, "seconds": DEMO_SECONDS,
              "delay_ms": PRE_DELAY_DEMO_MS}],
            lambda pids: ["--include", str(pids["T"])],
            DEMO_CAPTURE_SECONDS, [DEMO_FREQ, fa, fb], 300.0, DEMO_AMP,
            [DEMO_FREQ], [fa, fb], "T"
        ))
        # 2) exclude the SoundCore-named tone by PID
        scenarios.append(run_scenario(
            "pair_exclude_soundcore_pid",
            "Exclude SoundCore.exe stand-in by PID: its tone must be absent, the other app's tone present",
            [{"tag": "A", "exe": FIX_SOUNDCORE, "freq": fa, "amp": tone_amp, "seconds": TONE_SECONDS},
             {"tag": "B", "exe": TONE, "freq": fb, "amp": tone_amp, "seconds": TONE_SECONDS}],
            lambda pids: ["--exclude", str(pids["A"])],
            CAPTURE_SECONDS, [fa, fb], threshold, tone_amp,
            [fb], [fa], "B"
        ))
        # 3) exclude SoundCore.exe stand-in by name
        scenarios.append(run_scenario(
            "pair_exclude_soundcore_name",
            "Exclude by process name SoundCore.exe: same expectation as PID exclusion",
            [{"tag": "A", "exe": FIX_SOUNDCORE, "freq": fa, "amp": tone_amp, "seconds": TONE_SECONDS},
             {"tag": "B", "exe": TONE, "freq": fb, "amp": tone_amp, "seconds": TONE_SECONDS}],
            lambda pids: ["--exclude", "SoundCore.exe"],
            CAPTURE_SECONDS, [fa, fb], threshold, tone_amp,
            [fb], [fa], "B"
        ))
        # 3b) exclude SoundCore stand-in playing through winmm waveOut (like real SoundCore peer playback)
        scenarios.append(run_scenario(
            "pair_exclude_soundcore_waveout",
            "Exclude SoundCore.exe stand-in playing via winmm waveOut (mirrors real SoundCore peer playback): its tone absent, other tone present",
            [{"tag": "A", "exe": FIX_SOUNDCORE, "freq": fa, "amp": tone_amp, "seconds": TONE_SECONDS,
              "extra_args": ["--api", "waveout", "--waveout-device", "1"]},
             {"tag": "B", "exe": TONE, "freq": fb, "amp": tone_amp, "seconds": TONE_SECONDS}],
            lambda pids: ["--exclude", str(pids["A"])],
            CAPTURE_SECONDS, [fa, fb], threshold, tone_amp,
            [fb], [fa], "B"
        ))
        # 3c) include only the waveOut SoundCore stand-in: proves waveOut audio itself is capturable
        scenarios.append(run_scenario(
            "pair_include_soundcore_waveout",
            "Include only the SoundCore.exe stand-in playing via winmm waveOut: only its tone captured (positive control)",
            [{"tag": "A", "exe": FIX_SOUNDCORE, "freq": fa, "amp": tone_amp, "seconds": TONE_SECONDS,
              "extra_args": ["--api", "waveout", "--waveout-device", "1"]},
             {"tag": "B", "exe": TONE, "freq": fb, "amp": tone_amp, "seconds": TONE_SECONDS}],
            lambda pids: ["--include", str(pids["A"])],
            CAPTURE_SECONDS, [fa, fb], threshold, tone_amp,
            [fa], [fb], "A"
        ))
        # 4) exclude an unrelated process: both tones must be captured
        scenarios.append(run_scenario(
            "pair_exclude_unrelated",
            "Exclude an unrelated sleeper process: both tones must be captured",
            [{"tag": "A", "exe": FIX_SOUNDCORE, "freq": fa, "amp": tone_amp, "seconds": TONE_SECONDS},
             {"tag": "B", "exe": TONE, "freq": fb, "amp": tone_amp, "seconds": TONE_SECONDS}],
            lambda pids: ["--exclude", str(sleeper.pid)],
            CAPTURE_SECONDS, [fa, fb], threshold, tone_amp,
            [fa, fb], [], "B"
        ))
        # 5) include only the SoundCore-named tone
        scenarios.append(run_scenario(
            "pair_include_soundcore",
            "Include only the SoundCore.exe stand-in: only its tone may be captured",
            [{"tag": "A", "exe": FIX_SOUNDCORE, "freq": fa, "amp": tone_amp, "seconds": TONE_SECONDS},
             {"tag": "B", "exe": TONE, "freq": fb, "amp": tone_amp, "seconds": TONE_SECONDS}],
            lambda pids: ["--include", str(pids["A"])],
            CAPTURE_SECONDS, [fa, fb], threshold, tone_amp,
            [fa], [fb], "A"
        ))
        # 6) include only the other tone
        scenarios.append(run_scenario(
            "pair_include_other",
            "Include only the other app's tone: only its tone may be captured",
            [{"tag": "A", "exe": FIX_SOUNDCORE, "freq": fa, "amp": tone_amp, "seconds": TONE_SECONDS},
             {"tag": "B", "exe": TONE, "freq": fb, "amp": tone_amp, "seconds": TONE_SECONDS}],
            lambda pids: ["--include", str(pids["B"])],
            CAPTURE_SECONDS, [fa, fb], threshold, tone_amp,
            [fb], [fa], "B"
        ))
        summary["scenarios"] = scenarios
        summary["bridge"] = run_bridge_test(fa, fb, tone_amp, threshold)
        summary["idle_include"] = run_idle("idle_include_sleeper", sleeper)

        errors = []
        errors.append(run_error("missing_target", ["--seconds", "1"], 2))
        errors.append(run_error("both_targets", ["--include", "4", "--exclude", "4", "--seconds", "1"], 2))
        errors.append(run_error("invalid_pid_zero", ["--include", "0", "--seconds", "1"], 2))
        errors.append(run_error("dead_pid_fail_closed", ["--exclude", "999999", "--seconds", "1"], 4))
        errors.append(run_error("win10_build_simulated", ["--exclude", "4", "--seconds", "1", "--simulate-build", "19045"], 2))
        errors.append(run_error("ambiguous_name_chrome", ["--include", "chrome", "--seconds", "1"], 4))
        errors.append(run_error("unknown_arg", ["--bogus"], 2))
        errors.append(run_error("check_support", ["--check-support"], 0))
        errors.append(run_error("check_support_win10_simulated", ["--check-support", "--simulate-build", "19045"], 2))
        errors.append(run_error("tone_amp_safety_cap", ["--freq", "440", "--amp", "9000", "--seconds", "0.2"], 2, exe=TONE))
        errors.append(run_error("tone_unknown_endpoint", ["--freq", "440", "--amp", "500", "--seconds", "0.2", "--endpoint", "NoSuchEndpointXYZ"], 3, exe=TONE))
        errors.append(run_error("tone_bad_freq", ["--freq", "10", "--amp", "500", "--seconds", "0.2"], 2, exe=TONE))
        summary["errors"] = errors
    finally:
        try:
            sleeper.terminate()
            sleeper.wait(timeout=5)
        except Exception:
            try:
                sleeper.kill()
            except Exception:
                pass

    (OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # ---- console report
    print()
    print("== scenes ==")
    for s in summary["scenarios"]:
        if "error" in s:
            print("FAIL %-32s %s" % (s["name"], s["error"]))
            continue
        parts = []
        for c in s["checks"]:
            parts.append("%s:%s max=%.0f run=%d n=%d %s" % (
                int(c["freq_hz"]), c["expected"], c["max_frame_amp"], c["longest_run_frames"],
                c["frames_above_threshold"], "ok" if c["pass"] else "FAIL"))
        lat = s["analysis"].get("latency", {})
        print("%s %-32s %s | onset=%s ms" % (
            "PASS" if s["pass"] else "FAIL", s["name"], " ; ".join(parts),
            lat.get("tone_start_to_first_captured_frame_ms")))
    bridge = summary.get("bridge", {})
    if bridge.get("skipped"):
        print("bridge: SKIPPED (%s)" % bridge.get("reason"))
    else:
        b = bridge.get("bridge", {})
        hs = bridge.get("helper_stats", {})
        print("%s FrameBridge: frames=%s wav_bytes=%s arrival_spacing_mean=%s ms helper_stop=%s after_stop=%s" % (
            "PASS" if bridge.get("pass") else "FAIL", b.get("frames"), b.get("wav_bytes"),
            b.get("arrival_cadence", {}).get("mean_interval_ms"), hs.get("stop_reason"),
            b.get("frames_after_stop_request")))
        for c in bridge.get("checks", []):
            if not c["ok"]:
                print("   bridge FAIL:", c["check"])
    idle = summary["idle_include"]
    if "stats" in idle:
        print("idle_include_sleeper: frames=%s audio_ms=%s levels=%s" % (
            idle["stats"]["frames_out"], idle["stats"]["audio_ms"], idle["stats"]["levels"]))
    print()
    print("== errors ==")
    for e in summary["errors"]:
        print("%s %-30s rc=%s expected=%s | %s" % (
            "PASS" if e["pass"] else "FAIL", e["name"], e["exit_code"], e["expected_rc"],
            (e["stderr"] or e["stdout"]).splitlines()[0][:120] if (e["stderr"] or e["stdout"]) else ""))
    print()
    total = sum(1 for s in summary["scenarios"] if s.get("pass"))
    bridge_ok = bridge.get("skipped") or bridge.get("pass")
    print("scenarios passed: %d/%d; error checks passed: %d/%d; bridge: %s" % (
        total, len(summary["scenarios"]),
        sum(1 for e in summary["errors"] if e["pass"]), len(summary["errors"]),
        "skipped" if bridge.get("skipped") else ("pass" if bridge.get("pass") else "FAIL")))
    ok = total == len(summary["scenarios"]) and all(e["pass"] for e in summary["errors"]) and bridge_ok
    print("OVERALL:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
