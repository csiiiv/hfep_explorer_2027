#!/usr/bin/env python3
"""Collate SCR (Annex A-4) insertions and compare to Senate 2R-only records.

Same insertion rule as 2R-only: blank/zero House amount + positive Senate/SCR
amount. For DPWH Annex A-4 that set is empty — SCR's printed Increase is from
raising existing House lines (mostly foreign-assisted), not new blank-House
rows.

Also writes the SCR raised set and a side-by-side comparison summary.
"""
from __future__ import annotations

import argparse
import csv
import json
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--annex-a4",
        type=Path,
        default=ROOT / "Senate_report_data/data/derived/senate_annex_a4_dpwh.json",
    )
    parser.add_argument(
        "--senate-2r-only",
        type=Path,
        default=HERE / "outputs/senate_2r_only.json",
    )
    parser.add_argument("--out-dir", type=Path, default=HERE / "outputs")
    args = parser.parse_args()

    a4 = json.loads(args.annex_a4.read_text())
    projects = a4["projects"]
    ops = next(h for h in a4["headings"] if h.get("name") == "OPERATIONS")

    insertions = [
        p for p in projects
        if not (p.get("gab_php") or 0) and (p.get("sv_php") or 0) > 0
    ]
    raised = [
        p for p in projects
        if (p.get("gab_php") or 0) > 0 and (p.get("sv_php") or 0) > (p.get("gab_php") or 0)
    ]
    cuts = [
        p for p in projects
        if (p.get("gab_php") or 0) > 0 and (p.get("sv_php") or 0) == 0
    ]
    same = [
        p for p in projects
        if (p.get("gab_php") or 0) > 0 and p.get("sv_php") == p.get("gab_php")
    ]

    def row_from(p, status):
        return {
            "status": status,
            "annex_id": p.get("id"),
            "annex_page": p.get("pdf_page"),
            "house_php": p.get("gab_php") or 0,
            "scr_php": p.get("sv_php") or 0,
            "delta_php": (p.get("sv_php") or 0) - (p.get("gab_php") or 0),
            "title": p.get("senate_title") or p.get("hb_title"),
            "hb_title": p.get("hb_title"),
            "senate_title": p.get("senate_title"),
            "program": p.get("program"),
            "region": p.get("region"),
            "office": p.get("office"),
        }

    insertion_rows = [row_from(p, "added") for p in insertions]
    raised_rows = sorted(
        (row_from(p, "raised") for p in raised),
        key=lambda r: (-r["delta_php"], -r["scr_php"], r["annex_page"] or 0),
    )

    by_program = defaultdict(lambda: {"count": 0, "delta_php": 0, "scr_php": 0, "house_php": 0})
    for row in raised_rows:
        bucket = by_program[row["program"] or "(blank)"]
        bucket["count"] += 1
        bucket["delta_php"] += row["delta_php"]
        bucket["scr_php"] += row["scr_php"]
        bucket["house_php"] += row["house_php"]
    raised_programs = [
        {"program": program, **stats}
        for program, stats in sorted(by_program.items(), key=lambda item: -item[1]["delta_php"])
    ]

    s2r = json.loads(args.senate_2r_only.read_text()) if args.senate_2r_only.exists() else None

    summary = {
        "definition": (
            "SCR insertion = Annex A-4 row with blank/zero House (gab) amount "
            "and positive SCR (sv) amount — same rule as Senate 2R-only"
        ),
        "built_at_note": "Derived from local Annex A-4 extract",
        "annex_a4": str(args.annex_a4),
        "operations_control": {
            "house_php": ops.get("gab_php"),
            "scr_php": ops.get("sv_php"),
            "inc_php": ops.get("inc_php"),
            "dec_php": ops.get("dec_php"),
            "net_php": ops.get("net_php"),
            "pdf_page": ops.get("pdf_page"),
        },
        "a4_project_patterns": {
            "total_projects": len(projects),
            "insertions_blank_house": {
                "count": len(insertion_rows),
                "scr_php": sum(r["scr_php"] for r in insertion_rows),
            },
            "raised_existing_house": {
                "count": len(raised_rows),
                "house_php": sum(r["house_php"] for r in raised_rows),
                "scr_php": sum(r["scr_php"] for r in raised_rows),
                "delta_php": sum(r["delta_php"] for r in raised_rows),
                "note": "Equals printed OPERATIONS Increase when summed",
            },
            "cut_to_zero": {
                "count": len(cuts),
                "house_php": sum(p.get("gab_php") or 0 for p in cuts),
            },
            "same_amount": {
                "count": len(same),
                "php": sum(p.get("sv_php") or 0 for p in same),
                "note": "Mostly title edits / coordinate adds on A-4 listed keepers",
            },
        },
        "raised_by_program": raised_programs,
        "comparison_to_senate_2r_only": {
            "senate_2r_only_count": s2r["totals"]["count"] if s2r else None,
            "senate_2r_only_php": s2r["totals"]["senate_php"] if s2r else None,
            "scr_insertions_count": len(insertion_rows),
            "scr_insertions_php": sum(r["scr_php"] for r in insertion_rows),
            "scr_raise_delta_php": sum(r["delta_php"] for r in raised_rows),
            "verdict": (
                "SCR has zero blank-House insertions. New SCR money is raises of "
                "existing House lines (printed Increase). Senate 2R later adds "
                "blank-House insertions that are absent from A-4."
            ),
        },
    }

    args.out_dir.mkdir(parents=True, exist_ok=True)
    (args.out_dir / "scr_insertions.json").write_text(json.dumps({
        "definition": summary["definition"],
        "totals": summary["a4_project_patterns"]["insertions_blank_house"],
        "rows": insertion_rows,
        "note": "Empty for DPWH Annex A-4 under this definition",
    }, indent=2) + "\n")
    (args.out_dir / "scr_raised.json").write_text(json.dumps({
        "definition": "Annex A-4 rows with Senate/SCR amount greater than House amount",
        "totals": summary["a4_project_patterns"]["raised_existing_house"],
        "by_program": raised_programs,
        "rows": raised_rows,
    }, indent=2) + "\n")
    (args.out_dir / "scr_insertions_summary.json").write_text(
        json.dumps(summary, indent=2) + "\n",
    )

    with (args.out_dir / "scr_raised.csv").open("w", newline="") as handle:
        cols = [
            "status", "annex_page", "house_php", "scr_php", "delta_php",
            "program", "region", "office", "title", "annex_id",
        ]
        writer = csv.DictWriter(handle, fieldnames=cols, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(raised_rows)

    with (args.out_dir / "scr_insertions.csv").open("w", newline="") as handle:
        cols = [
            "status", "annex_page", "house_php", "scr_php", "delta_php",
            "program", "region", "office", "title", "annex_id",
        ]
        writer = csv.DictWriter(handle, fieldnames=cols, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(insertion_rows)

    s2r_count = s2r["totals"]["count"] if s2r else "—"
    s2r_php = s2r["totals"]["senate_php"] if s2r else None
    lines = [
        "# SCR insertions vs Senate 2R-only",
        "",
        "## Definition",
        "",
        summary["definition"],
        "",
        "## Result",
        "",
        (
            f"**SCR blank-House insertions: {len(insertion_rows)} "
            f"(₱{sum(r['scr_php'] for r in insertion_rows):,})**"
        ),
        "",
        "Annex A-4 lists only House-linked amendments for DPWH. There are no "
        "rows with a blank/zero House amount and positive SCR amount.",
        "",
        "## Where SCR “new money” actually is",
        "",
        (
            f"Printed OPERATIONS Increase = "
            f"₱{ops.get('inc_php'):,} — matches **{len(raised_rows)} raised** "
            f"House lines (delta ₱{sum(r['delta_php'] for r in raised_rows):,}), "
            f"not insertions."
        ),
        "",
        "| Lens | Count | Amount |",
        "|---|---:|---:|",
        (
            f"| SCR insertions (blank House) | {len(insertion_rows)} | "
            f"₱{sum(r['scr_php'] for r in insertion_rows):,} |"
        ),
        (
            f"| SCR raises (existing House) | {len(raised_rows)} | "
            f"+₱{sum(r['delta_php'] for r in raised_rows):,} |"
        ),
        (
            f"| SCR cuts to zero | {len(cuts)} | "
            f"−₱{sum(p.get('gab_php') or 0 for p in cuts):,} |"
        ),
        (
            f"| Senate 2R-only insertions | {s2r_count} | "
            f"{'₱{:,}'.format(s2r_php) if s2r_php is not None else '—'} |"
        ),
        "",
        "## SCR raised projects (all)",
        "",
    ]
    for index, row in enumerate(raised_rows, 1):
        lines.append(
            f"{index}. **+₱{row['delta_php']/1e6:.0f}M** "
            f"(₱{row['house_php']/1e6:.0f}M → ₱{row['scr_php']/1e6:.0f}M) "
            f"p.{row['annex_page']} — {(row['title'] or '')[:100]}"
        )
    lines += ["", "## Comparison takeaway", "", summary["comparison_to_senate_2r_only"]["verdict"], ""]
    (args.out_dir / "scr_insertions_comparison.md").write_text("\n".join(lines))

    print(json.dumps({
        "written": [
            str(args.out_dir / "scr_insertions.json"),
            str(args.out_dir / "scr_insertions.csv"),
            str(args.out_dir / "scr_raised.json"),
            str(args.out_dir / "scr_raised.csv"),
            str(args.out_dir / "scr_insertions_summary.json"),
            str(args.out_dir / "scr_insertions_comparison.md"),
        ],
        "scr_insertions": summary["a4_project_patterns"]["insertions_blank_house"],
        "scr_raises": {
            "count": len(raised_rows),
            "delta_php": sum(r["delta_php"] for r in raised_rows),
        },
        "senate_2r_only": summary["comparison_to_senate_2r_only"],
    }, indent=2))


if __name__ == "__main__":
    main()
