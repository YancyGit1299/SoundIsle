#!/usr/bin/env python3
"""Analyze 48 kHz mono s16le WAV files produced by the LoopbackCapture spike.

Pure standard library (no numpy needed). Reports overall levels, a coarse
spectrum, per-target-frequency per-20ms-frame amplitudes (Hann-windowed DFT),
tone presence, and -- when given the TonePlayer JSON and the capture frame log
-- an approximate tone-onset-to-captured-frame latency.

Usage:
  python analyze.py --wav out/inc_440.wav --freq 440 --freq 880 \
      --tone-json out/tone_a.json --frame-log out/inc_440_frames.jsonl \
      --threshold 200 --out out/inc_440_analysis.json
"""
import argparse
import cmath
import json
import math
import struct
import sys
import wave

FS = 48000
FRAME_MS = 20
FRAME_SAMPLES = FS * FRAME_MS // 1000


def read_wav(path):
    with wave.open(path, "rb") as w:
        ch = w.getnchannels()
        sw = w.getsampwidth()
        rate = w.getframerate()
        n = w.getnframes()
        raw = w.readframes(n)
    if sw != 2:
        raise SystemExit("expected 16-bit PCM, got sampwidth=%d" % sw)
    samples = struct.unpack("<%dh" % (len(raw) // 2), raw)
    if ch > 1:
        # average channels if a stereo file is supplied
        samples = tuple(
            int(round(sum(samples[i:i + ch]) / ch)) for i in range(0, len(samples), ch)
        )
    return rate, samples


def hann(n):
    if n <= 1:
        return [1.0] * n
    return [0.5 - 0.5 * math.cos(2.0 * math.pi * i / (n - 1)) for i in range(n)]


def tone_amplitude(frame, fs, freq, window):
    """Peak amplitude of a sinusoid at `freq` (Hann-windowed coherent detection)."""
    re = 0.0
    im = 0.0
    step = 2.0 * math.pi * freq / fs
    for i, x in enumerate(frame):
        w = window[i]
        ang = step * i
        re += x * w * math.cos(ang)
        im -= x * w * math.sin(ang)
    wsum = sum(window)
    if wsum == 0:
        return 0.0
    return 2.0 * math.hypot(re, im) / wsum


def _fft(a):
    """In-place iterative radix-2 FFT; len(a) must be a power of two."""
    n = len(a)
    j = 0
    for i in range(1, n):
        bit = n >> 1
        while j & bit:
            j ^= bit
            bit >>= 1
        j ^= bit
        if i < j:
            a[i], a[j] = a[j], a[i]
    length = 2
    while length <= n:
        ang = -2.0 * math.pi / length
        wlen = complex(math.cos(ang), math.sin(ang))
        half = length // 2
        for i in range(0, n, length):
            w = 1 + 0j
            for k in range(half):
                u = a[i + k]
                v = a[i + k + half] * w
                a[i + k] = u + v
                a[i + k + half] = u - v
                w *= wlen
        length <<= 1
    return a


def spectrum(samples, fs, max_seconds=4.0):
    n = min(len(samples), int(fs * max_seconds))
    if n < 256:
        return [], []
    # power-of-two FFT, up to 262144 points (covers 4 s at 48 kHz)
    size = 1
    while size < n and size < 262144:
        size <<= 1
    seg = samples[:n]
    win = hann(n)
    wsum = sum(win)
    buf = [complex(seg[i] * win[i], 0.0) for i in range(n)] + [0j] * (size - n)
    _fft(buf)
    freqs = []
    mags = []
    lo = max(1, int(20.0 * size / fs))
    hi = min(size // 2 - 1, int(8000.0 * size / fs))
    for k in range(lo, hi + 1):
        freqs.append(k * fs / size)
        mags.append(2.0 * abs(buf[k]) / wsum)
    return freqs, mags


def top_peaks(freqs, mags, count=6, min_sep_hz=40.0):
    if not mags:
        return []
    order = sorted(range(len(mags)), key=lambda i: mags[i], reverse=True)
    peaks = []
    for i in order:
        f = freqs[i]
        if all(abs(f - p["freq_hz"]) >= min_sep_hz for p in peaks):
            peaks.append({"freq_hz": round(f, 1), "amp": round(mags[i], 2)})
            if len(peaks) >= count:
                break
    if peaks:
        top = peaks[0]["amp"] or 1.0
        for p in peaks:
            p["rel_db"] = round(20.0 * math.log10(max(p["amp"], 1e-9) / top), 2)
    return peaks


def dbfs(v, full_scale=32768.0):
    if v <= 0:
        return -120.0
    return round(20.0 * math.log10(v / full_scale), 2)


def read_jsonl(path):
    rows = []
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    rows.append(json.loads(line))
    except FileNotFoundError:
        return []
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wav", required=True)
    ap.add_argument("--freq", action="append", type=float, default=[],
                    help="target frequency to test for tone presence (repeatable)")
    ap.add_argument("--threshold", type=float, default=150.0,
                    help="per-frame target amplitude threshold (int16 units)")
    ap.add_argument("--tone-json", default=None)
    ap.add_argument("--frame-log", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()

    rate, samples = read_wav(args.wav)
    if rate != FS:
        raise SystemExit("expected 48000 Hz WAV, got %d" % rate)
    n = len(samples)
    if n == 0:
        raise SystemExit("empty WAV")
    peak = max(abs(v) for v in samples)
    rms = math.sqrt(sum(float(v) * v for v in samples) / n)
    dc = sum(samples) / n

    frames = [samples[i:i + FRAME_SAMPLES] for i in range(0, n - FRAME_SAMPLES + 1, FRAME_SAMPLES)]
    frame_rms = []
    for fr in frames:
        s = sum(float(v) * v for v in fr) / len(fr)
        frame_rms.append(math.sqrt(s))
    active_ms = 20.0 * sum(1 for r in frame_rms if r > 1.0)

    freqs, mags = spectrum(samples, rate)
    peaks = top_peaks(freqs, mags)

    frame_log = read_jsonl(args.frame_log) if args.frame_log else []
    tone = None
    if args.tone_json:
        with open(args.tone_json, "r", encoding="utf-8") as f:
            tone = json.load(f)

    result = {
        "file": args.wav,
        "sample_rate": rate,
        "channels": 1,
        "bits": 16,
        "samples": n,
        "duration_ms": round(n * 1000.0 / rate, 2),
        "frames_20ms": len(frames),
        "active_audio_ms": active_ms,
        "rms": round(rms, 2),
        "rms_dbfs": dbfs(rms),
        "peak": peak,
        "peak_dbfs": dbfs(peak),
        "dc_offset": round(dc, 2),
        "dominant_freq_hz": peaks[0]["freq_hz"] if peaks else None,
        "dominant_amp": peaks[0]["amp"] if peaks else None,
        "spectrum_top_peaks": peaks,
        "threshold": args.threshold,
        "targets": [],
    }

    window = hann(FRAME_SAMPLES)
    for freq in args.freq:
        amps = [tone_amplitude(fr, rate, freq, window) for fr in frames]
        above = [i for i, a in enumerate(amps) if a >= args.threshold]
        sorted_amps = sorted(amps)
        med = sorted_amps[len(sorted_amps) // 2] if sorted_amps else 0.0
        p95 = sorted_amps[min(len(sorted_amps) - 1, int(0.95 * len(sorted_amps)))] if sorted_amps else 0.0
        # Longest run of consecutive frames above threshold: a steady test tone produces a
        # long run, while live ambient peaks at the same bin are brief. Onset/latency uses
        # the longest run so a stray ambient peak cannot masquerade as the tone start.
        runs = []
        if above:
            run_start = run_prev = above[0]
            for idx in above[1:]:
                if idx == run_prev + 1:
                    run_prev = idx
                else:
                    runs.append((run_start, run_prev))
                    run_start = run_prev = idx
            runs.append((run_start, run_prev))
        longest = max(runs, key=lambda r: (r[1] - r[0] + 1, -r[0])) if runs else None
        t = {
            "freq_hz": freq,
            "threshold": args.threshold,
            "max_frame_amp": round(max(amps), 2) if amps else 0.0,
            "max_frame_amp_dbfs": dbfs(max(amps)) if amps else -120.0,
            "p95_frame_amp": round(p95, 2),
            "median_frame_amp": round(med, 2),
            "frames_above_threshold": len(above),
            "runs_above_threshold": len(runs),
            "longest_run_frames": (longest[1] - longest[0] + 1) if longest else 0,
            "longest_run_first_frame": longest[0] if longest else None,
            "longest_run_last_frame": longest[1] if longest else None,
            "first_frame": above[0] if above else None,
            "last_frame": above[-1] if above else None,
            "first_frame_epoch_ms": None,
            "last_frame_epoch_ms": None,
            "longest_run_first_epoch_ms": None,
            "longest_run_last_epoch_ms": None,
            "detected": len(above) > 0,
        }
        if above and frame_log:
            if above[0] < len(frame_log):
                t["first_frame_epoch_ms"] = frame_log[above[0]].get("epoch_ms")
            if above[-1] < len(frame_log):
                t["last_frame_epoch_ms"] = frame_log[above[-1]].get("epoch_ms")
            if longest:
                if longest[0] < len(frame_log):
                    t["longest_run_first_epoch_ms"] = frame_log[longest[0]].get("epoch_ms")
                if longest[1] < len(frame_log):
                    t["longest_run_last_epoch_ms"] = frame_log[longest[1]].get("epoch_ms")
        elif above:
            # fall back to relative time in the WAV
            t["first_frame_rel_ms"] = round(above[0] * FRAME_MS, 2)
            t["last_frame_rel_ms"] = round(above[-1] * FRAME_MS, 2)
            if longest:
                t["longest_run_first_rel_ms"] = round(longest[0] * FRAME_MS, 2)
                t["longest_run_last_rel_ms"] = round(longest[1] * FRAME_MS, 2)
        result["targets"].append(t)

    if tone and frame_log:
        tone_freq = float(tone.get("freq", 0.0))
        # Prefer the target that matches the tone player's frequency (exclude-other runs
        # contain two tones; the tone JSON identifies which one is the latency reference).
        # Use the longest consecutive above-threshold run, not the first stray frame.
        chosen = [t for t in result["targets"]
                  if abs(t["freq_hz"] - tone_freq) < 1.0 and t["longest_run_first_epoch_ms"] is not None]
        if not chosen:
            chosen = [t for t in result["targets"] if t["longest_run_first_epoch_ms"] is not None]
        lat = {
            "tone_freq": tone.get("freq"),
            "tone_amp": tone.get("amp"),
            "tone_endpoint_is_default": tone.get("endpoint", {}).get("is_default"),
            "tone_endpoint_desc": tone.get("endpoint", {}).get("desc"),
            "tone_start_epoch_ms": tone.get("start_epoch_ms"),
            "tone_scheduled_end_epoch_ms": tone.get("scheduled_end_epoch_ms"),
            "tone_end_epoch_ms": tone.get("end_epoch_ms"),
            "tone_actual_duration_ms": tone.get("actual_duration_ms"),
            "tone_start_to_first_captured_frame_ms": None,
            "tone_scheduled_end_to_longest_run_last_frame_ms": None,
            "tone_end_to_longest_run_last_frame_ms": None,
            "captured_tone_span_ms": None,
            "matched_target_freq_hz": None,
            "matched_longest_run_frames": None,
        }
        if chosen:
            t = chosen[0]
            first_e = t["longest_run_first_epoch_ms"]
            last_e = t["longest_run_last_epoch_ms"]
            lat["matched_target_freq_hz"] = t["freq_hz"]
            lat["matched_longest_run_frames"] = t["longest_run_frames"]
            lat["tone_start_to_first_captured_frame_ms"] = round(first_e - tone["start_epoch_ms"], 2)
            if t.get("last_frame_epoch_ms") is not None:
                lat["tone_scheduled_end_to_longest_run_last_frame_ms"] = round(tone["scheduled_end_epoch_ms"] - last_e, 2)
            if tone.get("end_epoch_ms") is not None:
                lat["tone_end_to_longest_run_last_frame_ms"] = round(last_e - tone["end_epoch_ms"], 2)
            lat["captured_tone_span_ms"] = round(last_e - first_e, 2)
        result["latency"] = lat

    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    if not args.quiet:
        print(text)


if __name__ == "__main__":
    main()
