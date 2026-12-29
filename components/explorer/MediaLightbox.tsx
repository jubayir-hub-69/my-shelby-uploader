"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Film,
  Music,
  Play,
  X,
} from "lucide-react";

import {
  attachDialogLightDismiss,
  formatBytes,
  getMediaKind,
  requestPresignedMediaUrl,
} from "@/components/explorer/media-queue";
import type {
  PreviewResponse,
  ShelbyApiError,
  ShelbyObjectItem,
} from "@/lib/shelby/types";

export interface MediaLightboxProps {
  open: boolean;
  onClose: () => void;
  bucket: string;
  object: ShelbyObjectItem | null;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

interface LoadedState {
  targetKey: string;
  mediaUrl: string | null;
  textPreview: PreviewResponse | null;
  error: string | null;
}

export function MediaLightbox({
  open,
  onClose,
  bucket,
  object,
  onNotify,
}: MediaLightboxProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const [loaded, setLoaded] = useState<LoadedState>({
    targetKey: "",
    mediaUrl: null,
    textPreview: null,
    error: null,
  });
  const [loadingStream, setLoadingStream] = useState(false);
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const kind = object ? getMediaKind(object.key) : "binary";
  const currentId = object ? `${bucket}:${object.key}` : "";
  const isCurrentLoaded = loaded.targetKey === currentId;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && object && !dialog.open) {
      dialog.showModal();
    } else if ((!open || !object) && dialog.open) {
      dialog.close();
    }
  }, [open, object]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    return attachDialogLightDismiss(dialog, onClose);
  }, [onClose]);

  // Auto-load image (via max-3 presign queue) or text (via server 256 KiB Range proxy).
  // Video and audio remain explicitly click-to-load (preload="none") to prevent unnecessary Range 206 requests.
  useEffect(() => {
    if (!open || !object) return;
    const itemKind = getMediaKind(object.key);
    if (itemKind !== "image" && itemKind !== "text") return;

    const controller = new AbortController();
    const targetKey = `${bucket}:${object.key}`;

    if (itemKind === "image") {
      if (!object.canPresign) {
        Promise.resolve().then(() => {
          if (!controller.signal.aborted) {
            setLoaded({
              targetKey,
              mediaUrl: null,
              textPreview: null,
              error:
                "Shelby cannot presign keys containing '.' or '..' path segments. Use the server image proxy or CLI instead.",
            });
          }
        });
        return () => controller.abort();
      }

      requestPresignedMediaUrl(
        { bucket, key: object.key, expiresIn: 300 },
        controller.signal,
      )
        .then((url) => {
          if (!controller.signal.aborted) {
            setLoaded({
              targetKey,
              mediaUrl: url,
              textPreview: null,
              error: null,
            });
          }
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            setLoaded({
              targetKey,
              mediaUrl: null,
              textPreview: null,
              error:
                err instanceof Error ? err.message : "Failed to presign image preview.",
            });
          }
        });
    } else {
      const qs = new URLSearchParams({
        bucket,
        key: object.key,
        mode: "text",
      });
      fetch(`/api/shelby/objects/preview?${qs.toString()}`, {
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) {
            let msg = `Preview failed (HTTP ${res.status})`;
            try {
              const body = (await res.json()) as ShelbyApiError;
              if (body.error?.message) msg = body.error.message;
            } catch {
              // ignore
            }
            throw new Error(msg);
          }
          return (await res.json()) as PreviewResponse;
        })
        .then((data) => {
          if (!controller.signal.aborted) {
            setLoaded({
              targetKey,
              mediaUrl: null,
              textPreview: data,
              error: null,
            });
          }
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            setLoaded({
              targetKey,
              mediaUrl: null,
              textPreview: null,
              error:
                err instanceof Error ? err.message : "Failed to load text preview.",
            });
          }
        });
    }

    return () => controller.abort();
  }, [open, bucket, object]);

  const handleLoadStream = async () => {
    if (!object) return;
    if (!object.canPresign) {
      setLoaded({
        targetKey: currentId,
        mediaUrl: null,
        textPreview: null,
        error:
          "Shelby cannot presign keys with '.' or '..' segments for direct media streaming.",
      });
      return;
    }

    setLoadingStream(true);
    try {
      const url = await requestPresignedMediaUrl({
        bucket,
        key: object.key,
        expiresIn: 600,
      });
      setLoaded({
        targetKey: currentId,
        mediaUrl: url,
        textPreview: null,
        error: null,
      });
    } catch (err: unknown) {
      setLoaded({
        targetKey: currentId,
        mediaUrl: null,
        textPreview: null,
        error:
          err instanceof Error ? err.message : "Failed to generate stream URL.",
      });
    } finally {
      setLoadingStream(false);
    }
  };

  const handleDownload = async () => {
    if (!object || !object.canPresign) return;
    setDownloading(true);
    try {
      const url = await requestPresignedMediaUrl({
        bucket,
        key: object.key,
        expiresIn: 300,
        download: true,
      });
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err: unknown) {
      onNotify({
        kind: "danger",
        title: "Download link failed",
        description: err instanceof Error ? err.message : "Could not presign download.",
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleCopyText = async () => {
    if (!isCurrentLoaded || !loaded.textPreview) return;
    try {
      await navigator.clipboard.writeText(loaded.textPreview.text);
      setCopied(true);
      onNotify({ kind: "success", title: "Preview text copied" });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify({ kind: "warning", title: "Clipboard access blocked" });
    }
  };

  const isLoadingAuto =
    open && Boolean(object) && (kind === "image" || kind === "text") && !isCurrentLoaded;

  return (
    <dialog
      ref={dialogRef}
      className="shelby-dialog"
      data-size="lg"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = "";
        }
        onClose();
      }}
    >
      {object ? (
        <div className="flex max-h-[86dvh] flex-col">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-border-subtle bg-surface-1 px-5 py-3.5">
            <div className="min-w-0">
              <h1
                id={titleId}
                className="truncate font-mono text-sm font-semibold text-primary"
                title={object.key}
              >
                {object.key}
              </h1>
              <p className="mt-0.5 font-mono text-xs tabular-nums text-muted">
                {formatBytes(object.size)} · {kind.toUpperCase()}
                {isCurrentLoaded && loaded.textPreview
                  ? ` · ${loaded.textPreview.contentType}`
                  : ""}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {object.canPresign ? (
                <button
                  type="button"
                  disabled={downloading}
                  onClick={handleDownload}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-default bg-surface-2 px-3 text-xs font-medium text-primary transition-colors hover:bg-surface-3 disabled:opacity-50"
                >
                  <Download className="size-3.5" aria-hidden="true" />
                  <span>{downloading ? "Signing…" : "Download"}</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close preview"
                className="inline-flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-3 hover:text-primary"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="flex-1 overflow-auto bg-canvas p-5">
            {isLoadingAuto ? (
              <div className="flex h-72 flex-col items-center justify-center gap-3">
                <div className="shelby-skeleton h-48 w-full max-w-md rounded-xl" />
                <p className="text-xs text-muted">
                  {kind === "text"
                    ? "Streaming first 256 KiB via server Range read…"
                    : "Signing short-lived presigned GET URL…"}
                </p>
              </div>
            ) : isCurrentLoaded && loaded.error ? (
              <div
                role="alert"
                className="mx-auto flex max-w-lg items-start gap-3 rounded-xl border border-status-danger-border bg-status-danger-bg p-4 text-sm text-status-danger"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Preview unavailable</p>
                  <p className="mt-1 text-xs">{loaded.error}</p>
                </div>
              </div>
            ) : kind === "image" && isCurrentLoaded && loaded.mediaUrl ? (
              <div className="flex flex-col items-center gap-3">
                {/* Plain <img> with no-referrer — never route presigned Shelby URLs through next/image */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={loaded.mediaUrl}
                  alt={object.name}
                  referrerPolicy="no-referrer"
                  className="max-h-[62dvh] max-w-full rounded-lg border border-border-subtle bg-surface-1 object-contain"
                />
                <div className="flex items-center gap-3 text-xs text-muted">
                  <span>Direct presigned GET (5m expiry · private, no-store)</span>
                  <a
                    href={loaded.mediaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-accent-coral hover:underline"
                  >
                    <span>Open raw</span>
                    <ExternalLink className="size-3" aria-hidden="true" />
                  </a>
                </div>
              </div>
            ) : kind === "video" || kind === "audio" ? (
              isCurrentLoaded && loaded.mediaUrl ? (
                <div className="flex flex-col items-center gap-3">
                  {kind === "video" ? (
                    <video
                      controls
                      preload="none"
                      src={loaded.mediaUrl}
                      className="max-h-[62dvh] w-full max-w-3xl rounded-lg border border-border-subtle bg-black"
                    />
                  ) : (
                    <div className="flex w-full max-w-lg flex-col items-center gap-4 rounded-xl border border-border-subtle bg-surface-2 p-6">
                      <Music className="size-10 text-accent-pink" aria-hidden="true" />
                      <audio
                        controls
                        preload="none"
                        src={loaded.mediaUrl}
                        className="w-full"
                      />
                    </div>
                  )}
                  <p className="text-xs text-muted">
                    Streaming directly from Shelby via HTTP 206 Range requests. Each
                    range request counts toward org concurrent downloads &amp; egress.
                  </p>
                </div>
              ) : (
                <div className="mx-auto flex max-w-md flex-col items-center gap-4 rounded-xl border border-border-subtle bg-surface-2 p-8 text-center">
                  <div className="flex size-12 items-center justify-center rounded-xl border border-border-default bg-surface-3 text-accent-pink">
                    {kind === "video" ? (
                      <Film className="size-6" aria-hidden="true" />
                    ) : (
                      <Music className="size-6" aria-hidden="true" />
                    )}
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-primary">
                      Click to stream {kind}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-secondary">
                      Media players stay unloaded (<code className="font-mono">preload=&quot;none&quot;</code>) until
                      you start playback so Range 206 requests do not trigger Shelby{" "}
                      <code className="font-mono">503 SlowDown</code> limits or unwanted egress.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingStream || !object.canPresign}
                    onClick={handleLoadStream}
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent-pink px-4 text-sm font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover disabled:opacity-50"
                  >
                    <Play className="size-4" aria-hidden="true" />
                    <span>{loadingStream ? "Signing stream URL…" : `Load ${kind} player`}</span>
                  </button>
                </div>
              )
            ) : kind === "text" && isCurrentLoaded && loaded.textPreview ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-secondary">
                    <FileCode2 className="size-4 text-accent-coral" aria-hidden="true" />
                    <span className="font-mono tabular-nums">
                      Showing {formatBytes(loaded.textPreview.bytesRead)} of{" "}
                      {formatBytes(loaded.textPreview.contentLength)}
                    </span>
                    {loaded.textPreview.truncated ? (
                      <span className="rounded-md border border-status-warning-border bg-status-warning-bg px-2 py-0.5 text-[11px] font-medium text-status-warning">
                        Truncated at 256 KiB
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyText}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-surface-2 px-2.5 text-xs font-medium text-primary hover:bg-surface-3"
                  >
                    {copied ? (
                      <Check className="size-3.5 text-status-success" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{copied ? "Copied" : "Copy preview"}</span>
                  </button>
                </div>
                <pre className="max-h-[58dvh] overflow-auto rounded-xl border border-border-subtle bg-surface-1 p-4 font-mono text-xs leading-relaxed text-primary">
                  <code>{loaded.textPreview.text}</code>
                </pre>
              </div>
            ) : (
              <div className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border border-border-subtle bg-surface-2 p-8 text-center">
                <FileCode2 className="size-8 text-muted" aria-hidden="true" />
                <p className="text-sm font-medium text-primary">
                  Binary or dataset object ({formatBytes(object.size)})
                </p>
                <p className="text-xs leading-relaxed text-secondary">
                  Inline browser preview is available for images, video, audio, and
                  text/JSON/CSV files. Download via presigned URL or query Parquet/CSV
                  directly with DuckDB in the Integrate tab.
                </p>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
