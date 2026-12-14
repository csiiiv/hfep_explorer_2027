#!/usr/bin/env python3
"""Probe: can Playwright recover Drive hyperlinks from a view-only HFEP sheet?

Runs headed-less Chromium, opens the sheet, hooks network + tries cell clicks.
Does NOT require Sheets API. Optional --storage-state for a signed-in Google session.

Usage:
  python3 probe_playwright_hyperlinks.py
  python3 probe_playwright_hyperlinks.py --storage-state ~/.hfep_google_storage.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

DEFAULT_URL = (
    "https://docs.google.com/spreadsheets/d/"
    "1eQAqKR82Se0J5eK3eg1SYb1jj51qPXRynsnZr6SwYKE/edit"
    "?gid=1833912327#gid=1833912327"
)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=DEFAULT_URL)
    ap.add_argument("--storage-state", default=None, help="Playwright storage state JSON (signed-in)")
    ap.add_argument("--timeout-ms", type=int, default=90000)
    args = ap.parse_args()

    drive_hits: list[dict] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx_kwargs = {"viewport": {"width": 1400, "height": 900}}
        if args.storage_state and Path(args.storage_state).exists():
            ctx_kwargs["storage_state"] = args.storage_state
            print(f"using storage state: {args.storage_state}", file=sys.stderr)
        else:
            print("anonymous / no storage state", file=sys.stderr)
        context = browser.new_context(**ctx_kwargs)
        page = context.new_page()

        def on_response(resp):
            try:
                url = resp.url
                if not any(
                    x in url
                    for x in ("streamrows", "/bind?", "externaldata", "spreadsheets/d/")
                ):
                    return
                # only peek text-ish responses
                ctype = (resp.headers.get("content-type") or "").lower()
                if "html" in ctype and "json" not in ctype and "text" not in ctype:
                    return
                body = resp.text()
                if "drive.google.com" not in body and "hyperlink" not in body.lower():
                    return
                urls = re.findall(
                    r"https://drive\.google\.com/(?:drive/folders|file/d|open\?id=)[^\s\"'<>\\]+",
                    body,
                )
                if urls:
                    drive_hits.append(
                        {"from": url[:120], "n": len(urls), "sample": urls[:5]}
                    )
            except Exception:
                pass

        page.on("response", on_response)

        print(f"goto {args.url}", file=sys.stderr)
        page.goto(args.url, wait_until="domcontentloaded", timeout=args.timeout_ms)
        page.wait_for_timeout(8000)

        title = page.title()
        signed_in = page.locator('text=Sign in').count() == 0 and page.locator('text=Mag-sign in').count() == 0
        print(f"title={title!r} signed_in_guess={signed_in}", file=sys.stderr)

        # Capture any drive URLs already in DOM
        dom_urls = page.evaluate(
            """() => [...document.querySelectorAll('a')]
              .map(a => a.href)
              .filter(h => /drive\\.google\\.com\\/(file|folders|open)/.test(h))"""
        )
        print(f"dom drive anchors: {len(dom_urls)} {dom_urls[:5]}", file=sys.stderr)

        # Try jumping to a docs cell via name box (classic sheets). Tables may fail.
        try:
            name_box = page.locator('input[aria-label*="Name box" i], input[aria-label*="Kahon ng pangalan" i], #t-name-box input').first
            if name_box.count():
                name_box.click(timeout=3000)
                name_box.fill("W2")
                page.keyboard.press("Enter")
                page.wait_for_timeout(1500)
        except Exception as e:
            print(f"name-box nav skipped: {e}", file=sys.stderr)

        # Look for link chip / go-to-link UI after selection
        chip_texts = page.evaluate(
            """() => {
              const els = [...document.querySelectorAll('[aria-label], a, button')];
              return els
                .map(e => ({t:(e.innerText||'').slice(0,80), a:e.getAttribute('aria-label')||'', h:e.href||''}))
                .filter(x => /link|drive\\.google|http/i.test(x.t+x.a+x.h))
                .slice(0, 30);
            }"""
        )
        print(f"link-ish UI: {json.dumps(chip_texts[:10], ensure_ascii=False)[:500]}", file=sys.stderr)

        # Search page text for ADH_Site label (confirms grid rendered)
        has_label = page.evaluate("() => document.body.innerText.includes('ADH_Site')")
        print(f"grid shows ADH_Site label: {has_label}", file=sys.stderr)

        print(f"network drive hits: {len(drive_hits)}", file=sys.stderr)
        for h in drive_hits[:8]:
            print(json.dumps(h, ensure_ascii=False)[:300], file=sys.stderr)

        out = {
            "title": title,
            "signed_in_guess": signed_in,
            "dom_drive_anchors": dom_urls,
            "network_hits": drive_hits,
            "has_adh_label": has_label,
            "linkish_ui": chip_texts[:20],
        }
        print(json.dumps(out, ensure_ascii=False, indent=2)[:4000])
        browser.close()


if __name__ == "__main__":
    main()
