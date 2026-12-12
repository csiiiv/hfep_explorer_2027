#!/usr/bin/env python3
"""Test authenticated access routes for one HFEP sheet (default: RES-0203).

Routes tested with the rclone OAuth token (drive.readonly scope):
  1. Drive v3 files.get metadata (owner, flags, modified time)
  2. Drive v3 export alt=media (csv / xlsx)
  3. gviz/tq with Authorization header
  4. gviz/tq anonymous (baseline)

Usage: python3 test_auth_access.py [RES-CODE]
"""
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

SHEETS_DIR = Path(__file__).resolve().parents[1]  # data/hfep_sheets/
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36"


def get_token() -> str:
    """Return a fresh access token via rclone (handles refresh)."""
    out = subprocess.run(
        ["rclone", "config", "dump"], capture_output=True, text=True, check=True
    ).stdout
    cfg = json.loads(out)
    tok = cfg["hfep"]["token"]
    if isinstance(tok, str):
        tok = json.loads(tok)
    return tok["access_token"]


def req(url: str, headers: dict, timeout: int = 30) -> tuple[int, bytes]:
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def main() -> None:
    code = sys.argv[1] if len(sys.argv) > 1 else "RES-0203"
    import csv as _csv
    inv = {}
    with open(Path(__file__).resolve().parents[3] / "data" / "csv" / "link_inventory.csv", newline="") as f:
        for row in _csv.DictReader(f):
            inv[row["resource_code"]] = row
    url = inv[code]["canonical_url"]
    sid = re.search(r"/spreadsheets/d/([a-zA-Z0-9_-]+)", url).group(1)
    print(f"{code}: sheet_id={sid}")

    token = get_token()
    auth = {"Authorization": f"Bearer {token}"}

    # 1. metadata
    meta_url = f"https://www.googleapis.com/drive/v3/files/{sid}?fields=id,name,mimeType,owners(displayName,emailAddress),modifiedTime,copyRequiresWriterPermission,capabilities(canCopy,canDownload,canReadRevisions),permissionIds,shared,viewedByMeTime"
    st, body = req(meta_url, auth)
    print(f"\n[1] Drive metadata: HTTP {st}")
    if st == 200:
        m = json.loads(body)
        print(json.dumps(m, indent=2))
    else:
        print(body[:400])

    # 2. export
    for fmt, mime in [("csv", "text/csv"), ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")]:
        exp_url = f"https://www.googleapis.com/drive/v3/files/{sid}/export?mimeType={urllib.parse.quote(mime)}"
        st, body = req(exp_url, auth)
        size = len(body)
        print(f"\n[2] Drive export {fmt}: HTTP {st}, {size:,} bytes")
        if st == 200:
            out = SHEETS_DIR / "raw" / f"{code}_auth_export.{fmt}"
            out.write_bytes(body)
            print(f"    saved -> {out}")
        else:
            print("    " + body[:300].decode(errors="replace"))

    # 3. gviz with auth
    gv = f"https://docs.google.com/spreadsheets/d/{sid}/gviz/tq?tqx=out:json&headers=1"
    st, body = req(gv, {**auth, "User-Agent": UA})
    print(f"\n[3] gviz+auth: HTTP {st}, {len(body):,} bytes")
    if st == 200 and b"setResponse(" in body:
        m = re.search(r'setResponse\((.*)\);?\s*$', body.decode(errors="replace"), re.S)
        j = json.loads(m.group(1))
        t = j.get("table", {})
        print(f"    table: rows={len(t.get('rows') or [])} cols={len(t.get('cols') or [])}")
    else:
        print("    " + body[:200].decode(errors="replace"))

    # 4. gviz anonymous baseline
    st, body = req(gv, {"User-Agent": UA})
    print(f"\n[4] gviz anon: HTTP {st}, {len(body):,} bytes")
    if st == 200 and b"setResponse(" in body:
        print("    works anonymously too")


if __name__ == "__main__":
    import urllib.parse
    main()
