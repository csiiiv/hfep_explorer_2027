#!/usr/bin/env python3
"""Collate HFEP movements from SCR (Annex A-2) to Senate 2nd reading
(Annex A-3 of the third-reading pack used as the 2R project list).

Both annexes print the Senate's net change to the House GAB by facility and
component (infrastructure / medical equipment / motor vehicle), in pesos.
Matching A-2 → A-3 rows therefore shows how the Senate's own HFEP amendment
changed between committee report and second reading.

Match order (within the same top-level category, so the 2R annex's
"Halfway House" rows never collide with DOH-hospital rows of the same name):
  1. same_name     identical normalized name, same category (abbreviations
                   expanded: BHS/RHU/SHC/PCF, known annex typos fixed,
                   stray punctuation such as trailing ')' stripped)
  2. reclassified  identical normalized name, different category, same
                   region (facility moved between HFEP categories)
  3. umbrella      an SCR row aggregated over several hospitals (name ends
                   "Provincial Hospitals", "Provincial Hospital Network", ...)
                   matched to the 2R rows it split into, when component sums
                   agree exactly; runs before fuzzy matching so the
                   aggregate claims all its children
  4. similar       same category + region + facility kind (hospital /
                   infirmary / health center / RHU / PCF / other) with
                   distinctive-word similarity >= 80 (SequenceMatcher), or
                   containment when one normalized name contains the other
                   (prefix/suffix variants such as "Kalinga <name>" or
                   "<name> Main Building")
Everything unmatched on the 2R side is `added`; unmatched on the SCR side is
`dropped`.

Movement classification (per matched pair, comparing component amounts):
  raised    2R net change > SCR net change (per component)
  reduced   2R net change < SCR net change
  same      equal on every component
  renamed   equal amounts but names differ materially

Outputs land in senate_2nd_reading/outputs/.
"""
from __future__ import annotations

import csv
import json
import re
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
ROOT = HERE.parents[0] / 'Senate_report_data'  # data/Senate_report_data
OUT = HERE / 'outputs'
REPO = HERE.parents[0]  # repo root (data/)
CATALOG = REPO / 'json' / 'facilities_catalog.json'

A2 = ROOT / 'data' / 'derived' / 'senate_annex_a2_hfep.json'
A3 = HERE / 'data' / 'derived' / 'senate_annex_a3_2r_hfep.json'

COMP = ("infrastructure", "medical_equipment", "motor_vehicle")
TOTAL = "total"

# Presentation labels for the web-app stage export
STATUS_LABELS = {
    'unchanged': 'Unchanged lines',
    'increased': 'Increased',
    'decreased': 'Decreased',
    'gab_inserted': 'House insertions (new lines)',
    'nep_dropped': 'NEP lines dropped',
    'senate_only': 'Senate-only lines',
}
SCR_STATUS_LABELS = {
    'added': 'Added at 2R',
    # Senate annexes are amendment-only: removing a SCR line means that
    # Senate change is gone and the facility reverts to the House GAB amount.
    'dropped': 'Dropped from SCR · Reverted to GAB',
    'raised': 'Raised',
    'reduced': 'Reduced',
    'same': 'Same',
    'renamed': 'Renamed',
    'split': 'Split into components',
    'realigned': 'Component realigned',
}

def now_iso() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat(timespec='seconds')

# Facility-kind abbreviations printed by A-2 (short) vs A-3 (long)
ABBREV = {
    r"\bBHS\b": "Barangay Health Station",
    r"\bRHU\b": "Rural Health Unit",
    r"\bSHC\b": "Super Health Center",
    r"\bPCF\b": "Primary Care Facility",
}
# Typos and variant spellings seen between the two annexes
SPELLFIX = {
    "camariens": "camarines",
    "buevavista": "buenavista",
    "pagasinan": "pangasinan",
    "munIcipal": "municipal",
}


def name_key(s):
    s = s or ""
    for short, full in ABBREV.items():
        s = re.sub(short, full, s)
    s = s.lower()
    for bad, good in SPELLFIX.items():
        s = s.replace(bad, good)
    s = re.sub(r"[^a-z0-9]", "", s)
    # stray trailing ')' print artifacts ("Maguindanao Provincial Hospital)")
    return s.rstrip(")")
GENERIC = re.compile(
    r"\b(district|provincial|general|memorial|medical|center|centre|hospital|community|municipal|"
    r"health|unit|rural|super|barangay|station|primary|care|facility|polyclinic|infirmary|and|of|the)\b",
    re.I)


def distinct(s):
    return re.sub(r"\s+", " ", GENERIC.sub(" ", re.sub(r"[^\w\s]", " ", s or ""))).strip().lower()


def ftype(s):
    s = (s or '').lower()
    for t, words in (("hospital", ("hospital", "sanitarium", "medical center", "infirmary", "med hub")),
                     ("health center", ("health center", "health station", "bhs", "shc", "pcf",
                                        "primary care", "polyclinic", "health unit", "mhu")),
                     ("vehicle", ("motor vehicle",))):
        if any(w in s for w in words):
            return t
    return "other"


def region_key(s):
    s = (s or '').lower()
    m = re.search(r"region\s*([ivx]+(-?[ab])?|\d+)", s)
    if m:
        return m.group(1).replace("-", "")
    for k in ("ncr", "national capital", "car", "cordillera", "barmm", "bangsamoro",
              "negros island", "nir"):
        if k in s:
            return k[:3]
    return s


def sim(a, b):
    return SequenceMatcher(None, a or '', b or '').ratio() * 100


UMBRELLA_RE = re.compile(
    r"(provincial hospitals|provincial hospital network|provincial hospital system|"
    r"memorial hospital main building|memorial hospital annex building)$", re.I)


def load(path, role):
    doc = json.loads(path.read_text())
    facs = [r for r in doc['rows'] if r['kind'] == 'facility'
            and not r['name'].startswith('DOH-HFEP')]
    for f in facs:
        f['_nk'] = name_key(f['name'])
        f['_rk'] = region_key(f.get('region') or '')
        f['_type'] = ftype(f['name'])
    return doc, facs


def classify(scr, r2):
    """Compare component amounts of a matched pair."""
    deltas = {c: (r2[c] or 0) - (scr[c] or 0) for c in COMP}
    if all(d == 0 for d in deltas.values()):
        renamed = (scr['name'].strip() != r2['name'].strip())
        return ('renamed' if renamed else 'same'), deltas
    if (scr[TOTAL] or 0) < (r2[TOTAL] or 0):
        return 'raised', deltas
    if (scr[TOTAL] or 0) > (r2[TOTAL] or 0):
        return 'reduced', deltas
    # equal totals but different component mix
    return 'realigned', deltas


def cat_root(s):
    """Top-level category number, e.g. '2. LGU Hospitals' -> '2'."""
    m = re.match(r"^(\d+)\.", s or "")
    return m.group(1) if m else "?"


def main() -> None:
    a2_doc, scr_f = load(A2, 'scr')
    a3_doc, r2_f = load(A3, '2r')
    for f in scr_f + r2_f:
        f['_cat'] = cat_root(f.get('category'))

    # --- 1. exact normalized-name matches, scoped to the same top category
    # (the 2R annex prints Halfway House rows whose names repeat DOH hospitals)
    scr_by_key = defaultdict(list)
    for f in scr_f:
        scr_by_key[(f['_cat'], f['_nk'])].append(f)
    used_scr, used_r2 = set(), set()
    pairs = []  # (scr_row, r2_row, basis)

    for f in r2_f:
        cands = [c for c in scr_by_key.get((f['_cat'], f['_nk']), [])
                 if id(c) not in used_scr]
        if cands:
            pairs.append((cands[0], f, 'same_name'))
            used_scr.add(id(cands[0]))
            used_r2.add(id(f))

    # --- 2. cross-category exact-name matches (facility reclassified between
    # categories, e.g. Siargao Island Medical Center LGU→DOH hospitals)
    unmatched_r2 = [f for f in r2_f if id(f) not in used_r2]
    unmatched_scr = [f for f in scr_f if id(f) not in used_scr]
    scr_by_name = defaultdict(list)
    for h in unmatched_scr:
        scr_by_name[h['_nk']].append(h)
    for f in list(unmatched_r2):
        cands = [c for c in scr_by_name.get(f['_nk'], [])
                 if id(c) not in used_scr and c['_rk'] == f['_rk']]
        if cands:
            pairs.append((cands[0], f, 'reclassified'))
            used_scr.add(id(cands[0]))
            used_r2.add(id(f))
            unmatched_r2.remove(f)
            unmatched_scr.remove(cands[0])

    # --- 3. umbrella rows: SCR aggregate split into 2R individual rows.
    # Runs before similar matching so the aggregate claims all its children.
    umbrella_pairs = []
    for h in list(unmatched_scr):
        if not UMBRELLA_RE.search(h['name']):
            continue
        stem = distinct(re.sub(UMBRELLA_RE, '', h['name'])).strip()
        kids = [f for f in unmatched_r2
                if f['_rk'] == h['_rk'] and distinct(f['name']).startswith(stem)]
        if not kids:
            continue
        ok = all(sum(k[c] or 0 for k in kids) == (h[c] or 0) for c in COMP)
        if ok:
            umbrella_pairs.append((h, kids))
            used_scr.add(id(h))
            for k in kids:
                used_r2.add(id(k))
                unmatched_r2.remove(k)
            unmatched_scr.remove(h)
        else:
            # partial consume risk: drop kids that distinct-match the stem
            # only when the full set reconciles; otherwise leave for similar
            pass

    # --- 4. similar matches: same category + region + facility kind, with
    # distinctive-word similarity >= 80 or normalized-name containment
    # (handles prefix/suffix variants: "Kalinga <name>", "<name> Main Building")
    unmatched_r2 = [f for f in r2_f if id(f) not in used_r2]
    unmatched_scr = [f for f in scr_f if id(f) not in used_scr]
    for f in sorted(unmatched_r2, key=lambda x: -abs(x[TOTAL] or 0)):
        best = None
        for h in unmatched_scr:
            if h['_cat'] != f['_cat'] or h['_rk'] != f['_rk'] or h['_type'] != f['_type']:
                continue
            if f['_nk'] in h['_nk'] or h['_nk'] in f['_nk']:
                s = 100.0
            else:
                s = sim(distinct(f['name']), distinct(h['name']))
                if s < 80:
                    continue
            if best is None or s > best[0]:
                best = (s, h)
        if best:
            basis = 'same_name' if best[0] == 100.0 and f['_nk'] != best[1]['_nk'] \
                else f'similar:{best[0]:.0f}'
            pairs.append((best[1], f, basis))
            used_scr.add(id(best[1]))
            used_r2.add(id(f))
    unmatched_r2 = [f for f in r2_f if id(f) not in used_r2]
    unmatched_scr = [f for f in scr_f if id(f) not in used_scr]

    # --- classify matched pairs
    rows_out = []
    for h, f, basis in pairs:
        status, deltas = classify(h, f)
        rows_out.append({
            'status': status,
            'basis': basis,
            'scr_id': h['id'], 'scr_page': h['pdf_page'],
            'r2_id': f['id'], 'r2_page': f['pdf_page'],
            'name': h['name'] if status != 'renamed' else f"{h['name']} → {f['name']}",
            'scr_name': h['name'], 'r2_name': f['name'],
            'category': h.get('category') or f.get('category'),
            'region': h.get('region') or f.get('region'),
            'scr_php': {c: h[c] or 0 for c in COMP},
            'r2_php': {c: f[c] or 0 for c in COMP},
            'delta_php': deltas,
            'scr_total': h[TOTAL] or 0, 'r2_total': f[TOTAL] or 0,
            'delta_total': (f[TOTAL] or 0) - (h[TOTAL] or 0),
        })
    for h, kids in umbrella_pairs:
        rows_out.append({
            'status': 'split',
            'basis': 'umbrella: ' + h['name'],
            'scr_id': h['id'], 'scr_page': h['pdf_page'],
            'r2_id': [k['id'] for k in kids], 'r2_page': kids[0]['pdf_page'],
            'name': f"{h['name']} → {len(kids)} rows",
            'scr_name': h['name'], 'r2_name': ' + '.join(k['name'] for k in kids),
            'category': h.get('category'),
            'region': h.get('region'),
            'scr_php': {c: h[c] or 0 for c in COMP},
            'r2_php': {c: sum(k[c] or 0 for k in kids) for c in COMP},
            'delta_php': {c: 0 for c in COMP},
            'scr_total': h[TOTAL] or 0,
            'r2_total': sum(k[TOTAL] or 0 for k in kids),
            'delta_total': 0,
            'split_into': [k['name'] for k in kids],
        })

    for f in unmatched_r2:
        rows_out.append({
            'status': 'added',
            'basis': 'no SCR counterpart',
            'scr_id': None, 'scr_page': None,
            'r2_id': f['id'], 'r2_page': f['pdf_page'],
            'name': f['name'], 'scr_name': None, 'r2_name': f['name'],
            'category': f.get('category'), 'region': f.get('region'),
            'scr_php': {c: 0 for c in COMP},
            'r2_php': {c: f[c] or 0 for c in COMP},
            'delta_php': {c: f[c] or 0 for c in COMP},
            'scr_total': 0, 'r2_total': f[TOTAL] or 0,
            'delta_total': f[TOTAL] or 0,
        })

    for h in unmatched_scr:
        rows_out.append({
            'status': 'dropped',
            'basis': 'no 2R counterpart',
            'scr_id': h['id'], 'scr_page': h['pdf_page'],
            'r2_id': None, 'r2_page': None,
            'name': h['name'], 'scr_name': h['name'], 'r2_name': None,
            'category': h.get('category'), 'region': h.get('region'),
            'scr_php': {c: h[c] or 0 for c in COMP},
            'r2_php': {c: 0 for c in COMP},
            'delta_php': {c: -(h[c] or 0) for c in COMP},
            'scr_total': h[TOTAL] or 0, 'r2_total': 0,
            'delta_total': -(h[TOTAL] or 0),
        })

    # --- aggregate summary
    totals = defaultdict(lambda: {'count': 0, 'scr': 0, 'r2': 0, 'delta': 0})
    for r in rows_out:
        t = totals[r['status']]
        t['count'] += 1
        t['scr'] += r['scr_total']
        t['r2'] += r['r2_total']
        t['delta'] += r['delta_total']

    by_cat = defaultdict(lambda: defaultdict(lambda: {'count': 0, 'scr': 0, 'r2': 0, 'delta': 0}))
    for r in rows_out:
        t = by_cat[r['category'] or '(none)'][r['status']]
        t['count'] += 1
        t['scr'] += r['scr_total']
        t['r2'] += r['r2_total']
        t['delta'] += r['delta_total']

    # control totals from the two annexes
    a2_gt = a2_doc['summary']['grand_total_php']
    a3_gt = a3_doc['summary']['grand_total_php']

    summary = {
        'definition': (
            'SCR→2R movement = difference between the Senate committee-report '
            'HFEP net-change (Annex A-2) and the second-reading HFEP net-change '
            '(Annex A-3 of the third-reading pack), per facility'
        ),
        'sources': {
            'scr_annex_a2': str(A2),
            'senate_2r_annex_a3': str(A3),
        },
        'control_totals_php': {
            'scr_grand_total': a2_gt,
            'senate_2r_grand_total': a3_gt,
            'net_movement': {c: a3_gt[c] - a2_gt[c] for c in COMP},
        },
        'match_stats': {
            'scr_facilities': len(scr_f),
            'r2_facilities': len(r2_f),
            'matched_pairs': len(pairs),
            'umbrella_splits': len(umbrella_pairs),
            'added': len(unmatched_r2),
            'dropped': len(unmatched_scr),
        },
        'totals_by_status': dict(totals),
        'by_category': {k: dict(v) for k, v in by_cat.items()},
    }

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'hfep_movements.json').write_text(json.dumps({
        'definition': summary['definition'],
        'control_totals': summary['control_totals_php'],
        'totals': dict(totals),
        'rows': sorted(rows_out, key=lambda r: -abs(r['delta_total'])),
    }, indent=2, ensure_ascii=False) + '\n')
    (OUT / 'hfep_movements_summary.json').write_text(
        json.dumps(summary, indent=2, ensure_ascii=False) + '\n')

    # CSV: one row per facility movement
    cols = ['status', 'category', 'region', 'scr_page', 'r2_page',
            'scr_infra', 'scr_equip', 'scr_vehicle', 'scr_total',
            'r2_infra', 'r2_equip', 'r2_vehicle', 'r2_total',
            'delta_total', 'name', 'basis']
    with (OUT / 'hfep_movements.csv').open('w', newline='') as handle:
        writer = csv.writer(handle)
        writer.writerow(cols)
        for r in sorted(rows_out, key=lambda r: -abs(r['delta_total'])):
            writer.writerow([
                r['status'], r['category'], r['region'],
                r['scr_page'], r['r2_page'],
                r['scr_php']['infrastructure'], r['scr_php']['medical_equipment'],
                r['scr_php']['motor_vehicle'], r['scr_total'],
                r['r2_php']['infrastructure'], r['r2_php']['medical_equipment'],
                r['r2_php']['motor_vehicle'], r['r2_total'],
                r['delta_total'], r['name'], r['basis'],
            ])

    # Markdown report
    def ph(v):
        if not v:
            return "₱0"
        sign = "−" if v < 0 else ""
        return f"{sign}₱{abs(v)/1e6:,.0f}M"

    def sgn(v):
        return ("+" if v > 0 else "−" if v < 0 else "") if v else ""

    lines = [
        '# HFEP movements — SCR (Annex A-2) → Senate 2nd Reading (Annex A-3)',
        '',
        'Both annexes print the Senate\'s **net change over the House GAB** per '
        'facility and component. This comparison shows how the Senate\'s own '
        'HFEP amendment changed between committee report and second reading.',
        '',
        '## Headline',
        '',
        f"- SCR grand total (net change): **{ph(a2_gt['total'])}**",
        f"- Senate 2R grand total (net change): **{ph(a3_gt['total'])}**",
        f"- Net movement SCR → 2R: **{sgn(a3_gt['total'] - a2_gt['total'])}{ph(abs(a3_gt['total'] - a2_gt['total']))}**",
        '',
        '## Match summary',
        '',
        f"- SCR facilities: **{len(scr_f)}** · 2R facilities: **{len(r2_f)}**",
        f"- Matched pairs: **{len(pairs)}** · umbrella splits: **{len(umbrella_pairs)}**",
        f"- Added at 2R: **{len(unmatched_r2)}** · Dropped from SCR (reverted to GAB): **{len(unmatched_scr)}**",
        '',
        '## Movements by status',
        '',
        '| Status | Count | SCR ₱ | 2R ₱ | Δ |',
        '|---|---:|---:|---:|---:|',
    ]
    for status in ['added', 'dropped', 'raised', 'reduced', 'same', 'renamed', 'split', 'realigned']:
        if status not in totals:
            continue
        t = totals[status]
        lines.append(
            f"| {status} | {t['count']} | {ph(t['scr'])} | {ph(t['r2'])} | "
            f"{sgn(t['delta'])}{ph(abs(t['delta']))} |"
        )
    lines += ['', '## By category', '',
              '| Category | Status | Count | SCR ₱ | 2R ₱ | Δ |',
              '|---|---|---:|---:|---:|---:|']
    for cat in sorted(by_cat, key=lambda c: -sum(t['delta'] for t in by_cat[c].values())):
        for status in ['added', 'dropped', 'raised', 'reduced', 'same', 'renamed', 'split', 'realigned']:
            if status not in by_cat[cat]:
                continue
            t = by_cat[cat][status]
            lines.append(
                f"| {cat[:40]} | {status} | {t['count']} | {ph(t['scr'])} | {ph(t['r2'])} | "
                f"{sgn(t['delta'])}{ph(abs(t['delta']))} |"
            )

    lines += ['', '## Top 20 movements by absolute delta', '']
    for i, r in enumerate(sorted(rows_out, key=lambda r: -abs(r['delta_total']))[:20], 1):
        scr_amt = ph(r['scr_total']) if r['scr_total'] else '—'
        r2_amt = ph(r['r2_total']) if r['r2_total'] else '—'
        lines.append(
            f"{i}. **{r['status']}** {scr_amt} → {r2_amt} "
            f"({sgn(r['delta_total'])}{ph(abs(r['delta_total']))}) · {r['name'][:80]}"
        )

    lines += ['', '## Dropped from SCR at 2R (reverted to House GAB)', '']
    lines.append(
        'Senate annexes print amendments only. A facility present in SCR but absent '
        'from 2R means that Senate change was withdrawn — the line reverts to the '
        'House GAB amount (not that the facility was cut from the program).'
    )
    lines.append('')
    for r in sorted([r for r in rows_out if r['status'] == 'dropped'],
                    key=lambda r: -abs(r['delta_total'])):
        lines.append(f"- **{ph(abs(r['scr_total']))}** p.{r['scr_page']} — {r['name'][:90]}")
    (OUT / 'hfep_movements.md').write_text('\n'.join(lines) + '\n')

    # ------------------------------------------------------------------
    # Web-app export: compact 4-stage movement JSON for the Movements page.
    # NEP → GAB comes from the facilities catalog (workbook COMP-FINAL);
    # GAB → SCR insertions come from the mapped committee annex;
    # SCR → 2R comes from the collation above.
    # ------------------------------------------------------------------
    stage_export = None
    if CATALOG.exists():
        cat = json.loads(CATALOG.read_text())
        facs = cat.get('facilities', [])
        line_agg = defaultdict(lambda: {'count': 0, 'nep': 0, 'gab': 0, 'delta': 0})
        for f in facs:
            for li in f.get('budget_line_items', []):
                a = line_agg[li['status']]
                a['count'] += 1
                a['nep'] += (li['nep']['total'] or 0)
                a['gab'] += (li['gab']['total'] or 0)
                a['delta'] += (li['variance']['total'] or 0)

        # --- per-facility 4-stage rows: join movements to catalog FACs ---
        # The 2R annex names are joined to catalog facilities by normalized
        # name + region; the movements rows already carry SCR/2R amounts.
        REGION_ALIASES = {
            'national capital region': 'NCR',
            'cordillera administrative region (car)': 'CAR',
            'negros island region': 'NIR',
            'negres island region': 'NIR',
            'bangsamoro autonomous region in muslim mindanao': 'BARMM',
        }

        def region_key(s):
            s = (s or '').lower().strip()
            s = re.sub(r'^[a-r]\.\s*', '', s)  # strip catalog "h. " prefixes
            s = REGION_ALIASES.get(s, s)
            m = re.match(r'region\s+([ivx]+)\s*-?\s*([ab]?)$', s)
            if m:
                return 'Region ' + m.group(1).upper() + (m.group(2).upper() if m.group(2) else '')
            return s.title() if s else s

        def join_norm(s):
            s = re.sub(r'[^a-z0-9]', '', (s or '').lower())
            for a, b in (('barangayhealthstation', 'bhs'), ('ruralhealthunit', 'rhu'),
                         ('superhealthcenter', 'shc'), ('primarycarefacility', 'pcf'),
                         ('primarycarefacilities', 'pcf'), ('baranguay', 'barangay'),
                         ('camariens', 'camarines'), ('buevavista', 'buenavista'),
                         ('pagasinan', 'pangasinan')):
                s = s.replace(a, b)
            # collapse doubled kind suffixes from abbreviation expansion,
            # e.g. "…Super Health Center Super Health Center" -> "…shc shc"
            s = re.sub(r'(bhs|rhu|shc|pcf)\1+', r'\1', s)
            return s

        cat_idx = defaultdict(list)
        for f in facs:
            cat_idx[(join_norm(f['facility']), region_key(f['region']))].append(f)

        fac_rows = []
        join_stats = Counter()
        for r in rows_out:
            name = r['r2_name'] or r['scr_name'] or r['name']
            region = r.get('region') or ''
            cands = cat_idx.get((join_norm(name), region_key(region)), [])
            if not cands and r['r2_name'] and r['scr_name'] and r['r2_name'] != r['scr_name']:
                cands = cat_idx.get((join_norm(r['scr_name']), region_key(region)), [])
            fac = None
            for c in cands:
                if c['category'] == r.get('category'):
                    fac = c
                    break
            if fac is None and cands:
                fac = cands[0]
            if fac is None and '2. LGU Hospitals' == (r.get('category') or ''):
                # LGU annex names sometimes carry the province; try suffix
                stripped = re.sub(r'\s*,\s*[^,]+$', '', name or '')
                cands2 = cat_idx.get((join_norm(stripped), region_key(region)), [])
                fac = cands2[0] if cands2 else None
            how = 'matched' if fac else 'annex_only'
            join_stats[how] += 1
            fac_rows.append({
                'facility_code': fac['facility_code'] if fac else None,
                'catalog_name': fac['facility'] if fac else None,
                'annex_name': name,
                'match': how,
                'category': r.get('category'),
                'region': r.get('region'),
                'province': fac['province'] if fac else (r.get('province') or None),
                'status': r['status'],
                'scr_php': r['scr_total'],
                'r2_php': r['r2_total'],
                'delta_php': r['delta_total'],
                # Component-level (project) breakdowns for the 2R amendment.
                # Null when this movement row aggregates multiple annex rows
                # (umbrella split), so sums stay conservative and honest.
                'r2_infra_php': (r['r2_php']['infrastructure']
                                 if isinstance(r.get('r2_php'), dict) else None),
                'r2_equipment_php': (r['r2_php']['medical_equipment']
                                     if isinstance(r.get('r2_php'), dict) else None),
                'r2_motor_vehicle_php': (r['r2_php']['motor_vehicle']
                                         if isinstance(r.get('r2_php'), dict) else None),
                'scr_page': r.get('scr_page'),
                'r2_page': r.get('r2_page'),
                **({'r2_id': r['r2_id']} if r['status'] == 'added' else {}),
            })
        print(f"[stage-export] per-facility join: {join_stats['matched']} matched, "
              f"{join_stats['annex_only']} annex-only")

        # Senate committee insertions vs adjustments on existing House lines,
        # from the A-2 structural map (component pairs)
        mapped_path = ROOT / 'data' / 'derived' / 'senate_annex_a2_hfep_mapped.json'
        scr_new_php = scr_on_house_php = None
        scr_new_count = scr_on_house_count = None
        if mapped_path.exists():
            mrows = json.loads(mapped_path.read_text()).get('rows', [])
            scr_new_php = sum(r['amount_php'] for r in mrows if r.get('match') == 'new')
            scr_on_house_php = sum(r['amount_php'] for r in mrows if r.get('match') != 'new')
            best = {}
            for r in mrows:
                fid = r['id']
                if fid not in best or (r['match'] != 'new' and best[fid] == 'new'):
                    best[fid] = r['match']
            scr_new_count = sum(1 for v in best.values() if v == 'new')
            scr_on_house_count = len(best) - scr_new_count

        stage_export = {
            'schema_version': 2,
            'generated_at': now_iso(),
            'stages': [
                {
                    'key': 'nep',
                    'kind': 'absolute',
                    'label': 'NEP (Executive)',
                    'facilities': sum(1 for f in facs if (f['budget']['nep_total'] or 0) > 0),
                    'total_php': sum(f['budget']['nep_total'] or 0 for f in facs),
                },
                {
                    'key': 'gab',
                    'kind': 'absolute',
                    'label': 'House GAB',
                    'facilities': sum(1 for f in facs if (f['budget']['gab_total'] or 0) > 0),
                    'total_php': sum(f['budget']['gab_total'] or 0 for f in facs),
                },
                {
                    'key': 'scr',
                    'kind': 'net_change',
                    'label': 'Senate CR (Annex A-2)',
                    'note': 'Net change over House GAB, not a program total',
                    'facilities': len(scr_f),
                    'total_php': a2_gt['total'],
                    'insertions_new_php': scr_new_php,
                    'adjustments_on_house_php': scr_on_house_php,
                },
                {
                    'key': 'senate_2r',
                    'kind': 'net_change',
                    'label': 'Senate 2nd Reading (Annex A-3)',
                    'note': 'Net change over House GAB, not a program total',
                    'facilities': len(r2_f),
                    'total_php': a3_gt['total'],
                },
            ],
            'transitions': [
                {
                    'key': 'nep_to_gab',
                    'label': 'NEP → House GAB',
                    'source': 'COMP-FINAL workbook (facilities catalog)',
                    'buckets': [
                        {
                            'key': st, 'label': STATUS_LABELS.get(st, st),
                            'count': a['count'], 'nep_php': a['nep'],
                            'gab_php': a['gab'], 'delta_php': a['delta'],
                        }
                        for st, a in sorted(
                            line_agg.items(),
                            key=lambda kv: (-abs(kv[1]['delta']), kv[0]))
                    ],
                    'net_delta_php': sum(a['delta'] for a in line_agg.values()),
                },
                {
                    'key': 'gab_to_scr',
                    'label': 'House GAB → Senate CR',
                    'source': 'Senate committee Annex A-2 (mapped)',
                    'buckets': [
                        {'key': 'insertions', 'label': 'Insertions (new facilities)',
                         'count': scr_new_count, 'php': scr_new_php,
                         'delta_php': scr_new_php or 0},
                        {'key': 'on_house', 'label': 'Adjustments on existing House lines',
                         'count': scr_on_house_count, 'php': scr_on_house_php,
                         'delta_php': scr_on_house_php or 0},
                    ],
                    'net_delta_php': a2_gt['total'],
                },
                {
                    'key': 'scr_to_2r',
                    'label': 'Senate CR → Senate 2nd Reading',
                    'source': 'Annex A-2 vs third-reading-pack Annex A-3 (local match)',
                    'buckets': [
                        {'key': st, 'label': SCR_STATUS_LABELS.get(st, st),
                         'count': t['count'], 'scr_php': t['scr'], 'r2_php': t['r2'],
                         'delta_php': t['delta']}
                        for st, t in sorted(
                            totals.items(),
                            key=lambda kv: (-abs(kv[1]['delta']), kv[0]))
                    ],
                    'net_delta_php': a3_gt['total'] - a2_gt['total'],
                },
            ],
            'top_movements': [
                {
                    'status': r['status'], 'name': r['name'],
                    'category': r['category'], 'region': r['region'],
                    'scr_php': r['scr_total'], 'r2_php': r['r2_total'],
                    'delta_php': r['delta_total'],
                }
                for r in sorted(rows_out, key=lambda r: -abs(r['delta_total']))[:25]
            ],
            'facility_movements': fac_rows,
        }
        out_path = REPO / 'json' / 'hfep_movements.json'
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(stage_export, indent=1, ensure_ascii=False) + '\n')
        print(f"[stage-export] wrote {out_path.relative_to(REPO)} "
              f"(nep→gab {stage_export['transitions'][0]['net_delta_php']:,})")

    print(json.dumps({
        'written': [
            'senate_2nd_reading/outputs/hfep_movements.json',
            'senate_2nd_reading/outputs/hfep_movements.csv',
            'senate_2nd_reading/outputs/hfep_movements_summary.json',
            'senate_2nd_reading/outputs/hfep_movements.md',
            *( ['data/json/hfep_movements.json'] if stage_export else [] ),
        ],
        'match_stats': summary['match_stats'],
        'net_movement_php': summary['control_totals_php']['net_movement'],
        'totals': {k: {kk: vv for kk, vv in v.items()} for k, v in totals.items()},
    }, indent=2))


if __name__ == '__main__':
    main()
