import type { FacilitiesCatalog, FacilityRecord } from "./types";

// Link presence is independent of permissions, probe results and local files.
function isSupportingUrl(value?: string | null): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) &&
      ["drive.google.com", "docs.google.com", "sheets.google.com"].includes(url.hostname) &&
      url.pathname !== "/";
  } catch {
    return false;
  }
}

export function supportingLink(f: FacilityRecord) {
  return [f.sheet_support?.docs_url, f.resource.canonical_url, f.sheet_support?.sheet_url]
    .find(isSupportingUrl);
}

export function isPending(f: FacilityRecord): boolean {
  return !supportingLink(f);
}

/** Reason families for grouped display (mirrors pending_reasons.py). */
export const REASON_FAMILIES: Array<{ key: string; label: string; reasons: readonly string[] }> = [
  {
    key: "annex_only",
    label: "2R insertions",
    reasons: ["annex_only_unmatched"],
  },
  {
    key: "no_sheet_match",
    label: "No sheet match",
    reasons: [
      "sheet_unmatched_viewonly",
      "sheet_unmatched_no_url",
      "sheet_unmatched_folder_empty",
      "sheet_unmatched_folder_restricted",
    ],
  },
  { key: "match_uncertain", label: "Match uncertain", reasons: ["sheet_match_uncertain"] },
  {
    key: "no_docs_recorded",
    label: "Matched — no docs link",
    reasons: ["sheet_tab_no_docs_column", "sheet_docs_cell_empty", "sheet_docs_to_follow"],
  },
  {
    key: "link_unresolved",
    label: "Link — not resolved",
    reasons: [
      "docs_link_unprobed",
      "docs_link_non_drive",
      "sheet_docs_label_unrecovered",
      "docs_url_login_wall",
    ],
  },
  {
    key: "link_blocked",
    label: "Link — blocked/empty",
    reasons: [
      "docs_link_restricted",
      "docs_link_not_found",
      "docs_link_empty",
      "docs_link_empty_primary",
    ],
  },
  {
    key: "actionable",
    label: "Actionable now",
    reasons: ["docs_queue_available", "remote_updated"],
  },
];

export const REASON_ORDER: string[] = REASON_FAMILIES.flatMap((fam) => [...fam.reasons]);

function familyOf(key: string): string {
  for (const fam of REASON_FAMILIES) {
    if (fam.reasons.includes(key)) return fam.key;
  }
  return "other";
}

// The raw catalog tracks download work. Rebuild the UI counts after adding annex rows.
export function refreshCoverage({ counts, facilities }: FacilitiesCatalog) {
  const reasons: Record<string, number> = {};
  const families: Record<string, number> = {};
  const evidence: Record<string, number> = {};
  const pending = facilities.filter(isPending);
  for (const f of pending) {
    const key = reasonKey(f);
    const family = familyOf(key);
    const level = f.sheet_support?.docs_evidence || "unknown";
    reasons[key] = (reasons[key] ?? 0) + 1;
    families[family] = (families[family] ?? 0) + 1;
    evidence[level] = (evidence[level] ?? 0) + 1;
  }
  counts.total_facilities = facilities.length;
  counts.pending_facilities = pending.length;
  counts.pending_reasons = reasons;
  counts.pending_reason_families = families;
  counts.pending_docs_evidence = evidence;
  counts.linked_facilities = facilities.length - pending.length;
}

export function reasonKey(f: FacilityRecord): string {
  // Canonical taxonomy is stamped by merge_into_catalog.py; fall back to
  // deriving it client-side for stale catalogs.
  if (f.pending_reason) return f.pending_reason;
  if (f.download.remote_updated || f.download.reason === "remote_updated") {
    return "remote_updated";
  }
  const ss = f.sheet_support;
  if (!ss?.matched) {
    const r = f.download.reason || "";
    const kind = f.resource.resource_kind || "";
    if (r === "no_url" || kind === "unknown") return "sheet_unmatched_no_url";
    if (r === "empty_public_folder") return "sheet_unmatched_folder_empty";
    if (["folder", "open_id", "file"].includes(kind)) return "sheet_unmatched_folder_restricted";
    return "sheet_unmatched_viewonly";
  }
  if ((ss.confidence || "low") === "medium" || (ss.confidence || "low") === "low") {
    return "sheet_match_uncertain";
  }
  const url = ss.docs_url || "";
  const probe = ss.docs_probe?.status;
  const nItems = ss.docs_probe?.n_items;
  if (url) {
    if (url.includes("accounts.google.com")) return "docs_url_login_wall";
    if (!url.includes("drive.google.com") && !url.includes("docs.google.com")) {
      return "docs_link_non_drive";
    }
    if (probe === "not_found" || probe === "error_404") return "docs_link_not_found";
    if (probe === "error_403") return "docs_link_restricted";
    if (probe === "public_view" || probe === "auth_ok") {
      if (nItems === 0) return "docs_link_empty";
      return "docs_queue_available";
    }
    return "docs_link_unprobed";
  }
  if (ss.docs_link_kind === "hyperlink_label") return "sheet_docs_label_unrecovered";
  if (ss.docs_text_ref) {
    if ((ss.docs_text_ref || "").toLowerCase().includes("to follow")) return "sheet_docs_to_follow";
    return "docs_link_non_drive";
  }
  return "sheet_docs_cell_empty";
}

export function reasonLabel(key: string): { label: string; cls: string } {
  switch (key) {
    case "annex_only_unmatched":
      return { label: "2R insertion · no supporting documents linked", cls: "warn" };
    case "remote_updated":
      return { label: "Remote Updated — Sync Needed", cls: "accent" };
    case "sheet_unmatched_viewonly":
      return { label: "No Sheet Match (Primary View-Only)", cls: "bad" };
    case "sheet_unmatched_no_url":
      return { label: "No Sheet Match (No URL)", cls: "bad" };
    case "sheet_unmatched_folder_empty":
      return { label: "No Sheet Match (Empty Folder)", cls: "neutral" };
    case "sheet_unmatched_folder_restricted":
      return { label: "No Sheet Match (Folder Blocked)", cls: "warn" };
    case "sheet_match_uncertain":
      return { label: "Sheet Match Uncertain", cls: "warn" };
    case "sheet_tab_no_docs_column":
      return { label: "Matched — Tab Has No Docs Column", cls: "neutral" };
    case "sheet_docs_cell_empty":
      return { label: "Matched — Docs Cell Empty", cls: "neutral" };
    case "sheet_docs_to_follow":
      return { label: "Docs “To Follow”", cls: "accent" };
    case "sheet_docs_label_unrecovered":
      return { label: "Link Label — URL Not Recovered", cls: "warn" };
    case "docs_link_unprobed":
      return { label: "Docs Link — Unprobed", cls: "warn" };
    case "docs_link_non_drive":
      return { label: "Non-Drive Docs Link", cls: "warn" };
    case "docs_url_login_wall":
      return { label: "Docs URL Login Wall", cls: "bad" };
    case "docs_link_restricted":
      return { label: "Docs Link Restricted", cls: "bad" };
    case "docs_link_not_found":
      return { label: "Docs Link Not Found (404)", cls: "bad" };
    case "docs_link_empty":
      return { label: "Docs Folder Empty", cls: "neutral" };
    case "docs_link_empty_primary":
      return { label: "Docs Folder Empty (Primary)", cls: "neutral" };
    case "docs_queue_available":
      return { label: "Docs Ready to Pull", cls: "accent" };
    default:
      return { label: key, cls: "neutral" };
  }
}

