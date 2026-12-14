import type { FacilityRecord } from "./types";

export type AllocFilterKey =
  | "all"
  | "nep_only"
  | "hgab_only"
  | "senate_only"
  | "nep_hgab"
  | "nep_senate"
  | "hgab_senate"
  | "nep_hgab_senate"
  | "all_nep"
  | "all_hgab"
  | "all_senate"
  | "all_senate_2r"
  | "senate_2r_insertions"
  | "senate_2r_existing";

export const ALLOC_OPTIONS: Array<{ key: AllocFilterKey; label: string }> = [
  { key: "all", label: "All allocation sources" },
  { key: "nep_only", label: "NEP Only" },
  { key: "hgab_only", label: "HGAB Only" },
  { key: "senate_only", label: "Senate Only" },
  { key: "nep_hgab", label: "NEP + HGAB" },
  { key: "nep_senate", label: "NEP + Senate" },
  { key: "hgab_senate", label: "HGAB + SENATE" },
  { key: "nep_hgab_senate", label: "NEP + HGAB + SENATE" },
  { key: "all_nep", label: "All NEP funded" },
  { key: "all_hgab", label: "All HGAB funded" },
  { key: "all_senate", label: "All SCR amendments" },
  { key: "all_senate_2r", label: "All Senate 2R amendments (Annex A-3)" },
  { key: "senate_2r_insertions", label: "Senate 2R insertions only" },
  { key: "senate_2r_existing", label: "2R additions on existing facilities" },
];

function hasSenate2r(f: FacilityRecord): boolean {
  const status = f.budget.senate_2r_status;
  if (status === "dropped") return false;
  const total = f.budget.senate_2r_total;
  return total != null && total !== 0;
}

export function matchesAllocFilter(f: FacilityRecord, key: string): boolean {
  if (!key || key === "all") return true;
  const nep = (f.budget.nep_total || 0) > 0;
  const gab = (f.budget.gab_total || 0) > 0;
  const sen = (f.budget.senate_total || 0) !== 0;

  switch (key) {
    case "nep_only":
      return nep && !gab && !sen;
    case "hgab_only":
      return !nep && gab && !sen;
    case "senate_only":
      return !nep && !gab && sen;
    case "nep_hgab":
      return nep && gab && !sen;
    case "nep_senate":
      return nep && !gab && sen;
    case "hgab_senate":
      return !nep && gab && sen;
    case "nep_hgab_senate":
      return nep && gab && sen;
    case "all_nep":
      return nep;
    case "all_hgab":
      return gab;
    case "all_senate":
      return sen;
    case "senate_2r_insertions":
      return !!f.addition && !f.addition.facility_code;
    case "senate_2r_existing":
      return !!f.addition?.facility_code;
    case "all_senate_2r":
      return hasSenate2r(f);
    default:
      return true;
  }
}

export function countAllocOptions(facilities: FacilityRecord[]): Record<AllocFilterKey, number> {
  return Object.fromEntries(ALLOC_OPTIONS.map(({ key }) =>
    [key, facilities.filter(f => matchesAllocFilter(f, key)).length]
  )) as Record<AllocFilterKey, number>;
}
