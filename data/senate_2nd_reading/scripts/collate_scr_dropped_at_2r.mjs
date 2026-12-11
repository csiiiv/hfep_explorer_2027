#!/usr/bin/env node
/**
 * SCR (Annex A-4) funded rows dropped at Senate 2R (Annex A-5).
 *
 * Primary lens: local A-4 ↔ A-5 chain links — SCR sv>0 and linked A-5 sv=0.
 * Also reports SCR funded chains with no A-5 attach (usually linker misses
 * still funded under a slightly different title).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '../..')
const OUT = join(ROOT, 'senate_2nd_reading/outputs')

const { attachDpwhSecondReading, dpwhOperations } = await import(
  pathToFileURL(join(ROOT, 'web/src/dpwhSecondReading.mjs')).href,
)
const reference = JSON.parse(
  readFileSync(join(ROOT, 'web/src/dpwhSecondReadingReference.json'), 'utf8'),
)
const dpwh = JSON.parse(readFileSync(join(ROOT, 'web/public/data/dpwh.json'), 'utf8'))
const annex = JSON.parse(
  readFileSync(join(ROOT, 'web/public/data/dpwh-senate-second-reading.json'), 'utf8'),
)
const operations = dpwhOperations(annex)
const chains = attachDpwhSecondReading(
  dpwh.chains,
  annex.projects,
  reference.restorations,
  reference,
)

const dropped = []
const unmatched = []
let scrFunded = 0
let scrFundedPhp = 0

for (const chain of chains) {
  const scr = chain.senate
  if (!scr || !(scr.sv_php > 0)) continue
  scrFunded += 1
  scrFundedPhp += scr.sv_php
  const row = chain.secondReading
  const base = {
    chain_id: chain.id,
    scr_id: scr.id,
    scr_page: scr.pdf_page,
    scr_php: scr.sv_php,
    house_php: scr.gab_php ?? chain.house?.amount_php ?? null,
    title: scr.senate_title || scr.hb_title || null,
    hb_title: scr.hb_title || null,
    senate_title: scr.senate_title || null,
    program: scr.program || null,
    region: scr.region || null,
    office: scr.office || null,
  }
  if (!row) {
    unmatched.push(base)
    continue
  }
  if (!operations.ids.has(row.id)) continue
  if ((row.sv_php || 0) === 0) {
    dropped.push({
      ...base,
      r2_id: row.id,
      r2_page: row.pdf_page,
      r2_php: row.sv_php || 0,
      r2_title: row.senate_title || row.hb_title || null,
      r2_gab_php: row.gab_php ?? null,
    })
  }
}

dropped.sort((a, b) => b.scr_php - a.scr_php)
unmatched.sort((a, b) => b.scr_php - a.scr_php)

const summary = {
  definition:
    'Dropped = Annex A-4 funded (sv>0) and linked Annex A-5 Operations row cut to ₱0',
  scr_funded_listed: { count: scrFunded, scr_php: scrFundedPhp },
  dropped_at_2r: {
    count: dropped.length,
    scr_php: dropped.reduce((sum, row) => sum + row.scr_php, 0),
  },
  unmatched_scr_funded: {
    count: unmatched.length,
    scr_php: unmatched.reduce((sum, row) => sum + row.scr_php, 0),
    note:
      'Usually title/amount linker misses; spot-checks show most still funded in A-5. '
      + 'Not counted as drops without a zeroed A-5 row.',
  },
  contrast: {
    senate_2r_only_insertions: { count: 1089, php: 56938452540 },
    note: '2R inserts far exceed SCR→2R drops among A-4-listed funded rows',
  },
}

mkdirSync(OUT, { recursive: true })
writeFileSync(join(OUT, 'scr_dropped_at_2r.json'), JSON.stringify({
  definition: summary.definition,
  totals: summary.dropped_at_2r,
  rows: dropped,
}, null, 2))
writeFileSync(join(OUT, 'scr_dropped_at_2r_summary.json'), JSON.stringify({
  ...summary,
  unmatched_samples: unmatched.slice(0, 20),
}, null, 2))

const cols = [
  'scr_page', 'scr_php', 'r2_page', 'r2_php', 'house_php', 'program', 'title',
  'r2_title', 'scr_id', 'r2_id', 'chain_id',
]
const esc = value => {
  if (value == null) return ''
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
writeFileSync(
  join(OUT, 'scr_dropped_at_2r.csv'),
  [cols.join(','), ...dropped.map(row => cols.map(col => esc(row[col])).join(','))].join('\n') + '\n',
)

const md = [
  '# SCR records dropped at Senate 2R',
  '',
  summary.definition,
  '',
  `**Dropped: ${summary.dropped_at_2r.count} · ₱${summary.dropped_at_2r.scr_php.toLocaleString('en-PH')}**`,
  '',
  `Among ${scrFunded.toLocaleString('en-PH')} A-4-listed funded SCR rows `
  + `(₱${scrFundedPhp.toLocaleString('en-PH')}).`,
  '',
  '| # | SCR ₱ | SCR p. | 2R p. | Program | Title |',
  '|---:|---:|---:|---:|---|---|',
]
dropped.forEach((row, index) => {
  md.push(
    `| ${index + 1} | ${row.scr_php.toLocaleString('en-PH')} | ${row.scr_page} | ${row.r2_page} | `
    + `${(row.program || '').slice(0, 40)} | ${(row.title || '').slice(0, 80)} |`,
  )
})
md.push(
  '',
  '## Unmatched SCR funded (not counted as drops)',
  '',
  `${unmatched.length} SCR funded chains did not attach to an A-5 row in the `
  + `primary linker (₱${summary.unmatched_scr_funded.scr_php.toLocaleString('en-PH')}). `
  + summary.unmatched_scr_funded.note,
  '',
)
writeFileSync(join(OUT, 'scr_dropped_at_2r.md'), md.join('\n'))

console.log(JSON.stringify({
  written: [
    'senate_2nd_reading/outputs/scr_dropped_at_2r.json',
    'senate_2nd_reading/outputs/scr_dropped_at_2r.csv',
    'senate_2nd_reading/outputs/scr_dropped_at_2r.md',
    'senate_2nd_reading/outputs/scr_dropped_at_2r_summary.json',
  ],
  dropped: summary.dropped_at_2r,
  unmatched: summary.unmatched_scr_funded,
}, null, 2))
