# BIP Multi-Purpose Buildings — where the sample list came from

## Short answer

The Renamed / Cut / New Senate / Restored samples were produced in a prior
session (agent transcript `61bcd4cc-0326-4c40-a0e9-55b5e3eb33ab`) by classifying
**local** DPWH House→Annex A-5 chains, filtering to the printed PAP

`BIP - Multi-Purpose Buildings/ Facilities to support Social Services`,

then taking the **largest 10 by amount** in each status bucket.

They were **not** a hand-picked PDF skim, and they were **not** a straight
`pap == …` filter on BetterGov’s parquet (that under-counts new Senate rows).

## Pipeline

```text
House GAB + NEP (web/public/data/dpwh.json)
        │
        │  attachDpwhSecondReading()
        ▼
Annex A-5 second reading
(web/public/data/dpwh-senate-second-reading.json)
        │  + corroborated NEP restorations
        │    (web/src/dpwhSecondReadingReference.json)
        ▼
classifyHouseSecondReading()
(web/src/dpwhSecondReading.mjs)
        │
        ▼
program === BIP Multi-Purpose Buildings
        │
        ▼
status buckets → top-N by amount
```

### Status rules (House → Senate 2R)

| Bucket | Rule |
|---|---|
| **Renamed** | House ₱ = Senate ₱ > 0, titles differ |
| **Cut** | House ₱ > 0, Senate ₱ = 0 |
| **New Senate project** | House ₱ = 0, Senate ₱ > 0, not a verified NEP restoration |
| **Restored from NEP** | Same as added, but linked to an NEP-only row via BetterGov pairings corroborated locally |

For this PAP there were **no** raised/reduced linked rows in the local
classifier run that produced the samples.

### Printed PAP control (Annex A-5)

From the local extract heading for the same PAP name:

- House ≈ ₱83.71B → Senate ≈ ₱70.73B → net **−₱12.98B**
- Money story: ~₱28.1B cut, ~₱14.8B newly inserted, ~₱0.36B restored; keepers are mostly **same-peso title edits** (coords / barangay tweaks)

## Why not BetterGov parquet alone?

Pinned copies live under `senate_2nd_reading/data/bettergov/`:

- `summary.json` — agency-wide second-reading status totals
- `projects.parquet` — project comparison (SHA-256 matches `dpwhSecondReadingReference.json`)

On BetterGov rows, **`pap` / `program` are null for `r2_status == added`**.
A `pap == Multi-Purpose…` filter therefore sees renamed/cut/restored keepers
but **misses New Senate projects** (e.g. Cabalantian ₱1.0B on A-5 p.183).

Use the local Annex A-5 `program` field (via `mpb_second_reading_samples.mjs`)
for PAP-scoped samples. Use `crosscheck_mpb_bettergov.py` only as a
side-by-side check.

## Reproduce

From the repo root:

```sh
# 1) Local classifier samples (authoritative for these lists)
node senate_2nd_reading/scripts/mpb_second_reading_samples.mjs

# 2) Optional BetterGov download + cross-check
mkdir -p senate_2nd_reading/data/bettergov
curl -fsSL -o senate_2nd_reading/data/bettergov/summary.json \
  https://budget-assets.bettergov.ph/senate/2027/r2/dpwh/summary.json
curl -fsSL -o senate_2nd_reading/data/bettergov/projects.parquet \
  https://budget-assets.bettergov.ph/senate/2027/compare/dpwh/projects.parquet
python3 senate_2nd_reading/scripts/crosscheck_mpb_bettergov.py
```

## Outputs

| File | Contents |
|---|---|
| `outputs/mpb_status_summary.json` | Counts, pesos, input hashes, printed PAP totals |
| `outputs/mpb_top10_samples.json` | Structured top-N per bucket |
| `outputs/mpb_top10_samples.md` | Readable sample list |
| `outputs/mpb_top10_samples.csv` | Flat CSV of the same samples |
| `outputs/mpb_status_rows.json` | Full renamed/cut/added/restored row lists |
| `outputs/mpb_bettergov_crosscheck.json` | Parquet-side status + title heuristic for added |

## Upstream PDF

`senate_2nd_reading/Annex A-5. Details of DPWH's Programs and Projects.pdf`

Page numbers in the samples are **Annex A-5 PDF pages** (`pdf_page` on the
local extract), matching the chat narrative (e.g. INSPIRE Building on p.180).

## Corroboration vs BetterGov report

Public report:
[What the Senate changed — DPWH](https://budget.bettergov.ph/senate/2027/report/second-reading/dpwh)

That page’s insertion claim (“**1,089** projects not in the House bill,
**₱56.9B**; **23** restored from the NEP”) is the sum of BetterGov
`added` + `restored`. Against our local Annex A-5 extract:

| Check | Result |
|---|---|
| Agency insertion totals | **MATCH** — 1,089 / ₱56.938B both sides |
| BetterGov insertion rows → local A-5 | **1,089 / 1,089** |
| Local MPB insertions → BetterGov | **389 / 389** (385 added + 4 restored) |
| MPB insertions vs printed A-5 Increase | **MATCH** — ₱15,139,930,000 |
| Report top-25 added present in local A-5 | **25 / 25** |

Several of BetterGov’s largest inserts are the same MPB lines as our
samples (Cabalantian ₱1.0B, Valenzuela Medical Center ₱700M, Laon ₱550M,
PLV ICT ₱420M, …). Run:

```sh
node senate_2nd_reading/scripts/mpb_second_reading_samples.mjs
python3 senate_2nd_reading/scripts/corroborate_insertions.py
```

Outputs: `outputs/mpb_insertions_corroboration.{json,md}`.
