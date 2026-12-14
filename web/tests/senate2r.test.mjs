import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { attachSenate2r } from "../src/senate2r.ts";
import { matchesAllocFilter } from "../src/allocFilter.ts";
import { isPending } from "../src/pendingReasons.ts";

function load(name) {
  return JSON.parse(readFileSync(new URL("../../data/json/" + name + ".json", import.meta.url), "utf8"));
}

for (const legacy of [false, true]) {
  test("Reconcile additions " + (legacy ? "without" : "with") + " movement IDs", () => {
    const catalog = load("facilities_catalog");
    const { facility_movements: movements, stages } = load("hfep_movements");
    const additions = load("senate_insertions");
    if (legacy) for (const m of movements) delete m.r2_id;
    const original = new Map(catalog.facilities.map(f => [f.facility_code, isPending(f)]));
    attachSenate2r(catalog, movements, additions);
    const records = catalog.facilities;
    const inserted = records.filter(f => matchesAllocFilter(f, "senate_2r_insertions"));
    const existing = records.filter(f => matchesAllocFilter(f, "senate_2r_existing"));
    assert.equal(inserted.length, additions.insertions.length);
    assert.equal(existing.length, additions.on_existing_lines.length);
    assert.equal(new Set(records.map(f => f.facility_code)).size, original.size + inserted.length);
    assert.equal(records.filter(isPending).length, catalog.counts.pending_facilities);
    for (const f of inserted) assert.equal(f.pending_reason, "annex_only_unmatched");
    for (const f of existing) assert.equal(isPending(f), original.get(f.facility_code));
    for (const f of [...inserted, ...existing]) {
      assert.ok(movements.some(m => m.facility_code === f.facility_code && m.r2_php === f.addition.total_php));
      const lines = movements.filter(m => m.facility_code === f.facility_code);
      assert.equal(f.budget.senate_2r_total, lines.reduce((sum, m) => sum + m.r2_php, 0));
    }
    const sum = rows => rows.reduce((s, f) => s + (f.budget.senate_2r_total ?? 0), 0);
    assert.equal(existing.reduce((s, f) => s + f.addition.total_php, 0), additions.summary.on_existing_lines.total_php);
    assert.equal(sum(inserted), additions.summary.insertions.total_php);
    assert.equal(sum(records), stages.find(s => s.key === "senate_2r").total_php);
  });
}
