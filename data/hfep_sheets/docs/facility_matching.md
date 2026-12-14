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
- `out/_shared/facility_supporting_data.csv` — full supporting columns per facility
  (legislator, coordinates, UHC/GIDA/MYCA/AOP/RDC/GAD, PHFDP, project desc/type,
  amount, ranking, requirements, remarks, readiness, docs link)
- `out/_shared/docs_folder_probes.csv` — accessibility probe of docs folders
  (365 unique): **343 public_view** (324 non-empty, 1,447 items total),
  13 not_found, 9 restricted

## Merged into app data

- `data/json/facilities_catalog.json` — each facility may carry `sheet_support`
- `data/csv/link_pending_facilities.csv` / `pending_facilities.csv` — enrichment cols
- Pending UI shows Ready / Docs columns + KPI cards (matched / ready / docs / public)

### Pending-only rollup (494)

| Metric | Count |
|---|---|
| Sheet matched | 263 |
| Implementation Ready | 251 |
| Docs Drive URL | 99 |
| Publicly viewable docs folders | 82 |
| With district representative | 252 |
| With coordinates | 179 |
| With project description | 260 |
| With PHFDP category | 246 |

## Document coverage update (2026-12-12)

How pending vs docs coverage interact:

1. **Pending status** still means the *primary* resource (usually the CHD spreadsheet)
   is not downloadable — 494 facilities remain pending for that reason.
2. **Document coverage** is a parallel track: sheets point at per-facility docs folders.
   Those folders can be public even when the spreadsheet is view-only.
3. Pipeline: `register_and_download_docs.py` → register NEW folders as RES-0319+ →
   rclone sync → `merge_into_catalog.py` attaches `sheet_support.docs_local`.

Results after first download pass (pending-linked public non-empty folders):
- 56 NEW resources registered (RES-0319 … RES-0374); inventory now 374
- 66/66 folders downloaded (10 already known + 56 new)
- **72 pending facilities** now have local supporting docs (**1,118 files**)
- Pending count stays 494 (primary sheet still blocked); Docs Local KPI shows coverage

## Pending drop via concrete docs (2026-12-12)

Facilities with downloaded sheet-docs folders are promoted out of pending:
`download.downloaded=true`, `match_type=sheet_docs_folder`.

- Before: 494 pending
- Promoted: 72 (1,118 files)
- After: **422 pending** / **335 downloaded**

## Link probes (2026-12-13)

The latest probes classify 48 pending facilities as ready for download and 52 as blocked or empty. Two links remain unresolved. The other 320 records lack a sheet match, a confident match or a recorded document reference. See the [pending reason breakdown](../../../docs/pending_reasons.md).
