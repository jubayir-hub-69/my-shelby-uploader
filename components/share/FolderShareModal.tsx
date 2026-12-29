"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Cookie,
  Copy,
  ExternalLink,
  FolderKey,
  Loader2,
  ShieldAlert,
  X,
} from "lucide-react";

import { cn } from "@/lib/shelby/cn";
import {
  SHELBY_MAX_PRESIGN_SECONDS,
  type FolderShareResponse,
  type ShelbyApiError,
} from "@/lib/shelby/types";
import {
  validateFolderSharePrefix,
  validatePresignExpiry,
} from "@/lib/shelby/validation";

export interface FolderShareModalProps {
  open: boolean;
  onClose: () => void;
  bucket: string;
  prefix: string;
  endpoint: string;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

const FOLDER_EXPIRY_PRESETS = [
  { label: "10m", seconds: 600 },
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

interface FolderShareFormProps {
  bucket: string;
  initialPrefix: string;
  endpoint: string;
  result: FolderShareResponse | null;
  error: { message: string; fix?: string } | null;
  onResult: (res: FolderShareResponse | null) => void;
  onError: (err: { message: string; fix?: string } | null) => void;
  onClose: () => void;
  onNotify: FolderShareModalProps["onNotify"];
}

function FolderShareForm({
  bucket,
  initialPrefix,
  endpoint,
  result,
  error,
  onResult,
  onError,
  onClose,
  onNotify,
}: FolderShareFormProps) {
  const prefixInputId = useId();
  const prefixHintId = useId();
  const expiryInputId = useId();
  const expiryHintId = useId();
  const shareUrlId = useId();

  const [prefixInput, setPrefixInput] = useState(initialPrefix);
  const [expiresInRaw, setExpiresInRaw] = useState("600");
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);

  const prefixCheck = validateFolderSharePrefix(prefixInput);
  const parsedSeconds = Number(expiresInRaw);
  const expiryCheck = validatePresignExpiry(parsedSeconds);
  const cleanEndpoint = endpoint.replace(/\/+$/, "");

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!prefixCheck.ok || !expiryCheck.ok || submitting) return;

    setSubmitting(true);
    onError(null);

    try {
      const response = await fetch("/api/shelby/folder-share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bucket,
          prefix: prefixCheck.key,
          expiresIn: expiryCheck.seconds,
        }),
      });

      const payload: unknown = await response.json();
      if (!response.ok) {
        const apiErr = (payload as Partial<ShelbyApiError>).error;
        onError({
          message:
            apiErr?.message ??
            `Failed to generate folder share link (HTTP ${response.status}).`,
          fix: apiErr?.fix,
        });
        onResult(null);
        return;
      }

      const signed = payload as FolderShareResponse;
      onResult(signed);
      onNotify({
        kind: "success",
        title: "Folder share link created",
        description: `Scoped to ${signed.bucket}/${signed.prefix} for ${formatDurationHuman(signed.expiresIn)}.`,
      });
    } catch {
      onError({
        message: "Network error while signing folder share link.",
        fix: "Verify Shelby Studio is reachable and retry.",
      });
      onResult(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyUrl = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.url);
      setCopied(true);
      onNotify({
        kind: "success",
        title: "Folder share URL copied",
        description: "Recipients should open this link directly in a browser.",
      });
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onNotify({
        kind: "danger",
        title: "Clipboard unavailable",
        description: "Select and copy the URL manually.",
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <form id="shelby-folder-share-form" onSubmit={handleSubmit} className="space-y-4">
          {/* Prefix input */}
          <div className="space-y-1.5">
            <label
              htmlFor={prefixInputId}
              className="block text-xs font-semibold uppercase tracking-wide text-secondary"
            >
              Folder Prefix (Non-Empty Required)
            </label>
            <div
              className={cn(
                "flex items-center rounded-xl border bg-surface-1 focus-within:border-accent-pink",
                !prefixCheck.ok
                  ? "border-status-danger-border"
                  : "border-border-default",
              )}
            >
              <span
                className="select-none border-r border-border-subtle px-3 py-2 font-mono text-xs text-muted"
                aria-hidden="true"
              >
                {bucket}/
              </span>
              <input
                id={prefixInputId}
                type="text"
                value={prefixInput}
                disabled={submitting}
                onChange={(e) => {
                  setPrefixInput(e.target.value);
                  onResult(null);
                }}
                placeholder="datasets/release-v1/"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={!prefixCheck.ok ? "true" : undefined}
                aria-describedby={prefixHintId}
                className="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-xs text-primary placeholder:text-muted/70 focus:outline-none disabled:opacity-60"
              />
            </div>

            {!prefixCheck.ok ? (
              <p
                id={prefixHintId}
                className="flex items-start gap-1.5 text-xs text-status-danger"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{prefixCheck.error}</span>
              </p>
            ) : (
              <p id={prefixHintId} className="font-mono text-[11px] text-muted">
                Normalized scope: s3://{bucket}/{prefixCheck.key}
              </p>
            )}
          </div>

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
                {FOLDER_EXPIRY_PRESETS.map((preset) => {
                  const selected =
                    expiryCheck.ok && expiryCheck.seconds === preset.seconds;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={submitting}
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
                disabled={submitting}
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
                : "Shelby /_auth/folder shares support 1 second up to 7 days (604,800s)."}
            </p>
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

        {/* Generated Folder Share Result */}
        {result && (
          <div className="space-y-3 rounded-xl border border-status-success-border bg-surface-1 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-status-success">
                  Signed /_auth/folder Link Ready
                </p>
                <p className="mt-0.5 text-[11px] text-secondary">
                  Expires{" "}
                  <time dateTime={result.expiresAt} className="font-mono tabular-nums">
                    {new Date(result.expiresAt).toLocaleString()}
                  </time>
                </p>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="inline-flex items-center gap-1 rounded-lg bg-accent-pink px-2.5 py-1.5 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover"
                >
                  {copied ? (
                    <>
                      <Check className="size-3.5" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="size-3.5" aria-hidden="true" />
                      Copy Link
                    </>
                  )}
                </button>
                <a
                  href={result.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-border-default bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
                >
                  Open
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              </div>
            </div>

            <div>
              <label htmlFor={shareUrlId} className="visually-hidden">
                Generated folder share URL
              </label>
              <textarea
                id={shareUrlId}
                readOnly
                rows={3}
                value={result.url}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full resize-none rounded-lg border border-border-subtle bg-surface-2 p-2.5 font-mono text-[11px] leading-relaxed text-primary focus:border-accent-pink focus:outline-none"
              />
            </div>

            <div className="rounded-lg border border-border-subtle bg-surface-2 px-3 py-2 text-[11px] text-secondary">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-primary">Plain object URL pattern:</span>
                <code className="rounded border border-border-subtle bg-surface-1 px-1.5 py-0.5 font-mono text-[10px] text-accent-pink">
                  Cookie: {result.cookieName}
                </code>
              </div>
              <code className="mt-1 block break-all font-mono text-primary">
                {cleanEndpoint}/{result.bucket}/{result.prefix}&lt;filename&gt;
              </code>
            </div>
          </div>
        )}

        {/* Exact Recipient Guide */}
        <div className="rounded-xl border border-border-subtle bg-surface-1 p-3.5 text-xs">
          <div className="flex items-center gap-2 font-semibold text-primary">
            <Cookie className="size-4 text-accent-pink" aria-hidden="true" />
            How Shelby Folder Shares Work (Recipient Guide)
          </div>
          <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-secondary">
            <li>
              Recipient opens the <code className="font-mono text-[11px]">/_auth/folder</code>{" "}
              link directly in a browser (clicked or pasted into the address bar).
            </li>
            <li>
              Shelby sets the{" "}
              <code className="font-mono text-[11px] text-primary">
                __Host-Shelby-Folder-Access
              </code>{" "}
              (<code className="font-mono text-[11px]">SameSite=Lax; Secure</code>)
              cookie and redirects (<code className="font-mono text-[11px]">303</code>) to
              an S3 <code className="font-mono text-[11px]">ListObjectsV2</code>{" "}
              <strong className="font-medium text-primary">XML listing</strong>.
            </li>
            <li>
              In that same browser session, any object under the shared prefix can be
              opened at its{" "}
              <strong className="font-medium text-primary">plain object URL</strong> (
              <code className="font-mono text-[11px]">
                {cleanEndpoint}/{bucket}/
                {prefixCheck.ok ? prefixCheck.key : "<prefix>/"}&lt;key&gt;
              </code>
              ) with no query string.
            </li>
            <li>
              <strong className="font-medium text-primary">
                1 active share per browser:
              </strong>{" "}
              Opening another folder share replaces the cookie. Cross-site{" "}
              <code className="font-mono text-[11px]">fetch()</code> and{" "}
              <code className="font-mono text-[11px]">&lt;img&gt;</code> tags do not send
              the <code className="font-mono text-[11px]">SameSite=Lax</code> cookie.
            </li>
          </ol>

          <div className="mt-2.5 flex items-start gap-2 border-t border-border-subtle pt-2.5 text-[11px] text-muted">
            <ShieldAlert
              className="mt-0.5 size-3.5 shrink-0 text-accent-coral"
              aria-hidden="true"
            />
            <span>
              Bearer link: anyone with this URL can list and read every object under the
              prefix until expiry. Early revocation requires disabling or rotating the
              signing key in <code className="font-mono">console.shelby.xyz</code>.
            </span>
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
          form="shelby-folder-share-form"
          disabled={!prefixCheck.ok || !expiryCheck.ok || submitting}
          className="inline-flex items-center gap-1.5 rounded-xl bg-accent-pink px-4 py-2 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? (
            <>
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              Signing…
            </>
          ) : (
            <>
              <FolderKey className="size-3.5" aria-hidden="true" />
              {result ? "Regenerate Share Link" : "Create Folder Share Link"}
            </>
          )}
        </button>
      </div>
    </div>
  );
}

export function FolderShareModal({
  open,
  onClose,
  bucket,
  prefix,
  endpoint,
  onNotify,
}: FolderShareModalProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pointerDownOutsideRef = useRef(false);
  const titleId = useId();
  const descId = useId();

  const [result, setResult] = useState<FolderShareResponse | null>(null);
  const [error, setError] = useState<{ message: string; fix?: string } | null>(
    null,
  );

  // Sync native top-layer <dialog> with open prop (external DOM API only)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.returnValue = "";
      dialog.close();
    }
  }, [open]);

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
    // Scrub bearer folder share URL immediately when modal closes
    setResult(null);
    setError(null);
    if (open) {
      onClose();
    }
  };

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
            <FolderKey className="size-4 shrink-0 text-accent-pink" aria-hidden="true" />
            Share Folder Prefix
          </h2>
          <p id={descId} className="mt-0.5 text-xs text-secondary">
            Sign a Shelby <code className="font-mono">/_auth/folder</code> browser
            session link for read-only prefix access.
          </p>
        </div>

        <button
          type="button"
          onClick={requestClose}
          aria-label="Close folder share modal"
          className="shelby-touch-target inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-1 text-secondary transition-colors hover:bg-surface-3 hover:text-primary"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <FolderShareForm
        key={`${bucket}::${prefix}`}
        bucket={bucket}
        initialPrefix={prefix}
        endpoint={endpoint}
        result={result}
        error={error}
        onResult={setResult}
        onError={setError}
        onClose={requestClose}
        onNotify={onNotify}
      />
    </dialog>
  );
}
