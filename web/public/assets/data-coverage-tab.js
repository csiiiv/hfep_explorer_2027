(() => {
  const TAB_ATTR = "data-hfep-coverage-tab";
  const VIEW_ID = "hfep-coverage-view";
  let isActive = false;
  let lastValidations = null;

  const DATA = {
    scr: {
      totalAllocation: 15513059000,
      facilityRecords: 651,
      componentRecords: 727,
      nepEntries: 464,
      hgabEntries: 513,
      hgabAllocation: 10022000000,
      senateEntries: 174,
      senateNetAmendment: 5491400000,
    },
    coverage: {
      notDownloaded: {
        records: 404,
        recordShare: 62.06,
        allocation: 10870753000,
        allocationShare: 70.07,
        signInRequiredRecords: 381,
        signInRequiredAllocation: 10242000000,
        otherRecords: 23,
        otherAllocation: 628750000,
      },
      downloaded: {
        records: 247,
        recordShare: 37.94,
        allocation: 4642306000,
        allocationShare: 29.93,
      },
      validatedBaseline: {
        records: 0,
        recordShare: 0,
        allocation: 0,
      },
    },
    origins: [
      {
        origin: "NEP",
        records: 358,
        notDownloadedRecords: 168,
        downloadedRecords: 190,
        notDownloadedRecordPct: 46.93,
        notDownloadedAlloc: 5885771000,
        downloadedAlloc: 3166391000,
        totalAlloc: 9052162000,
        notDownloadedAllocPct: 65.02,
      },
      {
        origin: "House GAB",
        records: 159,
        notDownloadedRecords: 119,
        downloadedRecords: 40,
        notDownloadedRecordPct: 74.84,
        notDownloadedAlloc: 1702422000,
        downloadedAlloc: 992865000,
        totalAlloc: 2695287000,
        notDownloadedAllocPct: 63.16,
      },
      {
        origin: "Senate CR",
        records: 134,
        notDownloadedRecords: 117,
        downloadedRecords: 17,
        notDownloadedRecordPct: 87.31,
        notDownloadedAlloc: 3282560000,
        downloadedAlloc: 483050000,
        totalAlloc: 3765610000,
        notDownloadedAllocPct: 87.17,
      },
    ],
    senateBreakdown: [
      { component: "Medical infrastructure", amount: 2855000000 },
      { component: "Medical equipment", amount: 2631400000 },
      { component: "Motor vehicles", amount: 5000000 },
    ],
    overlaps: {
      totalSenate: 174,
      withNepMatch: 32,
      withNepMatchPct: 18.39,
      withoutNepMatch: 142,
      withoutNepMatchPct: 81.61,
      higher: 20,
      lower: 10,
      identical: 2,
    },
    corrections: [
      [
        "905 BetterGov records represented Senate-stage projects.",
        "The dataset contained records across multiple budget stages.",
      ],
      [
        "174 Senate entries represented the complete Senate HFEP facility list.",
        "The 174 entries represent amendments, not the complete list of funded facilities.",
      ],
      [
        "Senate entries could be treated as replacement allocations.",
        "They need to be interpreted as incremental adjustments, including deductions.",
      ],
      [
        "The Senate list should be combined directly with the NEP.",
        "The House-approved GAB is the appropriate baseline for reconstructing the Senate Committee Report allocations.",
      ],
      [
        "The reconstructed budget consisted of 605 facility records worth ₱18.404 billion.",
        "This was based on the incorrect NEP–Senate consolidation methodology and has been superseded.",
      ],
      [
        "The Senate amendments totaled ₱5.6914 billion.",
        "The correct net amendment amount is ₱5.4914 billion.",
      ],
      [
        "Missing downloaded documents meant no supporting documents existed.",
        "Our document inventory establishes availability for review, not necessarily whether documents exist within the agency.",
      ],
    ],
    unresolved: [
      ["Reconstructed SCR allocation total", "Reconciled in working analysis", "ok"],
      ["Senate amendment total", "Reconciled", "ok"],
      ["Facility-level document inventory", "Quantified", "ok"],
      ["Possible duplicate facility records", "7 probable duplicates remain unresolved", "warn"],
      ["Unique physical facility count", "Not definitively established", "warn"],
      ["Supporting document completeness", "Not yet validated", "bad"],
      ["Document applicability to amended amounts", "Not yet validated", "bad"],
      ["Amendment authorship and justification", "Not established", "neutral"],
      ["Final 2027 HFEP allocations", "Subject to succeeding legislative stages", "neutral"],
    ],
  };

  function fmtPhp(n) {
    return "₱" + Number(n).toLocaleString("en-PH");
  }

  function fmtPhpShort(n) {
    if (n >= 1e9) return "₱" + (n / 1e9).toFixed(3) + "B";
    if (n >= 1e6) return "₱" + (n / 1e6).toFixed(2) + "M";
    return fmtPhp(n);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function summarizeLiveValidations(vals) {
    if (!vals || typeof vals !== "object") {
      return { totalTouched: 0, validatedCount: 0, byStatus: {} };
    }
    const byStatus = {};
    let totalTouched = 0;
    let validatedCount = 0;
    for (const rec of Object.values(vals)) {
      if (!rec || typeof rec !== "object") continue;
      totalTouched += 1;
      const st = rec.status || "unreviewed";
      byStatus[st] = (byStatus[st] || 0) + 1;
      if (rec.status && rec.status !== "unreviewed" && rec.status !== "pending") {
        validatedCount += 1;
      }
    }
    return { totalTouched, validatedCount, byStatus };
  }

  function renderHtml(liveSummary) {
    const liveValidated = liveSummary ? liveSummary.validatedCount : 0;
    const liveTouched = liveSummary ? liveSummary.totalTouched : 0;
    const liveStatusText = liveSummary
      ? `${liveValidated} reviewed / ${liveTouched} touched in SQLite (baseline: 0 / ₱0)`
      : "Loading live SQLite validation count…";

    const originBarsHtml = DATA.origins
      .map((o) => {
        const dlPct = (100 - o.notDownloadedAllocPct).toFixed(2);
        const dlRecPct = (100 - o.notDownloadedRecordPct).toFixed(2);
        return `
          <div class="dc-origin-row">
            <div class="dc-origin-head">
              <strong>${escapeHtml(o.origin)}</strong>
              <span>
                <strong>${o.notDownloadedAllocPct.toFixed(2)}%</strong> of allocation not downloaded
                (${fmtPhpShort(o.notDownloadedAlloc)} / ${fmtPhpShort(o.totalAlloc)}) ·
                ${o.notDownloadedRecords}/${o.records} records (${o.notDownloadedRecordPct.toFixed(2)}%)
              </span>
            </div>
            <div class="dc-stacked-bar" title="${escapeHtml(o.origin)}: ${o.notDownloadedAllocPct}% allocation not downloaded, ${dlPct}% downloaded">
              <div class="dc-seg bad" style="width:${o.notDownloadedAllocPct}%"></div>
              <div class="dc-seg warn" style="width:${dlPct}%"></div>
            </div>
            <div style="font-size:11.5px;color:var(--text-muted)">
              Record count: ${o.notDownloadedRecords} not downloaded (${o.notDownloadedRecordPct.toFixed(2)}%) · ${o.downloadedRecords} downloaded (${dlRecPct}%)
            </div>
          </div>
        `;
      })
      .join("");

    const originRowsHtml = DATA.origins
      .map(
        (o) => `
        <tr>
          <td><strong>${escapeHtml(o.origin)}</strong></td>
          <td class="num">${o.records}</td>
          <td class="num">${o.notDownloadedRecords} (${o.notDownloadedRecordPct.toFixed(2)}%)</td>
          <td class="num">${o.downloadedRecords}</td>
          <td class="num">${fmtPhp(o.notDownloadedAlloc)}</td>
          <td class="num">${fmtPhp(o.downloadedAlloc)}</td>
          <td class="num">${fmtPhp(o.totalAlloc)}</td>
          <td class="num"><span class="dc-pill ${o.notDownloadedAllocPct >= 80 ? "bad" : "warn"}">${o.notDownloadedAllocPct.toFixed(2)}%</span></td>
        </tr>
      `
      )
      .join("");

    const senateRowsHtml = DATA.senateBreakdown
      .map(
        (s) => `
        <tr>
          <td>${escapeHtml(s.component)}</td>
          <td class="num">${fmtPhp(s.amount)}</td>
        </tr>
      `
      )
      .join("");

    const correctionsRowsHtml = DATA.corrections
      .map(
        ([wrong, right]) => `
        <tr>
          <td>${escapeHtml(wrong)}</td>
          <td>${escapeHtml(right)}</td>
        </tr>
      `
      )
      .join("");

    const unresolvedRowsHtml = DATA.unresolved
      .map(
        ([issue, status, tone]) => `
        <tr>
          <td>${escapeHtml(issue)}</td>
          <td><span class="dc-pill ${tone}">${escapeHtml(status)}</span></td>
        </tr>
      `
      )
      .join("");

    return `
      <div class="dc-container">
        <div class="dc-hero">
          <div class="dc-hero-top">
            <div>
              <h2>HFEP 2027 — Data Coverage &amp; Budget Reconstruction Monitor</h2>
              <p>
                Reconstructed Senate Committee Report (SCR = HGAB + signed Senate amendments) tracking supporting document
                accessibility, budget-stage provenance, and methodology corrections.
              </p>
            </div>
            <button type="button" class="dc-refresh-btn" id="dc-refresh-btn">Refresh Live Validation</button>
          </div>
          <div class="dc-callout">
            <strong>Bottom line:</strong> Based on the reconstructed Senate Committee Report, approximately
            <strong>₱15.513 billion</strong> in HFEP capital outlays is allocated across <strong>651 facility records</strong>
            (727 component records). Of this amount, <strong>₱10.871 billion (70.07%)</strong> does not have supporting documents
            downloaded for review, while the remaining <strong>₱4.642 billion (29.93%)</strong> has yet to undergo document validation.
            Senate-origin facility records exhibit the largest coverage gap at <strong>87.17%</strong> of allocation.
          </div>
        </div>

        <div class="dc-kpi-grid">
          <div class="dc-kpi-card accent">
            <span class="dc-kpi-label">Reconstructed SCR Capital Outlay</span>
            <span class="dc-kpi-val">${fmtPhp(DATA.scr.totalAllocation)}</span>
            <span class="dc-kpi-sub">${DATA.scr.facilityRecords} funded facility records · ${DATA.scr.componentRecords} component records</span>
          </div>
          <div class="dc-kpi-card bad">
            <span class="dc-kpi-label">Not Downloaded (Allocation)</span>
            <span class="dc-kpi-val">${fmtPhpShort(DATA.coverage.notDownloaded.allocation)} (${DATA.coverage.notDownloaded.allocationShare}%)</span>
            <span class="dc-kpi-sub">${DATA.coverage.notDownloaded.records} records (${DATA.coverage.notDownloaded.recordShare}%) · 381 require sign-in (₱10.242B)</span>
          </div>
          <div class="dc-kpi-card warn">
            <span class="dc-kpi-label">Downloaded, Not Validated</span>
            <span class="dc-kpi-val">${fmtPhpShort(DATA.coverage.downloaded.allocation)} (${DATA.coverage.downloaded.allocationShare}%)</span>
            <span class="dc-kpi-sub">${DATA.coverage.downloaded.records} records (${DATA.coverage.downloaded.recordShare}%) available locally</span>
          </div>
          <div class="dc-kpi-card ok">
            <span class="dc-kpi-label">Validated (Live DB)</span>
            <span class="dc-kpi-val" id="dc-live-val">${liveValidated}</span>
            <span class="dc-kpi-sub" id="dc-live-sub">${escapeHtml(liveStatusText)}</span>
          </div>
        </div>

        <div class="dc-grid-2">
          <div class="dc-card">
            <div class="dc-card-header">
              <h3>Supporting Document Coverage</h3>
              <span class="dc-pill bad">70.07% Allocation Undownloaded</span>
            </div>
            <p class="dc-card-sub">
              Supersedes earlier estimate of 605 records worth ₱18.404B. Document accessibility ≠ document existence.
            </p>
            <div class="dc-stacked-bar">
              <div class="dc-seg bad" style="width:${DATA.coverage.notDownloaded.allocationShare}%" title="Not downloaded: 70.07% (₱10.871B)"></div>
              <div class="dc-seg warn" style="width:${DATA.coverage.downloaded.allocationShare}%" title="Downloaded, not validated: 29.93% (₱4.642B)"></div>
            </div>
            <div class="dc-legend">
              <span class="dc-legend-item"><span class="dc-dot bad"></span>Not downloaded: ₱10.871B (70.07%)</span>
              <span class="dc-legend-item"><span class="dc-dot warn"></span>Downloaded, not validated: ₱4.642B (29.93%)</span>
              <span class="dc-legend-item"><span class="dc-dot ok"></span>Validated: ₱0 (baseline)</span>
            </div>
            <div class="dc-table-wrap">
              <table class="dc-table">
                <thead>
                  <tr>
                    <th>Supporting Documents</th>
                    <th class="num">Facility Records</th>
                    <th class="num">Share</th>
                    <th class="num">Allocation</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Not downloaded — sign-in required</td>
                    <td class="num">381</td>
                    <td class="num">58.53%</td>
                    <td class="num">~₱10.242B</td>
                  </tr>
                  <tr>
                    <td>Not downloaded — other</td>
                    <td class="num">23</td>
                    <td class="num">3.53%</td>
                    <td class="num">~₱628.75M</td>
                  </tr>
                  <tr>
                    <td><strong>Subtotal: Not downloaded</strong></td>
                    <td class="num"><strong>404</strong></td>
                    <td class="num"><strong>62.06%</strong></td>
                    <td class="num"><strong>₱10.871B</strong></td>
                  </tr>
                  <tr>
                    <td>Downloaded (unvalidated)</td>
                    <td class="num">247</td>
                    <td class="num">37.94%</td>
                    <td class="num">₱4.642B</td>
                  </tr>
                  <tr>
                    <td>Validated (baseline)</td>
                    <td class="num">0</td>
                    <td class="num">0%</td>
                    <td class="num">₱0</td>
                  </tr>
                  <tr class="total-row">
                    <td>Total</td>
                    <td class="num">651</td>
                    <td class="num">100%</td>
                    <td class="num">₱15.513B</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="dc-card">
            <div class="dc-card-header">
              <h3>Coverage by Budget Origin</h3>
              <span class="dc-pill bad">Senate CR: 87.17% Undownloaded</span>
            </div>
            <p class="dc-card-sub">
              Disaggregated by the budget stage in which each funded facility record was first identified.
              Budget origin does not establish amendment authorship.
            </p>
            <div class="dc-origin-bars">${originBarsHtml}</div>
            <div class="dc-legend">
              <span class="dc-legend-item"><span class="dc-dot bad"></span>Not downloaded</span>
              <span class="dc-legend-item"><span class="dc-dot warn"></span>Downloaded (not validated)</span>
            </div>
          </div>
        </div>

        <div class="dc-card">
          <div class="dc-card-header">
            <h3>Budget Origin Breakdown Table</h3>
          </div>
          <div class="dc-table-wrap">
            <table class="dc-table">
              <thead>
                <tr>
                  <th>Origin</th>
                  <th class="num">Records</th>
                  <th class="num">Not Downloaded</th>
                  <th class="num">Downloaded</th>
                  <th class="num">Not Downloaded (₱)</th>
                  <th class="num">Downloaded (₱)</th>
                  <th class="num">Total Allocation</th>
                  <th class="num">% Alloc. Undownloaded</th>
                </tr>
              </thead>
              <tbody>
                ${originRowsHtml}
                <tr class="total-row">
                  <td>Total</td>
                  <td class="num">651</td>
                  <td class="num">404 (62.06%)</td>
                  <td class="num">247</td>
                  <td class="num">₱10,870,753,000</td>
                  <td class="num">₱4,642,306,000</td>
                  <td class="num">₱15,513,059,000</td>
                  <td class="num">70.07%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="dc-card">
          <div class="dc-card-header">
            <h3>Budget Reconstruction: SCR = HGAB + Signed Senate Amendments</h3>
            <span class="dc-pill accent">Corrected Methodology</span>
          </div>
          <div class="dc-flow">
            <div class="dc-stage">
              <span class="dc-stage-tag">1. National Expenditure Program (NEP)</span>
              <span class="dc-stage-val">464 entries</span>
              <span class="dc-stage-desc">Executive's original proposal, followed by House amendments.</span>
            </div>
            <div class="dc-stage">
              <span class="dc-stage-tag">2. House-Approved GAB (HGAB)</span>
              <span class="dc-stage-val">₱10.022B · 513 entries</span>
              <span class="dc-stage-desc">Appropriate baseline for applying signed Senate amendments.</span>
            </div>
            <div class="dc-stage">
              <span class="dc-stage-tag">3. Signed Senate Amendments</span>
              <span class="dc-stage-val">+ ₱5.4914B (net)</span>
              <span class="dc-stage-desc">174 amendment entries, including additions and deductions.</span>
            </div>
            <div class="dc-stage highlight">
              <span class="dc-stage-tag">4. Reconstructed Senate CR</span>
              <span class="dc-stage-val">₱15.513B</span>
              <span class="dc-stage-desc">651 funded facility records · 727 funded component records.</span>
            </div>
          </div>

          <div class="dc-grid-2">
            <div>
              <h4 style="margin:4px 0 8px;font-size:13px;">Corrected Senate Amendment Breakdown</h4>
              <table class="dc-table">
                <thead>
                  <tr>
                    <th>Component</th>
                    <th class="num">Net Amendment</th>
                  </tr>
                </thead>
                <tbody>
                  ${senateRowsHtml}
                  <tr class="total-row">
                    <td>Total</td>
                    <td class="num">₱5,491,400,000</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div>
              <h4 style="margin:4px 0 8px;font-size:13px;">Overlapping Records (174 Senate Entries vs NEP)</h4>
              <table class="dc-table">
                <thead>
                  <tr>
                    <th>Comparison</th>
                    <th class="num">Count</th>
                    <th class="num">Share</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>With identified NEP matches (20 higher, 10 lower, 2 identical)</td>
                    <td class="num">32</td>
                    <td class="num">18.39%</td>
                  </tr>
                  <tr>
                    <td>Without identified NEP matches (some may exist in HGAB)</td>
                    <td class="num">142</td>
                    <td class="num">81.61%</td>
                  </tr>
                  <tr class="total-row">
                    <td>Total Senate amendment entries</td>
                    <td class="num">174</td>
                    <td class="num">100%</td>
                  </tr>
                </tbody>
              </table>
              <p class="dc-card-sub" style="margin-top:8px;">
                Only <strong>Laguna Regional Hospital</strong> (₱50M infrastructure) matched on facility, amount, and component.
                The Bataan entry had an identical amount but a different component.
              </p>
            </div>
          </div>
        </div>

        <div class="dc-grid-2">
          <div class="dc-card">
            <div class="dc-card-header">
              <h3>Methodology Corrections ("What We Got Wrong")</h3>
            </div>
            <div class="dc-table-wrap">
              <table class="dc-table">
                <thead>
                  <tr>
                    <th>Initial Finding / Assumption</th>
                    <th>Subsequently Established</th>
                  </tr>
                </thead>
                <tbody>${correctionsRowsHtml}</tbody>
              </table>
            </div>
            <div>
              <h4 style="margin:6px 0 6px;font-size:13px;">Specific Worksheet Errors Reconciled</h4>
              <ul class="dc-note-list">
                <li><strong>Dr. Jose N. Rodriguez Memorial Hospital:</strong> ₱100M deduction was misread as positive, causing a ₱200M discrepancy.</li>
                <li><strong>Valenzuela:</strong> ₱100M infrastructure deduction separated from equipment amendment; combined net adjustment = +₱100M.</li>
                <li><strong>COMP-FINAL worksheet:</strong> ₱5.6914B figure did not reconcile with the ₱5.4914B net amendment total in the Senate annex.</li>
              </ul>
            </div>
          </div>

          <div class="dc-card">
            <div class="dc-card-header">
              <h3>What Remains Unresolved</h3>
            </div>
            <div class="dc-table-wrap">
              <table class="dc-table">
                <thead>
                  <tr>
                    <th>Outstanding Issue</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>${unresolvedRowsHtml}</tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="dc-card">
          <div class="dc-card-header">
            <h3>Key Interpretive Principles</h3>
          </div>
          <div class="dc-principles">
            <div class="dc-principle">
              <h4>1. Amendments ≠ Standalone Lists</h4>
              <p>The Senate annex describes changes to an existing budget. Maintain budget provenance and link records across stages rather than combining spreadsheets.</p>
            </div>
            <div class="dc-principle">
              <h4>2. Facilities ≠ Components ≠ Projects</h4>
              <p>651 funded facility records, 727 component records, and 174 Senate amendment entries are distinct units of analysis and should not be conflated with individual projects.</p>
            </div>
            <div class="dc-principle">
              <h4>3. Availability ≠ Compliance</h4>
              <ul>
                <li>Cannot be accessed / downloaded</li>
                <li>Downloaded, not yet reviewed</li>
                <li>Reviewed for completeness</li>
                <li>Validated against amended allocation &amp; scope</li>
              </ul>
            </div>
            <div class="dc-principle">
              <h4>4. Budget Origin ≠ Authorship</h4>
              <p>Identifying the stage where a record first appeared does not establish who requested, authored, or sponsored the amendment. Lack of downloaded docs is a transparency gap, not proof of illegality.</p>
            </div>
          </div>
          <div class="dc-disclaimer">
            Working-analysis consolidation: figures reflect the latest reconciled SCR working results rather than a fresh independent workbook audit.
          </div>
        </div>
      </div>
    `;
  }

  async function refreshLiveValidations() {
    try {
      const res = await fetch("/api/validations", { credentials: "same-origin" });
      if (!res.ok) return;
      lastValidations = await res.json();
      const summary = summarizeLiveValidations(lastValidations);
      const valEl = document.getElementById("dc-live-val");
      const subEl = document.getElementById("dc-live-sub");
      if (valEl) valEl.textContent = String(summary.validatedCount);
      if (subEl) {
        subEl.textContent = `${summary.validatedCount} reviewed / ${summary.totalTouched} touched in SQLite (baseline: 0 / ₱0)`;
      }
    } catch {
      // Ignore network errors (e.g. if unauthenticated)
    }
  }

  function getAppShell() {
    return document.querySelector(".app-shell");
  }

  function setReactContentHidden(hidden) {
    const shell = getAppShell();
    if (!shell) return;
    for (const child of shell.children) {
      if (child.classList.contains("topbar") || child.id === VIEW_ID) continue;
      child.classList.toggle("dc-hidden", hidden);
    }
  }

  function ensureView() {
    const shell = getAppShell();
    if (!shell) return null;
    let view = document.getElementById(VIEW_ID);
    if (!view) {
      view = document.createElement("div");
      view.id = VIEW_ID;
      view.className = "dc-hidden";
      view.innerHTML = renderHtml(lastValidations ? summarizeLiveValidations(lastValidations) : null);
      shell.appendChild(view);
      const refreshBtn = view.querySelector("#dc-refresh-btn");
      if (refreshBtn) {
        refreshBtn.addEventListener("click", () => refreshLiveValidations());
      }
    }
    return view;
  }

  function activateCoverage(navTabs, btn) {
    isActive = true;
    const view = ensureView();
    if (!view) return;
    for (const tab of navTabs.querySelectorAll(".nav-tab")) {
      tab.classList.remove("active");
    }
    btn.classList.add("active");
    setReactContentHidden(true);
    view.classList.remove("dc-hidden");
    refreshLiveValidations();
  }

  function deactivateCoverage(navTabs, clickedTab) {
    if (!isActive) return;
    isActive = false;
    const view = document.getElementById(VIEW_ID);
    if (view) view.classList.add("dc-hidden");
    setReactContentHidden(false);
    const covBtn = navTabs.querySelector(`[${TAB_ATTR}]`);
    if (covBtn) covBtn.classList.remove("active");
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
    btn.textContent = "Data Coverage";

    // Insert before "About" if present, otherwise append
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
      activateCoverage(navTabs, btn);
    });

    navTabs.addEventListener(
      "click",
      (e) => {
        const tab = e.target.closest(".nav-tab");
        if (!tab || tab.hasAttribute(TAB_ATTR)) return;
        deactivateCoverage(navTabs, tab);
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
