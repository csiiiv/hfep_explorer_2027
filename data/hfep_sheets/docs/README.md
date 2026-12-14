# HFEP Sheets Extraction

Read-only extraction of view-only Google Sheets (HFEP regional registries) via the
`gviz/tq` visualization endpoint, with authenticated access through the rclone
`hfep:` remote (`csevilla@simple-systems.dev`, `drive.readonly` scope).

## Why gviz/tq

- The sheets are shared view-only with `copyRequiresWriterPermission=true`
  (download/export/copy disabled: `canDownload=false`, `canCopy=false`).
- Drive v3 `files/{id}/export` returns `cannotExportFile` (403) even with auth.
- The Sheets v4 API requires enabling in the OAuth project (rclone shared project — not possible).
- **gviz/tq** serves the rendered table JSON for web viewers; it works with an
  `Authorization: Bearer` token from the rclone remote and falls back to anonymous.
  This is the same data a browser sees when viewing the sheet.

## Layout

```
data/hfep_sheets/
  scripts/
    sheet_fetcher.py      # fetch all tabs of N sheets -> raw/*.json + out/*.csv
    sheet_analyzer.py     # summaries, flag distributions, registry rollup
    test_auth_access.py   # probe access routes for a single sheet
  raw/                    # per-sheet JSON: tabs, headers, cell data  (gitignored)
  out/                    # per-tab CSVs  (gitignored)
  out/_shared/            # tab_inventory.csv, tab_catalog.json
  out/_preliminary/       # earlier exploratory CSVs (RES-0203/0254)
  analysis/               # per-tab analysis JSON + summary + rollup
  docs/                   # this README + findings
  logs/                   # fetch run logs
```

## Usage

```bash
# single sheet (confirms auth + data pull)
python3 data/hfep_sheets/scripts/sheet_fetcher.py --codes RES-0203

# all 108 spreadsheets (~10-15 min with --sleep 0.5)
python3 data/hfep_sheets/scripts/sheet_fetcher.py

# analyze what was fetched
python3 data/hfep_sheets/scripts/sheet_analyzer.py

# probe routes for one sheet (metadata/export/gviz auth+anon)
python3 data/hfep_sheets/scripts/test_auth_access.py RES-0203
```

## Sheets data model (2027-style tabs)

Per-facility row, region-level sheet per CHD (Center for Health Development):
`REGION, PROVINCE, CITY/MUNICIPALITY, LEGISLATIVE DISTRICT, DISTRICT REPRESENTATIVE,
COORDINATES, UHC SITE, GIDA, With DBM-Approved MYCA, Included in the AOP/LIPH?,
RDC/DEPDEV/RNIP/PIP/TRIP-endorsed?, Considered GAD activity?, PHFDP NATIONAL FRAMEWORK,
FACILITY NAME, OBJECT OF EXPENDITURE, PROJECT DESCRIPTION, PROJECT TYPE, FACILITY TYPE
(Auto-Generated), AMOUNT, REMARKS, REQUIREMENTS, DRIVE LINK OF DOCUMENTARY REQUIREMENTS,
IMPLEMENTATION READY?, RANKING, REQUESTED BY POLITICIANS?, PROPONENT`

Key columns (letters refer to the 2027 tab):
- **RANKING** (col X) — per-province priority ranking, e.g. `R1-Ilocos Norte-1st`
- **REQUESTED BY POLITICIANS?** (col Y) — legislator-involvement flag
- **DISTRICT REPRESENTATIVE** (col E) — legislator name
- **IMPLEMENTATION READY?** (col W) — readiness flag
- **AMOUNT** (col S) — requested amount in PHP
- Flags in G–L: UHC SITE, GIDA, MYCA, AOP/LIPH, RDC-endorsed, GAD

## Docs column hyperlinks (important)

`sheet_fetcher.py` uses **gviz/tq**, which returns only cell **display text**. Many
`DRIVE LINK OF DOCUMENTARY REQUIREMENTS` cells are Google Sheets *Insert → Link*
hyperlinks whose visible label is a filename or `File`, while the real Drive URL
is stored as hyperlink metadata. Roughly half of non-empty docs cells across the
108 sheets fall into this category.

- Export / rclone download of these workbooks is blocked (`copyRequiresWriterPermission`).
- Recovery path: `scripts/recover_docs_hyperlinks.py` via the **Google Sheets API**
  (`includeGridData` → cell `hyperlink`). Requires Sheets API enabled on the rclone
  OAuth project and `spreadsheets.readonly` scope on the `hfep` remote.
- Until recovered, catalog `docs_link_kind=hyperlink_label` marks filename/`File`
  cells that likely have a hidden URL (`docs_text_ref` keeps the label).

## Confirmed findings (RES-0203)

- 5 tabs: `2026`, `REQUIREMENTS`, `2027`, `COMPLI`, `VETTED` → all fetched
- 2027 tab: 104 data rows, all Ilocos Norte; AMOUNT total ₱1.19B
- `REQUESTED BY POLITICIANS? = TRUE` for 104/104 rows
- Authenticated vs anonymous gviz pull → byte-identical content
- Owner: `hfepcentraloffice.report@gmail.com`; modified 2026-09-09
