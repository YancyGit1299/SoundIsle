#!/usr/bin/env python3
"""Build and package the SoundIsle Windows x64 native app (offline, repeatable).

Run from anywhere, typically from the native-app directory:

    python native/build_native.py
    python native/build_native.py --tests
    python native/build_native.py --out C:\\temp\\SoundIsle-Windows-x64 --version 0.2.0-rc.1

What it does
------------
1. Validates/reuses the pre-staged FFmpeg/FFplay/libopus files in native/runtime
   against pinned SHA-256 digests. No network access is ever attempted. If files
   are missing, an offline archive can be supplied with --ffmpeg-archive /
   --opus-archive (or SOUNDISLE_FFMPEG_ARCHIVE / SOUNDISLE_OPUS_ARCHIVE); archive
   digests and extracted file digests are checked against the same pins.
2. Builds SoundCore.exe (go build -tags soundnative, CGO disabled, trimpath,
   GOPROXY=off), SoundIsle.exe (csc, x64, C# 5 / .NET Framework 4.x) and the
   required system-audio helper LoopbackCapture.exe (csc /target:exe from
   audio-spike/src/AudioInterop.cs + LoopbackCapture.cs; native/ copies are
   accepted as a fallback source location).
3. Assembles a self-contained portable directory: both executables, FFmpeg,
   FFplay, libopus.dll, licenses, usage/install docs, version/source markers,
   SHA256SUMS, and the optional per-user install/uninstall scripts.
4. Audits the package (allow-list only, no .team/keys/tokens/logs), writes a
   portable ZIP with a top-level SoundIsle/ folder, and a build report.

Safety
------
* Only the package output directory (default qa/dist/SoundIsle-Windows-x64) and
  the ZIP/report next to it are written. Source trees, native/runtime, audio-spike
  and the online server are never modified.
* Refuses to replace a non-empty output directory that was not produced by this
  script (missing .soundisle-build marker).
* THIRD_PARTY.txt is not present in native-app; a verbatim snapshot is kept at
  qa/licenses/THIRD_PARTY.txt (provenance in qa/licenses/README.md).
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

NATIVE_DIR = Path(__file__).resolve().parent
APP_ROOT = NATIVE_DIR.parent
APP_DIR = APP_ROOT / "app"
QA_DIR = APP_ROOT / "qa"
DEFAULT_OUT = QA_DIR / "dist" / "SoundIsle-Windows-x64"
DEFAULT_VERSION_FILE = QA_DIR / "VERSION"
DEFAULT_THIRD_PARTY = QA_DIR / "licenses" / "THIRD_PARTY.txt"
DEFAULT_RUNTIME_DIR = NATIVE_DIR / "runtime"
DEFAULT_OPUS_LICENSE = NATIVE_DIR / "OPUS-LICENSE.txt"
DEFAULT_SPEEXDSP_LICENSE = NATIVE_DIR / "SPEEXDSP-LICENSE.txt"
DEFAULT_USAGE = QA_DIR / "package" / "使用说明.txt"
DEFAULT_INSTALL_DOC = QA_DIR / "package" / "安装与卸载.txt"
INSTALLER_DIR = QA_DIR / "installer"

# Pinned runtime inputs (FFmpeg 9.1 essentials from gyan.dev, libopus 1.6.1.4).
FFMPEG_ARCHIVE_SHA256 = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd"
OPUS_ARCHIVE_SHA256 = "6d01df89ccf5903bdddfadfa2f780f20324c67442313d496a86f00c6ea2a05a8"
RUNTIME_SHA256 = {
    "ffmpeg.exe": "ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07",
    "ffplay.exe": "b548206c6ecfef75675816c04eda3ca7414dea31ce02ddfc016fd804e0c6a897",
    "libopus.dll": "1b7eb801a17e37bfc4023369e0be10a5fcec51358302dab5754b0487807e96c2",
    "LICENSE": "8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903",
    "README.txt": "693a04eb542211fceb84169b073578311c0fed751d716ff90806e0818c71e780",
}
FFMPEG_ARCHIVE_ENTRIES = {
    "ffmpeg.exe": "/ffmpeg.exe",
    "ffplay.exe": "/ffplay.exe",
    "LICENSE": "/LICENSE",
    "README.txt": "/README.txt",
}
OPUS_ARCHIVE_ENTRY_SUFFIX = "shared/win-x64/native/libopus.dll"
RUNTIME_NAMES = ("ffmpeg.exe", "ffplay.exe", "libopus.dll", "LICENSE", "README.txt")

# Everything that ships in the portable package. Anything else in the output
# directory fails the audit. LoopbackCapture.exe is the required system-audio
# helper (SoundCore.exe invokes it as "LoopbackCapture --exclude <pid> ...").
BASE_PACKAGE_FILES = [
    "SoundCore.exe",
    "SoundIsle.exe",
    "LoopbackCapture.exe",
    "ffmpeg.exe",
    "ffplay.exe",
    "libopus.dll",
    "LICENSE",
    "README.txt",
    "OPUS-LICENSE.txt",
    "SPEEXDSP-LICENSE.txt",
    "THIRD_PARTY.txt",
    "使用说明.txt",
    "安装与卸载.txt",
    "Install-SoundIsle.ps1",
    "Uninstall-SoundIsle.ps1",
    "Update-SoundIsle.ps1",
    "VERSION",
    "BUILD-INFO.json",
    "SHA256SUMS",
]
HELPER_EXE = "LoopbackCapture.exe"
# The helper is required by SoundCore (system-audio track); audio-spike/src is the
# canonical source location. A copy under native/ is accepted as a fallback so the
# helper can be relocated without touching this script.
LOOPBACK_SOURCE_SETS = [
    ("audio-spike/src", [APP_ROOT / "audio-spike" / "src" / "AudioInterop.cs",
                         APP_ROOT / "audio-spike" / "src" / "LoopbackCapture.cs"]),
    ("native", [NATIVE_DIR / "AudioInterop.cs", NATIVE_DIR / "LoopbackCapture.cs"]),
]


def resolve_loopback_helper() -> dict:
    """Resolve the required LoopbackCapture.exe compile step (first existing source pair)."""
    for origin, paths in LOOPBACK_SOURCE_SETS:
        if all(p.is_file() for p in paths):
            return {"exe": HELPER_EXE, "sources": list(paths), "origin": origin, "target": "exe", "required": True}
    expected = "; ".join(f"{origin}: " + ", ".join(str(p.relative_to(APP_ROOT)) for p in paths)
                         for origin, paths in LOOPBACK_SOURCE_SETS)
    raise BuildError("required system-audio helper sources not found. SoundCore.exe needs LoopbackCapture.exe in "
                     "the package; expected one of: " + expected)


def package_files() -> list[str]:
    """Deterministic package allow-list."""
    return list(BASE_PACKAGE_FILES)
MARKER = ".soundisle-build"
MARKER_TEXT = "SoundIsleBuild v1; generated by native/build_native.py; safe to delete/replace\n"
PACKAGE_NAME = "SoundIsle-Windows-x64-portable"

FORBIDDEN_NAME_PATTERNS = [
    r"\.team$",
    r"\.(pem|key|pfx|p12|jks|kdbx|env|log|sqlite|db|bak|tmp)$",
    r"(^|/)(\.git|\.env|id_rsa|id_ed25519|id_dsa|credentials|secrets?|private)(/|$)",
]
PRIVATE_KEY_RE = re.compile(rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")


class BuildError(RuntimeError):
    pass


def log(msg: str) -> None:
    print(msg, flush=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def run(cmd: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None,
        what: str = "", capture: bool = True, timeout: int = 900) -> subprocess.CompletedProcess:
    shown = " ".join(str(c) for c in cmd)
    log("  $ " + (shown if len(shown) < 240 else shown[:237] + "..."))
    try:
        proc = subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=env, timeout=timeout,
                              capture_output=capture, text=True, encoding="utf-8", errors="replace")
    except FileNotFoundError as exc:
        raise BuildError(f"{what or 'command'} not found: {cmd[0]} ({exc})") from exc
    except subprocess.TimeoutExpired as exc:
        raise BuildError(f"{what or 'command'} timed out after {timeout}s: {cmd[0]}") from exc
    if proc.returncode != 0:
        detail = "\n".join(x for x in ((proc.stdout or "").strip(), (proc.stderr or "").strip()) if x)
        if len(detail) > 6000:
            detail = detail[-6000:]
        raise BuildError(f"{what or 'command'} failed (exit {proc.returncode}):\n{detail}")
    return proc


def find_go(explicit: str | None) -> Path:
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    if os.environ.get("SOUNDISLE_GO"):
        candidates.append(Path(os.environ["SOUNDISLE_GO"]))
    found = shutil.which("go")
    if found:
        candidates.append(Path(found))
    candidates += [
        Path(r"C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe"),
        Path(r"C:\Program Files\Go\bin\go.exe"),
        Path(r"C:\Program Files (x86)\Go\bin\go.exe"),
    ]
    for c in candidates:
        if c.is_file():
            return c
    raise BuildError(
        "Go toolchain not found. Install Go 1.27.5 or pass --go PATH / set SOUNDISLE_GO. "
        "No download is attempted (GOPROXY=off)."
    )


def find_csc(explicit: str | None) -> Path:
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    if os.environ.get("SOUNDISLE_CSC"):
        candidates.append(Path(os.environ["SOUNDISLE_CSC"]))
    windir = Path(os.environ.get("WINDIR", r"C:\Windows"))
    candidates += [
        windir / "Microsoft.NET" / "Framework64" / "v4.0.30319" / "csc.exe",
        windir / "Microsoft.NET" / "Framework" / "v4.0.30319" / "csc.exe",
    ]
    for c in candidates:
        if c.is_file():
            return c
    raise BuildError("csc.exe (.NET Framework 4.x) not found. Pass --csc PATH or set SOUNDISLE_CSC.")


def build_env() -> dict[str, str]:
    env = dict(os.environ)
    env.update({
        "GOOS": "windows",
        "GOARCH": "amd64",
        "CGO_ENABLED": "0",
        "GOWORK": "off",
        "GOPROXY": "off",       # offline: module cache must already be populated
        "GOFLAGS": "",
        "GOTOOLCHAIN": "local",  # never download a toolchain
    })
    return env


def parse_epoch(args) -> int:
    if args.epoch is not None:
        value = args.epoch
    elif os.environ.get("SOURCE_DATE_EPOCH"):
        try:
            value = int(os.environ["SOURCE_DATE_EPOCH"])
        except ValueError as exc:
            raise BuildError("SOURCE_DATE_EPOCH must be an integer") from exc
    else:
        value = int(time.time())
    if value < 0:
        raise BuildError("build epoch must be >= 0")
    return value


def check_out_path(out: Path, zip_path: Path | None, report_path: Path) -> None:
    """Refuse dangerous output locations (sources, runtime, server trees)."""
    out = out.resolve()
    native = NATIVE_DIR.resolve()
    app = APP_DIR.resolve()
    qa = QA_DIR.resolve()
    root = APP_ROOT.resolve()
    if out == root or root.is_relative_to(out):
        raise BuildError(f"refusing to use {out}: it is the project root or an ancestor of it")
    protected = [
        app, native, native / "runtime", qa / "installer", qa / "capture",
        qa / "licenses", qa / "package", qa / "harness",
    ]
    for p in protected:
        p = p.resolve()
        if out == p or out.is_relative_to(p):
            raise BuildError(f"refusing to use {out}: it is inside protected directory {p}")
    if out == qa or out == qa / "dist":
        raise BuildError(f"refusing to use {out}: choose a package subdirectory (default qa/dist/SoundIsle-Windows-x64)")
    for label, p in (("zip", zip_path), ("report", report_path)):
        if p is None:
            continue
        p = p.resolve()
        if p.is_relative_to(out):
            raise BuildError(f"{label} path {p} must not be inside the output directory {out}")
        for prot in (app, native, native / "runtime", qa / "installer", qa / "capture", qa / "licenses", qa / "package", qa / "harness"):
            prot = prot.resolve()
            if p == prot or p.is_relative_to(prot):
                raise BuildError(f"{label} path {p} is inside protected directory {prot}")


def check_existing_out(out: Path) -> None:
    if not out.exists():
        return
    if not out.is_dir():
        raise BuildError(f"output path exists and is not a directory: {out}")
    entries = list(out.iterdir())
    if not entries:
        return
    marker = out / MARKER
    if not marker.is_file() or marker.read_text("utf-8", errors="replace") != MARKER_TEXT:
        raise BuildError(
            f"refusing to replace non-empty directory {out}: it has no valid {MARKER} marker. "
            "Choose a new/empty --out directory or remove it manually."
        )


def git_info() -> dict:
    info: dict = {"commit": None, "native_app_tracked_dirty": None}
    try:
        proc = subprocess.run(["git", "-C", str(APP_ROOT), "rev-parse", "HEAD"],
                              capture_output=True, text=True, timeout=20)
        if proc.returncode == 0:
            info["commit"] = proc.stdout.strip()
        proc = subprocess.run(["git", "-C", str(APP_ROOT), "status", "--porcelain", "--", "."],
                              capture_output=True, text=True, timeout=20)
        if proc.returncode == 0:
            info["native_app_tracked_dirty"] = bool(proc.stdout.strip())
            info["note"] = ("native-app may be untracked in this workspace; the authoritative source "
                            "identity is source_tree_sha256 over the files listed under source.files")
    except (OSError, subprocess.SubprocessError):
        pass
    return info


def collect_source_files(extra_sources: list[Path] | None = None) -> list[Path]:
    files: list[Path] = []

    def add(p: Path) -> None:
        if p.is_file():
            files.append(p)

    for p in sorted(APP_DIR.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(APP_DIR).as_posix()
        if rel.startswith(("tests/", "cmd/")):
            continue
        if rel.endswith("_test.go"):
            continue
        if p.suffix == ".go" or rel in ("go.mod", "go.sum", "icon_windows_amd64.syso", "isle.ico"):
            add(p)
    for rel in (
        "native/SoundIsle.cs", "native/DeviceRouting.cs", "native/VolumeRouting.cs", "native/UpdateClient.cs", "native/ImageChat.cs", "native/ChatHistory.cs", "native/isle.ico", "native/OPUS-LICENSE.txt",
        "native/SPEEXDSP-LICENSE.txt", "native/Update-SoundIsle.ps1", "native/make_update.py",
        "native/build_native.py", "qa/VERSION", "qa/licenses/THIRD_PARTY.txt",
        "qa/package/使用说明.txt", "qa/package/安装与卸载.txt", "qa/installer/Install-SoundIsle.ps1",
        "qa/installer/Uninstall-SoundIsle.ps1",
    ):
        add(APP_ROOT / rel)
    for src in (extra_sources or []):
        add(src)
    return sorted(set(files))


def source_marker(extra_sources: list[Path] | None = None) -> tuple[dict, dict[str, str]]:
    files: dict[str, str] = {}
    for p in collect_source_files(extra_sources):
        files[p.relative_to(APP_ROOT).as_posix()] = sha256_file(p)
    canonical = "".join(f"{name}:{files[name]}\n" for name in sorted(files))
    return {"tree_sha256": sha256_bytes(canonical.encode("utf-8")), "files": files}, files


def archive_lookup(archive: Path, suffix: str, what: str) -> bytes:
    try:
        with zipfile.ZipFile(archive) as z:
            matches = [n for n in z.namelist() if n.endswith(suffix)]
            if len(matches) != 1:
                raise BuildError(f"{what}: expected exactly one entry ending {suffix!r} in {archive}, found {matches}")
            return z.read(matches[0])
    except zipfile.BadZipFile as exc:
        raise BuildError(f"{what}: not a valid zip archive: {archive}") from exc


def prepare_runtime(stage: Path, runtime_dir: Path, ffmpeg_archive: Path | None, opus_archive: Path | None,
                    allow_mismatch: bool) -> dict:
    """Place the five pinned runtime files in stage and return provenance."""
    info: dict = {}
    missing: list[str] = []
    sources: dict[str, str] = {}

    def check_digest(name: str, digest: str) -> None:
        expected = RUNTIME_SHA256[name]
        if digest != expected:
            msg = f"runtime {name} SHA-256 mismatch: expected {expected}, got {digest}"
            if allow_mismatch:
                log("WARNING: " + msg + " (allowed by --allow-runtime-mismatch)")
            else:
                raise BuildError(msg + ". Use the pinned runtime or pass --allow-runtime-mismatch explicitly.")

    # FFmpeg family: prefer the pre-staged runtime; otherwise fall back to an
    # explicitly provided local archive (never a download).
    ffmpeg_missing = [n for n in ("ffmpeg.exe", "ffplay.exe", "LICENSE", "README.txt") if not (runtime_dir / n).is_file()]
    if not ffmpeg_missing:
        for name in ("ffmpeg.exe", "ffplay.exe", "LICENSE", "README.txt"):
            src = runtime_dir / name
            digest = sha256_file(src)
            check_digest(name, digest)
            shutil.copyfile(src, stage / name)
            info[name] = {"sha256": digest, "bytes": src.stat().st_size, "origin": "runtime"}
    else:
        missing += ffmpeg_missing
        if ffmpeg_archive is None:
            raise BuildError(
                "missing FFmpeg runtime files: " + ", ".join(ffmpeg_missing) + "\n"
                f"Looked in: {runtime_dir}\n"
                "No network download is attempted. Provide the pre-staged files (--runtime-dir DIR) or a local "
                "ffmpeg-9.1-essentials_build.zip via --ffmpeg-archive PATH / SOUNDISLE_FFMPEG_ARCHIVE.\n"
                f"Expected archive SHA-256: {FFMPEG_ARCHIVE_SHA256}"
            )
        if not ffmpeg_archive.is_file():
            raise BuildError(f"--ffmpeg-archive not found: {ffmpeg_archive}")
        archive_digest = sha256_file(ffmpeg_archive)
        if archive_digest != FFMPEG_ARCHIVE_SHA256:
            msg = f"FFmpeg archive SHA-256 mismatch: expected {FFMPEG_ARCHIVE_SHA256}, got {archive_digest}"
            if allow_mismatch:
                log("WARNING: " + msg)
            else:
                raise BuildError(msg + f" ({ffmpeg_archive})")
        for name in ("ffmpeg.exe", "ffplay.exe", "LICENSE", "README.txt"):
            data = archive_lookup(ffmpeg_archive, FFMPEG_ARCHIVE_ENTRIES[name], f"FFmpeg archive ({name})")
            digest = sha256_bytes(data)
            check_digest(name, digest)
            (stage / name).write_bytes(data)
            info[name] = {"sha256": digest, "bytes": len(data), "origin": "archive"}
        sources["ffmpeg_archive"] = f"{ffmpeg_archive.name} (sha256 {archive_digest})"

    # libopus.dll
    libopus = runtime_dir / "libopus.dll"
    if libopus.is_file():
        digest = sha256_file(libopus)
        check_digest("libopus.dll", digest)
        shutil.copyfile(libopus, stage / "libopus.dll")
        info["libopus.dll"] = {"sha256": digest, "bytes": libopus.stat().st_size, "origin": "runtime"}
    else:
        if opus_archive is None:
            raise BuildError(
                f"missing libopus.dll in {runtime_dir}\n"
                "No network download is attempted. Provide the pre-staged file (--runtime-dir DIR) or the local "
                "libopus.1.6.1.4.nupkg archive via --opus-archive PATH / SOUNDISLE_OPUS_ARCHIVE.\n"
                f"Expected archive SHA-256: {OPUS_ARCHIVE_SHA256}"
            )
        if not opus_archive.is_file():
            raise BuildError(f"--opus-archive not found: {opus_archive}")
        archive_digest = sha256_file(opus_archive)
        if archive_digest != OPUS_ARCHIVE_SHA256:
            msg = f"Opus archive SHA-256 mismatch: expected {OPUS_ARCHIVE_SHA256}, got {archive_digest}"
            if allow_mismatch:
                log("WARNING: " + msg)
            else:
                raise BuildError(msg + f" ({opus_archive})")
        data = archive_lookup(opus_archive, OPUS_ARCHIVE_ENTRY_SUFFIX, "Opus archive (libopus.dll)")
        digest = sha256_bytes(data)
        check_digest("libopus.dll", digest)
        (stage / "libopus.dll").write_bytes(data)
        info["libopus.dll"] = {"sha256": digest, "bytes": len(data), "origin": "archive"}
        sources["opus_archive"] = f"{opus_archive.name} (sha256 {archive_digest})"

    info["_sources"] = sources
    return info


def check_pe_x64(path: Path) -> None:
    data = path.read_bytes()
    if len(data) < 0x100 or data[:2] != b"MZ":
        raise BuildError(f"{path.name} is not a PE executable")
    off = int.from_bytes(data[0x3C:0x40], "little")
    if data[off:off + 4] != b"PE\0\0":
        raise BuildError(f"{path.name} has no PE header")
    machine = int.from_bytes(data[off + 4:off + 6], "little")
    if machine != 0x8664:
        raise BuildError(f"{path.name} is not x64 (PE machine 0x{machine:04x})")


def build_go(go: Path, stage: Path, env: dict[str, str]) -> None:
    if not (APP_DIR / "go.mod").is_file():
        raise BuildError(f"go.mod not found in {APP_DIR}")
    run([str(go), "build", "-tags", "soundnative", "-trimpath", "-buildvcs=false",
         "-ldflags", "-s -w", "-o", str(stage / "SoundCore.exe"), "."],
        cwd=APP_DIR, env=env, what="go build (offline)")
    check_pe_x64(stage / "SoundCore.exe")


def build_csharp(csc: Path, stage: Path, sources: list[Path], exe: str, icon: Path | None = None,
                 target: str = "winexe") -> None:
    for src in sources:
        if not src.is_file():
            raise BuildError(f"missing C# source: {src}")
    cmd = [str(csc), "/nologo", f"/target:{target}", "/platform:x64", "/optimize+", "/codepage:65001",
           "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll", "/r:System.Web.Extensions.dll"]
    if icon is not None and icon.is_file():
        cmd.append(f"/win32icon:{icon}")
    cmd += [f"/out:{stage / exe}"] + [str(src) for src in sources]
    run(cmd, what=f"csc {exe}")
    check_pe_x64(stage / exe)


def tool_version(csc: Path) -> str:
    try:
        proc = subprocess.run([str(csc), "/help"], capture_output=True, timeout=20)
        text = proc.stdout.decode("mbcs" if os.name == "nt" else "utf-8", errors="replace")
        for line in text.splitlines():
            if line.strip():
                return line.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return csc.name


def audit_package_dir(stage: Path, files: list[str]) -> dict:
    actual = sorted(p.name for p in stage.iterdir())
    expected = sorted(files + [MARKER])
    if actual != expected:
        extra = sorted(set(actual) - set(expected))
        missing = sorted(set(expected) - set(actual))
        raise BuildError(f"package audit failed: extra={extra} missing={missing}")
    for name in files:
        p = stage / name
        if p.is_symlink() or not p.is_file() or p.stat().st_size == 0:
            raise BuildError(f"package audit failed: {name} is not a non-empty regular file")
        for pattern in FORBIDDEN_NAME_PATTERNS:
            if re.search(pattern, name, re.IGNORECASE):
                raise BuildError(f"package audit failed: forbidden file name {name}")
        if p.suffix.lower() in (".txt", ".json", ".ps1", "") or name in ("VERSION", "LICENSE", "README.txt"):
            data = p.read_bytes()
            if PRIVATE_KEY_RE.search(data):
                raise BuildError(f"package audit failed: private key block found in {name}")
    return {"files": len(files), "allowlist": files,
            "forbidden_name_patterns": FORBIDDEN_NAME_PATTERNS,
            "private_key_scan": "passed", "extra_files": "none"}


def write_sha256sums(stage: Path, files: list[str]) -> dict[str, str]:
    sums: dict[str, str] = {}
    lines = []
    for name in sorted(files):
        if name == "SHA256SUMS":
            continue
        digest = sha256_file(stage / name)
        sums[name] = digest
        lines.append(f"{digest}  {name}")
    (stage / "SHA256SUMS").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    return sums


def zip_datetime(epoch: int) -> tuple[int, int, int, int, int, int]:
    t = time.gmtime(max(epoch, 315532800))  # ZIP cannot represent dates before 1980
    return (min(max(t.tm_year, 1980), 2107), t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec)


def make_zip(stage: Path, zip_path: Path, epoch: int, level: int, files: list[str]) -> None:
    stamp = zip_datetime(epoch)
    tmp = zip_path.with_name(zip_path.name + ".partial")
    if tmp.exists():
        tmp.unlink()
    try:
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=level) as zf:
            for name in sorted(files):
                data = (stage / name).read_bytes()
                zi = zipfile.ZipInfo("SoundIsle/" + name, date_time=stamp)
                zi.compress_type = zipfile.ZIP_DEFLATED
                zi.external_attr = (0o100644 & 0xFFFF) << 16
                zi.create_system = 3
                zf.writestr(zi, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=level)
        with zipfile.ZipFile(tmp) as zf:
            bad = zf.testzip()
            if bad is not None:
                raise BuildError(f"zip self-test failed at {bad}")
            names = zf.namelist()
            expected = ["SoundIsle/" + name for name in sorted(files)]
            if names != expected:
                raise BuildError(f"zip entry audit failed: {names} != {expected}")
            for n in names:
                if n.startswith("/") or ".." in n.split("/") or "\\" in n:
                    raise BuildError(f"unsafe zip entry name: {n}")
        os.replace(tmp, zip_path)
    finally:
        if tmp.exists():
            tmp.unlink()


def find_required_file(explicit: str | None, env_name: str, default: Path, what: str) -> Path:
    path = Path(explicit) if explicit else (Path(os.environ[env_name]) if os.environ.get(env_name) else default)
    if not path.is_file():
        raise BuildError(
            f"missing {what}: {path}\n"
            f"Pass it explicitly or set {env_name}. This file is required for the package; nothing is downloaded."
        )
    return path


def parse_args(argv: list[str]) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description="Build and package SoundIsle Windows x64 native app (offline).",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"package directory (default: {DEFAULT_OUT})")
    ap.add_argument("--zip", type=Path, default=None, help="portable ZIP path (default: next to --out)")
    ap.add_argument("--no-zip", action="store_true", help="do not create the portable ZIP")
    ap.add_argument("--report", type=Path, default=None, help="build report JSON path (default: <out>.build.json)")
    ap.add_argument("--version", default=None, help="package version (default: qa/VERSION)")
    ap.add_argument("--epoch", type=int, default=None, help="build timestamp epoch (default: SOURCE_DATE_EPOCH or now)")
    ap.add_argument("--zip-level", type=int, default=6, choices=range(0, 10), help="ZIP deflate level (default 6)")
    ap.add_argument("--runtime-dir", type=Path, default=None, help="pre-staged runtime dir (default: native/runtime)")
    ap.add_argument("--ffmpeg-archive", type=Path, default=None, help="offline ffmpeg zip if runtime files are missing")
    ap.add_argument("--opus-archive", type=Path, default=None, help="offline libopus nupkg if runtime file is missing")
    ap.add_argument("--third-party", default=None, help="THIRD_PARTY.txt path (default: qa/licenses/THIRD_PARTY.txt)")
    ap.add_argument("--go", default=None, help="go.exe path (default: SOUNDISLE_GO, PATH, known local Go)")
    ap.add_argument("--csc", default=None, help="csc.exe path (default: SOUNDISLE_CSC, .NET Framework 4.x)")
    ap.add_argument("--tests", action="store_true", help="run go test -tags soundnative ./... before building")
    ap.add_argument("--allow-runtime-mismatch", action="store_true", help="downgrade pinned runtime hash mismatches to warnings")
    return ap.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    started = time.time()
    app_root = APP_ROOT
    if not (APP_DIR / "go.mod").is_file() or not (NATIVE_DIR / "SoundIsle.cs").is_file():
        raise BuildError(f"unexpected source layout under {app_root}")

    version = args.version or (DEFAULT_VERSION_FILE.read_text("utf-8").strip() if DEFAULT_VERSION_FILE.is_file() else "")
    if not version:
        raise BuildError("package version is empty; pass --version or create qa/VERSION")
    if not re.fullmatch(r"[0-9A-Za-z][0-9A-Za-z._+-]{0,63}", version):
        raise BuildError(f"invalid version string: {version!r}")

    epoch = parse_epoch(args)
    out = args.out if args.out.is_absolute() else (Path.cwd() / args.out)
    out = out.resolve()
    zip_path: Path | None
    if args.no_zip:
        zip_path = None
    elif args.zip is not None:
        zip_path = (args.zip if args.zip.is_absolute() else (Path.cwd() / args.zip)).resolve()
    else:
        zip_path = out.parent / f"{out.name}-portable-{version}.zip" if out.name != DEFAULT_OUT.name else out.parent / f"{PACKAGE_NAME}-{version}.zip"
        zip_path = zip_path.resolve()
    report_path = (args.report if args.report else (out.parent / (out.name + ".build.json")))
    report_path = (report_path if report_path.is_absolute() else (Path.cwd() / report_path)).resolve()
    if report_path == out or report_path.is_relative_to(out):
        raise BuildError("report path must not be inside the output directory")
    check_out_path(out, zip_path, report_path)
    check_existing_out(out)

    go = find_go(args.go)
    csc = find_csc(args.csc)
    runtime_dir = (args.runtime_dir or Path(os.environ.get("SOUNDISLE_RUNTIME_DIR", DEFAULT_RUNTIME_DIR))).resolve()
    ffmpeg_archive = args.ffmpeg_archive or (Path(os.environ["SOUNDISLE_FFMPEG_ARCHIVE"]) if os.environ.get("SOUNDISLE_FFMPEG_ARCHIVE") else None)
    opus_archive = args.opus_archive or (Path(os.environ["SOUNDISLE_OPUS_ARCHIVE"]) if os.environ.get("SOUNDISLE_OPUS_ARCHIVE") else None)
    if ffmpeg_archive is not None:
        ffmpeg_archive = ffmpeg_archive.resolve()
    if opus_archive is not None:
        opus_archive = opus_archive.resolve()
    third_party = find_required_file(args.third_party, "SOUNDISLE_THIRD_PARTY", DEFAULT_THIRD_PARTY, "THIRD_PARTY.txt license snapshot")
    opus_license = find_required_file(None, "SOUNDISLE_OPUS_LICENSE", DEFAULT_OPUS_LICENSE, "Opus license text")
    speexdsp_license = find_required_file(None, "SOUNDISLE_SPEEXDSP_LICENSE", DEFAULT_SPEEXDSP_LICENSE, "SpeexDSP/go-speexdsp license text")
    usage = find_required_file(None, "SOUNDISLE_USAGE", DEFAULT_USAGE, "使用说明.txt")
    install_doc = find_required_file(None, "SOUNDISLE_INSTALL_DOC", DEFAULT_INSTALL_DOC, "安装与卸载.txt")
    install_script = find_required_file(None, "SOUNDISLE_INSTALL_SCRIPT", INSTALLER_DIR / "Install-SoundIsle.ps1", "Install-SoundIsle.ps1")
    uninstall_script = find_required_file(None, "SOUNDISLE_UNINSTALL_SCRIPT", INSTALLER_DIR / "Uninstall-SoundIsle.ps1", "Uninstall-SoundIsle.ps1")
    audio_helper = resolve_loopback_helper()
    files = package_files()

    env = build_env()
    log(f"SoundIsle native build {version}")
    log(f"  project : {app_root}")
    log(f"  output  : {out}")
    log(f"  go      : {go}")
    log(f"  csc     : {csc}")
    log(f"  runtime : {runtime_dir}")
    log(f"  zip     : {zip_path if zip_path else '(disabled)'}")
    log(f"  helper  : {audio_helper['exe']} <- {audio_helper['origin']} ({', '.join(s.name for s in audio_helper['sources'])})")

    go_version = run([str(go), "version"], env=env, what="go version").stdout.strip() or f"go at {go}"
    csc_version = tool_version(csc)
    if args.tests:
        log("Running Go tests (offline)...")
        proc = run([str(go), "test", "-tags", "soundnative", "./..."], cwd=APP_DIR, env=env, what="go test", timeout=1200)
        for line in (proc.stdout or "").splitlines():
            log("  " + line)
        log("  go test: PASS")

    out.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=".soundisle-stage-", dir=str(out.parent)))
    outcome = 1
    try:
        log("Preparing runtime and licenses (pinned SHA-256)...")
        runtime_info = prepare_runtime(stage, runtime_dir, ffmpeg_archive, opus_archive, args.allow_runtime_mismatch)
        runtime_sources = runtime_info.pop("_sources")
        shutil.copyfile(opus_license, stage / "OPUS-LICENSE.txt")
        shutil.copyfile(speexdsp_license, stage / "SPEEXDSP-LICENSE.txt")
        shutil.copyfile(third_party, stage / "THIRD_PARTY.txt")
        shutil.copyfile(usage, stage / "使用说明.txt")
        shutil.copyfile(install_doc, stage / "安装与卸载.txt")
        shutil.copyfile(install_script, stage / "Install-SoundIsle.ps1")
        shutil.copyfile(uninstall_script, stage / "Uninstall-SoundIsle.ps1")
        shutil.copyfile(NATIVE_DIR / "Update-SoundIsle.ps1", stage / "Update-SoundIsle.ps1")
        (stage / "VERSION").write_text(version + "\n", encoding="utf-8", newline="\n")

        log("Building SoundCore.exe (Go, -tags soundnative, offline)...")
        build_go(go, stage, env)
        log("Building SoundIsle.exe (csc, x64, .NET Framework 4.x)...")
        build_csharp(csc, stage, sources=[NATIVE_DIR / "SoundIsle.cs", NATIVE_DIR / "DeviceRouting.cs", NATIVE_DIR / "VolumeRouting.cs", NATIVE_DIR / "UpdateClient.cs", NATIVE_DIR / "ImageChat.cs", NATIVE_DIR / "ChatHistory.cs"], exe="SoundIsle.exe",
                     icon=APP_DIR / "isle.ico", target="winexe")
        log(f"Building {audio_helper['exe']} (csc /target:{audio_helper['target']}, x64, from {audio_helper['origin']})...")
        build_csharp(csc, stage, sources=audio_helper["sources"], exe=audio_helper["exe"], target=audio_helper["target"])

        log("Writing version/source markers...")
        src_info, src_files = source_marker(audio_helper["sources"])
        artifacts = {}
        for name in ("SoundCore.exe", "SoundIsle.exe", HELPER_EXE, "ffmpeg.exe", "ffplay.exe", "libopus.dll"):
            artifacts[name] = {"sha256": sha256_file(stage / name), "bytes": (stage / name).stat().st_size}
        licenses = {
            "FFmpeg LICENSE (GPLv3)": {"file": "LICENSE", "sha256": sha256_file(stage / "LICENSE")},
            "FFmpeg build README": {"file": "README.txt", "sha256": sha256_file(stage / "README.txt")},
            "Opus license": {"file": "OPUS-LICENSE.txt", "sha256": sha256_file(stage / "OPUS-LICENSE.txt")},
            "SpeexDSP/go-speexdsp license": {"file": "SPEEXDSP-LICENSE.txt", "sha256": sha256_file(stage / "SPEEXDSP-LICENSE.txt")},
            "Go/module third-party notices": {"file": "THIRD_PARTY.txt", "sha256": sha256_file(stage / "THIRD_PARTY.txt")},
        }
        build_info = {
            "schema": 1,
            "product": "SoundIsle 音岛 Windows x64 原生端",
            "package": PACKAGE_NAME,
            "version": version,
            "built_at_utc": dt.datetime.fromtimestamp(epoch, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "build_epoch": epoch,
            "generator": "native/build_native.py",
            "source": {
                "tree_sha256": src_info["tree_sha256"],
                "scope": "Go non-test sources (soundnative build inputs), C# UI, packaged docs/scripts and license snapshot",
                "git": git_info(),
                "files": src_files,
            },
            "toolchain": {
                "go": go_version,
                "go_build_env": "GOOS=windows GOARCH=amd64 CGO_ENABLED=0 GOWORK=off GOPROXY=off GOTOOLCHAIN=local",
                "go_build_flags": "-tags soundnative -trimpath -buildvcs=false -ldflags '-s -w'",
                "csc": csc_version,
                "python": platform.python_version(),
                "build_platform": platform.platform(),
            },
            "runtime": runtime_info,
            "runtime_archive_sources": runtime_sources,
            "licenses": licenses,
            "artifacts": artifacts,
            "optional_components": [],
            "audio_helper": ({"exe": audio_helper["exe"], "origin": audio_helper["origin"],
                              "sources": [src.relative_to(APP_ROOT).as_posix() for src in audio_helper["sources"]],
                              "target": audio_helper["target"], "required": True}),
            "offline": True,
            "notes": [
                "No SoundIsle.team, invite token, private key or user data is included; only the audited package allow-list is shipped.",
                "The application reads SoundIsle.team from the folder containing SoundIsle.exe; that file is supplied separately by the room owner and is intentionally not in this package.",
                "LoopbackCapture.exe is required for shared system audio on Windows 11 (process loopback excluding SoundCore's process tree); SoundCore.exe starts it with CREATE_NO_WINDOW.",
                "FFmpeg/FFplay are unmodified GPLv3 builds from gyan.dev; source/build info in README.txt and LICENSE.",
            ],
        }
        (stage / "BUILD-INFO.json").write_text(json.dumps(build_info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

        (stage / MARKER).write_text(MARKER_TEXT, encoding="utf-8", newline="\n")
        sums = write_sha256sums(stage, files)
        audit = audit_package_dir(stage, files)

        # Replace the previous build directory only now that staging is complete.
        if out.exists():
            shutil.rmtree(out)
        os.replace(stage, out)
        stage = None  # type: ignore[assignment]

        pkg_files = []
        for name in sorted(files):
            p = out / name
            pkg_files.append({"name": name, "bytes": p.stat().st_size, "sha256": sha256_file(p)})
        zip_info = None
        if zip_path is not None:
            log(f"Creating portable ZIP (deflate level {args.zip_level})...")
            zip_path.parent.mkdir(parents=True, exist_ok=True)
            make_zip(out, zip_path, epoch, args.zip_level, files)
            zip_info = {"path": str(zip_path), "bytes": zip_path.stat().st_size,
                        "sha256": sha256_file(zip_path), "top_level": "SoundIsle/"}
            log(f"  zip: {zip_path} ({zip_info['bytes']} bytes, sha256 {zip_info['sha256']})")

        report = {
            "schema": 1,
            "generated_at_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "elapsed_s": round(time.time() - started, 2),
            "version": version,
            "app_dir": str(out),
            "zip": zip_info,
            "report_path": str(report_path),
            "build_info": build_info,
            "package_files": pkg_files,
            "sha256sums": sums,
            "audit": audit,
            "optional_components": [],
            "audio_helper": build_info["audio_helper"],
            "inputs": {
                "runtime_dir": str(runtime_dir),
                "ffmpeg_archive": str(ffmpeg_archive) if ffmpeg_archive else None,
                "opus_archive": str(opus_archive) if opus_archive else None,
                "third_party": str(third_party),
                "runtime_sources": runtime_sources,
            },
            "tests": "go test -tags soundnative ./...: PASS" if args.tests else "not run (pass --tests)",
        }
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

        log("")
        log(f"Built {version} successfully in {time.time() - started:.1f}s")
        log(f"  app dir : {out}")
        if zip_info:
            log(f"  package : {zip_info['path']}  ({zip_info['bytes']} bytes)")
            log(f"            sha256 {zip_info['sha256']}")
        log(f"  report  : {report_path}")
        log(f"  source  : tree sha256 {src_info['tree_sha256']}")
        log("  artifacts:")
        for name in ("SoundCore.exe", "SoundIsle.exe", HELPER_EXE, "ffmpeg.exe", "ffplay.exe", "libopus.dll"):
            a = artifacts[name]
            log(f"    {a['sha256']}  {a['bytes']:>10}  {name}")
        outcome = 0
    finally:
        if stage is not None and stage.exists():
            shutil.rmtree(stage, ignore_errors=True)
    return outcome


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except BuildError as exc:
        print("\nBUILD FAILED: " + str(exc), file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("\nInterrupted.", file=sys.stderr)
        sys.exit(130)
