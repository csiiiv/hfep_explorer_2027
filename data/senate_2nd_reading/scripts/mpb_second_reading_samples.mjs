#!/usr/bin/env node
/**
 * Reproduce BIP Multi-Purpose Buildings House→Senate second-reading status
 * buckets and top-N amount samples.
 *
 * Source chat: 61bcd4cc-0326-4c40-a0e9-55b5e3eb33ab
 * (user asked for 10 samples per status after an MPB money-vs-title dig)
 *
 * Classification uses the same local pipeline as the DPWH second-reading UI:
 *   web/src/dpwhSecondReading.mjs
 * filtered to program === PAP on Annex A-5 / linked chains.
 *
 * Usage (from repo root):
 *   node senate_2nd_reading/scripts/mpb_second_reading_samples.mjs
 *   node senate_2nd_reading/scripts/mpb_second_reading_samples.mjs --top 10
 */
import { createHash } from 'crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '../..')
const OUT_DIR = join(ROOT, 'senate_2nd_reading/outputs')
const PAP = 'BIP - Multi-Purpose Buildings/ Facilities to support Social Services'

const topN = (() => {
  const i = process.argv.indexOf('--top')
  return i >= 0 ? Number(process.argv[i + 1]) : 10
})()

const { attachDpwhSecondReading, dpwhOperations, classifyHouseSecondReading } = await import(
  pathToFileURL(join(ROOT, 'web/src/dpwhSecondReading.mjs')).href,
)
const reference = JSON.parse(
  readFileSync(join(ROOT, 'web/src/dpwhSecondReadingReference.json'), 'utf8'),
)

const dpwhPath = join(ROOT, 'web/public/data/dpwh.json')
const annexPath = join(ROOT, 'web/public/data/dpwh-senate-second-reading.json')
const dpwhRaw = readFileSync(dpwhPath)
const annexRaw = readFileSync(annexPath)
const dpwh = JSON.parse(dpwhRaw)
const annex = JSON.parse(annexRaw)

const operations = dpwhOperations(annex)
const chains = attachDpwhSecondReading(
  dpwh.chains,
  annex.projects,
  reference.restorations,
  reference,
)

const sha256 = buf => createHash('sha256').update(buf).digest('hex')
const clip = (s, n = 160) => {
  s = (s || '').replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}
const shortMoney = v => {
  if (v == null) return '—'
  if (v >= 1e9) {
    const b = v / 1e9
    return `₱${b % 1 === 0 ? b.toFixed(1) : b}B`
  }
  if (v >= 1e6) {
    const m = v / 1e6
    return `₱${Number.isInteger(m) ? m : m}M`
  }
  return `₱${Number(v).toLocaleString('en-PH')}`
}

function ofStatus(key) {
  return chains.filter(c => {
    if ((c.secondReading?.program ?? c.senate?.program) !== PAP) return false
    return classifyHouseSecondReading(c, operations) === key
  })
}

function sampleRow(c, key) {
  const r = c.secondReading
  return {
    status: key,
    annex_id: r?.id ?? null,
    annex_page: r?.pdf_page ?? null,
    house_php: r?.gab_php ?? c.house?.amount_php ?? 0,
    senate_php: r?.sv_php ?? 0,
    house_title: r?.hb_title || c.house?.title || null,
    senate_title: r?.senate_title || null,
    nep_php: c.nep?.amount_php ?? null,
    nep_page: c.nep?.pdf_page ?? null,
    nep_title: c.nep?.title ?? null,
    nep_id: c.nep?.id ?? null,
    chain_id: c.id,
    reference_id: r?.referenceId ?? null,
  }
}

function summarize(rows, amountOf) {
  return {
    count: rows.length,
    amount_php: rows.reduce((s, c) => s + (amountOf(c) || 0), 0),
  }
}

const statusKeys = ['renamed', 'cut', 'added', 'restored', 'raised', 'reduced', 'unchanged']
const buckets = Object.fromEntries(statusKeys.map(key => [key, ofStatus(key)]))

const sorts = {
  renamed: (a, b) => b.secondReading.sv_php - a.secondReading.sv_php,
  cut: (a, b) => (b.secondReading?.gab_php || 0) - (a.secondReading?.gab_php || 0),
  added: (a, b) => b.secondReading.sv_php - a.secondReading.sv_php,
  restored: (a, b) => b.secondReading.sv_php - a.secondReading.sv_php,
  raised: (a, b) => b.secondReading.sv_php - a.secondReading.sv_php,
  reduced: (a, b) => (b.secondReading?.gab_php || 0) - (a.secondReading?.gab_php || 0),
  unchanged: (a, b) => b.secondReading.sv_php - a.secondReading.sv_php,
}

const amountOf = {
  renamed: c => c.secondReading.sv_php,
  cut: c => c.secondReading?.gab_php || 0,
  added: c => c.secondReading.sv_php,
  restored: c => c.secondReading.sv_php,
  raised: c => c.secondReading.sv_php,
  reduced: c => c.secondReading?.gab_php || 0,
  unchanged: c => c.secondReading.sv_php,
}

const heading = annex.headings.find(h => h.name === PAP)
const summary = {
  pap: PAP,
  built_at: new Date().toISOString(),
  source_chat: '61bcd4cc-0326-4c40-a0e9-55b5e3eb33ab',
  method:
    'Local Annex A-5 + House/NEP chains classified by web/src/dpwhSecondReading.mjs; '
    + 'filter program === PAP; top-N by amount per status',
  inputs: {
    dpwh_json: 'web/public/data/dpwh.json',
    dpwh_json_sha256: sha256(dpwhRaw),
    annex_a5: 'web/public/data/dpwh-senate-second-reading.json',
    annex_a5_sha256: sha256(annexRaw),
    annex_a5_pdf: 'senate_2nd_reading/Annex A-5. Details of DPWH\'s Programs and Projects.pdf',
    reference: 'web/src/dpwhSecondReadingReference.json',
    reference_restorations: reference.restorations.length,
    bettergov_summary: 'https://budget-assets.bettergov.ph/senate/2027/r2/dpwh/summary.json',
    bettergov_projects: 'https://budget-assets.bettergov.ph/senate/2027/compare/dpwh/projects.parquet',
    bettergov_projects_sha256: reference.projectsSha256,
    bettergov_built_at: reference.builtAt,
  },
  printed_pap: heading && {
    annex_page: heading.pdf_page,
    house_php: heading.gab_php,
    senate_php: heading.sv_php,
    inc_php: heading.inc_php,
    dec_php: heading.dec_php,
    net_php: heading.net_php,
  },
  status: Object.fromEntries(
    statusKeys.map(key => [key, summarize(buckets[key], amountOf[key])]),
  ),
}

const sampleKeys = ['renamed', 'cut', 'added', 'restored']
const samples = Object.fromEntries(
  sampleKeys.map(key => [
    key,
    [...buckets[key]].sort(sorts[key]).slice(0, topN).map(c => sampleRow(c, key)),
  ]),
)
const allRows = Object.fromEntries(
  sampleKeys.map(key => [
    key,
    [...buckets[key]].sort(sorts[key]).map(c => sampleRow(c, key)),
  ]),
)

const labels = {
  renamed: `Renamed — same ₱, title edit (${summary.status.renamed.count})`,
  cut: `Cut — House → ₱0 (${summary.status.cut.count})`,
  added: `New Senate project (${summary.status.added.count})`,
  restored: `Restored from NEP (${summary.status.restored.count})`,
}

const md = [
  '# BIP Multi-Purpose Buildings — top samples by status',
  '',
  `PAP: \`${PAP}\``,
  '',
  'Largest by amount in each House→Senate second-reading bucket (local classifier).',
  '',
]
for (const key of sampleKeys) {
  md.push(`## ${labels[key]}`, '')
  samples[key].forEach((r, i) => {
    if (key === 'cut') {
      md.push(`${i + 1}. **${shortMoney(r.house_php)}** p.${r.annex_page} — ${clip(r.house_title, 100)}`)
    } else if (key === 'restored') {
      md.push(
        `${i + 1}. **${shortMoney(r.senate_php)}** (NEP ${shortMoney(r.nep_php)}) p.${r.annex_page} — ${clip(r.senate_title || r.house_title, 100)}`,
      )
    } else {
      md.push(
        `${i + 1}. **${shortMoney(r.senate_php)}** p.${r.annex_page} — ${clip(r.senate_title || r.house_title, 100)}`,
      )
    }
  })
  md.push('')
}

function toCsv(rows) {
  const cols = [
    'status', 'annex_page', 'house_php', 'senate_php', 'nep_php', 'nep_page',
    'house_title', 'senate_title', 'nep_title', 'annex_id', 'chain_id', 'reference_id',
  ]
  const esc = v => {
    if (v == null) return ''
    const s = String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n') + '\n'
}

mkdirSync(OUT_DIR, { recursive: true })
writeFileSync(join(OUT_DIR, 'mpb_status_summary.json'), JSON.stringify(summary, null, 2))
writeFileSync(join(OUT_DIR, 'mpb_top10_samples.json'), JSON.stringify({ pap: PAP, top: topN, samples }, null, 2))
writeFileSync(join(OUT_DIR, 'mpb_top10_samples.md'), md.join('\n'))
writeFileSync(join(OUT_DIR, 'mpb_status_rows.json'), JSON.stringify({
  pap: PAP,
  counts: Object.fromEntries(Object.entries(allRows).map(([k, v]) => [k, v.length])),
  rows: allRows,
}))
writeFileSync(
  join(OUT_DIR, 'mpb_top10_samples.csv'),
  toCsv(sampleKeys.flatMap(key => samples[key])),
)

console.log(JSON.stringify({
  written: [
    'senate_2nd_reading/outputs/mpb_status_summary.json',
    'senate_2nd_reading/outputs/mpb_top10_samples.json',
    'senate_2nd_reading/outputs/mpb_top10_samples.md',
    'senate_2nd_reading/outputs/mpb_top10_samples.csv',
    'senate_2nd_reading/outputs/mpb_status_rows.json',
  ],
  status: summary.status,
  printed_pap: summary.printed_pap,
}, null, 2))
