#!/usr/bin/env python3
"""Collate Senate 2nd-reading HFEP *insertions*.

Definition (as requested for the web app): a Senate insertion is a Senate
2nd Reading (Annex A-3) record that is **not found in NEP, House GAB
(HREP-GAB), or Senate CR (Annex A-2)** — a line that exists only at Senate
second reading.

Universe: the `added` movement rows from hfep_movements.json — the 2R annex
rows the collate_hfep_movements.py cascade could not pair with any SCR row.
Each added row is then tested for NEP / GAB / SCR presence:

  1. movements `facility_code` join → catalog budget columns
     (nep_total > 0, gab_total > 0, senate_total != 0)
  2. name + region + facility-kind match against the facilities catalog
     (tiers: exact key, token-set, full-key containment, token-subset,
     similarity), each requiring distinctive-word evidence so generic
     "…District Hospital" keys never match across different towns
  3. raw NEP / HREP-GAB / senate CSV fallback (same tiers)

Rows present in no stage are Senate insertions; the rest are 2R changes on
lines that already exist in an earlier stage (reported with stage badges and
match tiers so reviewers can audit every fuzzy decision).

Outputs land in senate_2nd_reading/outputs/ plus a compact web copy at
data/json/senate_insertions.json served by GET /api/senate-insertions.
"""
from __future__ import annotations

import csv
import json
import re
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]      # data/senate_2nd_reading
DATA = HERE.parents[0]                          # data/
OUT = HERE / 'outputs'

CATALOG = DATA / 'json' / 'facilities_catalog.json'
MOVEMENTS = DATA / 'json' / 'hfep_movements.json'
A3 = HERE / 'data' / 'derived' / 'senate_annex_a3_2r_hfep.json'
NEP_CSV = DATA / 'csv' / 'nep.csv'
GAB_CSV = DATA / 'csv' / 'hrep_gab.csv'
SENATE_CSV = DATA / 'csv' / 'senate.csv'
WEB_JSON = DATA / 'json' / 'senate_insertions.json'

SIM_THRESHOLD = 85.0   # distinct-word similarity (%) for the fuzzy tier

# Facility-kind abbreviations printed by the annexes (short) vs the catalog
ABBREV = {
    r"\bBHS\b": "Barangay Health Station",
    r"\bRHU\b": "Rural Health Unit",
    r"\bSHC\b": "Super Health Center",
    r"\bPCF\b": "Primary Care Facility",
}
# Typos and variant spellings seen between the annexes and the workbook
SPELLFIX = {
    "camariens": "camarines",
    "buevavista": "buenavista",
    "pagasinan": "pangasinan",
    "munIcipal": "municipal",
}
REGION_ALIASES = {
    'national capital region': 'NCR',
    'cordillera administrative region (car)': 'CAR',
    'cordillera administrative region': 'CAR',
    'negros island region': 'NIR',
    'negres island region': 'NIR',
    'bangsamoro autonomous region in muslim mindanao': 'BARMM',
}

# Generic facility words dropped before token/similarity comparison.
# City / ng / de / del are dropped too: annex names embed geography that the
# region+province columns already carry ("Cebu City …", "Ospital ng …").
GENERIC = re.compile(
    r"\b(district|provincial|general|memorial|medical|center|centre|hospital|community|municipal|city|"
    r"health|unit|rural|super|barangay|station|primary|care|facility|polyclinic|infirmary|and|of|the|"
    r"ng|de|del|regional)\b", re.I)


def now_iso() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def name_key(s: str) -> str:
    """Normalized join key: expand abbreviations, fix spellings, expand
    Sta./Sto. to Santa/Santo, strip punctuation."""
    s = s or ''
    for short, full in ABBREV.items():
        s = re.sub(short, full, s)
    s = s.lower()
    for bad, good in SPELLFIX.items():
        s = s.replace(bad, good)
    s = re.sub(r'\bsta\.?\s', 'santa ', s)
    s = re.sub(r'\bsto\.?\s', 'santo ', s)
    s = re.sub(r'[^a-z0-9]', '', s)
    return s.rstrip(')')


def strip_province(nk: str, province: str | None) -> str:
    """Remove the row's own province token from a normalized name
    ("Dauis, Bohol Super Health Center" -> "Dauis Super Health Center")."""
    if not province:
        return nk
    pn = name_key(province)
    if pn and len(pn) >= 4 and pn in nk:
        return nk.replace(pn, '')
    return nk


def distinct(s: str) -> str:
    return re.sub(r"\s+", " ", GENERIC.sub(" ", re.sub(r"[^\w\s]", " ", s or ""))).strip().lower()


def tokens(s: str) -> set[str]:
    return set(distinct(s).split()) - {'1', '2', '3'}  # "Poblacion 1" numbering noise


def sim(a: str, b: str) -> float:
    return SequenceMatcher(None, a or '', b or '').ratio() * 100


def region_key(s: str) -> str:
    s = (s or '').lower().strip()
    s = re.sub(r'^[a-r]\.\s*', '', s)          # strip catalog "h. " prefixes
    s = REGION_ALIASES.get(s, s)
    m = re.match(r'region\s+([ivx]+)\s*-?\s*([ab]?)$', s)
    if m:
        return 'Region ' + m.group(1).upper() + (m.group(2).upper() if m.group(2) else '')
    return s.title() if s else s


def pkind(s: str) -> str:
    """Program-level facility kind. Primary-care program lines (SHC/BPHC/BHS/
    RHU/PCF) must match their own kind — a Super Health Center is a different
    project line from a Bagong Pilipinas Health Center for the same town."""
    n = re.sub(r'[^a-z0-9]', '', (s or '').lower())
    for token, kind in (
        ('motorvehicle', 'vehicle'),
        ('superhealthcenter', 'shc'),
        ('bagongpilipinashealthcenter', 'bphc'),
        ('barangayhealthstation', 'bhs'),
        ('barangayhealthcenter', 'bhc'),
        ('ruralhealthunit', 'rhu'),
        ('municipalhealthunit', 'rhu'),
        ('primarycarefacility', 'pcf'),
        ('polyclinic', 'pcf'),
        ('primarycare', 'pcf'),
    ):
        if token in n:
            return kind
    if 'ospital' in n:                       # hospital + Tagalog "ospital"
        return 'hospital'
    if 'medicalcenter' in n or 'medhub' in n or 'sanitarium' in n:
        return 'hospital'
    return 'other'


def cat_num(s: str) -> str:
    m = re.match(r'^(\d+)\.', s or '')
    return m.group(1) if m else '?'


# ---------------------------------------------------------------------------
# Catalog index
# ---------------------------------------------------------------------------

class Candidate:
    __slots__ = ('facility_code', 'name', 'category', 'region', 'province',
                 'rk', 'kind', 'keys', 'toks', 'distinct', 'nep', 'gab', 'sen')

    def __init__(self, fac: dict):
        self.facility_code = fac['facility_code']
        self.name = fac['facility']
        self.category = fac.get('category') or ''
        self.region = fac.get('region') or ''
        self.province = fac.get('province') or ''
        self.rk = region_key(self.region)
        self.kind = pkind(self.name)
        nk = name_key(self.name)
        keys = {nk}
        stripped = strip_province(nk, self.province)
        if stripped != nk:
            keys.add(stripped)
        self.keys = keys
        self.toks = tokens(self.name)
        self.distinct = distinct(self.name)
        b = fac['budget']
        self.nep = float(b.get('nep_total') or 0)
        self.gab = float(b.get('gab_total') or 0)
        self.sen = float(b.get('senate_total') or 0)

    def presence(self) -> list[str]:
        pin = []
        if self.nep > 0:
            pin.append('nep')
        if self.gab > 0:
            pin.append('gab')
        if self.sen != 0:
            pin.append('scr')
        return pin


def geo_tokens(province: str | None, region: str | None) -> set[str]:
    """Province + region tokens, so a match resting purely on place names
    ("Camarines Norte …" vs "Camarines Norte …") is not treated as evidence
    that two differently-named facilities are the same line."""
    out = set()
    for s in (province, region):
        for t in tokens(s or ''):
            out.add(t)
    return out


def pick_best(hits: list[Candidate], cat: str | None) -> Candidate:
    """Deterministic candidate choice: same top-level category first, then
    facility_code order."""
    if not hits:
        return None
    want = cat_num(cat or '')
    same = [h for h in hits if cat_num(h.category) == want]
    pool = same or hits
    return sorted(pool, key=lambda h: h.facility_code)[0]


def match_candidate(name: str, region: str, province: str | None,
                    cat: str | None, index: list[Candidate]):
    """Tiered annex-row -> catalog-facility match. All tiers require the same
    region key and the same program kind, and (except for exact full-key
    equality) distinctive-word evidence beyond place names. Returns
    (candidate, tier) or None."""
    rk = region_key(region)
    if not rk:
        return None
    kind = pkind(name)
    nk = name_key(name)
    keys = {nk}
    stripped = strip_province(nk, province)
    if stripped != nk:
        keys.add(stripped)
    toks = tokens(name)
    geo = geo_tokens(province, region)
    d1 = distinct(name)
    cands = [c for c in index if c.rk == rk and c.kind == kind]
    if not cands:
        return None

    # T1: exact normalized name (full or province-stripped)
    hits = [c for c in cands if keys & c.keys]
    if hits:
        return pick_best(hits, cat), 'exact'

    # Matches below need at least one distinctive (non-place) annex token.
    core = toks - geo
    if not core:
        return None

    # T2: identical distinctive-token sets ("Northwestern Cagayan …" both
    # sides; rejected when only place tokens remain, e.g. two different
    # "Camarines Norte" facilities)
    hits = [c for c in cands if toks and toks == c.toks]
    if hits:
        return pick_best(hits, cat), 'tokens'

    # T3: full normalized-name containment ("Central Office" in
    # "DOH Central Office"). Never uses province-stripped keys: stripping
    # can degrade "Romblon District Hospital" to the generic
    # "districthospital", which would then match any "… District Hospital".
    for c in cands:
        full = name_key(c.name)
        if (len(nk) >= 6 and nk in full) or (len(full) >= 6 and full in nk):
            return c, 'containment'

    # T4: distinctive-token subset, annex side carrying >= 2 tokens
    # ("Santa Rosa ..." ⊂ "Sta. Rosa City ...")
    hits = [c for c in cands if len(toks) >= 2 and toks < c.toks]
    if hits:
        return pick_best(hits, cat), 'subset'

    # T5: distinctive-word similarity >= threshold
    best = None
    for c in cands:
        if not d1 or not c.distinct:
            continue
        s = sim(d1, c.distinct)
        if s >= SIM_THRESHOLD and (best is None or s > best[0]):
            best = (s, c)
    if best:
        return best[1], 'similar'
    return None


def load_csv_rows(path: Path) -> list[dict]:
    with path.open(encoding='utf-8') as fh:
        return list(csv.DictReader(fh))


def match_raw_csv(name: str, region: str, province: str | None,
                  rows: list[dict]) -> tuple[dict, str] | None:
    """Last-resort presence check against a raw stage CSV
    (nep.csv / hrep_gab.csv / senate.csv). Returns (row, tier) or None."""
    rk = region_key(region)
    kind = pkind(name)
    nk = name_key(name)
    toks = tokens(name)
    geo = geo_tokens(province, region)
    core = toks - geo
    for r in rows:
        if region_key(r.get('region') or '') != rk:
            continue
        rn = r.get('facility') or ''
        if pkind(rn) != kind:
            continue
        rnk = name_key(rn)
        if nk == rnk:
            return r, 'exact'
        if not core:
            continue
        if toks and toks == tokens(rn):
            return r, 'tokens'
        if len(nk) >= 6 and (nk in rnk or rnk in nk):
            return r, 'containment'
    return None


def main() -> None:
    mov = json.loads(MOVEMENTS.read_text())
    cat = json.loads(CATALOG.read_text())
    a3 = json.loads(A3.read_text())

    added = [r for r in mov['facility_movements'] if r.get('status') == 'added']
    fac_by_code = {f['facility_code']: f for f in cat['facilities']}
    index = [Candidate(f) for f in cat['facilities']]

    # A-3 annex rows for ids / subcategories / provinces
    a3_idx: dict[tuple, dict] = {}
    for row in a3['rows']:
        if row.get('kind') != 'facility':
            continue
        a3_idx.setdefault((row['name'], row.get('category'), row.get('total')), row)

    nep_rows = load_csv_rows(NEP_CSV)
    gab_rows = load_csv_rows(GAB_CSV)
    sen_rows = load_csv_rows(SENATE_CSV)

    insertions = []
    on_existing = []
    for r in sorted(added, key=lambda x: -abs(x.get('r2_php') or 0)):
        name = r['annex_name']
        region = r.get('region') or ''
        category = r.get('category')
        a3row = a3_idx.get((name, category, r.get('r2_php')))
        province = r.get('province')
        subcategory = None
        r2_id = None
        if a3row:
            path = a3row.get('path') or []
            province = province or (path[3] if len(path) > 3 else None)
            subcategory = a3row.get('subcategory')
            r2_id = a3row.get('id')

        base = {
            'annex_name': name,
            'category': category,
            'subcategory': subcategory,
            'region': region,
            'province': province,
            'kind': pkind(name),
            'infra_php': r.get('r2_infra_php') or 0,
            'equipment_php': r.get('r2_equipment_php') or 0,
            'motor_vehicle_php': r.get('r2_motor_vehicle_php') or 0,
            'total_php': r.get('r2_php') or 0,
            'r2_page': r.get('r2_page'),
            'r2_id': r2_id,
        }

        cand = None
        tier = None
        raw_stage = None
        if r.get('facility_code'):
            fac = fac_by_code.get(r['facility_code'])
            if fac:
                cand = Candidate(fac)
                tier = 'catalog_join'
        if cand is None:
            m = match_candidate(name, region, province, category, index)
            if m:
                cand, tier = m
        if cand is None:
            for stage, rows in (('nep', nep_rows), ('gab', gab_rows), ('scr', sen_rows)):
                hit = match_raw_csv(name, region, province, rows)
                if hit:
                    raw_stage, raw_row = stage, hit[0]
                    tier = f'{stage}_csv'
                    break

        if cand is not None:
            pin = cand.presence()
            if not pin:
                # matched a facility present in no stage — treat as insertion
                insertions.append({**base, 'match_tier': tier, 'fuzzy': True,
                                   'note': f'matched {cand.name} ({cand.facility_code}) but no earlier-stage amount'})
                continue
            on_existing.append({
                **base,
                'facility_code': cand.facility_code,
                'catalog_name': cand.name,
                'catalog_region': cand.region,
                'catalog_province': cand.province,
                'present_in': pin,
                'match_tier': tier,
                'fuzzy': tier in ('containment', 'subset', 'similar'),
                'nep_total': cand.nep,
                'gab_total': cand.gab,
                'senate_total': cand.sen,
            })
        elif raw_stage is not None:
            on_existing.append({
                **base,
                'facility_code': None,
                'catalog_name': raw_row.get('facility'),
                'present_in': [raw_stage],
                'match_tier': tier,
                'fuzzy': True,
                'note': f'matched raw {raw_stage} row: {raw_row.get("facility")}',
            })
        else:
            insertions.append({**base, 'match_tier': None, 'fuzzy': False})

    # --- summaries --------------------------------------------------------
    def bucket_stats(rows):
        return {
            'count': len(rows),
            'total_php': sum(r['total_php'] for r in rows),
            'infra_php': sum(r['infra_php'] for r in rows),
            'equipment_php': sum(r['equipment_php'] for r in rows),
            'motor_vehicle_php': sum(r['motor_vehicle_php'] for r in rows),
        }

    def by_dim(rows, dim):
        agg = defaultdict(lambda: {'count': 0, 'total_php': 0})
        for r in rows:
            agg[r.get(dim) or '(none)']['count'] += 1
            agg[r.get(dim) or '(none)']['total_php'] += r['total_php']
        return sorted(({'key': k, **v} for k, v in agg.items()),
                      key=lambda x: -x['total_php'])

    presence_agg = Counter('+'.join(r['present_in']) for r in on_existing)

    doc = {
        'schema_version': 1,
        'generated_at': now_iso(),
        'definition': (
            'Senate insertions: Senate 2nd Reading (Annex A-3) records with no '
            'counterpart in the NEP, the House GAB, or the Senate Committee '
            'Report (Annex A-2) — lines that exist only at Senate second '
            'reading. Presence is tested facility-by-facility via the '
            'movements join, a tiered name+region+kind match against the '
            'facilities catalog, and a raw NEP/HREP-GAB/senate CSV fallback.'
        ),
        'sources': {
            'senate_2r_annex_a3': str(A3),
            'movements': str(MOVEMENTS),
            'facilities_catalog': str(CATALOG),
            'nep_csv': str(NEP_CSV),
            'hrep_gab_csv': str(GAB_CSV),
            'senate_csv': str(SENATE_CSV),
        },
        'summary': {
            'added_at_2r': {
                'count': len(added),
                'total_php': sum(r.get('r2_php') or 0 for r in added),
            },
            'insertions': {
                **bucket_stats(insertions),
                'by_category': by_dim(insertions, 'category'),
                'by_region': by_dim(insertions, 'region'),
                'top': [
                    {'name': r['annex_name'], 'region': r['region'],
                     'total_php': r['total_php'], 'r2_page': r['r2_page']}
                    for r in insertions[:10]
                ],
            },
            'on_existing_lines': {
                **bucket_stats(on_existing),
                'by_presence': dict(presence_agg),
            },
        },
        'insertions': insertions,
        'on_existing_lines': on_existing,
    }

    # control: insertions + on-existing must reconcile with the added rows
    ctrl = (doc['summary']['insertions']['total_php']
            + doc['summary']['on_existing_lines']['total_php'])
    target = doc['summary']['added_at_2r']['total_php']
    assert abs(ctrl - target) < 1, f'control totals diverge: {ctrl} vs {target}'

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'senate_insertions_2r.json').write_text(
        json.dumps(doc, indent=2, ensure_ascii=False) + '\n')
    WEB_JSON.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + '\n')

    # CSV
    csv_path = OUT / 'senate_insertions_2r.csv'
    with csv_path.open('w', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh)
        w.writerow([
            'bucket', 'annex_name', 'category', 'subcategory', 'region', 'province',
            'kind', 'infra_php', 'equipment_php', 'motor_vehicle_php', 'total_php',
            'r2_page', 'facility_code', 'catalog_name', 'present_in', 'match_tier',
            'fuzzy', 'nep_total', 'gab_total', 'senate_total', 'note',
        ])
        for bucket, rows in (('insertion', insertions), ('on_existing', on_existing)):
            for r in rows:
                w.writerow([
                    bucket, r['annex_name'], r['category'] or '', r['subcategory'] or '',
                    r['region'] or '', r['province'] or '', r['kind'],
                    r['infra_php'], r['equipment_php'], r['motor_vehicle_php'],
                    r['total_php'], r['r2_page'] or '',
                    r.get('facility_code') or '', r.get('catalog_name') or '',
                    '+'.join(r.get('present_in') or []), r.get('match_tier') or '',
                    'yes' if r.get('fuzzy') else '',
                    r.get('nep_total', ''), r.get('gab_total', ''), r.get('senate_total', ''),
                    r.get('note', ''),
                ])

    # Markdown report
    md = []
    md.append('# Senate 2nd Reading insertions — DOH HFEP\n')
    md.append('A Senate insertion is a Senate 2nd Reading (Annex A-3) record with **no '
              'counterpart in NEP, House GAB, or Senate CR (Annex A-2)** — a line that '
              'exists only at second reading.\n')
    ins = doc['summary']['insertions']
    oel = doc['summary']['on_existing_lines']
    md.append('## Headline\n')
    md.append(f'- Added at 2R (no SCR counterpart): **{len(added)} rows · ₱{target/1e9:.2f}B**')
    md.append(f'- **Senate insertions (2R-only): {ins["count"]} · ₱{ins["total_php"]/1e9:.2f}B**')
    md.append(f'- 2R additions on lines from earlier stages: **{oel["count"]} · ₱{oel["total_php"]/1e9:.2f}B**\n')
    md.append('## Insertions (only in Senate 2R)\n')
    md.append('| # | Facility (Annex A-3) | Region | Category | 2R ₱ | p. |')
    md.append('|---:|---|---|---|---:|---:|')
    for i, r in enumerate(insertions, 1):
        md.append(f"| {i} | {r['annex_name']} | {r['region'] or ''} | "
                  f"{(r['category'] or '').split('. ', 1)[-1]} | {r['total_php']:,.0f} | {r['r2_page'] or ''} |")
    md.append('\n## Added at 2R on lines present in earlier stages\n')
    md.append('| Facility (Annex A-3) | Present in | Matched catalog facility | Tier | 2R ₱ |')
    md.append('|---|---|---|---|---:|')
    for r in on_existing:
        fac_ref = ''
        if r.get('facility_code'):
            fac_ref = f" ({r['facility_code']})"
        md.append(f"| {r['annex_name']} | {'+'.join(r['present_in'])} | "
                  f"{r.get('catalog_name') or '—'}{fac_ref} | "
                  f"{r['match_tier']}{' (fuzzy)' if r.get('fuzzy') else ''} | {r['total_php']:,.0f} |")
    (OUT / 'senate_insertions_2r.md').write_text('\n'.join(md) + '\n')

    print(f'[insertions] insertions: {ins["count"]} rows · ₱{ins["total_php"]:,.0f}')
    print(f'[insertions] on existing lines: {oel["count"]} rows · ₱{oel["total_php"]:,.0f}')
    print(f'[insertions] control: ₱{ctrl:,.0f} == added-at-2R ₱{target:,.0f} ✓')
    print(f'[insertions] wrote {OUT / "senate_insertions_2r.json"}')
    print(f'[insertions] wrote {WEB_JSON}')


if __name__ == '__main__':
    main()
