export const SHELBY_DEFAULT_ENDPOINT = "https://s3.beta.shelby.xyz";
export const SHELBY_REGION = "default";

export const SHELBY_MIN_COUNTED_BYTES = 10 * 1024 * 1024; // 10 MiB
export const SHELBY_FREE_TIER_STORAGE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const SHELBY_FREE_TIER_EGRESS_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB

export const SHELBY_MAX_KEY_BYTES = 958;
export const SHELBY_MAX_METADATA_BYTES = 2048; // 2 KiB
export const SHELBY_MAX_LIST_KEYS = 1000;
export const SHELBY_MAX_PRESIGN_SECONDS = 604_800; // 7 days

export const SHELBY_MAX_PARTS = 3000;
export const SHELBY_MIN_PART_BYTES = 10 * 1024 * 1024; // 10 MiB recommended minimum
export const SHELBY_BROWSER_MAX_PART_BYTES = 64 * 1024 * 1024; // 64 MiB safe Node/Nginx cap
export const SHELBY_BROWSER_MAX_MULTIPART_BYTES =
  SHELBY_MAX_PARTS * SHELBY_BROWSER_MAX_PART_BYTES; // 187.5 GiB
export const SHELBY_SINGLE_PART_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MiB
export const SHELBY_VERCEL_MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MiB margin under Vercel 4.5 MB cap

export const SHELBY_MEDIA_CONCURRENCY_LIMIT = 3;
export const SHELBY_PREVIEW_MAX_BYTES = 262_144; // 256 KiB
export const SHELBY_IMAGE_PROXY_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB (4 MiB on Vercel)

export type RuntimeMode = "vercel" | "self-hosted";
export type KeyScope = "single-bucket" | "project" | "unknown";
export type SessionSource = "byok" | "env" | "none";
export type SessionKeyScope = "single-bucket" | "whole-project" | "unknown";
export type EtagFormat = "md5-single" | "multipart" | "legacy-non-md5" | "unknown";
export type PresignMethod = "GET" | "HEAD";
export type DoctorCheckStatus = "pass" | "warn" | "fail" | "skip";

export interface SessionStatusResponse {
  connected: boolean;
  source: SessionSource;
  bucket: string | null;
  endpoint: string;
  keyScope?: SessionKeyScope;
  canDisconnect: boolean;
}

export interface RuntimeCapabilities {
  runtimeMode: RuntimeMode;
  nodeVersion: string;
  maxSingleUploadBytes: number;
  multipartSupported: boolean;
  maxBrowserMultipartBytes: number;
  minPartBytes: number;
  maxPartBytes: number;
  maxParts: number;
  readOnly: boolean;
  authRequired: boolean;
  unprotectedProduction: boolean;
  mediaConcurrencyLimit: number;
}

export interface AuthStatusResponse {
  authRequired: boolean;
  authenticated: boolean;
  readOnly: boolean;
  unprotectedProduction: boolean;
  configured: boolean;
  runtimeMode: RuntimeMode;
}

export interface ShelbyApiErrorBody {
  code: string;
  message: string;
  status: number;
  fix?: string;
  requestId?: string;
  retryAfterSeconds?: number;
  details?: Record<string, unknown>;
}

export interface ShelbyApiError {
  error: ShelbyApiErrorBody;
}

export interface BucketInfo {
  name: string;
  creationDate: string | null;
  isDefault: boolean;
}

export interface BucketsResponse {
  defaultBucket: string;
  scope: KeyScope;
  buckets: BucketInfo[];
  requestId?: string;
}

export interface EtagAnalysis {
  raw: string;
  normalized: string;
  format: EtagFormat;
  partCount: number | null;
  isMd5Comparable: boolean;
  note: string;
}

export interface ShelbyObjectItem {
  key: string;
  name: string;
  size: number;
  countedSizeBytes: number;
  lastModified: string | null;
  etag: string | null;
  etagInfo: EtagAnalysis | null;
  isMultipart: boolean;
  partCount: number | null;
  isLegacyEtag: boolean;
  canPresign: boolean;
  storageClass: string;
  indexing?: boolean;
}

export interface ListObjectsResponse {
  bucket: string;
  prefix: string;
  delimiter: string;
  folders: string[];
  objects: ShelbyObjectItem[];
  nextContinuationToken: string | null;
  isTruncated: boolean;
  keyCount: number;
  pageActualBytes: number;
  pageEstimatedCountedBytes: number;
  requestId?: string;
}

export interface HeadObjectResponse {
  bucket: string;
  key: string;
  contentLength: number;
  countedSizeBytes: number;
  contentType: string;
  lastModified: string | null;
  etag: string | null;
  etagInfo: EtagAnalysis | null;
  metadata: Record<string, string>;
  cacheControl: string | null;
  contentDisposition: string | null;
  contentEncoding: string | null;
  contentLanguage: string | null;
  serverSideEncryption: string;
  encryptionNote: string;
  erasureCodingNote: string;
  canPresign: boolean;
  requestId?: string;
}

export interface PreviewResponse {
  bucket: string;
  key: string;
  contentType: string;
  contentLength: number;
  bytesRead: number;
  truncated: boolean;
  text: string;
  requestId?: string;
}

export interface UploadResponse {
  bucket: string;
  key: string;
  size: number;
  countedSizeBytes: number;
  contentType: string;
  etag: string | null;
  etagInfo: EtagAnalysis | null;
  md5Hex: string;
  md5Base64: string;
  lastModified: string | null;
  metadata: Record<string, string>;
  canPresign: boolean;
  requestId?: string;
}

export interface MultipartCreateResponse {
  bucket: string;
  key: string;
  uploadId: string;
  partSize: number;
  totalParts: number;
  totalSize: number;
  createOnlyPrecheckPassed: boolean;
  createOnlyNote?: string;
}

export interface MultipartPartResponse {
  partNumber: number;
  etag: string;
  md5Hex: string;
  size: number;
}

export interface MultipartCompleteResponse {
  bucket: string;
  key: string;
  size: number;
  countedSizeBytes: number;
  contentType: string;
  etag: string | null;
  etagInfo: EtagAnalysis | null;
  partCount: number;
  lastModified: string | null;
  metadata: Record<string, string>;
  canPresign: boolean;
  requestId?: string;
}

export interface MultipartAbortResponse {
  aborted: true;
  bucket: string;
  key: string;
  uploadId: string;
}

export interface DeleteFailureItem {
  key: string;
  code: string;
  message: string;
  status: number;
}

export interface DeleteObjectsResponse {
  bucket: string;
  deleted: string[];
  failed: DeleteFailureItem[];
}

export interface PresignResponse {
  url: string;
  method: PresignMethod;
  bucket: string;
  key: string;
  expiresIn: number;
  expiresAt: string;
  download: boolean;
  filename?: string;
  warnings: string[];
}

export interface FolderShareResponse {
  url: string;
  bucket: string;
  prefix: string;
  expiresIn: number;
  expiresAt: string;
  cookieName: "__Host-Shelby-Folder-Access";
  recipientNotes: string[];
}

export interface DoctorCheckItem {
  id: string;
  label: string;
  status: DoctorCheckStatus;
  summary: string;
  latencyMs?: number;
  httpStatus?: number;
  requestId?: string;
  fix?: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface DoctorReport {
  ok: boolean;
  checkedAt: string;
  endpoint: string;
  configuredBucket: string | null;
  keyScope: KeyScope;
  clockSkewSeconds: number | null;
  capabilities: RuntimeCapabilities;
  checks: DoctorCheckItem[];
}

export interface ProbeStep {
  id: string;
  label: string;
  status: "pass" | "fail" | "warn";
  latencyMs: number;
  detail: string;
  httpStatus?: number;
  requestId?: string;
}

export interface ProbeReport {
  ok: boolean;
  ranAt: string;
  bucket: string;
  probeKey: string;
  payloadBytes: number;
  cleanedUp: boolean;
  cleanupError?: string;
  steps: ProbeStep[];
  totalMs: number;
  note: string;
}

export interface SnippetContext {
  bucket: string;
  key?: string;
  prefix?: string;
  endpoint?: string;
  filename?: string;
  contentType?: string;
}

export interface SnippetBundle {
  awsCli: string;
  python: string;
  javascript: string;
  duckdb: string;
  rclone: string;
  mcp: {
    cursor: string;
    claudeCode: string;
    codex: string;
    geminiCli: string;
  };
  recommendedTab: "awsCli" | "python" | "javascript" | "duckdb" | "rclone" | "mcp";
}
