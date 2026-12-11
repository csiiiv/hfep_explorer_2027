#!/usr/bin/env python3
"""Download HFEP Drive resources via authenticated rclone, then zip each folder.

Requires a working rclone remote (default: hfep) with Google Drive OAuth.

Incremental mode (default): snapshots each resource's remote state into the
manifest (per-file ID/size/mtime for folders, modifiedTime/version/md5 for
files & Sheets) and only re-downloads resources whose remote state changed.
Folder updates use `rclone sync` (only changed files transfer; deletions are
mirrored). Files/Sheets are re-exported fresh.

Examples:
  python scripts/download_with_rclone.py                          # incremental sync of public resources
  python scripts/download_with_rclone.py --check                  # report changes only, no downloads
  python scripts/download_with_rclone.py --check \\
      --status public,auth_required --kinds folder,file,open_id,spreadsheet
  python scripts/download_with_rclone.py --resource RES-0003 RES-0004
  python scripts/download_with_rclone.py --status public,auth_required \\
      --kinds folder,file,open_id,spreadsheet
  python scripts/download_with_rclone.py --force                  # ignore snapshots, re-download all
  python scripts/download_with_rclone.py --no-zip                 # keep unpacked only
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_INVENTORY = ROOT / "data" / "csv" / "link_inventory.csv"
DEFAULT_OUT = ROOT / "downloads"
DEFAULT_CHECK_REPORT = ROOT / "data" / "csv" / "download_check_report.csv"
MANIFEST_NAME = "manifest_rclone.json"
RCLONE_BIN = os.environ.get("RCLONE_BIN", str(Path.home() / ".local/bin/rclone"))


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest(out_dir: Path) -> dict:
    path = out_dir / MANIFEST_NAME
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {"version": 1, "generated_at": None, "remote": None, "resources": []}


def save_manifest(out_dir: Path, manifest: dict) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest["generated_at"] = now_iso()
    path = out_dir / MANIFEST_NAME
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(path)


def find_entry(manifest: dict, code: str) -> dict | None:
    for item in manifest["resources"]:
        if item.get("resource_code") == code:
            return item
    return None


def run(cmd: list[str], check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, check=check, text=True, capture_output=True)


def rclone_ok(remote: str) -> None:
    bin_path = Path(RCLONE_BIN)
    if not bin_path.exists():
        raise SystemExit(f"rclone not found at {bin_path}. Set RCLONE_BIN or install rclone.")
    # lightweight probe (also refreshes the OAuth token if stale)
    proc = run([RCLONE_BIN, "about", f"{remote}:"], check=False)
    if proc.returncode != 0:
        raise SystemExit(
            f"rclone remote '{remote}' not usable:\n{proc.stderr or proc.stdout}\n"
            "Fix auth first (rclone authorize / config)."
        )


# ---------------------------------------------------------------------------
# Drive v3 REST helpers (single-file/Sheet metadata; token reused from rclone)
# ---------------------------------------------------------------------------

_TOKEN_CACHE: dict = {"token": None, "remote": None}


def drive_token(remote: str, force_refresh: bool = False) -> str:
    if _TOKEN_CACHE["token"] and _TOKEN_CACHE["remote"] == remote and not force_refresh:
        return _TOKEN_CACHE["token"]
    if force_refresh:
        # Any rclone network call refreshes the stored OAuth token if expired.
        run([RCLONE_BIN, "about", f"{remote}:"], check=False)
    cfg = json.loads(subprocess.check_output([RCLONE_BIN, "config", "dump"], text=True))
    tok = json.loads(cfg[remote]["token"])["access_token"]
    _TOKEN_CACHE["token"] = tok
    _TOKEN_CACHE["remote"] = remote
    return tok


def drive_meta(file_id: str, remote: str, retries: int = 3) -> dict | None:
    """Fetch Drive v3 metadata. Returns None if inaccessible (403/404/401-after-retry)."""
    fields = (
        "id,name,mimeType,size,md5Checksum,modifiedTime,version,"
        "copyRequiresWriterPermission,capabilities(canDownload),"
        "owners(emailAddress,displayName)"
    )
    url = (
        f"https://www.googleapis.com/drive/v3/files/{file_id}"
        f"?fields={fields}&supportsAllDrives=true"
    )
    for attempt in range(retries):
        req = urllib.request.Request(
            url, headers={"Authorization": f"Bearer {drive_token(remote)}"}
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                return json.loads(resp.read().decode())
        except urllib.error.HTTPError as e:
            if e.code == 401 and attempt < retries - 1:
                drive_token(remote, force_refresh=True)
                continue
            if e.code == 403 and attempt < retries - 1:
                time.sleep(1.0 + attempt)  # likely per-second rate limit
                continue
            return None
        except Exception:
            if attempt < retries - 1:
                time.sleep(1.0 + attempt)
                continue
            return None
    return None


# ---------------------------------------------------------------------------
# Remote snapshots (change detection)
# ---------------------------------------------------------------------------

RCLONE_LIST_FLAGS = [
    "--files-only",
    "--recursive",
    "--hash",
    "--fast-list",
    "--tpslimit=8",
    "--tpslimit-burst=8",
]


def snapshot_folder(remote: str, folder_id: str) -> dict:
    """List all files under a Drive folder id -> {'type':'folder','files':{rel:{...}}}"""
    proc = run(
        [
            RCLONE_BIN,
            "lsjson",
            f"--drive-root-folder-id={folder_id}",
            f"{remote}:",
            *RCLONE_LIST_FLAGS,
        ],
        check=False,
    )
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip().splitlines()
        detail = err[-1][:160] if err else f"rc={proc.returncode}"
        return {"type": "folder", "error": detail, "files": {}}
    files: dict = {}
    total = 0
    for item in json.loads(proc.stdout or "[]"):
        rel = item.get("Path") or item.get("Name") or ""
        files[rel] = {
            "id": item.get("ID", ""),
            "size": item.get("Size", -1),
            "mtime": item.get("ModTime", ""),
            "md5": (item.get("Hashes") or {}).get("MD5", ""),
        }
        total += item.get("Size") or 0
    return {"type": "folder", "files": files, "count": len(files), "bytes": total}


def snapshot_file(meta: dict) -> dict:
    caps = meta.get("capabilities") or {}
    return {
        "type": "file",
        "id": meta.get("id", ""),
        "name": meta.get("name", ""),
        "mime": meta.get("mimeType", ""),
        "size": meta.get("size", -1),
        "md5": meta.get("md5Checksum", ""),
        "mtime": meta.get("modifiedTime", ""),
        "version": meta.get("version", 0),
        "copy_requires_writer": bool(meta.get("copyRequiresWriterPermission", False)),
        "can_download": bool(caps.get("canDownload", False)),
    }


def snapshot_changes(old: dict | None, new: dict) -> tuple[bool, list[str]]:
    """Compare an old snapshot to a new one. Returns (changed, human-readable changes)."""
    if old is None or not old:
        return False, []  # baseline; nothing to compare against
    changes: list[str] = []
    if new.get("type") != old.get("type"):
        return True, [f"type changed {old.get('type')} -> {new.get('type')}"]
    if new["type"] == "folder":
        if old.get("error") and not new.get("error"):
            changes.append("now accessible")
        elif new.get("error") and not old.get("error"):
            changes.append(f"now inaccessible: {new.get('error')}")
        elif new.get("error") and new.get("error") != old.get("error"):
            changes.append(f"error changed: {new.get('error')}")
        old_files = old.get("files") or {}
        new_files = new.get("files") or {}
        added = sorted(set(new_files) - set(old_files))
        removed = sorted(set(old_files) - set(new_files))
        modified = sorted(
            k for k in set(old_files) & set(new_files) if old_files[k] != new_files[k]
        )
        if added:
            changes.append(f"added {len(added)} file(s): {added[:3]}")
        if removed:
            changes.append(f"removed {len(removed)} file(s): {removed[:3]}")
        if modified:
            changes.append(f"modified {len(modified)} file(s): {modified[:3]}")
    else:
        for key in ("name", "size", "md5", "mtime", "version"):
            if old.get(key) != new.get(key):
                changes.append(f"{key}: {old.get(key)!r} -> {new.get(key)!r}")
        if old.get("copy_requires_writer") and not new.get("copy_requires_writer"):
            changes.append("download permission enabled")
        if not old.get("can_download") and new.get("can_download"):
            changes.append("now downloadable")
    return bool(changes), changes


# ---------------------------------------------------------------------------
# Downloaders
# ---------------------------------------------------------------------------


def zip_directory(src_dir: Path, zip_path: Path) -> dict:
    if zip_path.exists():
        zip_path.unlink()
    count = 0
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
        for path in sorted(src_dir.rglob("*")):
            if path.is_file():
                zf.write(path, arcname=str(path.relative_to(src_dir)))
                count += 1
    return {
        "zip_path": zip_path.name,
        "zip_bytes": zip_path.stat().st_size,
        "zip_sha256": sha256_file(zip_path),
        "zip_file_count": count,
    }


def count_files(dir_path: Path) -> int:
    if not dir_path.exists():
        return 0
    return sum(1 for p in dir_path.rglob("*") if p.is_file())


def download_folder(remote: str, folder_id: str, dest: Path, sync: bool = False) -> None:
    """copy (first download) or sync (update: only changed files transfer; deletions mirrored)."""
    dest.mkdir(parents=True, exist_ok=True)
    verb = "sync" if sync else "copy"
    cmd = [
        RCLONE_BIN,
        verb,
        f"--drive-root-folder-id={folder_id}",
        f"{remote}:",
        str(dest),
        "--create-empty-src-dirs",
        "--drive-skip-dangling-shortcuts",
        "--transfers=4",
        "--checkers=8",
        "--retries=5",
        "--low-level-retries=10",
        "--stats=30s",
        "--stats-one-line",
    ]
    proc = subprocess.run(cmd, text=True)
    if proc.returncode != 0:
        raise RuntimeError(
            f"rclone {verb} failed (exit {proc.returncode}) for folder_id={folder_id}"
        )


def download_file(remote: str, file_id: str, dest: Path) -> None:
    """Copy a single Drive file id into dest/ using backend copyid.

    Falls back to download_folder if the ID resolves to a directory (common for open?id= links).
    """
    dest.mkdir(parents=True, exist_ok=True)
    dest_arg = str(dest) + "/"
    cmd = [RCLONE_BIN, "backend", "copyid", f"{remote}:", file_id, dest_arg]
    proc = subprocess.run(cmd, text=True, capture_output=True)
    if proc.returncode != 0:
        err_text = (proc.stderr or "") + (proc.stdout or "")
        if "can't copyid directory" in err_text:
            download_folder(remote, file_id, dest)
            return
        raise RuntimeError(
            f"rclone copyid failed for file_id={file_id}: {proc.stderr or proc.stdout}"
        )


# ---------------------------------------------------------------------------
# Per-resource processing
# ---------------------------------------------------------------------------


def remote_snapshot(row: dict, remote: str) -> dict:
    """Build a snapshot of the resource's current remote state."""
    kind = row["resource_kind"]
    rid = str(row.get("resource_id") or "")
    if not rid:
        return {"type": "none", "error": "no_drive_id"}
    if kind == "folder":
        return snapshot_folder(remote, rid)
    meta = drive_meta(rid, remote)
    if meta is None:
        return {"type": "file", "error": "not_accessible"}
    if meta.get("mimeType") == "application/vnd.google-apps.folder":
        return snapshot_folder(remote, rid)
    return snapshot_file(meta)


def classify(row: dict, snap: dict, entry: dict | None) -> tuple[str, list[str]]:
    """Decide what to do given a remote snapshot.

    Returns (decision, changes) where decision is one of:
      unchanged | new | changed | no_drive_id | not_accessible | view_only_denied
    """
    if snap.get("type") == "none":
        return "no_drive_id", []
    if snap.get("error"):
        return "not_accessible", [snap["error"]]
    if snap["type"] == "file" and (
        snap.get("copy_requires_writer") or not snap.get("can_download")
    ):
        return "view_only_denied", ["download disabled by owner"]

    changed, changes = snapshot_changes((entry or {}).get("remote_snapshot"), snap)
    if entry and entry.get("status") == "downloaded" and not changed:
        return "unchanged", []
    if not entry or entry.get("status") != "downloaded":
        return "new", changes or ["first download"]
    return "changed", changes or ["remote state changed"]


SKIP_DECISIONS = {"unchanged", "no_drive_id", "not_accessible", "view_only_denied"}


def new_entry(row: dict) -> dict:
    return {
        "resource_code": row["resource_code"],
        "resource_kind": row["resource_kind"],
        "resource_id": row.get("resource_id"),
        "source_url": row.get("canonical_url"),
        "access_status": row.get("access_status"),
        "local_dir": row["resource_code"],
        "status": "pending",
        "error": None,
        "downloaded_at": None,
        "file_count": 0,
    }


def process_resource(
    row: dict, out_dir: Path, manifest: dict, args: argparse.Namespace
) -> tuple[dict | None, str, list[str]]:
    """Snapshot → classify → (optionally) download/update → persist manifest entry.

    Returns (entry, decision, changes).
    """
    code = row["resource_code"]
    entry = find_entry(manifest, code)
    snap = remote_snapshot(row, args.remote)
    decision, changes = classify(row, snap, entry)

    # Persist the snapshot even for skipped resources (baseline for next run)
    if entry is None:
        entry = new_entry(row)
        manifest["resources"].append(entry)
    entry["remote_snapshot"] = snap

    if args.check or decision in SKIP_DECISIONS:
        return entry, decision, changes

    dest = out_dir / code
    zip_path = out_dir / f"{code}.zip"

    try:
        if args.force:
            if dest.exists():
                shutil.rmtree(dest)
            if zip_path.exists():
                zip_path.unlink()

        if snap["type"] == "folder":
            was_downloaded = bool(entry.get("status") == "downloaded" and not args.force)
            download_folder(args.remote, row["resource_id"], dest, sync=was_downloaded)
        else:
            # single file/sheet: clear dest so renamed exports don't leave stale files
            if dest.exists():
                shutil.rmtree(dest)
            download_file(args.remote, row["resource_id"], dest)

        n = count_files(dest)
        if n == 0:
            raise RuntimeError("no files downloaded")
        entry["file_count"] = n
        if not args.no_zip:
            entry.update(zip_directory(dest, zip_path))
        entry["status"] = "downloaded"
        entry["downloaded_at"] = now_iso()
        print(
            f"  OK   {code} → {n} file(s)" + (f" + {zip_path.name}" if not args.no_zip else "")
        )
    except Exception as exc:  # noqa: BLE001
        n = count_files(dest)
        entry["error"] = f"{type(exc).__name__}: {exc}"
        entry["downloaded_at"] = now_iso()
        entry["file_count"] = n
        if n > 0:
            entry["status"] = "partial"
            if not args.no_zip:
                try:
                    entry.update(zip_directory(dest, zip_path))
                except Exception as zexc:  # noqa: BLE001
                    entry["error"] += f" | zip failed: {zexc}"
            print(f"  PARTIAL {code} → {n} file(s); {entry['error'][:200]}")
        else:
            entry["status"] = "error"
            print(f"  FAIL {code}: {entry['error']}")

    return entry, decision, changes


def select_rows(df: pd.DataFrame, args: argparse.Namespace) -> pd.DataFrame:
    statuses = {s.strip() for s in args.status.split(",") if s.strip()}
    q = df[df["access_status"].isin(statuses)].copy()
    kinds = args.kinds or ["folder", "file", "open_id"]
    q = q[q["resource_kind"].isin(kinds)]
    if args.resource:
        wanted = set(args.resource)
        q = q[q["resource_code"].isin(wanted)]
        missing = wanted - set(q["resource_code"])
        if missing:
            print(f"WARNING: not in selected status/kinds: {sorted(missing)}", file=sys.stderr)
    q = q.sort_values(["resource_kind", "resource_code"])
    if args.limit is not None:
        q = q.head(args.limit)
    return q


def write_check_report(rows: list[dict], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(
            fh,
            fieldnames=[
                "resource_code",
                "resource_kind",
                "access_status",
                "decision",
                "changes",
                "remote_count",
                "remote_bytes",
            ],
        )
        w.writeheader()
        w.writerows(rows)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--remote", default="hfep", help="rclone remote name")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--resource", nargs="+", default=None)
    parser.add_argument(
        "--status",
        default="public",
        help="Comma list from inventory access_status (public,auth_required,...)",
    )
    parser.add_argument(
        "--kinds",
        nargs="+",
        choices=["folder", "file", "open_id", "spreadsheet"],
        default=None,
    )
    parser.add_argument("--force", action="store_true")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Only check remote state for changes and write a report; do not download",
    )
    parser.add_argument(
        "--check-report",
        type=Path,
        default=DEFAULT_CHECK_REPORT,
        help="Path for the --check report CSV",
    )
    parser.add_argument("--no-zip", action="store_true", help="Do not create RES-####.zip")
    parser.add_argument(
        "--keep-unpacked",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Keep unpacked RES-####/ dir after zipping (default: keep)",
    )
    parser.add_argument("--sleep", type=float, default=0.3)
    args = parser.parse_args(argv)

    if not args.inventory.exists():
        print(f"Missing inventory: {args.inventory}", file=sys.stderr)
        return 1

    rclone_ok(args.remote)
    df = pd.read_csv(args.inventory)
    rows = select_rows(df, args)
    if rows.empty:
        print("No matching resources.")
        return 0

    args.out.mkdir(parents=True, exist_ok=True)
    manifest = load_manifest(args.out)
    manifest["remote"] = args.remote

    if args.check:
        print(
            f"Checking {len(rows)} resource(s) for remote changes "
            f"(remote '{args.remote}') — no downloads."
        )
    else:
        print(f"Syncing {len(rows)} resource(s) via rclone remote '{args.remote}' → {args.out}")

    report: list[dict] = []
    counts: dict[str, int] = {}
    downloaded = unchanged = denied = partial = failed = 0

    for _, row in rows.iterrows():
        entry, decision, changes = process_resource(row.to_dict(), args.out, manifest, args)
        counts[decision] = counts.get(decision, 0) + 1
        save_manifest(args.out, manifest)

        if args.check:
            snap = (entry or {}).get("remote_snapshot") or {}
            report.append(
                {
                    "resource_code": row["resource_code"],
                    "resource_kind": row["resource_kind"],
                    "access_status": row.get("access_status"),
                    "decision": decision,
                    "changes": "; ".join(changes) if changes else "",
                    "remote_count": snap.get("count", ""),
                    "remote_bytes": snap.get("bytes", ""),
                }
            )
            marker = {
                "unchanged": "  SAME",
                "no_drive_id": "  SKIP",
                "not_accessible": "  DENY",
                "view_only_denied": "  VIEW",
                "new": "  NEW ",
                "changed": "  CHNG",
            }.get(decision, "  ??  ")
            extra = f" | {'; '.join(changes)[:110]}" if changes else ""
            print(f"{marker} {row['resource_code']} [{decision}]{extra}")
        else:
            if decision == "unchanged":
                unchanged += 1
                print(f"  SKIP {row['resource_code']} (remote unchanged)")
            elif decision in ("no_drive_id", "not_accessible", "view_only_denied"):
                denied += 1
                print(
                    f"  DENY {row['resource_code']} ({decision}"
                    + (f": {'; '.join(changes)[:80]}" if changes else "")
                    + ")"
                )
            elif decision in ("new", "changed"):
                status = (entry or {}).get("status")
                if status == "downloaded":
                    downloaded += 1
                elif status == "partial":
                    partial += 1
                else:
                    failed += 1
        time.sleep(args.sleep)

    if args.check:
        write_check_report(report, args.check_report)
        print("\n=== Check summary ===")
        for k, v in sorted(counts.items(), key=lambda kv: -kv[1]):
            print(f"  {k:24s} {v}")
        print(f"Report: {args.check_report}")
        return 0

    print(
        f"\nDone. downloaded={downloaded} partial={partial} failed={failed} "
        f"unchanged={unchanged} denied={denied} manifest={args.out / MANIFEST_NAME}"
    )
    print("Decision counts:", dict(sorted(counts.items(), key=lambda kv: -kv[1])))
    return 0 if failed == 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())
