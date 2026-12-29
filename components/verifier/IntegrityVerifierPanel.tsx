"use client";

import { createMD5 } from "hash-wasm";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  FileCheck2,
  FileUp,
  HardDrive,
  Info,
  KeyRound,
  Layers,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/shelby/cn";
import { analyzeEtag, concatUint8Arrays, hexToBytes } from "@/lib/shelby/etags";
import type { EtagAnalysis, HeadObjectResponse } from "@/lib/shelby/types";
import { validateExistingKey } from "@/lib/shelby/validation";

import {
  copyTextToClipboard,
  formatBytes,
  formatLatencyMs,
  formatTimestamp,
  inferMultipartPartSize,
  parseShelbyApiError,
  type ParsedApiError,
} from "./helpers";

const HASH_SLICE_BYTES = 4 * 1024 * 1024; // 4 MiB constant-memory streaming slice
const MIB = 1024 * 1024;

type PartSizeMode = "auto" | "10" | "64" | "512";

interface VerificationResult {
  verdict: "match" | "mismatch" | "legacy-size-match" | "legacy-size-mismatch" | "unknown";
  etagFormat: EtagAnalysis["format"] | "missing";
  remoteEtagNormalized: string;
  localWholeMd5: string;
  localMultipartEtag: string | null;
  usedPartSizeBytes: number | null;
  computedPartCount: number | null;
  remotePartCount: number | null;
  localBytes: number;
  remoteBytes: number;
  bytesMatch: boolean;
  elapsedMs: number;
  summary: string;
}

export interface IntegrityVerifierPanelProps {
  bucket: string;
  endpoint: string;
  initialKey?: string;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

export function IntegrityVerifierPanel({
  bucket,
  endpoint,
  initialKey,
  onNotify,
}: IntegrityVerifierPanelProps): React.JSX.Element {
  const normalizedInitialKey = initialKey ?? "";
  const [keyDraft, setKeyDraft] = useState<{
    forInitialKey: string;
    value: string;
  } | null>(null);
  const objectKey =
    keyDraft && keyDraft.forInitialKey === normalizedInitialKey
      ? keyDraft.value
      : normalizedInitialKey;

  const [headState, setHeadState] = useState<{
    bucket: string;
    key: string;
    data: HeadObjectResponse;
  } | null>(null);
  const [isFetchingHead, setIsFetchingHead] = useState(false);
  const [headError, setHeadError] = useState<ParsedApiError | null>(null);

  const [localFile, setLocalFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [partSizeMode, setPartSizeMode] = useState<PartSizeMode>("auto");

  const [isHashing, setIsHashing] = useState(false);
  const [hashedBytes, setHashedBytes] = useState(0);
  const [hashRateMiBs, setHashRateMiBs] = useState<number | null>(null);
  const [verification, setVerification] = useState<VerificationResult | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cancelHashRef = useRef(false);
  const lastAutoHeadRef = useRef<string | null>(null);

  // Auto-inspect remote object HEAD when arriving with a pre-filled initialKey from Explorer
  useEffect(() => {
    const trimmed = normalizedInitialKey.trim().replace(/^\/+/, "");
    if (!trimmed) return;
    const targetToken = `${bucket}::${trimmed}`;
    if (lastAutoHeadRef.current === targetToken) return;
    const keyCheck = validateExistingKey(trimmed);
    if (!keyCheck.ok) return;

    lastAutoHeadRef.current = targetToken;
    const controller = new AbortController();

    void (async () => {
      try {
        const qs = new URLSearchParams({
          key: keyCheck.key,
          ...(bucket ? { bucket } : {}),
        });
        const res = await fetch(`/api/shelby/objects/head?${qs.toString()}`, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const parsed = await parseShelbyApiError(
            res,
            `Could not inspect s3://${bucket}/${keyCheck.key}.`,
          );
          if (!controller.signal.aborted) {
            setHeadError(parsed);
          }
          return;
        }
        const data = (await res.json()) as HeadObjectResponse;
        if (!controller.signal.aborted) {
          setHeadError(null);
          setHeadState({ bucket, key: keyCheck.key, data });
        }
      } catch {
        // Ignore abort / transient auto-fetch failures; user can click Inspect Remote HEAD
      }
    })();

    return () => {
      controller.abort();
    };
  }, [bucket, normalizedInitialKey]);

  const activeHead =
    headState && headState.bucket === bucket && headState.key === objectKey.trim().replace(/^\/+/, "")
      ? headState.data
      : null;

  const remoteEtagAnalysis: EtagAnalysis | null = activeHead
    ? activeHead.etagInfo ?? analyzeEtag(activeHead.etag)
    : null;

  const inferredPartPlan =
    localFile && remoteEtagAnalysis?.format === "multipart"
      ? inferMultipartPartSize(localFile.size, remoteEtagAnalysis.partCount)
      : null;

  function resolveSelectedPartSizeBytes(
    fileSize: number,
    remotePartCount: number | null,
  ): number {
    if (partSizeMode === "10") return 10 * MIB;
    if (partSizeMode === "64") return 64 * MIB;
    if (partSizeMode === "512") return 512 * MIB;
    return inferMultipartPartSize(fileSize, remotePartCount).partSizeBytes;
  }

  async function fetchRemoteHead(targetKeyRaw: string): Promise<HeadObjectResponse | null> {
    const keyCheck = validateExistingKey(targetKeyRaw);
    if (!keyCheck.ok) {
      setHeadError({
        code: keyCheck.code,
        message: keyCheck.error,
        status: 400,
      });
      return null;
    }

    setIsFetchingHead(true);
    setHeadError(null);
    try {
      const qs = new URLSearchParams({
        key: keyCheck.key,
        ...(bucket ? { bucket } : {}),
      });
      const res = await fetch(`/api/shelby/objects/head?${qs.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        const parsed = await parseShelbyApiError(
          res,
          `Could not inspect s3://${bucket}/${keyCheck.key}.`,
        );
        setHeadError(parsed);
        onNotify({
          kind: "danger",
          title: "HeadObject failed",
          description: parsed.message,
        });
        return null;
      }
      const data = (await res.json()) as HeadObjectResponse;
      setHeadState({ bucket, key: keyCheck.key, data });
      return data;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Network error querying HeadObject.";
      setHeadError({
        code: "NETWORK_ERROR",
        message,
        status: 0,
      });
      onNotify({
        kind: "danger",
        title: "HeadObject error",
        description: message,
      });
      return null;
    } finally {
      setIsFetchingHead(false);
    }
  }

  async function handleInspectOnly(e: React.FormEvent) {
    e.preventDefault();
    setVerification(null);
    const data = await fetchRemoteHead(objectKey);
    if (data) {
      onNotify({
        kind: "info",
        title: "Remote object metadata loaded",
        description: `${data.key} (${formatBytes(data.contentLength)})`,
      });
    }
  }

  function handleSelectFile(file: File | null) {
    setLocalFile(file);
    setVerification(null);
    setHashedBytes(0);
    setHashRateMiBs(null);
  }

  function handleCancelHash() {
    cancelHashRef.current = true;
  }

  async function handleVerifyIntegrity() {
    if (!localFile) {
      onNotify({
        kind: "warning",
        title: "Select a local file first",
        description: "Choose or drop the local copy you want to verify against Shelby.",
      });
      return;
    }

    const head = activeHead ?? (await fetchRemoteHead(objectKey));
    if (!head) return;

    const analysis = head.etagInfo ?? analyzeEtag(head.etag);
    const format = analysis?.format ?? "unknown";
    const remoteNormalized = analysis?.normalized ?? "";

    cancelHashRef.current = false;
    setIsHashing(true);
    setHashedBytes(0);
    setHashRateMiBs(null);
    setVerification(null);

    const startedAt = performance.now();

    try {
      const wholeHasher = await createMD5();
      wholeHasher.init();

      let localMultipartEtag: string | null = null;
      let usedPartSizeBytes: number | null = null;
      let computedPartCount: number | null = null;

      if (format === "multipart") {
        const partSizeBytes = resolveSelectedPartSizeBytes(
          localFile.size,
          analysis?.partCount ?? null,
        );
        usedPartSizeBytes = partSizeBytes;

        const partHasher = await createMD5();
        const partDigests: Uint8Array[] = [];

        if (localFile.size === 0) {
          partHasher.init();
          const emptyPartHex = partHasher.digest("hex");
          partDigests.push(hexToBytes(emptyPartHex));
        } else {
          let totalRead = 0;
          for (
            let partStart = 0;
            partStart < localFile.size;
            partStart += partSizeBytes
          ) {
            if (cancelHashRef.current) {
              throw new Error("HASH_CANCELLED");
            }
            const partEnd = Math.min(localFile.size, partStart + partSizeBytes);
            partHasher.init();

            for (
              let cursor = partStart;
              cursor < partEnd;
              cursor += HASH_SLICE_BYTES
            ) {
              if (cancelHashRef.current) {
                throw new Error("HASH_CANCELLED");
              }
              const sliceEnd = Math.min(partEnd, cursor + HASH_SLICE_BYTES);
              const buffer = await localFile.slice(cursor, sliceEnd).arrayBuffer();
              const chunk = new Uint8Array(buffer);
              partHasher.update(chunk);
              wholeHasher.update(chunk);
              totalRead = sliceEnd;
              setHashedBytes(totalRead);
              const elapsedSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
              setHashRateMiBs(totalRead / MIB / elapsedSec);
            }

            const partHex = partHasher.digest("hex");
            partDigests.push(hexToBytes(partHex));
          }
        }

        const combined = concatUint8Arrays(partDigests);
        const outerHasher = await createMD5();
        outerHasher.init();
        outerHasher.update(combined);
        const outerHex = outerHasher.digest("hex").toLowerCase();
        computedPartCount = partDigests.length;
        localMultipartEtag = `${outerHex}-${computedPartCount}`;
      } else {
        // Single-part, legacy-non-md5, or unknown: stream whole-file MD5 in 4 MiB slices
        if (localFile.size > 0) {
          for (
            let offset = 0;
            offset < localFile.size;
            offset += HASH_SLICE_BYTES
          ) {
            if (cancelHashRef.current) {
              throw new Error("HASH_CANCELLED");
            }
            const end = Math.min(localFile.size, offset + HASH_SLICE_BYTES);
            const buffer = await localFile.slice(offset, end).arrayBuffer();
            wholeHasher.update(new Uint8Array(buffer));
            setHashedBytes(end);
            const elapsedSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
            setHashRateMiBs(end / MIB / elapsedSec);
          }
        }
      }

      const localWholeMd5 = wholeHasher.digest("hex").toLowerCase();
      const elapsedMs = Math.round(performance.now() - startedAt);
      const bytesMatch = localFile.size === head.contentLength;

      let result: VerificationResult;

      if (format === "md5-single") {
        const hashMatches = localWholeMd5 === remoteNormalized && bytesMatch;
        result = {
          verdict: hashMatches ? "match" : "mismatch",
          etagFormat: "md5-single",
          remoteEtagNormalized: remoteNormalized,
          localWholeMd5,
          localMultipartEtag: null,
          usedPartSizeBytes: null,
          computedPartCount: null,
          remotePartCount: null,
          localBytes: localFile.size,
          remoteBytes: head.contentLength,
          bytesMatch,
          elapsedMs,
          summary: hashMatches
            ? "Exact cryptographic MD5 match between your local file and the Shelby S3 ETag."
            : bytesMatch
              ? "Byte sizes match, but local MD5 digest differs from the remote Shelby ETag."
              : `File size (${formatBytes(localFile.size)}) and MD5 differ from the remote object (${formatBytes(head.contentLength)}).`,
        };
      } else if (format === "multipart") {
        const hashMatches =
          localMultipartEtag !== null &&
          localMultipartEtag === remoteNormalized &&
          bytesMatch;
        const partCountMatches =
          computedPartCount !== null && computedPartCount === analysis?.partCount;

        result = {
          verdict: hashMatches ? "match" : "mismatch",
          etagFormat: "multipart",
          remoteEtagNormalized: remoteNormalized,
          localWholeMd5,
          localMultipartEtag,
          usedPartSizeBytes,
          computedPartCount,
          remotePartCount: analysis?.partCount ?? null,
          localBytes: localFile.size,
          remoteBytes: head.contentLength,
          bytesMatch,
          elapsedMs,
          summary: hashMatches
            ? `Exact multipart S3 ETag match using ${formatBytes(usedPartSizeBytes ?? 0)} parts (${computedPartCount} parts).`
            : !partCountMatches
              ? `Computed ${computedPartCount} parts at ${formatBytes(usedPartSizeBytes ?? 0)}, but remote ETag has ${analysis?.partCount ?? "?"} parts. Try another part size preset or run rclone check --download.`
              : `Part count (${computedPartCount}) matched, but multipart ETag digest differed. Confirm the upload part size or verify via rclone check --download.`,
        };
      } else if (format === "legacy-non-md5") {
        result = {
          verdict: bytesMatch ? "legacy-size-match" : "legacy-size-mismatch",
          etagFormat: "legacy-non-md5",
          remoteEtagNormalized: remoteNormalized,
          localWholeMd5,
          localMultipartEtag: null,
          usedPartSizeBytes: null,
          computedPartCount: null,
          remotePartCount: null,
          localBytes: localFile.size,
          remoteBytes: head.contentLength,
          bytesMatch,
          elapsedMs,
          summary: bytesMatch
            ? "Pre-mid-October 2026 legacy '-s' ETag detected (not an MD5 hash). Byte sizes match exactly; use rclone check --download or SHA-256 after download for full byte verification."
            : `Pre-mid-October 2026 legacy '-s' ETag detected, and byte sizes do not match (local ${localFile.size.toLocaleString()} B vs remote ${head.contentLength.toLocaleString()} B).`,
        };
      } else {
        result = {
          verdict: "unknown",
          etagFormat: analysis ? analysis.format : "missing",
          remoteEtagNormalized: remoteNormalized || "none",
          localWholeMd5,
          localMultipartEtag: null,
          usedPartSizeBytes: null,
          computedPartCount: null,
          remotePartCount: null,
          localBytes: localFile.size,
          remoteBytes: head.contentLength,
          bytesMatch,
          elapsedMs,
          summary: bytesMatch
            ? "Remote object has a non-standard ETag; byte sizes match. Run rclone check --download for byte-for-byte verification."
            : "Remote object has a non-standard ETag and byte sizes differ.",
        };
      }

      setVerification(result);
      onNotify({
        kind:
          result.verdict === "match"
            ? "success"
            : result.verdict === "legacy-size-match" || result.verdict === "unknown"
              ? "info"
              : "danger",
        title:
          result.verdict === "match"
            ? "Integrity Verified"
            : result.verdict === "legacy-size-match"
              ? "Legacy ETag — Byte Sizes Match"
              : "Integrity Mismatch Detected",
        description: result.summary,
      });
    } catch (err) {
      if (err instanceof Error && err.message === "HASH_CANCELLED") {
        onNotify({
          kind: "info",
          title: "Hashing cancelled",
          description: "Local streaming MD5 verification was stopped.",
        });
      } else {
        const message =
          err instanceof Error ? err.message : "Failed to compute local MD5 hash.";
        onNotify({
          kind: "danger",
          title: "Local hashing error",
          description: message,
        });
      }
    } finally {
      setIsHashing(false);
    }
  }

  const rcloneVerifyCommand = [
    `# Byte-for-byte verification (works for multipart & legacy -s ETags)`,
    `rclone check ./${localFile?.name || objectKey.split("/").pop() || "local-file"} 'shelby:${bucket}/${objectKey || "path/to/object"}' --download`,
    `# Or download via AWS CLI and compare SHA-256`,
    `aws s3 cp 's3://${bucket}/${objectKey || "path/to/object"}' - --profile shelby | sha256sum`,
  ].join("\n");

  async function handleCopyCli(text: string, label: string) {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedSnippet(label);
      setTimeout(() => {
        setCopiedSnippet((curr) => (curr === label ? null : curr));
      }, 1800);
      onNotify({
        kind: "success",
        title: `Copied ${label}`,
      });
    }
  }

  const hashPercent =
    localFile && localFile.size > 0
      ? Math.min(100, Math.round((hashedBytes / localFile.size) * 100))
      : isHashing
        ? 0
        : verification
          ? 100
          : 0;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        {/* Left/Main 2 cols: Verifier Form + Results */}
        <section
          aria-labelledby="verifier-heading"
          className="space-y-5 rounded-xl border border-border-subtle bg-surface-1 p-5 sm:p-6 xl:col-span-2"
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <FileCheck2 className="h-5 w-5 text-accent-pink" aria-hidden="true" />
              <h2 id="verifier-heading" className="text-lg font-semibold text-primary">
                Cryptographic MD5 / S3 ETag Verifier
              </h2>
              <span className="rounded-full border border-border-subtle bg-surface-2 px-2.5 py-0.5 font-mono text-[11px] text-secondary">
                hash-wasm · 4 MiB stream
              </span>
            </div>
            <p className="text-sm text-secondary">
              Streams your local file in constant ~4 MiB memory slices and verifies its MD5 or
              S3 multipart ETag directly against live{" "}
              <code className="font-mono text-xs text-primary">HeadObject</code> metadata from{" "}
              <code className="font-mono text-xs text-primary">s3://{bucket || "—"}</code>.
            </p>
          </div>

          {/* Step 1: Remote Object Key */}
          <form onSubmit={(e) => void handleInspectOnly(e)} className="space-y-2">
            <label
              htmlFor="verifier-object-key"
              className="block text-sm font-medium text-primary"
            >
              1. Shelby Object Key in{" "}
              <span className="font-mono text-accent-pink">{bucket || "(no bucket)"}</span>
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="verifier-object-key"
                type="text"
                value={objectKey}
                onChange={(e) => {
                  setKeyDraft({
                    forInitialKey: normalizedInitialKey,
                    value: e.target.value,
                  });
                  setVerification(null);
                  setHeadError(null);
                }}
                placeholder="datasets/train-shard-001.parquet"
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 flex-1 rounded-lg border border-border-default bg-surface-2 px-3 py-2 font-mono text-sm text-primary placeholder:text-muted"
              />
              <button
                type="submit"
                disabled={isFetchingHead || !objectKey.trim()}
                className="shelby-touch-target inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-border-default bg-surface-2 px-4 py-2 text-sm font-medium text-primary transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isFetchingHead ? (
                  <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Search className="h-4 w-4" aria-hidden="true" />
                )}
                Inspect Remote HEAD
              </button>
            </div>
          </form>

          {headError && (
            <div
              role="alert"
              className="rounded-lg border border-status-danger-border bg-status-danger-bg p-3.5 text-sm text-status-danger"
            >
              <div className="flex items-start gap-2">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="space-y-0.5">
                  <p className="font-semibold">
                    {headError.code}: {headError.message}
                  </p>
                  {headError.fix && <p className="text-xs opacity-90">{headError.fix}</p>}
                </div>
              </div>
            </div>
          )}

          {/* Remote HEAD Summary Card */}
          {activeHead && (
            <div className="rounded-lg border border-border-subtle bg-surface-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Remote Object HEAD Metadata
                </span>
                {remoteEtagAnalysis && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium",
                      remoteEtagAnalysis.format === "md5-single"
                        ? "border-status-success-border bg-status-success-bg text-status-success"
                        : remoteEtagAnalysis.format === "multipart"
                          ? "border-status-info-border bg-status-info-bg text-status-info"
                          : "border-status-warning-border bg-status-warning-bg text-status-warning",
                    )}
                  >
                    {remoteEtagAnalysis.format === "md5-single"
                      ? "Single-Part MD5 ETag"
                      : remoteEtagAnalysis.format === "multipart"
                        ? `Multipart ETag (${remoteEtagAnalysis.partCount ?? "?"} parts)`
                        : remoteEtagAnalysis.format === "legacy-non-md5"
                          ? "Legacy Pre-Oct 2026 (-s)"
                          : "Unknown ETag"}
                  </span>
                )}
              </div>

              <dl className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-muted">Remote ETag</dt>
                  <dd className="mt-0.5 break-all font-mono font-medium text-primary">
                    {remoteEtagAnalysis?.normalized || activeHead.etag || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Exact Size / Counted Storage</dt>
                  <dd className="mt-0.5 font-mono tabular-nums text-primary">
                    {formatBytes(activeHead.contentLength)} (
                    {activeHead.contentLength.toLocaleString()} B) · Counted{" "}
                    {formatBytes(activeHead.countedSizeBytes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Content-Type &amp; Modified</dt>
                  <dd className="mt-0.5 font-mono text-secondary">
                    {activeHead.contentType} · {formatTimestamp(activeHead.lastModified)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">x-amz-request-id</dt>
                  <dd className="mt-0.5 truncate font-mono text-secondary">
                    {activeHead.requestId || "—"}
                  </dd>
                </div>
              </dl>

              {remoteEtagAnalysis && (
                <p className="mt-3 rounded-md bg-surface-1 px-3 py-2 text-xs text-secondary">
                  {remoteEtagAnalysis.note}
                </p>
              )}
            </div>
          )}

          {/* Step 2: Local File Dropzone */}
          <div className="space-y-2">
            <label
              htmlFor="verifier-local-file"
              className="block text-sm font-medium text-primary"
            >
              2. Local File to Hash &amp; Verify (stays 100% on your device)
            </label>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) {
                  handleSelectFile(dropped);
                }
              }}
              className={cn(
                "rounded-xl border-2 border-dashed p-5 transition-colors",
                isDragging
                  ? "border-accent-pink bg-accent-tint"
                  : "border-border-default bg-surface-2 hover:border-border-strong",
              )}
            >
              <input
                ref={fileInputRef}
                id="verifier-local-file"
                type="file"
                onChange={(e) => {
                  const chosen = e.target.files?.[0] ?? null;
                  handleSelectFile(chosen);
                }}
                className="visually-hidden"
              />

              {localFile ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent-tint text-accent-pink">
                      <HardDrive className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate font-mono text-sm font-semibold text-primary">
                        {localFile.name}
                      </p>
                      <p className="font-mono text-xs tabular-nums text-secondary">
                        {formatBytes(localFile.size)} ({localFile.size.toLocaleString()} bytes)
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isHashing}
                      className="rounded-lg border border-border-default bg-surface-1 px-3 py-1.5 text-xs font-medium text-primary hover:bg-surface-3 disabled:opacity-50"
                    >
                      Change File
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleSelectFile(null);
                        if (fileInputRef.current) fileInputRef.current.value = "";
                      }}
                      disabled={isHashing}
                      aria-label="Clear selected local file"
                      className="rounded-lg border border-border-subtle p-1.5 text-muted hover:bg-surface-3 hover:text-primary disabled:opacity-50"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 text-center">
                  <FileUp className="h-7 w-7 text-accent-pink" aria-hidden="true" />
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-primary">
                      Drop a local file here or browse from disk
                    </p>
                    <p className="text-xs text-muted">
                      Never uploaded — streamed locally in 4 MiB chunks via WebAssembly MD5
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-1 rounded-lg border border-border-default bg-surface-1 px-3.5 py-1.5 text-xs font-semibold text-primary hover:bg-surface-3"
                  >
                    Choose Local File
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Multipart Part Size Selector (shown when remote object is multipart) */}
          {remoteEtagAnalysis?.format === "multipart" && (
            <div className="space-y-2.5 rounded-lg border border-status-info-border bg-status-info-bg p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-status-info">
                  <Layers className="h-4 w-4" aria-hidden="true" />
                  Multipart ETag Detected ({remoteEtagAnalysis.partCount ?? "?"} parts)
                </div>
                {inferredPartPlan && (
                  <span className="font-mono text-xs text-status-info">
                    Auto: {inferredPartPlan.partSizeMiB} MiB
                  </span>
                )}
              </div>
              <p className="text-xs text-status-info/90">
                S3 multipart ETags equal{" "}
                <code className="font-mono">MD5(concat(partMd5Bytes))-{remoteEtagAnalysis.partCount ?? "N"}</code>.
                Choose the part size used during upload:
              </p>

              <fieldset className="flex flex-wrap gap-2">
                <legend className="visually-hidden">Multipart upload part size</legend>
                {(
                  [
                    {
                      value: "auto",
                      label: inferredPartPlan
                        ? `Auto-inferred (${inferredPartPlan.partSizeMiB} MiB)`
                        : "Auto-inferred",
                    },
                    { value: "10", label: "10 MiB" },
                    { value: "64", label: "64 MiB" },
                    { value: "512", label: "512 MiB" },
                  ] as const
                ).map((opt) => (
                  <label
                    key={opt.value}
                    htmlFor={`part-size-${opt.value}`}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                      partSizeMode === opt.value
                        ? "border-accent-pink bg-surface-2 text-primary"
                        : "border-border-subtle bg-surface-1/70 text-secondary hover:bg-surface-2",
                    )}
                  >
                    <input
                      id={`part-size-${opt.value}`}
                      type="radio"
                      name="multipart-part-size"
                      value={opt.value}
                      checked={partSizeMode === opt.value}
                      onChange={() => {
                        setPartSizeMode(opt.value);
                        setVerification(null);
                      }}
                      className="accent-accent-pink"
                    />
                    {opt.label}
                  </label>
                ))}
              </fieldset>
              {inferredPartPlan && partSizeMode === "auto" && (
                <p className="text-[11px] text-status-info/90">
                  {inferredPartPlan.reason}.
                </p>
              )}
            </div>
          )}

          {/* Action Bar & Native <progress> */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleVerifyIntegrity()}
                disabled={isHashing || isFetchingHead || !objectKey.trim() || !localFile}
                className="shelby-touch-target inline-flex items-center gap-2 rounded-lg bg-accent-pink px-4 py-2.5 text-sm font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isHashing ? (
                  <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                )}
                {isHashing ? "Streaming Local Hash…" : "Verify Cryptographic Integrity"}
              </button>

              {isHashing && (
                <button
                  type="button"
                  onClick={handleCancelHash}
                  className="rounded-lg border border-border-default bg-surface-2 px-3.5 py-2 text-sm font-medium text-primary hover:bg-surface-3"
                >
                  Cancel
                </button>
              )}
            </div>

            {(isHashing || verification) && localFile && (
              <div className="space-y-1.5" aria-live="polite">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs tabular-nums text-secondary">
                  <span>
                    {isHashing ? "Hashing 4 MiB slices" : "Hash complete"}:{" "}
                    {formatBytes(isHashing ? hashedBytes : localFile.size)} /{" "}
                    {formatBytes(localFile.size)} ({hashPercent}%)
                  </span>
                  {hashRateMiBs !== null && (
                    <span>{hashRateMiBs.toFixed(1)} MiB/s</span>
                  )}
                </div>
                <progress
                  className="shelby-progress"
                  aria-label="Local file MD5 hashing progress"
                  value={isHashing ? hashedBytes : Math.max(1, localFile.size)}
                  max={Math.max(1, localFile.size)}
                  data-state={
                    isHashing
                      ? "default"
                      : verification?.verdict === "match"
                        ? "success"
                        : verification?.verdict === "mismatch" ||
                            verification?.verdict === "legacy-size-mismatch"
                          ? "danger"
                          : "warning"
                  }
                />
              </div>
            )}
          </div>

          {/* Verification Result Card */}
          {verification && (
            <div
              role="status"
              aria-live="polite"
              className={cn(
                "space-y-4 rounded-xl border p-4 sm:p-5",
                verification.verdict === "match"
                  ? "border-status-success-border bg-status-success-bg/70"
                  : verification.verdict === "legacy-size-match" ||
                      verification.verdict === "unknown"
                    ? "border-status-warning-border bg-status-warning-bg/70"
                    : "border-status-danger-border bg-status-danger-bg/70",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  {verification.verdict === "match" ? (
                    <CheckCircle2
                      className="mt-0.5 h-5 w-5 shrink-0 text-status-success"
                      aria-hidden="true"
                    />
                  ) : verification.verdict === "legacy-size-match" ||
                    verification.verdict === "unknown" ? (
                    <AlertTriangle
                      className="mt-0.5 h-5 w-5 shrink-0 text-status-warning"
                      aria-hidden="true"
                    />
                  ) : (
                    <XCircle
                      className="mt-0.5 h-5 w-5 shrink-0 text-status-danger"
                      aria-hidden="true"
                    />
                  )}
                  <div className="space-y-1">
                    <h3 className="text-base font-semibold text-primary">
                      {verification.verdict === "match"
                        ? verification.etagFormat === "multipart"
                          ? "Verified Multipart ETag Match"
                          : "Verified Exact MD5 Match"
                        : verification.verdict === "legacy-size-match"
                          ? "Legacy Pre-Oct 2026 ETag (-s) — Byte Sizes Match"
                          : verification.verdict === "legacy-size-mismatch"
                            ? "Legacy ETag (-s) — Byte Size Mismatch"
                            : verification.verdict === "unknown"
                              ? "Non-Standard ETag Format"
                              : "Hash Mismatch Detected"}
                    </h3>
                    <p className="text-sm text-secondary">{verification.summary}</p>
                  </div>
                </div>
                <span className="font-mono text-xs tabular-nums text-muted">
                  Hashed in {formatLatencyMs(verification.elapsedMs)}
                </span>
              </div>

              {/* Side-by-side hash & byte comparison */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
                  <div className="text-xs font-medium text-muted">
                    {verification.etagFormat === "multipart"
                      ? `Computed Local Multipart ETag (${formatBytes(verification.usedPartSizeBytes ?? 0)} parts)`
                      : "Computed Local File MD5"}
                  </div>
                  <p className="mt-1 break-all font-mono text-xs font-semibold text-primary">
                    {verification.localMultipartEtag ?? verification.localWholeMd5}
                  </p>
                  {verification.localMultipartEtag && (
                    <p className="mt-2 break-all font-mono text-[11px] text-muted">
                      Whole-file MD5: {verification.localWholeMd5}
                    </p>
                  )}
                </div>

                <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
                  <div className="text-xs font-medium text-muted">
                    Remote Shelby S3 ETag ({verification.etagFormat})
                  </div>
                  <p className="mt-1 break-all font-mono text-xs font-semibold text-primary">
                    {verification.remoteEtagNormalized}
                  </p>
                  <p className="mt-2 font-mono text-[11px] tabular-nums text-secondary">
                    Local: {verification.localBytes.toLocaleString()} B · Remote:{" "}
                    {verification.remoteBytes.toLocaleString()} B (
                    {verification.bytesMatch ? "exact byte match" : "size mismatch"})
                  </p>
                </div>
              </div>

              {/* CLI Verification Guidance for Multipart / Legacy / Mismatch */}
              {(verification.etagFormat === "multipart" ||
                verification.etagFormat === "legacy-non-md5" ||
                verification.verdict !== "match") && (
                <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-primary">
                      Independent CLI Verification (rclone / SHA-256)
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyCli(rcloneVerifyCommand, "CLI verify command")}
                      className="inline-flex items-center gap-1.5 rounded border border-border-default bg-surface-1 px-2.5 py-1 text-xs font-medium text-primary hover:bg-surface-3"
                    >
                      {copiedSnippet === "CLI verify command" ? (
                        <Check className="h-3.5 w-3.5 text-status-success" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {copiedSnippet === "CLI verify command" ? "Copied" : "Copy CLI"}
                    </button>
                  </div>
                  <pre className="mt-2 overflow-x-auto rounded bg-surface-1 p-3 font-mono text-xs leading-relaxed text-secondary">
                    <code>{rcloneVerifyCommand}</code>
                  </pre>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right Column: Real Shelby Durability & Encryption Architecture Card */}
        <aside
          aria-labelledby="durability-heading"
          className="space-y-4 rounded-xl border border-border-subtle bg-surface-1 p-5 sm:p-6"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-accent-coral" aria-hidden="true" />
            <h2 id="durability-heading" className="text-base font-semibold text-primary">
              Shelby Durability &amp; Security
            </h2>
          </div>

          <p className="text-xs leading-relaxed text-secondary">
            Verified architectural properties of the Shelby Private Beta S3 Gateway at{" "}
            <code className="font-mono text-primary">{endpoint}</code>.
          </p>

          <div className="space-y-3">
            <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                <Lock className="h-4 w-4 text-accent-pink" aria-hidden="true" />
                Always-On SSE-S3 Encryption
              </div>
              <p className="mt-1 text-xs leading-relaxed text-secondary">
                {activeHead?.encryptionNote ??
                  "Every object is encrypted at rest using Shelby-managed AES-256 (SSE-S3). Customer-provided SSE-C and SSE-KMS headers are rejected."}
              </p>
              {activeHead && (
                <p className="mt-1.5 font-mono text-[11px] text-muted">
                  Observed: {activeHead.serverSideEncryption}
                </p>
              )}
            </div>

            <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                <Database className="h-4 w-4 text-accent-coral" aria-hidden="true" />
                Clay 10+6 Erasure Coding
              </div>
              <p className="mt-1 text-xs leading-relaxed text-secondary">
                {activeHead?.erasureCodingNote ??
                  "Objects are encoded into 10 data + 6 parity chunks across independent storage nodes (1.6× storage overhead), tolerating up to 6 simultaneous node failures without data loss."}
              </p>
            </div>

            <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                <KeyRound className="h-4 w-4 text-status-success" aria-hidden="true" />
                End-to-End Content-MD5
              </div>
              <p className="mt-1 text-xs leading-relaxed text-secondary">
                Shelby Studio computes real MD5 checksums on every upload and verifies single-part
                or multipart ETags locally in WebAssembly without transmitting your file again.
              </p>
            </div>
          </div>

          {/* Live x-amz-meta-* tags if HeadObject loaded */}
          {activeHead && (
            <div className="rounded-lg border border-border-subtle bg-surface-2 p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                <Info className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                User Metadata (x-amz-meta-*)
              </div>
              {Object.keys(activeHead.metadata).length > 0 ? (
                <dl className="mt-2 space-y-1.5 font-mono text-[11px]">
                  {Object.entries(activeHead.metadata).map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-2">
                      <dt className="text-muted">{k}</dt>
                      <dd className="truncate text-primary">{v}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="mt-1.5 text-xs text-muted">
                  No custom user metadata headers stored on this object.
                </p>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
