#!/usr/bin/env python3
"""Recover Drive hyperlink URLs from view-only HFEP sheets via Playwright.

Modes
-----
  (default) catalog-matched facilities missing docs_url
  --all-rows   every opaque docs-column cell in raw/*.json (for local sheet recreation)

Mechanics
---------
  Open workbook tab → jump to docs cell (#gid=&range=ColRow) → Alt+Enter → capture Drive URL.
  Sheet groups run in parallel (--workers). Results append incrementally so runs are resumable.

Usage:
  python3 recover_docs_hyperlinks_playwright.py --all-rows --workers 8
  python3 recover_docs_hyperlinks_playwright.py --all-rows --codes RES-0271 --limit 30
  python3 recover_docs_hyperlinks_playwright.py   # catalog facilities only
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import time
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

BASE = Path(__file__).resolve().parents[3]
SHEETS = BASE / "data" / "hfep_sheets"
RAW = SHEETS / "raw"
SHARED = SHEETS / "out" / "_shared"
SUPPORT = SHARED / "facility_supporting_data.csv"
OUT_FAC = SHARED / "docs_hyperlinks_recovered.csv"
OUT_ALL = SHARED / "docs_hyperlinks_all_rows.csv"
LINKS_DIR = SHARED / "sheet_docs_links"
DOCS_HEADER = "DRIVE LINK OF DOCUMENTARY REQUIREMENTS"
MIRROR_TABS = {"COMPLIANT", "VETTED", "REQUIREMENTS"}


def col_letter(idx0: int) -> str:
    n = idx0 + 1
    s = ""
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def sheet_meta(code: str) -> dict | None:
    p = RAW / f"{code}.json"
    if not p.exists():
        return None
    return json.loads(p.read_text())


def docs_col_letter_from_headers(hdr: list[str]) -> str | None:
    for i, h in enumerate(hdr):
        if DOCS_HEADER in (h or "").upper():
            return col_letter(i)
    return None


def docs_col_index(hdr: list[str]) -> int | None:
    for i, h in enumerate(hdr):
        if DOCS_HEADER in (h or "").upper():
            return i
    return None


def label_kind(s: str) -> str:
    s = (s or "").strip()
    if not s:
        return "empty"
    if re.search(r"https?://\S*drive\.google\.com/\S+", s):
        return "url_in_text"
    if s.lower() in ("file", "files", "folder", "link", "see file", "see folder"):
        return "hyperlink_label"
    if re.search(r"\.(pdf|docx?|xlsx?|zip)\b", s, re.I):
        return "hyperlink_label"
    return "other_text"


def normalize_drive_url(url: str) -> str:
    url = (url or "").split("#")[0].strip()
    if "/file/d/" in url:
        m = re.search(r"/file/d/([a-zA-Z0-9_-]+)", url)
        if m:
            return f"https://drive.google.com/file/d/{m.group(1)}/view"
    if "/folders/" in url:
        m = re.search(r"/folders/([a-zA-Z0-9_-]+)", url)
        if m:
            return f"https://drive.google.com/drive/folders/{m.group(1)}"
    if "id=" in url:
        qs = parse_qs(urlparse(url).query)
        if qs.get("id"):
            return f"https://drive.google.com/open?id={qs['id'][0]}"
    return url


def load_done_keys(path: Path) -> set[tuple[str, str, str]]:
    if not path.exists():
        return set()
    done = set()
    with path.open(newline="") as f:
        for r in csv.DictReader(f):
            if r.get("ok") == "TRUE" and r.get("url"):
                done.add((r.get("sheet") or "", r.get("tab") or "", str(r.get("sheet_row") or "")))
    return done


def load_targets_facilities(codes: set[str] | None, limit: int | None, done: set) -> list[dict]:
    if not SUPPORT.exists():
        raise SystemExit(f"missing {SUPPORT}")
    out = []
    for r in csv.DictReader(SUPPORT.open()):
        if str(r.get("matched")).lower() not in ("true", "1", "yes"):
            continue
        sheet = r.get("sheet") or ""
        if codes and sheet not in codes:
            continue
        if (r.get("docs_url") or "").strip():
            continue
        label = (r.get(DOCS_HEADER) or "").strip()
        if not label or "drive.google.com" in label or label.startswith("http"):
            continue
        row_s = (r.get("sheet_row") or "").strip()
        if not row_s.isdigit():
            continue
        key = (sheet, r.get("tab") or "", row_s)
        if key in done:
            continue
        out.append({
            "facility_code": r.get("facility_code") or "",
            "sheet": sheet,
            "tab": r.get("tab") or "",
            "sheet_row": int(row_s),
            "label": label,
            "sheet_facility": r.get("sheet_facility") or "",
        })
        if limit and len(out) >= limit:
            break
    return out


def load_targets_all_rows(
    codes: set[str] | None,
    limit: int | None,
    done: set,
    include_mirror_tabs: bool,
) -> list[dict]:
    out = []
    for p in sorted(RAW.glob("RES-*.json")):
        if "_" in p.stem:
            continue
        code = p.stem
        if codes and code not in codes:
            continue
        raw = json.loads(p.read_text())
        for tb in raw.get("tabs") or []:
            if "error" in tb:
                continue
            tab = tb.get("name") or ""
            if not include_mirror_tabs and tab.upper() in MIRROR_TABS:
                continue
            hdr = [(h or "").replace("\n", " ").strip() for h in tb.get("headers") or []]
            di = docs_col_index(hdr)
            if di is None:
                continue
            fi = next((i for i, h in enumerate(hdr) if h.upper() == "FACILITY NAME"), None)
            for i, row in enumerate(tb.get("data") or []):
                label = (row[di] if di < len(row) else "") or ""
                if label_kind(label) not in ("hyperlink_label", "other_text"):
                    continue
                sheet_row = i + 2  # header row 1
                key = (code, tab, str(sheet_row))
                if key in done:
                    continue
                fac = ""
                if fi is not None and fi < len(row):
                    fac = row[fi] or ""
                out.append({
                    "facility_code": "",
                    "sheet": code,
                    "tab": tab,
                    "sheet_row": sheet_row,
                    "label": label.strip(),
                    "sheet_facility": fac,
                })
                if limit and len(out) >= limit:
                    return out
    return out


def formula_bar(page) -> str:
    return page.evaluate(
        """() => {
          const el = document.querySelector('#t-formula-bar-input')
            || document.querySelector('.cell-input');
          return el ? (el.innerText || el.textContent || '').trim() : '';
        }"""
    )


def jump_to(page, gid: str, a1: str) -> None:
    page.keyboard.press("Escape")
    page.wait_for_timeout(60)
    page.evaluate(
        """([gid, a1]) => { location.hash = `gid=${gid}&range=${a1}`; }""",
        [gid, a1],
    )
    page.wait_for_timeout(400)
    name = page.locator("#t-name-box")
    try:
        cur = name.input_value(timeout=1000)
    except Exception:
        cur = ""
    if cur.replace("$", "").upper() != a1.upper():
        try:
            name.click(timeout=1200)
            name.fill(a1)
            page.keyboard.press("Enter")
            page.wait_for_timeout(350)
        except Exception:
            pass


def follow_link(page, context) -> str | None:
    urls: list[str] = []

    def on_page(pg):
        try:
            pg.wait_for_load_state("domcontentloaded", timeout=10000)
        except Exception:
            pass
        urls.append(pg.url)
        try:
            pg.close()
        except Exception:
            pass

    context.on("page", on_page)
    try:
        page.keyboard.press("Alt+Enter")
        page.wait_for_timeout(2400)
        if not any("drive.google.com" in (u or "") for u in urls):
            page.keyboard.press("Alt+Enter")
            page.wait_for_timeout(2400)
    finally:
        try:
            context.remove_listener("page", on_page)
        except Exception:
            pass
    for u in urls:
        if "drive.google.com" in u:
            return normalize_drive_url(u)
    return None


def process_group(job: dict) -> list[dict]:
    sheet = job["sheet"]
    tab = job["tab"]
    items = job["items"]
    sleep = job["sleep"]
    headed = job["headed"]
    worker_id = job["worker_id"]

    raw = sheet_meta(sheet)
    if not raw:
        print(f"[w{worker_id}] {sheet}: no raw — skip", file=sys.stderr, flush=True)
        return []
    tb = next((t for t in (raw.get("tabs") or []) if t.get("name") == tab and "error" not in t), None)
    if not tb:
        print(f"[w{worker_id}] {sheet}/{tab}: tab missing — skip", file=sys.stderr, flush=True)
        return []
    gid = str(tb.get("gid") or "")
    hdr = [(h or "").replace("\n", " ").strip() for h in tb.get("headers") or []]
    col = docs_col_letter_from_headers(hdr)
    if not gid or not col:
        print(f"[w{worker_id}] {sheet}/{tab}: no gid/col — skip", file=sys.stderr, flush=True)
        return []
    sid = raw.get("sheet_id")
    sheet_url = (
        f"https://docs.google.com/spreadsheets/d/{sid}/edit"
        f"#gid={gid}&range={col}{items[0]['sheet_row']}"
    )
    print(
        f"[w{worker_id}] open {sheet}/{tab} gid={gid} col={col} n={len(items)}",
        file=sys.stderr,
        flush=True,
    )

    recovered: list[dict] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=not headed)
        context = browser.new_context(viewport={"width": 1400, "height": 900})
        page = context.new_page()
        try:
            page.goto(sheet_url, wait_until="domcontentloaded", timeout=120000)
            page.wait_for_timeout(10000)
            jump_to(page, gid, f"{col}{items[0]['sheet_row']}")
            page.wait_for_timeout(500)
        except Exception as e:
            print(f"[w{worker_id}] {sheet}/{tab} goto FAIL: {e}", file=sys.stderr, flush=True)
            browser.close()
            return []

        for i, t in enumerate(items, 1):
            a1 = f"{col}{t['sheet_row']}"
            try:
                jump_to(page, gid, a1)
                fb = formula_bar(page)
                url = None
                if "drive.google.com" in (fb or "") or (fb or "").startswith("http"):
                    m = re.search(r"https://\S*drive\.google\.com/\S+", fb)
                    url = normalize_drive_url(m.group(0).rstrip(").,")) if m else None
                if not url:
                    url = follow_link(page, context)
                label_ok = (not t["label"]) or (
                    t["label"][:20].lower() in (fb or "").lower()
                    or (fb or "").lower() in t["label"].lower()
                    or "drive.google.com" in (fb or "")
                )
                ok = bool(url) and label_ok
                recovered.append({
                    "facility_code": t.get("facility_code") or "",
                    "sheet": sheet,
                    "sheet_id": sid,
                    "tab": tab,
                    "gid": gid,
                    "sheet_row": t["sheet_row"],
                    "col": col,
                    "sheet_facility": t.get("sheet_facility") or "",
                    "label": t["label"],
                    "formula_bar": fb,
                    "url": url if ok else (url or ""),
                    "ok": "TRUE" if ok else "FALSE",
                })
                if i == 1 or i == len(items) or i % 25 == 0 or not ok:
                    print(
                        f"[w{worker_id}] [{i}/{len(items)}] {sheet} {a1} "
                        f"{'OK' if ok else 'MISS'} {(url or fb or '')[:55]}",
                        file=sys.stderr,
                        flush=True,
                    )
            except Exception as e:
                recovered.append({
                    "facility_code": t.get("facility_code") or "",
                    "sheet": sheet,
                    "sheet_id": sid or "",
                    "tab": tab,
                    "gid": gid,
                    "sheet_row": t["sheet_row"],
                    "col": col or "",
                    "sheet_facility": t.get("sheet_facility") or "",
                    "label": t["label"],
                    "formula_bar": "",
                    "url": "",
                    "ok": "FALSE",
                })
                print(f"[w{worker_id}] [{i}/{len(items)}] {a1} ERR {e}", file=sys.stderr, flush=True)
            time.sleep(sleep)

        browser.close()
    return recovered


FIELDS = [
    "facility_code", "sheet", "sheet_id", "tab", "gid", "sheet_row", "col",
    "sheet_facility", "label", "formula_bar", "url", "ok",
]


def append_results(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    exists = path.exists() and path.stat().st_size > 0
    with path.open("a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS, extrasaction="ignore")
        if not exists:
            w.writeheader()
        w.writerows(rows)


def write_link_sidecars(path: Path) -> None:
    """Build per-sheet JSON maps: tab -> row -> {label, url, facility}."""
    if not path.exists():
        return
    by_sheet: dict[str, dict] = defaultdict(lambda: {"sheet_id": "", "tabs": defaultdict(dict)})
    with path.open(newline="") as f:
        for r in csv.DictReader(f):
            if r.get("ok") != "TRUE" or not r.get("url"):
                continue
            code = r["sheet"]
            by_sheet[code]["sheet_id"] = r.get("sheet_id") or by_sheet[code]["sheet_id"]
            by_sheet[code]["tabs"][r["tab"]][str(r["sheet_row"])] = {
                "label": r.get("label") or "",
                "url": r["url"],
                "facility": r.get("sheet_facility") or "",
                "col": r.get("col") or "",
            }
    LINKS_DIR.mkdir(parents=True, exist_ok=True)
    for code, payload in by_sheet.items():
        out = {
            "sheet": code,
            "sheet_id": payload["sheet_id"],
            "tabs": {t: rows for t, rows in payload["tabs"].items()},
        }
        (LINKS_DIR / f"{code}.json").write_text(json.dumps(out, ensure_ascii=False, indent=2))
    print(f"wrote {len(by_sheet)} sidecars under {LINKS_DIR}", file=sys.stderr)


def patch_supporting(recovered: list[dict]) -> int:
    if not SUPPORT.exists():
        return 0
    by_key = {
        (r["sheet"], r["tab"], str(r["sheet_row"])): r["url"]
        for r in recovered
        if r.get("url") and r.get("ok") == "TRUE"
    }
    rows = list(csv.DictReader(SUPPORT.open()))
    fields = list(rows[0].keys())
    for col in ("docs_url", "docs_link_kind", "docs_hyperlink_recovered"):
        if col not in fields:
            fields.append(col)
    n = 0
    for row in rows:
        if (row.get("docs_url") or "").strip():
            continue
        url = by_key.get(
            (row.get("sheet") or "", row.get("tab") or "", (row.get("sheet_row") or "").strip())
        )
        if not url:
            continue
        row["docs_url"] = url
        row["docs_link_kind"] = "hyperlink_recovered"
        row["docs_hyperlink_recovered"] = "TRUE"
        n += 1
    if n:
        with SUPPORT.open("w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            w.writerows(rows)
    return n


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--all-rows", action="store_true", help="all opaque docs cells in raw sheets")
    ap.add_argument("--include-mirror-tabs", action="store_true",
                    help="also COMPLIANT/VETTED/REQUIREMENTS (often duplicates of 2027)")
    ap.add_argument("--codes", nargs="*", default=None)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--headed", action="store_true")
    ap.add_argument("--sleep", type=float, default=0.2)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--no-patch", action="store_true")
    ap.add_argument("--fresh", action="store_true", help="ignore prior CSV and start clean")
    args = ap.parse_args()
    codes = set(args.codes) if args.codes else None

    out_path = OUT_ALL if args.all_rows else OUT_FAC
    if args.fresh and out_path.exists():
        out_path.unlink()
        print(f"removed {out_path}", file=sys.stderr)

    done = load_done_keys(out_path)
    if args.all_rows:
        targets = load_targets_all_rows(codes, args.limit, done, args.include_mirror_tabs)
    else:
        targets = load_targets_facilities(codes, args.limit, done)

    print(
        f"mode={'all-rows' if args.all_rows else 'facilities'} "
        f"targets={len(targets)} already_ok={len(done)} → {out_path.name}",
        file=sys.stderr,
    )
    if not targets:
        write_link_sidecars(out_path)
        return

    groups: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for t in targets:
        groups[(t["sheet"], t["tab"])].append(t)

    jobs = []
    for i, ((sheet, tab), items) in enumerate(sorted(groups.items())):
        jobs.append({
            "sheet": sheet,
            "tab": tab,
            "items": items,
            "sleep": args.sleep,
            "headed": args.headed,
            "worker_id": i % max(args.workers, 1),
        })
    print(f"sheet-groups: {len(jobs)} · workers: {args.workers}", file=sys.stderr)

    workers = max(1, min(args.workers, len(jobs)))
    n_ok = n_miss = 0

    def handle_batch(rows: list[dict]) -> None:
        nonlocal n_ok, n_miss
        if not rows:
            return
        append_results(out_path, rows)
        n_ok += sum(1 for r in rows if r.get("ok") == "TRUE")
        n_miss += sum(1 for r in rows if r.get("ok") != "TRUE")

    if workers == 1:
        for job in jobs:
            handle_batch(process_group(job))
    else:
        with ProcessPoolExecutor(max_workers=workers) as pool:
            futs = {pool.submit(process_group, job): job for job in jobs}
            for fut in as_completed(futs):
                job = futs[fut]
                try:
                    handle_batch(fut.result())
                except Exception as e:
                    print(f"FAIL {job['sheet']}/{job['tab']}: {e}", file=sys.stderr, flush=True)

    print(f"done this run: ok={n_ok} miss={n_miss} appended→{out_path}", file=sys.stderr)
    write_link_sidecars(out_path)

    if not args.no_patch and n_ok and not args.all_rows:
        n = patch_supporting(
            list(csv.DictReader(out_path.open())) if out_path.exists() else []
        )
        # re-read only new is hard; patch from full file
        print(f"patched supporting (scan full CSV): check merge next", file=sys.stderr)
    elif not args.no_patch and args.all_rows and n_ok:
        # still lift any facility matches from the all-rows file
        all_rows = list(csv.DictReader(out_path.open()))
        n = patch_supporting(all_rows)
        print(f"patched facility_supporting_data.csv docs_url += {n}", file=sys.stderr)
        if n:
            print("next: python3 merge_into_catalog.py", file=sys.stderr)


if __name__ == "__main__":
    main()
