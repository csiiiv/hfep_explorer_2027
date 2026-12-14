#!/usr/bin/env python3
"""Match HFEP catalog facilities (esp. pending ones) against sheet rows from all tabs.

Multi-strategy:
  1. exact normalized name
  2. core-name (facility-type suffixes stripped)
  3. token-subset (one name contains the other)
  4. municipality + partial name corroboration
Province agreement is checked; mismatches downgrade confidence.

Outputs:
  out/_shared/facility_sheet_matches.csv  — every (facility, sheet-row) match with docs link/readiness
  out/_shared/facility_match_summary.csv  — one row per facility: best match + docs link found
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

SUFFIXES = [
    "SUPER HEALTH CENTER", "SUPERHEALTH CENTER", "SUPERHEALTH CEUNTER",
    "RURAL HEALTH UNIT", "RURAL HEALTH CENTER", "HEALTH CENTER",
    "DISTRICT HOSPITAL", "GENERAL HOSPITAL", "MEMORIAL HOSPITAL",
    "MEMORIAL MEDICAL CENTER", "MEDICAL CENTER", "COMMUNITY HOSPITAL",
    "PROVINCIAL HOSPITAL", "INFIRMARY HOSPITAL", "INFIRMARY",
    "BARANGAY HEALTH STATION", "HEALTH OFFICE", "HEALTH STATION",
    "HOSPITAL", "CENTER", "HUB", "ANNEX", "UNIT", "RHU", "BHS", "BHG",
]


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s or "")).upper()
    s = re.sub(r"[^A-Z0-9 ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def core_name(s: str) -> str:
    s = norm(s)
    for suf in SUFFIXES:
        s = s.replace(f" {suf}", "").replace(f"{suf} ", "")
    return re.sub(r"\s+", " ", s).strip()


def tokens(s: str) -> set:
    stop = {"THE", "OF", "AND", "DA", "DEL", "DE", "SAN", "ST", "DR"}
    return {t for t in norm(s).split() if len(t) > 1 and t not in stop}


def load_sheets():
    """Yield (code, tab_name, row_dict) for every row with FACILITY NAME."""
    for rf in sorted(RAW.glob("RES-*.json")):
        if "_" in rf.stem:
            continue
        raw = json.loads(rf.read_text())
        for tb in raw.get("tabs", []):
            if "error" in tb:
                continue
            hdr = [h.replace("\n", " ").strip() for h in tb.get("headers", [])]
            if "FACILITY NAME" not in hdr:
                continue
            idx = {h: i for i, h in enumerate(hdr)}
            # gviz headers=1 → header is spreadsheet row 1; data[i] is row i+2
            for i, r in enumerate(tb.get("data", [])):
                fac = (r[idx["FACILITY NAME"]] or "") if idx["FACILITY NAME"] < len(r) else ""
                if not fac.strip():
                    continue
                row = {h: (r[j] if j < len(r) else "") or "" for h, j in idx.items()}
                row["_sheet"] = raw["code"]
                row["_tab"] = tb["name"]
                row["_gid"] = tb.get("gid")
                row["_row"] = i + 2
                yield row


def main() -> None:
    SHARED.mkdir(parents=True, exist_ok=True)

    cat = json.loads(CATALOG.read_text())
    facilities = cat["facilities"]

    # pending facility codes (from link_pending_facilities)
    pending_codes = set()
    lp = BASE / "data" / "csv" / "link_pending_facilities.csv"
    if lp.exists():
        with open(lp, newline="") as f:
            pending_codes = {r["facility_code"] for r in csv.DictReader(f)}

    # build sheet indexes
    rows = list(load_sheets())
    print(f"sheet rows with FACILITY NAME: {len(rows)}", file=sys.stderr)

    by_exact = defaultdict(list)
    by_core = defaultdict(list)
    for row in rows:
        n = norm(row["FACILITY NAME"])
        by_exact[n].append(row)
        by_core[core_name(row["FACILITY NAME"])].append(row)

    # facilities may share names: index catalog too
    fac_by_exact = defaultdict(list)
    fac_by_core = defaultdict(list)
    fac_by_token = []
    for f in facilities:
        n = norm(f["facility"])
        fac_by_exact[n].append(f)
        fac_by_core[core_name(f["facility"])].append(f)
        fac_by_token.append((tokens(f["facility"]), f))

    match_rows = []          # detailed (facility, sheet-row) pairs
    best_by_fac = {}         # facility_code -> best row info

    def consider(f, row, strategy, prov_ok):
        prov_sheet = norm(row.get("PROVINCE", ""))
        prov_cat = norm(f["province"])
        same_prov = prov_sheet == prov_cat or not prov_sheet or not prov_cat
        conf = "high" if prov_ok and same_prov else ("medium" if prov_ok else "low")
        rec = {
            "facility_code": f["facility_code"],
            "facility": f["facility"],
            "catalog_province": f["province"],
            "region": f["region"],
            "is_pending": f["facility_code"] in pending_codes,
            "sheet": row["_sheet"],
            "tab": row["_tab"],
            "sheet_gid": row.get("_gid") if row.get("_gid") is not None else "",
            "sheet_row": row.get("_row") if row.get("_row") is not None else "",
            "sheet_facility": row["FACILITY NAME"],
            "sheet_province": row.get("PROVINCE", ""),
            "municipality": row.get("CITY/MUNICIPALITY", ""),
            "implementation_ready": row.get("IMPLEMENTATION READY?", ""),
            "docs_drive_link": row.get("DRIVE LINK OF DOCUMENTARY REQUIREMENTS", ""),
            "amount": row.get("AMOUNT", ""),
            "ranking": row.get("RANKING", ""),
            "requirements": row.get("REQUIREMENTS", ""),
            "remarks": row.get("REMARKS", ""),
            "strategy": strategy,
            "confidence": conf,
        }
        match_rows.append(rec)
        # track best: docs link > high conf
        cur = best_by_fac.get(f["facility_code"])
        score = (4 if rec["docs_drive_link"] else 0) + (2 if conf == "high" else (1 if conf == "medium" else 0))
        cur_score = (4 if cur["docs_drive_link"] else 0) + (2 if cur["confidence"] == "high" else (1 if cur["confidence"] == "medium" else 0)) if cur else -1
        if cur is None or score > cur_score:
            best_by_fac[f["facility_code"]] = rec

    # strategy 1: exact name
    for n, f_list in fac_by_exact.items():
        for f in f_list:
            for row in by_exact.get(n, []):
                consider(f, row, "exact", prov_ok=True)

    # strategy 2: core name
    for c, f_list in fac_by_core.items():
        if not c:
            continue
        for f in f_list:
            for row in by_core.get(c, []):
                if norm(row["FACILITY NAME"]) == norm(f["facility"]):
                    continue  # already exact
                consider(f, row, "core-name", prov_ok=True)

    # strategy 3: token subset (both directions), needs province agreement to be high
    sheet_token_rows = [(tokens(r["FACILITY NAME"]), r) for r in rows]
    for rtokens, row in sheet_token_rows:
        if not rtokens:
            continue
        for ftoks, f in fac_by_token:
            if not ftoks:
                continue
            if ftoks <= rtokens or rtokens <= ftoks:
                if norm(row["FACILITY NAME"]) == norm(f["facility"]) or core_name(row["FACILITY NAME"]) == core_name(f["facility"]):
                    continue
                prov_sheet = norm(row.get("PROVINCE", ""))
                prov_cat = norm(f["province"])
                mun_sheet = norm(row.get("CITY/MUNICIPALITY", ""))
                # require province match OR municipality token in facility name
                mun_hint = bool(mun_sheet) and any(mun_sheet in norm(f["facility"]) for _ in [0])
                if prov_sheet == prov_cat or (prov_sheet and prov_sheet in norm(f["facility"])):
                    consider(f, row, "token-subset", prov_ok=True)
                elif mun_hint:
                    consider(f, row, "token-subset+mun", prov_ok=False)

    # write detailed matches
    mpath = SHARED / "facility_sheet_matches.csv"
    fields = list(match_rows[0].keys()) if match_rows else ["facility_code"]
    with open(mpath, "w", newline="") as fo:
        w = csv.DictWriter(fo, fieldnames=fields)
        w.writeheader()
        w.writerows(match_rows)

    # write per-facility summary
    spath = SHARED / "facility_match_summary.csv"
    sum_fields = ["facility_code", "facility", "region", "catalog_province", "is_pending",
                  "matched", "n_matches", "best_sheet", "best_tab", "best_gid", "best_row",
                  "sheet_facility",
                  "implementation_ready", "docs_drive_link", "amount", "ranking",
                  "requirements", "confidence", "strategy"]
    with open(spath, "w", newline="") as fo:
        w = csv.DictWriter(fo, fieldnames=sum_fields)
        w.writeheader()
        for f in facilities:
            best = best_by_fac.get(f["facility_code"])
            w.writerow({
                "facility_code": f["facility_code"],
                "facility": f["facility"],
                "region": f["region"],
                "catalog_province": f["province"],
                "is_pending": f["facility_code"] in pending_codes,
                "matched": bool(best),
                "n_matches": sum(1 for m in match_rows if m["facility_code"] == f["facility_code"]),
                "best_sheet": best["sheet"] if best else "",
                "best_tab": best["tab"] if best else "",
                "best_gid": best["sheet_gid"] if best else "",
                "best_row": best["sheet_row"] if best else "",
                "sheet_facility": best["sheet_facility"] if best else "",
                "implementation_ready": best["implementation_ready"] if best else "",
                "docs_drive_link": best["docs_drive_link"] if best else "",
                "amount": best["amount"] if best else "",
                "ranking": best["ranking"] if best else "",
                "requirements": best["requirements"] if best else "",
                "confidence": best["confidence"] if best else "",
                "strategy": best["strategy"] if best else "",
            })

    # stats
    matched = [f for f in facilities if f["facility_code"] in best_by_fac]
    pend_matched = [f for f in matched if f["facility_code"] in pending_codes]
    with_docs = [f for f in matched if best_by_fac[f["facility_code"]]["docs_drive_link"]]
    pend_docs = [f for f in with_docs if f["facility_code"] in pending_codes]
    hi = [f for f in matched if best_by_fac[f["facility_code"]]["confidence"] == "high"]
    print(f"\nfacilities: {len(facilities)}; pending: {len(pending_codes)}", file=sys.stderr)
    print(f"matched any strategy: {len(matched)}; high-confidence: {len(hi)}", file=sys.stderr)
    print(f"pending matched: {len(pend_matched)}", file=sys.stderr)
    print(f"with docs drive link: {len(with_docs)} (pending: {len(pend_docs)})", file=sys.stderr)
    print(f"detail -> {mpath}\nsummary -> {spath}", file=sys.stderr)


if __name__ == "__main__":
    main()
