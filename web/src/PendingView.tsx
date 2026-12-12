import { useEffect, useMemo, useState } from "react";
import { ALLOC_OPTIONS, countAllocOptions, matchesAllocFilter } from "./allocFilter";
import type { FacilitiesCatalog, FacilityRecord } from "./types";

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

function reasonKey(f: FacilityRecord): string {
  if (f.download.remote_updated || f.download.reason === "remote_updated") {
    return "remote_updated";
  }
  const r = f.download.reason || "other";
  if (r === "auth_required") {
    return f.resource.resource_kind === "spreadsheet"
      ? "auth_required_sheet"
      : "auth_required_folder";
  }
  return r;
}

function allocationSourceKey(f: FacilityRecord): string {
  const nep = (f.budget.nep_total || 0) > 0;
  const gab = (f.budget.gab_total || 0) > 0;
  const sen = (f.budget.senate_total || 0) > 0;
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

function reasonLabel(key: string): { label: string; cls: string } {
  switch (key) {
    case "view_only_no_download":
      return { label: "View-Only (No Download)", cls: "accent" };
    case "auth_required_sheet":
      return { label: "Auth Required (Sheet)", cls: "warn" };
    case "auth_required_folder":
      return { label: "Auth Required (Folder)", cls: "warn" };
    case "empty_public_folder":
      return { label: "Empty Public Folder", cls: "purple" };
    case "remote_updated":
      return { label: "Remote Updated (Sync Needed)", cls: "accent" };
    case "no_url":
      return { label: "No URL", cls: "bad" };
    case "not_found":
      return { label: "Not Found (404)", cls: "bad" };
    default:
      return { label: key, cls: "neutral" };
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
      catalog.facilities.filter(
        (f) => !f.download.downloaded || f.download.remote_updated || f.download.reason === "remote_updated"
      ),
    [catalog]
  );

  const sheetSupportSummary = useMemo(() => {
    const matched = pendingFacilities.filter((f) => f.sheet_support?.matched);
    const ready = matched.filter((f) => (f.sheet_support?.implementation_ready || "").toUpperCase() === "TRUE");
    const withDocs = matched.filter((f) => !!f.sheet_support?.docs_url);
    const publicDocs = withDocs.filter((f) => f.sheet_support?.docs_probe?.status === "public_view");
    const docsDownloaded = pendingFacilities.filter((f) => f.sheet_support?.docs_local?.downloaded);
    return {
      matched: matched.length,
      ready: ready.length,
      withDocs: withDocs.length,
      publicDocs: publicDocs.length,
      docsDownloaded: docsDownloaded.length,
    };
  }, [pendingFacilities]);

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
    const keys = [
      "remote_updated",
      "view_only_no_download",
      "auth_required_sheet",
      "auth_required_folder",
      "empty_public_folder",
      "no_url",
      "not_found",
    ] as const;
    return keys.map((k) => {
      const matched = baseFilteredFacilities.filter((f) => reasonKey(f) === k);
      const resCount = new Set(matched.map((f) => f.resource.resource_code || f.facility_code)).size;
      const sheetLinks = new Set(
        matched
          .filter((f) => f.resource.resource_kind === "spreadsheet")
          .map((f) => f.resource.resource_code || f.facility_code)
      ).size;
      const folderLinks = new Set(
        matched
          .filter((f) =>
            ["folder", "open_id", "file"].includes(f.resource.resource_kind || "")
          )
          .map((f) => f.resource.resource_code || f.facility_code)
      ).size;
      return {
        key: k,
        ...reasonLabel(k),
        facilities: matched.length,
        sources: resCount,
        sheetLinks,
        folderLinks,
      };
    });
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
      }
    >();
    for (const f of filteredFacilities) {
      const code = f.resource.resource_code || f.facility_code;
      const cur = map.get(code) || {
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
      };
      cur.facilities.push(f);
      if (f.region) cur.regions.add(f.region);
      cur.nep += f.budget.nep_total || 0;
      cur.gab += f.budget.gab_total || 0;
      cur.senate += f.budget.senate_total || 0;
      cur.senate_2r += f.budget.senate_2r_total || 0;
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
          "regions",
          "nep_total",
          "gab_total",
          "senate_total",
          "senate_2r_total",
          "pending_source_url",
        ].join(","),
        ...groupedSources.map((s) =>
          [
            s.resource_code,
            s.resource_kind,
            s.reason_key,
            s.facilities.length,
            Array.from(s.regions).join("; "),
            s.nep,
            s.gab,
            s.senate,
            s.senate_2r,
            s.canonical_url || "",
          ]
            .map(csvEscape)
            .join(",")
        ),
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
      <div
        className="stats-kpis"
        style={{
          gridTemplateColumns: `repeat(${Math.max(linkKindSummary.length, 1)}, minmax(0, 1fr))`,
          marginBottom: 10,
        }}
      >
        {linkKindSummary.map((item) => (
          <div key={item.key} className="stat-card" title="Unique pending Drive links by kind">
            <div style={{ marginBottom: 4 }}>
              <span className={`badge ${item.cls}`}>{item.label}</span>
            </div>
            <div className={`stat-value ${item.cls}`}>{item.sources}</div>
            <div className="stat-sub">
              {item.sources} link{item.sources === 1 ? "" : "s"} · {item.facilities}{" "}
              {item.facilities === 1 ? "facility" : "facilities"}
            </div>
          </div>
        ))}
      </div>

      <div
        className="stats-kpis"
        style={{
          gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
          marginBottom: 10,
        }}
      >
        <div className="stat-card" title="Pending facilities matched to CHD registry sheet rows">
          <div style={{ marginBottom: 4 }}>
            <span className="badge neutral">Sheet Matched</span>
          </div>
          <div className="stat-value">{sheetSupportSummary.matched}</div>
          <div className="stat-sub">of {pendingFacilities.length} pending</div>
        </div>
        <div className="stat-card" title="IMPLEMENTATION READY? = TRUE in sheet">
          <div style={{ marginBottom: 4 }}>
            <span className="badge accent">Impl. Ready</span>
          </div>
          <div className="stat-value accent">{sheetSupportSummary.ready}</div>
          <div className="stat-sub">from sheet flags</div>
        </div>
        <div className="stat-card" title="Pending facilities with docs Drive URL from sheets">
          <div style={{ marginBottom: 4 }}>
            <span className="badge warn">Docs Links</span>
          </div>
          <div className="stat-value warn">{sheetSupportSummary.withDocs}</div>
          <div className="stat-sub">Drive URLs found</div>
        </div>
        <div className="stat-card" title="Docs folders confirmed publicly viewable">
          <div style={{ marginBottom: 4 }}>
            <span className="badge purple">Public Docs</span>
          </div>
          <div className="stat-value purple">{sheetSupportSummary.publicDocs}</div>
          <div className="stat-sub">folders viewable</div>
        </div>
        <div className="stat-card" title="Supporting docs folders downloaded locally">
          <div style={{ marginBottom: 4 }}>
            <span className="badge accent">Docs Local</span>
          </div>
          <div className="stat-value accent">{sheetSupportSummary.docsDownloaded}</div>
          <div className="stat-sub">folders on disk</div>
        </div>
      </div>

      <div
        className="stats-kpis"
        style={{ gridTemplateColumns: "repeat(6, minmax(0, 1fr))" }}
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
              title="Click to filter by this pending reason"
            >
              <div style={{ marginBottom: 4 }}>
                <span className={`badge ${item.cls}`}>{item.label}</span>
              </div>
              <div className={`stat-value ${item.cls}`}>{item.facilities}</div>
              <div className="stat-sub">
                {item.sources} source(s)
                {kindBits.length ? ` · ${kindBits.join(" · ")}` : ""}
              </div>
            </div>
          );
        })}
      </div>

      <div className="filters" style={{ borderRadius: 8, border: "1px solid var(--border)" }}>
        <div className="tabs">
          <button
            className={`tab ${groupBy === "facility" ? "active" : ""}`}
            onClick={() => setGroupBy("facility")}
          >
            By Facility ({filteredFacilities.length})
          </button>
          <button
            className={`tab ${groupBy === "source" ? "active" : ""}`}
            onClick={() => setGroupBy("source")}
          >
            By Pending Source ({groupedSources.length})
          </button>
        </div>

        <input
          type="search"
          placeholder="Search facility, FAC-####, RES-####, region, URL…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <select value={reasonFilter} onChange={(e) => setReasonFilter(e.target.value)}>
          <option value="all">All pending reasons ({pendingFacilities.length})</option>
          <option value="remote_updated">Remote Updated (Sync Needed)</option>
          <option value="view_only_no_download">View-Only (Download Disabled)</option>
          <option value="auth_required_sheet">Auth Required (Google Sheets)</option>
          <option value="auth_required_folder">Auth Required (Drive Folder)</option>
          <option value="empty_public_folder">Empty Public Folder</option>
          <option value="no_url">No URL Provided</option>
          <option value="not_found">Not Found (404)</option>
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
          Download CSV
        </button>
      </div>

      <section className="card" style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column" }}>
        <h2>
          <span>
            {groupBy === "facility"
              ? `Pending Facilities (${filteredFacilities.length})`
              : `Pending Sources / Drive Links (${groupedSources.length})`}
          </span>
          <span style={{ fontWeight: 500, color: "var(--text-muted)", fontSize: 13, marginLeft: 10 }}>
            {(() => {
              const sheets = new Set(
                filteredFacilities
                  .filter((f) => f.resource.resource_kind === "spreadsheet")
                  .map((f) => f.resource.resource_code)
              ).size;
              const folders = new Set(
                filteredFacilities
                  .filter((f) =>
                    ["folder", "open_id", "file"].includes(f.resource.resource_kind || "")
                  )
                  .map((f) => f.resource.resource_code)
              ).size;
              return `${folders} folder link${folders === 1 ? "" : "s"} · ${sheets} sheet link${sheets === 1 ? "" : "s"}`;
            })()}
          </span>
        </h2>

        <div style={{ overflowY: "auto", flex: 1 }}>
          {groupBy === "facility" ? (
            <table className="mini">
              <thead>
                <tr>
                  <th>Facility</th>
                  <th style={{ textAlign: "left" }}>Region / Province</th>
                  <th style={{ textAlign: "left" }}>Pending Reason</th>
                  <th style={{ textAlign: "left" }}>Pending Source</th>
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
                              Docs ↗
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
                          <span style={{ color: "var(--text-muted)", fontSize: 11 }} title={ss.docs_text_ref}>
                            {ss.docs_text_ref.slice(0, 28)}
                            {ss.docs_text_ref.length > 28 ? "…" : ""}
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
