#!/usr/bin/env python3
"""Probe docs links for pending facilities classified as docs_link_unprobed.

Targets every pending facility with a sanitized docs_url that has no
docs_probe entry yet (link shapes: folder or file). Uses the rclone hfep
token for Drive metadata; falls back to anonymous embed probe for folders.
Merges results into out/_shared/docs_folder_probes.csv (id-keyed) so
merge_into_catalog picks them up as docs_probe.

Usage:
  python3 probe_pending_reason_links.py            # probe all unprobed
  python3 probe_pending_reason_links.py --limit 5  # smoke test
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pending_reasons import (  # noqa: E402
    BASE,
    classify_facility,
    extract_docs_id,
    is_pending,
    sanitize_docs_url,
)

SHARED = BASE / "data" / "hfep_sheets" / "out" / "_shared"
CATALOG = BASE / "data" / "json" / "facilities_catalog.json"
PROBES = SHARED / "docs_folder_probes.csv"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36"


def get_token() -> str | None:
    try:
        out = subprocess.run(
            ["rclone", "config", "dump"], capture_output=True, text=True, check=True
        ).stdout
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
    """Return (status, detail). Mirrors probe_docs_folders.probe_folder."""
    fields = "id,name,mimeType,owners(emailAddress),modifiedTime,shared,capabilities(canDownload,canCopy),copyRequiresWriterPermission"
    st, body = api(
        f"https://www.googleapis.com/drive/v3/files/{folder_id}?fields={urllib.parse.quote(fields)}",
        token,
    )
    if st == 200:
        return "auth_ok", json.loads(body)
    st2, body2 = api(
        f"https://drive.google.com/embeddedfolderview?id={folder_id}#list", None
    )
    if st2 == 200 and ("folder" in body2.lower() or "flip-entry-title" in body2):
        return "public_view", {"n_items": body2.count("flip-entry-title")}
    return f"error_auth_{st}", {"http_auth": st, "http_anon": st2}


def probe_file(file_id: str, token: str | None):
    """Return (status, detail) for a Drive file (open?id= shape)."""
    fields = "id,name,mimeType,owners(emailAddress),modifiedTime,shared,capabilities(canDownload,canCopy),copyRequiresWriterPermission"
    st, body = api(
        f"https://www.googleapis.com/drive/v3/files/{file_id}?fields={urllib.parse.quote(fields)}",
        token,
    )
    if st == 200:
        return "auth_ok", json.loads(body)
    return f"error_auth_{st}", {"http": st}


def load_existing_probes() -> dict[str, dict]:
    if not PROBES.exists():
        return {}
    out = {}
    with PROBES.open(newline="") as f:
        for r in csv.DictReader(f):
            out[r["folder_id"]] = r
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--pace", type=float, default=2.2, help="seconds between Drive API calls")
    args = ap.parse_args()

    cat = json.loads(CATALOG.read_text())
    tabs_docs = None  # not needed for target selection
    existing = load_existing_probes()

    # collect targets: pending + docs_link_unprobed + no probe by folder/file id
    targets: list[dict] = []
    seen_ids: set[str] = set()
    for f in cat["facilities"]:
        if not is_pending(f):
            continue
        if f.get("pending_reason") != "docs_link_unprobed":
            # fall back to live classification for robustness
            continue
        ss = f.get("sheet_support") or {}
        url = sanitize_docs_url(ss.get("docs_url"))
        doc_id, kind = extract_docs_id(url)
        if not doc_id or kind not in ("folder", "file"):
            continue
        if doc_id in seen_ids or doc_id in existing:
            continue
        seen_ids.add(doc_id)
        targets.append({
            "doc_id": doc_id,
            "kind": kind,
            "facility_code": f["facility_code"],
            "facility": f["facility"],
            "sheet": ss.get("sheet") or "",
            "tab": ss.get("tab") or "",
        })

    print(f"unprobed docs links (unique ids): {len(targets)}", file=sys.stderr)
    if args.limit:
        targets = targets[: args.limit]

    token = get_token()
    print("rclone token:", "yes" if token else "no", file=sys.stderr)

    new_rows: list[dict] = []
    for n, t in enumerate(targets, 1):
        if t["kind"] == "folder":
            status, detail = probe_folder(t["doc_id"], token)
        else:
            status, detail = probe_file(t["doc_id"], token)
        rec = {
            "folder_id": t["doc_id"],  # shared column name (id-keyed join)
            "facility_code": t["facility_code"],
            "facility": t["facility"],
            "sheet": t["sheet"],
            "tab": t["tab"],
            "probe": status,
            "folder_name": (detail or {}).get("name", "") if isinstance(detail, dict) else "",
            "owner": (
                detail.get("owners", [{}])[0].get("emailAddress", "")
                if isinstance(detail, dict) and detail.get("owners")
                else ""
            ),
            "modified": (detail or {}).get("modifiedTime", "") if isinstance(detail, dict) else "",
            "n_items": (detail or {}).get("n_items", "") if isinstance(detail, dict) else "",
            "can_download": (
                detail.get("capabilities", {}).get("canDownload", "")
                if isinstance(detail, dict) and detail.get("capabilities")
                else ""
            ),
            "copy_requires_writer": (
                detail.get("copyRequiresWriterPermission", "")
                if isinstance(detail, dict)
                else ""
            ),
            "detail": json.dumps(detail, ensure_ascii=False)[:300] if isinstance(detail, dict) else "",
        }
        new_rows.append(rec)
        print(
            f"[{n}/{len(targets)}] {t['kind']} {t['doc_id'][:16]} {t['facility'][:34]:36s} -> {status}",
            file=sys.stderr,
        )
        time.sleep(args.pace)

    if new_rows:
        # merge into probes CSV (id-keyed; preserve existing rows)
        all_rows = list(existing.values()) + new_rows
        with PROBES.open("w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(new_rows[0].keys()))
            w.writeheader()
            w.writerows(all_rows)
        from collections import Counter

        print(f"\nnew probe statuses: {Counter(r['probe'] for r in new_rows)}", file=sys.stderr)
        print(f"saved -> {PROBES} ({len(all_rows)} total rows)", file=sys.stderr)
    else:
        print("nothing to probe", file=sys.stderr)


if __name__ == "__main__":
    main()
