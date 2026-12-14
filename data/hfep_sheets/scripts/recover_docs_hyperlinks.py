#!/usr/bin/env python3
"""Recover underlying Drive URLs from Sheets cell hyperlinks.

Problem
-------
gviz/tq (sheet_fetcher.py) only returns cell *display text*. Many
"DRIVE LINK OF DOCUMENTARY REQUIREMENTS" cells are Insert→Link hyperlinks
whose label is a filename or "File", while the real URL is stored as cell
hyperlink metadata. Export/xlsx is blocked on these view-only workbooks.

Solution
--------
Call the Google Sheets API spreadsheets.get with includeGridData and read
each cell's `hyperlink` (and rich-text link runs). Merge recovered URLs into
facility_supporting_data.csv and rewrite docs_url where missing.

Requirements
------------
1. Enable Sheets API for the rclone OAuth client project
   (currently 202264815644):
   https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=202264815644
2. Re-auth rclone hfep with spreadsheets.readonly (in addition to
   drive.readonly), e.g. edit the remote scope then:
     rclone config reconnect hfep:

Usage
-----
  python3 recover_docs_hyperlinks.py [--codes RES-0271] [--dry-run]
  python3 enrich_supporting.py   # optional if you also refresh other cols
  python3 merge_into_catalog.py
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

BASE = Path(__file__).resolve().parents[3]
SHEETS = BASE / "data" / "hfep_sheets"
RAW = SHEETS / "raw"
SHARED = SHEETS / "out" / "_shared"
LINK_INV = BASE / "data" / "csv" / "link_inventory.csv"
OUT_CSV = SHARED / "docs_hyperlinks_recovered.csv"

DOCS_HEADER = "DRIVE LINK OF DOCUMENTARY REQUIREMENTS"
UA = "Mozilla/5.0 HFEP-docs-hyperlink-recovery"


def get_access_token() -> str:
    out = subprocess.run(
        ["rclone", "config", "dump"], capture_output=True, text=True, check=True
    ).stdout
    tok = json.loads(out)["hfep"]["token"]
    if isinstance(tok, str):
        tok = json.loads(tok)
    return tok["access_token"]


def http_json(url: str, token: str, timeout: int = 120) -> dict:
    req = urllib.request.Request(
        url, headers={"Authorization": f"Bearer {token}", "User-Agent": UA}
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode())


def sheet_targets(codes: set[str] | None) -> list[dict]:
    with open(LINK_INV, newline="") as f:
        rows = list(csv.DictReader(f))
    out = []
    for r in rows:
        if r.get("resource_kind") != "spreadsheet":
            continue
        code = r["resource_code"]
        if codes and code not in codes:
            continue
        url = r.get("canonical_url") or ""
        m = re.search(r"/spreadsheets/d/([a-zA-Z0-9_-]+)", url)
        if not m:
            continue
        out.append({"code": code, "sheet_id": m.group(1), "url": url})
    return out


def cell_hyperlink(cell: dict) -> str | None:
    """Extract URL from Sheets API CellData."""
    if not cell:
        return None
    href = cell.get("hyperlink")
    if href:
        return href
    # rich text runs may carry links even when top-level hyperlink is absent
    for run in cell.get("textFormatRuns") or []:
        link = ((run.get("format") or {}).get("link") or {}).get("uri")
        if link:
            return link
    # =HYPERLINK("url", "label") formulas
    ue = cell.get("userEnteredValue") or {}
    formula = ue.get("formulaValue") or ""
    m = re.search(r'HYPERLINK\("([^"]+)"', formula, re.I)
    if m:
        return m.group(1)
    return None


def col_letter(n: int) -> str:
    """1-based column index -> A1 letter(s)."""
    s = ""
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def find_docs_col_index(headers: list[str]) -> int | None:
    for i, h in enumerate(headers):
        if DOCS_HEADER in (h or "").replace("\n", " ").strip().upper():
            return i
    return None


def recover_sheet(token: str, sheet_id: str, tab_name: str, gid: str | None) -> list[dict]:
    """Return [{row, label, url}] for docs-column hyperlinks on one tab."""
    # Resolve headers via gviz-cached raw when possible (cheap); still need API for URLs.
    fields = (
        "sheets(properties(sheetId,title),"
        "data(rowData(values(formattedValue,hyperlink,textFormatRuns,userEnteredValue))))"
    )
    # Prefer named range for the whole tab — API returns all columns.
    range_q = urllib.parse.quote(f"'{tab_name}'")
    url = (
        f"https://sheets.googleapis.com/v4/spreadsheets/{sheet_id}"
        f"?includeGridData=true&ranges={range_q}&fields={urllib.parse.quote(fields)}"
    )
    data = http_json(url, token)
    sheets = data.get("sheets") or []
    if not sheets:
        return []
    sh = sheets[0]
    rows = ((sh.get("data") or [{}])[0].get("rowData")) or []
    if not rows:
        return []

    header_vals = [
        ((c.get("formattedValue") or "").replace("\n", " ").strip())
        for c in (rows[0].get("values") or [])
    ]
    di = find_docs_col_index(header_vals)
    if di is None:
        # try any header row among first 3
        for hi in range(min(3, len(rows))):
            header_vals = [
                ((c.get("formattedValue") or "").replace("\n", " ").strip())
                for c in (rows[hi].get("values") or [])
            ]
            di = find_docs_col_index(header_vals)
            if di is not None:
                break
    if di is None:
        return []

    recovered = []
    for r_i, rd in enumerate(rows):
        vals = rd.get("values") or []
        if di >= len(vals):
            continue
        cell = vals[di] or {}
        label = (cell.get("formattedValue") or "").strip()
        href = cell_hyperlink(cell)
        if not href:
            continue
        recovered.append({
            "sheet_row": r_i + 1,  # 1-based incl. header
            "label": label,
            "url": href,
            "col": col_letter(di + 1),
        })
    return recovered


def load_tab_meta(code: str) -> list[dict]:
    raw_path = RAW / f"{code}.json"
    if not raw_path.exists():
        return []
    raw = json.loads(raw_path.read_text())
    tabs = []
    for tb in raw.get("tabs") or []:
        if "error" in tb or not tb.get("name"):
            continue
        tabs.append({"name": tb["name"], "gid": str(tb.get("gid") or "")})
    return tabs


def patch_supporting_csv(url_by_key: dict[tuple[str, str, str], str], dry_run: bool) -> int:
    """facility_supporting_data keyed by (sheet, tab, sheet_facility norm) is hard;
    instead match on sheet+tab+sheet_row when present, else sheet+label text.
    """
    path = SHARED / "facility_supporting_data.csv"
    if not path.exists():
        print(f"missing {path}", file=sys.stderr)
        return 0
    rows = list(csv.DictReader(path.open()))
    fields = list(rows[0].keys()) if rows else []
    for col in ("docs_url", "docs_hyperlink_recovered"):
        if col not in fields:
            fields.append(col)

    # Build lookup from recovered CSV if present
    recovered_path = OUT_CSV
    by_sheet_row: dict[tuple[str, str, str], str] = {}
    by_sheet_label: dict[tuple[str, str], str] = {}
    if recovered_path.exists():
        for r in csv.DictReader(recovered_path.open()):
            by_sheet_row[(r["sheet"], r["tab"], r["sheet_row"])] = r["url"]
            lab = (r.get("label") or "").strip()
            if lab and not lab.lower().startswith("http"):
                by_sheet_label[(r["sheet"], lab)] = r["url"]

    n = 0
    for row in rows:
        sheet = row.get("sheet") or ""
        tab = row.get("tab") or ""
        label = (row.get(DOCS_HEADER) or "").strip()
        existing = (row.get("docs_url") or "").strip()
        if existing:
            continue
        url = None
        srow = (row.get("sheet_row") or "").strip()
        if sheet and tab and srow:
            url = by_sheet_row.get((sheet, tab, srow))
        if not url and sheet and label:
            url = by_sheet_label.get((sheet, label))
        if not url:
            continue
        row["docs_url"] = url
        row["docs_hyperlink_recovered"] = "TRUE"
        n += 1

    if not dry_run and n:
        with path.open("w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            w.writerows(rows)
    return n


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--codes", nargs="*", default=None)
    ap.add_argument("--sleep", type=float, default=0.4)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-api", action="store_true", help="only patch CSV from existing recovery file")
    args = ap.parse_args()
    codes = set(args.codes) if args.codes else None

    SHARED.mkdir(parents=True, exist_ok=True)
    recovered_rows: list[dict] = []

    if not args.skip_api:
        token = get_access_token()
        # quick capability probe
        try:
            http_json(
                "https://sheets.googleapis.com/v4/spreadsheets/"
                "1eQAqKR82Se0J5eK3eg1SYb1jj51qPXRynsnZr6SwYKE"
                "?fields=spreadsheetId",
                token,
                timeout=30,
            )
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="replace")
            print("Sheets API probe failed:", e.code, body[:500], file=sys.stderr)
            print(
                "\nEnable Sheets API + re-auth rclone with spreadsheets.readonly "
                "(see script docstring).",
                file=sys.stderr,
            )
            sys.exit(2)

        targets = sheet_targets(codes)
        print(f"targets: {len(targets)}", file=sys.stderr)
        for i, t in enumerate(targets, 1):
            tabs = load_tab_meta(t["code"])
            if not tabs:
                print(f"[{i}] {t['code']} no raw tabs — skip", file=sys.stderr)
                continue
            for tb in tabs:
                try:
                    found = recover_sheet(token, t["sheet_id"], tb["name"], tb.get("gid"))
                except urllib.error.HTTPError as e:
                    print(
                        f"[{i}] {t['code']}/{tb['name']} HTTP {e.code}",
                        file=sys.stderr,
                    )
                    time.sleep(args.sleep * 2)
                    continue
                n_new = 0
                for hit in found:
                    label = hit["label"]
                    url = hit["url"]
                    # keep rows where URL differs from label (true hyperlinks)
                    # or label empty but URL present
                    if label and label.strip() == url.strip():
                        continue
                    if "drive.google.com" not in url and not url.startswith("http"):
                        continue
                    recovered_rows.append({
                        "sheet": t["code"],
                        "sheet_id": t["sheet_id"],
                        "tab": tb["name"],
                        "gid": tb.get("gid") or "",
                        "sheet_row": str(hit["sheet_row"]),
                        "col": hit["col"],
                        "label": label,
                        "url": url,
                    })
                    n_new += 1
                print(
                    f"[{i}/{len(targets)}] {t['code']} {tb['name']}: "
                    f"{n_new} hyperlinks (non-plaintext)",
                    file=sys.stderr,
                )
                time.sleep(args.sleep)

        fields = [
            "sheet", "sheet_id", "tab", "gid", "sheet_row", "col", "label", "url"
        ]
        if not args.dry_run:
            with OUT_CSV.open("w", newline="") as f:
                w = csv.DictWriter(f, fieldnames=fields)
                w.writeheader()
                w.writerows(recovered_rows)
            print(f"wrote {OUT_CSV} ({len(recovered_rows)} rows)", file=sys.stderr)
        else:
            print(f"dry-run: would write {len(recovered_rows)} rows", file=sys.stderr)

    n_patch = patch_supporting_csv({}, dry_run=args.dry_run)
    print(f"supporting CSV docs_url filled from hyperlinks: {n_patch}", file=sys.stderr)


if __name__ == "__main__":
    main()
