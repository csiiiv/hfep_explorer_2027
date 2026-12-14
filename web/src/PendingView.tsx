import { additionLabel } from "./senate2r";
import { REASON_FAMILIES, REASON_ORDER, isPending, reasonKey, reasonLabel } from "./pendingReasons";
import { useEffect, useMemo, useState } from "react";
import { ALLOC_OPTIONS, countAllocOptions, matchesAllocFilter } from "./allocFilter";
import type { FacilitiesCatalog, FacilityRecord, SheetSupport } from "./types";

/** Deep-link into the matched CHD sheet tab/row when possible. */
function sheetRefUrl(ss: SheetSupport | null | undefined): string | null {
  if (!ss?.sheet_url) return null;
  const base = ss.sheet_url.split("#")[0].replace(/\/(edit|htmlview).*$/i, "");
  if (ss.gid != null && ss.gid !== "" && ss.row != null) {
    return `${base}/edit#gid=${ss.gid}&range=A${ss.row}`;
  }
  if (ss.gid != null && ss.gid !== "") {
    return `${base}/edit#gid=${ss.gid}`;
  }
  return ss.sheet_url;
}

function sheetRefLabel(ss: SheetSupport | null | undefined): string | null {
  if (!ss?.matched) return null;
  const bits: string[] = [];
  if (ss.sheet) bits.push(ss.sheet);
  if (ss.tab) bits.push(ss.tab);
  if (ss.row != null) bits.push(`row ${ss.row}`);
  return bits.length ? bits.join(" · ") : null;
}

interface PendingViewProps {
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

function allocationSourceKey(f: FacilityRecord): string {
  if (f.addition && !f.addition.facility_code) return "senate_2r_insertions";
  const nep = (f.budget.nep_total || 0) > 0;
  const gab = (f.budget.gab_total || 0) > 0;
  const sen = (f.budget.senate_total || 0) !== 0;
  if (nep && gab && sen) return "nep_hgab_senate";
  if (nep && gab && !sen) return "nep_hgab";
  if (nep && !gab && sen) return "nep_senate";
  if (!nep && gab && sen) return "hgab_senate";
  if (nep && !gab && !sen) return "nep_only";
  if (!nep && gab && !sen) return "hgab_only";
  if (!nep && !gab && sen) return "senate_only";
  return "none";
}

function allocationSourceLabel(key: string): string {
  switch (key) {
    case "senate_2r_insertions":
      return "Senate 2R insertion";
    case "nep_only":
      return "NEP Only";
    case "hgab_only":
      return "HGAB Only";
    case "senate_only":
      return "Senate Only";
    case "nep_hgab":
      return "NEP + HGAB";
    case "nep_senate":
      return "NEP + Senate";
    case "hgab_senate":
      return "HGAB + Senate";
    case "nep_hgab_senate":
      return "NEP + HGAB + Senate";
    default:
      return "None";
  }
}

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function PendingView({ catalog, onSelectFacility }: PendingViewProps) {
  const initialSp = useMemo(() => new URLSearchParams(window.location.search), []);
  const [groupBy, setGroupBy] = useState<"facility" | "source">(
    initialSp.get("view") === "source" ? "source" : "facility"
  );
  const [search, setSearch] = useState(initialSp.get("q") || "");
  const [reasonFilter, setReasonFilter] = useState(initialSp.get("reason") || "all");
  const [regionFilter, setRegionFilter] = useState(initialSp.get("region") || "all");
  const [allocFilter, setAllocFilter] = useState(initialSp.get("alloc") || "all");

  useEffect(() => {
    const sp = new URLSearchParams();
    if (groupBy === "source") sp.set("view", "source");
    if (search) sp.set("q", search);
    if (reasonFilter !== "all") sp.set("reason", reasonFilter);
    if (regionFilter !== "all") sp.set("region", regionFilter);
    if (allocFilter !== "all") sp.set("alloc", allocFilter);
    const qs = sp.toString();
    const target = qs ? `/pending?${qs}` : "/pending";
    if (window.location.pathname + window.location.search !== target) {
      window.history.replaceState({ tab: "pending" }, "", target);
    }
  }, [groupBy, search, reasonFilter, regionFilter, allocFilter]);

  const pendingFacilities = useMemo(
    () =>
      catalog.facilities.filter(isPending),
    [catalog]
  );

  const sheetSupportSummary = useMemo(() => {
    const matched = pendingFacilities.filter((f) => f.sheet_support?.matched);
    const trustedMatch = pendingFacilities.filter(
      (f) =>
        f.sheet_support?.matched &&
        (f.sheet_support.confidence || "low") === "high"
    );
    const ready = matched.filter((f) => (f.sheet_support?.implementation_ready || "").toUpperCase() === "TRUE");
    return { matched: matched.length, trustedMatch: trustedMatch.length, ready: ready.length };
  }, [pendingFacilities]);

  const sourceSupportSummary = useMemo(() => {
    const codes = (rows: FacilityRecord[]) =>
      new Set(rows.map(f => f.resource.resource_code || f.facility_code)).size;
    return {
      total: codes(pendingFacilities),
      withMatch: codes(pendingFacilities.filter(f => f.sheet_support?.matched)),
    };
  }, [pendingFacilities]);

  const totalPendingSources = sourceSupportSummary.total;

  const regions = useMemo(
    () => Array.from(new Set(pendingFacilities.map((f) => f.region).filter(Boolean))).sort(),
    [pendingFacilities]
  );

  const allocCounts = useMemo(
    () => countAllocOptions(pendingFacilities),
    [pendingFacilities]
  );

  const baseFilteredFacilities = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pendingFacilities.filter((f) => {
      if (regionFilter !== "all" && f.region !== regionFilter) return false;
      if (!matchesAllocFilter(f, allocFilter)) return false;
      if (q) {
        const hay = [
          f.facility_code,
          f.facility,
          f.addition?.annex_name,
          f.region,
          f.province,
          f.resource.resource_code,
          f.resource.canonical_url || "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [pendingFacilities, search, regionFilter, allocFilter]);

  const linkKindSummary = useMemo(() => {
    const bucket = (kind: string) => {
      if (kind === "spreadsheet") return "sheet";
      if (kind === "folder" || kind === "open_id" || kind === "file") return "folder";
      return "other";
    };
    const groups: Record<"folder" | "sheet" | "other", { facilities: number; links: Set<string> }> = {
      folder: { facilities: 0, links: new Set() },
      sheet: { facilities: 0, links: new Set() },
      other: { facilities: 0, links: new Set() },
    };
    for (const f of baseFilteredFacilities) {
      const g = bucket(f.resource.resource_kind || "");
      groups[g].facilities += 1;
      groups[g].links.add(f.resource.resource_code || f.facility_code);
    }
    return [
      {
        key: "folder_links",
        label: "Folder links",
        cls: "purple",
        facilities: groups.folder.facilities,
        sources: groups.folder.links.size,
      },
      {
        key: "sheet_links",
        label: "Sheet links",
        cls: "warn",
        facilities: groups.sheet.facilities,
        sources: groups.sheet.links.size,
      },
      {
        key: "other_links",
        label: "Other / no URL",
        cls: "neutral",
        facilities: groups.other.facilities,
        sources: groups.other.links.size,
      },
    ].filter((x) => x.facilities > 0 || x.sources > 0);
  }, [baseFilteredFacilities]);

  const reasonSummary = useMemo(() => {
    const counts = new Map<string, { facilities: number; sources: Set<string> }>();
    for (const f of baseFilteredFacilities) {
      const k = reasonKey(f);
      const cur = counts.get(k) || { facilities: 0, sources: new Set<string>() };
      cur.facilities += 1;
      cur.sources.add(f.resource.resource_code || f.facility_code);
      counts.set(k, cur);
    }
    return REASON_ORDER.concat(
      Array.from(counts.keys()).filter((k) => !REASON_ORDER.includes(k))
    )
      .map((k) => {
        const c = counts.get(k);
        if (!c) return null;
        const matched = baseFilteredFacilities.filter((f) => reasonKey(f) === k);
        const sheetLinks = new Set(
          matched
            .filter((f) => f.resource.resource_kind === "spreadsheet")
            .map((f) => f.resource.resource_code || f.facility_code)
        ).size;
        const folderLinks = new Set(
          matched
            .filter((f) => ["folder", "open_id", "file"].includes(f.resource.resource_kind || ""))
            .map((f) => f.resource.resource_code || f.facility_code)
        ).size;
        return {
          key: k,
          ...reasonLabel(k),
          facilities: c.facilities,
          sources: c.sources.size,
          sheetLinks,
          folderLinks,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x != null && x.facilities > 0);
  }, [baseFilteredFacilities]);

  const familySummary = useMemo(() => {
    const out: Array<{ key: string; label: string; facilities: number; sources: Set<string> }> = [];
    for (const fam of REASON_FAMILIES) {
      const facs = baseFilteredFacilities.filter((f) => fam.reasons.includes(reasonKey(f)));
      if (!facs.length) continue;
      const sources = new Set(facs.map((f) => f.resource.resource_code || f.facility_code));
      out.push({ key: fam.key, label: fam.label, facilities: facs.length, sources });
    }
    return out;
  }, [baseFilteredFacilities]);

  const filteredFacilities = useMemo(() => {
    if (reasonFilter === "all") return baseFilteredFacilities;
    return baseFilteredFacilities.filter((f) => reasonKey(f) === reasonFilter);
  }, [baseFilteredFacilities, reasonFilter]);

  const groupedSources = useMemo(() => {
    const map = new Map<
      string,
      {
        resource_code: string;
        resource_kind: string;
        reason_key: string;
        canonical_url: string | null;
        facilities: FacilityRecord[];
        regions: Set<string>;
        nep: number;
        gab: number;
        senate: number;
        senate_2r: number;
        /** tab -> facility refs with row when this source is a sheet */
        tabRefs: Map<string, Array<{ facility_code: string; row: number | null; url: string | null }>>;
      }
    >();
    for (const f of filteredFacilities) {
      const code = f.resource.resource_code || f.facility_code;
      type SourceGroup = {
        resource_code: string;
        resource_kind: string;
        reason_key: string;
        canonical_url: string | null;
        facilities: FacilityRecord[];
        regions: Set<string>;
        nep: number;
        gab: number;
        senate: number;
        senate_2r: number;
        tabRefs: Map<string, Array<{ facility_code: string; row: number | null; url: string | null }>>;
      };
      const cur: SourceGroup =
        map.get(code) || {
          resource_code: f.resource.resource_code,
          resource_kind: f.resource.resource_kind,
          reason_key: reasonKey(f),
          canonical_url: f.resource.canonical_url,
          facilities: [],
          regions: new Set<string>(),
          nep: 0,
          gab: 0,
          senate: 0,
          senate_2r: 0,
          tabRefs: new Map(),
        };
      cur.facilities.push(f);
      if (f.region) cur.regions.add(f.region);
      cur.nep += f.budget.nep_total || 0;
      cur.gab += f.budget.gab_total || 0;
      cur.senate += f.budget.senate_total || 0;
      cur.senate_2r += f.budget.senate_2r_total || 0;
      const ss = f.sheet_support;
      if (ss?.matched && (ss.tab || ss.row != null)) {
        const tabKey = ss.tab || "(tab?)";
        const list = cur.tabRefs.get(tabKey) || [];
        list.push({
          facility_code: f.facility_code,
          row: ss.row ?? null,
          url: sheetRefUrl(ss),
        });
        cur.tabRefs.set(tabKey, list);
      }
      map.set(code, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.facilities.length - a.facilities.length);
  }, [filteredFacilities]);

  function downloadCsv() {
    let lines: string[];
    let filename: string;
    if (groupBy === "facility") {
      filename = "hfep_pending_facilities.csv";
      lines = [
        [
          "facility_code",
          "facility",
          "region",
          "province",
          "pending_reason",
          "allocation_source",
          "resource_code",
          "resource_kind",
          "sheet_code",
          "sheet_tab",
          "sheet_row",
          "sheet_gid",
          "sheet_ref_url",
          "implementation_ready",
          "docs_url",
          "docs_n_items",
          "sheet_representative",
          "sheet_phfdp_category",
          "sheet_project_desc",
          "sheet_amount",
          "sheet_ranking",
          "nep_total",
          "gab_total",
          "senate_total",
          "senate_2r_total",
          "senate_2r_status",
          "addition_type",
          "addition_php",
          "annex_id",
          "match_tier",
          "fuzzy_match",
          "pending_source_url",
        ].join(","),
        ...filteredFacilities.map((f) =>
          [
            f.facility_code,
            f.facility,
            f.region,
            f.province,
            reasonKey(f),
            allocationSourceLabel(allocationSourceKey(f)),
            f.resource.resource_code,
            f.resource.resource_kind,
            f.sheet_support?.sheet || "",
            f.sheet_support?.tab || "",
            f.sheet_support?.row ?? "",
            f.sheet_support?.gid || "",
            sheetRefUrl(f.sheet_support) || "",
            f.sheet_support?.implementation_ready || "",
            f.sheet_support?.docs_url || "",
            f.sheet_support?.docs_probe?.n_items ?? "",
            f.sheet_support?.representative || "",
            f.sheet_support?.phfdp_category || "",
            f.sheet_support?.project_description || "",
            f.sheet_support?.amount || "",
            f.sheet_support?.ranking || "",
            f.budget.nep_total,
            f.budget.gab_total,
            f.budget.senate_total,
            f.budget.senate_2r_total ?? "",
            f.budget.senate_2r_status ?? "",
            f.addition ? additionLabel(f.addition) : "",
            f.addition?.total_php ?? "",
            f.addition?.r2_id ?? "",
            f.addition?.match_tier ?? "",
            f.addition?.fuzzy ?? "",
            f.resource.canonical_url || "",
          ]
            .map(csvEscape)
            .join(",")
        ),
      ];
    } else {
      filename = "hfep_pending_sources.csv";
      lines = [
        [
          "resource_code",
          "resource_kind",
          "pending_reason",
          "facility_count",
          "sheet_tabs",
          "sheet_row_refs",
          "regions",
          "nep_total",
          "gab_total",
          "senate_total",
          "senate_2r_total",
          "pending_source_url",
        ].join(","),
        ...groupedSources.map((s) => {
          const tabEntries = Array.from(s.tabRefs.entries()).sort((a, b) => a[0].localeCompare(b[0]));
          const rowRefs = tabEntries
            .map(([tab, refs]) => {
              const rows = refs
                .map((r) => r.row)
                .filter((n): n is number => n != null)
                .sort((a, b) => a - b);
              return rows.length ? `${tab}: ${rows.join(" ")}` : `${tab}: ${refs.length} matched`;
            })
            .join("; ");
          return [
            s.resource_code,
            s.resource_kind,
            s.reason_key,
            s.facilities.length,
            tabEntries.map(([t]) => t).join("; "),
            rowRefs,
            Array.from(s.regions).join("; "),
            s.nep,
            s.gab,
            s.senate,
            s.senate_2r,
            s.canonical_url || "",
          ]
            .map(csvEscape)
            .join(",");
        }),
      ];
    }
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="stats-page">
      <div className="filters" style={{ borderRadius: 8, border: "1px solid var(--border)" }}>
        <div className="tabs">
          <button
            className={`tab ${groupBy === "facility" ? "active" : ""}`}
            onClick={() => setGroupBy("facility")}
          >
            Facilities ({filteredFacilities.length})
          </button>
          <button
            className={`tab ${groupBy === "source" ? "active" : ""}`}
            onClick={() => setGroupBy("source")}
          >
            Sources ({groupedSources.length})
          </button>
        </div>

        <input
          type="search"
          placeholder="Search facility, FAC-####, RES-####, region, URL…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <select value={reasonFilter} onChange={(e) => setReasonFilter(e.target.value)}>
          <option value="all">
            All reasons (
            {groupBy === "facility"
              ? `${pendingFacilities.length} facilities`
              : `${totalPendingSources} sources`}
            )
          </option>
          {Object.entries(catalog.counts.pending_reasons ?? {}).map(([key, count]) => (
            <option key={key} value={key}>{reasonLabel(key).label} ({count})</option>
          ))}
        </select>

        <select value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)}>
          <option value="all">All regions</option>
          {regions.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>

        <select value={allocFilter} onChange={(e) => setAllocFilter(e.target.value)}>
          {ALLOC_OPTIONS.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label} ({allocCounts[opt.key]})
            </option>
          ))}
        </select>

        <button className="btn primary" onClick={downloadCsv}>
          Download {groupBy === "facility" ? "Facilities" : "Sources"} CSV
        </button>
      </div>

      {groupBy === "facility" ? (
        <section className="card" style={{ padding: "12px 14px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: 12,
              marginBottom: 10,
              flexWrap: "wrap",
            }}
          >
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Pending facility stats</h3>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
              Pending records have no Drive, Docs or registry spreadsheet link
              {totalPendingSources ? ` · span ${totalPendingSources} unique sources` : ""}
            </span>
          </div>
          <div
            className="stats-kpis"
            style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))", marginBottom: 10 }}
          >
            <div className="stat-card">
              <div className="stat-label">With accessible supporting docs</div>
              <div className="stat-value ok">{catalog.facilities.length - pendingFacilities.length}</div>
              <div className="stat-sub">Link attached · access unverified</div>
            </div>
            <div className="stat-card" title="Records without a supporting link">
              <div className="stat-label">Pending facilities</div>
              <div className="stat-value">{pendingFacilities.length}</div>
              <div className="stat-sub">of {catalog.facilities.length} catalog</div>
            </div>
            <div className="stat-card" title="Pending facilities matched to CHD registry sheet rows">
              <div className="stat-label">Sheet matched</div>
              <div className="stat-value">{sheetSupportSummary.matched}</div>
              <div className="stat-sub">facilities with registry row</div>
            </div>
            <div className="stat-card" title="Matched + high-confidence (exact/core-name with province agreement)">
              <div className="stat-label">Trusted match</div>
              <div className="stat-value">{sheetSupportSummary.trustedMatch}</div>
              <div className="stat-sub">high-confidence rows</div>
            </div>
            <div className="stat-card" title="IMPLEMENTATION READY? = TRUE in sheet">
              <div className="stat-label">Impl. ready</div>
              <div className="stat-value accent">{sheetSupportSummary.ready}</div>
              <div className="stat-sub">facilities flagged ready</div>
            </div>
          </div>
          <div className="stat-label" style={{ marginBottom: 6 }}>
            Pending reason families · by facility
          </div>
          <div
            className="stats-kpis"
            style={{
              gridTemplateColumns: `repeat(${Math.max(familySummary.length, 1)}, minmax(0, 1fr))`,
              marginBottom: 10,
            }}
          >
            {familySummary.map((item) => {
              const active = REASON_FAMILIES.some(
                (fam) =>
                  fam.key === item.key &&
                  (reasonFilter === "all" || fam.reasons.includes(reasonFilter))
              );
              const fam = REASON_FAMILIES.find((x) => x.key === item.key);
              return (
                <div
                  key={item.key}
                  className="stat-card"
                  onClick={() =>
                    setReasonFilter(fam?.reasons.length === 1 && reasonFilter !== fam.reasons[0] ? fam.reasons[0] : "all")
                  }
                  style={{ cursor: "pointer", borderColor: active ? "var(--accent)" : undefined }}
                  title={`${item.label}: ${fam?.reasons.join(", ")}`}
                >
                  <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 600 }}>
                    {item.label}
                  </div>
                  <div className="stat-value">{item.facilities}</div>
                  <div className="stat-sub">
                    facilities · {item.sources.size} source{item.sources.size === 1 ? "" : "s"}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="stat-label" style={{ marginBottom: 6 }}>
            Pending reasons · by facility
          </div>
          <div
            className="stats-kpis"
            style={{
              gridTemplateColumns: `repeat(${Math.max(reasonSummary.length, 1)}, minmax(0, 1fr))`,
            }}
          >
            {reasonSummary.map((item) => {
              const active = reasonFilter === item.key;
              return (
                <div
                  key={item.key}
                  className="stat-card"
                  onClick={() => setReasonFilter(active ? "all" : item.key)}
                  style={{
                    cursor: "pointer",
                    borderColor: active ? "var(--accent)" : undefined,
                    boxShadow: active ? "0 0 0 2px var(--accent-soft)" : undefined,
                  }}
                  title="Filter table by this facility pending reason"
                >
                  <div style={{ marginBottom: 4 }}>
                    <span className={`badge ${item.cls}`}>{item.label}</span>
                  </div>
                  <div className={`stat-value ${item.cls}`}>{item.facilities}</div>
                  <div className="stat-sub">
                    facilities · across {item.sources} source
                    {item.sources === 1 ? "" : "s"}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        <section className="card" style={{ padding: "12px 14px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: 12,
              marginBottom: 10,
              flexWrap: "wrap",
            }}
          >
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Pending source stats</h3>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
              Grouped by primary resource or annex ID
            </span>
          </div>
          <div
            className="stats-kpis"
            style={{
              gridTemplateColumns: `repeat(${Math.max(linkKindSummary.length + 2, 1)}, minmax(0, 1fr))`,
              marginBottom: 10,
            }}
          >
            <div className="stat-card" title="Unique pending resource codes">
              <div className="stat-label">Pending sources</div>
              <div className="stat-value">{sourceSupportSummary.total}</div>
              <div className="stat-sub">source IDs · {pendingFacilities.length} facilities</div>
            </div>
            {linkKindSummary.map((item) => (
              <div key={item.key} className="stat-card" title="Unique pending Drive links by kind">
                <div className="stat-label">{item.label}</div>
                <div className={`stat-value ${item.cls}`}>{item.sources}</div>
                <div className="stat-sub">
                  sources · {item.facilities} facilit{item.facilities === 1 ? "y" : "ies"}
                </div>
              </div>
            ))}
            <div
              className="stat-card"
              title="Sources that include at least one facility matched to a CHD sheet row"
            >
              <div className="stat-label">With sheet match</div>
              <div className="stat-value">{sourceSupportSummary.withMatch}</div>
              <div className="stat-sub">sources (≥1 matched facility)</div>
            </div>
          </div>
          <div className="stat-label" style={{ marginBottom: 6 }}>
            Pending reasons · by source
          </div>
          <div
            className="stats-kpis"
            style={{
              gridTemplateColumns: `repeat(${Math.max(reasonSummary.length, 1)}, minmax(0, 1fr))`,
            }}
          >
            {reasonSummary.map((item) => {
              const active = reasonFilter === item.key;
              const kindBits = [
                item.folderLinks ? `${item.folderLinks} folder` : null,
                item.sheetLinks ? `${item.sheetLinks} sheet` : null,
              ].filter(Boolean);
              return (
                <div
                  key={item.key}
                  className="stat-card"
                  onClick={() => setReasonFilter(active ? "all" : item.key)}
                  style={{
                    cursor: "pointer",
                    borderColor: active ? "var(--accent)" : undefined,
                    boxShadow: active ? "0 0 0 2px var(--accent-soft)" : undefined,
                  }}
                  title="Filter table by this source pending reason"
                >
                  <div style={{ marginBottom: 4 }}>
                    <span className={`badge ${item.cls}`}>{item.label}</span>
                  </div>
                  <div className={`stat-value ${item.cls}`}>{item.sources}</div>
                  <div className="stat-sub">
                    sources · {item.facilities} facilit{item.facilities === 1 ? "y" : "ies"}
                    {kindBits.length ? ` · ${kindBits.join(" · ")}` : ""}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="card" style={{ display: "flex", flexDirection: "column" }}>
        <h2>
          <span>
            {groupBy === "facility"
              ? `Facility list (${filteredFacilities.length})`
              : `Source list (${groupedSources.length})`}
          </span>
          <span style={{ fontWeight: 500, color: "var(--text-muted)", fontSize: 13, marginLeft: 10 }}>
            {groupBy === "facility"
              ? (() => {
                  const src = new Set(
                    filteredFacilities.map((f) => f.resource.resource_code || f.facility_code)
                  ).size;
                  return `${filteredFacilities.length} facilit${
                    filteredFacilities.length === 1 ? "y" : "ies"
                  } across ${src} source${src === 1 ? "" : "s"}`;
                })()
              : (() => {
                  const nFac = filteredFacilities.length;
                  const sheets = groupedSources.filter((s) => s.resource_kind === "spreadsheet").length;
                  const folders = groupedSources.filter((s) =>
                    ["folder", "open_id", "file"].includes(s.resource_kind || "")
                  ).length;
                  return `${groupedSources.length} unique link${
                    groupedSources.length === 1 ? "" : "s"
                  } · ${nFac} facilit${nFac === 1 ? "y" : "ies"} · ${folders} folder · ${sheets} sheet`;
                })()}
          </span>
        </h2>

        <div>
          {groupBy === "facility" ? (
            <table className="mini">
              <thead>
                <tr>
                  <th>Facility</th>
                  <th style={{ textAlign: "left" }}>Region / Province</th>
                  <th style={{ textAlign: "left" }}>Pending Reason</th>
                  <th style={{ textAlign: "left" }}>Pending Source</th>
                  <th style={{ textAlign: "left" }} title="CHD registry sheet tab + spreadsheet row">
                    Sheet Ref
                  </th>
                  <th title="From CHD HFEP registry sheets">Ready</th>
                  <th title="Supporting docs Drive link from sheets">Docs</th>
                  <th>NEP</th>
                  <th>GAB</th>
                  <th>Senate</th>
                  <th title="Senate 2nd Reading Annex A-3 net change over House GAB">Senate 2R</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredFacilities.map((f) => {
                  const rl = reasonLabel(reasonKey(f));
                  const ss = f.sheet_support;
                  const ready = (ss?.implementation_ready || "").toUpperCase() === "TRUE";
                  const docsUrl = ss?.docs_url || "";
                  const docsItems = ss?.docs_probe?.n_items;
                  return (
                    <tr key={f.facility_code}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{f.facility}</div>
                        <div className="code-tag">{f.facility_code}</div>
                        {f.addition && <div>
                          <span className="badge purple">{additionLabel(f.addition)}</span>
                          <div>Added {fmtPhp(f.addition.total_php)} · Annex A-3 · p. {f.addition.r2_page}{f.addition.fuzzy && " · Verify fuzzy match"}</div>
                        </div>}
                        {ss?.representative ? (
                          <div style={{ color: "var(--text-muted)", fontSize: 11, marginTop: 2 }}>
                            {ss.representative}
                          </div>
                        ) : null}
                      </td>
                      <td style={{ textAlign: "left" }}>
                        {f.region} / {f.province}
                        {ss?.phfdp_category ? (
                          <div style={{ color: "var(--text-muted)", fontSize: 11, marginTop: 2 }}>
                            {ss.phfdp_category}
                          </div>
                        ) : null}
                      </td>
                      <td style={{ textAlign: "left" }}>
                        <span className={`badge ${rl.cls}`}>{rl.label}</span>
                      </td>
                      <td style={{ textAlign: "left", maxWidth: 320 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <span className="code-tag">{f.resource.resource_code}</span>
                          <span className="badge neutral">{f.resource.resource_kind}</span>
                          {f.resource.canonical_url ? (
                            <a
                              href={f.resource.canonical_url}
                              target="_blank"
                              rel="noreferrer"
                              style={{ fontSize: 11.5, wordBreak: "break-all" }}
                            >
                              Open Source ↗
                            </a>
                          ) : (
                            <span style={{ color: "var(--text-muted)", fontSize: 11.5 }}>No URL</span>
                          )}
                        </div>
                      </td>
                      <td style={{ textAlign: "left", maxWidth: 220 }}>
                        {(() => {
                          const label = sheetRefLabel(ss);
                          const href = sheetRefUrl(ss);
                          if (!label) {
                            return <span style={{ color: "var(--text-muted)", fontSize: 11.5 }}>—</span>;
                          }
                          return (
                            <div>
                              {href ? (
                                <a href={href} target="_blank" rel="noreferrer" style={{ fontSize: 11.5 }}>
                                  {label} ↗
                                </a>
                              ) : (
                                <span style={{ fontSize: 11.5 }}>{label}</span>
                              )}
                              {ss?.sheet_facility ? (
                                <div style={{ color: "var(--text-muted)", fontSize: 11, marginTop: 2 }}>
                                  {ss.sheet_facility}
                                </div>
                              ) : null}
                            </div>
                          );
                        })()}
                      </td>
                      <td>
                        {ss?.matched ? (
                          <span className={`badge ${ready ? "accent" : "neutral"}`}>
                            {ready ? "Ready" : ss.implementation_ready || "—"}
                          </span>
                        ) : (
                          <span style={{ color: "var(--text-muted)", fontSize: 11.5 }}>—</span>
                        )}
                      </td>
                      <td style={{ textAlign: "left", maxWidth: 180 }}>
                        {docsUrl ? (
                          <div>
                            <a href={docsUrl} target="_blank" rel="noreferrer" style={{ fontSize: 11.5 }}>
                              Docs {ss?.docs_link_shape === "file" ? "(file)" : ""}↗
                            </a>
                            {ss?.docs_local?.downloaded ? (
                              <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
                                local · {ss.docs_local.file_count ?? 0} file
                                {(ss.docs_local.file_count ?? 0) === 1 ? "" : "s"}
                              </div>
                            ) : typeof docsItems === "number" ? (
                              <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
                                {docsItems} file{docsItems === 1 ? "" : "s"}
                              </div>
                            ) : null}
                          </div>
                        ) : ss?.docs_text_ref ? (
                          <span
                            style={{ color: "var(--text-muted)", fontSize: 11 }}
                            title={
                              ss.docs_link_kind === "hyperlink_label"
                                ? `Sheet shows “${ss.docs_text_ref}” as a hyperlink label — underlying Drive URL not returned by gviz (needs Sheets API recovery)`
                                : ss.docs_text_ref
                            }
                          >
                            {ss.docs_link_kind === "hyperlink_label" ? (
                              <span className="badge warn">Link label</span>
                            ) : null}{" "}
                            {ss.docs_text_ref.slice(0, 28)}
                            {ss.docs_text_ref.length > 28 ? "…" : ""}
                          </span>
                        ) : ss?.matched && (ss.confidence || "low") === "high" ? (
                          <span
                            style={{ color: "var(--text-muted)", fontSize: 11.5 }}
                            title="Matched row has no docs link recorded — no supporting documents attached in this sheet"
                          >
                            No docs link
                          </span>
                        ) : (
                          <span style={{ color: "var(--text-muted)", fontSize: 11.5 }}>—</span>
                        )}
                      </td>
                      <td>{fmtPhp(f.budget.nep_total)}</td>
                      <td>{fmtPhp(f.budget.gab_total)}</td>
                      <td>{fmtPhp(f.budget.senate_total)}</td>
                      <td>{fmtPhp(f.budget.senate_2r_total || 0)}</td>
                      <td>
                        <button className="btn" onClick={() => onSelectFacility(f.facility_code)}>
                          Inspect
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="mini">
              <thead>
                <tr>
                  <th>Source</th>
                  <th style={{ textAlign: "left" }}>Pending Reason</th>
                  <th>Facilities</th>
                  <th style={{ textAlign: "left" }} title="Matched CHD sheet tabs and row numbers">
                    Tabs / Rows
                  </th>
                  <th style={{ textAlign: "left" }}>Regions</th>
                  <th>NEP</th>
                  <th>GAB</th>
                  <th>Senate</th>
                  <th title="Senate 2nd Reading Annex A-3 net change over House GAB">Senate 2R</th>
                  <th style={{ textAlign: "left" }}>Pending Source URL</th>
                </tr>
              </thead>
              <tbody>
                {groupedSources.map((s) => {
                  const rl = reasonLabel(s.reason_key);
                  const tabEntries = Array.from(s.tabRefs.entries()).sort((a, b) =>
                    a[0].localeCompare(b[0])
                  );
                  return (
                    <tr key={s.resource_code}>
                      <td>
                        <span className="code-tag">{s.resource_code}</span>{" "}
                        <span className="badge neutral">{s.resource_kind}</span>
                      </td>
                      <td style={{ textAlign: "left" }}>
                        <span className={`badge ${rl.cls}`}>{rl.label}</span>
                      </td>
                      <td>
                        <strong>{s.facilities.length}</strong>
                      </td>
                      <td style={{ textAlign: "left", maxWidth: 340 }}>
                        {s.resource_kind === "spreadsheet" || tabEntries.length > 0 ? (
                          tabEntries.length ? (
                            <div style={{ display: "grid", gap: 4 }}>
                              {tabEntries.map(([tab, refs]) => {
                                const rows = refs
                                  .map((r) => r.row)
                                  .filter((n): n is number => n != null)
                                  .sort((a, b) => a - b);
                                const sample = rows.slice(0, 8);
                                const firstUrl = refs.find((r) => r.url)?.url;
                                const summary =
                                  sample.length > 0
                                    ? `rows ${sample.join(", ")}${
                                        rows.length > sample.length
                                          ? `…(+${rows.length - sample.length})`
                                          : ""
                                      }`
                                    : `${refs.length} matched`;
                                return (
                                  <div key={tab} style={{ fontSize: 11.5 }}>
                                    <span className="badge neutral">{tab}</span>{" "}
                                    {firstUrl ? (
                                      <a href={firstUrl} target="_blank" rel="noreferrer">
                                        {summary} ↗
                                      </a>
                                    ) : (
                                      <span style={{ color: "var(--text-muted)" }}>{summary}</span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <span style={{ color: "var(--text-muted)", fontSize: 11.5 }}>
                              No matched tab/row yet
                            </span>
                          )
                        ) : (
                          <span style={{ color: "var(--text-muted)", fontSize: 11.5 }}>—</span>
                        )}
                      </td>
                      <td style={{ textAlign: "left" }}>{Array.from(s.regions).join(", ")}</td>
                      <td>{fmtPhp(s.nep)}</td>
                      <td>{fmtPhp(s.gab)}</td>
                      <td>{fmtPhp(s.senate)}</td>
                      <td>{fmtPhp(s.senate_2r)}</td>
                      <td style={{ textAlign: "left", maxWidth: 420, wordBreak: "break-all" }}>
                        {s.canonical_url ? (
                          <a href={s.canonical_url} target="_blank" rel="noreferrer">
                            {s.canonical_url} ↗
                          </a>
                        ) : (
                          <span style={{ color: "var(--text-muted)" }}>No URL in workbook</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
