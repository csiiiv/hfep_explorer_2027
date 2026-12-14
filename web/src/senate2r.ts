import { refreshCoverage } from "./pendingReasons.ts";
import type { FacilitiesCatalog, FacilityRecord, SenateInsertionsDoc, SenateInsertionRow } from "./types";

interface Movement {
  facility_code: string | null;
  annex_name: string;
  r2_page: number | null;
  r2_id?: string;
  r2_php: number | Record<string, number> | null;
  status: string;
}

export function additionLabel(row: SenateInsertionRow) {
  return row.facility_code ? "2R addition · existing facility" : "Senate 2R insertion";
}

// Annex IDs identify review records without inventing a DOH facility or Drive ID.
function annexRecord(row: SenateInsertionRow, id: string): FacilityRecord {
  return {
    facility_code: id, facility: row.annex_name, region: row.region ?? "",
    province: row.province ?? "", category: row.category ?? "", subcategory: row.subcategory ?? "",
    budget: { nep_total: 0, gab_total: 0, variance_total: 0, senate_total: 0, statuses: [] },
    budget_line_items: [],
    resource: { resource_code: id, resource_kind: "Annex A-3", resource_id: null,
      canonical_url: null, access_status: "no_url" },
    download: { downloaded: false, file_count: 0, total_bytes: 0, files: [] },
    pending_reason: "annex_only_unmatched",
  };
}

// Reconcile before aggregating so Movements, Flags and React count each line once.
export function attachSenate2r(catalog: FacilitiesCatalog, movements: Movement[], doc: SenateInsertionsDoc | null) {
  const byCode = new Map(catalog.facilities.map(f => [f.facility_code, f]));
  for (const row of [...(doc?.insertions ?? []), ...(doc?.on_existing_lines ?? [])]) {
    const code = row.facility_code || row.r2_id;
    if (!code) continue;
    let facility = byCode.get(code);
    if (!facility && !row.facility_code) {
      facility = annexRecord(row, code);
      byCode.set(code, facility);
      catalog.facilities.push(facility);
    }
    if (!facility) continue;
    facility.addition = row;
    // Older exports omit the annex ID. Accept only a unique exact fallback.
    const matches = movements.filter(m => m.status === "added" && (m.r2_id
      ? m.r2_id === row.r2_id
      : m.annex_name === row.annex_name && m.r2_page === row.r2_page && m.r2_php === row.total_php));
    if (matches.length === 1 && !matches[0].facility_code) matches[0].facility_code = code;
  }
  refreshCoverage(catalog);
  const totals = new Map<string, { amount: number; status: string }>();
  for (const m of movements) {
    if (!m.facility_code) continue;
    const prev = totals.get(m.facility_code);
    const amount = typeof m.r2_php === "number" ? m.r2_php :
      Object.values<number>(m.r2_php ?? {}).reduce((s, v) => s + Number(v), 0);
    totals.set(m.facility_code, {
      amount: (prev?.amount ?? 0) + amount,
      status: m.status === "dropped" ? prev?.status || "dropped" : m.status,
    });
  }
  for (const f of catalog.facilities) {
    const mv = totals.get(f.facility_code);
    if (!mv && !f.addition) continue;
    f.budget.senate_2r_total = mv?.amount ?? f.addition?.total_php;
    f.budget.senate_2r_status = mv?.status ?? "added";
  }
}
