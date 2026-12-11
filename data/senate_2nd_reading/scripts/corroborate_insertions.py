#!/usr/bin/env python3
"""Corroborate Senate 2R insertions against BetterGov's DPWH report.

Compares:
  - Agency-wide added + restored totals (count and pesos)
  - Every BetterGov insertion row → local Annex A-5 funded insertion
  - Local BIP Multi-Purpose Buildings insertions → BetterGov parquet
  - BetterGov report "25 largest" inserts / all restorations vs local annex

Requires:
  senate_2nd_reading/data/bettergov/{summary.json,projects.parquet}
  web/public/data/dpwh-senate-second-reading.json
  senate_2nd_reading/outputs/mpb_status_rows.json  (from mpb_second_reading_samples.mjs)
"""
from __future__ import annotations

import argparse
import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parents[1]
PAP = "BIP - Multi-Purpose Buildings/ Facilities to support Social Services"
REPORT_URL = "https://budget.bettergov.ph/senate/2027/report/second-reading/dpwh"


def title_key(value: str | None) -> str:
    text = unicodedata.normalize("NFKC", value or "").lower()
    return re.sub(r"[^\w]|_", "", text)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--summary", type=Path, default=HERE / "data/bettergov/summary.json")
    parser.add_argument("--projects", type=Path, default=HERE / "data/bettergov/projects.parquet")
    parser.add_argument(
        "--annex",
        type=Path,
        default=ROOT / "web/public/data/dpwh-senate-second-reading.json",
    )
    parser.add_argument(
        "--mpb-rows",
        type=Path,
        default=HERE / "outputs/mpb_status_rows.json",
    )
    parser.add_argument(
        "--mpb-summary",
        type=Path,
        default=HERE / "outputs/mpb_status_summary.json",
    )
    parser.add_argument(
        "--mpb-samples",
        type=Path,
        default=HERE / "outputs/mpb_top10_samples.json",
    )
    parser.add_argument("--out-dir", type=Path, default=HERE / "outputs")
    args = parser.parse_args()

    summary = json.loads(args.summary.read_text())
    bg_rows = pq.read_table(args.projects).to_pylist()
    annex = json.loads(args.annex.read_text())
    mpb_rows = json.loads(args.mpb_rows.read_text())["rows"]
    mpb_summary = json.loads(args.mpb_summary.read_text())
    mpb_samples = json.loads(args.mpb_samples.read_text())

    bg_insertions = [r for r in bg_rows if r.get("r2_status") in ("added", "restored")]
    local_annex_ins = [
        p for p in annex["projects"] if not p.get("gab_php") and (p.get("sv_php") or 0) > 0
    ]
    local_mpb = mpb_rows["added"] + mpb_rows["restored"]

    annex_idx: dict[tuple, list] = defaultdict(list)
    for project in local_annex_ins:
        annex_idx[(project["pdf_page"], project["sv_php"])].append(project)

    def match_annex(page, amount, title):
        candidates = annex_idx.get((page, amount), [])
        exact = [
            row for row in candidates
            if title_key(row.get("senate_title") or row.get("hb_title")) == title_key(title)
        ]
        if len(exact) == 1:
            return exact[0], "page_amount_title"
        if len(candidates) == 1:
            return candidates[0], "page_amount"
        hits = [
            row for row in local_annex_ins
            if title_key(row.get("senate_title") or row.get("hb_title")) == title_key(title)
            and row["sv_php"] == amount
        ]
        if len(hits) == 1:
            return hits[0], "title_amount"
        return None, None

    agency_matched = []
    agency_unmatched = []
    for row in bg_insertions:
        hit, basis = match_annex(row.get("r2_page"), row.get("r2_php"), row.get("r2_title"))
        if hit:
            agency_matched.append((row, hit, basis))
        else:
            agency_unmatched.append(row)

    bg_by_page_amt: dict[tuple, list] = defaultdict(list)
    bg_by_title = {}
    for row in bg_insertions:
        bg_by_page_amt[(row.get("r2_page"), row.get("r2_php"))].append(row)
        bg_by_title[title_key(row.get("r2_title"))] = row

    mpb_matched = []
    mpb_unmatched = []
    for row in local_mpb:
        title = row.get("senate_title") or row.get("house_title")
        candidates = bg_by_page_amt.get((row["annex_page"], row["senate_php"]), [])
        exact = [c for c in candidates if title_key(c.get("r2_title")) == title_key(title)]
        hit = exact[0] if len(exact) == 1 else (candidates[0] if len(candidates) == 1 else None)
        basis = "page_amount_title" if len(exact) == 1 else ("page_amount" if hit else None)
        if not hit:
            candidate = bg_by_title.get(title_key(title))
            if candidate and candidate.get("r2_php") == row["senate_php"]:
                hit, basis = candidate, "title_amount"
        if hit:
            mpb_matched.append({**row, "match": basis, "bg_r2_id": hit.get("r2_id"),
                                "bg_status": hit.get("r2_status")})
        else:
            mpb_unmatched.append(row)

    def corroborate_top(items):
        out = []
        for item in items:
            hit, _ = match_annex(item.get("senate_page"), item.get("senate_php"), item.get("title"))
            in_top10 = False
            bucket = None
            for key in ("added", "restored"):
                for sample in mpb_samples["samples"][key]:
                    # Page+amount is unique among the top-N MPB samples.
                    # Annex insertion titles often sit in hb_title, not senate_title.
                    if (
                        sample["annex_page"] == item.get("senate_page")
                        and sample["senate_php"] == item.get("senate_php")
                    ):
                        in_top10 = True
                        bucket = key
                        break
                if in_top10:
                    break
            out.append({
                "bg_id": item.get("id"),
                "status": item.get("status"),
                "senate_php": item.get("senate_php"),
                "senate_page": item.get("senate_page"),
                "title": item.get("title"),
                "in_local_annex": hit is not None,
                "local_annex_id": hit["id"] if hit else None,
                "local_program": hit.get("program") if hit else None,
                "is_mpb_program": bool(hit and "Multi-Purpose" in (hit.get("program") or "")),
                "in_our_mpb_top10": in_top10,
                "mpb_bucket": bucket,
            })
        return out

    top_added = corroborate_top(summary["top"]["added"])
    top_restored = corroborate_top(summary["top"]["restored"])
    added_php = summary["status"]["added"]["senate_php"]
    restored_php = summary["status"]["restored"]["senate_php"]
    mpb_ins_php = sum(r["senate_php"] for r in local_mpb)

    report = {
        "source_report": REPORT_URL,
        "bettergov_built_at": summary["built_at"],
        "report_claims": {
            "house_php": summary["house_php"],
            "senate_php": summary["senate_php"],
            "insertions_total_count": summary["status"]["added"]["count"]
            + summary["status"]["restored"]["count"],
            "insertions_total_php": added_php + restored_php,
            "added": summary["status"]["added"],
            "restored": summary["status"]["restored"],
            "report_text": (
                "1,089 DPWH projects that aren’t in the House bill, 56.9B in all; "
                "23 of them are in the NEP and the Senate restores them"
            ),
        },
        "local_agency": {
            "annex_funded_insertions_count": len(local_annex_ins),
            "annex_funded_insertions_php": sum(p["sv_php"] for p in local_annex_ins),
            "note": "Annex A-5 rows with blank/zero House amount and positive Senate amount",
        },
        "agency_row_match": {
            "bettergov_insertions": len(bg_insertions),
            "matched": len(agency_matched),
            "unmatched": len(agency_unmatched),
            "match_basis": dict(Counter(basis for _, _, basis in agency_matched)),
            "unmatched_samples": [
                {
                    "r2_id": row.get("r2_id"),
                    "r2_page": row.get("r2_page"),
                    "r2_php": row.get("r2_php"),
                    "r2_status": row.get("r2_status"),
                    "r2_title": row.get("r2_title"),
                }
                for row in agency_unmatched[:20]
            ],
        },
        "mpb": {
            "pap": PAP,
            "local_added": {
                "count": len(mpb_rows["added"]),
                "php": sum(r["senate_php"] for r in mpb_rows["added"]),
            },
            "local_restored": {
                "count": len(mpb_rows["restored"]),
                "php": sum(r["senate_php"] for r in mpb_rows["restored"]),
            },
            "local_insertions": {"count": len(local_mpb), "php": mpb_ins_php},
            "printed_a5_inc_php": mpb_summary["printed_pap"]["inc_php"],
            "matched_to_bettergov": len(mpb_matched),
            "unmatched_to_bettergov": len(mpb_unmatched),
            "match_basis": dict(Counter(row["match"] for row in mpb_matched)),
            "unmatched": mpb_unmatched[:20],
        },
        "top25_added_corroboration": {
            "count": len(top_added),
            "in_local_annex": sum(1 for row in top_added if row["in_local_annex"]),
            "mpb_program": sum(1 for row in top_added if row["is_mpb_program"]),
            "in_our_mpb_top10": sum(1 for row in top_added if row["in_our_mpb_top10"]),
            "rows": top_added,
        },
        "top_restored_corroboration": {
            "count": len(top_restored),
            "in_local_annex": sum(1 for row in top_restored if row["in_local_annex"]),
            "mpb_program": sum(1 for row in top_restored if row["is_mpb_program"]),
            "in_our_mpb_top10": sum(1 for row in top_restored if row["in_our_mpb_top10"]),
            "rows": top_restored,
        },
        "verdict": {
            "agency_insertions_totals": (
                "MATCH"
                if len(local_annex_ins) == len(bg_insertions)
                and sum(p["sv_php"] for p in local_annex_ins) == added_php + restored_php
                else "DIFF"
            ),
            "agency_row_coverage": f"{len(agency_matched)}/{len(bg_insertions)}",
            "mpb_insertions_vs_printed_inc": (
                "MATCH" if mpb_ins_php == mpb_summary["printed_pap"]["inc_php"] else "DIFF"
            ),
            "mpb_to_bettergov_rows": f"{len(mpb_matched)}/{len(local_mpb)}",
            "report_top_added_in_annex": (
                f"{sum(1 for row in top_added if row['in_local_annex'])}/{len(top_added)}"
            ),
        },
    }

    args.out_dir.mkdir(parents=True, exist_ok=True)
    json_path = args.out_dir / "mpb_insertions_corroboration.json"
    md_path = args.out_dir / "mpb_insertions_corroboration.md"
    json_path.write_text(json.dumps(report, indent=2) + "\n")

    mpb_in_top = [row for row in top_added if row["is_mpb_program"]]
    lines = [
        "# Corroborating Senate 2R insertions vs BetterGov DPWH report",
        "",
        f"Report: {REPORT_URL}",
        "",
        "## Agency-wide insertions",
        "",
        "| Source | Added | Restored | Insertions total |",
        "|---|---:|---:|---:|",
        (
            f"| BetterGov report / summary | "
            f"{summary['status']['added']['count']:,} (₱{added_php/1e9:.2f}B) | "
            f"{summary['status']['restored']['count']:,} (₱{restored_php/1e9:.2f}B) | "
            f"**{len(bg_insertions):,} (₱{(added_php+restored_php)/1e9:.2f}B)** |"
        ),
        (
            f"| Local Annex A-5 funded insertions | — | — | "
            f"**{len(local_annex_ins):,} "
            f"(₱{sum(p['sv_php'] for p in local_annex_ins)/1e9:.2f}B)** |"
        ),
        "",
        (
            f"Row match BetterGov → local Annex A-5: "
            f"**{len(agency_matched)}/{len(bg_insertions)}** "
            f"(unmatched {len(agency_unmatched)})."
        ),
        "",
        "## BIP Multi-Purpose Buildings insertions",
        "",
        (
            f"- Local: **{len(mpb_rows['added'])} added** "
            f"(₱{sum(r['senate_php'] for r in mpb_rows['added']):,}) + "
            f"**{len(mpb_rows['restored'])} restored** "
            f"(₱{sum(r['senate_php'] for r in mpb_rows['restored']):,}) = "
            f"**{len(local_mpb)} / ₱{mpb_ins_php:,}**"
        ),
        (
            f"- Printed A-5 PAP Increase: "
            f"₱{mpb_summary['printed_pap']['inc_php']:,} "
            f"({'equals' if mpb_ins_php == mpb_summary['printed_pap']['inc_php'] else 'DIFFERS FROM'} "
            f"local MPB insertions)"
        ),
        f"- Matched into BetterGov parquet: **{len(mpb_matched)}/{len(local_mpb)}**",
        "",
        "## BetterGov “25 largest” inserts vs our MPB samples",
        "",
        (
            f"Of the report’s top 25 added projects, **{len(mpb_in_top)}** are under the MPB PAP; "
            f"**{sum(1 for row in top_added if row['in_our_mpb_top10'])}** also appear in our "
            f"MPB top-10 added list."
        ),
        "",
    ]
    for row in mpb_in_top:
        flag = " ✓ our top-10" if row["in_our_mpb_top10"] else ""
        lines.append(
            f"- ₱{row['senate_php']/1e6:.0f}M p.{row['senate_page']} — "
            f"{(row['title'] or '')[:90]}{flag}"
        )
    lines += ["", "## Restored from NEP — MPB overlap", ""]
    for row in top_restored:
        if row["is_mpb_program"] or row["in_our_mpb_top10"]:
            lines.append(
                f"- ₱{row['senate_php']/1e6:.0f}M p.{row['senate_page']} — "
                f"{(row['title'] or '')[:90]} ✓"
            )
    lines += ["", "## Verdict", ""]
    for key, value in report["verdict"].items():
        lines.append(f"- `{key}`: **{value}**")
    lines.append("")
    md_path.write_text("\n".join(lines))
    print(json.dumps({"written": [str(json_path), str(md_path)], "verdict": report["verdict"]}, indent=2))


if __name__ == "__main__":
    main()
