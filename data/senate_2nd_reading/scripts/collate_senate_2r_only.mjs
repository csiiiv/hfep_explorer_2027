#!/usr/bin/env node
/**
 * Collate Senate 2R-only records: Annex A-5 Operations rows with blank/zero
 * House amount and positive Senate amount (status added or restored).
 *
 * Usage (repo root):
 *   node senate_2nd_reading/scripts/collate_senate_2r_only.mjs
 */
import { createHash } from 'crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '../..')
const OUT_DIR = join(ROOT, 'senate_2nd_reading/outputs')

const { attachDpwhSecondReading, dpwhOperations, classifyHouseSecondReading } = await import(
  pathToFileURL(join(ROOT, 'web/src/dpwhSecondReading.mjs')).href,
)
const reference = JSON.parse(
  readFileSync(join(ROOT, 'web/src/dpwhSecondReadingReference.json'), 'utf8'),
)

const dpwhRaw = readFileSync(join(ROOT, 'web/public/data/dpwh.json'))
const annexRaw = readFileSync(join(ROOT, 'web/public/data/dpwh-senate-second-reading.json'))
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

const rows = []
for (const chain of chains) {
  const status = classifyHouseSecondReading(chain, operations)
  if (status !== 'added' && status !== 'restored') continue
  const r = chain.secondReading
  rows.push({
    status,
    annex_id: r.id,
    annex_page: r.pdf_page,
    senate_php: r.sv_php ?? 0,
    house_php: r.gab_php ?? 0,
    title: r.senate_title || r.hb_title || null,
    hb_title: r.hb_title || null,
    senate_title: r.senate_title || null,
    program: r.program || null,
    region: r.region || chain.house?.region || chain.nep?.region || null,
    office: r.office || null,
    nep_id: chain.nep?.id || null,
    nep_page: chain.nep?.pdf_page ?? null,
    nep_php: chain.nep?.amount_php ?? null,
    nep_title: chain.nep?.title || null,
    chain_id: chain.id,
    reference_id: r.referenceId || null,
    scr_linked: Boolean(chain.senate && chain.senate.sv_php != null),
    scr_id: chain.senate?.id || null,
    scr_php: chain.senate?.sv_php ?? null,
  })
}

rows.sort((a, b) =>
  b.senate_php - a.senate_php
  || a.annex_page - b.annex_page
  || (a.title || '').localeCompare(b.title || ''))

const byStatus = Object.fromEntries(['added', 'restored'].map(status => {
  const subset = rows.filter(r => r.status === status)
  return [status, {
    count: subset.length,
    senate_php: subset.reduce((sum, r) => sum + r.senate_php, 0),
  }]
}))

const byProgram = {}
for (const row of rows) {
  const program = row.program || '(blank)'
  const bucket = byProgram[program] || (byProgram[program] = {
    count: 0, senate_php: 0, added: 0, restored: 0,
  })
  bucket.count += 1
  bucket.senate_php += row.senate_php
  bucket[row.status] += 1
}
const programRollup = Object.entries(byProgram)
  .map(([program, stats]) => ({ program, ...stats }))
  .sort((a, b) => b.senate_php - a.senate_php)

const summary = {
  definition:
    'Senate 2R-only = Annex A-5 Operations row with blank/zero House amount '
    + 'and positive Senate amount (added or restored)',
  built_at: new Date().toISOString(),
  inputs: {
    dpwh_json_sha256: sha256(dpwhRaw),
    annex_a5_sha256: sha256(annexRaw),
    bettergov_projects_sha256: reference.projectsSha256,
    restorations: reference.restorations.length,
  },
  totals: {
    count: rows.length,
    senate_php: rows.reduce((sum, r) => sum + r.senate_php, 0),
    ...byStatus,
  },
  by_program: programRollup,
  top20: rows.slice(0, 20).map(r => ({
    status: r.status,
    senate_php: r.senate_php,
    annex_page: r.annex_page,
    program: r.program,
    title: r.title,
  })),
}

mkdirSync(OUT_DIR, { recursive: true })
writeFileSync(join(OUT_DIR, 'senate_2r_only_summary.json'), JSON.stringify(summary, null, 2))
writeFileSync(join(OUT_DIR, 'senate_2r_only.json'), JSON.stringify({
  definition: summary.definition,
  built_at: summary.built_at,
  totals: summary.totals,
  rows,
}, null, 2))

const cols = [
  'status', 'annex_page', 'senate_php', 'program', 'region', 'office', 'title',
  'nep_php', 'nep_page', 'nep_title', 'annex_id', 'chain_id', 'reference_id',
  'scr_linked', 'scr_id', 'scr_php',
]
const esc = value => {
  if (value == null) return ''
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
writeFileSync(
  join(OUT_DIR, 'senate_2r_only.csv'),
  [cols.join(','), ...rows.map(row => cols.map(col => esc(row[col])).join(','))].join('\n') + '\n',
)

const md = [
  '# Senate 2R-only records',
  '',
  summary.definition,
  '',
  `**Total: ${summary.totals.count.toLocaleString('en-PH')} · ₱${summary.totals.senate_php.toLocaleString('en-PH')}**`,
  `- added: ${byStatus.added.count.toLocaleString('en-PH')} · ₱${byStatus.added.senate_php.toLocaleString('en-PH')}`,
  `- restored: ${byStatus.restored.count.toLocaleString('en-PH')} · ₱${byStatus.restored.senate_php.toLocaleString('en-PH')}`,
  '',
  '## By program (largest first)',
  '',
  '| Program | Count | Senate ₱ | Added | Restored |',
  '|---|---:|---:|---:|---:|',
]
for (const program of programRollup) {
  md.push(
    `| ${program.program} | ${program.count} | ${program.senate_php.toLocaleString('en-PH')} `
    + `| ${program.added} | ${program.restored} |`,
  )
}
md.push('', '## Top 20 by amount', '')
summary.top20.forEach((row, index) => {
  md.push(
    `${index + 1}. **₱${(row.senate_php / 1e6).toLocaleString('en-PH')}M** p.${row.annex_page}`
    + ` · \`${row.status}\` — ${(row.title || '').slice(0, 100)}`,
  )
})
md.push('')
writeFileSync(join(OUT_DIR, 'senate_2r_only.md'), md.join('\n'))

console.log(JSON.stringify({
  written: [
    'senate_2nd_reading/outputs/senate_2r_only.json',
    'senate_2nd_reading/outputs/senate_2r_only.csv',
    'senate_2nd_reading/outputs/senate_2r_only_summary.json',
    'senate_2nd_reading/outputs/senate_2r_only.md',
  ],
  totals: summary.totals,
  programs: programRollup.length,
  scr_linked_any: rows.filter(row => row.scr_linked).length,
}, null, 2))
