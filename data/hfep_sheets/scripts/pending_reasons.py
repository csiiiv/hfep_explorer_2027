#!/usr/bin/env python3
"""Canonical pending-reason taxonomy for HFEP facilities (2026-12-13).

Single source of truth for WHY a facility is still pending. Used by
merge_into_catalog.py (stores `facility.pending_reason` +
`sheet_support.docs_evidence` in the catalog JSON) and mirrored in
web/src/PendingView.tsx, which renders the stored values.

Axes
----
1. Sheet match   — did we find the facility in a CHD registry tab?
2. Match trust   — exact/high vs fuzzy (medium/low) match
3. Docs evidence — is a supporting-docs link recorded on the matched row?
4. Link state    — unprobed / restricted / not found / empty / pullable

Precedence: remote_updated > no-sheet-match > uncertain-match > link states.

Reason families and keys:
  no_sheet_match    sheet_unmatched_viewonly | sheet_unmatched_no_url |
                    sheet_unmatched_folder_empty | sheet_unmatched_folder_restricted
  match_uncertain   sheet_match_uncertain
  no_docs_recorded  sheet_tab_no_docs_column | sheet_docs_cell_empty |
                    sheet_docs_to_follow
  link_unresolved   docs_link_unprobed | docs_link_non_drive |
                    sheet_docs_label_unrecovered | docs_url_login_wall
  link_blocked      docs_link_restricted | docs_link_not_found |
                    docs_link_empty | docs_link_empty_primary
  actionable        docs_queue_available | remote_updated

docs_evidence values: linked | label | referenced | none | unknown
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from urllib.parse import unquote

BASE = Path(__file__).resolve().parents[3]
RAW = BASE / "data" / "hfep_sheets" / "raw"

DOCS_HEADER = "DRIVE LINK OF DOCUMENTARY"

FAMILIES: list[dict] = [
    {"key": "no_sheet_match", "label": "No sheet match", "reasons": [
        "sheet_unmatched_viewonly", "sheet_unmatched_no_url",
        "sheet_unmatched_folder_empty", "sheet_unmatched_folder_restricted",
    ]},
    {"key": "match_uncertain", "label": "Match uncertain", "reasons": [
        "sheet_match_uncertain",
    ]},
    {"key": "no_docs_recorded", "label": "Matched — no docs link", "reasons": [
        "sheet_tab_no_docs_column", "sheet_docs_cell_empty", "sheet_docs_to_follow",
    ]},
    {"key": "link_unresolved", "label": "Link — not resolved", "reasons": [
        "docs_link_unprobed", "docs_link_non_drive", "sheet_docs_label_unrecovered",
        "docs_url_login_wall",
    ]},
    {"key": "link_blocked", "label": "Link — blocked/empty", "reasons": [
        "docs_link_restricted", "docs_link_not_found", "docs_link_empty",
        "docs_link_empty_primary",
    ]},
    {"key": "actionable", "label": "Actionable now", "reasons": [
        "docs_queue_available", "remote_updated",
    ]},
]

LABELS: dict[str, dict] = {
    "remote_updated": {"label": "Remote Updated — Sync Needed", "cls": "accent"},
    "sheet_unmatched_viewonly": {"label": "No Sheet Match (Primary View-Only)", "cls": "bad"},
    "sheet_unmatched_no_url": {"label": "No Sheet Match (No URL)", "cls": "bad"},
    "sheet_unmatched_folder_empty": {"label": "No Sheet Match (Empty Folder)", "cls": "neutral"},
    "sheet_unmatched_folder_restricted": {"label": "No Sheet Match (Folder Blocked)", "cls": "warn"},
    "sheet_match_uncertain": {"label": "Sheet Match Uncertain", "cls": "warn"},
    "sheet_tab_no_docs_column": {"label": "Matched — Tab Has No Docs Column", "cls": "neutral"},
    "sheet_docs_cell_empty": {"label": "Matched — Docs Cell Empty", "cls": "neutral"},
    "sheet_docs_to_follow": {"label": "Docs “To Follow”", "cls": "accent"},
    "sheet_docs_label_unrecovered": {"label": "Link Label — URL Not Recovered", "cls": "warn"},
    "docs_link_unprobed": {"label": "Docs Link — Unprobed", "cls": "warn"},
    "docs_link_non_drive": {"label": "Non-Drive Docs Link", "cls": "warn"},
    "docs_url_login_wall": {"label": "Docs URL Login Wall", "cls": "bad"},
    "docs_link_restricted": {"label": "Docs Link Restricted", "cls": "bad"},
    "docs_link_not_found": {"label": "Docs Link Not Found (404)", "cls": "bad"},
    "docs_link_empty": {"label": "Docs Folder Empty", "cls": "neutral"},
    "docs_link_empty_primary": {"label": "Docs Folder Empty (Primary)", "cls": "neutral"},
    "docs_queue_available": {"label": "Docs Ready to Pull", "cls": "accent"},
}

# stable display order (family order, then within-family)
REASON_ORDER = [r for fam in FAMILIES for r in fam["reasons"]]

FOLDER_ID_RE = re.compile(r"/folders/([a-zA-Z0-9_-]{20,})")
FILE_ID_RE = re.compile(r"(?:open\?id=|/file/d/|uc\?id=)([a-zA-Z0-9_-]{20,})")


def extract_docs_id(url: str | None) -> tuple[str | None, str | None]:
    """Return (id, kind) where kind is 'folder' | 'file' | None."""
    u = (url or "").strip()
    if not u:
        return None, None
    m = FOLDER_ID_RE.search(u)
    if m:
        return m.group(1), "folder"
    m = FILE_ID_RE.search(u)
    if m:
        return m.group(1), "file"
    return None, None


def sanitize_docs_url(url: str | None) -> str | None:
    """Extract the real Drive URL from Google login-wall redirects.

    Playwright Alt+Enter recovery sometimes captures the accounts.google.com
    sign-in redirect instead of the target; the real URL hides in the
    continue/followup params. Returns the original string when nothing
    better is found.
    """
    u = (url or "").strip()
    if not u or "accounts.google.com" not in u:
        return u or None
    for param in ("continue", "followup"):
        m = re.search(rf"[?&]{param}=([^&]+)", u)
        if not m:
            continue
        cand = unquote(m.group(1))
        if "drive.google.com" in cand or "docs.google.com" in cand:
            return cand
    return u


def load_tabs_with_docs(raw_dir: Path | None = None) -> dict[tuple[str | None, str | None], bool]:
    """(sheet_code, tab_name) -> does that tab have a docs-link column?"""
    raw_dir = raw_dir or RAW
    out: dict[tuple[str | None, str | None], bool] = {}
    if not raw_dir.exists():
        return out
    for rf in sorted(raw_dir.glob("RES-*.json")):
        if "_" in rf.stem:
            continue
        try:
            raw = json.loads(rf.read_text())
        except Exception:
            continue
        for tb in raw.get("tabs", []):
            if "error" in tb:
                continue
            hdr = [h.replace("\n", " ").strip() for h in tb.get("headers", [])]
            out[(raw.get("code"), tb.get("name"))] = any(
                DOCS_HEADER in (h or "").upper() for h in hdr
            )
    return out


def docs_evidence_from_ss(ss: dict | None) -> str:
    """What docs evidence does the matched sheet row carry?

    linked     Drive/Docs URL present (recovered, in-text, or sanitized)
    label      hyperlink label whose URL is not yet recovered
    referenced text reference (folder name, "To follow", non-Drive URL)
    none       docs cell empty on a tab that has a docs column
    unknown    no trusted row to read evidence from (unmatched/uncertain)
    """
    if not ss or not ss.get("matched"):
        return "unknown"
    if (ss.get("confidence") or "low") in ("medium", "low"):
        return "unknown"
    if ss.get("docs_url"):
        return "linked"
    if ss.get("docs_link_kind") == "hyperlink_label":
        return "label"
    if ss.get("docs_text_ref"):
        return "referenced"
    return "none"


def classify_facility(f: dict, tabs_docs: dict | None = None) -> str:
    """Return the pending-reason key for a catalog facility dict."""
    dl = f.get("download") or {}
    ss = f.get("sheet_support") or {}
    res = f.get("resource") or {}

    if dl.get("remote_updated") or dl.get("reason") == "remote_updated":
        return "remote_updated"

    # --- family: no sheet match -------------------------------------------
    if not ss.get("matched"):
        reason = dl.get("reason") or ""
        kind = res.get("resource_kind") or ""
        if reason == "no_url" or kind == "unknown":
            return "sheet_unmatched_no_url"
        if reason == "empty_public_folder":
            return "sheet_unmatched_folder_empty"
        if kind in ("folder", "open_id", "file"):
            return "sheet_unmatched_folder_restricted"
        return "sheet_unmatched_viewonly"

    # --- family: match uncertain ------------------------------------------
    if (ss.get("confidence") or "low") in ("medium", "low"):
        return "sheet_match_uncertain"

    url = sanitize_docs_url(ss.get("docs_url"))
    cell_kind = ss.get("docs_link_kind") or "empty"
    text_ref = (ss.get("docs_text_ref") or "").strip()
    probe = ss.get("docs_probe") or {}
    pstat = probe.get("status") or ""
    n_items = probe.get("n_items")

    # --- matched, trusted row: docs evidence ------------------------------
    # workbook primary link is an (empty) public folder and the sheet cell
    # carries nothing — owner created a folder but never uploaded
    if (
        not url
        and dl.get("reason") == "empty_public_folder"
        and res.get("resource_kind") in ("folder", "open_id", "file")
    ):
        return "docs_link_empty_primary"

    if url:
        if "accounts.google.com" in url:
            return "docs_url_login_wall"
        if "drive.google.com" not in url and "docs.google.com" not in url:
            return "docs_link_non_drive"
        if pstat in ("not_found", "error_404") or pstat.startswith("error_auth_404"):
            return "docs_link_not_found"
        if pstat == "error_403" or pstat.startswith("error_auth_403"):
            return "docs_link_restricted"
        if pstat == "error_auth_401":
            return "docs_link_unprobed"  # token hiccup — retryable
        if pstat in ("public_view", "auth_ok"):
            if isinstance(n_items, (int, float)) and n_items == 0:
                return "docs_link_empty"
            return "docs_queue_available"
        return "docs_link_unprobed"

    if cell_kind == "hyperlink_label":
        return "sheet_docs_label_unrecovered"
    if text_ref:
        if "to follow" in text_ref.lower():
            return "sheet_docs_to_follow"
        return "docs_link_non_drive"

    # empty cell: distinguish tab-without-column from truly empty cell
    if tabs_docs is not None and tabs_docs.get((ss.get("sheet"), ss.get("tab"))) is False:
        return "sheet_tab_no_docs_column"
    return "sheet_docs_cell_empty"


def family_of(key: str) -> str:
    for fam in FAMILIES:
        if key in fam["reasons"]:
            return fam["key"]
    return "other"


def is_pending(f: dict) -> bool:
    dl = f.get("download") or {}
    return (
        (not dl.get("downloaded"))
        or dl.get("remote_updated")
        or dl.get("reason") == "remote_updated"
    )


def summarize(facilities: list[dict]) -> dict:
    """counts.pending_reasons-style summary for pending facilities."""
    from collections import Counter

    pending = [f for f in facilities if is_pending(f)]
    reasons = Counter(f.get("pending_reason") or "other" for f in pending)
    evidence = Counter(
        (f.get("sheet_support") or {}).get("docs_evidence")
        or docs_evidence_from_ss(f.get("sheet_support"))
        for f in pending
    )
    return {
        "pending": len(pending),
        "reasons": dict(reasons),
        "reasons_by_family": {
            fam["key"]: sum(reasons.get(r, 0) for r in fam["reasons"]) for fam in FAMILIES
        },
        "docs_evidence": dict(evidence),
    }


def write_spec_json(path: Path) -> None:
    """Emit the taxonomy spec (labels, families, order) for tooling/tests."""
    spec = {
        "families": FAMILIES,
        "labels": LABELS,
        "order": REASON_ORDER,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(spec, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    cat = json.loads((BASE / "data" / "json" / "facilities_catalog.json").read_text())
    print(json.dumps(summarize(cat["facilities"]), indent=2))
