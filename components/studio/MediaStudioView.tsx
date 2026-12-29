"use client";

import { createMD5 } from "hash-wasm";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Info,
  Layers,
  Lock,
  Palette,
  RefreshCw,
  Stamp,
  Type,
  Upload,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/shelby/cn";
import {
  SHELBY_MAX_KEY_BYTES,
  type ListObjectsResponse,
  type RuntimeCapabilities,
  type ShelbyApiError,
  type ShelbyObjectItem,
  type UploadResponse,
} from "@/lib/shelby/types";
import {
  normalizePrefix,
  validateExistingKey,
  validateUploadKey,
  validateUserMetadata,
} from "@/lib/shelby/validation";

import {
  canvasToBlob,
  encodeBase64UrlJson,
  getCanvasDimensions,
  GRADIENT_PRESETS,
  renderStudioCanvas,
  uint8ToBase64,
  type BackgroundMode,
  type CanvasAspect,
  type CanvasRenderState,
  type ExportFormat,
  type GradientPresetId,
  type StampCorner,
  type TextAlignMode,
} from "./canvas-renderer";

export interface MediaStudioViewProps {
  bucket: string;
  currentPrefix: string;
  capabilities: RuntimeCapabilities;
  readOnly: boolean;
  onUploaded: (item: ShelbyObjectItem) => void;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
  onNavigateExplorer: (prefix?: string) => void;
}

const IMAGE_KEY_RE = /\.(png|jpe?g|webp|gif|avif)$/i;

const COLOR_SWATCHES = [
  "#F7F1E9",
  "#FF77C9",
  "#FD8565",
  "#151112",
  "#2E0D18",
  "#50D2FF",
  "#9FE878",
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function replaceFileExtension(name: string, format: ExportFormat): string {
  const ext = format === "image/png" ? "png" : "webp";
  const cleaned = name.trim() || "shelby-visual";
  if (/\.(png|webp|jpe?g)$/i.test(cleaned)) {
    return cleaned.replace(/\.(png|webp|jpe?g)$/i, `.${ext}`);
  }
  return `${cleaned}.${ext}`;
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as Partial<ShelbyApiError>;
    if (body?.error?.message) {
      return body.error.fix
        ? `${body.error.message} ${body.error.fix}`
        : body.error.message;
    }
  } catch {
    // Non-JSON error body
  }
  return fallback;
}

export function MediaStudioView({
  bucket,
  currentPrefix,
  capabilities,
  readOnly,
  onUploaded,
  onNotify,
  onNavigateExplorer,
}: MediaStudioViewProps): React.JSX.Element {
  const [canvasState, setCanvasState] = useState<CanvasRenderState>({
    aspect: "square",
    backgroundMode: "sample",
    gradientPreset: "shelby-obsidian",
    scrimOpacity: 20,
    topText: "SHELBY STUDIO",
    topYPercent: 16,
    bottomText: "S3-Compatible AI Object Storage",
    bottomYPercent: 82,
    fontSize: 64,
    strokeWidth: 4,
    textAlign: "center",
    textColor: "#F7F1E9",
    strokeColor: "#151112",
    stampEnabled: true,
    stampLabel: "Published via Shelby Studio",
    stampOpacity: 85,
    stampCorner: "bottom-right",
  });

  // Loaded HTMLImageElement for sample / local / bucket-proxy backgrounds
  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [imageSourceLabel, setImageSourceLabel] = useState<string>("/shelby-bg.jpg");
  const [isLoadingImage, setIsLoadingImage] = useState(false);

  // Bucket image loader state
  const [bucketImageKey, setBucketImageKey] = useState("");
  const [bucketImageOptions, setBucketImageOptions] = useState<ShelbyObjectItem[]>([]);
  const [isListingBucketImages, setIsListingBucketImages] = useState(false);
  const [bucketImageError, setBucketImageError] = useState<string | null>(null);

  // Export & Publish form state
  const [exportFormat, setExportFormat] = useState<ExportFormat>("image/webp");
  const normalizedCurrentPrefix = normalizePrefix(currentPrefix);
  const [prefixDraft, setPrefixDraft] = useState<{
    forPrefix: string;
    value: string;
  } | null>(null);
  const destinationPrefix =
    prefixDraft && prefixDraft.forPrefix === normalizedCurrentPrefix
      ? prefixDraft.value
      : normalizedCurrentPrefix;

  const [filename, setFilename] = useState("shelby-asset-1200x1200.webp");
  const [authorMeta, setAuthorMeta] = useState("");
  const [createOnly, setCreateOnly] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishedResult, setPublishedResult] = useState<{
    response: UploadResponse;
    targetPrefix: string;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const localFileInputRef = useRef<HTMLInputElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);

  // Clean up any created blob URL on unmount
  useEffect(() => {
    return () => {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };
  }, []);

  // Load default same-origin sample image (/shelby-bg.jpg) on initial mount
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled) {
        setLoadedImage(img);
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        setLoadedImage(null);
      }
    };
    img.src = "/shelby-bg.jpg";
    return () => {
      cancelled = true;
    };
  }, []);

  // Synchronize HTML5 Canvas whenever visual parameters or loaded background image change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderStudioCanvas(canvas, canvasState, loadedImage);

    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled && canvasRef.current) {
          renderStudioCanvas(canvasRef.current, canvasState, loadedImage);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [canvasState, loadedImage]);

  const dimensions = getCanvasDimensions(canvasState.aspect);

  const normalizedDestPrefix = destinationPrefix.trim()
    ? normalizePrefix(destinationPrefix)
    : "";
  const fullObjectKey = `${normalizedDestPrefix}${filename.trim().replace(/^\/+/, "")}`;
  const keyValidation = useMemo(
    () => validateUploadKey(fullObjectKey),
    [fullObjectKey],
  );

  const metadataCheck = useMemo(() => {
    const meta: Record<string, string> = {
      source: "shelby-studio",
      dimensions: `${dimensions.width}x${dimensions.height}`,
    };
    if (authorMeta.trim()) {
      meta.author = authorMeta.trim();
    }
    return validateUserMetadata(meta);
  }, [authorMeta, dimensions.width, dimensions.height]);

  function updateCanvas<K extends keyof CanvasRenderState>(
    field: K,
    value: CanvasRenderState[K],
  ) {
    setCanvasState((prev) => ({ ...prev, [field]: value }));
  }

  function replaceActiveBlobUrl(nextUrl: string | null) {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
    }
    activeObjectUrlRef.current = nextUrl;
  }

  function handleSelectSampleBackground() {
    setBucketImageError(null);
    setIsLoadingImage(true);
    const img = new Image();
    img.onload = () => {
      replaceActiveBlobUrl(null);
      setLoadedImage(img);
      setImageSourceLabel("/shelby-bg.jpg");
      updateCanvas("backgroundMode", "sample");
      setIsLoadingImage(false);
    };
    img.onerror = () => {
      setIsLoadingImage(false);
      onNotify({
        kind: "warning",
        title: "Sample image unavailable",
        description: "Switched to Shelby Obsidian gradient preset instead.",
      });
      updateCanvas("backgroundMode", "gradient");
    };
    img.src = "/shelby-bg.jpg";
  }

  function handleLocalImageSelected(file: File | null) {
    if (!file) return;
    setBucketImageError(null);
    const blobUrl = URL.createObjectURL(file);
    setIsLoadingImage(true);
    const img = new Image();
    img.onload = () => {
      replaceActiveBlobUrl(blobUrl);
      setLoadedImage(img);
      setImageSourceLabel(file.name);
      updateCanvas("backgroundMode", "local");
      setIsLoadingImage(false);
      onNotify({
        kind: "info",
        title: "Local background loaded",
        description: `${file.name} (${img.naturalWidth}×${img.naturalHeight} px)`,
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(blobUrl);
      setIsLoadingImage(false);
      onNotify({
        kind: "danger",
        title: "Unsupported image file",
        description: "Please choose a valid PNG, JPEG, WebP, GIF, or AVIF file.",
      });
    };
    img.src = blobUrl;
  }

  async function handleListBucketImages() {
    if (!bucket || isListingBucketImages) return;
    setIsListingBucketImages(true);
    setBucketImageError(null);
    try {
      const qs = new URLSearchParams({
        bucket,
        prefix: normalizedCurrentPrefix,
        delimiter: "",
        maxKeys: "100",
      });
      const res = await fetch(`/api/shelby/objects?${qs.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        const msg = await readApiError(res, "Could not list bucket images.");
        setBucketImageError(msg);
        return;
      }
      const data = (await res.json()) as ListObjectsResponse;
      const images = data.objects.filter((item) => IMAGE_KEY_RE.test(item.key));
      setBucketImageOptions(images);
      if (images.length === 0) {
        setBucketImageError(
          normalizedCurrentPrefix
            ? `No raster images found under "${normalizedCurrentPrefix}". Enter any image key directly.`
            : "No raster images found in this bucket yet. Enter any image key or upload one first.",
        );
      }
    } catch (err) {
      setBucketImageError(
        err instanceof Error ? err.message : "Failed to query bucket objects.",
      );
    } finally {
      setIsListingBucketImages(false);
    }
  }

  async function handleLoadBucketImage(keyToLoad?: string) {
    const rawKey = (keyToLoad ?? bucketImageKey).trim();
    const check = validateExistingKey(rawKey);
    if (!check.ok) {
      setBucketImageError(check.error);
      return;
    }

    setIsLoadingImage(true);
    setBucketImageError(null);
    try {
      const qs = new URLSearchParams({
        mode: "image",
        key: check.key,
        ...(bucket ? { bucket } : {}),
      });
      const res = await fetch(`/api/shelby/objects/preview?${qs.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        const msg = await readApiError(
          res,
          `Could not load image "${check.key}" via same-origin proxy.`,
        );
        setBucketImageError(msg);
        setIsLoadingImage(false);
        return;
      }

      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        replaceActiveBlobUrl(blobUrl);
        setLoadedImage(img);
        setBucketImageKey(check.key);
        setImageSourceLabel(`s3://${bucket}/${check.key}`);
        updateCanvas("backgroundMode", "bucket");
        setIsLoadingImage(false);
        onNotify({
          kind: "success",
          title: "Loaded bucket image (zero CORS taint)",
          description: `${check.key} (${img.naturalWidth}×${img.naturalHeight} px)`,
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(blobUrl);
        setBucketImageError("Browser could not decode the returned image bytes.");
        setIsLoadingImage(false);
      };
      img.src = blobUrl;
    } catch (err) {
      setBucketImageError(
        err instanceof Error ? err.message : "Network error loading bucket image.",
      );
      setIsLoadingImage(false);
    }
  }

  function handleChangeAspect(nextAspect: CanvasAspect) {
    updateCanvas("aspect", nextAspect);
    const nextDims = getCanvasDimensions(nextAspect);
    setFilename((prev) =>
      prev
        .replace(/1200x(1200|675)/, `${nextDims.width}x${nextDims.height}`),
    );
  }

  function handleChangeFormat(nextFormat: ExportFormat) {
    setExportFormat(nextFormat);
    setFilename((prev) => replaceFileExtension(prev, nextFormat));
  }

  async function handleDownloadLocal() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await canvasToBlob(canvas, exportFormat, 0.92);
      const dlUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const downloadName = replaceFileExtension(
        filename.split("/").pop() || "shelby-asset",
        exportFormat,
      );
      link.href = dlUrl;
      link.download = downloadName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(dlUrl), 1000);

      onNotify({
        kind: "success",
        title: "Exported locally",
        description: `${downloadName} (${formatBytes(blob.size)})`,
      });
    } catch (err) {
      onNotify({
        kind: "danger",
        title: "Export failed",
        description:
          err instanceof Error ? err.message : "Could not export canvas image.",
      });
    }
  }

  async function handlePublishToShelby(e: React.FormEvent) {
    e.preventDefault();
    setPublishError(null);

    if (readOnly) {
      onNotify({
        kind: "warning",
        title: "Publishing disabled in Read-Only Mode",
        description:
          "SHELBY_STUDIO_READ_ONLY=true blocks uploads (403). You can still download the composed asset locally.",
      });
      return;
    }

    if (!keyValidation.ok) {
      setPublishError(keyValidation.error);
      return;
    }

    if (!metadataCheck.ok) {
      setPublishError(metadataCheck.error);
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas || isPublishing) return;

    setIsPublishing(true);
    try {
      const blob = await canvasToBlob(canvas, exportFormat, 0.92);

      if (blob.size > capabilities.maxSingleUploadBytes) {
        const capLabel = formatBytes(capabilities.maxSingleUploadBytes);
        const msg = `Rendered ${exportFormat === "image/png" ? "PNG" : "WebP"} is ${formatBytes(blob.size)}, exceeding the ${capLabel} single-part limit (${capabilities.runtimeMode}). Switch to WebP for a smaller file or download locally.`;
        setPublishError(msg);
        onNotify({
          kind: "warning",
          title: "Asset exceeds single-part cap",
          description: msg,
        });
        return;
      }

      // Compute real Content-MD5 via hash-wasm
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const hasher = await createMD5();
      hasher.init();
      hasher.update(bytes);
      const md5Raw = hasher.digest("binary");
      const md5Base64 = uint8ToBase64(md5Raw);

      const headers: Record<string, string> = {
        "Content-Type": exportFormat,
        "X-Shelby-Key": encodeURIComponent(keyValidation.key),
        "X-Shelby-Content-Type": exportFormat,
        "X-Shelby-Content-Md5": md5Base64,
        "X-Shelby-Metadata": encodeBase64UrlJson(metadataCheck.normalized),
      };
      if (bucket) {
        headers["X-Shelby-Bucket"] = bucket;
      }
      if (createOnly) {
        headers["X-Shelby-If-None-Match"] = "*";
      }

      const res = await fetch("/api/shelby/upload", {
        method: "POST",
        headers,
        body: blob,
      });

      if (!res.ok) {
        const msg = await readApiError(
          res,
          `Upload failed with HTTP ${res.status}.`,
        );
        setPublishError(msg);
        onNotify({
          kind: "danger",
          title: "Publish failed",
          description: msg,
        });
        return;
      }

      const uploaded = (await res.json()) as UploadResponse;
      const itemName = uploaded.key.includes("/")
        ? uploaded.key.slice(uploaded.key.lastIndexOf("/") + 1)
        : uploaded.key;

      const optimisticItem: ShelbyObjectItem = {
        key: uploaded.key,
        name: itemName,
        size: uploaded.size,
        countedSizeBytes: uploaded.countedSizeBytes,
        lastModified: uploaded.lastModified,
        etag: uploaded.etag,
        etagInfo: uploaded.etagInfo,
        isMultipart: uploaded.etagInfo?.format === "multipart",
        partCount: uploaded.etagInfo?.partCount ?? null,
        isLegacyEtag: uploaded.etagInfo?.format === "legacy-non-md5",
        canPresign: uploaded.canPresign,
        storageClass: "STANDARD",
        indexing: true,
      };

      onUploaded(optimisticItem);
      setPublishedResult({
        response: uploaded,
        targetPrefix: normalizedDestPrefix,
      });
      onNotify({
        kind: "success",
        title: "Published to Shelby S3",
        description: `${uploaded.key} (${formatBytes(uploaded.size)} · Content-MD5 verified)`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to publish asset to Shelby.";
      setPublishError(msg);
      onNotify({
        kind: "danger",
        title: "Publish error",
        description: msg,
      });
    } finally {
      setIsPublishing(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight text-primary">
          Media Studio — Visual Asset Composer &amp; Attribution Stamp
        </h1>
        <p className="max-w-3xl text-sm text-secondary">
          Compose high-DPI release graphics, dataset cards, or captioned visuals locally in HTML5
          Canvas with an optional visible attribution stamp, then download or publish straight to
          Shelby S3 with real <code className="font-mono text-xs text-primary">Content-MD5</code>{" "}
          verification.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Live High-DPI Canvas Preview + Publish Form */}
        <div className="space-y-5 xl:col-span-7">
          {/* Canvas Viewport Card */}
          <section
            aria-label="Live high-DPI canvas preview"
            className="rounded-xl border border-border-subtle bg-surface-1 p-4 sm:p-5"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold tabular-nums text-primary">
                  {dimensions.width}×{dimensions.height} px
                </span>
                <span className="text-xs text-muted">·</span>
                <span className="max-w-[16rem] truncate font-mono text-xs text-secondary">
                  {canvasState.backgroundMode === "gradient"
                    ? `Gradient: ${
                        GRADIENT_PRESETS.find(
                          (g) => g.id === canvasState.gradientPreset,
                        )?.label ?? canvasState.gradientPreset
                      }`
                    : imageSourceLabel}
                </span>
              </div>

              {/* Aspect Ratio Toggle */}
              <div
                role="group"
                aria-label="Canvas aspect ratio"
                className="inline-flex rounded-lg border border-border-subtle bg-surface-2 p-0.5"
              >
                {(
                  [
                    { id: "square", label: "1:1 (1200×1200)" },
                    { id: "wide", label: "16:9 (1200×675)" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={canvasState.aspect === opt.id}
                    onClick={() => handleChangeAspect(opt.id)}
                    className={cn(
                      "rounded-md px-2.5 py-1 font-mono text-xs font-medium transition-colors",
                      canvasState.aspect === opt.id
                        ? "bg-accent-pink text-accent-pink-ink"
                        : "text-secondary hover:text-primary",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative overflow-hidden rounded-lg border border-border-default bg-surface-3">
              <canvas
                ref={canvasRef}
                width={dimensions.width}
                height={dimensions.height}
                aria-label={`Live composed visual preview (${dimensions.width} by ${dimensions.height} pixels)`}
                className={cn(
                  "mx-auto block h-auto w-full",
                  canvasState.aspect === "square"
                    ? "max-w-[540px] aspect-square"
                    : "aspect-video",
                )}
              />
              {isLoadingImage && (
                <div className="absolute inset-0 flex items-center justify-center bg-canvas/70 text-xs font-medium text-primary backdrop-blur-xs">
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                  Loading image…
                </div>
              )}
            </div>

            {/* Export Format & Local Download Bar */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="studio-export-format"
                  className="text-xs font-medium text-secondary"
                >
                  Format:
                </label>
                <select
                  id="studio-export-format"
                  value={exportFormat}
                  onChange={(e) =>
                    handleChangeFormat(e.target.value as ExportFormat)
                  }
                  className="rounded-lg border border-border-default bg-surface-2 px-2.5 py-1.5 font-mono text-xs text-primary"
                >
                  <option value="image/webp">WebP (smaller, 92% quality)</option>
                  <option value="image/png">PNG (lossless)</option>
                </select>
              </div>

              <button
                type="button"
                onClick={() => void handleDownloadLocal()}
                className="shelby-touch-target inline-flex items-center gap-2 rounded-lg border border-border-default bg-surface-2 px-3.5 py-2 text-xs font-semibold text-primary transition-colors hover:bg-surface-3"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Download {exportFormat === "image/png" ? "PNG" : "WebP"}
              </button>
            </div>
          </section>

          {/* Publish to Shelby S3 Form */}
          <section
            aria-labelledby="studio-publish-heading"
            className="rounded-xl border border-border-subtle bg-surface-1 p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CloudUpload className="h-5 w-5 text-accent-pink" aria-hidden="true" />
                <h2
                  id="studio-publish-heading"
                  className="text-base font-semibold text-primary"
                >
                  Publish to Shelby S3
                </h2>
              </div>
              <span className="font-mono text-xs tabular-nums text-muted">
                Single-part cap: {formatBytes(capabilities.maxSingleUploadBytes)} (
                {capabilities.runtimeMode})
              </span>
            </div>

            {readOnly && (
              <div
                id="studio-readonly-note"
                className="mt-3 flex items-start gap-2 rounded-lg border border-status-info-border bg-status-info-bg p-3 text-xs text-status-info"
              >
                <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p>
                  Read-Only Mode (<code className="font-mono">SHELBY_STUDIO_READ_ONLY=true</code>)
                  is active. Server uploads are disabled (<code className="font-mono">403</code>);
                  use local download above.
                </p>
              </div>
            )}

            <form
              onSubmit={(e) => void handlePublishToShelby(e)}
              className="mt-4 space-y-4"
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="studio-dest-prefix"
                    className="block text-xs font-medium text-primary"
                  >
                    Destination Prefix
                  </label>
                  <input
                    id="studio-dest-prefix"
                    type="text"
                    value={destinationPrefix}
                    onChange={(e) =>
                      setPrefixDraft({
                        forPrefix: normalizedCurrentPrefix,
                        value: e.target.value,
                      })
                    }
                    placeholder="media/releases/"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-lg border border-border-default bg-surface-2 px-3 py-2 font-mono text-sm text-primary placeholder:text-muted"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="studio-dest-filename"
                    className="block text-xs font-medium text-primary"
                  >
                    Filename
                  </label>
                  <input
                    id="studio-dest-filename"
                    type="text"
                    value={filename}
                    onChange={(e) => setFilename(e.target.value)}
                    placeholder="shelby-asset.webp"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={!keyValidation.ok ? "true" : undefined}
                    className={cn(
                      "w-full rounded-lg border bg-surface-2 px-3 py-2 font-mono text-sm text-primary placeholder:text-muted",
                      !keyValidation.ok
                        ? "border-status-danger-border"
                        : "border-border-default",
                    )}
                  />
                </div>
              </div>

              {/* Live Key Validation Preview */}
              <div className="rounded-lg border border-border-subtle bg-surface-2 px-3.5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-muted">Full S3 Key:</span>
                  <span
                    className={cn(
                      "font-mono tabular-nums",
                      keyValidation.ok ? "text-secondary" : "text-status-danger",
                    )}
                  >
                    {keyValidation.ok
                      ? `${keyValidation.bytes} / ${SHELBY_MAX_KEY_BYTES} UTF-8 B`
                      : keyValidation.code}
                  </span>
                </div>
                <p className="mt-1 break-all font-mono text-primary">
                  s3://{bucket || "—"}/{keyValidation.ok ? keyValidation.key : fullObjectKey}
                </p>
                {!keyValidation.ok && (
                  <p className="mt-1 text-status-danger">{keyValidation.error}</p>
                )}
              </div>

              {/* Optional Author Metadata + Create-Only */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="studio-meta-author"
                    className="block text-xs font-medium text-primary"
                  >
                    Optional Author Tag (
                    <code className="font-mono text-[11px] text-secondary">
                      x-amz-meta-author
                    </code>
                    )
                  </label>
                  <input
                    id="studio-meta-author"
                    type="text"
                    value={authorMeta}
                    onChange={(e) => setAuthorMeta(e.target.value)}
                    placeholder="team-ml or @handle"
                    autoComplete="off"
                    aria-invalid={!metadataCheck.ok ? "true" : undefined}
                    className={cn(
                      "w-full rounded-lg border bg-surface-2 px-3 py-2 font-mono text-sm text-primary placeholder:text-muted",
                      !metadataCheck.ok
                        ? "border-status-danger-border"
                        : "border-border-default",
                    )}
                  />
                  {!metadataCheck.ok ? (
                    <p className="text-xs text-status-danger">{metadataCheck.error}</p>
                  ) : (
                    <p className="text-[11px] text-muted">
                      Always sets <code className="font-mono">x-amz-meta-source: shelby-studio</code>.
                    </p>
                  )}
                </div>

                <div className="flex items-end pb-2">
                  <label
                    htmlFor="studio-create-only"
                    className="inline-flex cursor-pointer items-start gap-2.5 text-xs text-secondary"
                  >
                    <input
                      id="studio-create-only"
                      type="checkbox"
                      checked={createOnly}
                      onChange={(e) => setCreateOnly(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-accent-pink"
                    />
                    <span>
                      <strong className="text-primary">Create-Only Mode</strong> (
                      <code className="font-mono">If-None-Match: *</code>) — fail with{" "}
                      <code className="font-mono">412</code> if this key already exists.
                    </span>
                  </label>
                </div>
              </div>

              {publishError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-status-danger-border bg-status-danger-bg p-3 text-xs text-status-danger"
                >
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <p>{publishError}</p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="submit"
                  aria-disabled={
                    readOnly || isPublishing || !keyValidation.ok || !metadataCheck.ok
                      ? "true"
                      : undefined
                  }
                  aria-describedby={readOnly ? "studio-readonly-note" : undefined}
                  className={cn(
                    "shelby-touch-target inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors",
                    readOnly || !keyValidation.ok || !metadataCheck.ok
                      ? "cursor-not-allowed border border-border-default bg-surface-3 text-muted"
                      : "bg-accent-pink text-accent-pink-ink hover:bg-accent-pink-hover",
                    isPublishing && "opacity-75",
                  )}
                >
                  {isPublishing ? (
                    <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <CloudUpload className="h-4 w-4" aria-hidden="true" />
                  )}
                  {isPublishing ? "Hashing & Publishing…" : "Publish to Shelby S3"}
                </button>

                <button
                  type="button"
                  onClick={() => onNavigateExplorer(normalizedDestPrefix || undefined)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-secondary hover:text-primary"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  Browse Explorer
                </button>
              </div>
            </form>

            {/* Published Confirmation */}
            {publishedResult && (
              <div
                role="status"
                aria-live="polite"
                className="mt-4 rounded-lg border border-status-success-border bg-status-success-bg p-4 text-xs text-status-success"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Committed to Shelby S3 ({formatBytes(publishedResult.response.size)})
                    </div>
                    <p className="break-all font-mono">
                      {publishedResult.response.key}
                    </p>
                    <p className="font-mono text-[11px] opacity-90">
                      MD5: {publishedResult.response.md5Hex}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onNavigateExplorer(publishedResult.targetPrefix || undefined)
                    }
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-status-success-border bg-surface-2 px-3 py-1.5 font-semibold text-primary hover:bg-surface-3"
                  >
                    Open in Explorer
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Right: Background, Typography, Colors & Honest Visible Attribution Stamp Controls */}
        <div className="space-y-5 xl:col-span-5">
          {/* Background Source Panel */}
          <section
            aria-labelledby="studio-bg-heading"
            className="space-y-4 rounded-xl border border-border-subtle bg-surface-1 p-5"
          >
            <div className="flex items-center gap-2">
              <ImageIcon className="h-4 w-4 text-accent-pink" aria-hidden="true" />
              <h2 id="studio-bg-heading" className="text-sm font-semibold text-primary">
                Background Source
              </h2>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: "sample", label: "Sample (/shelby-bg.jpg)" },
                  { id: "local", label: "Local Image" },
                  { id: "bucket", label: "Bucket Image" },
                  { id: "gradient", label: "Gradient Preset" },
                ] as Array<{ id: BackgroundMode; label: string }>
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={canvasState.backgroundMode === mode.id}
                  onClick={() => {
                    if (mode.id === "sample") {
                      handleSelectSampleBackground();
                    } else if (mode.id === "local") {
                      localFileInputRef.current?.click();
                    } else {
                      updateCanvas("backgroundMode", mode.id);
                    }
                  }}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors",
                    canvasState.backgroundMode === mode.id
                      ? "border-accent-pink bg-accent-tint text-primary"
                      : "border-border-subtle bg-surface-2 text-secondary hover:border-border-default hover:text-primary",
                  )}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            <input
              ref={localFileInputRef}
              id="studio-local-bg-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
              onChange={(e) => handleLocalImageSelected(e.target.files?.[0] ?? null)}
              className="visually-hidden"
            />

            {canvasState.backgroundMode === "local" && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-2 px-3 py-2 text-xs">
                <span className="truncate font-mono text-secondary">
                  {imageSourceLabel}
                </span>
                <button
                  type="button"
                  onClick={() => localFileInputRef.current?.click()}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-border-default bg-surface-1 px-2.5 py-1 font-medium text-primary hover:bg-surface-3"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  Replace
                </button>
              </div>
            )}

            {/* Bucket Image Proxy Loader */}
            {canvasState.backgroundMode === "bucket" && (
              <div className="space-y-3 rounded-lg border border-border-subtle bg-surface-2 p-3.5">
                <div className="space-y-1.5">
                  <label
                    htmlFor="studio-bucket-image-key"
                    className="block text-xs font-medium text-primary"
                  >
                    Bucket Image Key (loaded via same-origin proxy)
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="studio-bucket-image-key"
                      type="text"
                      value={bucketImageKey}
                      onChange={(e) => {
                        setBucketImageKey(e.target.value);
                        setBucketImageError(null);
                      }}
                      placeholder="images/cover.webp"
                      autoComplete="off"
                      spellCheck={false}
                      className="min-w-0 flex-1 rounded-lg border border-border-default bg-surface-1 px-2.5 py-1.5 font-mono text-xs text-primary placeholder:text-muted"
                    />
                    <button
                      type="button"
                      onClick={() => void handleLoadBucketImage()}
                      disabled={isLoadingImage || !bucketImageKey.trim()}
                      className="shrink-0 rounded-lg bg-accent-pink px-3 py-1.5 text-xs font-semibold text-accent-pink-ink hover:bg-accent-pink-hover disabled:opacity-50"
                    >
                      Load
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => void handleListBucketImages()}
                    disabled={isListingBucketImages || !bucket}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-pink hover:underline disabled:opacity-50"
                  >
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    {isListingBucketImages
                      ? "Scanning bucket images…"
                      : "Scan bucket for images"}
                  </button>
                  <span className="text-[11px] text-muted">Zero CORS taint</span>
                </div>

                {bucketImageOptions.length > 0 && (
                  <div className="space-y-1">
                    <label
                      htmlFor="studio-bucket-image-select"
                      className="block text-[11px] text-muted"
                    >
                      Pick from bucket ({bucketImageOptions.length} found):
                    </label>
                    <select
                      id="studio-bucket-image-select"
                      value={bucketImageKey}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val) {
                          setBucketImageKey(val);
                          void handleLoadBucketImage(val);
                        }
                      }}
                      className="w-full rounded-lg border border-border-default bg-surface-1 px-2.5 py-1.5 font-mono text-xs text-primary"
                    >
                      <option value="">Select an image…</option>
                      {bucketImageOptions.map((obj) => (
                        <option key={obj.key} value={obj.key}>
                          {obj.key} ({formatBytes(obj.size)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {bucketImageError && (
                  <p className="text-xs text-status-danger">{bucketImageError}</p>
                )}
              </div>
            )}

            {/* Gradient Presets */}
            {canvasState.backgroundMode === "gradient" && (
              <div className="grid grid-cols-2 gap-2">
                {GRADIENT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={canvasState.gradientPreset === preset.id}
                    onClick={() => {
                      updateCanvas("gradientPreset", preset.id as GradientPresetId);
                      // Keep readable defaults when toggling onto Warm Paper
                      if (preset.isLight && canvasState.textColor === "#F7F1E9") {
                        setCanvasState((prev) => ({
                          ...prev,
                          gradientPreset: preset.id,
                          textColor: "#2E0D18",
                          strokeColor: "#FCFAF8",
                          scrimOpacity: 0,
                        }));
                      } else if (!preset.isLight && canvasState.textColor === "#2E0D18") {
                        setCanvasState((prev) => ({
                          ...prev,
                          gradientPreset: preset.id,
                          textColor: "#F7F1E9",
                          strokeColor: "#151112",
                        }));
                      }
                    }}
                    className={cn(
                      "flex items-center gap-2.5 rounded-lg border p-2 text-left text-xs font-medium transition-colors",
                      canvasState.gradientPreset === preset.id
                        ? "border-accent-pink bg-surface-2 text-primary"
                        : "border-border-subtle bg-surface-2 text-secondary hover:border-border-default",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className="h-6 w-6 shrink-0 rounded-md border border-border-default"
                      style={{ background: preset.previewCss }}
                    />
                    <span className="truncate">{preset.label}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Backdrop Scrim Slider */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="studio-scrim" className="font-medium text-secondary">
                  Contrast Scrim Overlay
                </label>
                <span className="font-mono tabular-nums text-muted">
                  {canvasState.scrimOpacity}%
                </span>
              </div>
              <input
                id="studio-scrim"
                type="range"
                min={0}
                max={60}
                value={canvasState.scrimOpacity}
                onChange={(e) =>
                  updateCanvas("scrimOpacity", Number(e.target.value))
                }
                className="w-full"
              />
            </div>
          </section>

          {/* Typography & Color Controls */}
          <section
            aria-labelledby="studio-text-heading"
            className="space-y-4 rounded-xl border border-border-subtle bg-surface-1 p-5"
          >
            <div className="flex items-center gap-2">
              <Type className="h-4 w-4 text-accent-coral" aria-hidden="true" />
              <h2 id="studio-text-heading" className="text-sm font-semibold text-primary">
                Typography &amp; Colors
              </h2>
            </div>

            {/* Top Text + Y-pos */}
            <div className="space-y-2">
              <label
                htmlFor="studio-top-text"
                className="block text-xs font-medium text-primary"
              >
                Top Headline
              </label>
              <input
                id="studio-top-text"
                type="text"
                value={canvasState.topText}
                onChange={(e) => updateCanvas("topText", e.target.value)}
                placeholder="Enter top headline…"
                className="w-full rounded-lg border border-border-default bg-surface-2 px-3 py-2 text-sm text-primary placeholder:text-muted"
              />
              <div className="flex items-center gap-3">
                <label
                  htmlFor="studio-top-y"
                  className="w-24 shrink-0 text-[11px] text-muted"
                >
                  Top Y ({canvasState.topYPercent}%)
                </label>
                <input
                  id="studio-top-y"
                  type="range"
                  min={6}
                  max={48}
                  value={canvasState.topYPercent}
                  onChange={(e) =>
                    updateCanvas("topYPercent", Number(e.target.value))
                  }
                  className="w-full"
                />
              </div>
            </div>

            {/* Bottom Text + Y-pos */}
            <div className="space-y-2">
              <label
                htmlFor="studio-bottom-text"
                className="block text-xs font-medium text-primary"
              >
                Bottom Caption
              </label>
              <input
                id="studio-bottom-text"
                type="text"
                value={canvasState.bottomText}
                onChange={(e) => updateCanvas("bottomText", e.target.value)}
                placeholder="Enter bottom caption…"
                className="w-full rounded-lg border border-border-default bg-surface-2 px-3 py-2 text-sm text-primary placeholder:text-muted"
              />
              <div className="flex items-center gap-3">
                <label
                  htmlFor="studio-bottom-y"
                  className="w-24 shrink-0 text-[11px] text-muted"
                >
                  Bottom Y ({canvasState.bottomYPercent}%)
                </label>
                <input
                  id="studio-bottom-y"
                  type="range"
                  min={52}
                  max={94}
                  value={canvasState.bottomYPercent}
                  onChange={(e) =>
                    updateCanvas("bottomYPercent", Number(e.target.value))
                  }
                  className="w-full"
                />
              </div>
            </div>

            {/* Font Scale & Stroke Width */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <label htmlFor="studio-font-size" className="text-secondary">
                    Font Scale
                  </label>
                  <span className="font-mono tabular-nums text-muted">
                    {canvasState.fontSize} px
                  </span>
                </div>
                <input
                  id="studio-font-size"
                  type="range"
                  min={28}
                  max={96}
                  value={canvasState.fontSize}
                  onChange={(e) =>
                    updateCanvas("fontSize", Number(e.target.value))
                  }
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <label htmlFor="studio-stroke-width" className="text-secondary">
                    Stroke Width
                  </label>
                  <span className="font-mono tabular-nums text-muted">
                    {canvasState.strokeWidth} px
                  </span>
                </div>
                <input
                  id="studio-stroke-width"
                  type="range"
                  min={0}
                  max={12}
                  value={canvasState.strokeWidth}
                  onChange={(e) =>
                    updateCanvas("strokeWidth", Number(e.target.value))
                  }
                  className="w-full"
                />
              </div>
            </div>

            {/* Alignment */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-secondary">Alignment</span>
              <div
                role="group"
                aria-label="Text alignment"
                className="inline-flex rounded-lg border border-border-subtle bg-surface-2 p-0.5"
              >
                {(
                  [
                    { id: "left", label: "Align left", icon: AlignLeft },
                    { id: "center", label: "Align center", icon: AlignCenter },
                    { id: "right", label: "Align right", icon: AlignRight },
                  ] as Array<{
                    id: TextAlignMode;
                    label: string;
                    icon: typeof AlignLeft;
                  }>
                ).map((item) => {
                  const Icon = item.icon;
                  const active = canvasState.textAlign === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-label={item.label}
                      aria-pressed={active}
                      onClick={() => updateCanvas("textAlign", item.id)}
                      className={cn(
                        "rounded-md p-2 transition-colors",
                        active
                          ? "bg-accent-pink text-accent-pink-ink"
                          : "text-secondary hover:text-primary",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Working Text Color & Stroke Color Pickers */}
            <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
              <div className="space-y-1.5 rounded-lg border border-border-subtle bg-surface-2 p-3">
                <label
                  htmlFor="studio-text-color"
                  className="flex items-center gap-1.5 text-xs font-medium text-primary"
                >
                  <Palette className="h-3.5 w-3.5 text-accent-pink" aria-hidden="true" />
                  Text Color
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="studio-text-color"
                    type="color"
                    value={canvasState.textColor}
                    onChange={(e) => updateCanvas("textColor", e.target.value)}
                    className="h-8 w-10 cursor-pointer rounded border border-border-default bg-transparent p-0.5"
                  />
                  <span className="font-mono text-xs uppercase text-secondary">
                    {canvasState.textColor}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {COLOR_SWATCHES.map((hex) => (
                    <button
                      key={`text-${hex}`}
                      type="button"
                      aria-label={`Set text color to ${hex}`}
                      onClick={() => updateCanvas("textColor", hex)}
                      className={cn(
                        "h-5 w-5 rounded-full border",
                        canvasState.textColor.toLowerCase() === hex.toLowerCase()
                          ? "ring-2 ring-accent-pink ring-offset-1 ring-offset-surface-2"
                          : "border-border-default",
                      )}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 rounded-lg border border-border-subtle bg-surface-2 p-3">
                <label
                  htmlFor="studio-stroke-color"
                  className="flex items-center gap-1.5 text-xs font-medium text-primary"
                >
                  <Palette className="h-3.5 w-3.5 text-accent-coral" aria-hidden="true" />
                  Stroke Color
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="studio-stroke-color"
                    type="color"
                    value={canvasState.strokeColor}
                    onChange={(e) => updateCanvas("strokeColor", e.target.value)}
                    className="h-8 w-10 cursor-pointer rounded border border-border-default bg-transparent p-0.5"
                  />
                  <span className="font-mono text-xs uppercase text-secondary">
                    {canvasState.strokeColor}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {COLOR_SWATCHES.map((hex) => (
                    <button
                      key={`stroke-${hex}`}
                      type="button"
                      aria-label={`Set stroke color to ${hex}`}
                      onClick={() => updateCanvas("strokeColor", hex)}
                      className={cn(
                        "h-5 w-5 rounded-full border",
                        canvasState.strokeColor.toLowerCase() === hex.toLowerCase()
                          ? "ring-2 ring-accent-pink ring-offset-1 ring-offset-surface-2"
                          : "border-border-default",
                      )}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Honest Visible Attribution Stamp Controls */}
          <section
            aria-labelledby="studio-stamp-heading"
            className="space-y-4 rounded-xl border border-border-subtle bg-surface-1 p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Stamp className="h-4 w-4 text-accent-pink" aria-hidden="true" />
                <h2
                  id="studio-stamp-heading"
                  className="text-sm font-semibold text-primary"
                >
                  Visible Attribution Stamp
                </h2>
              </div>

              <label
                htmlFor="studio-stamp-enabled"
                className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-primary"
              >
                <input
                  id="studio-stamp-enabled"
                  type="checkbox"
                  checked={canvasState.stampEnabled}
                  onChange={(e) => updateCanvas("stampEnabled", e.target.checked)}
                  className="h-4 w-4 accent-accent-pink"
                />
                Enabled
              </label>
            </div>

            <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Draws a visible creator/source credit badge directly onto the rendered pixels (not
              cryptographic steganography).
            </p>

            {canvasState.stampEnabled && (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label
                    htmlFor="studio-stamp-label"
                    className="block text-xs font-medium text-primary"
                  >
                    Stamp Label
                  </label>
                  <input
                    id="studio-stamp-label"
                    type="text"
                    value={canvasState.stampLabel}
                    onChange={(e) => updateCanvas("stampLabel", e.target.value)}
                    placeholder="Published via Shelby Studio"
                    className="w-full rounded-lg border border-border-default bg-surface-2 px-3 py-2 font-mono text-xs text-primary placeholder:text-muted"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <label htmlFor="studio-stamp-opacity" className="text-secondary">
                        Opacity
                      </label>
                      <span className="font-mono tabular-nums text-muted">
                        {canvasState.stampOpacity}%
                      </span>
                    </div>
                    <input
                      id="studio-stamp-opacity"
                      type="range"
                      min={15}
                      max={100}
                      value={canvasState.stampOpacity}
                      onChange={(e) =>
                        updateCanvas("stampOpacity", Number(e.target.value))
                      }
                      className="w-full"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="studio-stamp-corner"
                      className="block text-xs text-secondary"
                    >
                      Corner Position
                    </label>
                    <select
                      id="studio-stamp-corner"
                      value={canvasState.stampCorner}
                      onChange={(e) =>
                        updateCanvas("stampCorner", e.target.value as StampCorner)
                      }
                      className="w-full rounded-lg border border-border-default bg-surface-2 px-2.5 py-1.5 text-xs text-primary"
                    >
                      <option value="bottom-right">Bottom Right</option>
                      <option value="bottom-left">Bottom Left</option>
                      <option value="top-right">Top Right</option>
                      <option value="top-left">Top Left</option>
                    </select>
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
