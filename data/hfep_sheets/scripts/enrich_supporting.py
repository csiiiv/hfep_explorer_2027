#!/usr/bin/env python3
"""Build the full supporting-data enrichment for catalog facilities from sheet rows.

For each facility, take the best-matching sheet row (reusing facility_sheet_matches
logic/scores) and export ALL its columns as supporting data:
  legislator (district + representative), coordinates, UHC/GIDA/MYCA/AOP/RDC/GAD flags,
  PHFDP framework category, project description/type, object of expenditure,
  amount, requirements, ranking, requested-by-politicians, proponent, remarks,
  implementation readiness, docs link.

Output: out/_shared/facility_supporting_data.csv (one row per catalog facility)
"""
import csv
import json
import re
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

BASE = Path(__file__).resolve().parents[3]
SHEETS = BASE / "data" / "hfep_sheets"
RAW = SHEETS / "raw"
SHARED = SHEETS / "out" / "_shared"
CATALOG = BASE / "data" / "json" / "facilities_catalog.json"

# canonical supporting columns (in output order)
SUPPORT_COLS = [
    "REGION", "PROVINCE", "CITY/MUNICIPALITY", "LEGISLATIVE DISTRICT",
    "DISTRICT REPRESENTATIVE", "COORDINATES", "UHC SITE", "GIDA",
    "With DBM-Approved MYCA", "Included in the AOP/LIPH?",
    "RDC/DEPDEV/RNIP/PIP/TRIP-endorsed?", "Considered GAD activity?",
    "PHFDP NATIONAL FRAMEWORK", "OBJECT OF EXPENDITURE", "PROJECT DESCRIPTION",
    "PROJECT TYPE", "FACILITY TYPE (Auto-Generated)", "AMOUNT", "REMARKS",
    "REQUIREMENTS", "DRIVE LINK OF DOCUMENTARY REQUIREMENTS",
    "IMPLEMENTATION READY?", "RANKING", "REQUESTED BY POLITICIANS?", "PROPONENT",
]


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s or "")).upper()
    s = re.sub(r"[^A-Z0-9 ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def load_best_matches():
    """facility_code -> best match record from the matcher's detailed output."""
    matches = defaultdict(list)
    with open(SHARED / "facility_sheet_matches.csv", newline="") as f:
        for r in csv.DictReader(f):
            matches[r["facility_code"]].append(r)
    best = {}
    for code, rows in matches.items():
        def score(r):
            return (4 if r["docs_drive_link"] else 0) + (2 if r["confidence"] == "high" else 1 if r["confidence"] == "medium" else 0)
        best[code] = max(rows, key=score)
    return best


def load_sheet_row(sheet_code: str, tab_name: str, facility_norm: str):
    """Return the full row dict for the first row in (sheet, tab) whose FACILITY NAME matches."""
    rf = RAW / f"{sheet_code}.json"
    if not rf.exists():
        return None
    raw = json.loads(rf.read_text())
    for tb in raw.get("tabs", []):
        if tb.get("name") != tab_name or "error" in tb:
            continue
        hdr = [h.replace("\n", " ").strip() for h in tb.get("headers", [])]
        if "FACILITY NAME" not in hdr:
            continue
        fi = hdr.index("FACILITY NAME")
        for r in tb.get("data", []):
            fac = (r[fi] if fi < len(r) else "") or ""
            if norm(fac) == facility_norm:
                idx = {h: i for i, h in enumerate(hdr)}
                return {h: (r[i] if i < len(r) else "") or "" for h, i in idx.items()}
    return None


def main() -> None:
    cat = json.loads(CATALOG.read_text())
    facilities = cat["facilities"]

    pending_codes = set()
    lp = BASE / "data" / "csv" / "link_pending_facilities.csv"
    if lp.exists():
        with open(lp, newline="") as f:
            pending_codes = {r["facility_code"] for r in csv.DictReader(f)}

    best = load_best_matches()

    # manual fuzzy add (documented in docs/facility_matching.md)
    manual = {
        "FAC-0141": ("RES-0203", "2026", "LA UNION MEDICAL CENTER"),
    }

    out_rows = []
    for f in facilities:
        code = f["facility_code"]
        rec = best.get(code)
        sheet_code = tab = sheet_fac = None
        conf = strat = ""
        if code in manual:
            sheet_code, tab, sheet_fac = manual[code]
            conf, strat = "medium", "fuzzy-rename"
        elif rec:
            sheet_code, tab = rec["sheet"], rec["tab"]
            sheet_fac = rec["sheet_facility"]
            conf, strat = rec["confidence"], rec["strategy"]

        row = {"facility_code": code, "facility": f["facility"], "region": f["region"],
               "catalog_province": f["province"], "is_pending": code in pending_codes,
               "matched": bool(sheet_code), "confidence": conf or "", "match_strategy": strat or "",
               "sheet": sheet_code or "", "tab": tab or "", "sheet_facility": sheet_fac or ""}

        full = load_sheet_row(sheet_code, tab, norm(sheet_fac)) if sheet_code else None
        for col in SUPPORT_COLS:
            v = (full or {}).get(col, "")
            row[col] = v
        # extract clean docs URL
        d = row["DRIVE LINK OF DOCUMENTARY REQUIREMENTS"]
        m = re.search(r"https://\S*drive\.google\.com/\S+", d or "")
        row["docs_url"] = m.group(0).rstrip(").,") if m else ""
        out_rows.append(row)

    out = SHARED / "facility_supporting_data.csv"
    fields = list(out_rows[0].keys())
    with open(out, "w", newline="") as fo:
        w = csv.DictWriter(fo, fieldnames=fields)
        w.writeheader()
        w.writerows(out_rows)

    matched = [r for r in out_rows if r["matched"]]
    pend = [r for r in out_rows if r["is_pending"]]
    pend_m = [r for r in pend if r["matched"]]
    print(f"facilities: {len(out_rows)}; matched: {len(matched)}; pending: {len(pend)} (matched {len(pend_m)})", file=sys.stderr)
    for col in ("DISTRICT REPRESENTATIVE", "COORDINATES", "PHFDP NATIONAL FRAMEWORK",
                "REQUESTED BY POLITICIANS?", "PROJECT DESCRIPTION", "REMARKS"):
        n = sum(1 for r in matched if r[col])
        np_ = sum(1 for r in pend_m if r[col])
        print(f"  {col[:36]:38s}: filled {n}/{len(matched)} (pending {np_}/{len(pend_m)})", file=sys.stderr)
    print(f"saved -> {out}", file=sys.stderr)


if __name__ == "__main__":
    main()
