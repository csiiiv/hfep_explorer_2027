import test from "node:test";
import assert from "node:assert/strict";
import { isPending, refreshCoverage } from "../src/pendingReasons.ts";

test("Drive and registry links count once, regardless of downloads or probe results", () => {
  const sheet = "https://docs.google.com/spreadsheets/d/registry/edit";
  const folder = "https://drive.google.com/drive/folders/support";
  const record = (canonical_url, sheet_support = {}) => ({
    resource: { canonical_url }, sheet_support,
    pending_reason: "sheet_unmatched_viewonly", download: { downloaded: false },
  });
  const facilities = [
    record(sheet), record(folder), record(null, { sheet_url: sheet }),
    record(null, { docs_url: folder, docs_probe: { status: "error_403" } }),
    record(sheet, { sheet_url: sheet, docs_url: folder }),
    record(null, { docs_text_ref: "File" }),
    record("https://example.org/drive.google.com"),
    record("https://accounts.google.com/login"),
    { ...record(null), download: { downloaded: true } },
  ];
  assert.deepEqual(facilities.map(isPending), [false,false,false,false,false,true,true,true,true]);
  const counts = {};
  refreshCoverage({ counts, facilities });
  assert.equal(counts.linked_facilities, 5);
  assert.equal(counts.pending_facilities, 4);
  assert.deepEqual(counts.pending_reasons, { sheet_unmatched_viewonly: 4 });
});
