(() => {
  const TAB_ATTR = "data-hfep-regions-tab";
  const VIEW_ID = "hfep-regions-view";
  const MODAL_ID = "hfep-regions-modal";
  const TAB_LABEL = "Regions";

  let isActive = false;
  let facsCache = null;
  let movCache = null;
  let annexRows = [];
  let mvMap = new Map();
  let loadError = null;

  const state = {
    search: "",
    sort: "nep_desc",
    sub: "regions", // 'regions' | 'provinces' | 'lgus'
    groupSearch: "",
    groupSort: "s2r_desc",
    groupRegion: "all",
    lens: "overall", // allocation lens: overall | infra | equipment | motor_vehicle
    cat: "all", // category filter: 'all' or a facility category string
  };

  // Allocation lenses: switch every amount column (and KPI/bars/CSV) from
  // overall totals to a single component. NEP/HGAB/SCR come from line-item
  // component splits; the 2R net comes from Annex A-3 per-component amounts.
  const LENSES = [
    { key: "overall", label: "Overall", hint: "All components combined" },
    { key: "infra", label: "Infrastructure", hint: "Infrastructure component only" },
    { key: "equipment", label: "Equipment", hint: "Medical equipment component only" },
    { key: "motor_vehicle", label: "Motor Vehicle", hint: "Motor vehicle component only" },
  ];

  function lensOf(fac, stage) {
    // stage: 'nep' | 'gab' | 'senate' -> line-item component total
    // overall maps to the line-item 'total'; component lenses map 1:1.
    const comp = state.lens === "overall" ? "total" : state.lens;
    const items = Array.isArray(fac.budget_line_items) ? fac.budget_line_items : [];
    let sum = 0;
    for (const it of items) {
      const st = it[stage] || {};
      sum += st[comp] || 0;
    }
    return sum;
  }

  // --- Category lens (facility-category filter) -------------------------------

  function facCategory(fac) {
    return String(fac.category || "").trim() || "(no category)";
  }

  function catPass(fac) {
    if (state.cat === "all") return true;
    return facCategory(fac) === state.cat;
  }

  function annexCatPass(row) {
    if (state.cat === "all") return true;
    return String(row.category || "").trim() === state.cat;
  }

  function buildCategoryOptions() {
    const counts = new Map();
    for (const fac of facsCache || []) {
      const c = facCategory(fac);
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([c, n]) => ({ cat: c, count: n }));
  }

  // Modal state: stack of { type: 'region'|'facility', regionKey?, facCode? }
  let modalStack = [];
  let modalFilter = { search: "", stage: "all" };

  // Region label normalization: facility.region uses prefixed codes like
  // "a. NCR"; movement rows use plain "National Capital Region".
  function regionKey(raw) {
    const s = String(raw || "").trim();
    if (!s) return "(unassigned)";
    return s.replace(/^[a-z]\.\s+/i, "");
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtPhp(n) {
    const val = Number(n || 0);
    return "₱" + val.toLocaleString("en-PH");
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

  function pct(part, total) {
    if (!total) return "0.0%";
    return ((part / total) * 100).toFixed(1) + "%";
  }

  // --- Aggregation -----------------------------------------------------------

  function ensureAggregates() {
    if (mvMap.size || annexRows.length) return;
    mvMap = new Map();
    annexRows = [];
    if (!movCache || !Array.isArray(movCache.facility_movements)) return;
    for (const r of movCache.facility_movements) {
      if (!r.facility_code) {
        annexRows.push(r);
        continue;
      }
      const prev = mvMap.get(r.facility_code) || {
        r2: 0,
        scr: 0,
        status: "",
        r2Infra: 0,
        r2Equip: 0,
        r2Mv: 0,
      };
      prev.r2 += r.r2_php || 0;
      prev.scr += r.scr_php || 0;
      prev.r2Infra += r.r2_infra_php || 0;
      prev.r2Equip += r.r2_equipment_php || 0;
      prev.r2Mv += r.r2_motor_vehicle_php || 0;
      if (r.status === "dropped") prev.status = "dropped";
      mvMap.set(r.facility_code, prev);
    }
  }

  function facScrNet(fac) {
    if (state.lens !== "overall") {
      // component lens: sum the line-item Senate component split
      return lensOf(fac, "senate");
    }
    const sen = (fac.budget && fac.budget.senate_total) || 0;
    if (sen) return sen;
    const mv = mvMap.get(fac.facility_code);
    return mv ? mv.scr || 0 : 0;
  }

  function facR2Net(fac) {
    const mv = mvMap.get(fac.facility_code);
    if (!mv || mv.status === "dropped") return 0;
    if (state.lens === "infra") return mv.r2Infra || 0;
    if (state.lens === "equipment") return mv.r2Equip || 0;
    if (state.lens === "motor_vehicle") return mv.r2Mv || 0;
    return mv.r2 || 0;
  }

  function buildGroupStats(facKeyOf, annexKeyOf) {
    ensureAggregates();
    const groups = new Map();
    const bucket = (key) => {
      let b = groups.get(key);
      if (!b) {
        b = {
          key,
          regions: new Set(),
          facilities: 0,
          nep: 0,
          hgab: 0,
          scrProgram: 0,
          scrNet: 0,
          senate2rProgram: 0,
          senate2rNet: 0,
          nepCount: 0,
          hgabCount: 0,
          scrCount: 0,
          s2rCount: 0,
          annexCount: 0,
          annexPhp: 0,
          facs: [],
        };
        groups.set(key, b);
      }
      return b;
    };

    for (const fac of facsCache || []) {
      if (!catPass(fac)) continue;
      const regKey = regionKey(fac.region);
      const b = bucket(facKeyOf(fac, regKey));
      b.regions.add(regKey);
      b.facilities += 1;
      b.facs.push(fac);
      const nep = lensOf(fac, "nep");
      const gab = lensOf(fac, "gab");
      const scrNet = facScrNet(fac);
      const r2net = facR2Net(fac);
      b.nep += nep;
      b.hgab += gab;
      b.scrNet += scrNet;
      b.scrProgram += gab + scrNet;
      b.senate2rNet += r2net;
      b.senate2rProgram += gab + r2net;
      if (nep > 0) b.nepCount += 1;
      if (gab > 0) b.hgabCount += 1;
      if (gab > 0 || scrNet !== 0) b.scrCount += 1;
      if (gab > 0 || r2net) b.s2rCount += 1;
    }

    // Annex-only insertions (no catalog facility join) are attributed via
    // annexKeyOf — region for the region view, province otherwise.
    for (const r of annexRows) {
      if (!annexCatPass(r)) continue;
      const b = bucket(annexKeyOf(r));
      b.regions.add(regionKey(r.region));
      const r2lens =
        state.lens === "infra"
          ? r.r2_infra_php || 0
          : state.lens === "equipment"
            ? r.r2_equipment_php || 0
            : state.lens === "motor_vehicle"
              ? r.r2_motor_vehicle_php || 0
              : r.r2_php || 0;
      b.annexCount += 1;
      b.annexPhp += r2lens;
      b.senate2rNet += r2lens;
      b.senate2rProgram += r2lens;
      b.s2rCount += 1;
    }

    return Array.from(groups.values());
  }

  function buildRegionStats() {
    return buildGroupStats(
      (fac, regKey) => regKey,
      (r) => regionKey(r.region)
    );
  }

  // Provinces: straight from the catalog province field (normalized).
  function buildProvinceStats() {
    return buildGroupStats(
      (fac) => normLgu(fac.province) || NO_LGU,
      (r) => normLgu(r.province) || NO_LGU
    );
  }

  // Municipalities/cities: best-effort LGU resolution (see lguOf).
  function buildLguStats() {
    return buildGroupStats(
      (fac) => lguOf(fac),
      (r) => normLgu(r.province) || NO_LGU
    );
  }

  const NO_LGU = "(no LGU)";

  function normLgu(s) {
    s = String(s || "").trim();
    s = s.replace(/^(city|municipality)\s+of\s+/i, "");
    s = s.replace(/,\s*$/g, "");
    return s.replace(/\s+/g, " ");
  }

  // Best-effort municipal/city resolution. The catalog has no explicit LGU
  // field, so we derive it from (in order):
  //   1. facility name prefix  — "City of Caloocan, … Health Center"
  //   2. sheet ranking         — "NCR-City of Caloocan-17th"
  //   3. sheet district        — "Caloocan, 3rd District"
  // Unresolved facilities (mostly sheet-unmatched) group under "(no LGU)".
  function lguOf(fac) {
    const name = String(fac.facility || "").trim();
    const comma = name.indexOf(",");
    if (comma > 3) {
      const prefix = name.slice(0, comma).trim();
      if (/^(city|municipality)\s+of\b/i.test(prefix)) return normLgu(prefix);
    }
    const ss = fac.sheet_support || {};
    const rank = String(ss.ranking || "").trim();
    if (rank && rank.includes("-")) {
      const parts = rank.split("-");
      const mid = parts.slice(1, -1).join("-").trim();
      const looksRank = /^(1st|2nd|3rd|\d+th)$/i;
      if (parts.length >= 3 && mid && !looksRank.test(mid)) {
        return normLgu(mid);
      }
    }
    const dist = String(ss.district || "").trim();
    if (dist && dist.includes(",")) {
      const first = dist.split(",")[0].trim();
      if (first && !/^lone\s+district/i.test(first)) return normLgu(first);
    }
    return NO_LGU;
  }

  function groupStatsByKey(rows) {
    return new Map(rows.map((r) => [r.key, r]));
  }

  // --- CSV export -------------------------------------------------------------

  function csvEscape(v) {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function downloadCsv(filename, header, rows) {
    const lines = [header.join(",")].concat(
      rows.map((r) => r.map(csvEscape).join(","))
    );
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Export the current subtab (regions / provinces / municipalities),
  // respecting the visible filter/sort state.
  function exportCurrentViewCsv() {
    if (!facsCache) return;
    const header = [
      "level",
      "lens",
      "category_filter",
      "name",
      "regions",
      "facilities",
      "nep_php",
      "hgab_php",
      "scr_net_php",
      "scr_program_php",
      "senate_2r_net_php",
      "senate_2r_program_php",
      "s2r_minus_scr_php",
      "annex_only_count",
      "annex_only_php",
      "nep_count",
      "hgab_count",
      "scr_count",
      "s2r_count",
    ];

    let rows;
    let level;
    if (state.sub === "regions") {
      level = "region";
      let list = buildRegionStats();
      const q = state.search.trim().toLowerCase();
      if (q) list = list.filter((r) => r.key.toLowerCase().includes(q));
      const sorters = {
        nep_desc: (a, b) => b.nep - a.nep || a.key.localeCompare(b.key),
        hgab_desc: (a, b) => b.hgab - a.hgab || a.key.localeCompare(b.key),
        scr_desc: (a, b) => b.scrProgram - a.scrProgram || a.key.localeCompare(b.key),
        s2r_desc: (a, b) => b.senate2rProgram - a.senate2rProgram || a.key.localeCompare(b.key),
        name_asc: (a, b) => a.key.localeCompare(b.key),
        facs_desc: (a, b) => b.facilities - a.facilities || a.key.localeCompare(b.key),
      };
      list.sort(sorters[state.sort] || sorters.nep_desc);
      rows = list;
    } else {
      const cfg = groupCfg();
      level = state.sub === "provinces" ? "province" : "lgu";
      let list = cfg.buildRows();
      const q = state.groupSearch.trim().toLowerCase();
      if (q) {
        list = list.filter(
          (r) =>
            r.key.toLowerCase().includes(q) ||
            Array.from(r.regions).some((x) => x.toLowerCase().includes(q))
        );
      }
      if (state.groupRegion !== "all") {
        list = list.filter((r) => r.regions.has(state.groupRegion));
      }
      const sorters = {
        nep_desc: (a, b) => b.nep - a.nep || a.key.localeCompare(b.key),
        hgab_desc: (a, b) => b.hgab - a.hgab || a.key.localeCompare(b.key),
        scr_desc: (a, b) => b.scrProgram - a.scrProgram || a.key.localeCompare(b.key),
        s2r_desc: (a, b) => b.senate2rProgram - a.senate2rProgram || a.key.localeCompare(b.key),
        name_asc: (a, b) => a.key.localeCompare(b.key),
        facs_desc: (a, b) => b.facilities - a.facilities || a.key.localeCompare(b.key),
      };
      list.sort(sorters[state.groupSort] || sorters.s2r_desc);
      rows = list;
    }

    const data = rows.map((r) => [
      level,
      state.lens,
      state.cat,
      r.key,
      Array.from(r.regions || []).sort().join("; "),
      r.facilities,
      r.nep,
      r.hgab,
      r.scrNet,
      r.scrProgram,
      r.senate2rNet,
      r.senate2rProgram,
      r.senate2rNet - r.scrNet,
      r.annexCount,
      r.annexPhp,
      r.nepCount,
      r.hgabCount,
      r.scrCount,
      r.s2rCount,
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`hfep_2027_by_${level}_${state.lens}_${stamp}.csv`, header, data);
  }

  // --- Main view -------------------------------------------------------------

  const SUBTABS = [
    { key: "regions", label: "Regions" },
    { key: "provinces", label: "Provinces" },
    { key: "lgus", label: "Municipalities / Cities" },
  ];

  const GROUP_CFG = {
    provinces: {
      buildRows: buildProvinceStats,
      openModal: openGroupModal,
      unitLabel: "Province",
      countLabel: "Provinces",
      filterLabel: "province",
      defaultSort: "s2r_desc",
      modalPrefix: "Province",
    },
    lgus: {
      buildRows: buildLguStats,
      openModal: openGroupModal,
      unitLabel: "Municipality / City",
      countLabel: "LGUs",
      filterLabel: "municipality / city / region",
      defaultSort: "s2r_desc",
      modalPrefix: "Municipality/City",
    },
  };

  function groupCfg() {
    return GROUP_CFG[state.sub] || GROUP_CFG.lgus;
  }

  function renderView() {
    const view = document.getElementById(VIEW_ID);
    if (!view) return;
    if (loadError) {
      view.innerHTML = `<div class="fl-container"><div class="fl-card">Error: ${escapeHtml(loadError)}</div></div>`;
      return;
    }
    if (!facsCache) {
      view.innerHTML = `<div class="fl-container"><div class="fl-card">Loading facilities and movements…</div></div>`;
      return;
    }

    const subBar = `
      <div class="rg-subtabs" role="tablist">
        ${SUBTABS.map(
          (s) => `
          <button type="button" class="rg-subtab ${state.sub === s.key ? "active" : ""}" data-sub="${s.key}" role="tab" aria-selected="${state.sub === s.key}">
            ${escapeHtml(s.label)}
          </button>`
        ).join("")}
      </div>`;

    const catOptions = buildCategoryOptions().map(
      (o) =>
        `<option value="${escapeHtml(o.cat)}" ${state.cat === o.cat ? "selected" : ""}>${escapeHtml(o.cat)} (${o.count})</option>`
    ).join("");
    const lensBar = `
      <div class="rg-lens-bar">
        <span class="rg-lens-label">Allocation lens:</span>
        ${LENSES.map(
          (l) => `
          <button type="button" class="rg-lens-btn ${state.lens === l.key ? "active" : ""}" data-lens="${l.key}" title="${escapeHtml(l.hint)}">
            ${escapeHtml(l.label)}
          </button>`
        ).join("")}
        <span class="rg-lens-sep"></span>
        <span class="rg-lens-label">Category:</span>
        <select id="rg-cat-select" class="rg-cat-select" title="Filter facilities (and annex-only insertions) by HFEP category">
          <option value="all" ${state.cat === "all" ? "selected" : ""}>All categories (${(facsCache || []).length})</option>
          ${catOptions}
        </select>
      </div>`;

    const body =
      state.sub === "regions" ? renderRegionBody() : renderGroupBody(groupCfg());

    view.innerHTML = `
      <div class="fl-container">
        <div class="fl-header">
          <div>
            <h2>HFEP 2027 — Regional Distribution (NEP → HGAB → SCR → Senate 2R)</h2>
            <p>
              Records and allocations by region across the budget ladder.
              <strong>Click a region row</strong> to open its records in a modal
              (NEP / HGAB / SCR / 2R per facility; click a facility for its line items).
              Facility regions from the catalog (CHD workbooks); Senate 2R includes
              Annex A-3 nets of matched facilities <em>plus</em> annex-only Senate insertions
              attributed to their annex region. Program amounts are totals of funded records:
              SCR = HGAB + committee amendment; 2R = HGAB + surviving Annex A-3 net.
            </p>
          </div>
        </div>

        ${subBar}
        ${lensBar}
        ${body}

        <p class="fl-footnote">
          ${state.sub === "lgus"
            ? `Municipality/city is best-effort: resolved from the facility name prefix ("City of Caloocan, …"), the CHD sheet <em>ranking</em> ("NCR-City of Caloocan-17th"), or the sheet <em>district</em> ("Caloocan, 3rd District"). Facilities without any of these — mostly sheet-unmatched records — group under <strong>(no LGU)</strong>. Annex A-3-only insertions are attributed to their annex province.`
            : state.sub === "provinces"
            ? `Provinces come from the catalog <code>province</code> field (DOH facility list). Annex A-3-only insertions are attributed to their annex province. Click a province row to open its records in a modal.`
            : `Click a region row to open its records (NEP / GAB / SCR / 2R amounts per facility) in a modal;
          inside the modal, click a facility to view its budget line items. Annex A-3 only = Senate
          insertions with no DOH facility/catalog join (region from the annex).`}
        </p>
      </div>
    `;

    bindEvents(view);
    const subBtns = view.querySelectorAll(".rg-subtab");
    subBtns.forEach((b) => {
      b.addEventListener("click", () => {
        state.sub = b.getAttribute("data-sub");
        renderView();
      });
    });
    const lensBtns = view.querySelectorAll(".rg-lens-btn");
    lensBtns.forEach((b) => {
      b.addEventListener("click", () => {
        const next = b.getAttribute("data-lens");
        if (next !== state.lens) {
          state.lens = next;
          renderView();
        }
      });
    });
    const catSel = view.querySelector("#rg-cat-select");
    if (catSel) {
      catSel.addEventListener("change", (e) => {
        state.cat = e.target.value;
        renderView();
      });
    }
  }

  // Generalized body for province / municipality views (same table shape).
  function renderGroupBody(cfg) {
    let rows = cfg.buildRows();
    const totalNep = rows.reduce((s, r) => s + r.nep, 0);
    const totalHgab = rows.reduce((s, r) => s + r.hgab, 0);
    const totalScr = rows.reduce((s, r) => s + r.scrProgram, 0);
    const total2r = rows.reduce((s, r) => s + r.senate2rProgram, 0);
    const totalFacs = rows.reduce((s, r) => s + r.facilities, 0);

    const q = state.groupSearch.trim().toLowerCase();
    if (q) {
      rows = rows.filter(
        (r) =>
          r.key.toLowerCase().includes(q) ||
          Array.from(r.regions).some((x) => x.toLowerCase().includes(q))
      );
    }
    if (state.groupRegion !== "all") {
      rows = rows.filter((r) => r.regions.has(state.groupRegion));
    }

    const sorters = {
      nep_desc: (a, b) => b.nep - a.nep || a.key.localeCompare(b.key),
      hgab_desc: (a, b) => b.hgab - a.hgab || a.key.localeCompare(b.key),
      scr_desc: (a, b) => b.scrProgram - a.scrProgram || a.key.localeCompare(b.key),
      s2r_desc: (a, b) => b.senate2rProgram - a.senate2rProgram || a.key.localeCompare(b.key),
      name_asc: (a, b) => a.key.localeCompare(b.key),
      facs_desc: (a, b) => b.facilities - a.facilities || a.key.localeCompare(b.key),
    };
    rows.sort(sorters[state.groupSort] || sorters[cfg.defaultSort]);

    const lensNote = state.lens === "overall" ? "" : ` (${LENSES.find((l) => l.key === state.lens).label})`;
    const catNote = state.cat === "all" ? "" : ` · ${state.cat}`;
    const kpis = [
      { label: cfg.countLabel, val: String(rows.length), sub: `${totalFacs} facilities${catNote}` },
      { label: `NEP total${lensNote}`, val: fmtPhpShort(totalNep), sub: `across shown ${cfg.unitLabel}` },
      { label: `House GAB${lensNote}`, val: fmtPhpShort(totalHgab), sub: "House-approved GAB" },
      { label: `Senate 2R program${lensNote}`, val: fmtPhpShort(total2r), sub: "HGAB + Annex A-3 net" },
    ];

    const kpisHtml = kpis
      .map(
        (k) => `
        <div class="fl-kpi">
          <span class="fl-kpi-label">${escapeHtml(k.label)}</span>
          <span class="fl-kpi-val">${escapeHtml(k.val)}</span>
          <span class="fl-kpi-sub">${escapeHtml(k.sub)}</span>
        </div>`
      )
      .join("");

    const regionOptions = Array.from(
      new Set(cfg.buildRows().flatMap((r) => Array.from(r.regions)))
    ).sort();

    const bodyRows = rows
      .map((r) => {
        const regs = Array.from(r.regions).sort().join(", ");
        return `
          <tr class="rg-region-row" data-group-row="${escapeHtml(r.key)}" title="Click to view records in ${escapeHtml(r.key)}">
            <td style="text-align:left"><strong>${escapeHtml(r.key)}</strong><span class="rg-open-chip">open ▸</span></td>
            <td class="num">${r.facilities}</td>
            <td class="num">${fmtPhp(r.nep)}<span class="fl-muted"> (${pct(r.nep, totalNep)})</span></td>
            <td class="num">${fmtPhp(r.hgab)}<span class="fl-muted"> (${pct(r.hgab, totalHgab)})</span></td>
            <td class="num">${fmtPhp(r.scrProgram)}<span class="fl-muted"> (${pct(r.scrProgram, totalScr)})</span></td>
            <td class="num">${fmtPhp(r.senate2rProgram)}<span class="fl-muted"> (${pct(r.senate2rProgram, total2r)})</span></td>
            <td class="num">${fmtPhpShort(r.senate2rNet - r.scrNet)}</td>
            <td class="num">${r.annexCount ? `${r.annexCount} · ${fmtPhpShort(r.annexPhp)}` : "—"}</td>
            <td class="fl-muted" style="text-align:left;font-size:11px;">${escapeHtml(regs)}</td>
          </tr>`;
      })
      .join("");

    const table = `
      <div class="fl-table-wrap">
        <table class="fl-table">
          <thead>
            <tr>
              <th style="text-align:left">${escapeHtml(cfg.unitLabel)}</th>
              <th>Facilities</th>
              <th>NEP</th>
              <th>House GAB</th>
              <th>Senate SCR program</th>
              <th>Senate 2R program</th>
              <th>2R − SCR net</th>
              <th>Annex A-3 only</th>
              <th style="text-align:left">Region(s)</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
          <tfoot>
            <tr class="total-row">
              <td style="text-align:left">Total (${rows.length} ${escapeHtml(cfg.unitLabel)})</td>
              <td class="num">${totalFacs}</td>
              <td class="num">${fmtPhp(totalNep)}</td>
              <td class="num">${fmtPhp(totalHgab)}</td>
              <td class="num">${fmtPhp(totalScr)}</td>
              <td class="num">${fmtPhp(total2r)}</td>
              <td class="num">${fmtPhpShort(rows.reduce((s, r) => s + (r.senate2rNet - r.scrNet), 0))}</td>
              <td class="num">${rows.reduce((s, r) => s + r.annexCount, 0)}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>`;

    const bars = rows
      .slice()
      .sort((a, b) => b.senate2rProgram - a.senate2rProgram)
      .slice(0, 12)
      .map((r) => {
        const w = total2r ? Math.max(2, (r.senate2rProgram / total2r) * 100) : 0;
        return `
        <div class="fl-bar-row" title="${escapeHtml(r.key)}: ${fmtPhp(r.senate2rProgram)} (${pct(r.senate2rProgram, total2r)} of 2R program)">
          <span class="fl-bar-seg-label">${escapeHtml(r.key)}</span>
          <span class="fl-bar-track"><span class="fl-bar-fill" style="width:${w}%"></span></span>
          <span class="fl-bar-val">${fmtPhpShort(r.senate2rProgram)}</span>
        </div>`;
      })
      .join("");

    return `
      <div class="fl-kpi-grid">${kpisHtml}</div>
      <div class="fl-card">
        <div class="rg-toolbar">
          <input id="rg-group-search" type="search" placeholder="Filter ${escapeHtml(cfg.filterLabel)}…" value="${escapeHtml(state.groupSearch)}" />
          <select id="rg-group-region">
            <option value="all" ${state.groupRegion === "all" ? "selected" : ""}>All regions</option>
            ${regionOptions
              .map(
                (r) =>
                  `<option value="${escapeHtml(r)}" ${state.groupRegion === r ? "selected" : ""}>${escapeHtml(r)}</option>`
              )
              .join("")}
          </select>
          <select id="rg-group-sort">
            <option value="s2r_desc" ${state.groupSort === "s2r_desc" ? "selected" : ""}>Sort: Senate 2R program (High → Low)</option>
            <option value="nep_desc" ${state.groupSort === "nep_desc" ? "selected" : ""}>Sort: NEP (High → Low)</option>
            <option value="hgab_desc" ${state.groupSort === "hgab_desc" ? "selected" : ""}>Sort: House GAB (High → Low)</option>
            <option value="scr_desc" ${state.groupSort === "scr_desc" ? "selected" : ""}>Sort: SCR program (High → Low)</option>
            <option value="facs_desc" ${state.groupSort === "facs_desc" ? "selected" : ""}>Sort: Facilities (High → Low)</option>
            <option value="name_asc" ${state.groupSort === "name_asc" ? "selected" : ""}>Sort: Name (A → Z)</option>
          </select>
          <button type="button" class="rg-csv-btn" id="rg-csv-btn" title="Export the current view (respecting filter/sort) as CSV">⬇ Export CSV</button>
          <span style="font-size:12px;color:var(--text-muted)">${rows.length} ${escapeHtml(cfg.unitLabel)}</span>
        </div>
        ${table}
        <div class="fl-bars" style="padding:12px;">
          <div class="fl-bar-block">
            <span class="fl-bar-label">Senate 2R program by ${escapeHtml(cfg.unitLabel.toLowerCase())} (top 12)</span>
            ${bars}
          </div>
        </div>
      </div>`;
  }

  function renderRegionBody() {
    let rows = buildRegionStats();
    const totalNep = rows.reduce((s, r) => s + r.nep, 0);
    const totalHgab = rows.reduce((s, r) => s + r.hgab, 0);
    const totalScr = rows.reduce((s, r) => s + r.scrProgram, 0);
    const total2r = rows.reduce((s, r) => s + r.senate2rProgram, 0);
    const totalFacs = rows.reduce((s, r) => s + r.facilities, 0);

    const q = state.search.trim().toLowerCase();
    if (q) rows = rows.filter((r) => r.key.toLowerCase().includes(q));

    const sorters = {
      nep_desc: (a, b) => b.nep - a.nep || a.key.localeCompare(b.key),
      hgab_desc: (a, b) => b.hgab - a.hgab || a.key.localeCompare(b.key),
      scr_desc: (a, b) => b.scrProgram - a.scrProgram || a.key.localeCompare(b.key),
      s2r_desc: (a, b) => b.senate2rProgram - a.senate2rProgram || a.key.localeCompare(b.key),
      name_asc: (a, b) => a.key.localeCompare(b.key),
      facs_desc: (a, b) => b.facilities - a.facilities || a.key.localeCompare(b.key),
    };
    rows.sort(sorters[state.sort] || sorters.nep_desc);

    const lensNote = state.lens === "overall" ? "" : ` (${LENSES.find((l) => l.key === state.lens).label})`;
    const catNote = state.cat === "all" ? "" : ` · ${state.cat}`;
    const kpis = [
      { label: `NEP total${lensNote}`, val: fmtPhpShort(totalNep), sub: `${rows.length} regions${catNote}` },
      { label: `House GAB${lensNote}`, val: fmtPhpShort(totalHgab), sub: "House-approved GAB" },
      { label: `Senate SCR program${lensNote}`, val: fmtPhpShort(totalScr), sub: "HGAB + committee amendments" },
      { label: `Senate 2R program${lensNote}`, val: fmtPhpShort(total2r), sub: "HGAB + Annex A-3 net (+ annex-only)" },
    ];

    const kpisHtml = kpis
      .map(
        (k) => `
        <div class="fl-kpi">
          <span class="fl-kpi-label">${escapeHtml(k.label)}</span>
          <span class="fl-kpi-val">${escapeHtml(k.val)}</span>
          <span class="fl-kpi-sub">${escapeHtml(k.sub)}</span>
        </div>`
      )
      .join("");

    const bodyRows = rows
      .map((r) => {
        return `
          <tr class="rg-region-row" data-region="${escapeHtml(r.key)}" title="Click to view records in ${escapeHtml(r.key)}">
            <td style="text-align:left"><strong>${escapeHtml(r.key)}</strong><span class="rg-open-chip">open ▸</span></td>
            <td class="num">${r.facilities}</td>
            <td class="num">${fmtPhp(r.nep)}<span class="fl-muted"> (${pct(r.nep, totalNep)})</span></td>
            <td class="num">${fmtPhp(r.hgab)}<span class="fl-muted"> (${pct(r.hgab, totalHgab)})</span></td>
            <td class="num">${fmtPhp(r.scrProgram)}<span class="fl-muted"> (${pct(r.scrProgram, totalScr)})</span></td>
            <td class="num">${fmtPhp(r.senate2rProgram)}<span class="fl-muted"> (${pct(r.senate2rProgram, total2r)})</span></td>
            <td class="num">${fmtPhpShort(r.senate2rNet - r.scrNet)}</td>
            <td class="num">${r.annexCount ? `${r.annexCount} · ${fmtPhpShort(r.annexPhp)}` : "—"}</td>
          </tr>`;
      })
      .join("");

    const table = `
      <div class="fl-table-wrap">
        <table class="fl-table">
          <thead>
            <tr>
              <th style="text-align:left">Region</th>
              <th>Facilities</th>
              <th>NEP</th>
              <th>House GAB</th>
              <th>Senate SCR program</th>
              <th>Senate 2R program</th>
              <th>2R − SCR net</th>
              <th>Annex A-3 only</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
          <tfoot>
            <tr class="total-row">
              <td style="text-align:left">Total (${rows.length} regions)</td>
              <td class="num">${totalFacs}</td>
              <td class="num">${fmtPhp(totalNep)}</td>
              <td class="num">${fmtPhp(totalHgab)}</td>
              <td class="num">${fmtPhp(totalScr)}</td>
              <td class="num">${fmtPhp(total2r)}</td>
              <td class="num">${fmtPhpShort(rows.reduce((s, r) => s + (r.senate2rNet - r.scrNet), 0))}</td>
              <td class="num">${annexRows.length}</td>
            </tr>
          </tfoot>
        </table>
      </div>`;

    const bars = rows
      .slice()
      .sort((a, b) => b.senate2rProgram - a.senate2rProgram)
      .slice(0, 12)
      .map((r) => {
        const w = total2r ? Math.max(2, (r.senate2rProgram / total2r) * 100) : 0;
        return `
        <div class="fl-bar-row" title="${escapeHtml(r.key)}: ${fmtPhp(r.senate2rProgram)} (${pct(r.senate2rProgram, total2r)} of 2R program)">
          <span class="fl-bar-seg-label">${escapeHtml(r.key)}</span>
          <span class="fl-bar-track"><span class="fl-bar-fill" style="width:${w}%"></span></span>
          <span class="fl-bar-val">${fmtPhpShort(r.senate2rProgram)}</span>
        </div>`;
      })
      .join("");

    return `
      <div class="fl-kpi-grid">${kpisHtml}</div>
      <div class="fl-card">
        <div class="rg-toolbar">
          <input id="rg-search" type="search" placeholder="Filter region…" value="${escapeHtml(state.search)}" />
          <select id="rg-sort">
            <option value="nep_desc" ${state.sort === "nep_desc" ? "selected" : ""}>Sort: NEP (High → Low)</option>
            <option value="hgab_desc" ${state.sort === "hgab_desc" ? "selected" : ""}>Sort: House GAB (High → Low)</option>
            <option value="scr_desc" ${state.sort === "scr_desc" ? "selected" : ""}>Sort: SCR program (High → Low)</option>
            <option value="s2r_desc" ${state.sort === "s2r_desc" ? "selected" : ""}>Sort: Senate 2R program (High → Low)</option>
            <option value="facs_desc" ${state.sort === "facs_desc" ? "selected" : ""}>Sort: Facilities (High → Low)</option>
            <option value="name_asc" ${state.sort === "name_asc" ? "selected" : ""}>Sort: Region (A → Z)</option>
          </select>
          <button type="button" class="rg-csv-btn" id="rg-csv-btn" title="Export the current view (respecting filter/sort) as CSV">⬇ Export CSV</button>
          <span style="font-size:12px;color:var(--text-muted)">${rows.length} regions</span>
        </div>
        ${table}
        <div class="fl-bars" style="padding:12px;">
          <div class="fl-bar-block">
            <span class="fl-bar-label">Senate 2R program by region (top 12)</span>
            ${bars}
          </div>
        </div>
      </div>`;
  }

  function bindEvents(view) {
    const searchEl = view.querySelector("#rg-search");
    if (searchEl) {
      searchEl.addEventListener("input", (e) => {
        state.search = e.target.value;
        const pos = e.target.selectionStart;
        renderView();
        const next = document.getElementById("rg-search");
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      });
    }
    const sortEl = view.querySelector("#rg-sort");
    if (sortEl) {
      sortEl.addEventListener("change", (e) => {
        state.sort = e.target.value;
        renderView();
      });
    }
    // Province / LGU (group) subtab controls
    const groupSearchEl = view.querySelector("#rg-group-search");
    if (groupSearchEl) {
      groupSearchEl.addEventListener("input", (e) => {
        state.groupSearch = e.target.value;
        const pos = e.target.selectionStart;
        renderView();
        const next = document.getElementById("rg-group-search");
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      });
    }
    const groupRegionEl = view.querySelector("#rg-group-region");
    if (groupRegionEl) {
      groupRegionEl.addEventListener("change", (e) => {
        state.groupRegion = e.target.value;
        renderView();
      });
    }
    const groupSortEl = view.querySelector("#rg-group-sort");
    if (groupSortEl) {
      groupSortEl.addEventListener("change", (e) => {
        state.groupSort = e.target.value;
        renderView();
      });
    }
    const csvBtn = view.querySelector("#rg-csv-btn");
    if (csvBtn) {
      csvBtn.addEventListener("click", exportCurrentViewCsv);
    }
    view.querySelectorAll(".rg-region-row[data-region]").forEach((row) => {
      row.addEventListener("click", () => {
        openRegionModal(row.getAttribute("data-region"));
      });
    });
    view.querySelectorAll(".rg-region-row[data-group-row]").forEach((row) => {
      row.addEventListener("click", () => {
        openGroupModal(row.getAttribute("data-group-row"), state.sub);
      });
    });
  }

  // --- Modal -----------------------------------------------------------------

  function stagePass(fac) {
    const nep = (fac.budget && fac.budget.nep_total) || 0;
    const gab = (fac.budget && fac.budget.gab_total) || 0;
    const scrNet = facScrNet(fac);
    const r2net = facR2Net(fac);
    switch (modalFilter.stage) {
      case "nep":
        return nep > 0;
      case "hgab":
        return gab > 0;
      case "scr":
        return gab > 0 || scrNet !== 0;
      case "s2r":
        return gab > 0 || r2net;
      default:
        return true;
    }
  }

  function ensureModal() {
    let modal = document.getElementById(MODAL_ID);
    if (!modal) {
      modal = document.createElement("div");
      modal.id = MODAL_ID;
      modal.className = "rg-modal-overlay";
      modal.addEventListener("mousedown", (e) => {
        if (e.target === modal) closeModal();
      });
      document.body.appendChild(modal);
    }
    return modal;
  }

  function onKeydown(e) {
    if (e.key === "Escape" && modalStack.length) closeModal();
  }

  function openRegionModal(regionKey) {
    modalStack = [{ type: "region", regionKey }];
    modalFilter = { search: "", stage: "all" };
    renderModal();
  }

  function openGroupModal(groupKey, subKind) {
    modalStack = [{ type: "group", groupKey, subKind: subKind || state.sub }];
    modalFilter = { search: "", stage: "all" };
    renderModal();
  }

  function openFacilityModal(facCode, fromRegionKey) {
    modalStack = [{ type: "region", regionKey: fromRegionKey }, { type: "facility", facCode }];
    renderModal();
  }

  function closeModal() {
    const modal = document.getElementById(MODAL_ID);
    if (modal) modal.remove();
    modalStack = [];
    document.removeEventListener("keydown", onKeydown);
  }

  function popModal() {
    modalStack.pop();
    if (!modalStack.length) {
      closeModal();
    } else {
      if (modalStack[modalStack.length - 1].type === "region") {
        modalFilter = { search: modalFilter.search, stage: modalFilter.stage };
      }
      renderModal();
    }
  }

  function renderModal() {
    const top = modalStack[modalStack.length - 1];
    if (!top) return;
    const modal = ensureModal();
    document.addEventListener("keydown", onKeydown);
    if (top.type === "region") {
      renderRegionModal(modal, top.regionKey);
    } else if (top.type === "group") {
      renderGroupModal(modal, top.groupKey, top.subKind);
    } else {
      renderFacilityModal(modal, top.facCode, modalStack.length > 1 ? modalStack[0].regionKey : null);
    }
  }

  // Shared modal body for a group (region / province / LGU) bucket with same-shaped stats.
  function renderGroupRecordsModal(modal, group, groupLabel, groupTitlePrefix, backOf) {
    const q = modalFilter.search.trim().toLowerCase();
    let facs = group.facs.filter(stagePass);
    if (q) {
      facs = facs.filter(
        (f) =>
          (f.facility || "").toLowerCase().includes(q) ||
          (f.facility_code || "").toLowerCase().includes(q) ||
          (f.province || "").toLowerCase().includes(q)
      );
    }
    facs.sort((a, b) => {
      const ga = (a.budget && a.budget.gab_total) || 0;
      const gb2 = (b.budget && b.budget.gab_total) || 0;
      return gb2 - ga || String(a.facility || "").localeCompare(String(b.facility || ""));
    });

    const annexList = (group.annexRows || []).filter((x) => true);
    const annexShown = q ? annexList.filter((a) => String(a.annex_name || "").toLowerCase().includes(q)) : annexList;

    const facRows = facs
      .map((fac) => {
        const code = fac.facility_code;
        const nep = (fac.budget && fac.budget.nep_total) || 0;
        const gab = (fac.budget && fac.budget.gab_total) || 0;
        const scrNet = facScrNet(fac);
        const r2net = facR2Net(fac);
        return `
        <tr class="rg-modal-fac-row" data-fac="${escapeHtml(code)}" data-group="${escapeHtml(group.key)}" title="Click to view line items">
          <td>${escapeHtml(fac.facility || code)}</td>
          <td class="fl-muted">${escapeHtml(code)}</td>
          <td class="num">${nep ? fmtPhp(nep) : "—"}</td>
          <td class="num">${gab ? fmtPhp(gab) : "—"}</td>
          <td class="num">${fmtPhp(gab + scrNet)}</td>
          <td class="num">${fmtPhp(gab + r2net)}</td>
          <td class="num">${fmtPhpShort(r2net - scrNet)}</td>
          <td class="fl-muted">${escapeHtml(fac.province || "—")}</td>
          <td class="num fl-muted">${fac.budget_line_items ? fac.budget_line_items.length : 0}</td>
        </tr>`;
      })
      .join("");

    const annexRowsHtml = annexShown.length
      ? `
      <div class="rg-annex-head">⚠️ Annex A-3 only — ${annexShown.length} Senate insertions (no DOH facility join) · ${fmtPhp(annexShown.reduce((s, a) => s + (a.r2_php || 0), 0))}</div>
      <div class="fl-table-wrap">
        <table class="fl-table">
          <thead>
            <tr>
              <th style="text-align:left">Annex A-3 item</th>
              <th style="text-align:left">Category</th>
              <th style="text-align:left">Province</th>
              <th>Senate 2R</th>
            </tr>
          </thead>
          <tbody>
            ${annexShown
              .map(
                (a) => `
                <tr>
                  <td style="text-align:left">${escapeHtml(a.annex_name || "(unnamed)")}</td>
                  <td class="fl-muted" style="text-align:left">${escapeHtml(a.category || "—")}</td>
                  <td class="fl-muted" style="text-align:left">${escapeHtml(a.province || "—")}</td>
                  <td class="num">${fmtPhp(a.r2_php || 0)}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>`
      : "";

    const chips = [
      { label: groupLabel, val: String(group.facilities) },
      { label: `NEP${state.lens === "overall" ? "" : " · " + LENSES.find((l) => l.key === state.lens).label}`, val: fmtPhpShort(group.nep) },
      { label: `House GAB${state.lens === "overall" ? "" : " · " + LENSES.find((l) => l.key === state.lens).label}`, val: fmtPhpShort(group.hgab) },
      { label: `SCR program${state.lens === "overall" ? "" : " · " + LENSES.find((l) => l.key === state.lens).label}`, val: fmtPhpShort(group.scrProgram) },
      { label: `Senate 2R${state.lens === "overall" ? "" : " · " + LENSES.find((l) => l.key === state.lens).label}`, val: fmtPhpShort(group.senate2rProgram) },
      { label: `2R − SCR${state.lens === "overall" ? "" : " · " + LENSES.find((l) => l.key === state.lens).label}`, val: fmtPhpShort(group.senate2rNet - group.scrNet) },
      { label: "Annex-only", val: group.annexCount ? `${group.annexCount} · ${fmtPhpShort(group.annexPhp)}` : "0" },
    ];

    const regionsLine = group.regions ? Array.from(group.regions).sort().join(" · ") : "";

    modal.innerHTML = `
      <div class="rg-modal" role="dialog" aria-modal="true" aria-label="Records in ${escapeHtml(group.key)}">
        <div class="rg-modal-head">
          <div>
            <h3>${escapeHtml(groupTitlePrefix)}: ${escapeHtml(group.key)}</h3>
            <span class="rg-modal-sub">Facility records across NEP → HGAB → SCR → Senate 2R. Click a facility to view its budget line items.</span>
          </div>
          <button type="button" class="rg-modal-close" title="Close (Esc)">×</button>
        </div>
        <div class="rg-modal-kpis">
          ${chips.map((c) => `<div class="rg-chip"><span class="rg-chip-label">${escapeHtml(c.label)}</span><span class="rg-chip-val">${escapeHtml(c.val)}</span></div>`).join("")}
        </div>
        <div class="rg-modal-toolbar">
          <input id="rgm-search" type="search" placeholder="Search facility / code / province…" value="${escapeHtml(modalFilter.search)}" />
          <select id="rgm-stage">
            <option value="all" ${modalFilter.stage === "all" ? "selected" : ""}>All records</option>
            <option value="nep" ${modalFilter.stage === "nep" ? "selected" : ""}>In NEP only</option>
            <option value="hgab" ${modalFilter.stage === "hgab" ? "selected" : ""}>House-funded</option>
            <option value="scr" ${modalFilter.stage === "scr" ? "selected" : ""}>In SCR scope</option>
            <option value="s2r" ${modalFilter.stage === "s2r" ? "selected" : ""}>In Senate 2R</option>
          </select>
          <button type="button" class="rg-csv-btn" id="rgm-csv-btn" title="Export the filtered facility records (plus annex-only rows) as CSV">⬇ CSV</button>
          <span class="rg-count">${facs.length} facilities${annexShown.length ? ` · ${annexShown.length} annex-only` : ""}${regionsLine ? ` · ${escapeHtml(regionsLine)}` : ""}</span>
        </div>
        <div class="rg-modal-body">
          ${
            facs.length || annexShown.length
              ? `<div class="fl-table-wrap">
            <table class="fl-table">
              <thead>
                <tr>
                  <th style="text-align:left">Facility</th>
                  <th style="text-align:left">Code</th>
                  <th>NEP</th>
                  <th>House GAB</th>
                  <th>SCR program</th>
                  <th>Senate 2R</th>
                  <th>2R − SCR</th>
                  <th style="text-align:left">Province</th>
                  <th>Items</th>
                </tr>
              </thead>
              <tbody>${facRows || `<tr><td colspan="9" class="fl-muted" style="text-align:left;padding:10px 8px;">No facilities match the current filters.</td></tr>`}</tbody>
            </table>
          </div>
          ${annexRowsHtml}`
              : `<p class="fl-muted" style="padding:14px 0;">No records match the current filters.</p>`
          }
        </div>
        <div class="rg-modal-foot">
          ESC or click outside to close · ${escapeHtml(groupLabel.toLowerCase())} totals above are for all facilities in ${escapeHtml(group.key)} (filters apply to the list only)
        </div>
      </div>
    `;

    wireBaseModal(modal);
    const searchEl = modal.querySelector("#rgm-search");
    if (searchEl) {
      searchEl.addEventListener("input", (e) => {
        modalFilter.search = e.target.value;
        const pos = e.target.selectionStart;
        renderModal();
        const next = document.getElementById(MODAL_ID).querySelector("#rgm-search");
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      });
    }
    const stageEl = modal.querySelector("#rgm-stage");
    if (stageEl) {
      stageEl.addEventListener("change", (e) => {
        modalFilter.stage = e.target.value;
        renderModal();
      });
    }
    const modalCsvBtn = modal.querySelector("#rgm-csv-btn");
    if (modalCsvBtn) {
      modalCsvBtn.addEventListener("click", () => {
        exportGroupModalCsv(group, facs, annexShown, groupTitlePrefix);
      });
    }
    modal.querySelectorAll(".rg-modal-fac-row").forEach((row) => {
      row.addEventListener("click", () => {
        openFacilityModal(row.getAttribute("data-fac"), backOf(row));
      });
    });
  }

  // Export a group modal's facility records (with current modal filters)
  // plus annex-only insertions, mirroring the on-screen table.
  function exportGroupModalCsv(group, facs, annexShown, groupTitlePrefix) {
    const level = String(groupTitlePrefix || "group").toLowerCase().replace(/[\s/]+/g, "_");
    const header = [
      "level",
      "lens",
      "category_filter",
      "group",
      "record_type",
      "facility_code",
      "facility",
      "category",
      "region",
      "province",
      "nep_php",
      "hgab_php",
      "scr_net_php",
      "scr_program_php",
      "senate_2r_net_php",
      "senate_2r_program_php",
      "s2r_minus_scr_php",
      "line_items",
    ];
    const rows = facs.map((fac) => {
      const nep = lensOf(fac, "nep");
      const gab = lensOf(fac, "gab");
      const scrNet = facScrNet(fac);
      const r2net = facR2Net(fac);
      return [
        level,
        state.lens,
        state.cat,
        group.key,
        "facility",
        fac.facility_code,
        fac.facility || fac.facility_code,
        fac.category || "",
        regionKey(fac.region),
        fac.province || "",
        nep,
        gab,
        scrNet,
        gab + scrNet,
        r2net,
        gab + r2net,
        r2net - scrNet,
        fac.budget_line_items ? fac.budget_line_items.length : 0,
      ];
    });
    for (const a of annexShown) {
      rows.push([
        level,
        state.lens,
        state.cat,
        group.key,
        "annex_a3_only",
        "",
        a.annex_name || "(unnamed)",
        a.category || "",
        regionKey(a.region),
        a.province || "",
        0,
        0,
        0,
        0,
        a.r2_php || 0,
        a.r2_php || 0,
        (a.r2_php || 0) - 0,
        0,
      ]);
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const safeKey = String(group.key).replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "group";
    downloadCsv(`hfep_2027_${level}_${safeKey}_${stamp}.csv`, header, rows);
  }

  // Generic group modal shell (provinces + municipalities/cities).
  function renderGroupModal(modal, groupKey, subKind) {
    const cfg = GROUP_CFG[subKind] || GROUP_CFG.lgus;
    const stats = groupStatsByKey(cfg.buildRows());
    const g = stats.get(groupKey);
    if (!g) {
      modal.innerHTML = `
        <div class="rg-modal">
          <div class="rg-modal-head"><h3>${escapeHtml(groupKey)}</h3><button type="button" class="rg-modal-close">×</button></div>
          <div class="rg-modal-body fl-muted" style="padding:14px 16px;">No records found for this ${escapeHtml(cfg.unitLabel.toLowerCase())}.</div>
        </div>`;
      wireBaseModal(modal);
      return;
    }
    // Annex-only rows attributed to this group (province-based for both views).
    g.annexRows = annexRows.filter(
      (x) => (normLgu(x.province || "") || NO_LGU) === g.key
    );
    renderGroupRecordsModal(
      modal,
      g,
      "Facilities",
      cfg.modalPrefix,
      (row) => row.getAttribute("data-group") || groupKey
    );
  }

  function renderRegionModal(modal, regionKey) {
    const stats = groupStatsByKey(buildRegionStats());
    const r = stats.get(regionKey);
    if (!r) {
      modal.innerHTML = `
        <div class="rg-modal">
          <div class="rg-modal-head"><h3>${escapeHtml(regionKey)}</h3><button type="button" class="rg-modal-close">×</button></div>
          <div class="rg-modal-body fl-muted" style="padding:14px 16px;">No records found for this region.</div>
        </div>`;
      wireBaseModal(modal);
      return;
    }
    r.annexRows = annexRows.filter((x) => regionKeyOf(x.region) === r.key);
    renderGroupRecordsModal(modal, r, "Facilities", "Region", () => regionKey);
  }

  function renderFacilityModal(modal, facCode, fromRegionKey) {
    const fac = (facsCache || []).find((f) => f.facility_code === facCode);
    if (!fac) {
      modal.innerHTML = `
        <div class="rg-modal">
          <div class="rg-modal-head"><h3>Facility not found</h3><button type="button" class="rg-modal-close">×</button></div>
        </div>`;
      wireBaseModal(modal);
      return;
    }
    const fromGroup =
      modalStack.length > 1 && modalStack[0].type === "group" ? modalStack[0].groupKey : null;
    const fromGroupKind =
      modalStack.length > 1 && modalStack[0].type === "group" ? modalStack[0].subKind : null;
    const items = Array.isArray(fac.budget_line_items) ? fac.budget_line_items : [];
    const nep = lensOf(fac, "nep");
    const gab = lensOf(fac, "gab");
    const scrNet = facScrNet(fac);
    const r2net = facR2Net(fac);

    const itemRows = items.length
      ? items
          .map((it) => {
            const n = it.nep || {};
            const g = it.gab || {};
            const s = it.senate || {};
            const scr = (g.total || 0) + (s.total || 0);
            return `
          <tr>
            <td style="text-align:left">${escapeHtml(it.subcategory || it.category || "—")}</td>
            <td class="num">${n.total ? fmtPhp(n.total) : "—"}</td>
            <td class="num">${g.total ? fmtPhp(g.total) : "—"}</td>
            <td class="num">${s.total ? fmtPhp(s.total) : "—"}</td>
            <td class="num">${fmtPhp(scr)}</td>
            <td class="num fl-muted">I:${fmtPhpShort(n.infra || 0)} E:${fmtPhpShort(n.equipment || 0)} M:${fmtPhpShort(n.motor_vehicle || 0)}</td>
          </tr>`;
          })
          .join("")
      : `<tr><td colspan="6" class="fl-muted" style="text-align:left;padding:10px 8px;">No budget line items on record.</td></tr>`;

    const chips = [
      { label: "NEP", val: fmtPhpShort(nep) },
      { label: "House GAB", val: fmtPhpShort(gab) },
      { label: "SCR program", val: fmtPhpShort(gab + scrNet) },
      { label: "Senate 2R", val: fmtPhpShort(gab + r2net) },
      { label: "2R − SCR", val: fmtPhpShort(r2net - scrNet) },
    ];

    modal.innerHTML = `
      <div class="rg-modal" role="dialog" aria-modal="true" aria-label="Facility ${escapeHtml(facCode)}">
        <div class="rg-modal-head">
          <div>
            <h3>${escapeHtml(fac.facility || facCode)}</h3>
            <span class="rg-modal-sub">${escapeHtml(facCode)} · ${escapeHtml(fac.province || "—")} · ${escapeHtml(regionKey(fac.region))}</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            ${fromRegionKey ? `<button type="button" class="rg-back-btn" title="Back to region records">← ${escapeHtml(fromRegionKey)}</button>` : ""}
            ${fromGroup ? `<button type="button" class="rg-back-btn" title="Back to ${escapeHtml(fromGroupKind === "provinces" ? "province" : "municipality/city")} records">← ${escapeHtml(fromGroup)}</button>` : ""}
            <button type="button" class="rg-modal-close" title="Close (Esc)">×</button>
          </div>
        </div>
        <div class="rg-modal-kpis">
          ${chips.map((c) => `<div class="rg-chip"><span class="rg-chip-label">${escapeHtml(c.label)}</span><span class="rg-chip-val">${escapeHtml(c.val)}</span></div>`).join("")}
        </div>
        <div class="rg-modal-body">
          <div class="fl-table-wrap">
            <table class="fl-table">
              <thead>
                <tr>
                  <th style="text-align:left">Line item (subcategory)</th>
                  <th>NEP</th>
                  <th>House GAB</th>
                  <th>Senate comm. amend.</th>
                  <th>SCR line total</th>
                  <th style="text-align:left">NEP breakdown (I/E/M)</th>
                </tr>
              </thead>
              <tbody>${itemRows}</tbody>
              <tfoot>
                <tr class="total-row">
                  <td style="text-align:left">Facility total</td>
                  <td class="num">${fmtPhp(items.reduce((s, it) => s + ((it.nep && it.nep.total) || 0), 0))}</td>
                  <td class="num">${fmtPhp(items.reduce((s, it) => s + ((it.gab && it.gab.total) || 0), 0))}</td>
                  <td class="num">${fmtPhp(items.reduce((s, it) => s + ((it.senate && it.senate.total) || 0), 0))}</td>
                  <td class="num">${fmtPhp(items.reduce((s, it) => s + (((it.gab && it.gab.total) || 0) + ((it.senate && it.senate.total) || 0)), 0))}</td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
        <div class="rg-modal-foot">
          Senate 2R is applied at facility level (Annex A-3 net), not per line item · ${items.length} line items
        </div>
      </div>
    `;

    wireBaseModal(modal);
    const backBtn = modal.querySelector(".rg-back-btn");
    if (backBtn) {
      backBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        popModal();
      });
    }
  }

  function regionKeyOf(raw) {
    return regionKey(raw);
  }

  function wireBaseModal(modal) {
    const closeBtn = modal.querySelector(".rg-modal-close");
    if (closeBtn) closeBtn.addEventListener("click", () => closeModal());
  }

  // --- Data loading ----------------------------------------------------------

  async function ensureDataLoaded() {
    if (facsCache) return;
    try {
      const { catalog, movements } = window.hfepData;
      facsCache = catalog.facilities;
      movCache = movements;
    } catch (err) {
      loadError = String(err);
    }
    if (isActive) renderView();
  }

  // --- Tab injection plumbing (same pattern as flags/movements tabs) -----------

  function getAppShell() {
    return document.querySelector(".app-shell");
  }

  function setOtherViewsHidden(hidden) {
    const shell = getAppShell();
    if (!shell) return;
    for (const child of shell.children) {
      if (child.classList.contains("topbar") || child.id === VIEW_ID) continue;
      child.classList.toggle("rg-hidden", hidden);
    }
  }

  function ensureView() {
    const shell = getAppShell();
    if (!shell) return null;
    let view = document.getElementById(VIEW_ID);
    if (!view) {
      view = document.createElement("div");
      view.id = VIEW_ID;
      view.className = "rg-hidden";
      shell.appendChild(view);
    }
    return view;
  }

  function activateRegions(navTabs, btn) {
    isActive = true;
    const view = ensureView();
    if (!view) return;
    for (const tab of navTabs.querySelectorAll(".nav-tab")) {
      tab.classList.remove("active");
    }
    btn.classList.add("active");
    setOtherViewsHidden(true);
    view.classList.remove("rg-hidden");
    renderView();
    ensureDataLoaded();
  }

  function deactivateRegions(navTabs, clickedTab) {
    if (!isActive) return;
    isActive = false;
    closeModal();
    const view = document.getElementById(VIEW_ID);
    if (view) view.classList.add("rg-hidden");
    setOtherViewsHidden(false);
    const rgBtn = navTabs.querySelector(`[${TAB_ATTR}]`);
    if (rgBtn) rgBtn.classList.remove("active");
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
    btn.textContent = TAB_LABEL;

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
      activateRegions(navTabs, btn);
    });

    navTabs.addEventListener(
      "click",
      (e) => {
        const tab = e.target.closest(".nav-tab");
        if (!tab || tab.hasAttribute(TAB_ATTR)) return;
        deactivateRegions(navTabs, tab);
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
