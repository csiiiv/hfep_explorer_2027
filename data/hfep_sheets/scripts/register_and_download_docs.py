#!/usr/bin/env python3
"""Register newly discovered public docs folders and download them.

Pipeline for updating document coverage (without replacing primary sheet links):

1. Collect unique docs folders from facility sheet_support (or docs_folder_probes)
2. Skip folders already in link_inventory
3. Assign new RES-#### codes starting after max existing
4. Append to link_inventory.csv + write facility_docs_map.csv
5. rclone sync public non-empty folders into downloads/RES-####/
6. Update manifest_rclone.json entries
7. Write coverage report used by merge_into_catalog

Usage:
  python3 register_and_download_docs.py --dry-run
  python3 register_and_download_docs.py --download
  python3 register_and_download_docs.py --download --limit 5
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import subprocess
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

BASE = Path(__file__).resolve().parents[3]
SHEETS = BASE / "data" / "hfep_sheets"
SHARED = SHEETS / "out" / "_shared"
CSV_DIR = BASE / "data" / "csv"
DL_DIR = BASE / "downloads"
MANIFEST = DL_DIR / "manifest_rclone.json"
CATALOG = BASE / "data" / "json" / "facilities_catalog.json"
REMOTE = "hfep"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def inventory_folder_ids() -> dict[str, dict]:
    out = {}
    with open(CSV_DIR / "link_inventory.csv", newline="") as f:
        for r in csv.DictReader(f):
            m = re.search(r"/folders/([a-zA-Z0-9_-]{20,})|/d/([a-zA-Z0-9_-]{20,})", r.get("canonical_url") or "")
            rid = next((g for g in m.groups() if g), None) if m else None
            if rid:
                out[rid] = r
    return out


def next_res_code() -> int:
    with open(CSV_DIR / "link_inventory.csv", newline="") as f:
        codes = [int(r["resource_code"].split("-")[1]) for r in csv.DictReader(f)]
    return max(codes) + 1


def collect_targets(pending_only: bool) -> list[dict]:
    """Unique docs folders with facility list + probe info."""
    cat = json.loads(CATALOG.read_text())
    probes = {r["folder_id"]: r for r in csv.DictReader((SHARED / "docs_folder_probes.csv").open())}
    by_folder: dict[str, dict] = {}

    for f in cat["facilities"]:
        is_pend = (not f["download"].get("downloaded")) or f["download"].get("remote_updated") or f["download"].get("reason") == "remote_updated"
        if pending_only and not is_pend:
            continue
        ss = f.get("sheet_support") or {}
        fid = ss.get("docs_folder_id")
        url = ss.get("docs_url")
        if not fid or not url:
            continue
        probe = probes.get(fid) or (ss.get("docs_probe") or {})
        status = probe.get("status") or probe.get("probe") or ""
        n_items = probe.get("n_items")
        if n_items is None and isinstance(ss.get("docs_probe"), dict):
            n_items = ss["docs_probe"].get("n_items")
        try:
            n_items = int(n_items) if n_items is not None else 0
        except (TypeError, ValueError):
            n_items = 0
        if fid not in by_folder:
            by_folder[fid] = {
                "folder_id": fid,
                "url": url,
                "probe_status": status,
                "n_items": n_items,
                "folder_name": probe.get("folder_name") or "",
                "facilities": [],
            }
        by_folder[fid]["facilities"].append({
            "facility_code": f["facility_code"],
            "facility": f["facility"],
            "region": f["region"],
            "province": f["province"],
        })
    return sorted(by_folder.values(), key=lambda x: (-x["n_items"], x["folder_id"]))


def append_inventory(new_rows: list[dict]) -> None:
    path = CSV_DIR / "link_inventory.csv"
    with path.open(newline="") as f:
        reader = csv.DictReader(f)
        fields = list(reader.fieldnames or [])
        existing = list(reader)
    for r in new_rows:
        row = {k: "" for k in fields}
        row.update({k: r.get(k, "") for k in fields if k in r})
        # ensure required display fields
        row["resource_code"] = r["resource_code"]
        row["resource_kind"] = "folder"
        row["resource_id"] = r["folder_id"]
        row["canonical_url"] = r["url"]
        row["access_status"] = "public"
        row["n_facilities"] = str(len(r["facilities"]))
        row["regions"] = "; ".join(sorted({x["region"] for x in r["facilities"] if x.get("region")}))
        row["provinces"] = "; ".join(sorted({x["province"] for x in r["facilities"] if x.get("province")}))
        row["facilities_sample"] = "; ".join(x["facility"][:40] for x in r["facilities"][:3])
        row["download_strategy"] = "rclone_folder"
        row["suggested_dir"] = r["resource_code"]
        row["access_detail"] = f"docs_folder_from_sheet;n_items={r['n_items']}"
        existing.append(row)
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(existing)


def write_docs_map(rows: list[dict]) -> Path:
    path = SHARED / "facility_docs_map.csv"
    out = []
    for r in rows:
        for fac in r["facilities"]:
            out.append({
                "facility_code": fac["facility_code"],
                "facility": fac["facility"],
                "region": fac.get("region", ""),
                "province": fac.get("province", ""),
                "docs_resource_code": r["resource_code"],
                "docs_folder_id": r["folder_id"],
                "docs_url": r["url"],
                "probe_status": r["probe_status"],
                "n_items": r["n_items"],
                "already_in_inventory": r.get("already_in_inventory", False),
            })
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(out[0].keys()) if out else ["facility_code"])
        w.writeheader()
        w.writerows(out)
    return path


def rclone_sync(folder_id: str, dest: Path) -> tuple[str, int]:
    dest.mkdir(parents=True, exist_ok=True)
    src = f"{REMOTE}:{{{folder_id}}}"
    cmd = ["rclone", "sync", src, str(dest), "--drive-root-folder-id", folder_id, "-v", "--stats", "0"]
    # Prefer copyurl-style: rclone backend for shared folder by id
    # Using: rclone sync hfep: dest --drive-root-folder-id FOLDER_ID
    cmd = ["rclone", "sync", f"{REMOTE}:", str(dest), "--drive-root-folder-id", folder_id, "--fast-list"]
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode != 0:
        return f"error: {(p.stderr or p.stdout)[-300:]}", 0
    files = [x for x in dest.rglob("*") if x.is_file()]
    return "downloaded", len(files)


def update_manifest(entries: list[dict]) -> None:
    if MANIFEST.exists():
        man = json.loads(MANIFEST.read_text())
    else:
        man = {"version": 1, "generated_at": None, "remote": REMOTE, "resources": []}
    by_code = {r["resource_code"]: r for r in man.get("resources", [])}
    for e in entries:
        by_code[e["resource_code"]] = e
    man["resources"] = list(by_code.values())
    man["generated_at"] = now_iso()
    MANIFEST.write_text(json.dumps(man, indent=2, ensure_ascii=False) + "\n")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pending-only", action="store_true", default=True)
    ap.add_argument("--all-facilities", action="store_true")
    ap.add_argument("--download", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--min-items", type=int, default=1, help="only register folders with at least N items")
    args = ap.parse_args()
    pending_only = not args.all_facilities

    known = inventory_folder_ids()
    targets = collect_targets(pending_only=pending_only)
    public = [t for t in targets if t["probe_status"] == "public_view" and t["n_items"] >= args.min_items]
    print(f"targets (pending_only={pending_only}): {len(targets)} folders", file=sys.stderr)
    print(f"public non-empty (>= {args.min_items}): {len(public)}", file=sys.stderr)

    next_n = next_res_code()
    to_register = []
    already = []
    for t in public:
        if t["folder_id"] in known:
            t["resource_code"] = known[t["folder_id"]]["resource_code"]
            t["already_in_inventory"] = True
            already.append(t)
        else:
            t["resource_code"] = f"RES-{next_n:04d}"
            t["already_in_inventory"] = False
            next_n += 1
            to_register.append(t)

    print(f"already in inventory: {len(already)}; NEW to register: {len(to_register)}", file=sys.stderr)
    if args.limit is not None:
        to_register = to_register[: args.limit]
        print(f"limited NEW register/download to {len(to_register)}", file=sys.stderr)

    all_mapped = already + to_register
    map_path = write_docs_map(all_mapped)
    print(f"facility_docs_map -> {map_path} ({sum(len(t['facilities']) for t in all_mapped)} rows)", file=sys.stderr)

    if args.dry_run:
        for t in to_register[:15]:
            print(f"  would register {t['resource_code']} {t['folder_id'][:16]} n={t['n_items']} facs={len(t['facilities'])}", file=sys.stderr)
        print("dry-run: no inventory/download changes", file=sys.stderr)
        return

    if to_register:
        append_inventory(to_register)
        print(f"appended {len(to_register)} rows to link_inventory.csv", file=sys.stderr)

    if not args.download:
        print("registered only (pass --download to sync folders)", file=sys.stderr)
        return

    # download NEW + already-known public folders that aren't downloaded yet
    man = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {"resources": []}
    man_by_code = {r["resource_code"]: r for r in man.get("resources", [])}
    download_list = [t for t in (already + to_register) if t["n_items"] >= args.min_items]
    if args.limit is not None:
        # when limiting, prefer new ones already sliced
        download_list = to_register if to_register else download_list[: args.limit]

    results = []
    for i, t in enumerate(download_list, 1):
        code = t["resource_code"]
        dest = DL_DIR / code
        existing = man_by_code.get(code)
        if existing and existing.get("status") == "downloaded" and existing.get("file_count", 0) > 0:
            print(f"[{i}/{len(download_list)}] {code} already downloaded ({existing['file_count']} files)", file=sys.stderr)
            results.append(existing)
            continue
        print(f"[{i}/{len(download_list)}] {code} syncing {t['folder_id'][:18]}…", file=sys.stderr)
        status, nfiles = rclone_sync(t["folder_id"], dest)
        entry = {
            "resource_code": code,
            "resource_kind": "folder",
            "resource_id": t["folder_id"],
            "source_url": t["url"],
            "access_status": "public",
            "local_dir": code,
            "status": status if status == "downloaded" else "error",
            "error": None if status == "downloaded" else status,
            "downloaded_at": now_iso() if status == "downloaded" else None,
            "file_count": nfiles,
            "zip_path": None,
            "origin": "sheet_docs_folder",
        }
        results.append(entry)
        print(f"    -> {entry['status']} files={nfiles}", file=sys.stderr)

    update_manifest(results)
    ok = sum(1 for r in results if r.get("status") == "downloaded")
    print(f"\ndownload done: {ok}/{len(results)} ok; manifest updated", file=sys.stderr)

    # coverage snapshot
    cov = {
        "generated_at": now_iso(),
        "folders_registered": len(to_register),
        "folders_downloaded_ok": ok,
        "facility_docs_map": str(map_path.relative_to(BASE)),
        "pending_facilities_with_docs_folder": sum(len(t["facilities"]) for t in all_mapped),
    }
    (SHARED / "docs_coverage_snapshot.json").write_text(json.dumps(cov, indent=2))
    print(f"coverage snapshot -> {SHARED / 'docs_coverage_snapshot.json'}", file=sys.stderr)


if __name__ == "__main__":
    main()
