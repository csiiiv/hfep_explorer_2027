#!/usr/bin/env python3
"""Merge sheet supporting data + docs-folder probes into facilities_catalog.json.

Adds a `sheet_support` block on each facility:
  matched, confidence, strategy, sheet, tab, sheet_facility,
  district, representative, coordinates, uhc_site, gida, phfdp_category,
  project_description, project_type, object_of_expenditure, amount, ranking,
  requirements, remarks, requested_by_politicians, implementation_ready,
  docs_url (login-wall sanitized), docs_text_ref, docs_evidence,
  docs_probe (status/n_items/folder_name when available)

Also stamps `facility.pending_reason` using the canonical taxonomy in
pending_reasons.py (families: no_sheet_match / match_uncertain /
no_docs_recorded / link_unresolved / link_blocked / actionable).

Promotes facilities with downloaded sheet-docs folders out of pending by setting
download.downloaded=True (match_type=sheet_docs_folder). Rewrites pending CSVs
to only include facilities still without concrete docs.
"""
import csv
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pending_reasons import (  # noqa: E402
    classify_facility,
    docs_evidence_from_ss,
    extract_docs_id,
    family_of,
    is_pending,
    load_tabs_with_docs,
    sanitize_docs_url,
    summarize,
)

BASE = Path(__file__).resolve().parents[3]
SHEETS = BASE / "data" / "hfep_sheets"
SHARED = SHEETS / "out" / "_shared"
CATALOG = BASE / "data" / "json" / "facilities_catalog.json"
CSV_DIR = BASE / "data" / "csv"


def list_local_files(local_dir: str | None, resource_code: str | None) -> list[dict]:
    if not local_dir:
        return []
    root = BASE / local_dir
    if not root.exists():
        return []
    files = []
    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(root).as_posix()
        files.append({
            "filename": p.name,
            "relative_path": f"{resource_code}/{rel}" if resource_code else rel,
            "local_path": str(p.relative_to(BASE)),
            "subfolder": str(Path(rel).parent) if Path(rel).parent.as_posix() != "." else "(root)",
            "ext": p.suffix.lower().lstrip("."),
            "bytes": p.stat().st_size,
        })
    return files


def promote_docs_download(f: dict, local: dict) -> bool:
    """Mark facility as downloaded via sheet docs folder. Returns True if promoted."""
    if not local or not local.get("downloaded"):
        return False
    if f.get("download", {}).get("downloaded") and f["download"].get("match_type") != "sheet_docs_folder":
        # already has primary download — keep it, just attach docs_local on sheet_support
        return False
    files = list_local_files(local.get("local_dir"), local.get("docs_resource_code"))
    file_count = local.get("file_count") or len(files)
    if file_count <= 0 and not files:
        return False
    f["download"] = {
        "downloaded": True,
        "match_type": "sheet_docs_folder",
        "match_confidence": 1.0,
        "needs_review": False,
        "matched_subfolders": [],
        "file_count": len(files) or file_count,
        "total_bytes": sum(x["bytes"] for x in files),
        "zip_path": None,
        "files": files,
        "docs_resource_code": local.get("docs_resource_code"),
        "source": "sheet_docs_folder",
    }
    return True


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
            # key by both legacy 'folder_id' and any 'file' id column if present
            probes[r["folder_id"]] = r
            if r.get("file_id"):
                probes[r["file_id"]] = r
    docs_local = load_docs_local()

    # RES-#### -> Google Sheets URL from inventory
    sheet_urls: dict[str, str] = {}
    inv_path = CSV_DIR / "link_inventory.csv"
    if inv_path.exists():
        with inv_path.open(newline="") as fh:
            for r in csv.DictReader(fh):
                if (r.get("resource_kind") or "") != "spreadsheet":
                    continue
                url = (r.get("canonical_url") or "").strip()
                if url:
                    sheet_urls[r["resource_code"]] = url

    tabs_docs = load_tabs_with_docs()

    n_matched = n_docs = n_ready = n_public = n_docs_local = n_promoted = 0
    for f in cat["facilities"]:
        code = f["facility_code"]
        s = support.get(code)
        if not s or str(s.get("matched")) not in ("True", "true", "1"):
            f["sheet_support"] = None
            # still attach docs_local if present from map alone
            if code in docs_local and docs_local[code].get("downloaded"):
                f["sheet_support"] = {"matched": False, "docs_local": docs_local[code]}
                n_docs_local += 1
                if promote_docs_download(f, docs_local[code]):
                    n_promoted += 1
            continue
        n_matched += 1
        docs_url = s.get("docs_url") or ""
        docs_raw = s.get("DRIVE LINK OF DOCUMENTARY REQUIREMENTS") or ""
        if not docs_url:
            m = re.search(r"https://\S*drive\.google\.com/\S+", docs_raw)
            docs_url = m.group(0).rstrip(").,") if m else ""
        # sanitize login-wall redirects captured by Playwright recovery
        docs_url = sanitize_docs_url(docs_url) or ""
        folder_id = None
        m = re.search(r"/folders/([a-zA-Z0-9_-]{20,})", docs_url)
        if m:
            folder_id = m.group(1)
        doc_id, doc_kind = extract_docs_id(docs_url)
        probe = probes.get(doc_id) if doc_id else None
        if docs_url:
            n_docs += 1
        if (s.get("IMPLEMENTATION READY?") or "").upper() == "TRUE":
            n_ready += 1
        if probe and probe.get("probe") == "public_view":
            n_public += 1
        local = docs_local.get(code)
        if local and local.get("downloaded"):
            n_docs_local += 1
        sheet_code = s.get("sheet") or None
        sheet_url = sheet_urls.get(sheet_code or "", None) if sheet_code else None
        # fallback: primary resource if it is itself a spreadsheet
        if not sheet_url and (f.get("resource") or {}).get("resource_kind") == "spreadsheet":
            sheet_url = (f.get("resource") or {}).get("canonical_url") or None

        f["sheet_support"] = {
            "matched": True,
            "confidence": s.get("confidence") or None,
            "strategy": s.get("match_strategy") or None,
            "sheet": sheet_code,
            "tab": s.get("tab") or None,
            "gid": (str(s["sheet_gid"]) if s.get("sheet_gid") not in (None, "") else None),
            "row": (int(s["sheet_row"]) if str(s.get("sheet_row") or "").isdigit() else None),
            "sheet_url": sheet_url,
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
            "docs_link_kind": s.get("docs_link_kind") or (
                "url_in_text" if docs_url else ("empty" if not docs_raw else "other_text")
            ),
            "docs_evidence": docs_evidence_from_ss({
                "matched": True,
                "confidence": s.get("confidence"),
                "docs_url": docs_url or None,
                "docs_link_kind": s.get("docs_link_kind") or "",
                "docs_text_ref": docs_raw if (docs_raw and not docs_url) else None,
            }),
            "docs_folder_id": folder_id,
            "docs_link_shape": doc_kind,
            "docs_probe": {
                "status": probe.get("probe"),
                "n_items": int(probe["n_items"]) if probe and str(probe.get("n_items", "")).isdigit() else None,
                "folder_name": probe.get("folder_name") or None,
                "owner": probe.get("owner") or None,
            } if probe else None,
            "docs_local": local,
        }
        # also handle docs_local-only path above for promote
        if local:
            if promote_docs_download(f, local):
                n_promoted += 1

    # promote docs_local-only facilities (matched=False branch already set sheet_support)
    for f in cat["facilities"]:
        ss = f.get("sheet_support") or {}
        local = ss.get("docs_local") or docs_local.get(f["facility_code"])
        if local and local.get("downloaded") and not f.get("download", {}).get("downloaded"):
            if promote_docs_download(f, local):
                n_promoted += 1
                if not ss:
                    f["sheet_support"] = {"matched": False, "docs_local": local}

    n_downloaded = sum(1 for x in cat["facilities"] if x.get("download", {}).get("downloaded"))

    # stamp canonical pending_reason ONLY on pending facilities (semantics:
    # the key exists iff the facility is currently pending)
    for f in cat["facilities"]:
        if is_pending(f):
            f["pending_reason"] = classify_facility(f, tabs_docs)
        else:
            f.pop("pending_reason", None)
        if (f.get("sheet_support") or {}).get("matched") and not (f.get("sheet_support") or {}).get("docs_evidence"):
            f["sheet_support"]["docs_evidence"] = docs_evidence_from_ss(f.get("sheet_support"))
    n_pending = sum(1 for x in cat["facilities"] if is_pending(x))

    cat["generated_at"] = datetime.now(timezone.utc).isoformat()
    cat["counts"]["total_facilities"] = len(cat["facilities"])
    cat["counts"]["downloaded_facilities"] = n_downloaded
    cat["counts"]["pending_facilities"] = n_pending
    cat["counts"]["sheet_matched"] = n_matched
    cat["counts"]["sheet_docs_urls"] = n_docs
    cat["counts"]["sheet_ready"] = n_ready
    cat["counts"]["sheet_docs_public"] = n_public
    cat["counts"]["sheet_docs_downloaded"] = n_docs_local
    cat["counts"]["promoted_via_sheet_docs"] = n_promoted
    cat["counts"]["pending_reasons"] = summarize(cat["facilities"])["reasons"]
    cat["counts"]["pending_reason_families"] = summarize(cat["facilities"])["reasons_by_family"]
    cat["counts"]["pending_docs_evidence"] = summarize(cat["facilities"])["docs_evidence"]
    CATALOG.write_text(json.dumps(cat, ensure_ascii=False, indent=2))
    print(
        f"catalog updated: matched={n_matched} docs_urls={n_docs} ready={n_ready} "
        f"public={n_public} docs_dl={n_docs_local} promoted={n_promoted} "
        f"downloaded={n_downloaded} pending={n_pending}"
    )
    fams = cat["counts"]["pending_reason_families"]
    print("pending families: " + ", ".join(f"{k}={v}" for k, v in fams.items()))

    rewrite_pending_csvs(cat)


def rewrite_pending_csvs(cat: dict) -> None:
    """Rebuild pending CSVs from catalog — only facilities still pending."""
    pending = [
        f for f in cat["facilities"]
        if (not f.get("download", {}).get("downloaded"))
        or f.get("download", {}).get("remote_updated")
        or f.get("download", {}).get("reason") == "remote_updated"
    ]

    def row_from_fac(f: dict) -> dict:
        ss = f.get("sheet_support") or {}
        probe = ss.get("docs_probe") or {}
        loc = ss.get("docs_local") or {}
        return {
            "facility_code": f["facility_code"],
            "facility": f["facility"],
            "region": f.get("region", ""),
            "province": f.get("province", ""),
            "category": f.get("category", ""),
            "subcategory": f.get("subcategory", ""),
            "budget_statuses": ";".join((f.get("budget") or {}).get("statuses") or []),
            "nep_total": (f.get("budget") or {}).get("nep_total", ""),
            "gab_total": (f.get("budget") or {}).get("gab_total", ""),
            "variance_total": (f.get("budget") or {}).get("variance_total", ""),
            "senate_total": (f.get("budget") or {}).get("senate_total", ""),
            "pending_reason": f.get("pending_reason") or "",
            "pending_reason_detail": f.get("download", {}).get("reason") or "",
            "resource_code": (f.get("resource") or {}).get("resource_code", ""),
            "resource_kind": (f.get("resource") or {}).get("resource_kind", ""),
            "access_status": (f.get("resource") or {}).get("access_status", ""),
            "canonical_url": (f.get("resource") or {}).get("canonical_url", ""),
            "sheet_match": "TRUE" if ss.get("matched") else "FALSE",
            "match_confidence": ss.get("confidence") or "",
            "sheet_code": ss.get("sheet") or "",
            "sheet_tab": ss.get("tab") or "",
            "sheet_gid": ss.get("gid") or "",
            "sheet_row": ss.get("row") if ss.get("row") is not None else "",
            "implementation_ready": ss.get("implementation_ready") or "",
            "docs_evidence": ss.get("docs_evidence") or "",
            "docs_url": ss.get("docs_url") or "",
            "sheet_representative": ss.get("representative") or "",
            "sheet_phfdp_category": ss.get("phfdp_category") or "",
            "sheet_amount": ss.get("amount") or "",
            "sheet_ranking": ss.get("ranking") or "",
            "sheet_project_desc": ss.get("project_description") or "",
            "docs_probe_status": probe.get("status") or "",
            "docs_n_items": probe.get("n_items") if probe.get("n_items") is not None else "",
            "docs_resource_code": loc.get("docs_resource_code") or "",
            "docs_downloaded": "TRUE" if loc.get("downloaded") else "FALSE",
            "docs_local_files": loc.get("file_count") if loc.get("downloaded") else "",
        }

    rows = [row_from_fac(f) for f in pending]
    fields = list(rows[0].keys()) if rows else ["facility_code"]

    for path in (CSV_DIR / "pending_facilities.csv", CSV_DIR / "link_pending_facilities.csv"):
        # preserve extra columns that exist on link_pending if present historically
        with path.open("w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            w.writerows(rows)
        print(f"rewrote {path.name}: {len(rows)} still-pending rows")

    rewrite_pending_sources_csv(pending)


def _pending_reason_key(f: dict) -> str:
    """Canonical pending reason (pending_reasons.py taxonomy)."""
    return f.get("pending_reason") or classify_facility(f)


def rewrite_pending_sources_csv(pending: list[dict]) -> None:
    """Rebuild pending_sources.csv — one row per unique Drive/sheet resource."""
    groups: dict[str, dict] = {}
    for f in pending:
        res = f.get("resource") or {}
        code = res.get("resource_code") or f["facility_code"]
        cur = groups.get(code)
        if not cur:
            cur = {
                "resource_code": code,
                "resource_kind": res.get("resource_kind") or "",
                "pending_reason": _pending_reason_key(f),
                "reason_family": family_of(_pending_reason_key(f)),
                "access_status": res.get("access_status") or "",
                "n_facilities": 0,
                "regions": set(),
                "provinces": set(),
                "nep_total": 0.0,
                "gab_total": 0.0,
                "senate_total": 0.0,
                "canonical_url": res.get("canonical_url") or "",
                "sheet_matched_facilities": 0,
                "impl_ready_facilities": 0,
                "docs_url_facilities": 0,
                "docs_queue_facilities": 0,
                "sheet_tabs": set(),
                "sheet_refs": [],
            }
            groups[code] = cur
        cur["n_facilities"] += 1
        if f.get("region"):
            cur["regions"].add(f["region"])
        if f.get("province"):
            cur["provinces"].add(f["province"])
        b = f.get("budget") or {}
        cur["nep_total"] += float(b.get("nep_total") or 0)
        cur["gab_total"] += float(b.get("gab_total") or 0)
        cur["senate_total"] += float(b.get("senate_total") or 0)
        ss = f.get("sheet_support") or {}
        if ss.get("matched"):
            cur["sheet_matched_facilities"] += 1
            tab = ss.get("tab") or ""
            if tab:
                cur["sheet_tabs"].add(tab)
            # Prefer refs on the same workbook as this pending source
            same = (ss.get("sheet") or "") == code
            if same or cur["resource_kind"] == "spreadsheet":
                bits = []
                if ss.get("sheet") and not same:
                    bits.append(str(ss["sheet"]))
                if tab:
                    bits.append(tab)
                if ss.get("row") is not None:
                    bits.append(f"r{ss['row']}")
                if bits:
                    cur["sheet_refs"].append(f"{f['facility_code']}:{'/'.join(bits)}")
        if str(ss.get("implementation_ready") or "").upper() == "TRUE":
            cur["impl_ready_facilities"] += 1
        if ss.get("docs_url"):
            cur["docs_url_facilities"] += 1
            probe = (ss.get("docs_probe") or {}).get("status")
            loc = ss.get("docs_local") or {}
            if probe == "public_view" and not loc.get("downloaded"):
                cur["docs_queue_facilities"] += 1

    rows = []
    for cur in sorted(groups.values(), key=lambda x: (-x["n_facilities"], x["resource_code"])):
        refs = cur["sheet_refs"]
        # keep CSV readable: cap long ref lists
        refs_s = "; ".join(refs[:40])
        if len(refs) > 40:
            refs_s += f"; …(+{len(refs) - 40})"
        rows.append({
            "resource_code": cur["resource_code"],
            "resource_kind": cur["resource_kind"],
            "pending_reason": cur["pending_reason"],
            "reason_family": cur["reason_family"],
            "access_status": cur["access_status"],
            "n_facilities": cur["n_facilities"],
            "regions": "; ".join(sorted(cur["regions"])),
            "provinces": "; ".join(sorted(cur["provinces"])),
            "nep_total": cur["nep_total"],
            "gab_total": cur["gab_total"],
            "senate_total": cur["senate_total"],
            "canonical_url": cur["canonical_url"],
            "sheet_matched_facilities": cur["sheet_matched_facilities"],
            "impl_ready_facilities": cur["impl_ready_facilities"],
            "docs_url_facilities": cur["docs_url_facilities"],
            "docs_queue_facilities": cur["docs_queue_facilities"],
            "sheet_tabs": "; ".join(sorted(cur["sheet_tabs"])),
            "sheet_refs": refs_s,
        })

    path = CSV_DIR / "pending_sources.csv"
    fields = list(rows[0].keys()) if rows else [
        "resource_code", "resource_kind", "pending_reason", "n_facilities"
    ]
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)
    print(f"rewrote {path.name}: {len(rows)} pending source links")


if __name__ == "__main__":
    main()
