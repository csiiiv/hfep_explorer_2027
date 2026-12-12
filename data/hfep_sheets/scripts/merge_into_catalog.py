#!/usr/bin/env python3
"""Merge sheet supporting data + docs-folder probes into facilities_catalog.json.

Adds a `sheet_support` block on each facility:
  matched, confidence, strategy, sheet, tab, sheet_facility,
  district, representative, coordinates, uhc_site, gida, phfdp_category,
  project_description, project_type, object_of_expenditure, amount, ranking,
  requirements, remarks, requested_by_politicians, implementation_ready,
  docs_url, docs_text_ref, docs_probe (status/n_items/folder_name when available)

Also rewrites data/csv/pending_facilities.csv with the same enrichment columns
as link_pending_facilities.csv.
"""
import csv
import json
import re
from datetime import datetime, timezone
from pathlib import Path

BASE = Path(__file__).resolve().parents[3]
SHEETS = BASE / "data" / "hfep_sheets"
SHARED = SHEETS / "out" / "_shared"
CATALOG = BASE / "data" / "json" / "facilities_catalog.json"


def load_docs_local() -> dict[str, dict]:
    """facility_code -> local docs download info from facility_docs_map + manifest."""
    map_path = SHARED / "facility_docs_map.csv"
    if not map_path.exists():
        return {}
    man = {}
    man_path = BASE / "downloads" / "manifest_rclone.json"
    if man_path.exists():
        for r in json.loads(man_path.read_text()).get("resources", []):
            man[r.get("resource_code")] = r
    out = {}
    with map_path.open(newline="") as f:
        for r in csv.DictReader(f):
            code = r["facility_code"]
            rcode = r["docs_resource_code"]
            m = man.get(rcode) or {}
            local_dir = BASE / "downloads" / rcode
            file_count = int(m.get("file_count") or 0)
            if m.get("status") != "downloaded" and local_dir.exists():
                file_count = sum(1 for p in local_dir.rglob("*") if p.is_file())
            out[code] = {
                "docs_resource_code": rcode,
                "docs_folder_id": r.get("docs_folder_id"),
                "downloaded": m.get("status") == "downloaded" or file_count > 0,
                "file_count": file_count,
                "local_dir": f"downloads/{rcode}" if (m.get("status") == "downloaded" or file_count > 0) else None,
            }
    return out


def main() -> None:
    cat = json.loads(CATALOG.read_text())
    support = {r["facility_code"]: r for r in csv.DictReader((SHARED / "facility_supporting_data.csv").open())}
    probes = {}
    probe_path = SHARED / "docs_folder_probes.csv"
    if probe_path.exists():
        for r in csv.DictReader(probe_path.open()):
            probes[r["folder_id"]] = r
    docs_local = load_docs_local()

    n_matched = n_docs = n_ready = n_public = n_docs_local = 0
    for f in cat["facilities"]:
        code = f["facility_code"]
        s = support.get(code)
        if not s or str(s.get("matched")) not in ("True", "true", "1"):
            f["sheet_support"] = None
            # still attach docs_local if present from map alone
            if code in docs_local and docs_local[code].get("downloaded"):
                f["sheet_support"] = {"matched": False, "docs_local": docs_local[code]}
                n_docs_local += 1
            continue
        n_matched += 1
        docs_url = s.get("docs_url") or ""
        docs_raw = s.get("DRIVE LINK OF DOCUMENTARY REQUIREMENTS") or ""
        if not docs_url:
            m = re.search(r"https://\S*drive\.google\.com/\S+", docs_raw)
            docs_url = m.group(0).rstrip(").,") if m else ""
        folder_id = None
        m = re.search(r"/folders/([a-zA-Z0-9_-]{20,})", docs_url)
        if m:
            folder_id = m.group(1)
        probe = probes.get(folder_id) if folder_id else None
        if docs_url:
            n_docs += 1
        if (s.get("IMPLEMENTATION READY?") or "").upper() == "TRUE":
            n_ready += 1
        if probe and probe.get("probe") == "public_view":
            n_public += 1
        local = docs_local.get(code)
        if local and local.get("downloaded"):
            n_docs_local += 1

        f["sheet_support"] = {
            "matched": True,
            "confidence": s.get("confidence") or None,
            "strategy": s.get("match_strategy") or None,
            "sheet": s.get("sheet") or None,
            "tab": s.get("tab") or None,
            "sheet_facility": s.get("sheet_facility") or None,
            "district": s.get("LEGISLATIVE DISTRICT") or None,
            "representative": s.get("DISTRICT REPRESENTATIVE") or None,
            "coordinates": s.get("COORDINATES") or None,
            "uhc_site": s.get("UHC SITE") or None,
            "gida": s.get("GIDA") or None,
            "myca": s.get("With DBM-Approved MYCA") or None,
            "aop_liph": s.get("Included in the AOP/LIPH?") or None,
            "rdc_endorsed": s.get("RDC/DEPDEV/RNIP/PIP/TRIP-endorsed?") or None,
            "gad": s.get("Considered GAD activity?") or None,
            "phfdp_category": s.get("PHFDP NATIONAL FRAMEWORK") or None,
            "object_of_expenditure": s.get("OBJECT OF EXPENDITURE") or None,
            "project_description": s.get("PROJECT DESCRIPTION") or None,
            "project_type": s.get("PROJECT TYPE") or None,
            "facility_type": s.get("FACILITY TYPE (Auto-Generated)") or None,
            "amount": s.get("AMOUNT") or None,
            "ranking": s.get("RANKING") or None,
            "requirements": s.get("REQUIREMENTS") or None,
            "remarks": s.get("REMARKS") or None,
            "requested_by_politicians": s.get("REQUESTED BY POLITICIANS?") or None,
            "proponent": s.get("PROPONENT") or None,
            "implementation_ready": s.get("IMPLEMENTATION READY?") or None,
            "docs_url": docs_url or None,
            "docs_text_ref": (docs_raw[:120] if docs_raw and not docs_url else None),
            "docs_folder_id": folder_id,
            "docs_probe": {
                "status": probe.get("probe"),
                "n_items": int(probe["n_items"]) if probe and str(probe.get("n_items", "")).isdigit() else None,
                "folder_name": probe.get("folder_name") or None,
                "owner": probe.get("owner") or None,
            } if probe else None,
            "docs_local": local,
        }

    cat["generated_at"] = datetime.now(timezone.utc).isoformat()
    cat["counts"]["sheet_matched"] = n_matched
    cat["counts"]["sheet_docs_urls"] = n_docs
    cat["counts"]["sheet_ready"] = n_ready
    cat["counts"]["sheet_docs_public"] = n_public
    cat["counts"]["sheet_docs_downloaded"] = n_docs_local
    CATALOG.write_text(json.dumps(cat, ensure_ascii=False, indent=2))
    print(f"catalog updated: matched={n_matched} docs_urls={n_docs} ready={n_ready} public_folders={n_public} docs_downloaded={n_docs_local}")

    # also enrich pending_facilities.csv
    pf = BASE / "data" / "csv" / "pending_facilities.csv"
    if pf.exists():
        rows = list(csv.DictReader(pf.open()))
        extra = [
            "sheet_match", "match_confidence", "implementation_ready", "docs_url",
            "sheet_representative", "sheet_phfdp_category", "sheet_amount", "sheet_ranking",
            "sheet_project_desc", "docs_probe_status", "docs_n_items",
        ]
        out = []
        for r in rows:
            s = support.get(r["facility_code"], {})
            matched = str(s.get("matched")) in ("True", "true", "1")
            docs_url = s.get("docs_url") or ""
            folder_id = None
            m = re.search(r"/folders/([a-zA-Z0-9_-]{20,})", docs_url)
            if m:
                folder_id = m.group(1)
            probe = probes.get(folder_id) if folder_id else None
            r2 = dict(r)
            r2["sheet_match"] = "TRUE" if matched else "FALSE"
            r2["match_confidence"] = s.get("confidence", "") if matched else ""
            r2["implementation_ready"] = s.get("IMPLEMENTATION READY?", "") if matched else ""
            r2["docs_url"] = docs_url
            r2["sheet_representative"] = s.get("DISTRICT REPRESENTATIVE", "") if matched else ""
            r2["sheet_phfdp_category"] = s.get("PHFDP NATIONAL FRAMEWORK", "") if matched else ""
            r2["sheet_amount"] = s.get("AMOUNT", "") if matched else ""
            r2["sheet_ranking"] = s.get("RANKING", "") if matched else ""
            r2["sheet_project_desc"] = s.get("PROJECT DESCRIPTION", "") if matched else ""
            r2["docs_probe_status"] = (probe or {}).get("probe", "")
            r2["docs_n_items"] = (probe or {}).get("n_items", "")
            out.append(r2)
        fields = list(rows[0].keys()) + [c for c in extra if c not in rows[0]]
        with pf.open("w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            w.writerows(out)
        print(f"pending_facilities.csv enriched ({len(out)} rows)")


if __name__ == "__main__":
    main()
