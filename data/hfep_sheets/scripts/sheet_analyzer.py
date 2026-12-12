#!/usr/bin/env python3
"""Analyze fetched HFEP sheet tabs (from data/hfep_sheets/raw/*.json).

Produces:
  out/_shared/tab_inventory.csv        — one row per (sheet, tab): rows/cols, data-row counts
  out/_shared/tab_catalog.json         — richer per-tab metadata incl. headers
  out/analysis/<CODE>__<TAB>.analysis.json  — per-tab flag/amount summaries
  out/analysis/ANALYSIS_SUMMARY.md     — cross-sheet summary report
  out/analysis/registry_rollup.csv     — consolidated 2027-style rows across sheets
"""
import csv
import json
import re
import sys
from collections import Counter
from pathlib import Path

BASE = Path(__file__).resolve().parents[3]
SHEETS_DIR = BASE / "data" / "hfep_sheets"
RAW_DIR = SHEETS_DIR / "raw"
OUT_DIR = SHEETS_DIR / "out"
SHARED_DIR = OUT_DIR / "_shared"
ANALYSIS_DIR = SHEETS_DIR / "analysis"
LINK_INV = BASE / "data" / "csv" / "link_inventory.csv"

FLAG_COLS = [
    "UHC SITE", "GIDA", "With DBM-Approved MYCA", "Included in the AOP/LIPH?",
    "RDC/DEPDEV/RNIP/PIP/TRIP-endorsed?", "Considered GAD activity?",
    "PHFDP NATIONAL FRAMEWORK", "IMPLEMENTATION READY?", "REQUESTED BY POLITICIANS?",
]
KEY_COLS = ["REGION", "PROVINCE", "CITY/MUNICIPALITY", "LEGISLATIVE DISTRICT",
            "DISTRICT REPRESENTATIVE", "FACILITY NAME", "OBJECT OF EXPENDITURE",
            "PROJECT DESCRIPTION", "PROJECT TYPE", "FACILITY TYPE\n(Auto-Generated)",
            "AMOUNT", "REMARKS", "RANKING", "PROPONENT", "REQUIREMENTS",
            "DRIVE LINK OF DOCUMENTARY REQUIREMENTS"]


def norm_header(h: str) -> str:
    return re.sub(r"\s+", " ", (h or "").replace("\n", " ")).strip()


def analyze_tab(code: str, tab: dict, regions: str = "") -> dict:
    headers = [norm_header(h) for h in tab.get("headers", [])]
    rows = tab.get("data", []) or []
    n_cols = len(headers)

    # data rows: any non-empty cell beyond col 0? Use REGION or FACILITY NAME when present
    region_idx = next((i for i, h in enumerate(headers) if h == "REGION"), None)
    fac_idx = next((i for i, h in enumerate(headers) if h == "FACILITY NAME"), None)

    data_rows = rows
    if region_idx is not None:
        data_rows = [r for r in rows if len(r) > region_idx and (r[region_idx] or "").strip()]
    n_data = len(data_rows)

    result = {
        "code": code,
        "tab": tab.get("name"),
        "gid": tab.get("gid"),
        "n_rows_raw": len(rows),
        "n_cols": n_cols,
        "n_data_rows": n_data,
        "headers": headers,
    }

    # flag distributions
    flags = {}
    for f in FLAG_COLS:
        i = next((k for k, h in enumerate(headers) if h == f), None)
        if i is None:
            continue
        dist = Counter((r[i] if len(r) > i else "") or "" for r in data_rows)
        flags[f] = dict(dist.most_common())
    result["flags"] = flags

    # amounts
    amt_idx = next((i for i, h in enumerate(headers) if h == "AMOUNT"), None)
    if amt_idx is not None:
        amts = []
        for r in data_rows:
            v = (r[amt_idx] if len(r) > amt_idx else "") or ""
            v = str(v).replace(",", "").replace("\u20b1", "").strip()
            if v:
                try:
                    amts.append(float(v))
                except ValueError:
                    pass
        result["amount"] = {
            "n": len(amts),
            "total": sum(amts),
            "min": min(amts) if amts else None,
            "max": max(amts) if amts else None,
        }

    # ranking (col X of 2027-style tabs)
    rank_idx = next((i for i, h in enumerate(headers) if h == "RANKING"), None)
    if rank_idx is not None and data_rows:
        filled = [(r[rank_idx] if len(r) > rank_idx else "") or "" for r in data_rows]
        filled = [x for x in filled if x.strip()]
        result["ranking"] = {
            "n_filled": len(filled),
            "n_rows": len(data_rows),
            "sample": filled[:5],
        }

    # regions/provinces
    if region_idx is not None and data_rows:
        result["region_dist"] = dict(Counter((r[region_idx] or "").strip() for r in data_rows).most_common())
    prov_idx = next((i for i, h in enumerate(headers) if h == "PROVINCE"), None)
    if prov_idx is not None and data_rows:
        result["province_dist"] = dict(Counter((r[prov_idx] if len(r) > prov_idx else "") or "" for r in data_rows).most_common())

    return result


def main() -> None:
    raw_files = sorted(RAW_DIR.glob("*.json"))
    if not raw_files:
        print("no raw json files in data/hfep_sheets/raw/", file=sys.stderr)
        sys.exit(1)

    # resource regions from link_inventory
    regions_by_code = {}
    with open(LINK_INV, newline="") as f:
        for r in csv.DictReader(f):
            regions_by_code[r["resource_code"]] = r.get("regions", "")

    tab_rows = []
    tab_catalog = []
    analyses = []
    rollup_rows = []

    for rf in raw_files:
        raw = json.loads(rf.read_text())
        code = raw.get("code", rf.stem)
        for tab in raw.get("tabs", []):
            if "error" in tab:
                tab_rows.append({
                    "code": code, "tab": tab.get("name"), "gid": tab.get("gid"),
                    "status": "error", "error": (tab.get("error") or "")[:200],
                    "n_rows_raw": 0, "n_cols": 0, "n_data_rows": 0,
                })
                tab_catalog.append({"code": code, **{k: tab.get(k) for k in ("name", "gid")}, "status": "error", "error": (tab.get("error") or "")[:200]})
                continue
            a = analyze_tab(code, tab, regions_by_code.get(code, ""))
            tab_rows.append({
                "code": code, "tab": tab.get("name"), "gid": tab.get("gid"),
                "status": "ok", "n_rows_raw": a["n_rows_raw"], "n_cols": a["n_cols"],
                "n_data_rows": a["n_data_rows"],
            })
            tab_catalog.append(a)
            analyses.append(a)

            # rollup for tabs that look like 2027 registries
            headers = a["headers"]
            if "FACILITY NAME" in headers and "AMOUNT" in headers:
                idx = {h: i for i, h in enumerate(headers)}
                for r in tab.get("data", []):
                    if not any((c or "").strip() for c in r):
                        continue
                    row = {h: (r[i] if i < len(r) else "") or "" for h, i in idx.items()}
                    row["_code"] = code
                    row["_tab"] = tab.get("name")
                    rollup_rows.append(row)

    SHARED_DIR.mkdir(parents=True, exist_ok=True)
    ANALYSIS_DIR.mkdir(parents=True, exist_ok=True)

    with open(SHARED_DIR / "tab_inventory.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["code", "tab", "gid", "status", "n_rows_raw", "n_cols", "n_data_rows", "error"])
        w.writeheader()
        w.writerows(tab_rows)
    (SHARED_DIR / "tab_catalog.json").write_text(json.dumps(tab_catalog, ensure_ascii=False, indent=1))

    # per-tab analysis files
    for a in analyses:
        safe = re.sub(r"[^A-Za-z0-9_-]+", "_", str(a["tab"]))[:40] or "tab"
        path = ANALYSIS_DIR / f"{a['code']}__{safe}.analysis.json"
        path.write_text(json.dumps(a, ensure_ascii=False, indent=1))

    # registry rollup
    if rollup_rows:
        all_hdrs = []
        for h in KEY_COLS:
            if any(h in r for r in rollup_rows[:5]):
                all_hdrs.append(h)
        extra = sorted({k for r in rollup_rows for k in r if k not in all_hdrs and not k.startswith("_")})
        fieldnames = ["_code", "_tab"] + all_hdrs + extra
        with open(ANALYSIS_DIR / "registry_rollup.csv", "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
            w.writeheader()
            w.writerows(rollup_rows)

    # summary report
    n_sheets = len(raw_files)
    n_ok_tabs = sum(1 for t in tab_rows if t["status"] == "ok")
    n_err_tabs = sum(1 for t in tab_rows if t["status"] == "error")
    data_2027 = [t for t in tab_rows if t["tab"] == "2027" and t["status"] == "ok"]
    total_rows = sum(t["n_rows_raw"] for t in tab_rows if t["status"] == "ok")
    total_data_rows = sum(t["n_data_rows"] for t in tab_rows if t["status"] == "ok")

    lines = [
        "# HFEP Sheets Analysis Summary",
        "",
        f"- Sheets fetched: {n_sheets}",
        f"- Tabs fetched: {n_ok_tabs} ok, {n_err_tabs} errored",
        f"- Raw cell rows across tabs: {total_rows:,}",
        f"- Data rows (REGION filled) across tabs: {total_data_rows:,}",
        f"- Tabs named '2027': {len(data_2027)} ({sum(t['n_data_rows'] for t in data_2027):,} data rows)",
        "",
        "## Tab name frequency",
        "",
    ]
    tab_freq = Counter((t["tab"] or "?") for t in tab_rows)
    for name, cnt in tab_freq.most_common():
        lines.append(f"- {name!r}: {cnt} sheets")
    lines += ["", "## Per-sheet data rows (2027 tab)", "",
              "| sheet | data rows | cols |", "|---|---|---|"]
    for t in sorted(data_2027, key=lambda x: -x["n_data_rows"]):
        lines.append(f"| {t['code']} | {t['n_data_rows']:,} | {t['n_cols']} |")
    (ANALYSIS_DIR / "ANALYSIS_SUMMARY.md").write_text("\n".join(lines) + "\n")
    print(f"analyzed {n_sheets} sheets, {n_ok_tabs} tabs; rollup rows: {len(rollup_rows)}", file=sys.stderr)


if __name__ == "__main__":
    main()
