import { isPending } from "./pendingReasons";
import { useEffect, useMemo, useState } from "react";
import type { FacilitiesCatalog, SenateInsertionRow, SenateInsertionsDoc } from "./types";

interface Props {
  catalog: FacilitiesCatalog;
  doc: SenateInsertionsDoc | null;
  onSelectFacility: (facilityCode: string) => void;
}

const STAGES = ["nep", "gab", "scr"] as const;

function fmtPhp(v: number): string {
  if (!v) return "₱0";
  const sign = v < 0 ? "−" : "";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}₱${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}₱${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}₱${(abs / 1e3).toFixed(0)}K`;
  return `${sign}₱${abs.toLocaleString()}`;
}

function fmtInt(v: number): string {
  return Math.round(v).toLocaleString();
}

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const KIND_LABELS: Record<string, string> = {
  hospital: "Hospital",
  shc: "Super Health Center",
  bphc: "Bagong Pilipinas Health Center",
  bhc: "Barangay Health Center",
  bhs: "Barangay Health Station",
  rhu: "Rural Health Unit",
  pcf: "Primary Care Facility",
  vehicle: "Motor Vehicles",
  other: "Other",
};

/** A-3 page → PDF deep link for the local Annex A-3 file. */
function annexPdfUrl(page: number | null | undefined): string | null {
  if (!page || page < 1) return null;
  return `/local-files/data%2Fsenate_2nd_reading%2FAnnex%20A-3.%20DOH%20-%20Health%20Facilities%20Enhancement%20Program.pdf#page=${page}`;
}

type BucketKey = "insertions" | "on_existing" | "all";

export default function SenateInsertionsView({ catalog, doc, onSelectFacility }: Props) {
  const initialSp = useMemo(() => new URLSearchParams(window.location.search), []);
  const [search, setSearch] = useState(initialSp.get("q") || "");
  const [bucket, setBucket] = useState<BucketKey>(
    (initialSp.get("bucket") as BucketKey) || "insertions"
  );
  const [regionFilter, setRegionFilter] = useState(initialSp.get("region") || "all");
  const [categoryFilter, setCategoryFilter] = useState(initialSp.get("category") || "all");
  const [stageFilter, setStageFilter] = useState(initialSp.get("stage") || "all");

  // Sync filters to URL (replaceState, like SheetsExplorerView)
  useEffect(() => {
    const sp = new URLSearchParams();
    if (search) sp.set("q", search);
    if (bucket !== "insertions") sp.set("bucket", bucket);
    if (regionFilter !== "all") sp.set("region", regionFilter);
    if (categoryFilter !== "all") sp.set("category", categoryFilter);
    if (stageFilter !== "all") sp.set("stage", stageFilter);
    const qs = sp.toString();
    const target = qs ? `/senate-insertions?${qs}` : "/senate-insertions";
    if (`${window.location.pathname}${window.location.search}` !== target) {
      window.history.replaceState({ tab: "senate-insertions" }, "", target);
    }
  }, [search, bucket, regionFilter, categoryFilter, stageFilter]);

  const rows: SenateInsertionRow[] = useMemo(() => {
    if (!doc) return [];
    if (bucket === "insertions") return doc.insertions;
    if (bucket === "on_existing") return doc.on_existing_lines;
    return [...doc.insertions, ...doc.on_existing_lines];
  }, [doc, bucket]);

  const regions = useMemo(
    () =>
      Array.from(
        new Set(rows.map((r) => r.region).filter((x): x is string => !!x))
      ).sort(),
    [rows]
  );
  const categories = useMemo(
    () =>
      Array.from(
        new Set(rows.map((r) => r.category).filter((x): x is string => !!x))
      ).sort(),
    [rows]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (regionFilter !== "all" && r.region !== regionFilter) return false;
      if (categoryFilter !== "all" && r.category !== categoryFilter) return false;
      if (stageFilter !== "all") {
        const pin = r.present_in || [];
        if (stageFilter === "none" && pin.length > 0) return false;
        if (stageFilter !== "none" && !pin.includes(stageFilter)) return false;
      }
      if (!q) return true;
      const hay = [
        r.annex_name,
        r.region,
        r.province,
        r.category,
        r.subcategory,
        r.catalog_name,
        r.facility_code,
        r.note,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [rows, search, regionFilter, categoryFilter, stageFilter]);

  const linked = useMemo(() => {
    const ids = new Set(catalog.facilities.filter(f => !isPending(f)).map(f => f.facility_code));
    return filtered.filter(r => ids.has(r.facility_code || r.r2_id || "")).length;
  }, [catalog, filtered]);

  const totals = useMemo(() => {
    const t = (key: keyof SenateInsertionRow) =>
      filtered.reduce((s, r) => s + (Number(r[key]) || 0), 0);
    return {
      count: filtered.length,
      total: t("total_php"),
      infra: t("infra_php"),
      equipment: t("equipment_php"),
      mv: t("motor_vehicle_php"),
    };
  }, [filtered]);

  function exportCsv() {
    if (!doc) return;
    const lines = [
      [
        "bucket",
        "annex_name",
        "category",
        "subcategory",
        "region",
        "province",
        "kind",
        "infra_php",
        "equipment_php",
        "motor_vehicle_php",
        "total_php",
        "r2_page",
        "facility_code",
        "catalog_name",
        "present_in",
        "match_tier",
        "fuzzy",
        "nep_total",
        "gab_total",
        "senate_total",
        "note",
      ].join(","),
      ...filtered.map((r) =>
        [
          r.present_in?.length ? "on_existing" : "insertion",
          r.annex_name,
          r.category || "",
          r.subcategory || "",
          r.region || "",
          r.province || "",
          r.kind,
          r.infra_php,
          r.equipment_php,
          r.motor_vehicle_php,
          r.total_php,
          r.r2_page ?? "",
          r.facility_code || "",
          r.catalog_name || "",
          (r.present_in || []).join("+"),
          r.match_tier || "",
          r.fuzzy ? "yes" : "",
          r.nep_total ?? "",
          r.gab_total ?? "",
          r.senate_total ?? "",
          r.note || "",
        ]
          .map(csvEscape)
          .join(",")
      ),
    ];
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hfep_senate_insertions_2r.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!doc) {
    return <div className="stats-page"><div className="empty-state">Senate 2R insertions unavailable.</div></div>;
  }

  const ins = doc.summary.insertions;
  const oel = doc.summary.on_existing_lines;
  const added = doc.summary.added_at_2r;

  return (
    <div className="stats-page">
      {/* Headline cards */}
      <div className="stats-kpis" style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))" }}>
        <div className="stat-card">
          <div className="stat-label">Senate insertions (2R-only)</div>
          <div className="stat-value purple">{fmtPhp(ins.total_php)}</div>
          <div className="stat-sub">{ins.count} lines · not in NEP / House GAB / SCR</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">2R additions on existing lines</div>
          <div className="stat-value">{fmtPhp(oel.total_php)}</div>
          <div className="stat-sub">{oel.count} lines · present in an earlier stage</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Total added at 2R (control)</div>
          <div className="stat-value">{fmtPhp(added.total_php)}</div>
          <div className="stat-sub">{added.count} annex rows with no SCR counterpart</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">With accessible supporting docs</div>
          <div className="stat-value ok">{linked} / {filtered.length}</div>
          <div className="stat-sub">Shown rows · {filtered.length - linked} pending</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Insertion components</div>
          <div className="stat-value" style={{ fontSize: 14 }}>
            <div>Infra {fmtPhp(ins.infra_php)}</div>
            <div>Equip {fmtPhp(ins.equipment_php)}</div>
            <div>MV {fmtPhp(ins.motor_vehicle_php)}</div>
          </div>
        </div>
      </div>

      {/* Definition banner */}
      <div
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          background: "var(--accent-soft)",
          padding: "8px 12px",
          color: "var(--text-muted)",
          fontSize: 12,
        }}
      >
        <strong>Definition:</strong> A Senate insertion is a Senate 2nd Reading (Annex A-3) record
        found in <strong>none</strong> of NEP, House GAB (HREP-GAB), or Senate CR (Annex A-2) —
        i.e. money that exists only at Senate second reading. Universe: the {added.count} annex
        rows added at 2R (no SCR counterpart); each is tested for earlier-stage presence via the
        movements join, a tiered name+region+kind match against the facilities catalog, and raw
        NEP/HREP-GAB/senate CSV fallback.{" "}
        <a
          href="/local-files/data%2Fsenate_2nd_reading%2Foutputs%2Fsenate_insertions_2r.md"
          target="_blank"
          rel="noreferrer"
        >
          Full audit report ↗
        </a>
      </div>

      {/* Filters */}
      <div className="filters" style={{ borderRadius: 8, border: "1px solid var(--border)" }}>
        <div className="tabs">
          <button
            className={`tab ${bucket === "insertions" ? "active" : ""}`}
            onClick={() => setBucket("insertions")}
          >
            Insertions ({doc.insertions.length})
          </button>
          <button
            className={`tab ${bucket === "on_existing" ? "active" : ""}`}
            onClick={() => setBucket("on_existing")}
          >
            On existing lines ({doc.on_existing_lines.length})
          </button>
          <button
            className={`tab ${bucket === "all" ? "active" : ""}`}
            onClick={() => setBucket("all")}
          >
            All added at 2R ({doc.insertions.length + doc.on_existing_lines.length})
          </button>
        </div>

        <input
          type="search"
          placeholder="Search facility, region, province, category…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <select value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)}>
          <option value="all">All regions</option>
          {regions.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>

        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="all">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
          <option value="all">All stage presence</option>
          <option value="none">Insertions only (in no earlier stage)</option>
          <option value="nep">Present in NEP</option>
          <option value="gab">Present in House GAB</option>
          <option value="scr">Present in Senate CR</option>
        </select>

        <span className="result-count">
          {filtered.length} rows · {fmtPhp(totals.total)}
        </span>

        <button className="btn" onClick={exportCsv}>
          Export CSV
        </button>
      </div>

      {/* Table */}
      <div className="audit-table-wrap">
        <table className="mini">
          <thead>
            <tr>
              <th style={{ textAlign: "left" }}>Facility (Annex A-3)</th>
              <th style={{ textAlign: "left" }}>Region / Province</th>
              <th style={{ textAlign: "left" }}>Category</th>
              <th style={{ textAlign: "left" }}>Kind</th>
              <th>Infra ₱</th>
              <th>Equip ₱</th>
              <th>MV ₱</th>
              <th>2R Total ₱</th>
              <th style={{ textAlign: "left" }}>Stage presence</th>
              <th style={{ textAlign: "left" }}>Matched earlier-stage line</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={10}>
                  <div className="empty-state">No rows match current filters.</div>
                </td>
              </tr>
            ) : (
              filtered.map((r, i) => {
                const isInsertion = !r.present_in?.length;
                const pdf = annexPdfUrl(r.r2_page);
                return (
                  <tr key={i} style={{ verticalAlign: "top" }}>
                    <td style={{ textAlign: "left" }}>
                      <div style={{ fontWeight: 600 }}>{r.annex_name}</div>
                      {r.subcategory ? (
                        <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
                          {r.subcategory}
                        </div>
                      ) : null}
                      {pdf ? (
                        <a href={pdf} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>
                          Annex A-3 p.{r.r2_page} ↗
                        </a>
                      ) : null}
                    </td>
                    <td style={{ textAlign: "left" }}>
                      <div>{r.region || "—"}</div>
                      <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
                        {r.province || ""}
                      </div>
                    </td>
                    <td style={{ textAlign: "left", fontSize: 11 }}>
                      {(r.category || "").split(". ", 1)[0] || "—"}
                      <div style={{ color: "var(--text-muted)" }}>
                        {(r.category || "").split(". ").slice(1).join(". ") || ""}
                      </div>
                    </td>
                    <td style={{ textAlign: "left", fontSize: 11 }}>
                      {KIND_LABELS[r.kind] || r.kind}
                    </td>
                    <td className={r.infra_php > 0 ? "pos" : ""}>
                      {r.infra_php ? fmtPhp(r.infra_php) : "—"}
                    </td>
                    <td className={r.equipment_php > 0 ? "pos" : ""}>
                      {r.equipment_php ? fmtPhp(r.equipment_php) : "—"}
                    </td>
                    <td className={r.motor_vehicle_php > 0 ? "pos" : ""}>
                      {r.motor_vehicle_php ? fmtPhp(r.motor_vehicle_php) : "—"}
                    </td>
                    <td style={{ fontWeight: 600 }} className={r.total_php > 0 ? "pos" : "neg"}>
                      {fmtPhp(r.total_php)}
                    </td>
                    <td style={{ textAlign: "left" }}>
                      {isInsertion ? (
                        <span className="badge purple" title="Only in Senate 2nd Reading">
                          2R only
                        </span>
                      ) : (
                        (r.present_in || []).map((s) => (
                          <span key={s} className={`badge ${s === "nep" ? "ok" : s === "gab" ? "accent" : "neutral"}`}>
                            {s.toUpperCase()}
                          </span>
                        ))
                      )}
                    </td>
                    <td style={{ textAlign: "left" }}>
                      {(r.facility_code || r.r2_id) ? (
                        <button
                          className="btn"
                          style={{ marginRight: 4 }}
                          onClick={() => onSelectFacility((r.facility_code || r.r2_id)!)}
                        >
                          {r.facility_code || "Open in Explorer"}
                        </button>
                      ) : null}
                      {r.catalog_name ? (
                        <span style={{ fontSize: 11 }}>{r.catalog_name}</span>
                      ) : null}
                      {r.match_tier ? (
                        <div style={{ fontSize: 10, color: "var(--text-muted)" }}>
                          {r.match_tier}
                          {r.fuzzy ? " · fuzzy" : ""}
                        </div>
                      ) : null}
                      {r.note ? (
                        <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{r.note}</div>
                      ) : null}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footer note */}
      <div style={{ color: "var(--text-muted)", fontSize: 11, marginTop: 8 }}>
        Showing {filtered.length} rows · total {fmtPhp(totals.total)} (infra {fmtPhp(totals.infra)},
        equipment {fmtPhp(totals.equipment)}, motor vehicles {fmtPhp(totals.mv)}).{" "}
        {fmtInt(doc.summary.added_at_2r.count)} rows were added at 2R;{" "}
        {fmtInt(doc.insertions.length)} are insertions and {fmtInt(doc.on_existing_lines.length)}{" "}
        modify lines already present in an earlier stage. Amounts are the Senate's net change over
        the House GAB, per Annex A-3. Generated {new Date(doc.generated_at).toLocaleString()}.
      </div>
    </div>
  );
}
