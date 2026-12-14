#!/usr/bin/env python3
"""List path / filename / URL for sheet-linked docs targets (no download).

Reads registered RES-0375+ inventory (or --all-queue from facility_docs_map)
and walks folders via Drive API. Writes:
  out/_shared/docs_path_inventory.csv   (one row per file/path)
  out/_shared/docs_path_summary.csv     (one row per resource)

Flags inaccessible roots (404/403) in summary access_status.
"""
from __future__ import annotations

import argparse
import csv
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parents[3]
SHARED = BASE / "data" / "hfep_sheets" / "out" / "_shared"
CSV_DIR = BASE / "data" / "csv"
CATALOG = BASE / "data" / "json" / "facilities_catalog.json"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36"
FOLDER_MIME = "application/vnd.google-apps.folder"


def get_token() -> str:
    cfg = json.loads(subprocess.check_output(["rclone", "config", "dump"], text=True))
    tok = cfg["hfep"]["token"]
    if isinstance(tok, str):
        tok = json.loads(tok)
    return tok["access_token"]


def api(url: str, token: str, timeout: int = 45, retries: int = 6):
    """Drive API call with backoff on per-minute quota 403s."""
    last_st, last_body = -1, {"error": {"message": "no attempt"}}
    for attempt in range(retries):
        req = urllib.request.Request(
            url, headers={"Authorization": f"Bearer {token}", "User-Agent": UA}
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8", errors="replace"))
        except urllib.error.HTTPError as e:
            try:
                body = json.loads(e.read().decode("utf-8", errors="replace"))
            except Exception:
                body = {"error": {"message": str(e)}}
            last_st, last_body = e.code, body
            msg = str((body.get("error") or {}).get("message") or "")
            if e.code == 403 and "Quota exceeded" in msg:
                wait = min(90, 8 * (2 ** attempt))
                print(f"    quota hit; sleep {wait}s…", flush=True)
                time.sleep(wait)
                continue
            return e.code, body
        except Exception as e:
            last_st, last_body = -1, {"error": {"message": str(e)}}
            time.sleep(2)
    return last_st, last_body


def drive_get(file_id: str, token: str) -> tuple[int, dict]:
    fields = "id,name,mimeType,size,webViewLink,owners(emailAddress),modifiedTime"
    url = (
        f"https://www.googleapis.com/drive/v3/files/{file_id}"
        f"?fields={urllib.parse.quote(fields)}&supportsAllDrives=true"
    )
    return api(url, token)


def inventory_from_local(code: str, root_url: str, facs: str, root_name: str = "") -> list[dict]:
    """Build path rows from an already-downloaded downloads/{code}/ tree."""
    dest = BASE / "downloads" / code
    if not dest.exists():
        return []
    rows = []
    for p in sorted(dest.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(dest).as_posix()
        rows.append({
            "resource_code": code,
            "facilities_sample": facs,
            "root_name": root_name or code,
            "root_url": root_url,
            "path": rel,
            "filename": p.name,
            "file_id": "",
            "mime_type": "",
            "size": str(p.stat().st_size),
            "url": root_url,  # per-file Drive URL unknown offline
            "access_status": "ok_local",
        })
    return rows


def drive_list_children(folder_id: str, token: str) -> tuple[int, list[dict]]:
    files: list[dict] = []
    page = None
    while True:
        q = urllib.parse.quote(f"'{folder_id}' in parents and trashed=false")
        fields = urllib.parse.quote(
            "nextPageToken,files(id,name,mimeType,size,webViewLink)"
        )
        url = (
            f"https://www.googleapis.com/drive/v3/files?q={q}&fields={fields}"
            f"&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true"
        )
        if page:
            url += f"&pageToken={urllib.parse.quote(page)}"
        st, body = api(url, token)
        if st != 200:
            return st, files
        files.extend(body.get("files") or [])
        page = body.get("nextPageToken")
        if not page:
            return 200, files


def walk_folder(root_id: str, root_name: str, token: str, pace: float, max_depth: int = 8):
    """Yield dicts for every file (and optionally empty dirs) under root."""
    rows = []
    stack = [(root_id, root_name, 0)]  # id, path_prefix, depth
    errors = []
    while stack:
        fid, prefix, depth = stack.pop()
        if depth > max_depth:
            errors.append(f"max_depth at {prefix}")
            continue
        time.sleep(pace)
        st, children = drive_list_children(fid, token)
        if st != 200:
            errors.append(f"list {st} at {prefix}")
            continue
        if not children and depth > 0:
            rows.append({
                "path": prefix,
                "filename": "",
                "is_dir": True,
                "file_id": fid,
                "mime_type": FOLDER_MIME,
                "size": "",
                "url": f"https://drive.google.com/drive/folders/{fid}",
                "empty_dir": True,
            })
        for ch in children:
            name = ch.get("name") or ""
            path = f"{prefix}/{name}" if prefix else name
            mime = ch.get("mimeType") or ""
            cid = ch.get("id") or ""
            if mime == FOLDER_MIME:
                rows.append({
                    "path": path,
                    "filename": name,
                    "is_dir": True,
                    "file_id": cid,
                    "mime_type": mime,
                    "size": "",
                    "url": f"https://drive.google.com/drive/folders/{cid}",
                    "empty_dir": False,
                })
                if depth < max_depth:
                    stack.append((cid, path, depth + 1))
            else:
                url = ch.get("webViewLink") or (
                    f"https://drive.google.com/file/d/{cid}/view"
                    if cid else ""
                )
                rows.append({
                    "path": path,
                    "filename": name,
                    "is_dir": False,
                    "file_id": cid,
                    "mime_type": mime,
                    "size": ch.get("size") or "",
                    "url": url,
                    "empty_dir": False,
                })
    return rows, errors


def load_targets(min_res: int = 375) -> list[dict]:
    """Registered sheet-docs resources from link_inventory."""
    out = []
    with (CSV_DIR / "link_inventory.csv").open() as f:
        for r in csv.DictReader(f):
            n = int(r["resource_code"].split("-")[1])
            if n >= min_res:
                out.append(r)
    return sorted(out, key=lambda r: r["resource_code"])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--min-res", type=int, default=375)
    ap.add_argument("--pace", type=float, default=1.2, help="sleep between Drive list calls")
    ap.add_argument("--max-depth", type=int, default=2,
                    help="folder walk depth (1=root children only; default 2)")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--include-wvmc", action="store_true", help="include RES-0396 large pack")
    ap.add_argument("--prefer-local", action="store_true", default=True,
                    help="use downloads/{RES}/ tree when present (default)")
    ap.add_argument("--remote-only", action="store_true",
                    help="always hit Drive API even if local tree exists")
    args = ap.parse_args()

    token = get_token()
    targets = load_targets(args.min_res)
    if not args.include_wvmc:
        targets = [t for t in targets if t["resource_code"] != "RES-0396"]
    if args.limit:
        targets = targets[: args.limit]

    SHARED.mkdir(parents=True, exist_ok=True)
    inv_path = SHARED / "docs_path_inventory.csv"
    sum_path = SHARED / "docs_path_summary.csv"

    inv_rows: list[dict] = []
    summaries: list[dict] = []

    print(f"listing {len(targets)} resources…", flush=True)
    for i, t in enumerate(targets, 1):
        code = t["resource_code"]
        rid = t["resource_id"]
        kind = t.get("resource_kind") or "folder"
        facs = t.get("facilities_sample") or ""
        root_url = t.get("canonical_url") or ""
        print(f"[{i}/{len(targets)}] {code} {kind} {facs[:42]}…", flush=True)

        if args.prefer_local and not args.remote_only:
            local_rows = inventory_from_local(code, root_url, facs)
            if local_rows:
                inv_rows.extend(local_rows)
                summaries.append({
                    "resource_code": code,
                    "resource_kind": kind,
                    "resource_id": rid,
                    "root_name": "(from local download)",
                    "root_url": root_url,
                    "facilities_sample": facs,
                    "access_status": "ok_local",
                    "error": "",
                    "n_files": len(local_rows),
                    "n_paths": len(local_rows),
                })
                print(f"    -> local: {len(local_rows)} files", flush=True)
                continue

        st, meta = drive_get(rid, token)
        if st != 200:
            err = (meta.get("error") or {}).get("message") or str(meta)[:120]
            access = f"inaccessible_{st}"
            print(f"    -> {access}: {err}", flush=True)
            summaries.append({
                "resource_code": code,
                "resource_kind": kind,
                "resource_id": rid,
                "root_name": "",
                "root_url": root_url,
                "facilities_sample": facs,
                "access_status": access,
                "error": err,
                "n_files": 0,
                "n_paths": 0,
            })
            continue

        root_name = meta.get("name") or ""
        root_url = meta.get("webViewLink") or root_url
        mime = meta.get("mimeType") or ""

        if kind == "file" or mime != FOLDER_MIME:
            url = meta.get("webViewLink") or f"https://drive.google.com/file/d/{rid}/view"
            inv_rows.append({
                "resource_code": code,
                "facilities_sample": facs,
                "root_name": root_name,
                "root_url": url,
                "path": root_name,
                "filename": root_name,
                "file_id": rid,
                "mime_type": mime,
                "size": meta.get("size") or "",
                "url": url,
                "access_status": "ok",
            })
            summaries.append({
                "resource_code": code,
                "resource_kind": "file",
                "resource_id": rid,
                "root_name": root_name,
                "root_url": url,
                "facilities_sample": facs,
                "access_status": "ok",
                "error": "",
                "n_files": 1,
                "n_paths": 1,
            })
            print(f"    -> file ok: {root_name}", flush=True)
            time.sleep(args.pace)
            continue

        files, errors = walk_folder(rid, root_name, token, args.pace, max_depth=args.max_depth)
        for fr in files:
            inv_rows.append({
                "resource_code": code,
                "facilities_sample": facs,
                "root_name": root_name,
                "root_url": root_url,
                "path": fr["path"],
                "filename": fr["filename"],
                "file_id": fr["file_id"],
                "mime_type": fr["mime_type"],
                "size": fr["size"],
                "url": fr["url"],
                "access_status": "ok",
            })
        n_files = sum(1 for fr in files if not fr.get("is_dir"))
        access = "ok" if not errors else ("partial" if files else "list_error")
        summaries.append({
            "resource_code": code,
            "resource_kind": "folder",
            "resource_id": rid,
            "root_name": root_name,
            "root_url": root_url,
            "facilities_sample": facs,
            "access_status": access,
            "error": "; ".join(errors)[:300],
            "n_files": n_files,
            "n_paths": len(files),
        })
        print(f"    -> folder ok: {n_files} files ({root_name[:50]})", flush=True)

    # write CSVs
    inv_fields = [
        "resource_code", "facilities_sample", "root_name", "root_url",
        "path", "filename", "file_id", "mime_type", "size", "url", "access_status",
    ]
    with inv_path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=inv_fields)
        w.writeheader()
        w.writerows(inv_rows)

    sum_fields = [
        "resource_code", "resource_kind", "resource_id", "root_name", "root_url",
        "facilities_sample", "access_status", "error", "n_files", "n_paths",
    ]
    with sum_path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=sum_fields)
        w.writeheader()
        w.writerows(summaries)

    ok = [s for s in summaries if s["access_status"].startswith("ok")]
    quota = [s for s in summaries if "Quota" in (s.get("error") or "") or s["access_status"] == "inaccessible_403" and "Quota" in (s.get("error") or "")]
    # true access failures: 404 / non-quota 403 / list_error without files
    bad = [
        s for s in summaries
        if not s["access_status"].startswith("ok")
        and "Quota exceeded" not in (s.get("error") or "")
    ]
    quota_only = [
        s for s in summaries
        if not s["access_status"].startswith("ok")
        and "Quota exceeded" in (s.get("error") or "")
    ]
    print(f"\nWrote {inv_path.relative_to(BASE)}  ({len(inv_rows)} path rows)", flush=True)
    print(f"Wrote {sum_path.relative_to(BASE)}  ({len(summaries)} resources)", flush=True)
    print(
        f"accessible={len(ok)}  true_inaccessible={len(bad)}  quota_deferred={len(quota_only)}",
        flush=True,
    )
    if bad:
        print("\nINACCESSIBLE (real):", flush=True)
        for s in bad:
            print(
                f"  {s['resource_code']}  {s['access_status']}  "
                f"{s['facilities_sample'][:40]}  {s['root_url']}",
                flush=True,
            )
            if s.get("error"):
                print(f"    error: {s['error'][:160]}", flush=True)
    if quota_only:
        print(f"\nQUOTA deferred ({len(quota_only)}) — retry later; not true dead links", flush=True)


if __name__ == "__main__":
    main()
