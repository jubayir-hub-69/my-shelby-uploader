"use client";

import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  FlaskConical,
  Info,
  Lock,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/shelby/cn";
import type {
  DoctorCheckItem,
  DoctorCheckStatus,
  DoctorReport,
  ProbeReport,
  RuntimeCapabilities,
} from "@/lib/shelby/types";

import {
  copyTextToClipboard,
  formatBytes,
  formatLatencyMs,
  formatTimestamp,
  parseShelbyApiError,
  type ParsedApiError,
} from "./helpers";

export interface DoctorPanelProps {
  bucket: string;
  endpoint: string;
  capabilities: RuntimeCapabilities;
  readOnly: boolean;
  doctorReport: DoctorReport | null;
  onDoctorUpdated: (report: DoctorReport) => void;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

function statusPillClasses(status: DoctorCheckStatus): string {
  switch (status) {
    case "pass":
      return "bg-status-success-bg text-status-success border-status-success-border";
    case "warn":
      return "bg-status-warning-bg text-status-warning border-status-warning-border";
    case "fail":
      return "bg-status-danger-bg text-status-danger border-status-danger-border";
    case "skip":
      return "bg-surface-3 text-muted border-border-subtle";
  }
}

function StatusIcon({ status }: { status: DoctorCheckStatus }) {
  switch (status) {
    case "pass":
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-status-success" aria-hidden="true" />;
    case "warn":
      return <AlertTriangle className="h-4 w-4 shrink-0 text-status-warning" aria-hidden="true" />;
    case "fail":
      return <XCircle className="h-4 w-4 shrink-0 text-status-danger" aria-hidden="true" />;
    case "skip":
      return <Info className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />;
  }
}

function hasPlainText401Failure(checks: DoctorCheckItem[]): boolean {
  return checks.some(
    (c) =>
      c.status === "fail" &&
      (c.httpStatus === 401 ||
        /401|signature|clock skew|unauthorized|authentication/i.test(c.summary)),
  );
}

export function DoctorPanel({
  bucket,
  endpoint,
  capabilities,
  readOnly,
  doctorReport,
  onDoctorUpdated,
  onNotify,
}: DoctorPanelProps): React.JSX.Element {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [doctorError, setDoctorError] = useState<ParsedApiError | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [isProbing, setIsProbing] = useState(false);
  const [probeReport, setProbeReport] = useState<ProbeReport | null>(null);
  const [probeError, setProbeError] = useState<ParsedApiError | null>(null);

  const hasAutoFetchedRef = useRef(false);

  // If the parent did not already supply an initial DoctorReport, fetch read-only diagnostics once.
  useEffect(() => {
    if (doctorReport !== null || hasAutoFetchedRef.current) return;
    hasAutoFetchedRef.current = true;
    const controller = new AbortController();

    void (async () => {
      try {
        const res = await fetch("/api/shelby/doctor", {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const parsed = await parseShelbyApiError(
            res,
            "Failed to run read-only Shelby connection diagnostics.",
          );
          if (!controller.signal.aborted) {
            setDoctorError(parsed);
          }
          return;
        }
        const data = (await res.json()) as DoctorReport;
        if (!controller.signal.aborted) {
          setDoctorError(null);
          onDoctorUpdated(data);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setDoctorError({
            code: "NETWORK_ERROR",
            message:
              err instanceof Error ? err.message : "Unable to reach /api/shelby/doctor.",
            status: 0,
          });
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [doctorReport, onDoctorUpdated]);

  const effectiveCapabilities = doctorReport?.capabilities ?? capabilities;
  const effectiveEndpoint = doctorReport?.endpoint ?? endpoint;
  const checks = doctorReport?.checks ?? [];
  const show401Guidance = hasPlainText401Failure(checks);
  const isInitialLoading = doctorReport === null && doctorError === null;

  async function handleRefreshDoctor() {
    if (isRefreshing) return;
    setIsRefreshing(true);
    setDoctorError(null);
    try {
      const res = await fetch("/api/shelby/doctor", {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        const parsed = await parseShelbyApiError(
          res,
          "Read-only Shelby Doctor checks failed.",
        );
        setDoctorError(parsed);
        onNotify({
          kind: "danger",
          title: "Connection Doctor failed",
          description: parsed.message,
        });
        return;
      }
      const report = (await res.json()) as DoctorReport;
      onDoctorUpdated(report);
      onNotify({
        kind: report.ok ? "success" : "warning",
        title: report.ok
          ? "Shelby Doctor passed"
          : "Shelby Doctor reported issues",
        description: report.ok
          ? `All read-only S3 checks succeeded against ${report.endpoint}.`
          : "Review the failed check details and fix guidance below.",
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Network error while running diagnostics.";
      setDoctorError({
        code: "NETWORK_ERROR",
        message,
        status: 0,
      });
      onNotify({
        kind: "danger",
        title: "Connection Doctor error",
        description: message,
      });
    } finally {
      setIsRefreshing(false);
    }
  }

  async function handleRunProbe() {
    if (readOnly) {
      onNotify({
        kind: "warning",
        title: "Probe disabled in Read-Only Mode",
        description:
          "SHELBY_STUDIO_READ_ONLY=true blocks write operations including the opt-in 4 KiB round-trip probe (HTTP 403).",
      });
      return;
    }
    if (isProbing) return;
    setIsProbing(true);
    setProbeError(null);

    try {
      const res = await fetch("/api/shelby/doctor/probe", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ bucket: bucket || undefined }),
      });

      if (!res.ok) {
        const parsed = await parseShelbyApiError(
          res,
          "Live round-trip probe failed.",
        );
        setProbeError(parsed);
        onNotify({
          kind: "danger",
          title: "Round-trip probe failed",
          description: parsed.message,
        });
        return;
      }

      const report = (await res.json()) as ProbeReport;
      setProbeReport(report);
      onNotify({
        kind: report.ok ? "success" : "warning",
        title: report.ok
          ? `Probe completed in ${formatLatencyMs(report.totalMs)}`
          : "Probe completed with warnings or errors",
        description: report.cleanedUp
          ? `Verified cleanup of ${report.probeKey} via DeleteObjectCommand.`
          : report.cleanupError || "Cleanup verification requires attention.",
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Network error while running live probe.";
      setProbeError({
        code: "NETWORK_ERROR",
        message,
        status: 0,
      });
      onNotify({
        kind: "danger",
        title: "Round-trip probe error",
        description: message,
      });
    } finally {
      setIsProbing(false);
    }
  }

  async function handleCopyRequestId(requestId: string) {
    const ok = await copyTextToClipboard(requestId);
    if (ok) {
      setCopiedId(requestId);
      setTimeout(() => {
        setCopiedId((current) => (current === requestId ? null : current));
      }, 1800);
      onNotify({
        kind: "info",
        title: "Copied x-amz-request-id",
        description: requestId,
      });
    }
  }

  const maxStepMs = probeReport
    ? Math.max(1, ...probeReport.steps.map((s) => s.latencyMs))
    : 1;

  return (
    <div className="space-y-6">
      {/* Section 1: Read-Only Connection Doctor */}
      <section
        aria-labelledby="doctor-heading"
        className="rounded-xl border border-border-subtle bg-surface-1 p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Activity className="h-5 w-5 text-accent-pink" aria-hidden="true" />
              <h2 id="doctor-heading" className="text-lg font-semibold text-primary">
                Shelby Connection Doctor
              </h2>
              {doctorReport && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
                    doctorReport.ok
                      ? "border-status-success-border bg-status-success-bg text-status-success"
                      : "border-status-danger-border bg-status-danger-bg text-status-danger",
                  )}
                >
                  {doctorReport.ok ? "Healthy" : "Action Required"}
                </span>
              )}
            </div>
            <p className="text-sm text-secondary">
              Strictly read-only S3 Gateway verification (zero writes, zero egress) against{" "}
              <code className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-primary">
                {effectiveEndpoint}
              </code>
              .
            </p>
          </div>

          <button
            type="button"
            onClick={handleRefreshDoctor}
            disabled={isRefreshing}
            className="shelby-touch-target inline-flex items-center gap-2 rounded-lg border border-border-default bg-surface-2 px-3.5 py-2 text-sm font-medium text-primary transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw
              className={cn("h-4 w-4", isRefreshing && "animate-spin")}
              aria-hidden="true"
            />
            {isRefreshing ? "Checking…" : "Re-run Read-Only Checks"}
          </button>
        </div>

        {/* Summary Telemetry Strip */}
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
              <Server className="h-3.5 w-3.5" aria-hidden="true" />
              Active Bucket &amp; Scope
            </div>
            <p className="mt-1 truncate font-mono text-sm font-semibold text-primary">
              {bucket || doctorReport?.configuredBucket || "Not configured"}
            </p>
            <p className="mt-0.5 text-xs text-secondary">
              Key scope:{" "}
              <span className="font-mono text-primary">
                {doctorReport?.keyScope === "project"
                  ? "Whole-project"
                  : doctorReport?.keyScope === "single-bucket"
                    ? "Single-bucket"
                    : "Undetected"}
              </span>
            </p>
          </div>

          <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              Host Clock Skew
            </div>
            <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-primary">
              {doctorReport?.clockSkewSeconds != null
                ? `${doctorReport.clockSkewSeconds >= 0 ? "+" : ""}${doctorReport.clockSkewSeconds} s`
                : "—"}
            </p>
            <p className="mt-0.5 text-xs text-secondary">
              SigV4 requires &lt; 900 s (15 min)
            </p>
          </div>

          <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
              <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
              Runtime Mode
            </div>
            <p className="mt-1 font-mono text-sm font-semibold text-primary">
              {effectiveCapabilities.runtimeMode === "vercel"
                ? "Vercel Serverless"
                : "Self-Hosted Node.js"}
            </p>
            <p className="mt-0.5 text-xs tabular-nums text-secondary">
              Node {effectiveCapabilities.nodeVersion} · Single cap{" "}
              {formatBytes(effectiveCapabilities.maxSingleUploadBytes)}
            </p>
          </div>

          <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Security &amp; Concurrency
            </div>
            <p className="mt-1 text-sm font-semibold text-primary">
              {effectiveCapabilities.readOnly ? "Read-Only" : "Read / Write"} ·{" "}
              {effectiveCapabilities.authRequired ? "Passcode Gate" : "Open Local"}
            </p>
            <p className="mt-0.5 text-xs tabular-nums text-secondary">
              Multipart:{" "}
              {effectiveCapabilities.multipartSupported
                ? `10–64 MiB (≤ ${formatBytes(effectiveCapabilities.maxBrowserMultipartBytes)})`
                : "CLI fallback"}
            </p>
          </div>
        </div>

        {/* Fetch Error Alert */}
        {doctorError && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-status-danger-border bg-status-danger-bg p-4 text-sm text-status-danger"
          >
            <div className="flex items-start gap-2.5">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">
                  Doctor check failed ({doctorError.code})
                </p>
                <p>{doctorError.message}</p>
                {doctorError.fix && (
                  <p className="text-xs opacity-90">Fix: {doctorError.fix}</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Plain-text 401 Shelby Guidance Banner */}
        {show401Guidance && (
          <div
            role="region"
            aria-label="Shelby 401 authentication remediation"
            className="mt-4 rounded-lg border border-status-warning-border bg-status-warning-bg p-4 text-sm text-status-warning"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-1.5">
                <p className="font-semibold">
                  Shelby Plain-Text 401 Authentication / Clock Skew Checklist
                </p>
                <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed">
                  <li>
                    Confirm <code className="font-mono">SHELBY_ACCESS_KEY_ID</code> begins with{" "}
                    <code className="font-mono">SHLB</code> and differs from{" "}
                    <code className="font-mono">SHELBY_SECRET_ACCESS_KEY</code> with no trailing
                    spaces or quotes.
                  </li>
                  <li>
                    Verify host system clock drift is within ±15 minutes (NTP enabled) so SigV4
                    signatures match Shelby Gateway time.
                  </li>
                  <li>
                    Ensure <code className="font-mono">SHELBY_BUCKET</code> belongs to the same
                    key created in{" "}
                    <a
                      href="https://console.shelby.xyz"
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-2"
                    >
                      console.shelby.xyz
                    </a>{" "}
                    (single-bucket keys cannot access other buckets).
                  </li>
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* Check Results List */}
        <div className="mt-5 space-y-3" aria-live="polite">
          {isInitialLoading ? (
            <div className="space-y-2.5" aria-label="Loading diagnostics">
              {[0, 1, 2, 3, 4].map((slot) => (
                <div
                  key={slot}
                  className="shelby-skeleton h-16 w-full rounded-lg border border-border-subtle"
                />
              ))}
            </div>
          ) : (
            <>
              {checks.map((check) => (
                <div
                  key={check.id}
                  className="rounded-lg border border-border-subtle bg-surface-2 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <div className="mt-0.5">
                        <StatusIcon status={check.status} />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-primary">
                            {check.label}
                          </h3>
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide",
                              statusPillClasses(check.status),
                            )}
                          >
                            {check.status}
                          </span>
                          {typeof check.httpStatus === "number" && (
                            <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-secondary">
                              HTTP {check.httpStatus}
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-secondary">{check.summary}</p>
                        {check.fix && (
                          <p className="rounded-md border border-status-warning-border bg-status-warning-bg px-2.5 py-1.5 text-xs text-status-warning">
                            <span className="font-semibold">Fix: </span>
                            {check.fix}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-1.5 text-right">
                      <span className="font-mono text-xs font-medium tabular-nums text-primary">
                        {formatLatencyMs(check.latencyMs)}
                      </span>
                      {check.requestId && (
                        <button
                          type="button"
                          onClick={() => void handleCopyRequestId(check.requestId!)}
                          title={`Copy x-amz-request-id: ${check.requestId}`}
                          className="inline-flex items-center gap-1 rounded border border-border-subtle bg-surface-1 px-2 py-0.5 font-mono text-[11px] text-muted transition-colors hover:border-border-default hover:text-primary"
                        >
                          {copiedId === check.requestId ? (
                            <Check className="h-3 w-3 text-status-success" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span className="max-w-[11rem] truncate">{check.requestId}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}

              {/* Explicit Runtime Mode diagnostic row */}
              <div className="rounded-lg border border-border-subtle bg-surface-2 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5">
                      <StatusIcon
                        status={
                          effectiveCapabilities.unprotectedProduction
                            ? "warn"
                            : "pass"
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-primary">
                          Runtime Mode &amp; Upload Limits
                        </h3>
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide",
                            statusPillClasses(
                              effectiveCapabilities.unprotectedProduction
                                ? "warn"
                                : "pass",
                            ),
                          )}
                        >
                          {effectiveCapabilities.runtimeMode}
                        </span>
                      </div>
                      <p className="text-sm text-secondary">
                        {effectiveCapabilities.runtimeMode === "vercel"
                          ? `Vercel Serverless mode active: single-part uploads capped at ${formatBytes(effectiveCapabilities.maxSingleUploadBytes)} (4.5 MB function payload margin). Larger files use CLI/rclone or self-hosted Node.js.`
                          : `Self-Hosted Node.js (${effectiveCapabilities.nodeVersion}): single-part ≤ ${formatBytes(effectiveCapabilities.maxSingleUploadBytes)}, browser multipart ${formatBytes(effectiveCapabilities.minPartBytes)}–${formatBytes(effectiveCapabilities.maxPartBytes)} parts (≤ ${effectiveCapabilities.maxParts.toLocaleString()} parts / ${formatBytes(effectiveCapabilities.maxBrowserMultipartBytes)}).`}
                      </p>
                      {effectiveCapabilities.unprotectedProduction && (
                        <p className="rounded-md border border-status-warning-border bg-status-warning-bg px-2.5 py-1.5 text-xs text-status-warning">
                          Production deployment without{" "}
                          <code className="font-mono">SHELBY_STUDIO_ACCESS_TOKEN</code> or{" "}
                          <code className="font-mono">SHELBY_STUDIO_READ_ONLY=true</code>. Set a
                          studio passcode before sharing this URL publicly.
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="text-right font-mono text-xs tabular-nums text-muted">
                    Media queue: max {effectiveCapabilities.mediaConcurrencyLimit}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {doctorReport && (
          <p className="mt-3 text-right font-mono text-xs tabular-nums text-muted">
            Last checked: {formatTimestamp(doctorReport.checkedAt)}
          </p>
        )}
      </section>

      {/* Section 2: Opt-In Live 4 KiB Round-Trip Probe */}
      <section
        aria-labelledby="probe-heading"
        className="rounded-xl border border-border-subtle bg-surface-1 p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <FlaskConical className="h-5 w-5 text-accent-coral" aria-hidden="true" />
              <h2 id="probe-heading" className="text-lg font-semibold text-primary">
                Opt-In Live 4 KiB Round-Trip Probe
              </h2>
              <span className="rounded-full border border-border-subtle bg-surface-2 px-2.5 py-0.5 font-mono text-[11px] text-secondary">
                Explicit Click Only
              </span>
            </div>
            <p className="text-sm text-secondary">
              Writes one real 4 KiB test payload to{" "}
              <code className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-primary">
                _shelby_studio_probe/&lt;uuid&gt;.bin
              </code>
              , measures real Shelby S3 Gateway timings (Clay-commit{" "}
              <code className="font-mono text-xs">PUT</code>, immediate{" "}
              <code className="font-mono text-xs">HEAD</code> + MD5 match,{" "}
              <code className="font-mono text-xs">Range 206</code>, Presigned{" "}
              <code className="font-mono text-xs">HEAD</code>, listing lag), and deletes it in a{" "}
              <code className="font-mono text-xs">finally</code> block via single-key{" "}
              <code className="font-mono text-xs">DeleteObjectCommand</code>.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleRunProbe()}
            aria-disabled={readOnly || isProbing ? "true" : undefined}
            aria-describedby={readOnly ? "probe-readonly-note" : undefined}
            className={cn(
              "shelby-touch-target inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors",
              readOnly
                ? "cursor-not-allowed border border-border-default bg-surface-3 text-muted"
                : "bg-accent-pink text-accent-pink-ink hover:bg-accent-pink-hover",
              isProbing && "opacity-75",
            )}
          >
            {isProbing ? (
              <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
            )}
            {isProbing ? "Running Live Probe…" : "Run Live 4 KiB Probe"}
          </button>
        </div>

        {/* Read-Only Explanation */}
        {readOnly && (
          <div
            id="probe-readonly-note"
            className="mt-4 flex items-start gap-2.5 rounded-lg border border-status-info-border bg-status-info-bg p-3.5 text-xs text-status-info"
          >
            <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              <strong>Read-Only Mode active</strong> (
              <code className="font-mono">SHELBY_STUDIO_READ_ONLY=true</code>). The live round-trip
              probe writes and deletes a 4 KiB object and is blocked on the server with{" "}
              <code className="font-mono">403</code>. Read-only Connection Doctor checks above
              remain fully available.
            </p>
          </div>
        )}

        {/* Free-tier 10 MiB ephemeral accounting note */}
        <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-border-subtle bg-surface-2 p-3.5 text-xs text-secondary">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent-coral" aria-hidden="true" />
          <p>
            <strong className="text-primary">Free-tier 10 MiB ephemeral note:</strong> Shelby counts
            each stored object as at least 10 MiB for storage quota accounting. The probe deletes
            its 4 KiB object immediately after measuring, and hourly storage snapshots clear deleted
            objects on the next cycle. All latency numbers are live measurements from your Shelby
            endpoint — never simulated or hardcoded benchmarks.
          </p>
        </div>

        {/* Probe Error */}
        {probeError && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-status-danger-border bg-status-danger-bg p-4 text-sm text-status-danger"
          >
            <div className="flex items-start gap-2.5">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">
                  Probe aborted ({probeError.code} · HTTP {probeError.status || "—"})
                </p>
                <p>{probeError.message}</p>
                {probeError.fix && (
                  <p className="text-xs opacity-90">Fix: {probeError.fix}</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Probe Results */}
        {probeReport && (
          <div className="mt-5 space-y-4" aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface-2 p-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold",
                      probeReport.ok
                        ? "border-status-success-border bg-status-success-bg text-status-success"
                        : "border-status-warning-border bg-status-warning-bg text-status-warning",
                    )}
                  >
                    {probeReport.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {probeReport.ok ? "Round-Trip Verified" : "Completed With Warnings"}
                  </span>

                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
                      probeReport.cleanedUp
                        ? "border-status-success-border bg-status-success-bg text-status-success"
                        : "border-status-danger-border bg-status-danger-bg text-status-danger",
                    )}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {probeReport.cleanedUp
                      ? "DeleteObjectCommand Cleanup Verified"
                      : "Cleanup Failed"}
                  </span>
                </div>
                <p className="font-mono text-xs text-muted">
                  s3://{probeReport.bucket}/{probeReport.probeKey} ({formatBytes(probeReport.payloadBytes)})
                </p>
              </div>

              <div className="text-right">
                <div className="text-xs text-muted">Total Wall Time</div>
                <div className="font-mono text-lg font-semibold tabular-nums text-primary">
                  {formatLatencyMs(probeReport.totalMs)}
                </div>
              </div>
            </div>

            {probeReport.cleanupError && (
              <div
                role="alert"
                className="rounded-lg border border-status-danger-border bg-status-danger-bg p-3.5 text-xs text-status-danger"
              >
                <strong>Cleanup Error:</strong> {probeReport.cleanupError}
              </div>
            )}

            <div
              tabIndex={0}
              role="region"
              aria-labelledby="probe-steps-caption"
              className="shelby-table-wrapper"
            >
              <table className="shelby-table text-sm">
                <caption id="probe-steps-caption" className="visually-hidden">
                  Live Shelby round-trip probe timing breakdown
                </caption>
                <thead>
                  <tr className="border-b border-border-subtle text-xs font-medium uppercase tracking-wider text-muted">
                    <th scope="col" className="px-4 py-3">
                      Step
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Latency
                    </th>
                    <th scope="col" className="px-4 py-3">
                      HTTP / Request ID
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Observed Result
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {probeReport.steps.map((step) => {
                    const barPct = Math.max(
                      4,
                      Math.min(100, Math.round((step.latencyMs / maxStepMs) * 100)),
                    );
                    return (
                      <tr key={step.id} className="hover:bg-surface-3/40">
                        <td data-label="Step" className="px-4 py-3 font-medium text-primary">
                          {step.label}
                        </td>
                        <td data-label="Status" className="px-4 py-3">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium uppercase",
                              statusPillClasses(step.status),
                            )}
                          >
                            {step.status}
                          </span>
                        </td>
                        <td data-label="Latency" className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="w-16 font-mono text-xs font-semibold tabular-nums text-primary">
                              {formatLatencyMs(step.latencyMs)}
                            </span>
                            <div
                              aria-hidden="true"
                              className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-surface-3 sm:block"
                            >
                              <div
                                className="h-full rounded-full bg-accent-pink"
                                style={{ width: `${barPct}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        <td data-label="HTTP / Request ID" className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                            {typeof step.httpStatus === "number" && (
                              <span className="rounded bg-surface-3 px-1.5 py-0.5 tabular-nums text-secondary">
                                {step.httpStatus}
                              </span>
                            )}
                            {step.requestId && (
                              <button
                                type="button"
                                onClick={() => void handleCopyRequestId(step.requestId!)}
                                title={`Copy ${step.requestId}`}
                                className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-primary"
                              >
                                <span className="max-w-[7rem] truncate">{step.requestId}</span>
                                <Copy className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td data-label="Observed Result" className="px-4 py-3 text-xs text-secondary">
                          {step.detail}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="text-xs text-muted">
              {probeReport.note} Ran at{" "}
              <span className="font-mono tabular-nums">
                {formatTimestamp(probeReport.ranAt)}
              </span>
              .
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
