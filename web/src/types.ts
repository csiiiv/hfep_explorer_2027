export interface MoneyBreakdown {
  infra: number;
  equipment: number;
  motor_vehicle: number;
  total: number;
}

export interface BudgetLineItem {
  status: string;
  category: string;
  subcategory: string;
  nep: MoneyBreakdown;
  gab: MoneyBreakdown;
  variance: MoneyBreakdown;
  senate: MoneyBreakdown;
}

export interface MatchedFile {
  filename: string;
  relative_path: string;
  local_path: string;
  subfolder?: string;
  ext: string;
  bytes: number;
}

export interface FacilityDownload {
  downloaded: boolean;
  /** True when local mirror is behind upstream (new/changed Drive files not yet synced). */
  remote_updated?: boolean;
  missing_file_count?: number;
  reason?: string;
  match_type?: string;
  match_confidence?: number;
  needs_review?: boolean;
  matched_subfolders?: string[];
  file_count: number;
  total_bytes: number;
  zip_path?: string | null;
  files: MatchedFile[];
}

export interface SheetSupport {
  matched: boolean;
  confidence?: string | null;
  strategy?: string | null;
  sheet?: string | null;
  tab?: string | null;
  /** Google Sheets URL for the matched CHD registry workbook. */
  sheet_url?: string | null;
  sheet_facility?: string | null;
  district?: string | null;
  representative?: string | null;
  coordinates?: string | null;
  uhc_site?: string | null;
  gida?: string | null;
  myca?: string | null;
  aop_liph?: string | null;
  rdc_endorsed?: string | null;
  gad?: string | null;
  phfdp_category?: string | null;
  object_of_expenditure?: string | null;
  project_description?: string | null;
  project_type?: string | null;
  facility_type?: string | null;
  amount?: string | null;
  ranking?: string | null;
  requirements?: string | null;
  remarks?: string | null;
  requested_by_politicians?: string | null;
  proponent?: string | null;
  implementation_ready?: string | null;
  docs_url?: string | null;
  docs_text_ref?: string | null;
  docs_folder_id?: string | null;
  docs_probe?: {
    status?: string | null;
    n_items?: number | null;
    folder_name?: string | null;
    owner?: string | null;
  } | null;
  docs_local?: {
    docs_resource_code?: string | null;
    docs_folder_id?: string | null;
    downloaded?: boolean;
    file_count?: number;
    local_dir?: string | null;
  } | null;
}

export interface FacilityRecord {
  facility_code: string;
  facility: string;
  region: string;
  province: string;
  category: string;
  subcategory: string;
  budget: {
    nep_total: number;
    gab_total: number;
    variance_total: number;
    senate_total: number;
    /** Senate 2nd Reading (Annex A-3) net change over House GAB, from hfep_movements. */
    senate_2r_total?: number;
    senate_2r_status?: string | null;
    statuses: string[];
  };
  budget_line_items: BudgetLineItem[];
  resource: {
    resource_code: string;
    resource_kind: string;
    resource_id: string | null;
    canonical_url: string | null;
    access_status: string;
  };
  download: FacilityDownload;
  /** Supporting data extracted from CHD HFEP registry sheets (gviz/tq). */
  sheet_support?: SheetSupport | null;
}

export interface FacilitiesCatalog {
  generated_at: string;
  counts: {
    total_facilities: number;
    downloaded_facilities: number;
    pending_facilities: number;
    needs_review: number;
  };
  facilities: FacilityRecord[];
}

export interface ResourceSubfolder {
  subfolder: string;
  file_count: number;
  total_bytes: number;
  files: MatchedFile[];
  match?: {
    matched_facility_count: number;
    best_facility_code: string | null;
    best_facility_name: string | null;
    best_score: number;
  };
}

export interface ResourceRecord {
  resource_code: string;
  resource_kind: string;
  resource_id: string | null;
  canonical_url: string | null;
  access_status: string;
  n_facilities: number;
  is_shared: boolean;
  subfolders: ResourceSubfolder[];
}

export interface ResourcesCatalog {
  generated_at: string;
  resources: ResourceRecord[];
}

export type ValidationStatus = "verified" | "incomplete" | "needs_followup" | "mismatch";

export interface ValidationRecord {
  status: ValidationStatus | null;
  checklist: {
    site_readiness?: boolean;
    land_ownership?: boolean;
    hazard_assessment?: boolean;
    sdp_daed?: boolean;
    manpower?: boolean;
  };
  note: string;
  updated_at?: string;
  updated_by_username?: string | null;
  updated_by_name?: string | null;
}

export interface AuthUser {
  id: number;
  username: string;
  display_name: string;
  role: string;
}

export interface AuditLogEntry {
  id: number;
  timestamp: string;
  username: string;
  action: string;
  facility_code: string | null;
  before: unknown;
  after: unknown;
}
