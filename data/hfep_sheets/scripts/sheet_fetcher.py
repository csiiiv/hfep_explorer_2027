#!/usr/bin/env python3
"""Fetch all readable tabs from view-only HFEP Google Sheets via the gviz/tq endpoint.

Works anonymously (no API keys) against sheets that block download/export
(`copyRequiresWriterPermission=true`). Discovers tabs from the htmlview page,
then pulls each tab as JSON via gviz/tq and writes normalized CSVs + a manifest.

Usage:
  python3 sheet_fetcher.py [--codes RES-0203 RES-0254] [--limit N] [--refresh]
                           [--only-tabs 2027] [--retries N]
"""
import argparse
import csv
import hashlib
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

BASE = Path(__file__).resolve().parents[3]          # repo root (HFEP/)
SHEETS_DIR = BASE / "data" / "hfep_sheets"
RAW_DIR = SHEETS_DIR / "raw"
OUT_DIR = SHEETS_DIR / "out"
LOG_DIR = SHEETS_DIR / "logs"
LINK_INV = BASE / "data" / "csv" / "link_inventory.csv"

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36"
GVIZ_BASE = "https://docs.google.com/spreadsheets/d/{sid}/gviz/tq"


def get_access_token() -> str | None:
    """Fresh access token from the rclone hfep remote (csevilla@simple-systems.dev)."""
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


def http_get(url: str, retries: int = 3, timeout: int = 30, auth: str | None = None) -> str:
    headers = {"User-Agent": UA}
    if auth:
        headers["Authorization"] = f"Bearer {auth}"
    last = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as e:
            # 401/403-auth: retry without auth (sheet may be publicly viewable)
            if auth and e.code in (401, 403):
                try:
                    r2 = urllib.request.Request(url, headers={"User-Agent": UA})
                    with urllib.request.urlopen(r2, timeout=timeout) as resp:
                        return resp.read().decode("utf-8", errors="replace")
                except urllib.error.HTTPError as e2:
                    e = e2
            if e.code in (429, 500, 502, 503) and attempt < retries:
                time.sleep(2 * attempt)
                continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            last = e
            if attempt < retries:
                time.sleep(2 * attempt)
                continue
            raise
    raise last or RuntimeError("unreachable")


def parse_gviz_json(body: str) -> dict:
    m = re.search(r"setResponse\((.*)\);?\s*$", body, re.S)
    if not m:
        raise ValueError("not a gviz JSON response (maybe an error page)")
    return json.loads(m.group(1))


def sheet_id_from_url(url: str) -> str | None:
    m = re.search(r"/spreadsheets/d/([a-zA-Z0-9_-]+)", url or "")
    return m.group(1) if m else None


def discover_tabs(sid: str, retries: int, auth: str | None = None) -> list[dict]:
    """Return [{'gid': '0', 'name': '2026'}, ...] from the htmlview page."""
    body = http_get(f"https://docs.google.com/spreadsheets/d/{sid}/htmlview", retries=retries, auth=auth)
    tabs = re.findall(r'name:\s*"([^"]*)"[^}]*gid:\s*"(\d+)"', body)
    if not tabs:
        # single-tab sheet: default gid 0
        return [{"gid": "0", "name": "default"}]
    return [{"name": name, "gid": gid} for name, gid in tabs]


def gviz_cells(body_json: dict) -> tuple[list[str], list[list[str]]]:
    """Return (headers, rows). Falsy cells -> ''."""
    t = body_json.get("table", {})
    cols = t.get("cols", [])
    headers = [(c.get("label") or "").strip() or (c.get("id") or "?") for c in cols]
    rows = []
    for r in t.get("rows", []) or []:
        cells = r.get("c") or []
        vals = []
        for j in range(len(headers)):
            c = cells[j] if j < len(cells) else None
            if c is None or c.get("v") is None:
                vals.append("")
            elif c.get("f") is not None:
                vals.append(str(c["f"]))
            else:
                vals.append(str(c["v"]))
        rows.append(vals)
    return headers, rows


def snapshot_sig(headers: list[str], rows: list[list[str]]) -> str:
    h = hashlib.sha1(json.dumps([headers, rows]).encode()).hexdigest()[:16]
    return h


def load_targets() -> list[dict]:
    """All spreadsheet resources from link_inventory.csv."""
    with open(LINK_INV, newline="") as f:
        rows = list(csv.DictReader(f))
    targets = []
    for r in rows:
        if r.get("resource_kind") != "spreadsheet":
            continue
        url = r.get("canonical_url") or r.get("sample_raw_link") or r.get("link_clean") or ""
        sid = sheet_id_from_url(url)
        if sid:
            targets.append({
                "code": r["resource_code"],
                "sheet_id": sid,
                "url": url,
                "regions": r.get("regions", ""),
            })
    return targets


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--codes", nargs="*", default=None, help="only these resource codes")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--only-tabs", nargs="*", default=None, help="only tab names containing these strings")
    ap.add_argument("--retries", type=int, default=3)
    ap.add_argument("--refresh", action="store_true", help="refetch even if raw JSON exists")
    ap.add_argument("--sleep", type=float, default=1.0, help="seconds between sheet requests")
    ap.add_argument("--anon", action="store_true", help="skip authenticated requests")
    args = ap.parse_args()

    for d in (RAW_DIR, OUT_DIR, LOG_DIR):
        d.mkdir(parents=True, exist_ok=True)

    token = None if args.anon else get_access_token()
    if token:
        print("using authenticated requests (rclone hfep token)", file=sys.stderr)
    else:
        print("no rclone token available; running anonymous", file=sys.stderr)

    targets = load_targets()
    if args.codes:
        targets = [t for t in targets if t["code"] in set(args.codes)]
    if args.limit:
        targets = targets[: args.limit]
    print(f"targets: {len(targets)} spreadsheets", file=sys.stderr)

    manifest = []
    for n, t in enumerate(targets, 1):
        code, sid = t["code"], t["sheet_id"]
        raw_path = RAW_DIR / f"{code}.json"
        log = {"code": code, "sheet_id": sid, "fetched_at": datetime.now(timezone.utc).isoformat()}

        if raw_path.exists() and not args.refresh:
            try:
                raw = json.loads(raw_path.read_text())
                log["from_cache"] = True
            except json.JSONDecodeError:
                raw = None
        else:
            raw = None

        if raw is None:
            # discover tabs then fetch each as JSON
            try:
                tabs = discover_tabs(sid, args.retries, auth=token)
            except Exception as e:
                log["status"] = "tab_discovery_failed"
                log["error"] = str(e)[:300]
                manifest.append(log)
                print(f"[{n}/{len(targets)}] {code} TAB-DISCOVERY-FAIL {e}", file=sys.stderr)
                continue
            raw = {"code": code, "sheet_id": sid, "url": t["url"], "tabs": []}
            for tb in tabs:
                if args.only_tabs and not any(s.lower() in (tb["name"] or "").lower() for s in args.only_tabs):
                    continue
                url = f"{GVIZ_BASE.format(sid=sid)}?tqx=out:json&headers=1&gid={tb['gid']}"
                try:
                    body = http_get(url, retries=args.retries, auth=token)
                    j = parse_gviz_json(body)
                    tbl = j.get("table", {})
                    headers, rows = gviz_cells(j)
                    raw["tabs"].append({
                        "gid": tb["gid"], "name": tb["name"],
                        "headers": headers,
                        "n_rows": len(rows),
                        "data": rows,
                        "status": j.get("status", "ok"),
                    })
                except Exception as e:
                    raw["tabs"].append({"gid": tb["gid"], "name": tb["name"], "error": str(e)[:300]})
                time.sleep(0.4)
            raw_path.write_text(json.dumps(raw, ensure_ascii=False))
            log["from_cache"] = False

        # write CSVs per tab
        n_ok = 0
        for tb in raw.get("tabs", []):
            if "error" in tb:
                continue
            safe_name = re.sub(r"[^A-Za-z0-9_-]+", "_", tb["name"])[:40] or "tab"
            path = OUT_DIR / f"{code}__{safe_name}.csv"
            with open(path, "w", newline="") as f:
                w = csv.writer(f)
                w.writerow(tb["headers"])
                w.writerows(tb["data"])
            n_ok += 1

        errs = [tb for tb in raw.get("tabs", []) if "error" in tb]
        log["status"] = "ok" if not errs and raw.get("tabs") else ("partial" if raw.get("tabs") else "no_tabs")
        log["n_tabs"] = len(raw.get("tabs", []))
        log["n_tabs_ok"] = n_ok
        log["tab_names"] = [tb["name"] for tb in raw.get("tabs", [])]
        log["n_rows_per_tab"] = {tb["name"]: tb.get("n_rows") for tb in raw.get("tabs", [])}
        manifest.append(log)
        print(f"[{n}/{len(targets)}] {code} {log['status']} tabs={log['n_tabs']} ok={n_ok}", file=sys.stderr)
        time.sleep(args.sleep)

    # manifest
    mpath = SHEETS_DIR / "sheets_manifest.json"
    merged = []
    if mpath.exists():
        try:
            prev = json.loads(mpath.read_text())
            by_code = {p["code"]: p for p in prev}
            for m in manifest:
                by_code[m["code"]] = m
            merged = list(by_code.values())
        except Exception:
            merged = manifest
    else:
        merged = manifest
    mpath.write_text(json.dumps(merged, ensure_ascii=False, indent=1))
    (LOG_DIR / "fetch_run.log").write_text(
        "\n".join(json.dumps(m, ensure_ascii=False) for m in manifest) + "\n"
    )
    ok = sum(1 for m in manifest if m["status"] == "ok")
    print(f"\ndone: {ok}/{len(targets)} sheets ok; manifest -> sheets_manifest.json", file=sys.stderr)


if __name__ == "__main__":
    main()
