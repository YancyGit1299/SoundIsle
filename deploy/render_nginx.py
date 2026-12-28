#!/usr/bin/env python3
"""Render the Nginx template on the server without exposing the team invite.

Run as root on Ubuntu-klgd:
  python3 render_nginx.py <template> <rendered-output>

The SoundIsle SFU authorizes WebSocket clients with the team invite from
/var/lib/soundisle-pc/team.json.  The rendered config is written with mode 0600
by the caller and must never be copied back into the public workspace.
"""
import json
import os
import pathlib
import sys

TEAM_FILE = pathlib.Path("/var/lib/soundisle-pc/team.json")
PLACEHOLDER = "__SOUNDISLE_TEAM_TOKEN__"


def main() -> None:
    if os.geteuid() != 0:
        raise SystemExit("render_nginx.py must run as root")
    if len(sys.argv) != 3:
        raise SystemExit("usage: render_nginx.py TEMPLATE OUTPUT")
    template = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
    output = pathlib.Path(sys.argv[2])
    if template.count(PLACEHOLDER) != 1:
        raise SystemExit("template must contain exactly one token placeholder")
    team = json.loads(TEAM_FILE.read_text(encoding="utf-8"))
    token = team.get("Access")
    if not isinstance(token, str) or len(token) < 32 or any(c in token for c in '"\r\n\\'):
        raise SystemExit("unexpected team invite format; refusing to render")
    rendered = template.replace(PLACEHOLDER, token)
    output.write_text(rendered, encoding="utf-8", newline="\n")
    os.chmod(output, 0o600)
    print(f"rendered {output} ({len(rendered)} bytes), credential redacted")


if __name__ == "__main__":
    main()
