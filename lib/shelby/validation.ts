import {
  SHELBY_BROWSER_MAX_MULTIPART_BYTES,
  SHELBY_BROWSER_MAX_PART_BYTES,
  SHELBY_MAX_KEY_BYTES,
  SHELBY_MAX_LIST_KEYS,
  SHELBY_MAX_METADATA_BYTES,
  SHELBY_MAX_PARTS,
  SHELBY_MAX_PRESIGN_SECONDS,
  SHELBY_MIN_COUNTED_BYTES,
  SHELBY_MIN_PART_BYTES,
} from "./types";

const textEncoder = new TextEncoder();
const MIB = 1024 * 1024;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const METADATA_KEY_RE = /^[a-z0-9][a-z0-9_-]*$/;
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]*$/;
const BUCKET_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,126}[a-zA-Z0-9]$/;

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function hasDotPathSegment(key: string): boolean {
  return key.split("/").some((segment) => segment === "." || segment === "..");
}

export function hasControlChars(value: string): boolean {
  return CONTROL_CHARS_RE.test(value);
}

export function canPresignKey(key: string): boolean {
  if (!key || hasControlChars(key)) return false;
  if (utf8ByteLength(key) > SHELBY_MAX_KEY_BYTES) return false;
  return !hasDotPathSegment(key);
}

export function normalizePrefix(raw: string): string {
  const trimmed = raw.trim().replace(/^\/+/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

export function isValidBucketName(name: string): boolean {
  return BUCKET_NAME_RE.test(name);
}

export type KeyValidationResult =
  | { ok: true; key: string; bytes: number }
  | { ok: false; code: string; error: string };

/**
 * Validates an object key for new uploads on Shelby:
 * - Non-empty (leading slashes stripped)
 * - <= 958 UTF-8 bytes (Shelby returns 500 InternalError on 959..1024-byte keys)
 * - No control characters
 * - Hard-rejects "." and ".." path segments (Shelby cannot presign dot-segment keys)
 */
export function validateUploadKey(rawKey: string): KeyValidationResult {
  const normalized = rawKey.replace(/^\/+/, "").trim();
  if (!normalized) {
    return {
      ok: false,
      code: "INVALID_KEY",
      error: "Object key must not be empty.",
    };
  }
  if (hasControlChars(normalized)) {
    return {
      ok: false,
      code: "INVALID_KEY",
      error: "Object key must not contain control characters or newlines.",
    };
  }
  if (hasDotPathSegment(normalized)) {
    return {
      ok: false,
      code: "DOT_SEGMENT_FORBIDDEN",
      error:
        "Object keys containing '.' or '..' path segments are rejected because Shelby cannot presign them.",
    };
  }
  const bytes = utf8ByteLength(normalized);
  if (bytes > SHELBY_MAX_KEY_BYTES) {
    return {
      ok: false,
      code: "KEY_TOO_LONG",
      error: `Object key is ${bytes} UTF-8 bytes; Shelby allows at most ${SHELBY_MAX_KEY_BYTES} bytes.`,
    };
  }
  return { ok: true, key: normalized, bytes };
}

/**
 * Validates an existing bucket key for read/head/delete operations.
 * Allows pre-existing dot-segment keys to still be inspected or deleted.
 */
export function validateExistingKey(rawKey: string): KeyValidationResult {
  const key = rawKey.replace(/^\/+/, "");
  if (!key) {
    return { ok: false, code: "INVALID_KEY", error: "Object key is required." };
  }
  if (hasControlChars(key)) {
    return {
      ok: false,
      code: "INVALID_KEY",
      error: "Object key must not contain control characters.",
    };
  }
  const bytes = utf8ByteLength(key);
  if (bytes > 1024) {
    return {
      ok: false,
      code: "KEY_TOO_LONG",
      error: "Object key exceeds maximum S3 key length.",
    };
  }
  return { ok: true, key, bytes };
}

export function validateFolderSharePrefix(rawPrefix: string): KeyValidationResult {
  const prefix = normalizePrefix(rawPrefix);
  if (!prefix) {
    return {
      ok: false,
      code: "EMPTY_FOLDER_PREFIX",
      error:
        "Folder shares require a non-empty prefix (whole-bucket shares are not supported by Shelby).",
    };
  }
  if (hasControlChars(prefix)) {
    return {
      ok: false,
      code: "INVALID_PREFIX",
      error: "Folder prefix must not contain control characters.",
    };
  }
  if (hasDotPathSegment(prefix)) {
    return {
      ok: false,
      code: "DOT_SEGMENT_FORBIDDEN",
      error: "Folder prefix must not contain '.' or '..' path segments.",
    };
  }
  const bytes = utf8ByteLength(prefix);
  if (bytes > SHELBY_MAX_KEY_BYTES) {
    return {
      ok: false,
      code: "PREFIX_TOO_LONG",
      error: `Folder prefix exceeds Shelby's ${SHELBY_MAX_KEY_BYTES}-byte limit.`,
    };
  }
  return { ok: true, key: prefix, bytes };
}

export type MetadataValidationResult =
  | { ok: true; normalized: Record<string, string>; totalBytes: number }
  | { ok: false; code: string; error: string; totalBytes: number };

/**
 * Validates x-amz-meta-* user metadata against Shelby's 2 KiB total limit
 * and safe ASCII HTTP header rules.
 */
export function validateUserMetadata(
  input: Record<string, string> | undefined | null,
): MetadataValidationResult {
  if (!input) {
    return { ok: true, normalized: {}, totalBytes: 0 };
  }

  const normalized: Record<string, string> = {};
  let totalBytes = 0;

  for (const [rawKey, rawVal] of Object.entries(input)) {
    const key = rawKey
      .trim()
      .toLowerCase()
      .replace(/^x-amz-meta-/, "");
    const value = rawVal.trim();

    if (!key && !value) continue;

    if (!key || !METADATA_KEY_RE.test(key)) {
      return {
        ok: false,
        code: "INVALID_METADATA_KEY",
        error: `Metadata key "${rawKey}" must use lowercase letters, digits, hyphens, or underscores.`,
        totalBytes,
      };
    }

    if (!PRINTABLE_ASCII_RE.test(value)) {
      return {
        ok: false,
        code: "INVALID_METADATA_VALUE",
        error: `Metadata value for "${key}" must contain printable ASCII characters only (no newlines).`,
        totalBytes,
      };
    }

    totalBytes += utf8ByteLength(key) + utf8ByteLength(value);
    normalized[key] = value;
  }

  if (totalBytes > SHELBY_MAX_METADATA_BYTES) {
    return {
      ok: false,
      code: "METADATA_TOO_LARGE",
      error: `User metadata is ${totalBytes} bytes; Shelby allows at most ${SHELBY_MAX_METADATA_BYTES} bytes (2 KiB).`,
      totalBytes,
    };
  }

  return { ok: true, normalized, totalBytes };
}

export function clampMaxKeys(raw: number | undefined | null, fallback = 200): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return Math.min(fallback, SHELBY_MAX_LIST_KEYS);
  }
  const int = Math.floor(raw);
  if (int < 1) return 1;
  if (int > SHELBY_MAX_LIST_KEYS) return SHELBY_MAX_LIST_KEYS;
  return int;
}

export function validatePresignExpiry(expiresIn: number): { ok: true; seconds: number } | { ok: false; error: string } {
  if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > SHELBY_MAX_PRESIGN_SECONDS) {
    return {
      ok: false,
      error: `Expiry must be a whole number of seconds between 1 and ${SHELBY_MAX_PRESIGN_SECONDS} (7 days).`,
    };
  }
  return { ok: true, seconds: expiresIn };
}

export type MultipartPlanResult =
  | { ok: true; partSize: number; totalParts: number }
  | { ok: false; code: string; error: string };

/**
 * Computes a Shelby-safe browser multipart upload plan:
 * - Each part >= 10 MiB (prevents Free-tier 10 MiB minimum amplification)
 * - Each part <= 64 MiB (safe within Node.js RAM and Nginx 128m client_max_body_size)
 * - Total parts <= 3,000 (Shelby's hard part limit -> 187.5 GiB browser ceiling)
 */
export function computeBrowserMultipartPlan(totalSize: number): MultipartPlanResult {
  if (!Number.isFinite(totalSize) || totalSize <= 0) {
    return {
      ok: false,
      code: "INVALID_FILE_SIZE",
      error: "File size must be a positive integer.",
    };
  }
  if (totalSize > SHELBY_BROWSER_MAX_MULTIPART_BYTES) {
    return {
      ok: false,
      code: "EXCEEDS_BROWSER_MULTIPART_CAP",
      error:
        "Files larger than 187.5 GiB exceed the 64 MiB × 3,000-part browser upload ceiling. Use the pre-filled AWS CLI or rclone command with 512 MiB parts.",
    };
  }

  const minPartForLimit = Math.ceil(totalSize / SHELBY_MAX_PARTS);
  const alignedMiB = Math.ceil(minPartForLimit / MIB) * MIB;
  const partSize = Math.min(
    SHELBY_BROWSER_MAX_PART_BYTES,
    Math.max(SHELBY_MIN_PART_BYTES, alignedMiB),
  );
  const totalParts = Math.ceil(totalSize / partSize);

  if (totalParts > SHELBY_MAX_PARTS) {
    return {
      ok: false,
      code: "TOO_MANY_PARTS",
      error: `Upload requires ${totalParts} parts, exceeding Shelby's ${SHELBY_MAX_PARTS}-part limit.`,
    };
  }

  return { ok: true, partSize, totalParts };
}

/**
 * Estimates Shelby Free-tier counted storage for an object.
 * Every object (and every multipart part) counts as at least 10 MiB.
 */
export function computeCountedStorageBytes(size: number, partCount?: number | null): number {
  const safeSize = Math.max(0, size);
  if (partCount && partCount > 1) {
    return Math.max(safeSize, partCount * SHELBY_MIN_COUNTED_BYTES);
  }
  return Math.max(safeSize, SHELBY_MIN_COUNTED_BYTES);
}

/**
 * RFC 5987 Content-Disposition header matching Shelby's recipes/share-files/server.ts.
 */
export function buildAttachmentDisposition(filename: string): string {
  const cleanName = filename.split("/").pop() || "download";
  const fallback = cleanName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(cleanName)}`;
}

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "mdx",
  "json",
  "jsonl",
  "ndjson",
  "csv",
  "tsv",
  "yaml",
  "yml",
  "toml",
  "xml",
  "log",
  "sql",
  "py",
  "ts",
  "tsx",
  "js",
  "jsx",
  "css",
  "html",
  "sh",
  "env",
  "ini",
  "cfg",
]);

export function isTextPreviewable(key: string, contentType?: string | null): boolean {
  const ct = (contentType ?? "").toLowerCase();
  if (
    ct.startsWith("text/") ||
    ct.includes("json") ||
    ct.includes("xml") ||
    ct.includes("yaml") ||
    ct.includes("csv") ||
    ct.includes("javascript") ||
    ct.includes("typescript")
  ) {
    return true;
  }
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return TEXT_EXTENSIONS.has(ext);
}

export function isImageContentType(contentType?: string | null): boolean {
  const ct = (contentType ?? "").toLowerCase();
  return (
    ct === "image/png" ||
    ct === "image/jpeg" ||
    ct === "image/webp" ||
    ct === "image/gif" ||
    ct === "image/avif"
  );
}
