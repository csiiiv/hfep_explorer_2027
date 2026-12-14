# Pending-reason taxonomy for HFEP facilities (2026-12-13)

The web app counts a facility as pending only when it has no Drive, Docs or registry spreadsheet link in `resource.canonical_url`, `sheet_support.docs_url` or `sheet_support.sheet_url`. It counts each record once, regardless of permissions or download status.

The download pipeline separately records why a facility is still pending, i.e. has no local
supporting documents. Single source of truth:
`data/hfep_sheets/scripts/pending_reasons.py` (Python, used by
`merge_into_catalog.py`), mirrored in `web/src/pendingReasons.ts` (TS). The
classifier output is stamped as `facility.pending_reason` in
`data/json/facilities_catalog.json` — the key exists **iff the facility is
currently pending**.

## Motivation

After Playwright hyperlink recovery, the old reasons could not distinguish:

- "no matched facility in sheet" vs "matched facility but with no link"
- fuzzy matches whose row data cannot be trusted
- recovered links that had never been probed
- recovered URLs that were actually Google login-wall redirects
- empty cells on tabs that don't even have a docs column

## Axes (evaluated in precedence order)

| # | Axis | Values |
|---|---|---|
| 1 | Sync state | local mirror behind upstream |
| 2 | Sheet match | matched / unmatched (any of 108 CHD workbooks) |
| 3 | Match trust | high (exact / core-name / token-subset + province) vs medium/low |
| 4 | Docs evidence on row | linked / label / referenced / none / unknown |
| 5 | Link state | unprobed / restricted / not found / empty / pullable |

`docs_evidence` (stored on `sheet_support`):

- `linked` — row carries a Drive/Docs URL (in-text, recovered, sanitized)
- `label` — hyperlink label ("File", filename) whose URL is not yet recovered
- `referenced` — text reference only (folder name, "To follow", tinyurl)
- `none` — docs cell empty on a tab that has a docs column
- `unknown` — no trusted row (unmatched, or medium/low-confidence match)

## Families and reason keys

### no_sheet_match — "not in any sheet" (231 of 422 pending)

| Key | Meaning |
|---|---|
| `sheet_unmatched_viewonly` | Primary resource is a view-only/auth spreadsheet; facility not found in any registry row |
| `sheet_unmatched_no_url` | No usable URL at all (placeholder / bare filename) |
| `sheet_unmatched_folder_empty` | Primary link is a public folder that is empty |
| `sheet_unmatched_folder_restricted` | Primary link is a restricted/404 folder |

### match_uncertain — "row found, trust it?" (22)

| Key | Meaning |
|---|---|
| `sheet_match_uncertain` | Medium/low-confidence (fuzzy) match — needs human confirm before trusting the row's docs cell |

### no_docs_recorded — "matched, no docs link" (67)

| Key | Meaning |
|---|---|
| `sheet_tab_no_docs_column` | Matched tab has no `DRIVE LINK OF DOCUMENTARY REQUIREMENTS` column at all (e.g. 2026 tabs) |
| `sheet_docs_cell_empty` | Tab has a docs column but this row's cell is empty |
| `sheet_docs_to_follow` | Cell literally says "To follow" |

### link_unresolved — "link exists, we haven't resolved it" (2)

| Key | Meaning |
|---|---|
| `docs_link_unprobed` | Recovered/recorded Drive URL not yet probed for accessibility |
| `docs_link_non_drive` | Link points outside Drive (tinyurl, other hosts) |
| `sheet_docs_label_unrecovered` | Cell is a hyperlink label; URL not recovered yet (needs Playwright run) |
| `docs_url_login_wall` | Stored URL is a Google sign-in redirect (real target in `continue=` param; sanitize recovers it) |

### link_blocked — "link resolved, blocked or empty" (52)

| Key | Meaning |
|---|---|
| `docs_link_restricted` | Probe says 403 / permission wall |
| `docs_link_not_found` | Probe says 404 |
| `docs_link_empty` | Public/auth_ok folder with 0 items |
| `docs_link_empty_primary` | Workbook primary link is an empty public folder and row records nothing |

### actionable — "we can act now" (48)

| Key | Meaning |
|---|---|
| `docs_queue_available` | Link probed public/auth_ok with items — ready to rclone |
| `remote_updated` | Local mirror behind upstream — needs re-sync |

## Snapshot (2026-12-13, pending=422)

| Family | Count | Biggest keys |
|---|---:|---|
| no_sheet_match | 231 | viewonly 228 |
| link_unresolved | 2 | unprobed 1, non_drive 1 |
| no_docs_recorded | 67 | tab_no_docs_column 52, cell_empty 14 |
| match_uncertain | 22 | — |
| link_blocked | 52 | restricted 22, not_found 14, empty 9, empty_primary 7 |
| actionable | 48 | docs_queue_available 48 |

## Annex A-3 review records

The web app joins additions to existing facilities by annex row ID and preserves
their document status. It also adds 37 review records identified by their
`senate_2r_a3:` IDs. These use `annex_only_unmatched` until supporting documents
are linked. This brings the review list to 794 records and the pending queue
to 38, comprising 37 annex-only records and one original facility without a link. The 422 above describe the original catalog’s local download queue.

## Consumers

- `web/src/PendingView.tsx` — reason filter (grouped by family), KPI cards,
  per-row badges, CSV export. Reads `facility.pending_reason` with a
  client-side fallback re-derivation for stale catalogs.
- `web/public/assets/flags-tab.js` — flag colors score location + docs completeness
  (`classifyFlag`); `redReason()` still uses `fac.pending_reason` for red
  composition (plus `missing_location` when docs exist without a location signal).
- `data/csv/pending_facilities.csv` / `link_pending_facilities.csv` /
  `pending_sources.csv` — `pending_reason` + `pending_reason_detail` +
  `docs_evidence` + `reason_family` columns.
- `data/csv/links_needing_action_*.csv` — still on the legacy scheme; to be
  regenerated separately.

## Related decisions

- **Login-wall sanitization** — `sanitize_docs_url()` extracts the real Drive
  target from `accounts.google.com/...?continue=<url>` redirects captured by
  the Playwright Alt+Enter recovery. Sanitized URLs are written back into the
  catalog `sheet_support.docs_url`.
- **File-shaped links** — `docs_link_shape` ("folder" | "file") distinguishes
  `/folders/` links from `open?id=` file links; probes now join by both.
- **Stamping rule** — `pending_reason` only exists on pending facilities;
  promoted (downloaded) facilities have the key removed. This keeps the CSV
  exports and UI filters honest.
- **`error_auth_401`** probe statuses map to `docs_link_unprobed` (token
  hiccup, retryable) rather than a terminal reason.

## Regenerating

```bash
python3 data/hfep_sheets/scripts/probe_pending_reason_links.py   # fill unprobed links
python3 data/hfep_sheets/scripts/merge_into_catalog.py           # stamp reasons + CSVs
```
