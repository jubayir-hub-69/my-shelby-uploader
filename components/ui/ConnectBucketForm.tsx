"use client";

import { useId, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
} from "lucide-react";

import { cn } from "@/lib/shelby/cn";
import {
  SHELBY_DEFAULT_ENDPOINT,
  type SessionStatusResponse,
  type ShelbyApiError,
} from "@/lib/shelby/types";

export interface ConnectBucketFormProps {
  initialBucket?: string;
  initialEndpoint?: string;
  compact?: boolean;
  onConnected: (session: SessionStatusResponse) => void;
  onCancel?: () => void;
}

export function ConnectBucketForm({
  initialBucket = "",
  initialEndpoint = SHELBY_DEFAULT_ENDPOINT,
  compact = false,
  onConnected,
  onCancel,
}: ConnectBucketFormProps) {
  const bucketId = useId();
  const keyIdInputId = useId();
  const secretId = useId();
  const endpointId = useId();
  const errorId = useId();

  const [bucket, setBucket] = useState(initialBucket);
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [endpoint, setEndpoint] = useState(initialEndpoint || SHELBY_DEFAULT_ENDPOINT);
  const [showSecret, setShowSecret] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(initialEndpoint && initialEndpoint !== SHELBY_DEFAULT_ENDPOINT),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; fix?: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleanBucket = bucket.trim();
    const cleanKeyId = accessKeyId.trim();
    const cleanSecret = secretAccessKey.trim();
    const cleanEndpoint = endpoint.trim() || SHELBY_DEFAULT_ENDPOINT;

    if (!cleanBucket) {
      setError({ message: "Enter your Shelby bucket name." });
      return;
    }
    if (!cleanKeyId) {
      setError({ message: "Enter your Shelby Access Key ID (starts with SHLB…)." });
      return;
    }
    if (!cleanKeyId.startsWith("SHLB")) {
      setError({
        message: "Shelby Access Key IDs start with SHLB.",
        fix: "Copy both the Access Key ID and Secret from console.shelby.xyz.",
      });
      return;
    }
    if (!cleanSecret) {
      setError({ message: "Enter your Shelby Secret Access Key." });
      return;
    }
    if (cleanSecret === cleanKeyId) {
      setError({
        message: "Secret Access Key must differ from the Access Key ID.",
      });
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/shelby/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bucket: cleanBucket,
          accessKeyId: cleanKeyId,
          secretAccessKey: cleanSecret,
          endpoint: cleanEndpoint,
        }),
      });

      if (!res.ok) {
        let message = `Could not connect (HTTP ${res.status}).`;
        let fix: string | undefined;
        try {
          const body = (await res.json()) as ShelbyApiError;
          if (body.error?.message) message = body.error.message;
          fix = body.error?.fix;
        } catch {
          // Keep fallback
        }
        setError({ message, fix });
        return;
      }

      const session = (await res.json()) as SessionStatusResponse;
      setSecretAccessKey("");
      setError(null);
      onConnected(session);
    } catch {
      setError({
        message: "Network error contacting /api/shelby/session.",
        fix: "Check your connection and try again.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={cn("w-full", !compact && "mx-auto max-w-md")}>
      {!compact ? (
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3.5 flex size-11 items-center justify-center rounded-xl border border-border-default bg-surface-3 text-accent-pink">
            <Database className="size-5" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-primary">
            Connect your Shelby bucket
          </h1>
          <p className="mt-1.5 text-sm text-secondary">
            Sign in with your Shelby S3 key to upload, browse, verify, and share files.
          </p>
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        noValidate
        className={cn(
          "flex flex-col gap-4",
          !compact &&
            "rounded-2xl border border-border-default bg-surface-2 p-6 shadow-sm",
        )}
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor={bucketId} className="text-xs font-medium text-primary">
            Bucket Name
          </label>
          <input
            id={bucketId}
            type="text"
            autoComplete="off"
            spellCheck={false}
            required
            autoFocus
            value={bucket}
            onChange={(e) => {
              setBucket(e.target.value);
              if (error) setError(null);
            }}
            placeholder="my-first-shelby-bucket"
            aria-invalid={error ? "true" : undefined}
            aria-describedby={error ? errorId : undefined}
            className="h-10 w-full rounded-lg border border-border-default bg-surface-3 px-3 font-mono text-sm text-primary placeholder:text-muted"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={keyIdInputId} className="text-xs font-medium text-primary">
            Access Key ID
          </label>
          <div className="relative flex items-center">
            <KeyRound
              className="pointer-events-none absolute start-3 size-3.5 text-muted"
              aria-hidden="true"
            />
            <input
              id={keyIdInputId}
              type="text"
              autoComplete="username"
              spellCheck={false}
              required
              value={accessKeyId}
              onChange={(e) => {
                setAccessKeyId(e.target.value);
                if (error) setError(null);
              }}
              placeholder="SHLB…"
              aria-invalid={error ? "true" : undefined}
              aria-describedby={error ? errorId : undefined}
              className="h-10 w-full rounded-lg border border-border-default bg-surface-3 py-2 ps-9 pe-3 font-mono text-sm text-primary placeholder:text-muted"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={secretId} className="text-xs font-medium text-primary">
            Secret Access Key
          </label>
          <div className="relative flex items-center">
            <input
              id={secretId}
              type={showSecret ? "text" : "password"}
              autoComplete="current-password"
              spellCheck={false}
              required
              value={secretAccessKey}
              onChange={(e) => {
                setSecretAccessKey(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Paste secret key…"
              aria-invalid={error ? "true" : undefined}
              aria-describedby={error ? errorId : undefined}
              className="h-10 w-full rounded-lg border border-border-default bg-surface-3 py-2 ps-3 pe-10 font-mono text-sm text-primary placeholder:text-muted"
            />
            <button
              type="button"
              aria-pressed={showSecret}
              aria-label={showSecret ? "Hide secret access key" : "Show secret access key"}
              onClick={() => setShowSecret((prev) => !prev)}
              className="absolute end-1.5 inline-flex size-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-4 hover:text-primary"
            >
              {showSecret ? (
                <EyeOff className="size-3.5" aria-hidden="true" />
              ) : (
                <Eye className="size-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Subtle Advanced Endpoint disclosure */}
        <div>
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs font-medium text-muted transition-colors hover:text-primary"
          >
            <ChevronDown
              className={cn(
                "size-3.5 transition-transform",
                showAdvanced && "rotate-180",
              )}
              aria-hidden="true"
            />
            <span>Advanced endpoint</span>
          </button>

          {showAdvanced ? (
            <div className="mt-2 flex flex-col gap-1">
              <label htmlFor={endpointId} className="text-[11px] font-medium text-secondary">
                Shelby S3 Endpoint
              </label>
              <input
                id={endpointId}
                type="url"
                autoComplete="off"
                spellCheck={false}
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder={SHELBY_DEFAULT_ENDPOINT}
                className="h-9 w-full rounded-lg border border-border-default bg-surface-3 px-3 font-mono text-xs text-primary placeholder:text-muted"
              />
            </div>
          ) : null}
        </div>

        {error ? (
          <div
            id={errorId}
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2.5 text-xs text-status-danger"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">{error.message}</p>
              {error.fix ? <p className="mt-0.5 opacity-90">{error.fix}</p> : null}
            </div>
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-1">
          {onCancel ? (
            <button
              type="button"
              disabled={submitting}
              onClick={onCancel}
              className="inline-flex h-10 items-center justify-center rounded-lg border border-border-default bg-surface-2 px-4 text-sm font-medium text-primary transition-colors hover:bg-surface-3 disabled:opacity-50"
            >
              Cancel
            </button>
          ) : null}
          <button
            type="submit"
            disabled={submitting}
            className={cn(
              "inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-accent-pink px-4 text-sm font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover disabled:cursor-not-allowed disabled:opacity-60",
              !onCancel && "w-full",
            )}
          >
            <ShieldCheck className="size-4" aria-hidden="true" />
            <span>{submitting ? "Verifying key…" : "Connect Bucket"}</span>
          </button>
        </div>
      </form>

      <p className="mt-3.5 text-center text-xs text-muted">
        Get a free 10 GiB key at{" "}
        <a
          href="https://console.shelby.xyz"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 font-medium text-accent-coral hover:underline"
        >
          <span>console.shelby.xyz</span>
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>{" "}
        · Credentials stay encrypted in an HttpOnly session cookie.
      </p>
    </div>
  );
}
