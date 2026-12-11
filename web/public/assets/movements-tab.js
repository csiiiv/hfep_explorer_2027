(() => {
  const TAB_ATTR = "data-hfep-movements-tab";
  const VIEW_ID = "hfep-movements-view";
  let isActive = false;
  let rowsCache = null;
  let movements2rCache = null; // facility_code -> 2R movement record from /api/movements

  const state = {
    search: "",
    region: "all",
    hgabStatus: "all",
    senateStatus: "all",
    r2Status: "all",
    sort: "net_desc",
    limit: 100,
  };

  const STATUS_LIST = ["unchanged", "increased", "decreased", "dropped", "inserted"];
  const STATUS_LABELS = {
    unchanged: "Unchanged",
    increased: "Increased",
    decreased: "Decreased",
    dropped: "Dropped",
    inserted: "Inserted",
    baseline: "Baseline",
    none: "Not Funded",
  };

  // SCR → 2R movement statuses (from the annex collation)
  const R2_STATUS_LIST = ["added", "raised", "reduced", "dropped2r", "same", "renamed", "split", "realigned"];
  const R2_STATUS_LABELS = {
    added: "Added at 2R",
    raised: "Raised",
    reduced: "Reduced",
    // Senate annexes are amendment-only: dropping a SCR line removes that
    // Senate change, so the facility reverts to the House GAB amount.
    dropped2r: "Dropped from SCR · Reverted to GAB",
    same: "Same",
    renamed: "Renamed",
    split: "Split",
    realigned: "Realigned",
    none: "Not in Annex",
  };

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtPhp(n) {
    const val = Number(n || 0);
    const sign = val < 0 ? "-" : "";
    return sign + "₱" + Math.abs(val).toLocaleString("en-PH");
  }

  function fmtPhpSigned(n) {
    const val = Number(n || 0);
    if (val === 0) return "₱0";
    return (val > 0 ? "+" : "-") + "₱" + Math.abs(val).toLocaleString("en-PH");
  }

  function fmtPhpShort(n) {
    const val = Number(n || 0);
    const sign = val < 0 ? "-" : "";
    const abs = Math.abs(val);
    if (abs >= 1e9) return sign + "₱" + (abs / 1e9).toFixed(3) + "B";
    if (abs >= 1e6) return sign + "₱" + (abs / 1e6).toFixed(2) + "M";
    if (abs >= 1e3) return sign + "₱" + (abs / 1e3).toFixed(0) + "K";
    return sign + "₱" + abs.toLocaleString("en-PH");
  }

  function classifyTransition(prev, curr) {
    if (prev === 0 && curr === 0) return "none";
    if (prev === 0 && curr > 0) return "inserted";
    if (prev > 0 && curr === 0) return "dropped";
    if (curr > prev) return "increased";
    if (curr < prev) return "decreased";
    return "unchanged";
  }

  function buildRow(fac) {
    const items = Array.isArray(fac.budget_line_items) ? fac.budget_line_items : [];
    let nepTotal = 0;
    let gabTotal = 0;
    let senateAmendTotal = 0;

    const lineItems = items.map((it) => {
      const nep = it.nep || { infra: 0, equipment: 0, motor_vehicle: 0, total: 0 };
      const gab = it.gab || { infra: 0, equipment: 0, motor_vehicle: 0, total: 0 };
      const senAmend = it.senate || { infra: 0, equipment: 0, motor_vehicle: 0, total: 0 };
      // Reconstructed Senate Committee Report = HGAB + Senate amendment
      const scr = {
        infra: (gab.infra || 0) + (senAmend.infra || 0),
        equipment: (gab.equipment || 0) + (senAmend.equipment || 0),
        motor_vehicle: (gab.motor_vehicle || 0) + (senAmend.motor_vehicle || 0),
        total: (gab.total || 0) + (senAmend.total || 0),
      };
      nepTotal += nep.total || 0;
      gabTotal += gab.total || 0;
      senateAmendTotal += senAmend.total || 0;
      return {
        category: it.category || fac.category || "",
        subcategory: it.subcategory || fac.subcategory || "",
        nep,
        gab,
        senAmend,
        scr,
      };
    });

    if (items.length === 0 && fac.budget) {
      nepTotal = fac.budget.nep_total || 0;
      gabTotal = fac.budget.gab_total || 0;
      senateAmendTotal = fac.budget.senate_total || 0;
    }

    const scrTotal = gabTotal + senateAmendTotal;
    const hgabDelta = gabTotal - nepTotal;
    const senateDelta = scrTotal - gabTotal; // equals senateAmendTotal
    const netChange = scrTotal - nepTotal;

    const nepStatus = nepTotal > 0 ? "baseline" : "none";
    const hgabStatus = classifyTransition(nepTotal, gabTotal);
    const senateStatus = classifyTransition(gabTotal, scrTotal);

    // Senate 2nd Reading (Annex A-3) record, if this facility is in the
    // SCR → 2R collation. r2php = the 2R net change over House GAB.
    const mv = movements2rCache ? movements2rCache.get(fac.facility_code) || null : null;
    const r2Status = mv
      ? mv.status === "dropped"
        ? "dropped2r"
        : mv.status
      : "none";
    const r2AmendTotal = mv ? mv.r2_php || 0 : 0;
    const scrAmendFromMovements = mv ? mv.scr_php || 0 : 0;
    const r2Delta = mv ? (mv.delta_php || 0) : 0; // 2R amendment vs SCR amendment
    // Reconstructed 2R program amount = HGAB + 2R net change
    const r2ProgramTotal = gabTotal + r2AmendTotal;

    return {
      code: fac.facility_code || "",
      name: fac.facility || "",
      region: fac.region || "",
      province: fac.province || "",
      category: fac.category || "",
      nepTotal,
      gabTotal,
      senateAmendTotal,
      scrTotal,
      hgabDelta,
      senateDelta,
      netChange,
      nepStatus,
      hgabStatus,
      senateStatus,
      r2Status,
      r2AmendTotal,
      scrAmendFromMovements,
      r2Delta,
      r2ProgramTotal,
      r2Pages: mv ? [mv.scr_page, mv.r2_page].filter(Boolean).join(" / ") : "",
      lineItems,
      searchBlob: `${fac.facility_code || ""} ${fac.facility || ""} ${fac.region || ""} ${fac.province || ""} ${fac.category || ""} ${mv ? mv.annex_name || "" : ""}`.toLowerCase(),
    };
  }

  function renderSubItems(lineItems, stageKey, prevStageKey) {
    const items =
      lineItems && lineItems.length > 0
        ? lineItems
        : [{ category: "", [stageKey]: { infra: 0, equipment: 0, motor_vehicle: 0 } }];
    const multi = items.length > 1;
    const parts = [];
    const fields = [
      ["infra", "Infra"],
      ["equipment", "Equipment"],
      ["motor_vehicle", "Motor Vehicle"],
    ];
    for (const it of items) {
      const obj = it[stageKey] || { infra: 0, equipment: 0, motor_vehicle: 0 };
      const prevObj = prevStageKey ? it[prevStageKey] || { infra: 0, equipment: 0, motor_vehicle: 0 } : null;
      if (multi && it.category) {
        parts.push(`<div class="mv-subitem-cat">${escapeHtml(it.category)}</div>`);
      }
      for (const [key, label] of fields) {
        const val = Number(obj[key] || 0);
        const valClass = val === 0 ? "mv-subitem-val zero" : "mv-subitem-val";
        let deltaHtml = "";
        if (prevObj) {
          const prevVal = Number(prevObj[key] || 0);
          const diff = val - prevVal;
          if (diff !== 0) {
            const dClass = diff > 0 ? "pos" : "neg";
            deltaHtml = ` <span class="mv-delta ${dClass}">(${fmtPhpSigned(diff)})</span>`;
          }
        }
        parts.push(
          `<div class="mv-subitem-row"><span class="mv-subitem-label">${label}</span><span class="${valClass}">${fmtPhp(val)}${deltaHtml}</span></div>`
        );
      }
    }
    return `<div class="mv-subitems">${parts.join("")}</div>`;
  }

  function computeSummary(rows) {
    const totals = {
      nep: 0,
      gab: 0,
      senAmend: 0,
      scr: 0,
      net: 0,
      nepCount: 0,
      gabCount: 0,
      scrCount: 0,
      senAmendCount: 0,
      r2Amend: 0,
      r2Program: 0,
      r2Count: 0,
    };
    const byComp = {
      infra: { label: "Infrastructure", nep: 0, gab: 0, senAmend: 0, scr: 0, r2Amend: 0 },
      equipment: { label: "Equipment", nep: 0, gab: 0, senAmend: 0, scr: 0, r2Amend: 0 },
      motor_vehicle: { label: "Motor Vehicle", nep: 0, gab: 0, senAmend: 0, scr: 0, r2Amend: 0 },
    };
    const hgabCounts = {};
    const senateCounts = {};
    const r2Counts = {};
    for (const st of STATUS_LIST) {
      hgabCounts[st] = { count: 0, delta: 0 };
      senateCounts[st] = { count: 0, delta: 0 };
    }
    for (const st of R2_STATUS_LIST) {
      r2Counts[st] = { count: 0, delta: 0 };
    }
    for (const r of rows) {
      totals.nep += r.nepTotal;
      totals.gab += r.gabTotal;
      totals.senAmend += r.senateAmendTotal;
      totals.scr += r.scrTotal;
      totals.net += r.netChange;
      if (r.nepTotal > 0) totals.nepCount += 1;
      if (r.gabTotal > 0) totals.gabCount += 1;
      if (r.scrTotal > 0) totals.scrCount += 1;
      if (r.senateAmendTotal !== 0) totals.senAmendCount += 1;
      totals.r2Amend += r.r2AmendTotal;
      totals.r2Program += r.r2ProgramTotal;
      if (r.r2Status !== "none") totals.r2Count += 1;

      for (const it of r.lineItems || []) {
        for (const k of ["infra", "equipment", "motor_vehicle"]) {
          byComp[k].nep += Number(it.nep?.[k] || 0);
          byComp[k].gab += Number(it.gab?.[k] || 0);
          byComp[k].senAmend += Number(it.senAmend?.[k] || 0);
          byComp[k].scr += Number(it.scr?.[k] || 0);
        }
      }

      if (hgabCounts[r.hgabStatus]) {
        hgabCounts[r.hgabStatus].count += 1;
        hgabCounts[r.hgabStatus].delta += r.hgabDelta;
      }
      if (senateCounts[r.senateStatus]) {
        senateCounts[r.senateStatus].count += 1;
        senateCounts[r.senateStatus].delta += r.senateDelta;
      }
      if (r2Counts[r.r2Status]) {
        r2Counts[r.r2Status].count += 1;
        r2Counts[r.r2Status].delta += r.r2Delta;
      }
    }
    return { totals, byComp, hgabCounts, senateCounts, r2Counts };
  }

  function getFilteredRows() {
    if (!rowsCache) return [];
    const q = state.search.trim().toLowerCase();
    const filtered = rowsCache.filter((r) => {
      if (q && !r.searchBlob.includes(q)) return false;
      if (state.region !== "all" && r.region !== state.region) return false;
      if (state.hgabStatus !== "all" && r.hgabStatus !== state.hgabStatus) return false;
      if (state.senateStatus !== "all" && r.senateStatus !== state.senateStatus) return false;
      if (state.r2Status !== "all" && r.r2Status !== state.r2Status) return false;
      return true;
    });

    filtered.sort((a, b) => {
      switch (state.sort) {
        case "net_desc":
          return b.netChange - a.netChange || b.scrTotal - a.scrTotal;
        case "net_asc":
          return a.netChange - b.netChange || a.scrTotal - b.scrTotal;
        case "scr_desc":
          return b.scrTotal - a.scrTotal;
        case "r2_desc":
          return b.r2ProgramTotal - a.r2ProgramTotal || b.r2AmendTotal - a.r2AmendTotal;
        case "r2delta_desc":
          return Math.abs(b.r2Delta) - Math.abs(a.r2Delta) || b.r2Delta - a.r2Delta;
        case "gab_desc":
          return b.gabTotal - a.gabTotal;
        case "nep_desc":
          return b.nepTotal - a.nepTotal;
        case "code_asc":
        default:
          return (a.code || a.name).localeCompare(b.code || b.name);
      }
    });
    return filtered;
  }

  function renderChipGrid(stageKey, counts, selectedStatus, statusList, labels) {
    const list = statusList || STATUS_LIST;
    const labs = labels || STATUS_LABELS;
    return list
      .filter((st) => counts[st] && (counts[st].count > 0 || counts[st].delta !== 0))
      .map((st) => {
        const info = counts[st] || { count: 0, delta: 0 };
        const isSel = selectedStatus === st;
        return `
        <button type="button" class="mv-chip ${isSel ? "selected" : ""}" data-mv-stage="${stageKey}" data-mv-status="${st}">
          <div class="mv-chip-top">
            <span class="mv-badge ${st}">${labs[st] || st}</span>
            <span class="mv-chip-count">${info.count}</span>
          </div>
          <div class="mv-chip-amt">${info.delta === 0 ? "₱0 Δ" : fmtPhpShort(info.delta) + " Δ"}</div>
        </button>
      `;
      })
      .join("");
  }

  function renderTableBody(filtered) {
    const slice = filtered.slice(0, state.limit);
    if (slice.length === 0) {
      return `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-muted)">No facilities match the current filters.</td></tr>`;
    }
    return slice
      .map((r) => {
        const hgabDeltaClass = r.hgabDelta > 0 ? "pos" : r.hgabDelta < 0 ? "neg" : "zero";
        const senDeltaClass = r.senateDelta > 0 ? "pos" : r.senateDelta < 0 ? "neg" : "zero";
        const r2DeltaClass = r.r2Delta > 0 ? "pos" : r.r2Delta < 0 ? "neg" : "zero";
        const netClass = r.netChange > 0 ? "pos" : r.netChange < 0 ? "neg" : "zero";
        const r2Label = R2_STATUS_LABELS[r.r2Status] || STATUS_LABELS[r.r2Status] || r.r2Status;

        return `
          <tr>
            <td style="min-width:230px;max-width:300px">
              <div class="mv-fac-code">${escapeHtml(r.code || "annex-only")}</div>
              <div class="mv-fac-name">${escapeHtml(r.name)}</div>
              <div class="mv-fac-meta">${escapeHtml(r.region)}${r.province ? " · " + escapeHtml(r.province) : ""}</div>
              ${r.category ? `<div class="mv-fac-meta">${escapeHtml(r.category)}</div>` : ""}
            </td>
            <td class="mv-cell-stage">
              <div class="mv-stage-top">
                <span class="mv-amt ${r.nepTotal === 0 ? "zero" : ""}">${fmtPhp(r.nepTotal)}</span>
                <span class="mv-badge ${r.nepStatus}">${STATUS_LABELS[r.nepStatus]}</span>
              </div>
              ${renderSubItems(r.lineItems, "nep")}
            </td>
            <td class="mv-cell-stage">
              <div class="mv-stage-top">
                <span class="mv-amt ${r.gabTotal === 0 ? "zero" : ""}">${fmtPhp(r.gabTotal)}</span>
                <span class="mv-badge ${r.hgabStatus}">${STATUS_LABELS[r.hgabStatus]}</span>
              </div>
              <div class="mv-delta ${hgabDeltaClass}">vs NEP: ${fmtPhpSigned(r.hgabDelta)}</div>
              ${renderSubItems(r.lineItems, "gab", "nep")}
            </td>
            <td class="mv-cell-stage">
              <div class="mv-stage-top">
                <span class="mv-amt ${r.scrTotal === 0 ? "zero" : ""}">${fmtPhp(r.scrTotal)}</span>
                <span class="mv-badge ${r.senateStatus}">${STATUS_LABELS[r.senateStatus]}</span>
              </div>
              <div class="mv-delta ${senDeltaClass}">vs HGAB: ${fmtPhpSigned(r.senateDelta)}</div>
              ${r.scrAmendFromMovements !== 0 && r.scrAmendFromMovements !== r.senateAmendTotal
                ? `<div class="mv-fac-meta">Annex A-2 Δ: ${fmtPhpSigned(r.scrAmendFromMovements)}</div>`
                : ""}
              ${renderSubItems(r.lineItems, "scr", "gab")}
            </td>
            <td class="mv-cell-stage">
              <div class="mv-stage-top">
                <span class="mv-amt ${r.r2ProgramTotal === 0 ? "zero" : ""}">${fmtPhp(r.r2ProgramTotal)}</span>
                <span class="mv-badge ${r.r2Status}">${r2Label}</span>
              </div>
              <div class="mv-delta ${r2DeltaClass}">vs SCR amend: ${fmtPhpSigned(r.r2Delta)}</div>
              ${r.r2Status === "dropped2r"
                ? `<div class="mv-fac-meta">Senate amendment withdrawn → House GAB stands</div>`
                : ""}
              ${r.r2AmendTotal !== 0 ? `<div class="mv-fac-meta">2R annex Δ: ${fmtPhpSigned(r.r2AmendTotal)}</div>` : ""}
              ${r.r2Pages ? `<div class="mv-fac-meta">A-2/A-3 p.${escapeHtml(r.r2Pages)}</div>` : ""}
            </td>
            <td class="num" style="min-width:140px">
              <div class="mv-amt ${netClass}" style="color:${r.netChange > 0 ? "var(--ok)" : r.netChange < 0 ? "var(--bad)" : "var(--text-muted)"}">
                ${fmtPhpSigned(r.netChange)}
              </div>
              <div class="mv-fac-meta" style="margin-top:3px">SCR vs NEP</div>
              ${r.r2Delta !== 0 ? `<div class="mv-fac-meta">2R re-prog: ${fmtPhpSigned(r.r2Delta)}</div>` : ""}
            </td>
          </tr>
        `;
      })
      .join("");
  }

  function renderView() {
    const view = document.getElementById(VIEW_ID);
    if (!view) return;
    if (!rowsCache) {
      view.innerHTML = `<div class="mv-container"><div class="mv-card">Loading facility movements from /api/facilities…</div></div>`;
      return;
    }

    const summary = computeSummary(rowsCache);
    const filtered = getFilteredRows();
    const regions = [...new Set(rowsCache.map((r) => r.region).filter(Boolean))].sort();
    const hgabVsNep = summary.totals.gab - summary.totals.nep;

    // Prefer the annex SCR→2R delta sum (reconciles to +₱2.560B) over
    // catalog-senate vs 2R (catalog is ₱200M high on one signed cut).
    const r2VsScr = rowsCache.reduce((s, r) => s + (r.r2Delta || 0), 0);

    view.innerHTML = `
      <div class="mv-container">
        <div class="mv-header">
          <div>
            <h2>Budget Movements Across Stages (NEP → HGAB → Senate SCR → Senate 2R)</h2>
            <p>
              Per-facility stage comparison with component sub-items (Infra, Equipment, Motor Vehicle).
              SCR column = reconstructed <strong>HGAB + Senate amendment</strong> from <code>/api/facilities</code>.
              Senate 2R column uses Annex A-3 net changes from <code>/api/movements</code> (SCR → 2R collation).
            </p>
          </div>
          <button type="button" class="mv-btn" id="mv-reset-btn">Reset Filters</button>
        </div>

        <div class="mv-kpi-grid">
          <div class="mv-kpi">
            <span class="mv-kpi-label">NEP Total</span>
            <span class="mv-kpi-val">${fmtPhpShort(summary.totals.nep)}</span>
            <span class="mv-kpi-sub">${summary.totals.nepCount} funded facilities</span>
          </div>
          <div class="mv-kpi ${hgabVsNep >= 0 ? "pos" : "neg"}">
            <span class="mv-kpi-label">HGAB Total</span>
            <span class="mv-kpi-val">${fmtPhpShort(summary.totals.gab)}</span>
            <span class="mv-kpi-sub">${summary.totals.gabCount} funded · ${fmtPhpShort(hgabVsNep)} vs NEP</span>
          </div>
          <div class="mv-kpi accent">
            <span class="mv-kpi-label">Senate SCR Amend.</span>
            <span class="mv-kpi-val">${fmtPhpSigned(summary.totals.senAmend)}</span>
            <span class="mv-kpi-sub">${summary.totals.senAmendCount} amended · SCR ${fmtPhpShort(summary.totals.scr)}</span>
          </div>
          <div class="mv-kpi accent">
            <span class="mv-kpi-label">Senate 2R Amend.</span>
            <span class="mv-kpi-val">${fmtPhpSigned(summary.totals.r2Amend)}</span>
            <span class="mv-kpi-sub">${summary.totals.r2Count} in annex · ${fmtPhpSigned(r2VsScr)} vs SCR</span>
          </div>
          <div class="mv-kpi ${summary.totals.net >= 0 ? "pos" : "neg"}">
            <span class="mv-kpi-label">Net Change (SCR vs NEP)</span>
            <span class="mv-kpi-val">${fmtPhpSigned(summary.totals.net)}</span>
            <span class="mv-kpi-sub">${rowsCache.length} facility records</span>
          </div>
        </div>

        <div class="mv-summary-grid">
          <div class="mv-card">
            <div class="mv-card-title">
              <h3>NEP → HGAB Movements</h3>
              <span style="font-size:11.5px;color:var(--text-muted)">Click status to filter</span>
            </div>
            <div class="mv-chips">${renderChipGrid("hgab", summary.hgabCounts, state.hgabStatus)}</div>
          </div>
          <div class="mv-card">
            <div class="mv-card-title">
              <h3>HGAB → Senate (SCR) Movements</h3>
              <span style="font-size:11.5px;color:var(--text-muted)">Click status to filter</span>
            </div>
            <div class="mv-chips">${renderChipGrid("senate", summary.senateCounts, state.senateStatus)}</div>
          </div>
        </div>

        <div class="mv-card">
          <div class="mv-card-title">
            <h3>Senate CR → Senate 2nd Reading Movements</h3>
            <span style="font-size:11.5px;color:var(--text-muted)">Annex A-2 → A-3 · click status to filter · net ${fmtPhpSigned(r2VsScr)}</span>
          </div>
          <div class="mv-chips">${renderChipGrid("r2", summary.r2Counts, state.r2Status, R2_STATUS_LIST, R2_STATUS_LABELS)}</div>
        </div>

        <div class="mv-card">
          <div class="mv-card-title">
            <h3>Movements by Sub-Item (Component)</h3>
            <span style="font-size:11.5px;color:var(--text-muted)">Aggregated across all ${rowsCache.length} facility records</span>
          </div>
          <div style="overflow-x:auto">
            <table class="mv-table">
              <thead>
                <tr>
                  <th>Sub-Item</th>
                  <th class="num">NEP</th>
                  <th class="num">HGAB</th>
                  <th class="num">NEP → HGAB Δ</th>
                  <th class="num">Senate Amend. Δ</th>
                  <th class="num">Senate SCR</th>
                  <th class="num">Net Change (SCR vs NEP)</th>
                </tr>
              </thead>
              <tbody>
                ${["infra", "equipment", "motor_vehicle"]
                  .map((k) => {
                    const c = summary.byComp[k];
                    const dGab = c.gab - c.nep;
                    const dNet = c.scr - c.nep;
                    const cls = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "zero");
                    return `
                      <tr>
                        <td><strong>${c.label}</strong></td>
                        <td class="num"><span class="mv-amt">${fmtPhp(c.nep)}</span></td>
                        <td class="num"><span class="mv-amt">${fmtPhp(c.gab)}</span></td>
                        <td class="num"><span class="mv-delta ${cls(dGab)}">${fmtPhpSigned(dGab)}</span></td>
                        <td class="num"><span class="mv-delta ${cls(c.senAmend)}">${fmtPhpSigned(c.senAmend)}</span></td>
                        <td class="num"><span class="mv-amt">${fmtPhp(c.scr)}</span></td>
                        <td class="num"><span class="mv-delta ${cls(dNet)}" style="font-weight:650">${fmtPhpSigned(dNet)}</span></td>
                      </tr>
                    `;
                  })
                  .join("")}
                <tr style="background:var(--surface-muted);font-weight:650">
                  <td>Total</td>
                  <td class="num"><span class="mv-amt">${fmtPhp(summary.totals.nep)}</span></td>
                  <td class="num"><span class="mv-amt">${fmtPhp(summary.totals.gab)}</span></td>
                  <td class="num"><span class="mv-delta ${hgabVsNep >= 0 ? "pos" : "neg"}">${fmtPhpSigned(hgabVsNep)}</span></td>
                  <td class="num"><span class="mv-delta ${summary.totals.senAmend >= 0 ? "pos" : "neg"}">${fmtPhpSigned(summary.totals.senAmend)}</span></td>
                  <td class="num"><span class="mv-amt">${fmtPhp(summary.totals.scr)}</span></td>
                  <td class="num"><span class="mv-delta ${summary.totals.net >= 0 ? "pos" : "neg"}">${fmtPhpSigned(summary.totals.net)}</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="mv-toolbar">
          <input type="search" id="mv-search" placeholder="Search facility, code, region, province…" value="${escapeHtml(state.search)}" />
          <select id="mv-region">
            <option value="all">All Regions</option>
            ${regions.map((rg) => `<option value="${escapeHtml(rg)}" ${state.region === rg ? "selected" : ""}>${escapeHtml(rg)}</option>`).join("")}
          </select>
          <select id="mv-hgab-status">
            <option value="all">HGAB Status: All</option>
            ${STATUS_LIST.map((st) => `<option value="${st}" ${state.hgabStatus === st ? "selected" : ""}>HGAB: ${STATUS_LABELS[st]}</option>`).join("")}
          </select>
          <select id="mv-senate-status">
            <option value="all">Senate Status: All</option>
            ${STATUS_LIST.map((st) => `<option value="${st}" ${state.senateStatus === st ? "selected" : ""}>Senate: ${STATUS_LABELS[st]}</option>`).join("")}
          </select>
          <select id="mv-r2-status">
            <option value="all">2R Status: All</option>
            ${R2_STATUS_LIST.map((st) => `<option value="${st}" ${state.r2Status === st ? "selected" : ""}>2R: ${R2_STATUS_LABELS[st]}</option>`).join("")}
          </select>
          <select id="mv-sort">
            <option value="net_desc" ${state.sort === "net_desc" ? "selected" : ""}>Sort: Net Change (High → Low)</option>
            <option value="net_asc" ${state.sort === "net_asc" ? "selected" : ""}>Sort: Net Change (Low → High)</option>
            <option value="r2delta_desc" ${state.sort === "r2delta_desc" ? "selected" : ""}>Sort: 2R Δ vs SCR (High → Low)</option>
            <option value="r2_desc" ${state.sort === "r2_desc" ? "selected" : ""}>Sort: Senate 2R (High → Low)</option>
            <option value="scr_desc" ${state.sort === "scr_desc" ? "selected" : ""}>Sort: Senate SCR (High → Low)</option>
            <option value="gab_desc" ${state.sort === "gab_desc" ? "selected" : ""}>Sort: HGAB (High → Low)</option>
            <option value="nep_desc" ${state.sort === "nep_desc" ? "selected" : ""}>Sort: NEP (High → Low)</option>
            <option value="code_asc" ${state.sort === "code_asc" ? "selected" : ""}>Sort: Facility Code (A → Z)</option>
          </select>
          <span class="mv-toolbar-meta">Showing ${Math.min(state.limit, filtered.length)} of ${filtered.length} facilities</span>
        </div>

        <div class="mv-table-wrap">
          <table class="mv-table">
            <thead>
              <tr>
                <th>Facility</th>
                <th>NEP (Baseline)</th>
                <th>HGAB (vs NEP)</th>
                <th>Senate SCR (vs HGAB)</th>
                <th>Senate 2R (vs SCR)</th>
                <th class="num">Net Change</th>
              </tr>
            </thead>
            <tbody id="mv-tbody">${renderTableBody(filtered)}</tbody>
          </table>
          ${
            filtered.length > state.limit
              ? `<div class="mv-footer">
                  <span>Showing ${state.limit} of ${filtered.length} matching facilities</span>
                  <div style="display:flex;gap:8px">
                    <button type="button" class="mv-btn" id="mv-more-btn">Show +100 more</button>
                    <button type="button" class="mv-btn" id="mv-all-btn">Show all (${filtered.length})</button>
                  </div>
                </div>`
              : `<div class="mv-footer"><span>Showing all ${filtered.length} matching facilities</span></div>`
          }
        </div>
      </div>
    `;

    bindEvents(view);
  }

  function bindEvents(view) {
    const searchEl = view.querySelector("#mv-search");
    if (searchEl) {
      searchEl.addEventListener("input", (e) => {
        state.search = e.target.value;
        state.limit = 100;
        const pos = e.target.selectionStart;
        renderView();
        const nextSearch = document.getElementById("mv-search");
        if (nextSearch) {
          nextSearch.focus();
          nextSearch.setSelectionRange(pos, pos);
        }
      });
    }

    const bindSelect = (id, key) => {
      const el = view.querySelector(id);
      if (el) {
        el.addEventListener("change", (e) => {
          state[key] = e.target.value;
          state.limit = 100;
          renderView();
        });
      }
    };
    bindSelect("#mv-region", "region");
    bindSelect("#mv-hgab-status", "hgabStatus");
    bindSelect("#mv-senate-status", "senateStatus");
    bindSelect("#mv-r2-status", "r2Status");
    bindSelect("#mv-sort", "sort");

    const resetBtn = view.querySelector("#mv-reset-btn");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        state.search = "";
        state.region = "all";
        state.hgabStatus = "all";
        state.senateStatus = "all";
        state.r2Status = "all";
        state.sort = "net_desc";
        state.limit = 100;
        renderView();
      });
    }

    const moreBtn = view.querySelector("#mv-more-btn");
    if (moreBtn) {
      moreBtn.addEventListener("click", () => {
        state.limit += 100;
        renderView();
      });
    }

    const allBtn = view.querySelector("#mv-all-btn");
    if (allBtn) {
      allBtn.addEventListener("click", () => {
        state.limit = rowsCache ? rowsCache.length : 1000;
        renderView();
      });
    }

    view.querySelectorAll(".mv-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const stage = chip.getAttribute("data-mv-stage");
        const st = chip.getAttribute("data-mv-status");
        if (stage === "hgab") {
          state.hgabStatus = state.hgabStatus === st ? "all" : st;
        } else if (stage === "senate") {
          state.senateStatus = state.senateStatus === st ? "all" : st;
        } else if (stage === "r2") {
          state.r2Status = state.r2Status === st ? "all" : st;
        }
        state.limit = 100;
        renderView();
      });
    });
  }

  function buildAnnexOnlyRow(mv) {
    // Facility present in Annex A-3 but not joinable to a catalog FAC-####.
    const r2Amend = mv.r2_php || 0;
    const scrAmend = mv.scr_php || 0;
    const r2Status = mv.status === "dropped" ? "dropped2r" : mv.status || "added";
    return {
      code: "",
      name: mv.annex_name || mv.catalog_name || "(unnamed)",
      region: mv.region || "",
      province: mv.province || "",
      category: mv.category || "",
      nepTotal: 0,
      gabTotal: 0,
      senateAmendTotal: 0,
      scrTotal: 0,
      hgabDelta: 0,
      senateDelta: 0,
      netChange: 0,
      nepStatus: "none",
      hgabStatus: "none",
      senateStatus: "none",
      r2Status,
      r2AmendTotal: r2Amend,
      scrAmendFromMovements: scrAmend,
      r2Delta: mv.delta_php || 0,
      r2ProgramTotal: r2Amend, // no HGAB base — amendment only
      r2Pages: [mv.scr_page, mv.r2_page].filter(Boolean).join(" / "),
      lineItems: [],
      searchBlob: `${mv.annex_name || ""} ${mv.region || ""} ${mv.category || ""}`.toLowerCase(),
    };
  }

  async function ensureDataLoaded() {
    if (rowsCache) return;
    try {
      const [facRes, movRes] = await Promise.all([
        fetch("/api/facilities", { credentials: "same-origin" }),
        fetch("/api/movements", { credentials: "same-origin" }),
      ]);
      if (!facRes.ok) return;

      movements2rCache = new Map();
      let annexOnly = [];
      if (movRes.ok) {
        const mov = await movRes.json();
        for (const r of mov.facility_movements || []) {
          if (!r.facility_code) {
            annexOnly.push(r);
            continue;
          }
          // One FAC can appear as multiple annex rows (different components
          // classified separately). Aggregate so Map lookups keep every peso.
          const prev = movements2rCache.get(r.facility_code);
          if (!prev) {
            movements2rCache.set(r.facility_code, { ...r, _n: 1 });
            continue;
          }
          const statuses = new Set([prev.status, r.status].filter(Boolean));
          movements2rCache.set(r.facility_code, {
            ...prev,
            scr_php: (prev.scr_php || 0) + (r.scr_php || 0),
            r2_php: (prev.r2_php || 0) + (r.r2_php || 0),
            delta_php: (prev.delta_php || 0) + (r.delta_php || 0),
            // Prefer a non-"same/renamed" status when combining
            status: statuses.has("added")
              ? "added"
              : statuses.has("raised")
              ? "raised"
              : statuses.has("reduced")
              ? "reduced"
              : statuses.has("dropped")
              ? "dropped"
              : prev.status,
            scr_page: prev.scr_page || r.scr_page,
            r2_page: prev.r2_page || r.r2_page,
            _n: (prev._n || 1) + 1,
          });
        }
      }

      const data = await facRes.json();
      const list = Array.isArray(data.facilities) ? data.facilities : [];
      rowsCache = list.map(buildRow).concat(annexOnly.map(buildAnnexOnlyRow));
      if (isActive) renderView();
    } catch {
      // ignore fetch/parse errors
    }
  }

  function getAppShell() {
    return document.querySelector(".app-shell");
  }

  function setOtherViewsHidden(hidden) {
    const shell = getAppShell();
    if (!shell) return;
    for (const child of shell.children) {
      if (child.classList.contains("topbar") || child.id === VIEW_ID) continue;
      child.classList.toggle("mv-hidden", hidden);
    }
  }

  function ensureView() {
    const shell = getAppShell();
    if (!shell) return null;
    let view = document.getElementById(VIEW_ID);
    if (!view) {
      view = document.createElement("div");
      view.id = VIEW_ID;
      view.className = "mv-hidden";
      shell.appendChild(view);
    }
    return view;
  }

  function activateMovements(navTabs, btn) {
    isActive = true;
    const view = ensureView();
    if (!view) return;
    for (const tab of navTabs.querySelectorAll(".nav-tab")) {
      tab.classList.remove("active");
    }
    btn.classList.add("active");
    setOtherViewsHidden(true);
    view.classList.remove("mv-hidden");
    renderView();
    ensureDataLoaded();
  }

  function deactivateMovements(navTabs, clickedTab) {
    if (!isActive) return;
    isActive = false;
    const view = document.getElementById(VIEW_ID);
    if (view) view.classList.add("mv-hidden");
    setOtherViewsHidden(false);
    const mvBtn = navTabs.querySelector(`[${TAB_ATTR}]`);
    if (mvBtn) mvBtn.classList.remove("active");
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
    btn.textContent = "Movements";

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
      activateMovements(navTabs, btn);
    });

    navTabs.addEventListener(
      "click",
      (e) => {
        const tab = e.target.closest(".nav-tab");
        if (!tab || tab.hasAttribute(TAB_ATTR)) return;
        deactivateMovements(navTabs, tab);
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
