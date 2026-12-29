"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Eye,
  KeyRound,
  Layers,
  Lock,
  Share2,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";

import {
  formatBytes,
  formatDateShort,
} from "@/components/explorer/media-queue";
import type {
  HeadObjectResponse,
  ShelbyApiError,
  ShelbyObjectItem,
} from "@/lib/shelby/types";

export interface ObjectInspectorProps {
  bucket: string;
  object: ShelbyObjectItem;
  readOnly: boolean;
  onClose: () => void;
  onPreview: (item: ShelbyObjectItem) => void;
  onShare: (item: ShelbyObjectItem) => void;
  onVerify: (item: ShelbyObjectItem) => void;
  onOpenSnippets: (item: ShelbyObjectItem) => void;
  onDelete: (item: ShelbyObjectItem) => void;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

interface HeadState {
  target: string;
  data: HeadObjectResponse | null;
  error: string | null;
}

export function ObjectInspector({
  bucket,
  object,
  readOnly,
  onClose,
  onPreview,
  onShare,
  onVerify,
  onOpenSnippets,
  onDelete,
  onNotify,
}: ObjectInspectorProps) {
  const target = `${bucket}:${object.key}`;
  const [headState, setHeadState] = useState<HeadState>({
    target: "",
    data: null,
    error: null,
  });
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const qs = new URLSearchParams({ bucket, key: object.key });

    fetch(`/api/shelby/objects/head?${qs.toString()}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          let msg = `HeadObject failed (HTTP ${res.status})`;
          try {
            const body = (await res.json()) as ShelbyApiError;
            if (body.error?.message) msg = body.error.message;
          } catch {
            // ignore
          }
          throw new Error(msg);
        }
        return (await res.json()) as HeadObjectResponse;
      })
      .then((data) => {
        if (!controller.signal.aborted) {
          setHeadState({ target, data, error: null });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setHeadState({
            target,
            data: null,
            error:
              err instanceof Error ? err.message : "Unable to load HeadObject metadata.",
          });
        }
      });

    return () => controller.abort();
  }, [bucket, object.key, target]);

  const loading = headState.target !== target;
  const head = !loading ? headState.data : null;
  const error = !loading ? headState.error : null;

  const etagInfo = head?.etagInfo ?? object.etagInfo;
  const canPresign = head ? head.canPresign : object.canPresign;
  const metadataEntries = head ? Object.entries(head.metadata) : [];

  const copyValue = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      onNotify({ kind: "success", title: `${label} copied` });
      window.setTimeout(() => setCopiedField(null), 1600);
    } catch {
      onNotify({ kind: "warning", title: "Clipboard access blocked" });
    }
  };

  return (
    <aside
      aria-label={`Inspector for ${object.name}`}
      className="flex flex-col rounded-xl border border-border-default bg-surface-2"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-border-subtle bg-surface-1 px-4 py-3">
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-wider text-muted">
            Object Inspector
          </p>
          <h2
            className="mt-0.5 break-all font-mono text-xs font-semibold text-primary"
            title={object.key}
          >
            {object.key}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close object inspector"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-3 hover:text-primary"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-col gap-4 p-4">
        {/* Primary Actions */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onPreview(object)}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-accent-pink px-3 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover"
          >
            <Eye className="size-3.5" aria-hidden="true" />
            <span>Preview</span>
          </button>

          <button
            type="button"
            aria-disabled={!canPresign ? "true" : undefined}
            onClick={() => {
              if (!canPresign) {
                onNotify({
                  kind: "warning",
                  title: "Presign unavailable for this key",
                  description:
                    "Shelby cannot presign keys with '.' or '..' segments. Download via server or CLI instead.",
                });
                return;
              }
              onShare(object);
            }}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border-default bg-surface-3 px-3 text-xs font-medium text-primary transition-colors hover:bg-surface-4 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            <Share2 className="size-3.5" aria-hidden="true" />
            <span>Share Link</span>
          </button>

          <button
            type="button"
            onClick={() => onVerify(object)}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-1 px-3 text-xs font-medium text-primary transition-colors hover:border-border-default hover:bg-surface-3"
          >
            <ShieldCheck className="size-3.5 text-status-success" aria-hidden="true" />
            <span>Verify MD5</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenSnippets(object)}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-1 px-3 text-xs font-medium text-primary transition-colors hover:border-border-default hover:bg-surface-3"
          >
            <Code2 className="size-3.5 text-accent-coral" aria-hidden="true" />
            <span>Snippets</span>
          </button>
        </div>

        {!canPresign ? (
          <p className="rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning">
            Shelby cannot presign keys with <code className="font-mono">.</code> or{" "}
            <code className="font-mono">..</code> segments; Share Link is disabled.
          </p>
        ) : null}

        {object.indexing ? (
          <p className="rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning">
            Committed &amp; readable immediately via HEAD/GET; waiting for{" "}
            <code className="font-mono">ListObjectsV2</code> indexing to catch up.
          </p>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs text-status-danger"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        {/* Authoritative HeadObject Details */}
        {loading ? (
          <div className="space-y-2.5">
            <div className="shelby-skeleton h-10 w-full" />
            <div className="shelby-skeleton h-10 w-full" />
            <div className="shelby-skeleton h-16 w-full" />
          </div>
        ) : (
          <dl className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2 rounded-lg border border-border-subtle bg-surface-1 p-3">
              <div>
                <dt className="text-muted">Actual Size</dt>
                <dd className="mt-0.5 font-mono font-semibold tabular-nums text-primary">
                  {formatBytes(head?.contentLength ?? object.size)}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Counted (Free Tier)</dt>
                <dd className="mt-0.5 font-mono font-medium tabular-nums text-secondary">
                  {formatBytes(head?.countedSizeBytes ?? object.countedSizeBytes)}
                </dd>
              </div>
              <div className="col-span-2 pt-1">
                <dt className="text-muted">Content-Type</dt>
                <dd className="mt-0.5 break-all font-mono text-primary">
                  {head?.contentType ?? "application/octet-stream"}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-muted">Last Modified</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-secondary">
                  {formatDateShort(head?.lastModified ?? object.lastModified)}
                </dd>
              </div>
            </div>

            {/* ETag Analysis */}
            <div className="rounded-lg border border-border-subtle bg-surface-1 p-3">
              <div className="flex items-center justify-between gap-2">
                <dt className="font-medium text-muted">ETag Integrity</dt>
                {etagInfo ? (
                  <span className="rounded-md border border-border-default bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent-coral">
                    {etagInfo.format === "md5-single"
                      ? "MD5 Single-Part"
                      : etagInfo.format === "multipart"
                        ? `Multipart (${etagInfo.partCount ?? "?"} parts)`
                        : etagInfo.format === "legacy-non-md5"
                          ? "Legacy (-s)"
                          : "Unknown"}
                  </span>
                ) : null}
              </div>
              <dd className="mt-1.5 flex items-center justify-between gap-2">
                <code className="break-all font-mono text-[11px] text-primary">
                  {etagInfo?.normalized ?? object.etag ?? "—"}
                </code>
                {etagInfo?.normalized ? (
                  <button
                    type="button"
                    onClick={() => copyValue("ETag", etagInfo.normalized)}
                    aria-label="Copy ETag"
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-3 hover:text-primary"
                  >
                    {copiedField === "ETag" ? (
                      <Check className="size-3.5 text-status-success" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3.5" aria-hidden="true" />
                    )}
                  </button>
                ) : null}
              </dd>
              {etagInfo?.note ? (
                <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                  {etagInfo.note}
                </p>
              ) : null}
            </div>

            {/* User Metadata (x-amz-meta-*) */}
            <div className="rounded-lg border border-border-subtle bg-surface-1 p-3">
              <dt className="font-medium text-muted">User Metadata (x-amz-meta-*)</dt>
              {metadataEntries.length === 0 ? (
                <dd className="mt-1 text-[11px] text-muted">No custom metadata tags.</dd>
              ) : (
                <dd className="mt-2 space-y-1.5">
                  {metadataEntries.map(([k, v]) => (
                    <div
                      key={k}
                      className="flex items-start justify-between gap-2 rounded-md bg-surface-2 px-2 py-1 font-mono text-[11px]"
                    >
                      <span className="shrink-0 text-accent-coral">{k}</span>
                      <span className="break-all text-end text-primary">{v}</span>
                    </div>
                  ))}
                </dd>
              )}
            </div>

            {/* Durability & Encryption Facts */}
            <div className="space-y-2 rounded-lg border border-status-info-border bg-status-info-bg p-3 text-[11px] text-status-info">
              <div className="flex items-center gap-1.5 font-semibold">
                <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{head?.serverSideEncryption ?? "AES256 (SSE-S3)"}</span>
              </div>
              <p className="leading-relaxed">
                {head?.encryptionNote ??
                  "Always encrypted at rest with Shelby-managed keys (SSE-S3)."}
              </p>
              <div className="flex items-start gap-1.5 pt-1">
                <Layers className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <p className="leading-relaxed">
                  {head?.erasureCodingNote ??
                    "Clay erasure coding (10 data + 6 parity chunks, 1.6x overhead, tolerates up to 6 node failures)."}
                </p>
              </div>
            </div>

            {/* Key & Request ID */}
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-1 px-3 py-2 text-[11px]">
              <span className="flex items-center gap-1.5 text-muted">
                <KeyRound className="size-3" aria-hidden="true" />
                <span>s3://{bucket}/…</span>
              </span>
              <button
                type="button"
                onClick={() => copyValue("S3 URI", `s3://${bucket}/${object.key}`)}
                className="inline-flex items-center gap-1 font-medium text-accent-coral hover:underline"
              >
                {copiedField === "S3 URI" ? "Copied" : "Copy URI"}
              </button>
            </div>

            {head?.requestId ? (
              <p className="break-all font-mono text-[10px] text-muted">
                x-amz-request-id: {head.requestId}
              </p>
            ) : null}
          </dl>
        )}

        {/* Destructive Action */}
        <div className="border-t border-border-subtle pt-3">
          <button
            type="button"
            aria-disabled={readOnly ? "true" : undefined}
            onClick={() => {
              if (readOnly) {
                onNotify({
                  kind: "info",
                  title: "Disabled in Read-Only Demo mode",
                  description:
                    "Unset SHELBY_STUDIO_READ_ONLY on a private deployment to delete objects.",
                });
                return;
              }
              onDelete(object);
            }}
            className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-status-danger-border bg-status-danger-bg px-3 text-xs font-semibold text-status-danger transition-colors hover:bg-status-danger hover:text-accent-pink-ink aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            <span>{readOnly ? "Delete (Read-Only)" : "Delete Object"}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
