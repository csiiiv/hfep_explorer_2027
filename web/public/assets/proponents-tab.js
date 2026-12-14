(() => {
  const TAB_ATTR = "data-hfep-proponents-tab";
  const VIEW_ID = "hfep-proponents-view";
  const TAB_LABEL = "Proponents";
  let isActive = false;
  let facsCache = null; // facilities from /api/facilities
  let movCache = null; // facility_code -> aggregated 2R movement (mirrors flags-tab.js)
  let annexOnlyCount = 0;
  let loadError = null;

  const STAGES = [
    { key: "nep", label: "NEP" },
    { key: "hgab", label: "HGAB" },
    { key: "scr", label: "SCR" },
    { key: "senate_2r", label: "Senate 2R" },
  ];

  // Proponent cell is considered a real actor unless obviously junk.
  function cleanProponent(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const low = s.toLowerCase();
    if (["n/a", "na", "none", "none.", "-", "—", "tbd", "to follow"].includes(low)) return "";
    return s.replace(/\s+/g, " ");
  }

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

  // --- Senate 2R movement aggregation (mirrors flags-tab.js) -------------

  function aggregateMovements(movJson) {
    movCache = new Map();
    annexOnlyCount = 0;
    if (!movJson || !Array.isArray(movJson.facility_movements)) return;
    for (const r of movJson.facility_movements) {
      if (!r.facility_code) {
        annexOnlyCount += 1;
        continue;
      }
      const prev = movCache.get(r.facility_code);
      if (!prev) {
        movCache.set(r.facility_code, {
          status: r.status || "",
          r2: r.r2_php || 0,
          scr: r.scr_php || 0,
        });
        continue;
      }
      const statuses = new Set([prev.status, r.status].filter(Boolean));
      prev.r2 += r.r2_php || 0;
      prev.scr += r.scr_php || 0;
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

  function senate2rRecord(fac) {
    if (!movCache) return null;
    const mv = movCache.get(fac.facility_code);
    if (!mv) return null;
    if (mv.status === "dropped") return null;
    if (!mv.r2) return null;
    return mv;
  }

  // Stage presence: NEP / HGAB / SCR (registry sheet or A-2 amendment) / Senate 2R.
  function stagePresence(fac) {
    const b = fac.budget || {};
    const ss = fac.sheet_support || {};
    const mv = movCache ? movCache.get(fac.facility_code) : null;
    return {
      nep: (b.nep_total || 0) > 0,
      hgab: (b.gab_total || 0) > 0,
      scr: !!(ss.matched && ss.sheet) || !!(mv && mv.scr),
      senate_2r: senate2rRecord(fac) !== null,
    };
  }

  // --- Grouping -------------------------------------------------------------

  function groupKey(f) {
    const ss = f.sheet_support || {};
    const prop = cleanProponent(ss.proponent);
    if (prop) return "named";
    if (ss.matched && ss.sheet) {
      const pol = String(ss.requested_by_politicians || "").toUpperCase();
      return pol === "TRUE" ? "politician_flag_only" : "sheet_no_proponent";
    }
    return "no_sheet_match";
  }

  function buildGroups(facs) {
    const groups = new Map();
    for (const f of facs) {
      const ss = f.sheet_support || {};
      const key = groupKey(f);
      if (!groups.has(key)) {
        groups.set(key, { key, facilities: [], byProponent: new Map() });
      }
      const g = groups.get(key);
      g.facilities.push(f);
      if (key === "named") {
        const name = cleanProponent(ss.proponent);
        if (!g.byProponent.has(name)) g.byProponent.set(name, []);
        g.byProponent.get(name).push(f);
      }
    }
    return groups;
  }

  function groupLabel(key) {
    switch (key) {
      case "named":
        return "Named proponent";
      case "politician_flag_only":
        return 'Flagged "REQUESTED BY POLITICIANS?" but no named proponent';
      case "sheet_no_proponent":
        return "Sheet-matched, proponent cell empty";
      default:
        return "No CHD sheet match";
    }
  }

  function stageBadgeHtml(p) {
    return STAGES.map((s) => {
      const on = p[s.key];
      return `<span class="pp-stage ${on ? "on" : ""}" title="${s.label}${on ? " present" : " absent"}">${s.label}</span>`;
    }).join("");
  }

  // --- View state -----------------------------------------------------------

  const state = {
    group: "named",
    proponent: null, // null = summary list of proponents
    search: "",
    region: "all",
    stage: "all",
  };

  function distinctRegions(facs) {
    return Array.from(new Set(facs.map((f) => f.region).filter(Boolean))).sort();
  }

  function facMatches(f, p) {
    if (state.region !== "all" && f.region !== state.region) return false;
    if (state.stage !== "all" && !p[state.stage]) return false;
    if (state.search) {
      const ss = f.sheet_support || {};
      const hay = [
        f.facility_code,
        f.facility,
        f.region,
        f.province,
        ss.proponent,
        ss.sheet_facility,
        ss.project_description,
        ss.sheet,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(state.search)) return false;
    }
    return true;
  }

  function facRowHtml(f) {
    const ss = f.sheet_support || {};
    const p = stagePresence(f);
    const prop = cleanProponent(ss.proponent) || "—";
    const pol = String(ss.requested_by_politicians || "").toUpperCase() === "TRUE";
    const mv = movCache ? movCache.get(f.facility_code) : null;
    return `
      <tr class="pp-fac-row" data-code="${escapeHtml(f.facility_code)}">
        <td>
          <div class="pp-fac-name">${escapeHtml(f.facility)}</div>
          <div class="pp-fac-sub">${escapeHtml(f.facility_code)} · ${escapeHtml(f.region || "")} · ${escapeHtml(f.province || "")}</div>
        </td>
        <td class="pp-cell">${escapeHtml(prop)}</td>
        <td class="pp-cell">${pol ? '<span class="pp-pol">✔ politician-flagged</span>' : ""}</td>
        <td class="pp-cell">${stageBadgeHtml(p)}</td>
        <td class="pp-cell">${escapeHtml(ss.sheet || (ss.matched ? "matched" : "—"))}${ss.tab ? ` · ${escapeHtml(ss.tab)}${ss.row ? ` r${ss.row}` : ""}` : ""}</td>
        <td class="pp-cell">${fmtPhpShort((f.budget || {}).gab_total || 0)}${mv ? `<div class="pp-fac-sub">2R ${fmtPhpShort(mv.r2)}</div>` : ""}</td>
      </tr>`;
  }

  function renderView() {
    const view = document.getElementById(VIEW_ID);
    if (!view) return;
    if (!facsCache) {
      view.innerHTML =
        '<div class="pp-container"><div class="pp-card">Loading facilities and budget movements…</div></div>';
      return;
    }
    if (loadError) {
      view.innerHTML = `<div class="pp-container"><div class="pp-card">Could not load catalog data: ${escapeHtml(loadError)}</div></div>`;
      return;
    }

    const groups = buildGroups(facsCache);
    const total = facsCache.length;

    // KPI strip: group coverage
    const kpis = [
      { key: "named", label: "Named proponents", cls: "accent" },
      { key: "sheet_no_proponent", label: "Sheet row, no proponent", cls: "warn" },
      { key: "politician_flag_only", label: "Politician-flag, no name", cls: "purple" },
      { key: "no_sheet_match", label: "No sheet match", cls: "" },
    ].map((k) => {
      const g = groups.get(k.key);
      const n = g ? g.facilities.length : 0;
      return `
        <div class="pp-kpi ${k.cls}">
          <span class="pp-kpi-label">${escapeHtml(k.label)}</span>
          <span class="pp-kpi-val">${n}</span>
          <span class="pp-kpi-sub">${pct(n, total)} of ${total} facilities</span>
        </div>`;
    }).join("");

    const regions = distinctRegions(facsCache);
    const regionOptions =
      '<option value="all">All regions</option>' +
      regions.map((r) => `<option value="${escapeHtml(r)}" ${state.region === r ? "selected" : ""}>${escapeHtml(r)}</option>`).join("");
    const stageOptions =
      '<option value="all">Any budget stage</option>' +
      STAGES.map((s) => `<option value="${s.key}" ${state.stage === s.key ? "selected" : ""}>In ${s.label}</option>`).join("");

    let body = "";
    if (state.group === "named" && state.proponent) {
      // Facility table for one proponent
      const g = groups.get("named");
      const list = (g && g.byProponent.get(state.proponent)) || [];
      const filtered = list.filter((f) => facMatches(f, stagePresence(f)));
      const sums = filtered.reduce(
        (acc, f) => {
          acc.nep += (f.budget.nep_total || 0);
          acc.gab += (f.budget.gab_total || 0);
          const mv = movCache ? movCache.get(f.facility_code) : null;
          if (mv) acc.r2 += mv.r2 || 0;
          return acc;
        },
        { nep: 0, gab: 0, r2: 0 }
      );
      body = `
        <div class="pp-card">
          <div class="pp-card-title">
            <h3>${escapeHtml(state.proponent)} — ${filtered.length} facilities</h3>
            <button type="button" class="pp-btn" id="pp-back">← All proponents</button>
          </div>
          <p class="pp-card-sub">
            NEP ${fmtPhp(sums.nep)} · HGAB ${fmtPhp(sums.gab)} · Senate 2R net ${fmtPhp(sums.r2)}.
            Stage presence per facility: NEP = executive proposal · HGAB = House GAB · SCR = Senate committee report stage (Annex A-2 amendment or CHD registry row) · Senate 2R = Annex A-3 net amendment surviving 2nd Reading.
          </p>
          <div class="pp-filters">
            <input id="pp-search" type="text" placeholder="Filter facilities…" value="${escapeHtml(state.search)}" />
            <select id="pp-region">${regionOptions}</select>
            <select id="pp-stage">${stageOptions}</select>
          </div>
          <div class="pp-table-wrap">
            <table class="pp-table">
              <thead>
                <tr>
                  <th style="text-align:left">Facility</th>
                  <th style="text-align:left">Proponent</th>
                  <th style="text-align:left">Politician flag</th>
                  <th style="text-align:left">Budget stages</th>
                  <th style="text-align:left">Sheet ref</th>
                  <th style="text-align:left">HGAB / 2R net</th>
                </tr>
              </thead>
              <tbody>${filtered.map(facRowHtml).join("") || '<tr><td colspan="6" class="pp-empty">No facilities match the filters.</td></tr>'}</tbody>
            </table>
          </div>
          <p class="pp-footnote">Click a facility row to open it in the Explorer tab. Proponent / sheet data from CHD registry workbooks (data/hfep_sheets); 2R amounts from Annex A-3 collation (hfep_movements.json).</p>
        </div>`;
    } else if (state.group === "named") {
      // Proponent ranking
      const g = groups.get("named");
      const entries = g ? Array.from(g.byProponent.entries()) : [];
      const rows = entries
        .map(([name, list]) => {
          const sums = list.reduce(
            (acc, f) => {
              acc.nep += f.budget.nep_total || 0;
              acc.gab += f.budget.gab_total || 0;
              const mv = movCache ? movCache.get(f.facility_code) : null;
              if (mv) acc.r2 += mv.r2 || 0;
              for (const s of STAGES) if (stagePresence(f)[s.key]) acc.stages[s.key] += 1;
              acc.regions.add(f.region);
              return acc;
            },
            { nep: 0, gab: 0, r2: 0, stages: { nep: 0, hgab: 0, scr: 0, senate_2r: 0 }, regions: new Set() }
          );
          return { name, list, sums };
        })
        .sort((a, b) => b.list.length - a.list.length || b.sums.gab - a.sums.gab);
      body = `
        <div class="pp-card">
          <div class="pp-card-title">
            <h3>Proponents — ${rows.length} distinct · ${g ? g.facilities.length : 0} facilities named</h3>
          </div>
          <p class="pp-card-sub">
            From the <code>PROPONENT</code> column of CHD HFEP registry sheets. These workbooks are the CHDs' ongoing working
            documents — proponent capture is sparse (108 of 757 catalog facilities) and regionally uneven; use this as a
            partial view of who is proposing projects, not a complete one.
          </p>
          <div class="pp-table-wrap">
            <table class="pp-table">
              <thead>
                <tr>
                  <th style="text-align:left">Proponent</th>
                  <th>Facilities</th>
                  <th>NEP</th>
                  <th>HGAB</th>
                  <th>2R net</th>
                  <th>In NEP</th>
                  <th>In HGAB</th>
                  <th>In SCR</th>
                  <th>In 2R</th>
                  <th style="text-align:left">Regions</th>
                </tr>
              </thead>
              <tbody>
                ${rows
                  .map(
                    (r) => `
                <tr class="pp-prop-row" data-name="${escapeHtml(r.name)}">
                  <td style="text-align:left">${escapeHtml(r.name)}</td>
                  <td class="num">${r.list.length}</td>
                  <td class="num">${fmtPhpShort(r.sums.nep)}</td>
                  <td class="num">${fmtPhpShort(r.sums.gab)}</td>
                  <td class="num">${fmtPhpShort(r.sums.r2)}</td>
                  <td class="num">${r.sums.stages.nep}</td>
                  <td class="num">${r.sums.stages.hgab}</td>
                  <td class="num">${r.sums.stages.scr}</td>
                  <td class="num">${r.sums.stages.senate_2r}</td>
                  <td style="text-align:left" class="pp-fac-sub">${escapeHtml(Array.from(r.sums.regions).filter(Boolean).sort().join(", "))}</td>
                </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
          <p class="pp-footnote">Click a proponent to inspect their facilities. "In SCR" counts facilities with a CHD registry row or an Annex A-2 committee amendment; "In 2R" counts facilities with a surviving Annex A-3 net amendment.</p>
        </div>`;
    } else {
      // Generic group facility table
      const g = groups.get(state.group);
      const list = (g && g.facilities) || [];
      const filtered = list.filter((f) => facMatches(f, stagePresence(f)));
      body = `
        <div class="pp-card">
          <div class="pp-card-title">
            <h3>${escapeHtml(groupLabel(state.group))} — ${filtered.length} facilities</h3>
            <button type="button" class="pp-btn" id="pp-back">← Group overview</button>
          </div>
          <div class="pp-filters">
            <input id="pp-search" type="text" placeholder="Filter facilities…" value="${escapeHtml(state.search)}" />
            <select id="pp-region">${regionOptions}</select>
            <select id="pp-stage">${stageOptions}</select>
          </div>
          <div class="pp-table-wrap">
            <table class="pp-table">
              <thead>
                <tr>
                  <th style="text-align:left">Facility</th>
                  <th style="text-align:left">Proponent</th>
                  <th style="text-align:left">Politician flag</th>
                  <th style="text-align:left">Budget stages</th>
                  <th style="text-align:left">Sheet ref</th>
                  <th style="text-align:left">HGAB / 2R net</th>
                </tr>
              </thead>
              <tbody>${filtered.map(facRowHtml).join("") || '<tr><td colspan="6" class="pp-empty">No facilities match the filters.</td></tr>'}</tbody>
            </table>
          </div>
          <p class="pp-footnote">Click a facility row to open it in the Explorer tab.</p>
        </div>`;
    }

    const groupTabs = [
      { key: "named", label: "Named proponents" },
      { key: "sheet_no_proponent", label: "Sheet, no proponent" },
      { key: "politician_flag_only", label: "Politician flag only" },
      { key: "no_sheet_match", label: "No sheet match" },
    ]
      .map((gt) => {
        const g = groups.get(gt.key);
        const n = g ? g.facilities.length : 0;
        return `<button type="button" class="pp-tab ${state.group === gt.key ? "active" : ""}" data-group="${gt.key}">${escapeHtml(gt.label)} (${n})</button>`;
      })
      .join("");

    view.innerHTML = `
      <div class="pp-container">
        <div class="pp-header">
          <div>
            <h2>HFEP 2027 — Proponents Explorer</h2>
            <p>
              Facilities and their proponents from CHD HFEP registry workbooks (Google Sheets). The registry sheets are
              the CHDs' ongoing working documents for the 2027 cycle, so this view is a live window into proposal
              sponsorship: who requests a project, whether it survives into the NEP, House GAB (HGAB), the Senate
              committee report (SCR), and Senate 2nd Reading (2R) amendments.
            </p>
          </div>
        </div>
        <div class="pp-kpi-grid">${kpis}</div>
        <div class="pp-card">
          <div class="pp-tabs">${groupTabs}</div>
        </div>
        ${body}
        <p class="pp-footnote">
          NEP = National Expenditure Program · HGAB = House-approved GAB · SCR = Senate committee report stage
          (Annex A-2 amendment or CHD registry row) · Senate 2R = Annex A-3 net amendment surviving 2nd Reading.
          Proponent data is sparse (~14% of catalog facilities) — treat absence of a proponent as "not captured in the
          working sheets", not as "no proponent".
        </p>
      </div>`;

    wireEvents(view);
  }

  function wireEvents(view) {
    const back = view.querySelector("#pp-back");
    if (back) back.addEventListener("click", () => {
      state.proponent = null;
      renderView();
    });

    view.querySelectorAll(".pp-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.group = btn.getAttribute("data-group");
        state.proponent = null;
        renderView();
      });
    });

    view.querySelectorAll(".pp-prop-row").forEach((row) => {
      row.addEventListener("click", () => {
        state.proponent = row.getAttribute("data-name");
        renderView();
        const el = document.getElementById(VIEW_ID);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    view.querySelectorAll(".pp-fac-row").forEach((row) => {
      row.addEventListener("click", () => {
        const code = row.getAttribute("data-code");
        if (!code) return;
        window.location.href = `/?facility=${encodeURIComponent(code)}`;
      });
    });

    const search = view.querySelector("#pp-search");
    if (search) {
      search.addEventListener("input", (e) => {
        state.search = e.target.value.trim().toLowerCase();
        const tbody = view.querySelector(".pp-table tbody");
        if (tbody) {
          // re-render only rows for snappy filtering
          renderView();
          const again = document.getElementById(VIEW_ID)?.querySelector("#pp-search");
          if (again) again.focus();
        }
      });
    }
    const region = view.querySelector("#pp-region");
    if (region) region.addEventListener("change", (e) => { state.region = e.target.value; renderView(); });
    const stage = view.querySelector("#pp-stage");
    if (stage) stage.addEventListener("change", (e) => { state.stage = e.target.value; renderView(); });
  }

  // --- Data loading ----------------------------------------------------------

  async function ensureDataLoaded() {
    if (facsCache) return;
    try {
      const [facRes, movRes] = await Promise.all([
        fetch("/api/facilities", { credentials: "same-origin" }),
        fetch("/api/movements", { credentials: "same-origin" }).catch(() => null),
      ]);
      if (!facRes.ok) {
        loadError = `HTTP ${facRes.status} from /api/facilities`;
        if (isActive) renderView();
        return;
      }
      const data = await facRes.json();
      facsCache = Array.isArray(data.facilities) ? data.facilities : [];
      if (movRes && movRes.ok) {
        aggregateMovements(await movRes.json());
      }
    } catch (err) {
      loadError = String(err);
    }
    if (isActive) renderView();
  }

  // --- Tab injection plumbing (same pattern as movements/coverage/flags tabs) --

  function getAppShell() {
    return document.querySelector(".app-shell");
  }

  function setOtherViewsHidden(hidden) {
    const shell = getAppShell();
    if (!shell) return;
    for (const child of shell.children) {
      if (child.classList.contains("topbar") || child.id === VIEW_ID) continue;
      child.classList.toggle("pp-hidden", hidden);
    }
  }

  function ensureView() {
    const shell = getAppShell();
    if (!shell) return null;
    let view = document.getElementById(VIEW_ID);
    if (!view) {
      view = document.createElement("div");
      view.id = VIEW_ID;
      view.className = "pp-hidden";
      shell.appendChild(view);
    }
    return view;
  }

  function activateProponents(navTabs, btn) {
    isActive = true;
    const view = ensureView();
    if (!view) return;
    for (const tab of navTabs.querySelectorAll(".nav-tab")) {
      tab.classList.remove("active");
    }
    btn.classList.add("active");
    setOtherViewsHidden(true);
    view.classList.remove("pp-hidden");
    renderView();
    ensureDataLoaded();
  }

  function deactivateProponents(navTabs, clickedTab) {
    if (!isActive) return;
    isActive = false;
    const view = document.getElementById(VIEW_ID);
    if (view) view.classList.add("pp-hidden");
    setOtherViewsHidden(false);
    const ppBtn = navTabs.querySelector(`[${TAB_ATTR}]`);
    if (ppBtn) ppBtn.classList.remove("active");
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
      activateProponents(navTabs, btn);
    });

    navTabs.addEventListener(
      "click",
      (e) => {
        const tab = e.target.closest(".nav-tab");
        if (!tab || tab.hasAttribute(TAB_ATTR)) return;
        deactivateProponents(navTabs, tab);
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
