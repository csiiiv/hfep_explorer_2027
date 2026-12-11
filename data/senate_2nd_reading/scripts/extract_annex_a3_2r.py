#!/usr/bin/env python3
"""Extract Senate 2nd-reading Annex A-3 (DOH HFEP) from the born-digital PDF.

Same tree layout as the committee-report Annex A-2 (category > subcategory >
region > province > facility) and the same four money columns
(infrastructure / medical equipment / motor vehicle / total), in pesos, with
parentheses = negative amounts (reductions). The 2nd-reading annex prints
facility-kind abbreviations in full ("Barangay Health Station" instead of
"BHS"); names are kept as printed and normalized only at comparison time.

Output: senate_2nd_reading/data/derived/senate_annex_a3_2r_hfep.json
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path

import pdfplumber

HERE = Path(__file__).resolve().parents[1]
PDF = HERE / 'Annex A-3. DOH - Health Facilities Enhancement Program.pdf'
OUT = HERE / 'data' / 'derived' / 'senate_annex_a3_2r_hfep.json'

COLS = ("infrastructure", "medical_equipment", "motor_vehicle", "total")


def amount(tok):
    t = tok.strip()
    if t in ("-", "–", "—"):
        return 0
    if not re.match(r"^\(?-?[\d,]+(\.\d+)?\)?$", t) or not re.search(r"\d", t):
        return None
    neg = t.startswith("(") and t.endswith(")")
    t = t.strip("()").replace(",", "")
    v = float(t)
    v = -v if neg else v
    return int(v) if v.is_integer() else v


def visual_lines(words, tol=3.0):
    lines = []
    for w in sorted(words, key=lambda w: (w['top'], w['x0'])):
        for ln in lines[-3:]:
            if abs(ln['top'] - w['top']) <= tol:
                ln['words'].append(w)
                break
        else:
            lines.append({'top': w['top'], 'words': [w]})
    for ln in lines:
        ln['words'].sort(key=lambda w: w['x0'])
    return lines


def page_words(page, gap=0.8):
    ws = page.extract_words(keep_blank_chars=False, use_text_flow=False,
                            x_tolerance=1.5)
    out = []
    for ln in visual_lines(ws):
        for w in ln['words']:
            if out and -1.5 < w['x0'] - out[-1]['x1'] < gap:
                p = out[-1]
                p['text'] += w['text']
                p['x1'] = w['x1']
                continue
            out.append(dict(w))
    return out


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, 'rb') as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    pdf = pdfplumber.open(PDF)
    rows = []
    for pi, page in enumerate(pdf.pages):
        words = page_words(page)
        hdr = {w['text']: w for w in words if w['top'] < 105}
        rights = {'infrastructure': hdr['Infrastructure']['x1'] + 4,
                  'medical_equipment': hdr['Equipment']['x1'] + 10,
                  'motor_vehicle': hdr['Vehicle']['x1'],
                  'total': hdr['Total']['x1'] + 20}
        body = [w for w in words if w['top'] > hdr['Equipment']['bottom'] + 2]
        for ln in visual_lines(body):
            name, amts = [], {}
            # The centered "DOH-HFEP <page-number>" footer would otherwise be
            # read as a facility row (the page number parses as an amount).
            if ln['words'] and ln['words'][0]['text'].startswith('DOH-HFEP'):
                continue
            for w in ln['words']:
                m = re.match(r"^(\w*)\(([A-Za-z]+)([\d,]+\))$", w['text'])
                if m:  # a long name's last letters drawn over a negative amount
                    name.append({**w, 'text': m.group(1) + m.group(2)})
                    w = {**w, 'text': "(" + m.group(3), 'x0': w['x1'] - 1}
                a = amount(w['text']) if w['x0'] > 300 else None
                if a is not None:
                    amts[min(COLS, key=lambda k: abs(rights[k] - w['x1']))] = a
                else:
                    name.append(w)
            text = " ".join(w['text'] for w in name)
            if not amts:
                if text.startswith('DOH-HFEP') or not text:
                    continue
                if rows:
                    rows[-1]['name'] += ' ' + text
                continue
            rows.append({'pdf_page': pi + 1,
                         'x0': round(name[0]['x0']) if name else None,
                         'name': text, **{k: amts.get(k, 0) for k in COLS}})
    xs = sorted({r['x0'] for r in rows if r['x0'] is not None
                 and not r['name'].startswith('Grand Total')})
    stack, out = [], []
    for i, r in enumerate(rows):
        if r['name'].startswith('Grand Total'):
            r['kind'] = 'grand_total'
            out.append(r)
            continue
        while stack and stack[-1]['x0'] >= r['x0']:
            stack.pop()
        r['path'] = [s['name'] for s in stack]
        stack.append(r)
        nxt = rows[i + 1] if i + 1 < len(rows) else None
        r['kind'] = ('facility' if not nxt or nxt['name'].startswith('Grand Total')
                     or nxt['x0'] <= r['x0'] else 'group')
        out.append(r)
    facilities = []
    for r in out:
        if r['kind'] == 'facility':
            p = r['path']
            r['category'] = next((x for x in p if re.match(r'^\d+\.\s', x)), '')
            r['subcategory'] = next((x for x in p if re.match(r'^\d+\.[a-z]\.?\s', x)), '')
            r['region'] = next((x for x in p if re.match(
                r'^(Region|Cordillera|National Capital|Negros Island|BARMM|Bangsamoro)', x)), '')
            r['province'] = p[-1] if p and p[-1] != r['region'] else ''
            r['id'] = f"senate_2r_a3:p{r['pdf_page']}:{len(facilities)+1}"
            facilities.append(r)

    gt = next(r for r in out if r['kind'] == 'grand_total')
    doc = {
        'schema_version': 1,
        'program': 'hfep',
        'role': 'senate_second_reading_annex',
        'label': 'Senate 2nd Reading Annex A-3 — DOH HFEP (FY2027)',
        'note': 'Independent extraction from the born-digital third-reading '
                'annex pack used as the Senate second-reading HFEP list. Same '
                'tree layout and column semantics as the committee-report '
                'Annex A-2 extract; facility-kind abbreviations are printed '
                'in full here and normalized only at comparison time.',
        'metadata': {
            'source_pdf': 'senate_2nd_reading/Annex A-3. DOH - Health Facilities Enhancement Program.pdf',
            'source_pdf_sha256': sha256(PDF),
            'pdf_pages': len(pdf.pages),
            'extractor': 'senate_2nd_reading/scripts/extract_annex_a3_2r.py',
        },
        'summary': {
            'rows': len(out),
            'facilities': len(facilities),
            'component_totals_php': {k: sum(r[k] for r in facilities) for k in COLS},
            'grand_total_php': {k: gt[k] for k in COLS},
        },
        'rows': out,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, indent=1, ensure_ascii=False) + '\n')
    s = doc['summary']
    print(f'{OUT.name}: facilities={s["facilities"]}; '
          f'component sums vs grand total: '
          + ', '.join(f'{k} {s["component_totals_php"][k]:,} vs '
                      f'{s["grand_total_php"][k]:,}' for k in COLS))
    return 0


if __name__ == '__main__':
    sys.exit(main())
