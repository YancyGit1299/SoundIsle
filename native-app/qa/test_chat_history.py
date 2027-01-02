#!/usr/bin/env python3
"""Compile and run the offline C# chat history cache tests."""
import argparse, json, pathlib, subprocess, sys, tempfile, os, re

def main():
    here = pathlib.Path(__file__).resolve().parent
    app = here.parent
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=pathlib.Path, default=here / "evidence" / "native-rc18-20270102" / "chat-history-tests.json")
    args = ap.parse_args()
    csc = pathlib.Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")
    src = app / "native" / "ChatHistory.cs"
    tests = here / "ChatHistoryTests.cs"
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="soundisle-chat-history-"))
    exe = tmp / "ChatHistoryTests.exe"
    cmd = [str(csc), "/nologo", "/target:exe", "/platform:x64", "/optimize+", "/codepage:65001",
           "/r:System.Web.Extensions.dll", "/out:" + str(exe), str(src), str(tests)]
    comp = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
    result = {"kind": "soundisle.chat-history-tests", "compile_exit": comp.returncode, "compile_stderr": comp.stderr[-2000:]}
    log = ""
    exit_code = 1
    passed = failed = 0
    if comp.returncode == 0:
        run = subprocess.run([str(exe)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
        exit_code = run.returncode
        log = (run.stdout or "") + (run.stderr or "")
        m = re.search(r'\{"passed":(\d+),"failed":(\d+)\}', log)
        if m:
            passed, failed = int(m.group(1)), int(m.group(2))
        else:
            failed = 1
    result.update({"exit_code": exit_code, "passed": passed, "failed": failed, "log": log})
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    args.out.with_suffix(".txt").write_text(log, encoding="utf-8")
    print(log.strip())
    print(json.dumps({"passed": passed, "failed": failed, "exit": exit_code}))
    try:
        import shutil; shutil.rmtree(tmp, ignore_errors=True)
    except Exception:
        pass
    return 0 if exit_code == 0 and failed == 0 and passed > 0 else 1

if __name__ == "__main__":
    sys.exit(main())
