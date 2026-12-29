import type { EtagAnalysis } from "./types";

const SINGLE_MD5_RE = /^[a-f0-9]{32}$/i;
const MULTIPART_ETAG_RE = /^([a-f0-9]{32})-(\d+)$/i;
const LEGACY_NON_MD5_RE = /-s$/i;

export function stripEtagQuotes(etag: string): string {
  return etag.trim().replace(/^W\//i, "").replace(/^"+|"+$/g, "");
}

/**
 * Classifies Shelby ETags accurately across all 3 documented states:
 * 1. Single-part MD5 (32 hex chars) -> directly comparable against local file MD5
 * 2. Multipart (<32-hex>-<partCount>) -> MD5 of concatenated raw 16-byte part MD5s
 * 3. Legacy pre-mid-Oct 2026 (*-s) -> older non-MD5 ETag
 */
export function analyzeEtag(rawEtag: string | null | undefined): EtagAnalysis | null {
  if (!rawEtag) return null;
  const normalized = stripEtagQuotes(rawEtag).toLowerCase();
  if (!normalized) return null;

  if (LEGACY_NON_MD5_RE.test(normalized)) {
    return {
      raw: rawEtag,
      normalized,
      format: "legacy-non-md5",
      partCount: null,
      isMd5Comparable: false,
      note: "Legacy pre-mid-October 2026 Shelby ETag (not an MD5 hash). Compare by byte size or SHA-256 after download.",
    };
  }

  const multipartMatch = MULTIPART_ETAG_RE.exec(normalized);
  if (multipartMatch) {
    const partCount = Number.parseInt(multipartMatch[2], 10);
    return {
      raw: rawEtag,
      normalized,
      format: "multipart",
      partCount: Number.isFinite(partCount) ? partCount : null,
      isMd5Comparable: false,
      note: `Multipart S3 ETag (${partCount} parts). Whole-file MD5 differs; verify using the upload part size (e.g. 10 MiB / 64 MiB) or rclone check --download.`,
    };
  }

  if (SINGLE_MD5_RE.test(normalized)) {
    return {
      raw: rawEtag,
      normalized,
      format: "md5-single",
      partCount: null,
      isMd5Comparable: true,
      note: "Single-part content MD5 ETag. Directly verifiable against a local file MD5 digest.",
    };
  }

  return {
    raw: rawEtag,
    normalized,
    format: "unknown",
    partCount: null,
    isMd5Comparable: false,
    note: "Non-standard ETag format; verify using byte size or download SHA-256.",
  };
}

/**
 * Converts a 32-char hex MD5 string into its 16 raw bytes so browser or server
 * verifiers can compute S3 multipart ETags: md5(concat(partMd5Bytes)) + "-" + partCount.
 */
export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[a-f0-9]+$/.test(clean)) {
    throw new Error("Invalid hex digest");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, item) => sum + item.byteLength, 0);
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}
