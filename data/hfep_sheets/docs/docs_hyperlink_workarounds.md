# Docs hyperlink workarounds (no Sheets API)

## Why we're stuck

- gviz/tq returns **display text only** (filename / `File`), not Insert→Link URLs.
- These workbooks block export (`copyRequiresWriterPermission`) — pdf/xlsx/csv all 403.
- Drive filename search finds nothing: the linked files are not in our searchable Drive.
- Sheets API recovery needs Cloud Console + `spreadsheets.readonly` (not available here).

## Workarounds that still work

### A. Playwright Alt+Enter scrape (best — no API, no editor needed)

Proven on Eastern Visayas (`RES-0271`): open the view-only sheet in Chromium,
jump to docs column cell (`#gid=&range=V{row}`), press **Alt+Enter**, capture the
Drive URL from the new tab.

```bash
# smoke test
python3 data/hfep_sheets/scripts/recover_docs_hyperlinks_playwright.py \
  --codes RES-0271 --limit 20

# all hyperlink_label rows, then refresh catalog
python3 data/hfep_sheets/scripts/recover_docs_hyperlinks_playwright.py
python3 data/hfep_sheets/scripts/merge_into_catalog.py
```

Requires Playwright Chromium (`python3 -m playwright install chromium`). Works
anonymously on link-shared sheets. ~2–3s per cell.

### B. One-shot Apps Script by anyone with edit access

Ask a CHD/HFEP editor to open the sheet → Extensions → Apps Script → run:

```javascript
function dumpDocLinks() {
  const sh = SpreadsheetApp.getActive().getSheetByName('2027');
  const range = sh.getDataRange();
  const rich = range.getRichTextValues();
  const values = range.getDisplayValues();
  const headers = values[0];
  const col = headers.findIndex(h => String(h).includes('DRIVE LINK OF DOCUMENTARY'));
  const out = [['row', 'facility', 'label', 'url']];
  for (let r = 1; r < rich.length; r++) {
    const cell = rich[r][col];
    const label = values[r][col];
    const url = cell && cell.getLinkUrl ? cell.getLinkUrl() : '';
    if (!label && !url) continue;
    out.push([r + 1, values[r][headers.indexOf('FACILITY NAME')], label, url || '']);
  }
  SpreadsheetApp.getActive().insertSheet('DOC_LINKS_EXPORT').getRange(1,1,out.length,4).setValues(out);
}
```

Then File → Download that tab as CSV and drop it in
`data/hfep_sheets/out/_shared/docs_hyperlinks_manual/`.

No Cloud Console. No rclone changes. One editor, once per workbook (or once on a shared template).

### C. Sign in once in the Cursor browser (no API enable)

Anonymous view cannot reveal link targets. If you **Sign in** to Google in the
embedded browser (same account that can view the sheets), we can try to automate
clicking linked cells and reading the “Go to link” chip. That is interactive
login only — not Sheets API / OAuth client setup.

### D. Partial: reuse plaintext folder URLs already on the sheet

Some rows paste full `drive.google.com/folders/...` URLs as text. Those folders
are often listable with the existing `drive.readonly` token. A best-effort matcher
can map nearby filename labels → files inside those folders when names align.
Coverage is incomplete (failed for most Eastern Visayas PDF labels).

### E. Treat labels as “opaque but present”

Keep `docs_link_kind=hyperlink_label` in the catalog so Pending/Sheets show
**Link label** instead of pretending there is no docs column. We still cannot
download until a URL is recovered via A or B.
