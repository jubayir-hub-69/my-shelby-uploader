"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  FileUp,
  FolderInput,
  HardDrive,
  Info,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { cn } from "@/lib/shelby/cn";
import { generateLargeUploadCommands } from "@/lib/shelby/snippets";
import {
  SHELBY_DEFAULT_ENDPOINT,
  SHELBY_MAX_KEY_BYTES,
  SHELBY_MAX_METADATA_BYTES,
  type RuntimeCapabilities,
  type ShelbyObjectItem,
  type SnippetContext,
} from "@/lib/shelby/types";
import {
  computeBrowserMultipartPlan,
  computeCountedStorageBytes,
  normalizePrefix,
  utf8ByteLength,
  validateUploadKey,
  validateUserMetadata,
} from "@/lib/shelby/validation";

import {
  calculateMetadataBytes,
  MetadataEditor,
  metadataEntriesToRecord,
  type MetadataEntry,
} from "./MetadataEditor";
import {
  formatBytes,
  formatSpeed,
  ShelbyUploadError,
  uploadFileToShelby,
  type UploadProgressEvent,
  type UploadResult,
} from "./multipart-client";

export interface UploadViewProps {
  bucket: string;
  currentPrefix: string;
  capabilities: RuntimeCapabilities;
  readOnly: boolean;
  onUploaded: (item: ShelbyObjectItem) => void;
  onOpenSnippets: (ctx: SnippetContext) => void;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
  onNavigateExplorer: (prefix?: string) => void;
}

type QueueItemStatus =
  | "queued"
  | "hashing"
  | "initializing"
  | "uploading"
  | "completing"
  | "succeeded"
  | "error"
  | "canceled";

interface QueueItemError {
  code: string;
  status: number;
  message: string;
  fix?: string;
  requestId?: string;
  cleanupAttempted?: boolean;
  cleanupSucceeded?: boolean;
}

interface QueuedUploadItem {
  id: string;
  file: File;
  relativeName: string;
  status: QueueItemStatus;
  progress: UploadProgressEvent | null;
  error: QueueItemError | null;
  result: UploadResult | null;
}

function buildFullObjectKey(prefix: string, relativeName: string): string {
  const cleanPrefix = normalizePrefix(prefix);
  const cleanName = relativeName.replace(/^\/+/, "");
  return cleanPrefix ? `${cleanPrefix}${cleanName}` : cleanName;
}

function isActiveStatus(status: QueueItemStatus): boolean {
  return (
    status === "hashing" ||
    status === "initializing" ||
    status === "uploading" ||
    status === "completing"
  );
}

function buildBoto3LargeUploadSnippet(params: {
  bucket: string;
  key: string;
  localFileName: string;
  recommendedChunkMiB: number;
}): string {
  return [
    "import os, boto3",
    "from botocore.config import Config",
    "from boto3.s3.transfer import TransferConfig",
    "",
    `s3 = boto3.client("s3", endpoint_url=${JSON.stringify(SHELBY_DEFAULT_ENDPOINT)}, region_name="default",`,
    '    aws_access_key_id=os.environ["SHELBY_ACCESS_KEY_ID"],',
    '    aws_secret_access_key=os.environ["SHELBY_SECRET_ACCESS_KEY"],',
    '    config=Config(s3={"addressing_style": "path"}, request_checksum_calculation="when_required"))',
    "",
    "s3.upload_file(",
    `    ${JSON.stringify(`./${params.localFileName}`)},`,
    `    ${JSON.stringify(params.bucket)},`,
    `    ${JSON.stringify(params.key)},`,
    `    Config=TransferConfig(multipart_chunksize=${params.recommendedChunkMiB} * 1024 * 1024),`,
    ")",
  ].join("\n");
}

function describeShelbyUploadError(err: QueueItemError): {
  title: string;
  summary: string;
  guidance: string;
} {
  if (err.status === 412 || err.code === "OBJECT_ALREADY_EXISTS") {
    return {
      title: "Object Already Exists (412 PreconditionFailed)",
      summary: err.message,
      guidance:
        err.fix ??
        "Create-Only (If-None-Match: *) prevented overwriting an existing key. Edit the destination key above or uncheck Create-Only mode, then click Retry.",
    };
  }
  if (
    err.code === "CHECKSUM_MISMATCH" ||
    err.code === "CLIENT_MD5_MISMATCH" ||
    err.code === "BadDigest"
  ) {
    return {
      title: "Checksum Verification Failed (400 BadDigest)",
      summary: err.message,
      guidance:
        err.fix ??
        "The Content-MD5 digest computed before upload did not match the bytes received by Shelby. Click Retry to re-transmit.",
    };
  }
  if (
    err.code === "STORAGE_QUOTA_OR_SIZE_EXCEEDED" ||
    err.code === "EntityTooLarge"
  ) {
    return {
      title: "Storage Quota or Size Limit Exceeded (400 EntityTooLarge)",
      summary: err.message,
      guidance:
        err.fix ??
        "Free-tier buckets cap counted storage at 10 GiB (minimum 10 MiB per object/part), and single PUTs/parts cannot exceed 5 GiB. Free space in Explorer or upgrade at console.shelby.xyz.",
    };
  }
  if (err.status === 401 || err.code === "SHELBY_AUTH_ERROR") {
    return {
      title: "Shelby Authentication Rejected (401 Unauthorized)",
      summary: err.message,
      guidance:
        err.fix ??
        "Verify SHELBY_ACCESS_KEY_ID (starts with SHLB…), SHELBY_SECRET_ACCESS_KEY, and ensure host clock skew is under 15 minutes.",
    };
  }
  if (
    err.status === 403 ||
    err.code === "BUCKET_ACCESS_DENIED" ||
    err.code === "READ_ONLY_MODE"
  ) {
    return {
      title: "Access Denied or Read-Only Mode (403 Forbidden)",
      summary: err.message,
      guidance:
        err.fix ??
        "Ensure SHELBY_STUDIO_READ_ONLY is not enabled and that your access key has write access to this bucket in console.shelby.xyz.",
    };
  }
  return {
    title: `${err.code}${err.status ? ` (HTTP ${err.status})` : ""}`,
    summary: err.message,
    guidance: err.fix ?? "Review the error details and click Retry.",
  };
}

interface LargeFileGuidanceCardProps {
  bucket: string;
  targetKey: string;
  file: File;
  capabilities: RuntimeCapabilities;
  onOpenSnippets: (ctx: SnippetContext) => void;
  onNotify: UploadViewProps["onNotify"];
}

function LargeFileGuidanceCard({
  bucket,
  targetKey,
  file,
  capabilities,
  onOpenSnippets,
  onNotify,
}: LargeFileGuidanceCardProps) {
  const [activeTool, setActiveTool] = useState<"aws" | "rclone" | "boto3">("aws");
  const [copiedTool, setCopiedTool] = useState<string | null>(null);

  const isVercelCap = !capabilities.multipartSupported;
  const commands = generateLargeUploadCommands({
    bucket,
    key: targetKey || file.name,
    localFileName: file.name,
    fileSizeBytes: file.size,
  });

  const boto3Snippet = buildBoto3LargeUploadSnippet({
    bucket,
    key: targetKey || file.name,
    localFileName: file.name,
    recommendedChunkMiB: commands.recommendedChunkMiB,
  });

  const activeCode =
    activeTool === "aws"
      ? commands.awsCli
      : activeTool === "rclone"
        ? commands.rclone
        : boto3Snippet;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeCode);
      setCopiedTool(activeTool);
      onNotify({
        kind: "success",
        title: "Upload command copied",
        description: `Copied ${activeTool === "aws" ? "AWS CLI" : activeTool} command for ${file.name}.`,
      });
      setTimeout(() => {
        setCopiedTool((curr) => (curr === activeTool ? null : curr));
      }, 2000);
    } catch {
      onNotify({
        kind: "danger",
        title: "Clipboard unavailable",
        description: "Select and copy the command manually.",
      });
    }
  };

  return (
    <div className="mt-3 rounded-xl border border-status-warning-border bg-status-warning-bg/70 p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <Terminal
            className="mt-0.5 size-4 shrink-0 text-status-warning"
            aria-hidden="true"
          />
          <div>
            <p className="text-xs font-semibold text-status-warning">
              {isVercelCap
                ? `Exceeds Vercel's ${formatBytes(capabilities.maxSingleUploadBytes)} Browser Upload Cap`
                : `Exceeds ${formatBytes(capabilities.maxBrowserMultipartBytes)} Browser Multipart Ceiling`}
            </p>
            <p className="mt-0.5 text-xs text-secondary">
              {isVercelCap
                ? "Vercel Serverless limits HTTP request bodies to 4.5 MB, while Shelby requires multipart parts >= 5 MiB (>= 10 MiB recommended) and has no browser CORS / presigned PUT. Upload directly via CLI/SDK below, or self-host Shelby Studio on Node.js / Docker for multipart uploads up to 187.5 GiB."
                : `Browser proxy multipart uploads cap parts at 64 MiB × 3,000 parts (187.5 GiB). Upload directly to Shelby using ${commands.recommendedChunkMiB} MiB parts (up to 1.5 TiB within Shelby's 3,000-part limit).`}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() =>
            onOpenSnippets({
              bucket,
              key: targetKey || file.name,
              filename: file.name,
              contentType: file.type || undefined,
            })
          }
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border-default bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
        >
          <Code2 className="size-3.5 text-accent-pink" aria-hidden="true" />
          Open Snippets
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded-lg border border-border-subtle bg-surface-2 p-0.5">
          {(
            [
              { id: "aws", label: "aws s3 cp" },
              { id: "rclone", label: "rclone" },
              { id: "boto3", label: "boto3" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTool(tab.id)}
              aria-pressed={activeTool === tab.id}
              className={cn(
                "rounded-md px-2.5 py-1 font-mono text-xs transition-colors",
                activeTool === tab.id
                  ? "bg-accent-pink font-semibold text-accent-pink-ink"
                  : "text-secondary hover:bg-surface-3 hover:text-primary",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-2 px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
        >
          {copiedTool === activeTool ? (
            <>
              <Check className="size-3.5 text-status-success" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="size-3.5" aria-hidden="true" />
              Copy Command
            </>
          )}
        </button>
      </div>

      <pre className="mt-2 overflow-x-auto rounded-lg border border-border-subtle bg-surface-1 p-3 font-mono text-[11px] leading-relaxed text-primary">
        <code>{activeCode}</code>
      </pre>
    </div>
  );
}

export function UploadView({
  bucket,
  currentPrefix,
  capabilities,
  readOnly,
  onUploaded,
  onOpenSnippets,
  onNotify,
  onNavigateExplorer,
}: UploadViewProps): React.JSX.Element {
  const prefixInputId = useId();
  const prefixHelpId = useId();
  const createOnlyId = useId();
  const filePickerId = useId();
  const readOnlyNoticeId = useId();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nextQueueIdRef = useRef(1);
  const dragDepthRef = useRef(0);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());

  // prefixOverride === null automatically follows Explorer's currentPrefix
  const [prefixOverride, setPrefixOverride] = useState<string | null>(null);
  const [createOnly, setCreateOnly] = useState(false);
  const [metadataEntries, setMetadataEntries] = useState<MetadataEntry[]>([]);
  const [metadataExpanded, setMetadataExpanded] = useState(false);
  const [queue, setQueue] = useState<QueuedUploadItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const queueRef = useRef<QueuedUploadItem[]>(queue);
  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const rawPrefix = prefixOverride ?? currentPrefix;
  const normalizedDestPrefix = normalizePrefix(rawPrefix);
  const prefixHasDotSegment =
    rawPrefix.trim().length > 0 &&
    rawPrefix
      .trim()
      .split("/")
      .some((seg) => seg === "." || seg === "..");

  const metadataRecord = metadataEntriesToRecord(metadataEntries);
  const metadataValidation = validateUserMetadata(metadataRecord);
  const metadataBytes = calculateMetadataBytes(metadataEntries);
  const activeMetadataCount = Object.keys(metadataRecord).length;

  // Abort any in-flight uploads cleanly if UploadView unmounts so multipart parts don't leak
  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  const fileExceedsBrowserCapability = (fileSize: number): boolean => {
    if (fileSize <= capabilities.maxSingleUploadBytes) return false;
    if (!capabilities.multipartSupported) return true;
    return fileSize > capabilities.maxBrowserMultipartBytes;
  };

  const addFilesToQueue = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const newItems: QueuedUploadItem[] = incoming.map((file) => {
      const id = `upload-${nextQueueIdRef.current}`;
      nextQueueIdRef.current += 1;
      return {
        id,
        file,
        relativeName: file.name,
        status: "queued",
        progress: null,
        error: null,
        result: null,
      };
    });

    setQueue((prev) => [...prev, ...newItems]);

    const oversizedCount = newItems.filter((item) =>
      fileExceedsBrowserCapability(item.file.size),
    ).length;
    if (oversizedCount > 0) {
      onNotify({
        kind: "warning",
        title: `${oversizedCount} file${oversizedCount > 1 ? "s" : ""} exceed browser upload cap`,
        description:
          "Copy the pre-filled AWS CLI, rclone, or boto3 command directly from the queue card.",
      });
    }
  };

  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (readOnly) {
      onNotify({
        kind: "warning",
        title: "Read-Only Mode Active",
        description:
          "Uploads are disabled while SHELBY_STUDIO_READ_ONLY=true.",
      });
      event.target.value = "";
      return;
    }
    if (event.target.files) {
      addFilesToQueue(event.target.files);
    }
    event.target.value = "";
  };

  const handleOpenPicker = () => {
    if (readOnly) {
      onNotify({
        kind: "warning",
        title: "Read-Only Mode Active",
        description:
          "Uploads are blocked by SHELBY_STUDIO_READ_ONLY=true.",
      });
      return;
    }
    fileInputRef.current?.click();
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (readOnly) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!readOnly) {
      event.dataTransfer.dropEffect = "copy";
    }
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);

    if (readOnly) {
      onNotify({
        kind: "warning",
        title: "Read-Only Mode Active",
        description: "Uploads are disabled while SHELBY_STUDIO_READ_ONLY=true.",
      });
      return;
    }

    if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      addFilesToQueue(event.dataTransfer.files);
    }
  };

  const updateItem = (
    id: string,
    updater: (item: QueuedUploadItem) => QueuedUploadItem,
  ) => {
    setQueue((prev) => prev.map((item) => (item.id === id ? updater(item) : item)));
  };

  const startSingleItemUpload = async (item: QueuedUploadItem) => {
    if (readOnly) {
      onNotify({
        kind: "warning",
        title: "Read-Only Mode Active",
        description: "Uploads are disabled while SHELBY_STUDIO_READ_ONLY=true.",
      });
      return;
    }
    if (isActiveStatus(item.status)) return;
    if (fileExceedsBrowserCapability(item.file.size)) return;

    const fullKey = buildFullObjectKey(rawPrefix, item.relativeName);
    const keyValidation = validateUploadKey(fullKey);
    if (!keyValidation.ok) {
      onNotify({
        kind: "danger",
        title: "Invalid Object Key",
        description: keyValidation.error,
      });
      return;
    }

    if (!metadataValidation.ok) {
      onNotify({
        kind: "danger",
        title: "Invalid Custom Metadata",
        description: metadataValidation.error,
      });
      return;
    }

    const controller = new AbortController();
    controllersRef.current.set(item.id, controller);

    updateItem(item.id, (curr) => ({
      ...curr,
      status:
        curr.file.size <= capabilities.maxSingleUploadBytes
          ? "hashing"
          : "initializing",
      progress: {
        phase:
          curr.file.size <= capabilities.maxSingleUploadBytes
            ? "hashing"
            : "initializing",
        loadedBytes: 0,
        totalBytes: curr.file.size,
        percent: 0,
      },
      error: null,
      result: null,
    }));

    try {
      const result = await uploadFileToShelby({
        file: item.file,
        bucket,
        key: keyValidation.key,
        metadata: metadataValidation.normalized,
        createOnly,
        capabilities,
        signal: controller.signal,
        onProgress: (progress) => {
          updateItem(item.id, (curr) => ({
            ...curr,
            status: progress.phase,
            progress,
          }));
        },
      });

      controllersRef.current.delete(item.id);
      updateItem(item.id, (curr) => ({
        ...curr,
        status: "succeeded",
        progress: {
          phase: "uploading",
          loadedBytes: curr.file.size,
          totalBytes: curr.file.size,
          percent: 100,
        },
        error: null,
        result,
      }));

      onUploaded(result.item);
      onNotify({
        kind: "success",
        title: `Uploaded ${result.item.name}`,
        description:
          result.mode === "multipart"
            ? `Committed via ${result.item.partCount ?? "?"}-part multipart upload to s3://${bucket}/${result.item.key}`
            : `Committed with verified Content-MD5 to s3://${bucket}/${result.item.key}`,
      });
    } catch (err) {
      controllersRef.current.delete(item.id);
      const uploadErr =
        err instanceof ShelbyUploadError
          ? err
          : new ShelbyUploadError({
              code: "UPLOAD_FAILED",
              message: err instanceof Error ? err.message : "Upload failed.",
              status: 0,
            });

      if (uploadErr.aborted) {
        updateItem(item.id, (curr) => ({
          ...curr,
          status: "canceled",
          error: uploadErr.cleanupAttempted
            ? {
                code: "UPLOAD_ABORTED",
                status: 0,
                message: uploadErr.cleanupSucceeded
                  ? "Upload canceled and incomplete multipart parts were aborted cleanly."
                  : "Upload canceled. Multipart abort request could not be confirmed.",
                cleanupAttempted: true,
                cleanupSucceeded: uploadErr.cleanupSucceeded,
              }
            : null,
        }));
        onNotify({
          kind: "info",
          title: `Canceled ${item.file.name}`,
          description: uploadErr.cleanupAttempted
            ? uploadErr.cleanupSucceeded
              ? "Server aborted incomplete multipart parts."
              : "Could not confirm multipart cleanup."
            : undefined,
        });
        return;
      }

      updateItem(item.id, (curr) => ({
        ...curr,
        status: "error",
        error: {
          code: uploadErr.code,
          status: uploadErr.status,
          message: uploadErr.message,
          fix: uploadErr.fix,
          requestId: uploadErr.requestId,
          cleanupAttempted: uploadErr.cleanupAttempted,
          cleanupSucceeded: uploadErr.cleanupSucceeded,
        },
      }));

      onNotify({
        kind: "danger",
        title: `Upload failed: ${item.file.name}`,
        description: uploadErr.message,
      });
    }
  };

  const handleCancelItem = (id: string) => {
    const controller = controllersRef.current.get(id);
    if (controller) {
      controller.abort();
    }
  };

  const handleRemoveItem = (id: string) => {
    const controller = controllersRef.current.get(id);
    if (controller) {
      controller.abort();
      controllersRef.current.delete(id);
    }
    setQueue((prev) => prev.filter((item) => item.id !== id));
  };

  const readyItems = queue.filter((item) => {
    if (item.status !== "queued" && item.status !== "canceled" && item.status !== "error") {
      return false;
    }
    if (fileExceedsBrowserCapability(item.file.size)) return false;
    const keyCheck = validateUploadKey(
      buildFullObjectKey(rawPrefix, item.relativeName),
    );
    return keyCheck.ok;
  });

  const activeCount = queue.filter((item) => isActiveStatus(item.status)).length;
  const succeededCount = queue.filter((item) => item.status === "succeeded").length;

  const handleUploadAllReady = async () => {
    if (readOnly) {
      onNotify({
        kind: "warning",
        title: "Read-Only Mode Active",
        description: "Uploads are disabled while SHELBY_STUDIO_READ_ONLY=true.",
      });
      return;
    }
    if (!metadataValidation.ok) {
      onNotify({
        kind: "danger",
        title: "Fix Metadata Before Uploading",
        description: metadataValidation.error,
      });
      return;
    }
    // Sequential queue orchestration keeps browser memory & Shelby concurrency predictable;
    // re-reads queueRef so items removed or renamed mid-batch always stay accurate.
    const targetIds = readyItems.map((item) => item.id);
    for (const id of targetIds) {
      const latest = queueRef.current.find((entry) => entry.id === id);
      if (!latest) continue;
      if (
        latest.status !== "queued" &&
        latest.status !== "canceled" &&
        latest.status !== "error"
      ) {
        continue;
      }
      await startSingleItemUpload(latest);
    }
  };

  const handleClearCompleted = () => {
    setQueue((prev) => prev.filter((item) => item.status !== "succeeded"));
  };

  const handleClearIdleQueue = () => {
    setQueue((prev) => prev.filter((item) => isActiveStatus(item.status)));
  };

  const canRunBatch =
    !readOnly &&
    readyItems.length > 0 &&
    metadataValidation.ok &&
    activeCount === 0;

  return (
    <section
      aria-label="Universal Shelby Uploader"
      className="mx-auto w-full max-w-5xl space-y-5"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-primary">
              Upload to Shelby
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface-2 px-2.5 py-0.5 font-mono text-xs text-secondary">
              <HardDrive className="size-3 text-accent-pink" aria-hidden="true" />
              {bucket}
            </span>
          </div>
          <p className="mt-1 text-sm text-secondary">
            Client-side WASM MD5 integrity check before transmit, verified server-side{" "}
            <code className="font-mono text-xs text-primary">Content-MD5</code>, and
            automatic multipart chunking with guaranteed abort cleanup.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateExplorer(normalizedDestPrefix || undefined)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-2 px-3 py-2 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Back to Explorer
        </button>
      </div>

      {/* Read-Only Banner */}
      {readOnly && (
        <div
          id={readOnlyNoticeId}
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-status-warning-border bg-status-warning-bg px-4 py-3 text-sm text-status-warning"
        >
          <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Read-Only Mode Enabled</p>
            <p className="mt-0.5 text-xs">
              <code className="font-mono">SHELBY_STUDIO_READ_ONLY=true</code> is active.
              All write and multipart endpoints return HTTP 403. You can still preview key
              validation and generate CLI/SDK upload commands below.
            </p>
          </div>
        </div>
      )}

      {/* Runtime Capability Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border-subtle bg-surface-2 px-3.5 py-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">
            Single-Part Cap
          </p>
          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-primary">
            {formatBytes(capabilities.maxSingleUploadBytes)}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">
            {capabilities.runtimeMode === "vercel"
              ? "Vercel 4.5 MB function limit margin"
              : "Direct PutObject w/ atomic If-None-Match"}
          </p>
        </div>

        <div className="rounded-xl border border-border-subtle bg-surface-2 px-3.5 py-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">
            Browser Multipart
          </p>
          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-primary">
            {capabilities.multipartSupported
              ? `Up to ${formatBytes(capabilities.maxBrowserMultipartBytes)}`
              : "CLI / SDK Only on Vercel"}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">
            {capabilities.multipartSupported
              ? "10–64 MiB parts · <= 3,000 parts · 2× concurrency"
              : "Self-host on Node.js / Docker for multipart"}
          </p>
        </div>

        <div className="rounded-xl border border-border-subtle bg-surface-2 px-3.5 py-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">
            Shelby Storage Rules
          </p>
          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-primary">
            10 MiB Min · 958 B Key
          </p>
          <p className="mt-0.5 text-[11px] text-muted">
            SSE-S3 at rest · Clay 10+6 · No &quot;.&quot;/&quot;..&quot; segments
          </p>
        </div>
      </div>

      {/* Destination & Upload Options */}
      <div className="rounded-2xl border border-border-subtle bg-surface-2 p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Destination Prefix */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={prefixInputId}
                className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-secondary"
              >
                <FolderInput className="size-3.5 text-accent-pink" aria-hidden="true" />
                Destination Prefix
              </label>
              {prefixOverride !== null && prefixOverride !== currentPrefix && (
                <button
                  type="button"
                  onClick={() => setPrefixOverride(null)}
                  className="text-xs font-medium text-accent-pink hover:underline"
                >
                  Sync to Explorer ({currentPrefix || "root"})
                </button>
              )}
            </div>

            <div className="mt-1.5 flex items-center rounded-xl border border-border-default bg-surface-1 focus-within:border-accent-pink">
              <span
                className="select-none border-r border-border-subtle px-3 py-2 font-mono text-xs text-muted"
                aria-hidden="true"
              >
                s3://{bucket}/
              </span>
              <input
                id={prefixInputId}
                type="text"
                value={rawPrefix}
                onChange={(e) => setPrefixOverride(e.target.value)}
                placeholder="datasets/v1/ (optional)"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={prefixHasDotSegment ? "true" : undefined}
                aria-describedby={prefixHelpId}
                className="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-xs text-primary placeholder:text-muted/70 focus:outline-none"
              />
            </div>

            <p
              id={prefixHelpId}
              className={cn(
                "mt-1.5 text-xs",
                prefixHasDotSegment ? "text-status-danger" : "text-muted",
              )}
            >
              {prefixHasDotSegment
                ? "Prefix cannot contain '.' or '..' segments — Shelby cannot presign dot-segment keys."
                : normalizedDestPrefix
                  ? `Files will upload under "${normalizedDestPrefix}<filename>".`
                  : "Leave blank to upload to the bucket root."}
            </p>
          </div>

          {/* Create-Only Checkbox */}
          <div className="rounded-xl border border-border-subtle bg-surface-1 p-3.5">
            <div className="flex items-start gap-2.5">
              <input
                id={createOnlyId}
                type="checkbox"
                checked={createOnly}
                onChange={(e) => setCreateOnly(e.target.checked)}
                className="mt-0.5 size-4 shrink-0 rounded border-border-default"
              />
              <div className="min-w-0">
                <label
                  htmlFor={createOnlyId}
                  className="flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-primary"
                >
                  <ShieldCheck
                    className="size-4 shrink-0 text-accent-pink"
                    aria-hidden="true"
                  />
                  Create-Only Mode{" "}
                  <code className="font-mono text-xs font-normal text-secondary">
                    (If-None-Match: *)
                  </code>
                </label>
                <p className="mt-1 text-xs leading-relaxed text-secondary">
                  <strong className="font-medium text-primary">Single-part:</strong>{" "}
                  Atomic <code className="font-mono text-[11px]">If-None-Match: *</code>{" "}
                  enforced by Shelby (returns <code className="font-mono text-[11px]">412</code>{" "}
                  if key exists).{" "}
                  <strong className="font-medium text-primary">Multipart:</strong>{" "}
                  Fast-fail <code className="font-mono text-[11px]">HeadObject</code>{" "}
                  pre-check before uploading parts (narrow race window if another writer
                  targets the exact key concurrently).
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Collapsible Metadata Editor Toggle */}
        <div className="mt-4 border-t border-border-subtle pt-3.5">
          <button
            type="button"
            onClick={() => setMetadataExpanded((prev) => !prev)}
            aria-expanded={metadataExpanded}
            className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-primary transition-colors hover:bg-surface-3/60"
          >
            <span className="flex items-center gap-2">
              Custom Metadata (x-amz-meta-*) &amp; AI/ML Presets
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 font-mono text-[11px] font-normal tabular-nums",
                  !metadataValidation.ok
                    ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                    : activeMetadataCount > 0
                      ? "border-border-default bg-accent-tint text-primary"
                      : "border-border-subtle bg-surface-1 text-muted",
                )}
              >
                {activeMetadataCount} header{activeMetadataCount === 1 ? "" : "s"} ·{" "}
                {metadataBytes}/{SHELBY_MAX_METADATA_BYTES} B
              </span>
            </span>
            {metadataExpanded ? (
              <ChevronUp className="size-4 text-muted" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-4 text-muted" aria-hidden="true" />
            )}
          </button>

          {metadataExpanded && (
            <div className="mt-3">
              <MetadataEditor
                entries={metadataEntries}
                onChange={setMetadataEntries}
                disabled={activeCount > 0}
              />
            </div>
          )}
        </div>
      </div>

      {/* Drag-and-Drop Zone */}
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "rounded-2xl border-2 border-dashed p-6 text-center transition-colors sm:p-8",
          readOnly
            ? "border-border-subtle bg-surface-1/60 opacity-75"
            : isDragging
              ? "border-accent-pink bg-accent-tint"
              : "border-border-default bg-surface-1 hover:border-accent-pink/70",
        )}
      >
        <input
          ref={fileInputRef}
          id={filePickerId}
          type="file"
          multiple
          onChange={handleFileInputChange}
          className="visually-hidden"
          aria-label="Choose files to upload to Shelby"
        />

        <div className="mx-auto flex size-12 items-center justify-center rounded-2xl border border-border-subtle bg-surface-2 text-accent-pink">
          <FileUp className="size-6" aria-hidden="true" />
        </div>

        <h2 className="mt-3 text-base font-semibold text-primary">
          {isDragging ? "Drop files to stage in queue" : "Drop files here to upload"}
        </h2>
        <p className="mx-auto mt-1 max-w-xl text-xs text-secondary">
          Select one or multiple files. Keys are validated live against Shelby&apos;s{" "}
          <span className="font-mono">958 B</span> limit and dot-segment restrictions
          before a single byte leaves your browser.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={handleOpenPicker}
            aria-disabled={readOnly ? "true" : undefined}
            aria-describedby={readOnly ? readOnlyNoticeId : undefined}
            className={cn(
              "inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors",
              readOnly
                ? "cursor-not-allowed bg-surface-3 text-muted"
                : "bg-accent-pink text-accent-pink-ink hover:bg-accent-pink-hover",
            )}
          >
            <Upload className="size-4" aria-hidden="true" />
            Select Files
          </button>

          <button
            type="button"
            onClick={() =>
              onOpenSnippets({
                bucket,
                prefix: normalizedDestPrefix || undefined,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-border-default bg-surface-2 px-3.5 py-2.5 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
          >
            <Code2 className="size-4 text-accent-pink" aria-hidden="true" />
            CLI / SDK Snippets
          </button>
        </div>
      </div>

      {/* Queue Panel */}
      {queue.length > 0 && (
        <div className="rounded-2xl border border-border-subtle bg-surface-2 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-3.5">
            <div>
              <h2 className="text-sm font-semibold text-primary">
                Upload Queue{" "}
                <span className="font-mono text-xs font-normal tabular-nums text-muted">
                  ({queue.length} file{queue.length === 1 ? "" : "s"}
                  {activeCount > 0 ? ` · ${activeCount} active` : ""}
                  {succeededCount > 0 ? ` · ${succeededCount} committed` : ""})
                </span>
              </h2>
              <p className="mt-0.5 text-xs text-muted">
                Edit any target key inline before uploading. Multipart uploads abort
                incomplete parts automatically on cancel, error, or tab close.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {succeededCount > 0 && (
                <button
                  type="button"
                  onClick={handleClearCompleted}
                  className="rounded-lg border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-secondary transition-colors hover:bg-surface-3 hover:text-primary"
                >
                  Clear Completed
                </button>
              )}

              {activeCount === 0 && (
                <button
                  type="button"
                  onClick={handleClearIdleQueue}
                  className="rounded-lg border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-secondary transition-colors hover:border-status-danger-border hover:bg-status-danger-bg hover:text-status-danger"
                >
                  Clear Queue
                </button>
              )}

              <button
                type="button"
                onClick={handleUploadAllReady}
                aria-disabled={readOnly || !canRunBatch ? "true" : undefined}
                aria-describedby={readOnly ? readOnlyNoticeId : undefined}
                disabled={!readOnly && !canRunBatch}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors",
                  canRunBatch
                    ? "bg-accent-pink text-accent-pink-ink hover:bg-accent-pink-hover"
                    : "cursor-not-allowed bg-surface-3 text-muted",
                )}
              >
                <Play className="size-3.5" aria-hidden="true" />
                Upload Ready ({readyItems.length})
              </button>
            </div>
          </div>

          <ul className="mt-4 space-y-3.5" aria-label="Queued uploads">
            {queue.map((item) => {
              const fullKey = buildFullObjectKey(rawPrefix, item.relativeName);
              const keyValidation = validateUploadKey(fullKey);
              const keyBytes = utf8ByteLength(fullKey);
              const oversized = fileExceedsBrowserCapability(item.file.size);
              const isMultipartPlan =
                !oversized && item.file.size > capabilities.maxSingleUploadBytes;
              const multipartPlan = isMultipartPlan
                ? computeBrowserMultipartPlan(item.file.size)
                : null;
              const plannedPartCount =
                multipartPlan && multipartPlan.ok ? multipartPlan.totalParts : 1;
              const estimatedCountedBytes = computeCountedStorageBytes(
                item.file.size,
                plannedPartCount,
              );

              const active = isActiveStatus(item.status);
              const keyInputId = `upload-key-${item.id}`;
              const keyMsgId = `upload-key-msg-${item.id}`;
              const canStartItem =
                !readOnly &&
                !oversized &&
                !active &&
                item.status !== "succeeded" &&
                keyValidation.ok &&
                metadataValidation.ok;

              const progressState: "default" | "success" | "warning" | "danger" =
                item.status === "succeeded"
                  ? "success"
                  : item.status === "error"
                    ? "danger"
                    : item.status === "canceled"
                      ? "warning"
                      : "default";

              const isIndeterminate =
                item.status === "initializing" || item.status === "completing";

              const errorDisplay = item.error
                ? describeShelbyUploadError(item.error)
                : null;

              return (
                <li
                  key={item.id}
                  className="rounded-xl border border-border-subtle bg-surface-1 p-3.5 sm:p-4"
                >
                  {/* Top metadata row */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-primary">
                          {item.file.name}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-secondary">
                          {formatBytes(item.file.size)}
                        </span>
                        <span
                          className="rounded-full border border-border-subtle bg-surface-2 px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted"
                          title="Shelby counts each object and each multipart part as at least 10 MiB"
                        >
                          Counted: {formatBytes(estimatedCountedBytes)}
                        </span>

                        {oversized ? (
                          <span className="rounded-full border border-status-warning-border bg-status-warning-bg px-2 py-0.5 text-[11px] font-medium text-status-warning">
                            CLI / SDK Required
                          </span>
                        ) : isMultipartPlan && multipartPlan?.ok ? (
                          <span className="rounded-full border border-status-info-border bg-status-info-bg px-2 py-0.5 font-mono text-[11px] tabular-nums text-status-info">
                            Multipart · {multipartPlan.totalParts} ×{" "}
                            {Math.round(multipartPlan.partSize / (1024 * 1024))} MiB
                          </span>
                        ) : (
                          <span className="rounded-full border border-border-subtle bg-surface-2 px-2 py-0.5 text-[11px] text-secondary">
                            Single-Part · Content-MD5
                          </span>
                        )}
                      </div>

                      {/* Editable relative key & live validation */}
                      <div className="mt-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor={keyInputId}
                            className="text-[11px] font-medium uppercase tracking-wide text-muted"
                          >
                            Destination Object Key
                          </label>
                          <span
                            className={cn(
                              "font-mono text-[11px] tabular-nums",
                              keyBytes > SHELBY_MAX_KEY_BYTES
                                ? "font-semibold text-status-danger"
                                : "text-muted",
                            )}
                          >
                            {keyBytes} / {SHELBY_MAX_KEY_BYTES} UTF-8 B
                          </span>
                        </div>

                        <div
                          className={cn(
                            "mt-1 flex items-center rounded-lg border bg-surface-2 focus-within:border-accent-pink",
                            !keyValidation.ok
                              ? "border-status-danger-border"
                              : "border-border-subtle",
                          )}
                        >
                          {normalizedDestPrefix && (
                            <span
                              className="max-w-[40%] shrink-0 truncate border-r border-border-subtle bg-surface-3/60 px-2.5 py-1.5 font-mono text-xs text-muted"
                              title={normalizedDestPrefix}
                            >
                              {normalizedDestPrefix}
                            </span>
                          )}
                          <input
                            id={keyInputId}
                            type="text"
                            value={item.relativeName}
                            onChange={(e) =>
                              updateItem(item.id, (curr) => ({
                                ...curr,
                                relativeName: e.target.value,
                              }))
                            }
                            disabled={active || item.status === "succeeded"}
                            spellCheck={false}
                            autoComplete="off"
                            aria-invalid={!keyValidation.ok ? "true" : undefined}
                            aria-describedby={keyMsgId}
                            className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 font-mono text-xs text-primary focus:outline-none disabled:opacity-65"
                          />
                        </div>

                        <p
                          id={keyMsgId}
                          className={cn(
                            "mt-1 text-xs",
                            !keyValidation.ok
                              ? "font-medium text-status-danger"
                              : "text-muted",
                          )}
                        >
                          {!keyValidation.ok ? (
                            <span className="inline-flex items-center gap-1">
                              <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                              {keyValidation.error}
                            </span>
                          ) : (
                            <span className="font-mono text-[11px]">
                              s3://{bucket}/{keyValidation.key}
                            </span>
                          )}
                        </p>
                      </div>
                    </div>

                    {/* Per-file action buttons */}
                    <div className="flex shrink-0 items-center gap-1.5">
                      {active ? (
                        <button
                          type="button"
                          onClick={() => handleCancelItem(item.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-status-danger-border bg-status-danger-bg px-2.5 py-1.5 text-xs font-medium text-status-danger transition-colors hover:opacity-90"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                          Cancel
                        </button>
                      ) : item.status === "succeeded" ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const parent = item.result?.item.key.includes("/")
                                ? item.result.item.key.slice(
                                    0,
                                    item.result.item.key.lastIndexOf("/") + 1,
                                  )
                                : undefined;
                              onNavigateExplorer(parent);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-border-default bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-surface-3"
                          >
                            View in Explorer
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(item.id)}
                            aria-label={`Remove ${item.file.name} from queue`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-muted transition-colors hover:bg-surface-3 hover:text-primary"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </button>
                        </>
                      ) : (
                        <>
                          {!oversized && (
                            <button
                              type="button"
                              onClick={() => startSingleItemUpload(item)}
                              aria-disabled={
                                readOnly || !canStartItem ? "true" : undefined
                              }
                              aria-describedby={
                                readOnly ? readOnlyNoticeId : undefined
                              }
                              disabled={!readOnly && !canStartItem}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors",
                                canStartItem
                                  ? "bg-accent-pink text-accent-pink-ink hover:bg-accent-pink-hover"
                                  : "cursor-not-allowed bg-surface-3 text-muted",
                              )}
                            >
                              {item.status === "error" || item.status === "canceled" ? (
                                <>
                                  <RefreshCw className="size-3.5" aria-hidden="true" />
                                  Retry
                                </>
                              ) : (
                                <>
                                  <Upload className="size-3.5" aria-hidden="true" />
                                  Upload
                                </>
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(item.id)}
                            aria-label={`Remove ${item.file.name} from queue`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-muted transition-colors hover:border-status-danger-border hover:bg-status-danger-bg hover:text-status-danger"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Native Progress Bar */}
                  {(active || item.status === "succeeded" || item.status === "error") && (
                    <div className="mt-3 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-secondary">
                          {item.status === "hashing" &&
                            `Computing Content-MD5 (${formatBytes(item.progress?.hashedBytes ?? 0)} / ${formatBytes(item.file.size)})…`}
                          {item.status === "initializing" &&
                            "Creating Shelby multipart session…"}
                          {item.status === "uploading" &&
                            (item.progress?.totalParts
                              ? `Uploading part ${Math.min((item.progress.completedParts ?? 0) + 1, item.progress.totalParts)} of ${item.progress.totalParts} (${formatBytes(item.progress.loadedBytes)} / ${formatBytes(item.progress.totalBytes)})`
                              : item.progress &&
                                  item.progress.totalBytes > 0 &&
                                  item.progress.loadedBytes >= item.progress.totalBytes
                                ? "Verifying Content-MD5 & confirming HeadObject with Shelby…"
                                : `Uploading (${formatBytes(item.progress?.loadedBytes ?? 0)} / ${formatBytes(item.file.size)})`)}
                          {item.status === "completing" &&
                            "Finalizing multipart assembly & HeadObject confirm…"}
                          {item.status === "succeeded" && "Committed · Indexing"}
                          {item.status === "error" && "Transfer failed"}
                        </span>

                        <span className="font-mono text-xs tabular-nums text-muted">
                          {item.status === "uploading" &&
                          item.progress?.speedBytesPerSec
                            ? `${formatSpeed(item.progress.speedBytesPerSec)} · `
                            : ""}
                          {isIndeterminate
                            ? "Working…"
                            : `${item.progress?.percent ?? (item.status === "succeeded" ? 100 : 0)}%`}
                        </span>
                      </div>

                      <progress
                        className="shelby-progress"
                        data-state={progressState}
                        value={
                          isIndeterminate
                            ? undefined
                            : item.status === "hashing"
                              ? item.progress?.hashedBytes ?? 0
                              : item.status === "succeeded"
                                ? item.file.size || 1
                                : item.progress?.loadedBytes ?? 0
                        }
                        max={item.file.size || 1}
                        aria-label={`Upload progress for ${item.file.name}`}
                      />
                    </div>
                  )}

                  {/* Success summary card */}
                  {item.status === "succeeded" && item.result && (
                    <div className="mt-3 flex flex-wrap items-start justify-between gap-2 rounded-lg border border-status-success-border bg-status-success-bg px-3 py-2 text-xs text-status-success">
                      <div className="flex items-start gap-2">
                        <CheckCircle2
                          className="mt-0.5 size-4 shrink-0"
                          aria-hidden="true"
                        />
                        <div className="space-y-0.5">
                          <p className="font-semibold">
                            Committed to Shelby ({item.result.mode === "multipart" ? `Multipart · ${item.result.item.partCount ?? "?"} parts` : "Single-Part · Content-MD5 verified"})
                          </p>
                          <p className="font-mono text-[11px] opacity-90">
                            ETag: {item.result.item.etag ?? "—"}
                            {item.result.md5Hex ? ` · MD5: ${item.result.md5Hex}` : ""}
                            {item.result.requestId
                              ? ` · ReqID: ${item.result.requestId}`
                              : ""}
                          </p>
                          {item.result.createOnlyNote && (
                            <p className="text-[11px] opacity-90">
                              {item.result.createOnlyNote}
                            </p>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenSnippets({
                            bucket,
                            key: item.result?.item.key,
                            filename: item.file.name,
                            contentType: item.file.type || undefined,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-status-success-border bg-surface-2 px-2 py-1 font-medium text-primary hover:bg-surface-3"
                      >
                        <Code2 className="size-3 text-accent-pink" aria-hidden="true" />
                        Snippets
                      </button>
                    </div>
                  )}

                  {/* Canceled notice */}
                  {item.status === "canceled" && (
                    <div className="mt-3 flex items-start gap-2 rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning">
                      <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <span>
                        {item.error?.message ??
                          "Upload canceled. Click Retry to start again."}
                      </span>
                    </div>
                  )}

                  {/* Detailed Inline Error Card */}
                  {item.status === "error" && item.error && errorDisplay && (
                    <div
                      role="alert"
                      className="mt-3 rounded-xl border border-status-danger-border bg-status-danger-bg p-3 text-xs text-status-danger"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle
                          className="mt-0.5 size-4 shrink-0"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="font-semibold">{errorDisplay.title}</p>
                          <p className="text-primary/90">{errorDisplay.summary}</p>
                          <p className="text-secondary">{errorDisplay.guidance}</p>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 font-mono text-[11px] text-muted">
                            {item.error.requestId && (
                              <span>Request ID: {item.error.requestId}</span>
                            )}
                            {item.error.cleanupAttempted && (
                              <span>
                                Multipart cleanup:{" "}
                                {item.error.cleanupSucceeded
                                  ? "aborted cleanly (no orphaned parts)"
                                  : "abort confirmation failed"}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Honest Oversized File CLI/SDK Guidance Card */}
                  {oversized && (
                    <LargeFileGuidanceCard
                      bucket={bucket}
                      targetKey={keyValidation.ok ? keyValidation.key : fullKey}
                      file={item.file}
                      capabilities={capabilities}
                      onOpenSnippets={onOpenSnippets}
                      onNotify={onNotify}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
