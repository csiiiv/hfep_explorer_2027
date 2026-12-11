#!/usr/bin/env python3
"""Cross-check local MPB second-reading buckets against BetterGov's parquet.

BetterGov's `pap` field is blank on `added` rows, so PAP filtering there under-
counts new Senate projects. This script reports parquet status for:
  - rows with pap == BIP Multi-Purpose Buildings
  - added rows whose r2_title looks like an MPB (heuristic only)

Inputs (download once into data/bettergov/):
  https://budget-assets.bettergov.ph/senate/2027/r2/dpwh/summary.json
  https://budget-assets.bettergov.ph/senate/2027/compare/dpwh/projects.parquet
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
PAP = "BIP - Multi-Purpose Buildings/ Facilities to support Social Services"
MPB_TITLE = re.compile(
    r"multi[\s-]*purpose|multipurpose|\bmpb\b|evacuation center|auditorium",
    re.I,
)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--projects",
        type=Path,
        default=ROOT / "data/bettergov/projects.parquet",
    )
    parser.add_argument(
        "--summary",
        type=Path,
        default=ROOT / "data/bettergov/summary.json",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=ROOT / "outputs/mpb_bettergov_crosscheck.json",
    )
    args = parser.parse_args()

    rows = pq.read_table(args.projects).to_pylist()
    by_pap = [r for r in rows if r.get("pap") == PAP]
    added = [r for r in rows if r.get("r2_status") == "added"]
    added_mpb_title = [r for r in added if MPB_TITLE.search(r.get("r2_title") or "")]

    report = {
        "projects_path": str(args.projects),
        "projects_sha256": sha256(args.projects),
        "summary_path": str(args.summary) if args.summary.exists() else None,
        "summary_sha256": sha256(args.summary) if args.summary.exists() else None,
        "pap": PAP,
        "note": (
            "BetterGov leaves pap/program null on added rows, so pap-filtered "
            "counts miss New Senate projects. Local classifier assigns program "
            "from Annex A-5 and is the source of the published sample lists."
        ),
        "pap_filtered": {
            "count": len(by_pap),
            "r2_status": dict(Counter(r.get("r2_status") for r in by_pap)),
            "status": dict(Counter(r.get("status") for r in by_pap)),
        },
        "added_title_heuristic": {
            "pattern": MPB_TITLE.pattern,
            "count": len(added_mpb_title),
            "top10": sorted(
                (
                    {
                        "r2_php": r.get("r2_php"),
                        "r2_page": r.get("r2_page"),
                        "r2_title": r.get("r2_title"),
                        "r2_id": r.get("r2_id"),
                    }
                    for r in added_mpb_title
                ),
                key=lambda row: row["r2_php"] or 0,
                reverse=True,
            )[:10],
        },
        "agency_status": (
            json.loads(args.summary.read_text())["status"]
            if args.summary.exists()
            else None
        ),
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({
        "written": str(args.out),
        "pap_filtered_r2_status": report["pap_filtered"]["r2_status"],
        "added_title_heuristic_count": report["added_title_heuristic"]["count"],
    }, indent=2))


if __name__ == "__main__":
    main()
