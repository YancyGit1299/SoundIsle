import importlib.util, sys, shutil, hashlib
from pathlib import Path
spec = importlib.util.spec_from_file_location("bn", sys.argv[1])
bn = importlib.util.module_from_spec(spec); spec.loader.exec_module(bn)
out = Path(sys.argv[2])
csc = bn.find_csc(None)
for choice, want in (("none", None), ("auto", "LoopbackCapture.exe"), ("loopback", "LoopbackCapture.exe"), ("systemaudio", "SystemAudioCapture.exe")):
    comp = bn.resolve_audio_helper(choice)
    got = comp["exe"] if comp else None
    print(choice, "->", got, "sources:", [s.name for s in comp["sources"]] if comp else None)
    assert got == want, (choice, got, want)
    if comp:
        d = out / choice; d.mkdir(parents=True, exist_ok=True)
        bn.build_csharp(csc, d, comp["sources"], comp["exe"], target=comp["target"])
        exe = d / comp["exe"]; data = exe.read_bytes()
        print("  built", exe.name, len(data), hashlib.sha256(data).hexdigest()[:16], "PE machine x64 OK")
        bn.check_pe_x64(exe)
        if comp["exe"] == "LoopbackCapture.exe":
            # keep only one LoopbackCapture copy for optional --probe check
            pass
print("HELPER RESOLUTION OK")
