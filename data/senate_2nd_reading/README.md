# Senate 2nd reading materials

PDF annexes for House Bill No. 10858 (third-reading annex pack used as the
Senate second-reading project list), plus local scripts that reproduce
analyses against the extracted Annex A-5 / BetterGov comparison data.

## HFEP movements (SCR → Senate 2R)

The DOH HFEP annex (Annex A-3 in this pack) is the second-reading version
of the committee report's Annex A-2. Both print the Senate's net change over
the House GAB per facility and component, so matching A-2 → A-3 rows shows
how the Senate's own HFEP amendment changed at second reading:

```sh
# extract the 2R annex (component sums reconcile with the printed grand total)
python3 senate_2nd_reading/scripts/extract_annex_a3_2r.py

# match facilities and collate movements (deltas reconcile with control totals)
python3 senate_2nd_reading/scripts/collate_hfep_movements.py
```

Outputs land in `senate_2nd_reading/outputs/hfep_movements.*`. Headline:
SCR net change ₱5.49B → 2R net change ₱8.05B (+₱2.56B), driven by 61
facilities added at 2R (₱2.56B) against 13 reductions (−₱300M), 9 raises
(+₱230M) and 2 drops (−₱75M net). See
[outputs/hfep_movements.md](outputs/hfep_movements.md).

The collator also writes `data/json/hfep_movements.json` (schema v2) — a
compact four-stage movement document (NEP → House GAB → Senate CR → Senate
2R) consumed by the web app's **Movements** tab via `GET /api/movements`.
NEP/GAB stage totals come from the facilities catalog (COMP-FINAL
workbook); the GAB → Senate CR transition buckets (insertions vs
adjustments on existing House lines) come from the mapped Annex A-2; and
the SCR → 2R buckets are the collation above. Stages carry a `kind`
(`absolute` vs `net_change`) so the UI only computes deltas between
comparable measures.

## BIP Multi-Purpose Buildings samples

See [docs/mpb_second_reading_provenance.md](docs/mpb_second_reading_provenance.md).

```sh
# Full Senate 2R-only set (A-5 funded, no House amount)
node senate_2nd_reading/scripts/collate_senate_2r_only.mjs

# SCR lens (same insertion rule on Annex A-4) + raised comparison
python3 senate_2nd_reading/scripts/collate_scr_insertions.py

# MPB samples + BetterGov corroboration
node senate_2nd_reading/scripts/mpb_second_reading_samples.mjs
python3 senate_2nd_reading/scripts/corroborate_insertions.py
python3 senate_2nd_reading/scripts/crosscheck_mpb_bettergov.py
```

Outputs land in `outputs/`. Insertion corroboration vs the public
[BetterGov DPWH second-reading report](https://budget.bettergov.ph/senate/2027/report/second-reading/dpwh)
is documented in `docs/mpb_second_reading_provenance.md`.
