import { createMD5 } from "hash-wasm";

import type {
  MultipartCompleteResponse,
  MultipartCreateResponse,
  MultipartPartResponse,
  RuntimeCapabilities,
  ShelbyApiError,
  ShelbyObjectItem,
  UploadResponse,
} from "@/lib/shelby/types";
import { computeCountedStorageBytes } from "@/lib/shelby/validation";

const HASH_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB constant-RAM incremental MD5 chunks
const MULTIPART_CONCURRENCY = 2;
const MAX_TRANSIENT_RETRIES = 2; // up to 3 total attempts

export interface ActiveMultipartSession {
  bucket: string;
  key: string;
  uploadId: string;
}

export type UploadPhase =
  | "hashing"
  | "initializing"
  | "uploading"
  | "completing";

export interface UploadProgressEvent {
  phase: UploadPhase;
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  hashedBytes?: number;
  completedParts?: number;
  totalParts?: number;
  partSize?: number;
  speedBytesPerSec?: number;
}

export interface UploadResult {
  mode: "single" | "multipart";
  item: ShelbyObjectItem;
  md5Hex?: string;
  createOnlyNote?: string;
  requestId?: string;
}

export interface UploadFileParams {
  file: File;
  bucket: string;
  key: string;
  metadata?: Record<string, string>;
  createOnly?: boolean;
  capabilities: RuntimeCapabilities;
  signal?: AbortSignal;
  onProgress?: (progress: UploadProgressEvent) => void;
}

export class ShelbyUploadError extends Error {
  readonly code: string;
  readonly status: number;
  readonly fix?: string;
  readonly requestId?: string;
  readonly retryAfterSeconds?: number;
  readonly aborted: boolean;
  cleanupAttempted: boolean;
  cleanupSucceeded: boolean;

  constructor(params: {
    code: string;
    message: string;
    status: number;
    fix?: string;
    requestId?: string;
    retryAfterSeconds?: number;
    aborted?: boolean;
    cleanupAttempted?: boolean;
    cleanupSucceeded?: boolean;
  }) {
    super(params.message);
    this.name = "ShelbyUploadError";
    this.code = params.code;
    this.status = params.status;
    this.fix = params.fix;
    this.requestId = params.requestId;
    this.retryAfterSeconds = params.retryAfterSeconds;
    this.aborted = params.aborted ?? false;
    this.cleanupAttempted = params.cleanupAttempted ?? false;
    this.cleanupSucceeded = params.cleanupSucceeded ?? false;
  }
}

export function createAbortedError(
  message = "Upload canceled by user.",
): ShelbyUploadError {
  return new ShelbyUploadError({
    code: "UPLOAD_ABORTED",
    message,
    status: 0,
    aborted: true,
  });
}

// ---------------------------------------------------------------------------
// Active multipart session registry & pagehide/beforeunload beacon cleanup
// ---------------------------------------------------------------------------

const activeMultipartSessions = new Map<string, ActiveMultipartSession>();
const beaconedUploadIds = new Set<string>();
let unloadListenersAttached = false;

function flushActiveMultipartBeacons(): void {
  if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") {
    return;
  }
  for (const [uploadId, session] of activeMultipartSessions.entries()) {
    if (beaconedUploadIds.has(uploadId)) continue;
    beaconedUploadIds.add(uploadId);
    try {
      const payload = new Blob([JSON.stringify(session)], {
        type: "application/json",
      });
      navigator.sendBeacon("/api/shelby/multipart/abort", payload);
    } catch {
      // Best-effort cleanup during tab unload
    }
  }
}

function ensureUnloadListeners(): void {
  if (unloadListenersAttached || typeof window === "undefined") return;
  unloadListenersAttached = true;
  window.addEventListener("pagehide", flushActiveMultipartBeacons);
  window.addEventListener("beforeunload", flushActiveMultipartBeacons);
}

function registerActiveMultipartSession(session: ActiveMultipartSession): void {
  ensureUnloadListeners();
  beaconedUploadIds.delete(session.uploadId);
  activeMultipartSessions.set(session.uploadId, session);
}

function unregisterActiveMultipartSession(uploadId: string): void {
  activeMultipartSessions.delete(uploadId);
  beaconedUploadIds.delete(uploadId);
}

export async function abortMultipartUpload(
  session: ActiveMultipartSession,
): Promise<boolean> {
  unregisterActiveMultipartSession(session.uploadId);
  try {
    const res = await fetch("/api/shelby/multipart/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(session),
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Encoding, hashing & formatting helpers
// ---------------------------------------------------------------------------

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function uint8ArrayToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Encodes a UTF-8 JSON object as RFC 4648 base64url (no padding), matching
 * Buffer.from(raw, "base64url").toString("utf8") in /api/shelby/upload.
 */
export function encodeBase64UrlUtf8(metadata: Record<string, string>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(metadata));
  return uint8ArrayToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Computes MD5 incrementally using hash-wasm in 4 MiB slices (constant RAM).
 */
export async function computeBlobMd5(
  blob: Blob,
  options?: {
    signal?: AbortSignal;
    onProgress?: (hashedBytes: number, totalBytes: number) => void;
  },
): Promise<{ base64: string; hex: string; bytes: Uint8Array }> {
  const hasher = await createMD5();
  hasher.init();

  const total = blob.size;
  if (total === 0) {
    if (options?.signal?.aborted) {
      throw createAbortedError();
    }
    options?.onProgress?.(0, 0);
    const bytes = hasher.digest("binary");
    return {
      bytes,
      base64: uint8ArrayToBase64(bytes),
      hex: uint8ArrayToHex(bytes),
    };
  }

  let offset = 0;
  while (offset < total) {
    if (options?.signal?.aborted) {
      throw createAbortedError();
    }
    const end = Math.min(offset + HASH_CHUNK_BYTES, total);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    if (options?.signal?.aborted) {
      throw createAbortedError();
    }
    hasher.update(new Uint8Array(buffer));
    offset = end;
    options?.onProgress?.(offset, total);
  }

  const bytes = hasher.digest("binary");
  return {
    bytes,
    base64: uint8ArrayToBase64(bytes),
    hex: uint8ArrayToHex(bytes),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes === 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const decimals = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  return `${formatBytes(bytesPerSec)}/s`;
}

// ---------------------------------------------------------------------------
// HTTP & XHR transport helpers
// ---------------------------------------------------------------------------

function parseApiErrorPayload(
  status: number,
  rawText: string,
  fallbackMessage: string,
): ShelbyUploadError {
  try {
    const parsed = JSON.parse(rawText) as Partial<ShelbyApiError>;
    if (parsed.error && typeof parsed.error === "object") {
      return new ShelbyUploadError({
        code: parsed.error.code || `HTTP_${status}`,
        message: parsed.error.message || fallbackMessage,
        status: parsed.error.status || status,
        fix: parsed.error.fix,
        requestId: parsed.error.requestId,
        retryAfterSeconds: parsed.error.retryAfterSeconds,
      });
    }
  } catch {
    // Non-JSON error response (e.g. reverse proxy 413/502)
  }

  if (status === 413) {
    return new ShelbyUploadError({
      code: "PAYLOAD_TOO_LARGE",
      message:
        "Request payload was rejected with HTTP 413 (platform or proxy request body limit).",
      status: 413,
      fix: "If running behind Nginx, ensure client_max_body_size is at least 128m; on Vercel, files over 4 MiB require the AWS CLI / rclone snippet.",
    });
  }

  return new ShelbyUploadError({
    code: status === 0 ? "NETWORK_ERROR" : `HTTP_${status}`,
    message: rawText.trim().slice(0, 240) || fallbackMessage,
    status,
  });
}

function isRetryableError(err: ShelbyUploadError): boolean {
  if (err.aborted) return false;
  return (
    err.status === 503 ||
    err.status === 502 ||
    err.status === 504 ||
    err.status === 0 ||
    err.code === "CONCURRENT_DOWNLOAD_LIMIT" ||
    err.code === "READ_AFTER_WRITE_RETRY" ||
    err.code === "NETWORK_ERROR"
  );
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortedError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function xhrBinaryRequest<T>(params: {
  method: "POST" | "PUT";
  url: string;
  headers: Record<string, string>;
  body: Blob;
  signal?: AbortSignal;
  onUploadProgress?: (loaded: number, total: number) => void;
}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (params.signal?.aborted) {
      reject(createAbortedError());
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open(params.method, params.url, true);

    for (const [headerName, headerValue] of Object.entries(params.headers)) {
      xhr.setRequestHeader(headerName, headerValue);
    }

    const cleanup = () => {
      params.signal?.removeEventListener("abort", handleAbort);
    };

    const handleAbort = () => {
      xhr.abort();
    };

    params.signal?.addEventListener("abort", handleAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable ? event.total : params.body.size;
      params.onUploadProgress?.(Math.min(event.loaded, total), total);
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as T);
        } catch {
          reject(
            new ShelbyUploadError({
              code: "INVALID_RESPONSE",
              message: "Upload server returned a non-JSON success response.",
              status: xhr.status,
            }),
          );
        }
        return;
      }

      const retryAfterHeader = xhr.getResponseHeader("Retry-After");
      const parsedError = parseApiErrorPayload(
        xhr.status,
        xhr.responseText,
        `Upload request failed with HTTP ${xhr.status}.`,
      );
      if (retryAfterHeader && parsedError.retryAfterSeconds === undefined) {
        const secs = Number.parseInt(retryAfterHeader, 10);
        if (Number.isFinite(secs) && secs > 0) {
          reject(
            new ShelbyUploadError({
              code: parsedError.code,
              message: parsedError.message,
              status: parsedError.status,
              fix: parsedError.fix,
              requestId: parsedError.requestId,
              retryAfterSeconds: secs,
            }),
          );
          return;
        }
      }
      reject(parsedError);
    };

    xhr.onerror = () => {
      cleanup();
      reject(
        new ShelbyUploadError({
          code: "NETWORK_ERROR",
          message: "Network error interrupted the upload.",
          status: 0,
          fix: "Check your connection and retry.",
        }),
      );
    };

    xhr.onabort = () => {
      cleanup();
      reject(createAbortedError());
    };

    xhr.send(params.body);
  });
}

async function fetchJsonChecked<T>(
  url: string,
  init: RequestInit,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw createAbortedError();
    }
    throw new ShelbyUploadError({
      code: "NETWORK_ERROR",
      message: "Network error while contacting Shelby Studio API.",
      status: 0,
      fix: "Check your network connection and retry.",
    });
  }

  const text = await response.text();
  if (!response.ok) {
    throw parseApiErrorPayload(
      response.status,
      text,
      `API request failed with HTTP ${response.status}.`,
    );
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ShelbyUploadError({
      code: "INVALID_RESPONSE",
      message: "Shelby Studio API returned malformed JSON.",
      status: response.status,
    });
  }
}

// ---------------------------------------------------------------------------
// Single-part & Multipart orchestration
// ---------------------------------------------------------------------------

function buildObjectItemFromSingle(res: UploadResponse): ShelbyObjectItem {
  return {
    key: res.key,
    name: res.key.split("/").pop() || res.key,
    size: res.size,
    countedSizeBytes: res.countedSizeBytes,
    lastModified: res.lastModified,
    etag: res.etag,
    etagInfo: res.etagInfo,
    isMultipart: res.etagInfo?.format === "multipart",
    partCount: res.etagInfo?.partCount ?? null,
    isLegacyEtag: res.etagInfo?.format === "legacy-non-md5",
    canPresign: res.canPresign,
    storageClass: "STANDARD",
    indexing: true,
  };
}

function buildObjectItemFromMultipart(
  res: MultipartCompleteResponse,
  fallbackSize: number,
): ShelbyObjectItem {
  const effectiveSize = res.size > 0 ? res.size : fallbackSize;
  const effectiveCounted =
    res.size > 0
      ? res.countedSizeBytes
      : computeCountedStorageBytes(effectiveSize, res.partCount);

  return {
    key: res.key,
    name: res.key.split("/").pop() || res.key,
    size: effectiveSize,
    countedSizeBytes: effectiveCounted,
    lastModified: res.lastModified,
    etag: res.etag,
    etagInfo: res.etagInfo,
    isMultipart: true,
    partCount: res.partCount,
    isLegacyEtag: res.etagInfo?.format === "legacy-non-md5",
    canPresign: res.canPresign,
    storageClass: "STANDARD",
    indexing: true,
  };
}

async function uploadSinglePart(params: UploadFileParams): Promise<UploadResult> {
  const { file, bucket, key, metadata, createOnly, signal, onProgress } = params;
  const contentType = file.type || "application/octet-stream";

  onProgress?.({
    phase: "hashing",
    loadedBytes: 0,
    totalBytes: file.size,
    percent: 0,
    hashedBytes: 0,
  });

  const md5 = await computeBlobMd5(file, {
    signal,
    onProgress: (hashedBytes, totalBytes) => {
      onProgress?.({
        phase: "hashing",
        loadedBytes: 0,
        totalBytes,
        percent:
          totalBytes > 0 ? Math.min(100, Math.round((hashedBytes / totalBytes) * 100)) : 100,
        hashedBytes,
      });
    },
  });

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "X-Shelby-Key": encodeURIComponent(key),
    "X-Shelby-Bucket": bucket,
    "X-Shelby-Content-Type": contentType,
    "X-Shelby-Content-Md5": md5.base64,
  };

  if (createOnly) {
    headers["X-Shelby-If-None-Match"] = "*";
  }

  if (metadata && Object.keys(metadata).length > 0) {
    headers["X-Shelby-Metadata"] = encodeBase64UrlUtf8(metadata);
  }

  let attempt = 0;
  for (;;) {
    const startedAt = performance.now();
    onProgress?.({
      phase: "uploading",
      loadedBytes: 0,
      totalBytes: file.size,
      percent: 0,
    });

    try {
      const response = await xhrBinaryRequest<UploadResponse>({
        method: "POST",
        url: "/api/shelby/upload",
        headers,
        body: file,
        signal,
        onUploadProgress: (loaded, total) => {
          const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
          const rawPct = total > 0 ? Math.round((loaded / total) * 100) : 99;
          onProgress?.({
            phase: "uploading",
            loadedBytes: loaded,
            totalBytes: total,
            percent: Math.min(99, rawPct),
            speedBytesPerSec: loaded / elapsedSec,
          });
        },
      });

      onProgress?.({
        phase: "uploading",
        loadedBytes: file.size,
        totalBytes: file.size,
        percent: 100,
      });

      return {
        mode: "single",
        item: buildObjectItemFromSingle(response),
        md5Hex: response.md5Hex || md5.hex,
        requestId: response.requestId,
      };
    } catch (err) {
      const uploadErr =
        err instanceof ShelbyUploadError
          ? err
          : new ShelbyUploadError({
              code: "UPLOAD_FAILED",
              message: err instanceof Error ? err.message : "Single-part upload failed.",
              status: 0,
            });

      if (!isRetryableError(uploadErr) || attempt >= MAX_TRANSIENT_RETRIES) {
        throw uploadErr;
      }

      attempt += 1;
      const delayMs =
        uploadErr.retryAfterSeconds !== undefined
          ? uploadErr.retryAfterSeconds * 1000
          : 1000 * attempt;
      await sleepAbortable(delayMs, signal);
    }
  }
}

async function uploadMultipart(params: UploadFileParams): Promise<UploadResult> {
  const { file, bucket, key, metadata, createOnly, signal, onProgress } = params;
  const contentType = file.type || "application/octet-stream";

  if (signal?.aborted) {
    throw createAbortedError();
  }

  onProgress?.({
    phase: "initializing",
    loadedBytes: 0,
    totalBytes: file.size,
    percent: 0,
  });

  const createRes = await fetchJsonChecked<MultipartCreateResponse>(
    "/api/shelby/multipart/create",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bucket,
        key,
        contentType,
        totalSize: file.size,
        metadata: metadata && Object.keys(metadata).length > 0 ? metadata : undefined,
        ifNoneMatch: Boolean(createOnly),
      }),
      signal,
    },
  );

  const session: ActiveMultipartSession = {
    bucket: createRes.bucket,
    key: createRes.key,
    uploadId: createRes.uploadId,
  };
  registerActiveMultipartSession(session);

  const internalAbort = new AbortController();
  const forwardExternalAbort = () => {
    internalAbort.abort();
  };
  if (signal?.aborted) {
    internalAbort.abort();
  } else {
    signal?.addEventListener("abort", forwardExternalAbort, { once: true });
  }

  const completedParts: Array<{ partNumber: number; etag: string }> = [];
  const inFlightLoaded = new Map<number, number>();
  let completedBytes = 0;
  let completedPartCount = 0;
  const startedAt = performance.now();

  const emitProgress = () => {
    let activeBytes = 0;
    for (const value of inFlightLoaded.values()) {
      activeBytes += value;
    }
    const loadedBytes = Math.min(file.size, completedBytes + activeBytes);
    const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
    onProgress?.({
      phase: "uploading",
      loadedBytes,
      totalBytes: file.size,
      percent:
        file.size > 0
          ? Math.min(99, Math.round((loadedBytes / file.size) * 100))
          : 100,
      completedParts: completedPartCount,
      totalParts: createRes.totalParts,
      partSize: createRes.partSize,
      speedBytesPerSec: loadedBytes / elapsedSec,
    });
  };

  try {
    emitProgress();

    let nextPart = 1;
    let firstFailure: ShelbyUploadError | null = null;

    const uploadOnePartWithRetry = async (partNumber: number): Promise<void> => {
      const start = (partNumber - 1) * createRes.partSize;
      const end = Math.min(start + createRes.partSize, file.size);
      const chunk = file.slice(start, end);

      const partMd5 = await computeBlobMd5(chunk, {
        signal: internalAbort.signal,
      });

      let attempt = 0;
      for (;;) {
        if (internalAbort.signal.aborted) {
          throw createAbortedError();
        }
        inFlightLoaded.set(partNumber, 0);
        emitProgress();

        try {
          const partRes = await xhrBinaryRequest<MultipartPartResponse>({
            method: "PUT",
            url: "/api/shelby/multipart/part",
            headers: {
              "Content-Type": "application/octet-stream",
              "X-Shelby-Key": encodeURIComponent(createRes.key),
              "X-Shelby-Bucket": createRes.bucket,
              "X-Shelby-Upload-Id": createRes.uploadId,
              "X-Shelby-Part-Number": String(partNumber),
              "X-Shelby-Content-Md5": partMd5.base64,
            },
            body: chunk,
            signal: internalAbort.signal,
            onUploadProgress: (loaded) => {
              inFlightLoaded.set(partNumber, Math.min(loaded, chunk.size));
              emitProgress();
            },
          });

          inFlightLoaded.delete(partNumber);
          completedBytes += chunk.size;
          completedPartCount += 1;
          completedParts.push({
            partNumber: partRes.partNumber,
            etag: partRes.etag,
          });
          emitProgress();
          return;
        } catch (err) {
          inFlightLoaded.delete(partNumber);
          emitProgress();

          const uploadErr =
            err instanceof ShelbyUploadError
              ? err
              : new ShelbyUploadError({
                  code: "PART_UPLOAD_FAILED",
                  message:
                    err instanceof Error
                      ? err.message
                      : `Part ${partNumber} upload failed.`,
                  status: 0,
                });

          if (
            internalAbort.signal.aborted ||
            !isRetryableError(uploadErr) ||
            attempt >= MAX_TRANSIENT_RETRIES
          ) {
            throw uploadErr;
          }

          attempt += 1;
          const delayMs =
            uploadErr.retryAfterSeconds !== undefined
              ? uploadErr.retryAfterSeconds * 1000
              : 1000 * attempt;
          await sleepAbortable(delayMs, internalAbort.signal);
        }
      }
    };

    const workerCount = Math.min(MULTIPART_CONCURRENCY, createRes.totalParts);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!internalAbort.signal.aborted) {
        const partNumber = nextPart;
        if (partNumber > createRes.totalParts) return;
        nextPart += 1;

        try {
          await uploadOnePartWithRetry(partNumber);
        } catch (err) {
          const uploadErr =
            err instanceof ShelbyUploadError
              ? err
              : new ShelbyUploadError({
                  code: "PART_UPLOAD_FAILED",
                  message:
                    err instanceof Error
                      ? err.message
                      : `Part ${partNumber} upload failed.`,
                  status: 0,
                });
          if (!firstFailure) {
            firstFailure = uploadErr;
          }
          internalAbort.abort();
          return;
        }
      }
    });

    await Promise.all(workers);

    if (firstFailure) {
      throw firstFailure;
    }
    if (signal?.aborted || internalAbort.signal.aborted) {
      throw createAbortedError();
    }

    onProgress?.({
      phase: "completing",
      loadedBytes: file.size,
      totalBytes: file.size,
      percent: 99,
      completedParts: createRes.totalParts,
      totalParts: createRes.totalParts,
      partSize: createRes.partSize,
    });

    const completeRes = await fetchJsonChecked<MultipartCompleteResponse>(
      "/api/shelby/multipart/complete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bucket: createRes.bucket,
          key: createRes.key,
          uploadId: createRes.uploadId,
          parts: completedParts.sort((a, b) => a.partNumber - b.partNumber),
        }),
        signal,
      },
    );

    unregisterActiveMultipartSession(createRes.uploadId);

    onProgress?.({
      phase: "completing",
      loadedBytes: file.size,
      totalBytes: file.size,
      percent: 100,
      completedParts: createRes.totalParts,
      totalParts: createRes.totalParts,
      partSize: createRes.partSize,
    });

    return {
      mode: "multipart",
      item: buildObjectItemFromMultipart(completeRes, file.size),
      createOnlyNote: createRes.createOnlyNote,
      requestId: completeRes.requestId,
    };
  } catch (err) {
    internalAbort.abort();
    const cleaned = await abortMultipartUpload(session);
    const uploadErr =
      err instanceof ShelbyUploadError
        ? err
        : new ShelbyUploadError({
            code: "MULTIPART_UPLOAD_FAILED",
            message:
              err instanceof Error ? err.message : "Multipart upload failed.",
            status: 0,
          });
    uploadErr.cleanupAttempted = true;
    uploadErr.cleanupSucceeded = cleaned;
    throw uploadErr;
  } finally {
    signal?.removeEventListener("abort", forwardExternalAbort);
  }
}

/**
 * Primary browser upload entrypoint:
 * - Single-part (<= maxSingleUploadBytes): incremental WASM MD5 + XHR POST /api/shelby/upload
 * - Multipart (self-hosted, > maxSingleUploadBytes && <= maxBrowserMultipartBytes):
 *   create -> 2-way concurrent PUT part w/ Content-MD5 & retry -> complete,
 *   guaranteed abort on error/cancel + pagehide/beforeunload sendBeacon cleanup.
 */
export async function uploadFileToShelby(
  params: UploadFileParams,
): Promise<UploadResult> {
  const { file, capabilities } = params;

  if (file.size <= capabilities.maxSingleUploadBytes) {
    return uploadSinglePart(params);
  }

  if (!capabilities.multipartSupported) {
    throw new ShelbyUploadError({
      code: "VERCEL_PAYLOAD_LIMIT",
      message: `File (${formatBytes(file.size)}) exceeds Vercel's ${formatBytes(capabilities.maxSingleUploadBytes)} browser upload cap.`,
      status: 413,
      fix: "Use the pre-filled AWS CLI, rclone, or boto3 command to upload directly to Shelby, or self-host Shelby Studio on Node.js / Docker.",
    });
  }

  if (file.size > capabilities.maxBrowserMultipartBytes) {
    throw new ShelbyUploadError({
      code: "EXCEEDS_BROWSER_MULTIPART_CAP",
      message: `File (${formatBytes(file.size)}) exceeds the ${formatBytes(capabilities.maxBrowserMultipartBytes)} browser multipart proxy ceiling.`,
      status: 413,
      fix: "Use the pre-filled AWS CLI, rclone, or boto3 command with 512 MiB parts.",
    });
  }

  return uploadMultipart(params);
}
