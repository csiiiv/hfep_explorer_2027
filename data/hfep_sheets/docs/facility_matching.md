# Facility ↔ Sheet Matching (2026-12-12)

Matched the 757-facility catalog (focus: 494 pending) against all 39,325
facility-name rows across the 108 fetched sheets.

`facility_sheet_matcher.py` strategies: exact name → core-name (facility-type
suffix stripping) → token-subset → municipality corroboration. Province
agreement upgrades confidence.

## Results

| Group | Matched | High conf | Docs URL | Docs text | Ready TRUE |
|---|---|---|---|---|---|
| 757 catalog facilities | 491 | 450 | 399 | — | — |
| 494 pending facilities | 263 | 227 | **100** | 78 | 253 |

- Pending matches come from tabs: 2027 (170), 2026 (73), VETTED (12), COMPLIANT (8)
- 100 pending facilities have extractable docs Drive URLs → **92 unique folders, 74 NEW** (not in inventory)
- 78 more have text references (folder names, file lists, "To follow") — e.g.
  "HFEP-2027-BudgetProposal-Requirements", "VMC_INFRA_BP_2027"
- FAC-0184 embeds a Drive URL inside long text — extract via regex
- Readiness: 253/263 matched pending facilities are IMPLEMENTATION READY
- Manual fuzzy add: FAC-0141 "La Union Medical Hub" ↔ "La Union Medical Center"
  (0.79 similarity, same province, ready=TRUE, ₱200M) — likely a rename

## Unmatched pending facilities (231)

- FAC-0144 Eastern Pangasinan DH Annex: absent from all sheets (best 0.77
  candidate is Western Kalinga DH — different province, rejected)
- Remaining unmatched are mostly facilities whose CHD sheets have not yet
  entered them into 2027 trackers, or naming variance beyond our strategies

## Outputs

- `out/_shared/pending_facilities_enrichment.csv` — 494 rows: match status,
  readiness, docs URL/text, sheet amount/ranking/requirements
- `out/_shared/facility_sheet_matches.csv` — all 4,000+ detailed match pairs
- `out/_shared/facility_match_summary.csv` — per-facility best match
