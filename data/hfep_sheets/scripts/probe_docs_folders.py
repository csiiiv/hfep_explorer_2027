#!/usr/bin/env python3
"""Probe docs-folders referenced by sheet rows for accessibility + file counts.

Uses the rclone hfep OAuth token (csevilla@simple-systems.dev) with metadata
route; falls back to anonymous folder-view probe. Handles Drive API per-minute
quota by pacing (default 2s between calls).

Output: out/_shared/docs_folder_probes.csv
"""
import argparse
import csv
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parents[3]
SHEETS = BASE / "data" / "hfep_sheets"
SHARED = SHEETS / "out" / "_shared"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36"


def get_token() -> str | None:
    try:
        out = subprocess.run(["rclone", "config", "dump"], capture_output=True, text=True, check=True).stdout
        cfg = json.loads(out)
        tok = cfg.get("hfep", {}).get("token")
        if isinstance(tok, str):
            tok = json.loads(tok)
        return tok.get("access_token")
    except Exception:
        return None


def api(url: str, token: str | None, timeout: int = 30):
    headers = {"User-Agent": UA}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", errors="replace")


def probe_folder(folder_id: str, token: str | None):
    """Return (status, detail dict)."""
    # authenticated metadata first
    fields = "id,name,mimeType,owners(emailAddress),modifiedTime,shared,capabilities(canDownload,canCopy),copyRequiresWriterPermission"
    st, body = api(f"https://www.googleapis.com/drive/v3/files/{folder_id}?fields={urllib.parse.quote(fields)}", token)
    if st == 200:
        m = json.loads(body)
        return "auth_ok", m
    # quota or permission error -> anonymous embed probe
    st2, body2 = api(f"https://drive.google.com/embeddedfolderview?id={folder_id}#list", None)
    if st2 == 200 and ("folder" in body2.lower() or "flip-entry-title" in body2):
        n = body2.count("flip-entry-title")
        return "public_view", {"n_items": n}
    detail = {"http_auth": st, "http_anon": st2, "auth_body": body[:160]}
    return f"error_auth_{st}", detail


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--pace", type=float, default=2.2, help="seconds between Drive API calls")
    args = ap.parse_args()

    # collect unique folder ids with owner facility context
    targets = []
    seen = set()
    with open(SHARED / "facility_sheet_matches.csv", newline="") as f:
        for r in csv.DictReader(f):
            m = re.search(r"/folders/([a-zA-Z0-9_-]{20,})", r.get("docs_drive_link", "") or "")
            if not m:
                continue
            fid = m.group(1)
            if fid in seen:
                continue
            seen.add(fid)
            targets.append({"folder_id": fid, "facility_code": r["facility_code"], "facility": r["facility"],
                            "sheet": r["sheet"], "tab": r["tab"]})
    print(f"unique folders to probe: {len(targets)}", file=sys.stderr)
    if args.limit:
        targets = targets[: args.limit]

    token = get_token()
    print("token:", "yes" if token else "no", file=sys.stderr)

    rows = []
    for n, t in enumerate(targets, 1):
        status, detail = probe_folder(t["folder_id"], token)
        rec = {"folder_id": t["folder_id"], "facility_code": t["facility_code"], "facility": t["facility"],
               "sheet": t["sheet"], "tab": t["tab"], "probe": status,
               "folder_name": (detail or {}).get("name", ""),
               "owner": (detail or {}).get("owners", [{}])[0].get("emailAddress", "") if isinstance(detail, dict) and detail.get("owners") else "",
               "modified": (detail or {}).get("modifiedTime", ""),
               "n_items": (detail or {}).get("n_items", ""),
               "can_download": (detail or {}).get("capabilities", {}).get("canDownload", "") if isinstance(detail, dict) and detail.get("capabilities") else "",
               "copy_requires_writer": (detail or {}).get("copyRequiresWriterPermission", "") if isinstance(detail, dict) else "",
               "detail": json.dumps(detail, ensure_ascii=False)[:300] if not isinstance(detail, dict) else ""}
        rows.append(rec)
        if status.startswith("error_auth_403") and "quota" in str(detail).lower():
            # quota: wait longer
            time.sleep(30)
        print(f"[{n}/{len(targets)}] {t['folder_id'][:16]} {t['facility'][:34]:36s} -> {status}", file=sys.stderr)
        time.sleep(args.pace)

    out = SHARED / "docs_folder_probes.csv"
    with open(out, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    from collections import Counter
    print(f"\nstatuses: {Counter(r['probe'] for r in rows)}", file=sys.stderr)
    print(f"saved -> {out}", file=sys.stderr)


if __name__ == "__main__":
    import urllib.parse
    main()
