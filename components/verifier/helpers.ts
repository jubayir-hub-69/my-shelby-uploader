import type { ShelbyApiError } from "@/lib/shelby/types";
import { computeBrowserMultipartPlan } from "@/lib/shelby/validation";

const KIB = 1024;
const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;
const TIB = 1024 * 1024 * 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes === 0) return "0 B";
  if (bytes < KIB) return `${bytes} B`;
  if (bytes < MIB) return `${(bytes / KIB).toFixed(bytes < 10 * KIB ? 2 : 1)} KiB`;
  if (bytes < GIB) return `${(bytes / MIB).toFixed(bytes < 10 * MIB ? 2 : 1)} MiB`;
  if (bytes < TIB) return `${(bytes / GIB).toFixed(2)} GiB`;
  return `${(bytes / TIB).toFixed(2)} TiB`;
}

export function formatLatencyMs(ms: number | undefined | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export interface ParsedApiError {
  code: string;
  message: string;
  status: number;
  fix?: string;
  requestId?: string;
}

export async function parseShelbyApiError(
  response: Response,
  fallbackMessage: string,
): Promise<ParsedApiError> {
  try {
    const data = (await response.json()) as Partial<ShelbyApiError>;
    if (data?.error && typeof data.error.message === "string") {
      return {
        code: data.error.code || `HTTP_${response.status}`,
        message: data.error.message,
        status: data.error.status || response.status,
        fix: data.error.fix,
        requestId: data.error.requestId,
      };
    }
  } catch {
    // Non-JSON error body; fall back to HTTP status text
  }
  return {
    code: `HTTP_${response.status}`,
    message: fallbackMessage || `Request failed with HTTP ${response.status}.`,
    status: response.status,
  };
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export interface InferredPartSize {
  partSizeBytes: number;
  partSizeMiB: number;
  reason: string;
  exactPartCountMatch: boolean;
}

const COMMON_PART_SIZES_MIB = [10, 64, 512, 8, 16, 32, 100, 128, 256, 5];

/**
 * Infers the most likely upload part size from local file size and remote ETag part count N.
 * For S3 multipart uploads with fixed part size P, N = ceil(fileSize / P), which implies:
 * (N - 1) * P < fileSize <= N * P (when N > 1).
 */
export function inferMultipartPartSize(
  fileSizeBytes: number,
  remotePartCount: number | null,
): InferredPartSize {
  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) {
    return {
      partSizeBytes: 10 * MIB,
      partSizeMiB: 10,
      reason: "Default Shelby 10 MiB part size",
      exactPartCountMatch: false,
    };
  }

  if (!remotePartCount || remotePartCount < 1) {
    const plan = computeBrowserMultipartPlan(fileSizeBytes);
    const bytes = plan.ok ? plan.partSize : 10 * MIB;
    const mib = Math.round(bytes / MIB);
    return {
      partSizeBytes: bytes,
      partSizeMiB: mib,
      reason: `Shelby Studio browser plan (${mib} MiB)`,
      exactPartCountMatch: false,
    };
  }

  if (remotePartCount === 1) {
    const mib = Math.max(10, Math.ceil(fileSizeBytes / MIB));
    return {
      partSizeBytes: mib * MIB,
      partSizeMiB: mib,
      reason: "Single-part multipart upload (N = 1)",
      exactPartCountMatch: true,
    };
  }

  // 1. Check Shelby Studio's own browser multipart plan first
  const studioPlan = computeBrowserMultipartPlan(fileSizeBytes);
  if (studioPlan.ok && studioPlan.totalParts === remotePartCount) {
    const mib = Math.round(studioPlan.partSize / MIB);
    return {
      partSizeBytes: studioPlan.partSize,
      partSizeMiB: mib,
      reason: `Matches Shelby Studio multipart plan (${mib} MiB × ${remotePartCount} parts)`,
      exactPartCountMatch: true,
    };
  }

  // 2. Check common Shelby / S3 CLI / rclone part sizes in priority order
  for (const mib of COMMON_PART_SIZES_MIB) {
    const candidateBytes = mib * MIB;
    if (Math.ceil(fileSizeBytes / candidateBytes) === remotePartCount) {
      return {
        partSizeBytes: candidateBytes,
        partSizeMiB: mib,
        reason: `Standard ${mib} MiB part size matches ${remotePartCount} parts`,
        exactPartCountMatch: true,
      };
    }
  }

  // 3. Find smallest MiB-aligned part size satisfying ceil(fileSize / P) === N
  const minMiB = Math.max(1, Math.ceil(fileSizeBytes / remotePartCount / MIB));
  const maxMiB = Math.floor((fileSizeBytes - 1) / (remotePartCount - 1) / MIB);
  if (minMiB <= maxMiB) {
    for (let mib = minMiB; mib <= maxMiB; mib += 1) {
      if (Math.ceil(fileSizeBytes / (mib * MIB)) === remotePartCount) {
        return {
          partSizeBytes: mib * MIB,
          partSizeMiB: mib,
          reason: `Inferred ${mib} MiB part size from file size & ${remotePartCount} parts`,
          exactPartCountMatch: true,
        };
      }
    }
  }

  // 4. Fallback to exact ceiling bytes if non-MiB aligned
  const rawPartBytes = Math.ceil(fileSizeBytes / remotePartCount);
  const approxMiB = Math.max(1, Math.round(rawPartBytes / MIB));
  return {
    partSizeBytes: rawPartBytes,
    partSizeMiB: approxMiB,
    reason: `Estimated from file size / ${remotePartCount} parts (may not match if file sizes differ)`,
    exactPartCountMatch: Math.ceil(fileSizeBytes / rawPartBytes) === remotePartCount,
  };
}
