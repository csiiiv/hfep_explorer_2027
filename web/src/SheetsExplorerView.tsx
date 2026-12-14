import { isPending, reasonKey, reasonLabel } from "./pendingReasons";
import { useEffect, useMemo, useState } from "react";
import type { FacilitiesCatalog, FacilityRecord, SheetSupport } from "./types";

interface Props {
  catalog: FacilitiesCatalog;
  onSelectFacility: (facilityCode: string) => void;
}

function fmtPhp(v: number): string {
  if (!v) return "₱0";
  const sign = v < 0 ? "−" : "";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}₱${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}₱${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}₱${(abs / 1e3).toFixed(0)}K`;
  return `${sign}₱${abs.toLocaleString()}`;
}

function hasSenate2r(f: FacilityRecord): boolean {
  if (f.budget.senate_2r_status === "dropped") return false;
  const t = f.budget.senate_2r_total;
  return t != null && t !== 0;
}

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function Flag({ label, value }: { label: string; value?: string | null }) {
  if (value == null || value === "") {
    return (
      <span className="badge neutral" title={label}>
        {label}: —
      </span>
    );
  }
  const up = String(value).toUpperCase();
  const cls = up === "TRUE" || up === "YES" ? "accent" : up === "FALSE" || up === "NO" ? "neutral" : "purple";
  return (
    <span className={`badge ${cls}`} title={label}>
      {label}: {value}
    </span>
  );
}

function SheetDetail({ ss }: { ss: SheetSupport }) {
  const rows: Array<[string, string | null | undefined]> = [
    [
      "Sheet / tab / row",
      [ss.sheet, ss.tab, ss.row != null ? `row ${ss.row}` : null].filter(Boolean).join(" · ") || null,
    ],
    ["Sheet facility name", ss.sheet_facility],
    ["Match", [ss.strategy, ss.confidence].filter(Boolean).join(" · ")],
    ["District", ss.district],
    ["Representative", ss.representative],
    ["Coordinates", ss.coordinates],
    ["PHFDP category", ss.phfdp_category],
    ["Facility type", ss.facility_type],
    ["Object of expenditure", ss.object_of_expenditure],
    ["Project type", ss.project_type],
    ["Project description", ss.project_description],
    ["Amount (sheet)", ss.amount],
    ["Ranking", ss.ranking],
    ["Requirements", ss.requirements],
    ["Remarks", ss.remarks],
    ["Requested by politicians", ss.requested_by_politicians],
    ["Proponent", ss.proponent],
    ["Implementation ready", ss.implementation_ready],
  ];

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {ss.sheet_url ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            padding: "10px 12px",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: "var(--accent-soft)",
          }}
        >
          <span style={{ fontWeight: 600 }}>CHD registry sheet</span>
          {ss.sheet ? <span className="code-tag">{ss.sheet}</span> : null}
          {ss.tab ? <span className="badge neutral">{ss.tab}</span> : null}
          {ss.row != null ? <span className="badge neutral">row {ss.row}</span> : null}
          <a
            href={(() => {
              const base = ss.sheet_url!.split("#")[0].replace(/\/(edit|htmlview).*$/i, "");
              if (ss.gid && ss.row != null) return `${base}/edit#gid=${ss.gid}&range=A${ss.row}`;
              if (ss.gid) return `${base}/edit#gid=${ss.gid}`;
              return ss.sheet_url!;
            })()}
            target="_blank"
            rel="noreferrer"
            style={{ fontWeight: 600 }}
          >
            Open Google Sheet ↗
          </a>
        </div>
      ) : null}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        <Flag label="UHC" value={ss.uhc_site} />
        <Flag label="GIDA" value={ss.gida} />
        <Flag label="MYCA" value={ss.myca} />
        <Flag label="AOP/LIPH" value={ss.aop_liph} />
        <Flag label="RDC" value={ss.rdc_endorsed} />
        <Flag label="GAD" value={ss.gad} />
        <Flag label="Ready" value={ss.implementation_ready} />
        <Flag label="Politician" value={ss.requested_by_politicians} />
      </div>

      <table className="mini">
        <tbody>
          {rows.map(([label, value]) =>
            value ? (
              <tr key={label}>
                <td style={{ width: 180, color: "var(--text-muted)", textAlign: "left" }}>{label}</td>
                <td style={{ textAlign: "left", whiteSpace: "pre-wrap" }}>{value}</td>
              </tr>
            ) : null
          )}
          {ss.sheet_url ? (
            <tr>
              <td style={{ width: 180, color: "var(--text-muted)", textAlign: "left" }}>Sheet URL</td>
              <td style={{ textAlign: "left", wordBreak: "break-all" }}>
                <a href={ss.sheet_url} target="_blank" rel="noreferrer">
                  {ss.sheet_url}
                </a>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <div>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>Documentary requirements</div>
        <p>Sheet evidence · {ss.docs_evidence ?? "unknown"}</p>
        {ss.docs_url ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <a href={ss.docs_url} target="_blank" rel="noreferrer">
              Open docs folder ↗
            </a>
            {ss.docs_probe?.status ? (
              <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                Probe: {ss.docs_probe.status}
                {typeof ss.docs_probe.n_items === "number" ? ` · ${ss.docs_probe.n_items} items` : ""}
                {ss.docs_probe.folder_name ? ` · ${ss.docs_probe.folder_name}` : ""}
              </span>
            ) : null}
            {ss.docs_local?.downloaded ? (
              <span className="badge accent" style={{ width: "fit-content" }}>
                Local · {ss.docs_local.file_count ?? 0} file
                {(ss.docs_local.file_count ?? 0) === 1 ? "" : "s"}
                {ss.docs_local.docs_resource_code ? ` · ${ss.docs_local.docs_resource_code}` : ""}
              </span>
            ) : null}
          </div>
        ) : ss.docs_text_ref ? (
          <span style={{ color: "var(--text-muted)" }} title="gviz returns display text only; hyperlink URL needs Sheets API recovery">
            {ss.docs_link_kind === "hyperlink_label" ? (
              <span className="badge warn">Link label (URL not retrieved)</span>
            ) : null}{" "}
            {ss.docs_text_ref}
          </span>
        ) : (
          <span style={{ color: "var(--text-muted)" }}>No docs link in sheet row</span>
        )}
      </div>
    </div>
  );
}

export default function SheetsExplorerView({ catalog, onSelectFacility }: Props) {
  const initialSp = useMemo(() => new URLSearchParams(window.location.search), []);
  const [search, setSearch] = useState(initialSp.get("q") || "");
  const [regionFilter, setRegionFilter] = useState(initialSp.get("region") || "all");
  // Default to sheet-matched only — Sheets tab is for CHD registry rows, not all 2R names.
  const [matchFilter, setMatchFilter] = useState(initialSp.get("match") || "matched");
  const [scope, setScope] = useState<"senate_2r" | "sheet_matched" | "all">(
    (initialSp.get("scope") as "senate_2r" | "sheet_matched" | "all") || "senate_2r"
  );
  const [selectedCode, setSelectedCode] = useState<string | null>(initialSp.get("facility"));

  const senate2rFacilities = useMemo(
    () => catalog.facilities.filter(hasSenate2r),
    [catalog]
  );
  const senate2rMatchedCount = useMemo(
    () => senate2rFacilities.filter((f) => f.sheet_support?.matched).length,
    [senate2rFacilities]
  );

  const regions = useMemo(
    () =>
      Array.from(
        new Set(
          (scope === "senate_2r" ? senate2rFacilities : catalog.facilities)
            .map((f) => f.region)
            .filter(Boolean)
        )
      ).sort(),
    [catalog, scope, senate2rFacilities]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let base = catalog.facilities;
    if (scope === "senate_2r") base = senate2rFacilities;
    else if (scope === "sheet_matched") {
      base = catalog.facilities.filter((f) => f.sheet_support?.matched);
    }
    return base.filter((f) => {
      if (regionFilter !== "all" && f.region !== regionFilter) return false;
      const matched = !!f.sheet_support?.matched;
      if (matchFilter === "matched" && !matched) return false;
      if (matchFilter === "unmatched" && matched) return false;
      if (matchFilter === "with_docs" && !f.sheet_support?.docs_url) return false;
      if (matchFilter === "docs_local" && !f.sheet_support?.docs_local?.downloaded) return false;
      if (matchFilter === "ready" && (f.sheet_support?.implementation_ready || "").toUpperCase() !== "TRUE") {
        return false;
      }
      if (!q) return true;
      const ss = f.sheet_support;
      const hay = [
        f.facility_code,
        f.facility,
        f.region,
        f.province,
        ss?.sheet_facility,
        ss?.representative,
        ss?.project_description,
        ss?.sheet,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [catalog, senate2rFacilities, scope, search, regionFilter, matchFilter]);

  const selected = useMemo(
    () => filtered.find((f) => f.facility_code === selectedCode) || filtered[0] || null,
    [filtered, selectedCode]
  );

  useEffect(() => {
    if (selected && selected.facility_code !== selectedCode) {
      setSelectedCode(selected.facility_code);
    }
  }, [selected, selectedCode]);

  useEffect(() => {
    const sp = new URLSearchParams();
    if (search) sp.set("q", search);
    if (regionFilter !== "all") sp.set("region", regionFilter);
    if (matchFilter !== "matched") sp.set("match", matchFilter);
    if (scope !== "senate_2r") sp.set("scope", scope);
    if (selectedCode) sp.set("facility", selectedCode);
    const qs = sp.toString();
    const target = qs ? `/sheets?${qs}` : "/sheets";
    if (`${window.location.pathname}${window.location.search}` !== target) {
      window.history.replaceState({ tab: "sheets" }, "", target);
    }
  }, [search, regionFilter, matchFilter, scope, selectedCode]);

  const summary = useMemo(() => {
    const matched = filtered.filter((f) => f.sheet_support?.matched);
    return {
      total: filtered.length,
      linked: filtered.filter(f => !isPending(f)).length,
      matched: matched.length,
      ready: matched.filter((f) => (f.sheet_support?.implementation_ready || "").toUpperCase() === "TRUE").length,
      withDocs: matched.filter((f) => !!f.sheet_support?.docs_url).length,
      docsLocal: matched.filter((f) => f.sheet_support?.docs_local?.downloaded).length,
      senate2rTotal: filtered.reduce((s, f) => s + (f.budget.senate_2r_total || 0), 0),
    };
  }, [filtered]);

  function downloadCsv() {
    const lines = [
      [
        "facility_code",
        "facility",
        "region",
        "province",
        "senate_2r_total",
        "senate_2r_status",
        "sheet_matched",
        "sheet",
        "tab",
        "sheet_row",
        "sheet_gid",
        "sheet_url",
        "sheet_facility",
        "representative",
        "district",
        "coordinates",
        "phfdp_category",
        "uhc_site",
        "gida",
        "myca",
        "aop_liph",
        "rdc_endorsed",
        "implementation_ready",
        "requested_by_politicians",
        "project_description",
        "project_type",
        "object_of_expenditure",
        "amount",
        "ranking",
        "requirements",
        "remarks",
        "docs_evidence",
        "pending_reason",
        "docs_url",
        "docs_local_files",
        "match_confidence",
        "match_strategy",
      ].join(","),
      ...filtered.map((f) => {
        const ss = f.sheet_support;
        return [
          f.facility_code,
          f.facility,
          f.region,
          f.province,
          f.budget.senate_2r_total ?? "",
          f.budget.senate_2r_status ?? "",
          ss?.matched ? "TRUE" : "FALSE",
          ss?.sheet || "",
          ss?.tab || "",
          ss?.row ?? "",
          ss?.gid || "",
          ss?.sheet_url || "",
          ss?.sheet_facility || "",
          ss?.representative || "",
          ss?.district || "",
          ss?.coordinates || "",
          ss?.phfdp_category || "",
          ss?.uhc_site || "",
          ss?.gida || "",
          ss?.myca || "",
          ss?.aop_liph || "",
          ss?.rdc_endorsed || "",
          ss?.implementation_ready || "",
          ss?.requested_by_politicians || "",
          ss?.project_description || "",
          ss?.project_type || "",
          ss?.object_of_expenditure || "",
          ss?.amount || "",
          ss?.ranking || "",
          ss?.requirements || "",
          ss?.remarks || "",
          ss?.docs_evidence || "unknown",
          isPending(f) ? reasonKey(f) : "",
          ss?.docs_url || "",
          ss?.docs_local?.downloaded ? ss.docs_local.file_count ?? "" : "",
          ss?.confidence || "",
          ss?.strategy || "",
        ]
          .map(csvEscape)
          .join(",");
      }),
    ];
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hfep_sheets_explorer.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="stats-page">
      <div className="stats-kpis" style={{ gridTemplateColumns: "repeat(7, minmax(0, 1fr))", marginBottom: 10 }}>
        <div className="stat-card">
          <div style={{ marginBottom: 4 }}>
            <span className="badge purple">In scope</span>
          </div>
          <div className="stat-value purple">{summary.total}</div>
          <div className="stat-sub">facilities shown</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">With accessible supporting docs</div>
          <div className="stat-value ok">{summary.linked}</div>
          <div className="stat-sub">{summary.total - summary.linked} pending</div>
        </div>
        <div className="stat-card">
          <div style={{ marginBottom: 4 }}>
            <span className="badge accent">Sheet matched</span>
          </div>
          <div className="stat-value accent">{summary.matched}</div>
          <div className="stat-sub">row linked</div>
        </div>
        <div className="stat-card">
          <div style={{ marginBottom: 4 }}>
            <span className="badge ok">Impl. ready</span>
          </div>
          <div className="stat-value ok">{summary.ready}</div>
          <div className="stat-sub">from sheet flag</div>
        </div>
        <div className="stat-card">
          <div style={{ marginBottom: 4 }}>
            <span className="badge warn">Docs URL</span>
          </div>
          <div className="stat-value warn">{summary.withDocs}</div>
          <div className="stat-sub">in sheet row</div>
        </div>
        <div className="stat-card">
          <div style={{ marginBottom: 4 }}>
            <span className="badge accent">Docs local</span>
          </div>
          <div className="stat-value accent">{summary.docsLocal}</div>
          <div className="stat-sub">downloaded</div>
        </div>
        <div className="stat-card">
          <div style={{ marginBottom: 4 }}>
            <span className="badge purple">Senate 2R</span>
          </div>
          <div className="stat-value purple">{fmtPhp(summary.senate2rTotal)}</div>
          <div className="stat-sub">sum of shown</div>
        </div>
      </div>

      <div className="filters" style={{ borderRadius: 8, border: "1px solid var(--border)" }}>
        <div className="tabs">
          <button className={`tab ${scope === "senate_2r" ? "active" : ""}`} onClick={() => setScope("senate_2r")}>
            Senate 2R sheets ({senate2rMatchedCount}/{senate2rFacilities.length})
          </button>
          <button
            className={`tab ${scope === "sheet_matched" ? "active" : ""}`}
            onClick={() => setScope("sheet_matched")}
          >
            All sheet-matched
          </button>
          <button className={`tab ${scope === "all" ? "active" : ""}`} onClick={() => setScope("all")}>
            All facilities
          </button>
        </div>

        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search facility, legislator, project, sheet…"
          style={{ minWidth: 260 }}
        />

        <select value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)}>
          <option value="all">All regions</option>
          {regions.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>

        <select value={matchFilter} onChange={(e) => setMatchFilter(e.target.value)}>
          <option value="matched">Sheet matched only</option>
          <option value="all">Include unmatched</option>
          <option value="unmatched">Unmatched only</option>
          <option value="with_docs">Has docs URL</option>
          <option value="docs_local">Docs downloaded</option>
          <option value="ready">Implementation ready</option>
        </select>

        <button className="btn primary" onClick={downloadCsv}>
          Download CSV
        </button>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(320px, 1.05fr) minmax(360px, 1.2fr)",
          gap: 12,
          flex: 1,
          minHeight: 0,
        }}
      >
        <section className="card" style={{ overflow: "hidden", display: "flex", flexDirection: "column" }}>
          <h2>
            <span>Facilities ({filtered.length})</span>
          </h2>
          <div style={{ overflowY: "auto", flex: 1 }}>
            <table className="mini">
              <thead>
                <tr>
                  <th style={{ textAlign: "left" }}>Facility</th>
                  <th>Senate 2R</th>
                  <th>Sheet</th>
                  <th>Ready</th>
                  <th>Docs</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((f) => {
                  const ss = f.sheet_support;
                  const active = selected?.facility_code === f.facility_code;
                  const ready = (ss?.implementation_ready || "").toUpperCase() === "TRUE";
                  return (
                    <tr
                      key={f.facility_code}
                      onClick={() => setSelectedCode(f.facility_code)}
                      style={{
                        cursor: "pointer",
                        background: active ? "var(--accent-soft)" : undefined,
                      }}
                    >
                      <td style={{ textAlign: "left" }}>
                        <div style={{ fontWeight: 600 }}>{f.facility}</div>
                        <div className="code-tag">{f.facility_code}</div>
                        <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
                          {f.region} · {f.province}
                        </div>
                      </td>
                      <td>
                        <div>{fmtPhp(f.budget.senate_2r_total || 0)}</div>
                        {f.budget.senate_2r_status ? (
                          <span className="badge purple">{f.budget.senate_2r_status}</span>
                        ) : null}
                      </td>
                      <td>
                        {ss?.matched ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                            <span className="badge accent" title={`${ss.sheet} / ${ss.tab}`}>
                              {ss.sheet || "matched"}
                            </span>
                            {ss.sheet_url ? (
                              <a
                                href={ss.sheet_url}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                style={{ fontSize: 11.5 }}
                              >
                                Open sheet ↗
                              </a>
                            ) : null}
                          </div>
                        ) : (
                          <span className="badge neutral">—</span>
                        )}
                      </td>
                      <td>
                        {ss?.matched ? (
                          <span className={`badge ${ready ? "ok" : "neutral"}`}>{ready ? "Ready" : "—"}</span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {isPending(f) && <div>{reasonLabel(reasonKey(f)).label}</div>}
                        {ss?.docs_local?.downloaded ? (
                          <span className="badge accent">Local</span>
                        ) : ss?.docs_url ? (
                          <span className="badge warn">URL</span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card" style={{ overflow: "hidden", display: "flex", flexDirection: "column" }}>
          <h2>
            <span>
              {selected ? selected.facility : "Sheet record"}
            </span>
            {selected ? (
              <button className="btn" style={{ marginLeft: 10 }} onClick={() => onSelectFacility(selected.facility_code)}>
                Open in Explorer
              </button>
            ) : null}
          </h2>
          <div style={{ overflowY: "auto", flex: 1, paddingRight: 4 }}>
            {!selected ? (
              <div style={{ color: "var(--text-muted)" }}>Select a facility</div>
            ) : (
              <>
                <div style={{ marginBottom: 14 }}>
                  <div className="code-tag">{selected.facility_code}</div>
                  <div style={{ marginTop: 6 }}>
                    {selected.region} · {selected.province}
                  </div>
                  <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <span className="badge purple">
                      Senate 2R {fmtPhp(selected.budget.senate_2r_total || 0)}
                      {selected.budget.senate_2r_status ? ` · ${selected.budget.senate_2r_status}` : ""}
                    </span>
                    <span className="badge neutral">NEP {fmtPhp(selected.budget.nep_total)}</span>
                    <span className="badge neutral">GAB {fmtPhp(selected.budget.gab_total)}</span>
                    <span className="badge neutral">Senate {fmtPhp(selected.budget.senate_total)}</span>
                    <span className="badge neutral">
                      {selected.resource.resource_code} · {selected.resource.resource_kind}
                    </span>
                  </div>
                </div>

                {selected.sheet_support?.matched ? (
                  <SheetDetail ss={selected.sheet_support} />
                ) : (
                  <div style={{ color: "var(--text-muted)" }}>
                    No matched CHD sheet row for this facility yet. Name variance or the facility is not present in the
                    registry tabs we extracted.
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
