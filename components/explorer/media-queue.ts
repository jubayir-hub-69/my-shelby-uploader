"use client";

import {
  SHELBY_MEDIA_CONCURRENCY_LIMIT,
  type PresignResponse,
  type ShelbyApiError,
} from "@/lib/shelby/types";
import { isTextPreviewable } from "@/lib/shelby/validation";

export type MediaKind = "image" | "video" | "audio" | "text" | "binary";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif", "svg"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac", "opus"]);

export function getExtension(key: string): string {
  const leaf = key.split("/").pop() ?? key;
  const dot = leaf.lastIndexOf(".");
  if (dot <= 0 || dot === leaf.length - 1) return "";
  return leaf.slice(dot + 1).toLowerCase();
}

export function getMediaKind(key: string, contentType?: string | null): MediaKind {
  const ct = (contentType ?? "").toLowerCase();
  const ext = getExtension(key);

  if (ct.startsWith("image/") || IMAGE_EXTS.has(ext)) return "image";
  if (ct.startsWith("video/") || VIDEO_EXTS.has(ext)) return "video";
  if (ct.startsWith("audio/") || AUDIO_EXTS.has(ext)) return "audio";
  if (isTextPreviewable(key, contentType)) return "text";
  return "binary";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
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

export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function truncateMiddle(value: string, maxLength = 48): string {
  if (value.length <= maxLength) return value;
  const keep = Math.max(8, Math.floor((maxLength - 1) / 2));
  return `${value.slice(0, keep)}…${value.slice(value.length - keep)}`;
}

// Client-side concurrency semaphore capped strictly at SHELBY_MEDIA_CONCURRENCY_LIMIT (3)
// to protect against org-wide 503 SlowDown on Shelby's S3 gateway.
interface QueueTask {
  run: () => void;
}

const pendingQueue: QueueTask[] = [];
let activeCount = 0;

function drainQueue(): void {
  while (activeCount < SHELBY_MEDIA_CONCURRENCY_LIMIT && pendingQueue.length > 0) {
    const next = pendingQueue.shift();
    if (!next) break;
    activeCount += 1;
    next.run();
  }
}

export async function runWithMediaConcurrency<T>(
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  return new Promise<T>((resolve, reject) => {
    const entry: QueueTask = {
      run: () => {
        if (signal?.aborted) {
          activeCount = Math.max(0, activeCount - 1);
          drainQueue();
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        task()
          .then(resolve, reject)
          .finally(() => {
            activeCount = Math.max(0, activeCount - 1);
            drainQueue();
          });
      },
    };

    const onAbort = () => {
      const idx = pendingQueue.indexOf(entry);
      if (idx !== -1) {
        pendingQueue.splice(idx, 1);
        reject(new DOMException("Aborted", "AbortError"));
      }
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    pendingQueue.push(entry);
    drainQueue();
  });
}

// Short-lived in-memory presigned GET cache (4 min TTL for 5 min URLs)
interface CachedPresign {
  url: string;
  expiresAtMs: number;
}

const presignCache = new Map<string, CachedPresign>();

export function clearMediaQueueCache(): void {
  presignCache.clear();
}

export async function requestPresignedMediaUrl(
  params: {
    bucket: string;
    key: string;
    expiresIn?: number;
    download?: boolean;
  },
  signal?: AbortSignal,
): Promise<string> {
  const expiresIn = params.expiresIn ?? 300;
  const cacheKey = `${params.bucket}:${params.key}:${params.download ? "dl" : "inline"}`;
  const cached = presignCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 15_000) {
    return cached.url;
  }

  return runWithMediaConcurrency(async () => {
    let attempt = 0;
    while (attempt < 3) {
      attempt += 1;
      const res = await fetch("/api/shelby/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          bucket: params.bucket,
          key: params.key,
          method: "GET",
          expiresIn,
          download: Boolean(params.download),
        }),
      });

      if (res.status === 503 && attempt < 3) {
        const retryAfter = Number.parseInt(res.headers.get("Retry-After") ?? "1", 10);
        const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1) * 1000;
        await new Promise((r) => window.setTimeout(r, waitMs));
        continue;
      }

      if (!res.ok) {
        let message = `Presign failed (HTTP ${res.status})`;
        try {
          const body = (await res.json()) as ShelbyApiError;
          if (body.error?.message) message = body.error.message;
        } catch {
          // ignore
        }
        throw new Error(message);
      }

      const data = (await res.json()) as PresignResponse;
      if (!params.download) {
        presignCache.set(cacheKey, {
          url: data.url,
          expiresAtMs: Date.now() + Math.max(30, expiresIn - 60) * 1000,
        });
      }
      return data.url;
    }

    throw new Error("Throttled by Shelby concurrent download limit (503 SlowDown).");
  }, signal);
}

/**
 * Safari fallback for <dialog closedby="any"> light-dismiss:
 * Requires BOTH pointerdown and pointerup outside the dialog bounding box so
 * text-selection drags ending on the backdrop never accidentally dismiss.
 */
export function attachDialogLightDismiss(
  dialog: HTMLDialogElement,
  onDismiss: () => void,
): () => void {
  if ("closedBy" in HTMLDialogElement.prototype) {
    return () => {};
  }

  const isOutside = (e: PointerEvent): boolean => {
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };

  let pressedOutside = false;

  const onDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e);
  };

  const onUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) {
      onDismiss();
    }
    pressedOutside = false;
  };

  dialog.addEventListener("pointerdown", onDown);
  dialog.addEventListener("pointerup", onUp);

  return () => {
    dialog.removeEventListener("pointerdown", onDown);
    dialog.removeEventListener("pointerup", onUp);
  };
}
