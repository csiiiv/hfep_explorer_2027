# Drive-Link Matching from HFEP Sheets (2026-12-12)

Scanned every cell of every tab of the 14 fetched sheets for Drive links
(`out/_shared/sheet_drive_links.csv`).

## Where the links live

| Sheet | Tab | Link cells |
|---|---|---|
| RES-0203 | `2027` | 102 |
| RES-0203 | `COMPLIANT` | 9 |
| RES-0203 | `VETTED` | 37 |
| RES-0204 | `2026` | 10 |
| RES-0207 | `2026` | 3 |

37 unique Drive folders referenced. The `2026` tab of RES-0203 (the full
1,999-row Region I registry) has **no** link column; links only appear where
facilities have progressed to 2027 pipeline / vetting.

## Matching against our inventory

### 3 folders already tracked (cross-validation of data lineage)

| Sheet cell says | = Resource | Facility (already tracked) |
|---|---|---|
| `…/folders/1De4NHWL…` (Gov. Roque B. Ablan Sr. Mem. Hosp.) | RES-0046 | FAC-0133 |
| `…/folders/1K-MaAl4n…` (Bangui District Hospital) | RES-0071 | FAC-0131 |
| `…/folders/1ULnmDWG…` (Laoag City General Hospital) | RES-0093 | FAC-0134 |

The sheets' "DRIVE LINK OF DOCUMENTARY REQUIREMENTS" column points to the very
same folders we independently discovered through facility link mapping — the
two data sources agree.

### 34 NEW folders (not in inventory)

Owner facilities are mostly **not in our 617-facility catalog** — they are
CHD-registry-level entries (RHU/BHS/Super Health Centers being prepped for the
2027 pipeline, e.g. RHU ADAMS, BHS SUYO, Santol Superhealth Center).

Province-constrained name matching to the catalog succeeds for only:
- FAC-0140 Ilocos Training and Regional Medical Center (RES-0204 2026 tab)
- FAC-0344 Culion Sanitarium and General Hospital (RES-0207 2026 tab)

Name-only matches that are **region false-positives** (same name, different
province — do not merge):
- "Rosario District Hospital" (La Union in sheet vs Batangas FAC-0294)
- "San Juan Super Health Center" (La Union vs Metro Manila FAC-0056)

### The 3 pending facilities (RES-0203 link)

FAC-0137 Lidlidda Infirmary, FAC-0141 La Union Medical Hub, FAC-0144 Eastern
Pangasinan DH Annex:
- Found in the `2026` tab rows (readiness TRUE, "with complete requirements")
  but that tab carries **no Drive-link column**
- Not present in `2027`/`VETTED`/`COMPLIANT` tabs (which do have links, but
  only for Ilocos Norte / select La Union & Pangasinan facilities)

Conclusion: **readiness is retrievable for 2 of 3; docs folders for them do not
exist in this workbook.** 94 of 108 sheets remain unfetched — the 2027 tabs of
the other CHD sheets (esp. Region II covering Pangasinan's CHD counterpart) may
carry those folders.


## Full 108-sheet run (2026-12-12, authenticated)

- **6,986 Drive-link cells → 1,713 unique folders** (159 already in inventory, 1,554 NEW)
- Links by tab: 2027: 3,011 / COMPLIANT: 2,146 / VETTED: 1,723 / 2026: 106
- 49/108 sheets carry links; top: RES-0267 (965), RES-0235 (858), RES-0278 (831)
- 107/108 sheets have 2027-tab data (6,375 data rows; one sheet empty)
- 245 folder-owning facilities match catalog facilities by name; 237 also province-confirmed
- Region coverage: NCR (17 sheets), RIII (9), RI (8), RX (8), XIII (7), VII (7), IVA (7), RII (7)…
- Total 2027-tab AMOUNT: **₱174.06B**
- Match tables: `out/_shared/sheet_drive_links.csv` (6,986 rows),
  `out/_shared/folder_to_facility_matches.csv` (245 rows)

### The 3 pending facilities — strict FACILITY NAME search across all 108 sheets
- FAC-0137 Lidlidda Infirmary: 2026 tab only (4 rows, ready=TRUE, no links)
- FAC-0141 La Union Medical Hub: 2026 tab only (as "La Union Medical Center", ready=TRUE, no links)
- FAC-0144 Eastern Pangasinan DH Annex: **not present in any sheet**
