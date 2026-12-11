#!/usr/bin/env python3
"""Cross-check the pdfplumber extraction of Senate 2R Annex A-3 against the
independent PaddleOCR-VL run.

PaddleOCR (data/derived/paddle/*.json) parses each PDF page into an HTML
table. Caveats discovered while wiring this up:

* PaddleOCR emits real table content only for some pages; other pages are
  empty tables (1-2 chars). The page-2 table block also absorbs what
  pdfplumber paginates as pages 3-4. We therefore pool rows from all
  non-empty tables and match by name, not by page.
* Column layout varies: most rows are 4 cells (name, infra, medical
  equipment, total) because the Motor Vehicle column is dropped when
  empty; header and grand-total rows have 5 cells (with Motor Vehicle).
  Amounts are therefore matched pairwise on the components that are
  actually present, plus the total column.

Every facility row in our derived extraction
(data/derived/senate_annex_a3_2r_hfep.json) is matched by normalized name
against the pooled PaddleOCR rows; component amounts are compared
cell-by-cell where present.

Output: senate_2nd_reading/outputs/paddle_crosscheck_a3.json + console
summary.
"""
from __future__ import annotations

import json
import re
from html.parser import HTMLParser
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
PAD = HERE / 'data' / 'derived' / 'paddle'
A3 = HERE / 'data' / 'derived' / 'senate_annex_a3_2r_hfep.json'
OUT = HERE / 'outputs' / 'paddle_crosscheck_a3.json'

COMP = ("infrastructure", "medical_equipment", "motor_vehicle")


class TableParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = None
        self.cell = None

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self.row = []
        elif tag == 'td':
            self.cell = ''

    def handle_endtag(self, tag):
        if tag == 'td' and self.row is not None and self.cell is not None:
            self.row.append(self.cell.strip())
            self.cell = None
        elif tag == 'tr' and self.row is not None:
            if self.row:
                self.rows.append(self.row)
            self.row = None

    def handle_data(self, data):
        if self.cell is not None:
            self.cell += data


def parse_amount(cell: str):
    """'1,234,567' -> 1234567; '(500,000)' -> -500000; '' -> 0; else None."""
    c = (cell or '').strip()
    if c == '':
        return 0
    neg = c.startswith('(') and c.endswith(')')
    c = c.strip('()').replace(',', '').replace(' ', '')
    if not re.fullmatch(r'-?\d*', c) or c in ('', '-'):
        return None
    v = int(c)
    return -v if neg else v


def norm(s: str) -> str:
    return re.sub(r'[^a-z0-9]', '', (s or '').lower())


def classify_row(cells):
    """Return ('grand_total', amounts) / ('header', None) / ('data', cells)."""
    first = cells[0].lower()
    if 'grand total' in first:
        return 'grand_total', cells
    if first.startswith('name of project'):
        return 'header', cells
    return 'data', cells


def row_amounts(cells):
    """Map a data row's numeric cells to components.

    4 cells: name, infra, medical_equipment, total (motor vehicle dropped)
    5 cells: name, infra, medical_equipment, motor_vehicle, total
    Returns (infra, med, mv, total, ncols) with None for unparseable cells.
    """
    n = len(cells)
    if n == 4:
        vals = [parse_amount(c) for c in cells[1:4]]
        return vals[0], vals[1], None, vals[2], 4
    if n == 5:
        vals = [parse_amount(c) for c in cells[1:5]]
        return vals[0], vals[1], vals[2], vals[3], 5
    return None, None, None, None, n


def main() -> int:
    paddle_files = sorted(PAD.glob('*.json'))
    if not paddle_files:
        print('No PaddleOCR JSON found under data/derived/paddle/')
        return 1

    pad_by_name = {}
    grand_totals = []
    n_rows = 0
    for pf in paddle_files:
        doc = json.loads(pf.read_text())
        for pi, page in enumerate(doc):
            for item in page.get('prunedResult', {}).get('parsing_res_list', []):
                if item.get('block_label') != 'table':
                    continue
                content = item.get('block_content', '')
                if len(content) < 10:
                    continue  # empty table blocks
                tp = TableParser()
                tp.feed(content)
                for cells in tp.rows:
                    cells = [re.sub(r'\s+', ' ', c).strip() for c in cells]
                    if not cells or not cells[0]:
                        continue
                    kind, _ = classify_row(cells)
                    if kind == 'grand_total':
                        vals = [parse_amount(c) for c in cells[1:5]]
                        grand_totals.append({'page': pi + 1, 'amounts': vals})
                        continue
                    if kind == 'header':
                        continue
                    n_rows += 1
                    pad_by_name.setdefault(norm(cells[0]), []).append(cells)

    a3 = json.loads(A3.read_text())
    facs = [r for r in a3['rows'] if r.get('kind') == 'facility']

    matched = 0
    comp_checked = {'infrastructure': 0, 'medical_equipment': 0, 'motor_vehicle': 0, 'total': 0}
    amount_diff = []
    missing = []
    for f in facs:
        key = norm(f.get('name', ''))
        cands = pad_by_name.get(key)
        if not cands:
            missing.append({'name': f['name'], 'page': f.get('pdf_page')})
            continue
        cells = cands[0]
        pi, pm, pv, pt, ncols = row_amounts(cells)
        ours = {
            'infrastructure': f.get('infrastructure') or 0,
            'medical_equipment': f.get('medical_equipment') or 0,
            'motor_vehicle': f.get('motor_vehicle') or 0,
            'total': f.get('total') or 0,
        }
        paddle = {
            'infrastructure': pi,
            'medical_equipment': pm,
            'motor_vehicle': pv if ncols == 5 else None,
            'total': pt,
        }
        diffs = {}
        ok = True
        for comp in COMP + ('total',):
            pv2 = paddle[comp]
            if pv2 is None:
                continue  # column absent in this OCR row
            comp_checked[comp] += 1
            if pv2 != ours[comp]:
                diffs[comp] = {'pdfplumber': ours[comp], 'paddle': pv2}
                ok = False
        if diffs:
            amount_diff.append({'name': f['name'], 'page': f.get('pdf_page'),
                                'diffs': diffs, 'ncols': ncols})
        if ok and not diffs:
            matched += 1

    n = len(facs)
    print(f"PaddleOCR cross-check of Annex A-3 ({n} facility rows):")
    print(f"  pooled PaddleOCR data rows : {n_rows}")
    print(f"  rows fully agreeing        : {matched}/{n}")
    print(f"  amount mismatches          : {len(amount_diff)}")
    print(f"  rows missing in OCR output : {len(missing)}")
    print(f"  component cells compared   : {comp_checked}")
    for d in amount_diff[:12]:
        print(f"    p{d['page']} {d['name'][:58]} {d['diffs']} (ncols={d['ncols']})")
    for m in missing[:12]:
        print(f"    p{m['page']} {m['name'][:58]} -> not in OCR tables")
    if grand_totals:
        print("\nPaddleOCR grand total rows:")
        for g in grand_totals:
            print(f"  p{g['page']}: {g['amounts']}")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        'facility_rows': n,
        'paddle_data_rows': n_rows,
        'fully_agreeing': matched,
        'amount_mismatches': amount_diff,
        'missing_in_ocr': missing,
        'component_cells_compared': comp_checked,
        'paddle_grand_totals': grand_totals,
    }, indent=1, ensure_ascii=False) + '\n')
    print(f"\nwrote {OUT.relative_to(HERE)}")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
