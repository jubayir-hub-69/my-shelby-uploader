"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Loader2,
  ShieldAlert,
  Terminal,
  X,
} from "lucide-react";

import { cn } from "@/lib/shelby/cn";
import {
  SHELBY_MAX_KEY_BYTES,
  SHELBY_MAX_PRESIGN_SECONDS,
  type PresignMethod,
  type PresignResponse,
  type ShelbyApiError,
  type ShelbyObjectItem,
} from "@/lib/shelby/types";
import {
  hasDotPathSegment,
  utf8ByteLength,
  validatePresignExpiry,
} from "@/lib/shelby/validation";

export interface ShareObjectModalProps {
  open: boolean;
  onClose: () => void;
  bucket: string;
  object: ShelbyObjectItem | null;
  endpoint: string;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

const EXPIRY_PRESETS = [
  { label: "5m", seconds: 300 },
  { label: "1h", seconds: 3600 },
  { label: "24h", seconds: 86_400 },
  { label: "7d", seconds: 604_800 },
] as const;

function formatDurationHuman(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 1) return "Invalid";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const mins = Math.floor(seconds / 60);
    const rem = seconds % 60;
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  }
  if (seconds < 86_400) {
    const hrs = Math.floor(seconds / 3600);
    const remMins = Math.floor((seconds % 3600) / 60);
    return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
  }
  const days = Math.floor(seconds / 86_400);
  const remHrs = Math.floor((seconds % 86_400) / 3600);
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function buildCurlCommand(result: PresignResponse): string {
  if (result.method === "HEAD") {
    return `curl -I ${shellSingleQuote(result.url)}`;
  }
  if (result.download) {
    const filename = result.filename || result.key.split("/").pop() || "download";
    return `curl -fL -o ${shellSingleQuote(filename)} ${shellSingleQuote(result.url)}`;
  }
  return `curl -fL ${shellSingleQuote(result.url)}`;
}

interface ShareObjectFormProps {
  bucket: string;
  object: ShelbyObjectItem;
  endpoint: string;
  result: PresignResponse | null;
  error: { message: string; fix?: string } | null;
  onResult: (res: PresignResponse | null) => void;
  onError: (err: { message: string; fix?: string } | null) => void;
  onClose: () => void;
  onNotify: ShareObjectModalProps["onNotify"];
}

function ShareObjectForm({
  bucket,
  object,
  endpoint,
  result,
  error,
  onResult,
  onError,
  onClose,
  onNotify,
}: ShareObjectFormProps) {
  const methodGetId = useId();
  const methodHeadId = useId();
  const expiryInputId = useId();
  const expiryHintId = useId();
  const downloadCheckId = useId();
  const contentTypeId = useId();
  const contentTypeHintId = useId();
  const urlOutputId = useId();

  const [method, setMethod] = useState<PresignMethod>("GET");
  const [expiresInRaw, setExpiresInRaw] = useState("3600");
  const [download, setDownload] = useState(false);
  const [responseContentType, setResponseContentType] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [copiedKind, setCopiedKind] = useState<"url" | "curl" | null>(null);

  const parsedSeconds = Number(expiresInRaw);
  const expiryCheck = validatePresignExpiry(parsedSeconds);
  const isDotSegment = hasDotPathSegment(object.key);
  const isKeyTooLong = utf8ByteLength(object.key) > SHELBY_MAX_KEY_BYTES;
  const filename = object.key.split("/").pop() || "download";

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!object.canPresign || !expiryCheck.ok || submitting) return;

    setSubmitting(true);
    onError(null);

    try {
      const response = await fetch("/api/shelby/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bucket,
          key: object.key,
          method,
          expiresIn: expiryCheck.seconds,
          download: method === "GET" ? download : false,
          responseContentType:
            method === "GET" && responseContentType.trim()
              ? responseContentType.trim()
              : undefined,
        }),
      });

      const payload: unknown = await response.json();
      if (!response.ok) {
        const apiErr = (payload as Partial<ShelbyApiError>).error;
        onError({
          message:
            apiErr?.message ??
            `Failed to generate presigned URL (HTTP ${response.status}).`,
          fix: apiErr?.fix,
        });
        onResult(null);
        return;
      }

      const signed = payload as PresignResponse;
      onResult(signed);
      onNotify({
        kind: "success",
        title: `Signed ${signed.method} link ready`,
        description: `Expires in ${formatDurationHuman(signed.expiresIn)}.`,
      });
    } catch {
      onError({
        message: "Network error while signing presigned URL.",
        fix: "Verify Shelby Studio is reachable and try again.",
      });
      onResult(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (kind: "url" | "curl", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKind(kind);
      onNotify({
        kind: "success",
        title: kind === "url" ? "Presigned URL copied" : "curl command copied",
        description: "Treat this bearer URL like a password.",
      });
      setTimeout(() => {
        setCopiedKind((curr) => (curr === kind ? null : curr));
      }, 2000);
    } catch {
      onNotify({
        kind: "danger",
        title: "Clipboard unavailable",
        description: "Select and copy the text manually.",
      });
    }
  };

  const curlCommand = result ? buildCurlCommand(result) : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {/* Target Object Summary */}
        <div className="rounded-xl border border-border-subtle bg-surface-1 px-3.5 py-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">
            Target Object
          </p>
          <p className="mt-0.5 break-all font-mono text-xs font-medium text-primary">
            s3://{bucket}/{object.key}
          </p>
          <p className="mt-1 font-mono text-[11px] text-muted">
            Endpoint: {endpoint} · SigV4 region: default
          </p>
        </div>

        {/* Non-presignable key block */}
        {!object.canPresign && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-status-warning-border bg-status-warning-bg p-3.5 text-xs text-status-warning"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">Presigning Disabled for This Key</p>
              <p className="text-secondary">
                {isDotSegment
                  ? "This pre-existing object key contains a '.' or '..' path segment. Shelby S3 cannot presign dot-segment keys."
                  : isKeyTooLong
                    ? `This key exceeds Shelby's ${SHELBY_MAX_KEY_BYTES}-byte UTF-8 presign limit.`
                    : "This object key contains characters or structure that Shelby cannot presign."}
              </p>
              <p className="text-secondary">
                Download this object through your server or re-upload it under a clean key
                without dot segments to share it via presigned URLs.
              </p>
            </div>
          </div>
        )}

        <form id="shelby-share-object-form" onSubmit={handleSubmit} className="space-y-4">
          {/* Method Selector */}
          <fieldset className="space-y-1.5" disabled={!object.canPresign || submitting}>
            <legend className="text-xs font-semibold uppercase tracking-wide text-secondary">
              HTTP Method (Read-Only)
            </legend>
            <div className="grid grid-cols-2 gap-2">
              <label
                htmlFor={methodGetId}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-colors",
                  method === "GET"
                    ? "border-accent-pink bg-accent-tint text-primary"
                    : "border-border-subtle bg-surface-1 text-secondary hover:bg-surface-3/60",
                  !object.canPresign && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  id={methodGetId}
                  type="radio"
                  name="presign-method"
                  value="GET"
                  checked={method === "GET"}
                  onChange={() => {
                    setMethod("GET");
                    onResult(null);
                  }}
                />
                <span>
                  <span className="font-mono font-semibold">GET</span> — Download / Stream
                </span>
              </label>

              <label
                htmlFor={methodHeadId}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-colors",
                  method === "HEAD"
                    ? "border-accent-pink bg-accent-tint text-primary"
                    : "border-border-subtle bg-surface-1 text-secondary hover:bg-surface-3/60",
                  !object.canPresign && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  id={methodHeadId}
                  type="radio"
                  name="presign-method"
                  value="HEAD"
                  checked={method === "HEAD"}
                  onChange={() => {
                    setMethod("HEAD");
                    onResult(null);
                  }}
                />
                <span>
                  <span className="font-mono font-semibold">HEAD</span> — Metadata Only
                </span>
              </label>
            </div>
          </fieldset>

          {/* Expiry Presets + Custom Seconds */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={expiryInputId}
                className="text-xs font-semibold uppercase tracking-wide text-secondary"
              >
                Expiration (seconds, 1–604,800)
              </label>
              <div className="flex items-center gap-1">
                {EXPIRY_PRESETS.map((preset) => {
                  const selected =
                    expiryCheck.ok && expiryCheck.seconds === preset.seconds;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={!object.canPresign || submitting}
                      onClick={() => {
                        setExpiresInRaw(String(preset.seconds));
                        onResult(null);
                      }}
                      aria-pressed={selected}
                      className={cn(
                        "rounded-md border px-2 py-1 font-mono text-xs transition-colors disabled:opacity-50",
                        selected
                          ? "border-accent-pink bg-accent-pink font-semibold text-accent-pink-ink"
                          : "border-border-subtle bg-surface-1 text-secondary hover:bg-surface-3 hover:text-primary",
                      )}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                id={expiryInputId}
                type="number"
                min={1}
                max={SHELBY_MAX_PRESIGN_SECONDS}
                step={1}
                value={expiresInRaw}
                disabled={!object.canPresign || submitting}
                onChange={(e) => {
                  setExpiresInRaw(e.target.value);
                  onResult(null);
                }}
                aria-invalid={!expiryCheck.ok ? "true" : undefined}
                aria-describedby={expiryHintId}
                className={cn(
                  "w-full rounded-xl border bg-surface-1 px-3 py-2 font-mono text-xs tabular-nums text-primary focus:border-accent-pink focus:outline-none disabled:opacity-60",
                  !expiryCheck.ok
                    ? "border-status-danger-border"
                    : "border-border-default",
                )}
              />
              <span className="shrink-0 rounded-lg border border-border-subtle bg-surface-1 px-2.5 py-2 font-mono text-xs tabular-nums text-secondary">
                {expiryCheck.ok ? formatDurationHuman(expiryCheck.seconds) : "—"}
              </span>
            </div>

            <p
              id={expiryHintId}
              className={cn(
                "text-xs",
                !expiryCheck.ok ? "text-status-danger" : "text-muted",
              )}
            >
              {!expiryCheck.ok
                ? expiryCheck.error
                : "Shelby accepts 1 second up to 604,800 seconds (7 days maximum)."}
            </p>
          </div>

          {/* Force Download & Optional ResponseContentType */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border-subtle bg-surface-1 p-3">
              <div className="flex items-start gap-2">
                <input
                  id={downloadCheckId}
                  type="checkbox"
                  checked={method === "GET" && download}
                  disabled={!object.canPresign || method !== "GET" || submitting}
                  onChange={(e) => {
                    setDownload(e.target.checked);
                    onResult(null);
                  }}
                  className="mt-0.5 size-4 shrink-0"
                />
                <div className="min-w-0">
                  <label
                    htmlFor={downloadCheckId}
                    className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-primary"
                  >
                    <Download className="size-3.5 text-accent-pink" aria-hidden="true" />
                    Force Download
                  </label>
                  <p className="mt-0.5 break-all text-[11px] text-muted">
                    {method === "GET"
                      ? `Sets RFC 5987 attachment header for "${filename}".`
                      : "Only available for GET links."}
                  </p>
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor={contentTypeId}
                className="block text-xs font-semibold text-secondary"
              >
                ResponseContentType{" "}
                <span className="font-normal text-muted">(optional)</span>
              </label>
              <input
                id={contentTypeId}
                type="text"
                value={responseContentType}
                disabled={!object.canPresign || method !== "GET" || submitting}
                onChange={(e) => {
                  setResponseContentType(e.target.value);
                  onResult(null);
                }}
                placeholder="e.g. text/plain; charset=utf-8"
                spellCheck={false}
                aria-describedby={contentTypeHintId}
                className="mt-1 w-full rounded-xl border border-border-default bg-surface-1 px-3 py-2 font-mono text-xs text-primary placeholder:text-muted/70 focus:border-accent-pink focus:outline-none disabled:opacity-60"
              />
              <p id={contentTypeHintId} className="mt-1 text-[11px] text-muted">
                Shelby forbids ResponseCacheControl &amp; ResponseExpires.
              </p>
            </div>
          </div>
        </form>

        {/* Inline Error */}
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-status-danger-border bg-status-danger-bg p-3 text-xs text-status-danger"
          >
            <p className="font-semibold">{error.message}</p>
            {error.fix && <p className="mt-1 text-secondary">{error.fix}</p>}
          </div>
        )}

        {/* Signed URL Output */}
        {result && (
          <div className="space-y-3 rounded-xl border border-status-success-border bg-surface-1 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-status-success-bg px-2 py-0.5 font-mono text-xs font-semibold text-status-success">
                  {result.method}
                </span>
                <span className="text-xs font-medium text-primary">
                  Expires{" "}
                  <time dateTime={result.expiresAt} className="font-mono tabular-nums">
                    {new Date(result.expiresAt).toLocaleString()}
                  </time>
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleCopy("url", result.url)}
                  className="inline-flex items-center gap-1 rounded-lg bg-accent-pink px-2.5 py-1.5 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover"
                >
                  {copiedKind === "url" ? (
                    <>
                      <Check className="size-3.5" aria-hidden="true" />
                      Copied URL
                    </>
                  ) : (
                    <>
                      <Copy className="size-3.5" aria-hidden="true" />
                      Copy URL
                    </>
                  )}
                </button>
                {result.method === "GET" && (
                  <a
                    href={result.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-border-default bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
                  >
                    Open
                    <ExternalLink className="size-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>

            <div>
              <label htmlFor={urlOutputId} className="visually-hidden">
                Generated presigned URL
              </label>
              <textarea
                id={urlOutputId}
                readOnly
                rows={3}
                value={result.url}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full resize-none rounded-lg border border-border-subtle bg-surface-2 p-2.5 font-mono text-[11px] leading-relaxed text-primary focus:border-accent-pink focus:outline-none"
              />
            </div>

            {/* curl command */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-secondary">
                  <Terminal className="size-3.5 text-accent-pink" aria-hidden="true" />
                  curl Command
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy("curl", curlCommand)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-surface-2 px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
                >
                  {copiedKind === "curl" ? (
                    <>
                      <Check className="size-3 text-status-success" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" aria-hidden="true" />
                      Copy curl
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg border border-border-subtle bg-surface-2 p-2.5 font-mono text-[11px] text-primary">
                <code>{curlCommand}</code>
              </pre>
            </div>
          </div>
        )}

        {/* Bearer / Egress / Cache-Control Security Notice */}
        <div className="rounded-xl border border-border-subtle bg-surface-1 p-3 text-xs text-secondary">
          <div className="flex items-start gap-2">
            <ShieldAlert
              className="mt-0.5 size-4 shrink-0 text-accent-coral"
              aria-hidden="true"
            />
            <ul className="list-disc space-y-1 pl-4">
              <li>
                <strong className="font-medium text-primary">Bearer credential:</strong>{" "}
                Anyone with this link can read the object until expiry; revoking early
                requires disabling or rotating the signing key in{" "}
                <code className="font-mono text-[11px]">console.shelby.xyz</code>.
              </li>
              <li>
                <strong className="font-medium text-primary">
                  Egress &amp; caching:
                </strong>{" "}
                Every <code className="font-mono text-[11px]">GET</code> counts toward
                Shelby egress and org concurrent download limits, and Shelby enforces{" "}
                <code className="font-mono text-[11px]">
                  Cache-Control: private, no-store
                </code>
                .
              </li>
            </ul>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle bg-surface-1/60 px-5 py-3">
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl border border-border-default bg-surface-2 px-3.5 py-2 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
        >
          Close
        </button>
        <button
          type="submit"
          form="shelby-share-object-form"
          disabled={!object.canPresign || !expiryCheck.ok || submitting}
          className="inline-flex items-center gap-1.5 rounded-xl bg-accent-pink px-4 py-2 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? (
            <>
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              Signing…
            </>
          ) : (
            <>
              <Link2 className="size-3.5" aria-hidden="true" />
              {result ? "Regenerate Link" : "Generate Presigned URL"}
            </>
          )}
        </button>
      </div>
    </div>
  );
}

export function ShareObjectModal({
  open,
  onClose,
  bucket,
  object,
  endpoint,
  onNotify,
}: ShareObjectModalProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pointerDownOutsideRef = useRef(false);
  const titleId = useId();
  const descId = useId();

  const [result, setResult] = useState<PresignResponse | null>(null);
  const [error, setError] = useState<{ message: string; fix?: string } | null>(
    null,
  );

  // Sync native top-layer <dialog> with open prop (external DOM API only)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && object) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.returnValue = "";
      dialog.close();
    }
  }, [open, object]);

  const requestClose = () => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.returnValue = "";
      dialog.close();
    } else {
      setResult(null);
      setError(null);
      onClose();
    }
  };

  const handleDialogClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = "";
    }
    // Scrub sensitive bearer URL immediately when dialog closes
    setResult(null);
    setError(null);
    if (open) {
      onClose();
    }
  };

  // Safari fallback for closedby="any" light-dismiss
  const isOutsideDialogBounds = (
    dialog: HTMLDialogElement,
    clientX: number,
    clientY: number,
  ): boolean => {
    const rect = dialog.getBoundingClientRect();
    return (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    );
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDialogElement>) => {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    const dialog = dialogRef.current;
    if (!dialog || event.target !== dialog) {
      pointerDownOutsideRef.current = false;
      return;
    }
    pointerDownOutsideRef.current = isOutsideDialogBounds(
      dialog,
      event.clientX,
      event.clientY,
    );
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDialogElement>) => {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    const dialog = dialogRef.current;
    if (
      pointerDownOutsideRef.current &&
      dialog &&
      event.target === dialog &&
      isOutsideDialogBounds(dialog, event.clientX, event.clientY)
    ) {
      pointerDownOutsideRef.current = false;
      requestClose();
      return;
    }
    pointerDownOutsideRef.current = false;
  };

  return (
    <dialog
      ref={dialogRef}
      className="shelby-dialog"
      data-size="md"
      closedby="any"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onClose={handleDialogClose}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-5 py-4">
        <div className="min-w-0">
          <h2
            id={titleId}
            className="flex items-center gap-2 text-base font-semibold text-primary"
          >
            <Link2 className="size-4 shrink-0 text-accent-pink" aria-hidden="true" />
            Share Object via Presigned URL
          </h2>
          <p id={descId} className="mt-0.5 text-xs text-secondary">
            Generate a temporary read-only SigV4 GET or HEAD URL signed server-side.
          </p>
        </div>

        <button
          type="button"
          onClick={requestClose}
          aria-label="Close share object modal"
          className="shelby-touch-target inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-1 text-secondary transition-colors hover:bg-surface-3 hover:text-primary"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      {object ? (
        <ShareObjectForm
          key={`${bucket}::${object.key}`}
          bucket={bucket}
          object={object}
          endpoint={endpoint}
          result={result}
          error={error}
          onResult={setResult}
          onError={setError}
          onClose={requestClose}
          onNotify={onNotify}
        />
      ) : (
        <div className="p-5 text-xs text-muted">No object selected.</div>
      )}
    </dialog>
  );
}
