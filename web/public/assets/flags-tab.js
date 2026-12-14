(() => {
  const TAB_ATTR = "data-hfep-flags-tab";
  const VIEW_ID = "hfep-flags-view";
  let isActive = false;
  let facsCache = null; // facilities array from the facility catalog
  let movCache = null; // facility_code -> aggregated Senate 2R record
  let annexOnlyCount = 0; // Annex A-3 rows without a catalog facility match
  let annexOnlyPhp = 0; // sum of their r2_php (Senate insertions not in DOH catalog/docs list)
  let annexOnlyComp = { infra: 0, equipment: 0, motor_vehicle: 0 };
  let lastValidations = null; // latest /api/validations map
  let loadError = null;

  const FLAGS = [
    {
      key: "red",
      emoji: "🔴",
      label: "Red flags",
      def: "No location information and supporting documents",
      mapping:
        "No usable location signal (sheet coordinates or location-type docs in the local pack). Reviewer validations are ignored for now.",
    },
    {
      key: "orange",
      emoji: "🟠",
      label: "Orange flags",
      def: "With location information but incomplete supporting documents uploaded",
      mapping:
        "Location present (coordinates and/or location-type docs), but supporting docs are missing or download.needs_review. Reviewer validations ignored for now.",
    },
    {
      key: "yellow",
      emoji: "🟡",
      label: "Yellow flags",
      def: "With location verification and complete supporting documents, for review by the relevant scientific expert",
      mapping:
        "Location signal present and local supporting docs complete (downloaded, not needs_review) — ready for scientific expert review. Reviewer validations ignored for now.",
    },
    {
      key: "green",
      emoji: "🟢",
      label: "Green flags",
      def: "Reviewed by relevant scientific expert, pending review by the relevant scientific expert for costing and alignment to masterplan",
      mapping:
        "Not assigned from catalog data alone. Reviewer Verified status is ignored until expert-review workflow is re-enabled (green stays empty).",
    },
  ];

  const REASON_LABELS = {
    missing_location: "Docs Present — No Location Information",
    annex_only_unmatched:
      "Annex A-3 only — not in DOH facility / supporting-docs catalog",
    link_mismatch: "Link mismatch (reviewer)",
    other: "Other",
  };

  // Display order for red composition footnote (mirrors pending_reasons.REASON_ORDER).
  const REASON_ORDER = [
    "sheet_unmatched_viewonly",
    "sheet_unmatched_no_url",
    "sheet_unmatched_folder_empty",
    "sheet_unmatched_folder_restricted",
    "sheet_match_uncertain",
    "sheet_tab_no_docs_column",
    "sheet_docs_cell_empty",
    "sheet_docs_to_follow",
    "docs_link_unprobed",
    "docs_link_non_drive",
    "sheet_docs_label_unrecovered",
    "docs_url_login_wall",
    "docs_link_restricted",
    "docs_link_not_found",
    "docs_link_empty",
    "docs_link_empty_primary",
    "docs_queue_available",
    "remote_updated",
    "missing_location",
    "annex_only_unmatched",
    "link_mismatch",
    "other",
  ];

  // Filenames / paths that count as location evidence in a downloaded pack.
  const LOC_FILE_RE =
    /geo|hazard|sdp|site\s*dev|land|tct|deed|ownership|coordinate|location|tax\s*dec|lot\s*title|usufruct|master.?site/i;

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtPhp(n) {
    return "₱" + Number(n || 0).toLocaleString("en-PH");
  }

  function fmtPhpShort(n) {
    const val = Number(n || 0);
    const sign = val < 0 ? "−" : "";
    const abs = Math.abs(val);
    if (abs >= 1e9) return sign + "₱" + (abs / 1e9).toFixed(2) + "B";
    if (abs >= 1e6) return sign + "₱" + (abs / 1e6).toFixed(2) + "M";
    if (abs >= 1e3) return sign + "₱" + (abs / 1e3).toFixed(0) + "K";
    return sign + "₱" + abs.toLocaleString("en-PH");
  }

  function pct(part, total) {
    if (!total) return "0.0%";
    return ((part / total) * 100).toFixed(1) + "%";
  }

  // --- Flag classification ---------------------------------------------------
  // Policy defs (FLAGS[].def). Reviewer validations are IGNORED for now —
  // flags are scored from catalog location + local docs only:
  //   green  = unused (expert review not auto-assigned)
  //   yellow = location info + complete supporting docs
  //   orange = location info + incomplete/missing supporting docs
  //   red    = no location info
  //
  // "Has docs" includes primary Drive downloads AND CHD registry docs folders
  // (sheet_support.docs_local), which may exist even when the primary spreadsheet
  // is still view-only.

  function hasPublishedDocs(fac) {
    const dl = fac.download || {};
    if (dl.downloaded && (dl.file_count || 0) > 0) return true;
    const loc = (fac.sheet_support && fac.sheet_support.docs_local) || null;
    if (loc && loc.downloaded && (loc.file_count || 0) > 0) return true;
    return false;
  }

  function filesBlob(files) {
    if (!Array.isArray(files) || !files.length) return "";
    return files
      .map((f) => `${f.filename || ""} ${f.relative_path || ""}`)
      .join("\n");
  }

  function hasLocationCoords(fac) {
    const ss = fac.sheet_support || {};
    const c = (ss.coordinates == null ? "" : String(ss.coordinates)).trim();
    if (!c) return false;
    if (/^(n\/?a|none|null|-|—|\.|0)$/i.test(c)) return false;
    return true;
  }

  function hasLocationDocs(fac) {
    const dl = fac.download || {};
    if (LOC_FILE_RE.test(filesBlob(dl.files))) return true;
    const loc = (fac.sheet_support && fac.sheet_support.docs_local) || null;
    if (loc && LOC_FILE_RE.test(filesBlob(loc.files))) return true;
    return false;
  }

  /** Location information from catalog/docs only (no reviewer checklist). */
  function hasLocationInfo(fac) {
    return hasLocationCoords(fac) || hasLocationDocs(fac);
  }

  /**
   * Complete supporting docs for yellow: local files present and not flagged
   * needs_review. Reviewer Incomplete status is ignored for now.
   */
  function hasCompleteSupportingDocs(fac) {
    if (!hasPublishedDocs(fac)) return false;
    const dl = fac.download || {};
    if (dl.needs_review) return false;
    return true;
  }

  function redReason(fac) {
    if (hasPublishedDocs(fac) && !hasLocationInfo(fac)) return "missing_location";
    return window.hfepData.reasonKey(fac);
  }

  function reasonRank(key) {
    const i = REASON_ORDER.indexOf(key);
    return i >= 0 ? i : REASON_ORDER.length;
  }

  function classifyFlag(fac, _validations) {
    // Reviewer validations intentionally ignored until expert-review workflow
    // is re-enabled. Green cannot be reached from catalog data alone.
    const hasLoc = hasLocationInfo(fac);
    const complete = hasCompleteSupportingDocs(fac);

    if (hasLoc && complete) return "yellow";
    if (hasLoc) return "orange";
    return "red";
  }

  // --- Senate 2R movement aggregation (mirrors movements-tab.js) -------------

  function aggregateMovements(movJson) {
    movCache = new Map();
    annexOnlyCount = 0;
    annexOnlyPhp = 0;
    annexOnlyComp = { infra: 0, equipment: 0, motor_vehicle: 0 };
    if (!movJson || !Array.isArray(movJson.facility_movements)) return;
    for (const r of movJson.facility_movements) {
      if (!r.facility_code) {
        // Senate Annex A-3 insertions with no join to the DOH facility /
        // supporting-docs catalog — still part of the 2R program control.
        annexOnlyCount += 1;
        const amt = r.r2_php || 0;
        annexOnlyPhp += amt;
        annexOnlyComp.infra += r.r2_infra_php || 0;
        annexOnlyComp.equipment += r.r2_equipment_php || 0;
        annexOnlyComp.motor_vehicle += r.r2_motor_vehicle_php || 0;
        continue;
      }
      const prev = movCache.get(r.facility_code);
      if (!prev) {
        movCache.set(r.facility_code, {
          status: r.status || "",
          r2: r.r2_php || 0,
          scr: r.scr_php || 0,
          delta: r.delta_php || 0,
          // project-level 2R net components (null when unavailable)
          r2Infra: r.r2_infra_php ?? null,
          r2Equip: r.r2_equipment_php ?? null,
          r2Mv: r.r2_motor_vehicle_php ?? null,
        });
        continue;
      }
      const statuses = new Set([prev.status, r.status].filter(Boolean));
      prev.r2 += r.r2_php || 0;
      prev.scr += r.scr_php || 0;
      prev.delta += r.delta_php || 0;
      // Sum component fields when both rows carry them; otherwise mark
      // the component total unavailable (null) rather than guessing.
      const comp = (a, b) => (a == null || b == null ? null : a + b);
      prev.r2Infra = comp(prev.r2Infra, r.r2_infra_php ?? null);
      prev.r2Equip = comp(prev.r2Equip, r.r2_equipment_php ?? null);
      prev.r2Mv = comp(prev.r2Mv, r.r2_motor_vehicle_php ?? null);
      prev.status = statuses.has("added")
        ? "added"
        : statuses.has("raised")
          ? "raised"
          : statuses.has("reduced")
            ? "reduced"
            : statuses.has("dropped")
              ? "dropped"
              : prev.status;
    }
  }

  // Returns the aggregated Senate 2R movement for a facility, or null when the
  // facility has no surviving 2R amendment (absent, dropped at 2R, or zero net).
  function senate2rRecord(fac) {
    if (!movCache) return null;
    const mv = movCache.get(fac.facility_code);
    if (!mv) return null;
    if (mv.status === "dropped") return null; // dropped at 2R → reverted to GAB
    if (!mv.r2) return null; // no net 2R amendment
    return mv;
  }

  // SCR amendment over HGAB. Prefer catalog senate_total (same reconstruction
  // as Movements); fall back to annex scr_php for facilities only in movements.
  function scrAmendNet(fac) {
    const sen = (fac.budget && fac.budget.senate_total) || 0;
    if (sen) return sen;
    if (!movCache) return 0;
    const mv = movCache.get(fac.facility_code);
    return mv ? mv.scr || 0 : 0;
  }

  // Funded at Senate Committee Report: HGAB > 0 OR a non-zero SCR amendment.
  // Dropped-at-2R rows still count here — they were funded at SCR before the drop.
  function fundedAtScr(fac) {
    const gab = (fac.budget && fac.budget.gab_total) || 0;
    if (gab > 0) return true;
    return scrAmendNet(fac) !== 0;
  }

  // Funded at Senate 2R: the facility carries House GAB funding into 2R
  // (HGAB > 0), OR the Senate 2R amendment itself funds it (net ≠ 0).
  // A dropped-at-2R facility still has its House GAB amount — GAB > 0 keeps
  // it in scope via the first clause.
  function fundedAt2r(fac) {
    const gab = (fac.budget && fac.budget.gab_total) || 0;
    if (gab > 0) return true;
    return senate2rRecord(fac) !== null;
  }

  // --- Aggregation -----------------------------------------------------------

  function newBucket() {
    return {
      count: 0,
      nep: 0,
      gab: 0,
      houseCount: 0,
      houseGab: 0,
      scrCount: 0,
      scrGab: 0,
      scrNet: 0,
      scrProgram: 0,
      s2rCount: 0,
      s2rGab: 0,
      s2rNet: 0,
      s2rProgram: 0,
      // project-level (component) counts and amounts in the funded 2R scope
      projInfraCount: 0,
      projInfraNet: 0,
      projInfraProgram: 0,
      projEquipCount: 0,
      projEquipNet: 0,
      projEquipProgram: 0,
      projMvCount: 0,
      projMvNet: 0,
      projMvProgram: 0,
    };
  }

  function newTotals() {
    return {
      count: 0,
      nep: 0,
      gab: 0,
      houseCount: 0,
      houseGab: 0,
      scrCount: 0,
      scrGab: 0,
      scrNet: 0,
      scrProgram: 0,
      s2rCount: 0,
      s2rGab: 0,
      s2rNet: 0,
      s2rProgram: 0,
      projInfraCount: 0,
      projInfraNet: 0,
      projInfraProgram: 0,
      projEquipCount: 0,
      projEquipNet: 0,
      projEquipProgram: 0,
      projMvCount: 0,
      projMvNet: 0,
      projMvProgram: 0,
    };
  }

  function computeStats() {
    const facs = facsCache || [];
    const validations = lastValidations || {};
    const agg = {
      red: newBucket(),
      orange: newBucket(),
      yellow: newBucket(),
      green: newBucket(),
    };
    const totals = newTotals();
    const redReasons = {};
    const redReasonsScr = {};
    const redReasonsS2r = {};
    for (const fac of facs) {
      const fl = classifyFlag(fac, validations);
      const b = agg[fl];
      const nep = (fac.budget && fac.budget.nep_total) || 0;
      const gab = (fac.budget && fac.budget.gab_total) || 0;
      b.count += 1;
      b.nep += nep;
      b.gab += gab;
      if (gab > 0) {
        b.houseCount += 1;
        b.houseGab += gab;
      }
      const scrNet = scrAmendNet(fac);
      if (fundedAtScr(fac)) {
        b.scrCount += 1;
        b.scrGab += gab;
        b.scrNet += scrNet;
        b.scrProgram += gab + scrNet;
      }
      const mv = senate2rRecord(fac);
      if (fundedAt2r(fac)) {
        const r2net = mv ? mv.r2 : 0;
        b.s2rCount += 1;
        b.s2rGab += gab;
        b.s2rNet += r2net;
        b.s2rProgram += gab + r2net;
        // Project-level breakdown in the funded 2R scope: each funded
        // component (project) carries its GAB allocation plus its share of
        // the 2R net amendment.
        const items = Array.isArray(fac.budget_line_items) ? fac.budget_line_items : [];
        const gabComp = { infra: 0, equipment: 0, motor_vehicle: 0 };
        for (const li of items) {
          const g = (li && li.gab) || {};
          gabComp.infra += g.infra || 0;
          gabComp.equipment += g.equipment || 0;
          gabComp.motor_vehicle += g.motor_vehicle || 0;
        }
        const r2Comp = mv
          ? {
              infra: mv.r2Infra != null ? mv.r2Infra : 0,
              equipment: mv.r2Equip != null ? mv.r2Equip : 0,
              motor_vehicle: mv.r2Mv != null ? mv.r2Mv : 0,
            }
          : { infra: 0, equipment: 0, motor_vehicle: 0 };
        if (mv && (mv.r2Infra == null || mv.r2Equip == null)) {
          // Component breakdown unavailable (umbrella split): allocate the
          // net by GAB component share so project sums still reconcile.
          const gsum = gabComp.infra + gabComp.equipment + gabComp.motor_vehicle;
          if (gsum > 0 && r2net) {
            r2Comp.infra = (gabComp.infra / gsum) * r2net;
            r2Comp.equipment = (gabComp.equipment / gsum) * r2net;
            r2Comp.motor_vehicle = (gabComp.motor_vehicle / gsum) * r2net;
          } else if (r2net) {
            r2Comp.infra = r2net; // GAB has no components either → attribute to infra
          }
        }
        const addProj = (key, gabAmt, netAmt) => {
          const program = gabAmt + netAmt;
          if (program <= 0) return;
          b[key + "Count"] += 1;
          b[key + "Net"] += netAmt;
          b[key + "Program"] += program;
        };
        addProj("projInfra", gabComp.infra, r2Comp.infra);
        addProj("projEquip", gabComp.equipment, r2Comp.equipment);
        addProj("projMv", gabComp.motor_vehicle, r2Comp.motor_vehicle);
      }
      if (fl === "red") {
        const reason = redReason(fac);
        redReasons[reason] = (redReasons[reason] || 0) + 1;
        if (fundedAtScr(fac)) {
          redReasonsScr[reason] = (redReasonsScr[reason] || 0) + 1;
        }
        if (fundedAt2r(fac)) {
          redReasonsS2r[reason] = (redReasonsS2r[reason] || 0) + 1;
        }
      }
    }

    // Fold unmatched Annex A-3 insertions into 🔴 red for Senate 2R scope.
    // These lines are in the published 2R program control but were never on
    // the DOH facility / supporting-documents list (no catalog join) — treat
    // as no location info + no supporting docs.
    if (annexOnlyCount > 0 && annexOnlyPhp) {
      const b = agg.red;
      b.s2rCount += annexOnlyCount;
      b.s2rNet += annexOnlyPhp;
      b.s2rProgram += annexOnlyPhp; // HGAB=0 for pure Senate insertions
      redReasonsS2r.annex_only_unmatched =
        (redReasonsS2r.annex_only_unmatched || 0) + annexOnlyCount;
      redReasons.annex_only_unmatched =
        (redReasons.annex_only_unmatched || 0) + annexOnlyCount;
      const addAnnexProj = (key, netAmt) => {
        if (!netAmt) return;
        b[key + "Count"] += 1;
        b[key + "Net"] += netAmt;
        b[key + "Program"] += netAmt;
      };
      // One synthetic "project" per component with money (keeps component
      // program closer to control; count is component presence, not row count).
      addAnnexProj("projInfra", annexOnlyComp.infra);
      addAnnexProj("projEquip", annexOnlyComp.equipment);
      addAnnexProj("projMv", annexOnlyComp.motor_vehicle);
    }

    for (const b of Object.values(agg)) {
      totals.count += b.count;
      totals.nep += b.nep;
      totals.gab += b.gab;
      totals.houseCount += b.houseCount;
      totals.houseGab += b.houseGab;
      totals.scrCount += b.scrCount;
      totals.scrGab += b.scrGab;
      totals.scrNet += b.scrNet;
      totals.scrProgram += b.scrProgram;
      totals.s2rCount += b.s2rCount;
      totals.s2rGab += b.s2rGab;
      totals.s2rNet += b.s2rNet;
      totals.s2rProgram += b.s2rProgram;
      totals.projInfraCount += b.projInfraCount;
      totals.projInfraNet += b.projInfraNet;
      totals.projInfraProgram += b.projInfraProgram;
      totals.projEquipCount += b.projEquipCount;
      totals.projEquipNet += b.projEquipNet;
      totals.projEquipProgram += b.projEquipProgram;
      totals.projMvCount += b.projMvCount;
      totals.projMvNet += b.projMvNet;
      totals.projMvProgram += b.projMvProgram;
    }
    return {
      agg,
      totals,
      redReasons,
      redReasonsScr,
      redReasonsS2r,
      totalFacs: facs.length,
      annexOnlyCount,
      annexOnlyPhp,
    };
  }

  // --- Rendering -------------------------------------------------------------

  function flagCell(f) {
    return `<span class="fl-flag ${f.key}">${f.emoji} ${escapeHtml(f.label)}</span>`;
  }

  function legendHtml() {
    return (
      '<div class="fl-legend">' +
      FLAGS.map(
        (f) =>
          `<span class="fl-legend-item"><span class="fl-dot ${f.key}"></span>${escapeHtml(f.label)}</span>`
      ).join("") +
      "</div>"
    );
  }

  function stackedBarHtml(segments) {
    const total = segments.reduce((s, x) => s + Math.max(0, x.value), 0);
    const segs = segments
      .map((s) => {
        const w = total > 0 ? (Math.max(0, s.value) / total) * 100 : 0;
        return `<div class="fl-seg ${s.key}" style="width:${w.toFixed(2)}%" title="${escapeHtml(s.title)}"></div>`;
      })
      .join("");
    return `<div class="fl-stacked">${segs}</div>`;
  }

  function renderView() {
    const view = document.getElementById(VIEW_ID);
    if (!view) return;

    if (!facsCache) {
      view.innerHTML =
        '<div class="fl-container"><div class="fl-card">Loading facilities, budget movements, and live validations…</div></div>';
      return;
    }
    if (loadError) {
      view.innerHTML = `<div class="fl-container"><div class="fl-card">Could not load catalog data: ${escapeHtml(loadError)}</div></div>`;
      return;
    }

    const {
      agg,
      totals,
      redReasons,
      redReasonsScr,
      redReasonsS2r,
      annexOnlyCount: nAnnexOnly,
      annexOnlyPhp: phpAnnexOnly,
    } = computeStats();
    const totalFacs = facsCache.length;

    // KPI strip focuses on Senate 2R funded records
    const kpisHtml = FLAGS.map((f) => {
      const b = agg[f.key];
      return `
        <div class="fl-kpi ${f.key}">
          <span class="fl-kpi-label">${f.emoji} ${escapeHtml(f.label)}</span>
          <span class="fl-kpi-val">${b.s2rCount}</span>
          <span class="fl-kpi-sub">${b.s2rCount} of ${totals.s2rCount} funded Senate 2R records (${pct(b.s2rCount, totals.s2rCount)})</span>
          <span class="fl-kpi-sub">2R program ${fmtPhpShort(b.s2rProgram)} · 2R net ${fmtPhpShort(b.s2rNet)}</span>
        </div>`;
    }).join("");

    const defRows = FLAGS.map(
      (f) => `
      <tr>
        <td style="text-align:left">${flagCell(f)}</td>
        <td style="text-align:left">${escapeHtml(f.def)}</td>
        <td style="text-align:left" class="fl-muted">${escapeHtml(f.mapping)}</td>
      </tr>`
    ).join("");

    const allRows =
      FLAGS.map((f) => {
        const b = agg[f.key];
        return `
      <tr>
        <td>${flagCell(f)}</td>
        <td class="num">${b.count}</td>
        <td class="num">${pct(b.count, totalFacs)}</td>
        <td class="num">${fmtPhp(b.nep)}</td>
        <td class="num">${fmtPhp(b.gab)}</td>
      </tr>`;
      }).join("") +
      `<tr class="total-row">
        <td>Total</td>
        <td class="num">${totalFacs}</td>
        <td class="num">100.0%</td>
        <td class="num">${fmtPhp(totals.nep)}</td>
        <td class="num">${fmtPhp(totals.gab)}</td>
      </tr>`;

    const houseRows =
      FLAGS.map((f) => {
        const b = agg[f.key];
        return `
      <tr>
        <td>${flagCell(f)}</td>
        <td class="num">${b.houseCount}</td>
        <td class="num">${pct(b.houseCount, totals.houseCount)}</td>
        <td class="num">${fmtPhp(b.houseGab)}</td>
        <td class="num">${pct(b.houseGab, totals.houseGab)}</td>
      </tr>`;
      }).join("") +
      `<tr class="total-row">
        <td>Total</td>
        <td class="num">${totals.houseCount}</td>
        <td class="num">100.0%</td>
        <td class="num">${fmtPhp(totals.houseGab)}</td>
        <td class="num">100.0%</td>
      </tr>`;

    const scrRows =
      FLAGS.map((f) => {
        const b = agg[f.key];
        return `
      <tr>
        <td>${flagCell(f)}</td>
        <td class="num">${b.scrCount}</td>
        <td class="num">${pct(b.scrCount, totals.scrCount)}</td>
        <td class="num">${fmtPhp(b.scrGab)}</td>
        <td class="num">${fmtPhp(b.scrNet)}</td>
        <td class="num">${fmtPhp(b.scrProgram)}</td>
        <td class="num">${pct(b.scrProgram, totals.scrProgram)}</td>
      </tr>`;
      }).join("") +
      `<tr class="total-row">
        <td>Total</td>
        <td class="num">${totals.scrCount}</td>
        <td class="num">100.0%</td>
        <td class="num">${fmtPhp(totals.scrGab)}</td>
        <td class="num">${fmtPhp(totals.scrNet)}</td>
        <td class="num">${fmtPhp(totals.scrProgram)}</td>
        <td class="num">100.0%</td>
      </tr>`;

    const s2rRows =
      FLAGS.map((f) => {
        const b = agg[f.key];
        return `
      <tr>
        <td>${flagCell(f)}</td>
        <td class="num">${b.s2rCount}</td>
        <td class="num">${pct(b.s2rCount, totals.s2rCount)}</td>
        <td class="num">${fmtPhp(b.s2rGab)}</td>
        <td class="num">${fmtPhp(b.s2rNet)}</td>
        <td class="num">${fmtPhp(b.s2rProgram)}</td>
        <td class="num">${pct(b.s2rProgram, totals.s2rProgram)}</td>
      </tr>`;
      }).join("") +
      `<tr class="total-row">
        <td>Total</td>
        <td class="num">${totals.s2rCount}</td>
        <td class="num">100.0%</td>
        <td class="num">${fmtPhp(totals.s2rGab)}</td>
        <td class="num">${fmtPhp(totals.s2rNet)}</td>
        <td class="num">${fmtPhp(totals.s2rProgram)}</td>
        <td class="num">100.0%</td>
      </tr>`;

    // Project-level rows: each funded component (infra / equipment / MV)
    // counts as its own project record, flagged like its parent facility.
    // Project amount = GAB component allocation + its 2R net amendment.
    const projRows =
      FLAGS.map((f) => {
        const b = agg[f.key];
        return `
      <tr>
        <td>${flagCell(f)}</td>
        <td class="num">${b.projInfraCount}</td>
        <td class="num">${fmtPhp(b.projInfraProgram)}</td>
        <td class="num">${b.projEquipCount}</td>
        <td class="num">${fmtPhp(b.projEquipProgram)}</td>
        <td class="num">${b.projMvCount}</td>
        <td class="num">${fmtPhp(b.projMvProgram)}</td>
        <td class="num">${b.projInfraCount + b.projEquipCount + b.projMvCount}</td>
        <td class="num">${fmtPhp(b.projInfraProgram + b.projEquipProgram + b.projMvProgram)}</td>
      </tr>`;
      }).join("") +
      `<tr class="total-row">
        <td>Total</td>
        <td class="num">${totals.projInfraCount}</td>
        <td class="num">${fmtPhp(totals.projInfraProgram)}</td>
        <td class="num">${totals.projEquipCount}</td>
        <td class="num">${fmtPhp(totals.projEquipProgram)}</td>
        <td class="num">${totals.projMvCount}</td>
        <td class="num">${fmtPhp(totals.projMvProgram)}</td>
        <td class="num">${totals.projInfraCount + totals.projEquipCount + totals.projMvCount}</td>
        <td class="num">${fmtPhp(totals.projInfraProgram + totals.projEquipProgram + totals.projMvProgram)}</td>
      </tr>`;

    const countBar = stackedBarHtml(
      FLAGS.map((f) => ({
        key: f.key,
        value: agg[f.key].count,
        title: `${f.label}: ${agg[f.key].count} facilities`,
      }))
    );
    const gabBar = stackedBarHtml(
      FLAGS.map((f) => ({
        key: f.key,
        value: Math.max(0, agg[f.key].gab),
        title: `${f.label} HGAB: ${fmtPhpShort(agg[f.key].gab)}`,
      }))
    );
    const houseBar = stackedBarHtml(
      FLAGS.map((f) => ({
        key: f.key,
        value: Math.max(0, agg[f.key].houseGab),
        title: `${f.label} HGAB: ${fmtPhpShort(agg[f.key].houseGab)}`,
      }))
    );
    const scrCountBar = stackedBarHtml(
      FLAGS.map((f) => ({
        key: f.key,
        value: agg[f.key].scrCount,
        title: `${f.label}: ${agg[f.key].scrCount} funded SCR records`,
      }))
    );
    const scrBar = stackedBarHtml(
      FLAGS.map((f) => ({
        key: f.key,
        value: Math.max(0, agg[f.key].scrProgram),
        title: `${f.label} SCR program: ${fmtPhpShort(agg[f.key].scrProgram)}`,
      }))
    );
    const s2rCountBar = stackedBarHtml(
      FLAGS.map((f) => ({
        key: f.key,
        value: agg[f.key].s2rCount,
        title: `${f.label}: ${agg[f.key].s2rCount} funded 2R records`,
      }))
    );
    const s2rBar = stackedBarHtml(
      FLAGS.map((f) => ({
        key: f.key,
        value: Math.max(0, agg[f.key].s2rProgram),
        title: `${f.label} 2R program: ${fmtPhpShort(agg[f.key].s2rProgram)}`,
      }))
    );

    const formatRedBits = (reasons) =>
      Object.entries(reasons)
        .sort((a, b) => b[1] - a[1] || reasonRank(a[0]) - reasonRank(b[0]))
        .map(([k, v]) => `${REASON_LABELS[k] || window.hfepData.reasonLabel(k).label}: ${v}`)
        .join(" · ");
    const redBitsScr = formatRedBits(redReasonsScr);
    const redBits = formatRedBits(redReasonsS2r);

    // Cross-stage matrix: counts + program allocations by flag for HGAB / SCR / 2R.
    const stageDefs = [
      {
        key: "hgab",
        label: "House GAB",
        countOf: (b) => b.houseCount,
        amtOf: (b) => b.houseGab,
        totalCount: totals.houseCount,
        totalAmt: totals.houseGab,
        amtLabel: "HGAB",
      },
      {
        key: "scr",
        label: "Senate SCR",
        countOf: (b) => b.scrCount,
        amtOf: (b) => b.scrProgram,
        totalCount: totals.scrCount,
        totalAmt: totals.scrProgram,
        amtLabel: "SCR program",
      },
      {
        key: "s2r",
        label: "Senate 2R",
        countOf: (b) => b.s2rCount,
        amtOf: (b) => b.s2rProgram,
        totalCount: totals.s2rCount,
        totalAmt: totals.s2rProgram,
        amtLabel: "2R program",
      },
    ];

    const stageCol = (s, extra = "") =>
      `fl-col-${s.key}${extra ? " " + extra : ""}`;
    const stagePairCells = (s, v1, v2) =>
      `<td class="num ${stageCol(s, "fl-col-group-start")}">${v1}</td>` +
      `<td class="num ${stageCol(s)}">${v2}</td>`;

    const stageCountRows =
      FLAGS.map((f) => {
        const b = agg[f.key];
        const cells = stageDefs
          .map((s) => {
            const n = s.countOf(b);
            return stagePairCells(s, n, pct(n, s.totalCount));
          })
          .join("");
        return `<tr><td>${flagCell(f)}</td>${cells}</tr>`;
      }).join("") +
      `<tr class="total-row"><td>Total</td>${stageDefs
        .map((s) => stagePairCells(s, s.totalCount, "100.0%"))
        .join("")}</tr>`;

    const stageAmtRows =
      FLAGS.map((f) => {
        const b = agg[f.key];
        const cells = stageDefs
          .map((s) => {
            const a = s.amtOf(b);
            return stagePairCells(s, fmtPhp(a), pct(a, s.totalAmt));
          })
          .join("");
        return `<tr><td>${flagCell(f)}</td>${cells}</tr>`;
      }).join("") +
      `<tr class="total-row"><td>Total</td>${stageDefs
        .map((s) => stagePairCells(s, fmtPhp(s.totalAmt), "100.0%"))
        .join("")}</tr>`;

    const stageSummaryRows = stageDefs
      .map((s) => {
        const redN = s.countOf(agg.red);
        const redA = s.amtOf(agg.red);
        return `<tr class="fl-stage-row-${s.key}">
          <td style="text-align:left"><span class="fl-stage-badge ${s.key}">${escapeHtml(s.label)}</span></td>
          <td class="num">${s.totalCount}</td>
          <td class="num">${fmtPhp(s.totalAmt)}</td>
          <td class="num">${redN}</td>
          <td class="num">${pct(redN, s.totalCount)}</td>
          <td class="num">${fmtPhp(redA)}</td>
          <td class="num">${pct(redA, s.totalAmt)}</td>
        </tr>`;
      })
      .join("");

    const stageCountBars = stageDefs
      .map(
        (s) => `
      <div class="fl-bar-block fl-stage-${s.key}">
        <span class="fl-bar-label"><span class="fl-stage-badge ${s.key}">${escapeHtml(s.label)}</span> · by count</span>
        ${stackedBarHtml(
          FLAGS.map((f) => ({
            key: f.key,
            value: s.countOf(agg[f.key]),
            title: `${f.label}: ${s.countOf(agg[f.key])} of ${s.totalCount}`,
          }))
        )}
      </div>`
      )
      .join("");

    const stageAmtBars = stageDefs
      .map(
        (s) => `
      <div class="fl-bar-block fl-stage-${s.key}">
        <span class="fl-bar-label"><span class="fl-stage-badge ${s.key}">${escapeHtml(s.label)}</span> · by ${escapeHtml(s.amtLabel)}</span>
        ${stackedBarHtml(
          FLAGS.map((f) => ({
            key: f.key,
            value: Math.max(0, s.amtOf(agg[f.key])),
            title: `${f.label}: ${fmtPhpShort(s.amtOf(agg[f.key]))}`,
          }))
        )}
      </div>`
      )
      .join("");

    const stageGroupHeaders = (labels) =>
      stageDefs
        .map(
          (s, i) =>
            `<th colspan="2" class="${stageCol(s, "fl-col-group-start")}"><span class="fl-stage-badge ${s.key}">${escapeHtml(labels[i])}</span></th>`
        )
        .join("");
    const stageSubHeaders = (a, b) =>
      stageDefs
        .map(
          (s) =>
            `<th class="${stageCol(s, "fl-col-group-start")}">${a}</th><th class="${stageCol(s)}">${b}</th>`
        )
        .join("");

    const stageLadderHtml = `
      <div class="fl-card">
        <div class="fl-card-title">
          <h3>Flags by Stage — Counts &amp; Allocations (HGAB → SCR → 2R)</h3>
          <span class="fl-pill red">Red share of 2R program: ${pct(agg.red.s2rProgram, totals.s2rProgram)}</span>
        </div>
        <p class="fl-card-sub">
          Same facility flag at every stage; only the funded set and program amount change.
          HGAB amount = House GAB · SCR / 2R amounts = program (HGAB + stage amendment).
        </p>
        <p class="fl-stage-legend">
          <span class="fl-stage-badge hgab">House GAB</span>
          <span class="fl-stage-badge scr">Senate SCR</span>
          <span class="fl-stage-badge s2r">Senate 2R</span>
        </p>
        <div class="fl-table-wrap">
          <table class="fl-table fl-stage-summary">
            <thead>
              <tr>
                <th style="text-align:left">Stage</th>
                <th>Funded count</th>
                <th>Program / alloc</th>
                <th>Red count</th>
                <th>Red count %</th>
                <th>Red amount</th>
                <th>Red amount %</th>
              </tr>
            </thead>
            <tbody>${stageSummaryRows}</tbody>
          </table>
        </div>
        <div class="fl-table-wrap" style="margin-top:12px">
          <table class="fl-table fl-stage-matrix">
            <thead>
              <tr>
                <th style="text-align:left">Flag · Counts</th>
                ${stageGroupHeaders(["House GAB", "Senate SCR", "Senate 2R"])}
              </tr>
              <tr>
                <th style="text-align:left"></th>
                ${stageSubHeaders("Count", "Share")}
              </tr>
            </thead>
            <tbody>${stageCountRows}</tbody>
          </table>
        </div>
        <div class="fl-table-wrap" style="margin-top:12px">
          <table class="fl-table fl-stage-matrix">
            <thead>
              <tr>
                <th style="text-align:left">Flag · Allocations</th>
                ${stageGroupHeaders(["House GAB (alloc)", "Senate SCR (program)", "Senate 2R (program)"])}
              </tr>
              <tr>
                <th style="text-align:left"></th>
                ${stageSubHeaders("Amount", "Share")}
              </tr>
            </thead>
            <tbody>${stageAmtRows}</tbody>
          </table>
        </div>
        <div class="fl-bars" style="margin-top:12px">
          ${stageCountBars}
          ${stageAmtBars}
        </div>
        ${legendHtml()}
      </div>`;

    const scrIntro =
      `Funded at Senate Committee Report = House GAB-funded facilities <strong>or</strong> facilities with a non-zero SCR amendment ` +
      `(signed catalog amendment, else annex <code>scr_php</code>): <strong>${totals.scrCount}</strong> of ${totalFacs}. ` +
      `Dropped-at-2R rows remain in SCR scope. Program = HGAB + SCR amendment.`;

    const annexNote =
      nAnnexOnly > 0
        ? ` Includes <strong>${nAnnexOnly}</strong> Annex A-3–only insertions (${fmtPhpShort(phpAnnexOnly)}) with no join to the DOH facility / supporting-documents catalog — scored 🔴 red (no location info + no supporting docs) and folded into the 2R program so totals reconcile to HGAB + Annex A-3 (~₱18.1B).`
        : "";
    const s2rIntro = movCache
      ? `Funded at Senate 2R = House GAB-funded catalog facilities <strong>or</strong> surviving Annex A-3 net amendments (dropped-at-2R rows revert to GAB): <strong>${totals.s2rCount}</strong> funded records (${totalFacs} catalog facilities${nAnnexOnly ? ` + ${nAnnexOnly} annex-only` : ""}).${annexNote}`
      : "Senate 2R movement data is unavailable (hfep_movements.json not served by the API).";

    view.innerHTML = `
      <div class="fl-container">
        <div class="fl-header">
          <div>
            <h2>HFEP 2027 — Supporting Document Flag Overview</h2>
            <p>
              Same supporting-document flags rolled across the budget stage ladder
              <strong>House GAB → Senate SCR → Senate 2R</strong>.
              Primary KPIs focus on the final <strong>Senate 2nd Reading</strong> program
              (House GAB-funded facilities plus surviving Annex A-3 amendments). Documents count when on disk from the
              primary Drive pack <em>or</em> a CHD registry docs folder. Flags are scored from location + local docs only (reviewer validations ignored for now).
            </p>
          </div>
          <button type="button" class="fl-refresh-btn" id="fl-refresh-btn">Refresh Live Validations</button>
        </div>

        ${stageLadderHtml}

        <div class="fl-kpi-grid">${kpisHtml}</div>

        <div class="fl-card">
          <div class="fl-card-title">
            <h3>Senate 2nd Reading (Annex A-3) — Supporting Document Flags · Amount (Count)</h3>
            <span class="fl-pill red">Red: ${pct(agg.red.s2rProgram, totals.s2rProgram)} of 2R program</span>
          </div>
          <p class="fl-card-sub">
            ${s2rIntro} HGAB = House GAB allocation carried into 2R · Net = Annex A-3 amendment over HGAB · Program = HGAB + net.
          </p>
          <div class="fl-table-wrap">
            <table class="fl-table">
              <thead>
                <tr>
                  <th style="text-align:left">Flag</th>
                  <th>Count</th>
                  <th>Share</th>
                  <th>HGAB</th>
                  <th>2R Net Amount</th>
                  <th>2R Program (HGAB + Net)</th>
                  <th>Program Share</th>
                </tr>
              </thead>
              <tbody>${s2rRows}</tbody>
            </table>
          </div>
          <div class="fl-bars">
            <div class="fl-bar-block">
              <span class="fl-bar-label">By funded 2R record count</span>
              ${s2rCountBar}
            </div>
            <div class="fl-bar-block">
              <span class="fl-bar-label">By 2R program amount</span>
              ${s2rBar}
            </div>
          </div>
          ${legendHtml()}
          ${redBits ? `<p class="fl-footnote"><strong>Red composition (funded 2R scope):</strong> ${redBits}</p>` : ""}
          ${
            nAnnexOnly
              ? `<p class="fl-footnote"><strong>Annex A-3 unmatched (in 🔴):</strong> ${nAnnexOnly} Senate insertions not on the DOH supporting-documents / facility catalog — ${fmtPhp(phpAnnexOnly)}. CSV: <code>data/senate_2nd_reading/outputs/annex_only_unmatched_2r.csv</code>.</p>`
              : ""
          }
        </div>

        <div class="fl-card">
          <div class="fl-card-title">
            <h3>Senate Committee Report (SCR) — Supporting Document Flags · Amount (Count)</h3>
            <span class="fl-pill red">Red: ${pct(agg.red.scrProgram, totals.scrProgram)} of SCR program</span>
          </div>
          <p class="fl-card-sub">
            ${scrIntro} HGAB = House allocation carried into SCR · Net = Senate SCR amendment over HGAB · Program = HGAB + net.
          </p>
          <div class="fl-table-wrap">
            <table class="fl-table">
              <thead>
                <tr>
                  <th style="text-align:left">Flag</th>
                  <th>Count</th>
                  <th>Share</th>
                  <th>HGAB</th>
                  <th>SCR Net Amount</th>
                  <th>SCR Program (HGAB + Net)</th>
                  <th>Program Share</th>
                </tr>
              </thead>
              <tbody>${scrRows}</tbody>
            </table>
          </div>
          <div class="fl-bars">
            <div class="fl-bar-block">
              <span class="fl-bar-label">By funded SCR record count</span>
              ${scrCountBar}
            </div>
            <div class="fl-bar-block">
              <span class="fl-bar-label">By SCR program amount</span>
              ${scrBar}
            </div>
          </div>
          ${legendHtml()}
          ${redBitsScr ? `<p class="fl-footnote"><strong>Red composition (funded SCR scope):</strong> ${redBitsScr}</p>` : ""}
        </div>

        <div class="fl-card">
          <div class="fl-card-title">
            <h3>Senate 2R Projects — Flags by Component (Infrastructure / Equipment / Motor Vehicle) · Amount (Count)</h3>
            <span class="fl-pill red">Red: ${pct(agg.red.projInfraProgram + agg.red.projEquipProgram + agg.red.projMvProgram, totals.projInfraProgram + totals.projEquipProgram + totals.projMvProgram)} of 2R program by project</span>
          </div>
          <p class="fl-card-sub">
            Funded Senate 2R records broken down into their component <strong>projects</strong> (infrastructure / medical
            equipment / motor vehicle): each component counts as one project record carrying its parent facility's flag.
            Project amount = component GAB allocation + its Annex A-3 net amendment.
            <strong>${totals.projInfraCount + totals.projEquipCount + totals.projMvCount}</strong> funded project records across
            ${totals.s2rCount} funded facilities; project program sums to ${fmtPhp(totals.projInfraProgram + totals.projEquipProgram + totals.projMvProgram)} —
            reconciles with the ${fmtPhp(totals.s2rProgram)} facility-level total (± small rounding / unclassified components).
          </p>
          <div class="fl-table-wrap">
            <table class="fl-table">
              <thead>
                <tr>
                  <th style="text-align:left">Flag</th>
                  <th>Infra Projects</th>
                  <th>Infra Program</th>
                  <th>Equipment Projects</th>
                  <th>Equipment Program</th>
                  <th>MV Projects</th>
                  <th>MV Program</th>
                  <th>All Projects</th>
                  <th>Total Program</th>
                </tr>
              </thead>
              <tbody>${projRows}</tbody>
            </table>
          </div>
          ${legendHtml()}
          <p class="fl-footnote">
            Projects = funded components per facility (infrastructure / medical equipment / motor vehicle) from the
            COMP-FINAL workbook GAB allocation plus the Annex A-3 per-component amendment. A facility with both
            infrastructure and equipment funding counts two project records. Component 2R amendments unavailable for
            umbrella-split annex rows are allocated by the facility's GAB component share; amounts attributed to
            infrastructure when no component breakdown exists.
          </p>
        </div>

        <div class="fl-grid-2">
          <div class="fl-card">
            <div class="fl-card-title">
              <h3>House — HREP-GAB · Amount (Count)</h3>
              <span class="fl-pill red">Red: ${pct(agg.red.houseGab, totals.houseGab)} of HGAB amount</span>
            </div>
            <p class="fl-card-sub">
              Facilities funded in the House-approved GAB (HGAB &gt; 0):
              <strong>${totals.houseCount}</strong> of ${totalFacs}. Amount = HGAB allocation.
            </p>
            <div class="fl-table-wrap">
              <table class="fl-table">
                <thead>
                  <tr>
                    <th style="text-align:left">Flag</th>
                    <th>Count</th>
                    <th>Share</th>
                    <th>HGAB Amount</th>
                    <th>Amount Share</th>
                  </tr>
                </thead>
                <tbody>${houseRows}</tbody>
              </table>
            </div>
            <div class="fl-bar-block">
              <span class="fl-bar-label">By HGAB amount</span>
              ${houseBar}
            </div>
            ${legendHtml()}
          </div>

          <div class="fl-card">
            <div class="fl-card-title">
              <h3>All Facilities — Amount (Count)</h3>
              <span class="fl-pill red">Red: ${pct(agg.red.count, totalFacs)} of facilities</span>
            </div>
            <p class="fl-card-sub">
              All ${totalFacs} catalog facilities (context). NEP = executive proposal · HGAB = House-approved GAB.
            </p>
            <div class="fl-table-wrap">
              <table class="fl-table">
                <thead>
                  <tr>
                    <th style="text-align:left">Flag</th>
                    <th>Count</th>
                    <th>Share</th>
                    <th>NEP Amount</th>
                    <th>HGAB Amount</th>
                  </tr>
                </thead>
                <tbody>${allRows}</tbody>
              </table>
            </div>
            <div class="fl-bars">
              <div class="fl-bar-block">
                <span class="fl-bar-label">By facility count</span>
                ${countBar}
              </div>
              <div class="fl-bar-block">
                <span class="fl-bar-label">By HGAB amount</span>
                ${gabBar}
              </div>
            </div>
            ${legendHtml()}
          </div>
        </div>

        <div class="fl-card">
          <div class="fl-card-title">
            <h3>Supporting Document Flags · Definitions</h3>
          </div>
          <div class="fl-table-wrap">
            <table class="fl-table">
              <thead>
                <tr>
                  <th style="text-align:left">Flag</th>
                  <th style="text-align:left">Definition</th>
                  <th style="text-align:left">Applied mapping (this catalog)</th>
                </tr>
              </thead>
              <tbody>${defRows}</tbody>
            </table>
          </div>
        </div>

        <p class="fl-footnote">
          Stage ladder: HGAB = House-approved GAB · SCR Program = HGAB + Senate Committee Report amendment
          (<code>senate_total</code> / annex <code>scr_php</code>) · 2R Program = HGAB + Annex A-3 net ·
          NEP = National Expenditure Program proposal.
          Flag colors are facility-level (location + local docs; reviewer validations ignored for now);
          only the funded set and amounts change by stage.
          press "Refresh Live Validations" after reviewing facilities.
        </p>
      </div>
    `;

    const refreshBtn = view.querySelector("#fl-refresh-btn");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => refreshValidations());
    }
  }

  // --- Data loading ----------------------------------------------------------

  async function ensureDataLoaded() {
    if (facsCache) return;
    try {
      const { catalog, movements } = window.hfepData;
      facsCache = catalog.facilities;
      if (movements) aggregateMovements(movements);
    } catch (err) {
      loadError = String(err);
    }
    if (isActive) renderView();
  }

  async function refreshValidations() {
    try {
      const res = await fetch("/api/validations", { credentials: "same-origin" });
      if (!res.ok) return;
      lastValidations = await res.json();
    } catch {
      // ignore network errors
    }
    if (isActive) renderView();
  }

  // --- Tab injection plumbing (same pattern as movements/coverage tabs) ------

  function getAppShell() {
    return document.querySelector(".app-shell");
  }

  function setOtherViewsHidden(hidden) {
    const shell = getAppShell();
    if (!shell) return;
    for (const child of shell.children) {
      if (child.classList.contains("topbar") || child.id === VIEW_ID) continue;
      child.classList.toggle("fl-hidden", hidden);
    }
  }

  function ensureView() {
    const shell = getAppShell();
    if (!shell) return null;
    let view = document.getElementById(VIEW_ID);
    if (!view) {
      view = document.createElement("div");
      view.id = VIEW_ID;
      view.className = "fl-hidden";
      shell.appendChild(view);
    }
    return view;
  }

  function activateFlags(navTabs, btn) {
    isActive = true;
    const view = ensureView();
    if (!view) return;
    for (const tab of navTabs.querySelectorAll(".nav-tab")) {
      tab.classList.remove("active");
    }
    btn.classList.add("active");
    setOtherViewsHidden(true);
    view.classList.remove("fl-hidden");
    renderView();
    ensureDataLoaded();
    refreshValidations();
  }

  function deactivateFlags(navTabs, clickedTab) {
    if (!isActive) return;
    isActive = false;
    const view = document.getElementById(VIEW_ID);
    if (view) view.classList.add("fl-hidden");
    setOtherViewsHidden(false);
    const flBtn = navTabs.querySelector(`[${TAB_ATTR}]`);
    if (flBtn) flBtn.classList.remove("active");
    if (clickedTab) clickedTab.classList.add("active");
  }

  function injectTab() {
    const navTabs = document.querySelector(".topbar .nav-tabs");
    if (!navTabs) return;
    if (navTabs.querySelector(`[${TAB_ATTR}]`)) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nav-tab";
    btn.setAttribute(TAB_ATTR, "true");
    btn.textContent = "Flag Overview";

    const tabs = Array.from(navTabs.querySelectorAll(".nav-tab"));
    const aboutTab = tabs.find((t) => t.textContent.trim().toLowerCase() === "about");
    if (aboutTab) {
      navTabs.insertBefore(btn, aboutTab);
    } else {
      navTabs.appendChild(btn);
    }

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      activateFlags(navTabs, btn);
    });

    navTabs.addEventListener(
      "click",
      (e) => {
        const tab = e.target.closest(".nav-tab");
        if (!tab || tab.hasAttribute(TAB_ATTR)) return;
        deactivateFlags(navTabs, tab);
      },
      true
    );
  }

  const observer = new MutationObserver(() => {
    injectTab();
  });

  function start() {
    const root = document.getElementById("root") || document.body;
    observer.observe(root, { childList: true, subtree: true });
    injectTab();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
