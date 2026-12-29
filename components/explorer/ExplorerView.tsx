"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronRight,
  Clock,
  Code2,
  Eye,
  File,
  FileCode2,
  FileImage,
  Film,
  Folder,
  FolderOpen,
  Grid2x2,
  HardDrive,
  Home,
  List,
  Music,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Upload,
} from "lucide-react";

import { DeleteDialog } from "@/components/explorer/DeleteDialog";
import {
  formatBytes,
  formatDateShort,
  getMediaKind,
  requestPresignedMediaUrl,
  truncateMiddle,
} from "@/components/explorer/media-queue";
import { MediaLightbox } from "@/components/explorer/MediaLightbox";
import { ObjectInspector } from "@/components/explorer/ObjectInspector";
import { ConnectBucketForm } from "@/components/ui/ConnectBucketForm";
import { cn } from "@/lib/shelby/cn";
import type {
  DoctorReport,
  ListObjectsResponse,
  SessionStatusResponse,
  ShelbyApiError,
  ShelbyObjectItem,
} from "@/lib/shelby/types";

export interface ExplorerViewProps {
  bucket: string;
  endpoint: string;
  prefix: string;
  connected: boolean;
  readOnly: boolean;
  doctorReport: DoctorReport | null;
  optimisticUploads: ShelbyObjectItem[];
  deletedTombstones: Record<string, number>;
  refreshNonce: number;
  selectedObjectKey?: string | null;
  onSelectObjectKey?: (key: string | null) => void;
  onConnected: (session: SessionStatusResponse) => void;
  onPrefixChange: (prefix: string) => void;
  onObjectsLoaded: (summary: {
    folders: string[];
    objects: ShelbyObjectItem[];
    actualBytes: number;
    countedBytes: number;
    isTruncated: boolean;
  }) => void;
  onReconcileListedKeys: (keys: string[]) => void;
  onDeletedKeys: (keys: string[]) => void;
  onShareObject: (item: ShelbyObjectItem) => void;
  onShareFolder: (prefix: string) => void;
  onVerifyObject: (item: ShelbyObjectItem) => void;
  onOpenSnippets: (item: ShelbyObjectItem) => void;
  onOpenUpload: () => void;
  onOpenDoctor: () => void;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

interface LazyGridThumbnailProps {
  bucket: string;
  item: ShelbyObjectItem;
}

function LazyGridThumbnail({ bucket, item }: LazyGridThumbnailProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const kind = getMediaKind(item.key);

  useEffect(() => {
    if (kind !== "image" || !item.canPresign) return;
    const node = containerRef.current;
    if (!node) return;

    const controller = new AbortController();
    let started = false;

    const observer = new IntersectionObserver(
      (entries) => {
        if (started) return;
        if (entries.some((entry) => entry.isIntersecting)) {
          started = true;
          observer.disconnect();
          requestPresignedMediaUrl(
            { bucket, key: item.key, expiresIn: 300 },
            controller.signal,
          )
            .then((signedUrl) => {
              if (!controller.signal.aborted) setUrl(signedUrl);
            })
            .catch(() => {
              if (!controller.signal.aborted) setFailed(true);
            });
        }
      },
      { rootMargin: "120px" },
    );

    observer.observe(node);

    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [bucket, item.key, item.canPresign, kind]);

  const FallbackIcon =
    kind === "image"
      ? FileImage
      : kind === "video"
        ? Film
        : kind === "audio"
          ? Music
          : kind === "text"
            ? FileCode2
            : File;

  return (
    <div
      ref={containerRef}
      className="relative flex aspect-video w-full items-center justify-center overflow-hidden border-b border-border-subtle bg-surface-1"
    >
      {kind === "image" && url && !failed ? (
        /* Plain <img> with explicit dimensions for 0 CLS; never route presigned Shelby URLs through next/image */
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={url}
          alt={item.name}
          width={320}
          height={180}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex flex-col items-center gap-1.5 text-muted">
          <FallbackIcon className="size-7 text-accent-coral" aria-hidden="true" />
          <span className="font-mono text-[10px] uppercase tracking-wider">
            {kind === "video" || kind === "audio" ? `${kind} · click preview` : kind}
          </span>
        </div>
      )}
    </div>
  );
}

interface FetchListResult {
  scope: string;
  folders: string[];
  objects: ShelbyObjectItem[];
  nextContinuationToken: string | null;
  isTruncated: boolean;
  error: { message: string; fix?: string; status?: number } | null;
}

export function ExplorerView({
  bucket,
  endpoint,
  prefix,
  connected,
  readOnly,
  doctorReport,
  optimisticUploads,
  deletedTombstones,
  refreshNonce,
  selectedObjectKey,
  onSelectObjectKey,
  onConnected,
  onPrefixChange,
  onObjectsLoaded,
  onReconcileListedKeys,
  onDeletedKeys,
  onShareObject,
  onShareFolder,
  onVerifyObject,
  onOpenSnippets,
  onOpenUpload,
  onOpenDoctor,
  onNotify,
}: ExplorerViewProps) {
  const searchId = useId();
  const tableCaptionId = useId();

  const scope = `${bucket}::${prefix}::${refreshNonce}`;
  const [listState, setListState] = useState<FetchListResult>({
    scope: "",
    folders: [],
    objects: [],
    nextContinuationToken: null,
    isTruncated: false,
    error: null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"table" | "grid">("table");
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [localInspectedKey, setLocalInspectedKey] = useState<string | null>(null);
  const inspectedKey =
    selectedObjectKey !== undefined ? selectedObjectKey : localInspectedKey;
  const setInspectedKey = useCallback(
    (key: string | null) => {
      setLocalInspectedKey(key);
      onSelectObjectKey?.(key);
    },
    [onSelectObjectKey],
  );
  const [previewObject, setPreviewObject] = useState<ShelbyObjectItem | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<string[]>([]);

  const fetchPage = useCallback(
    async (
      continuationToken?: string | null,
      signal?: AbortSignal,
    ): Promise<ListObjectsResponse> => {
      const qs = new URLSearchParams({
        bucket,
        prefix,
        delimiter: "/",
        maxKeys: "200",
      });
      if (continuationToken) {
        qs.set("continuationToken", continuationToken);
      }

      const res = await fetch(`/api/shelby/objects?${qs.toString()}`, { signal });
      if (!res.ok) {
        let message = `Failed to list objects (HTTP ${res.status}).`;
        let fix: string | undefined;
        try {
          const body = (await res.json()) as ShelbyApiError;
          if (body.error?.message) message = body.error.message;
          fix = body.error?.fix;
        } catch {
          // ignore
        }
        const err = new Error(message) as Error & { fix?: string; status?: number };
        err.fix = fix;
        err.status = res.status;
        throw err;
      }
      return (await res.json()) as ListObjectsResponse;
    },
    [bucket, prefix],
  );

  useEffect(() => {
    if (!connected || !bucket) return;
    const controller = new AbortController();

    fetchPage(null, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setListState({
          scope,
          folders: data.folders,
          objects: data.objects,
          nextContinuationToken: data.nextContinuationToken,
          isTruncated: data.isTruncated,
          error: null,
        });
        onReconcileListedKeys(data.objects.map((o) => o.key));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const typed = err as Error & { fix?: string; status?: number };
        setListState({
          scope,
          folders: [],
          objects: [],
          nextContinuationToken: null,
          isTruncated: false,
          error: {
            message: typed?.message || "Failed to list bucket objects.",
            fix: typed?.fix,
            status: typed?.status,
          },
        });
      });

    return () => controller.abort();
  }, [bucket, connected, fetchPage, onReconcileListedKeys, scope]);

  const isLoading = connected && Boolean(bucket) && listState.scope !== scope;

  const mergedObjects = useMemo(() => {
    const tombstoneKeys = new Set(Object.keys(deletedTombstones));
    const listedByKey = new Map<string, ShelbyObjectItem>();

    for (const item of listState.objects) {
      if (tombstoneKeys.has(item.key)) continue;
      listedByKey.set(item.key, item);
    }

    const merged: ShelbyObjectItem[] = [];

    for (const opt of optimisticUploads) {
      if (tombstoneKeys.has(opt.key)) continue;
      if (listedByKey.has(opt.key)) continue;
      const matchesPrefix = prefix ? opt.key.startsWith(prefix) : true;
      if (!matchesPrefix) continue;
      const remainder = prefix ? opt.key.slice(prefix.length) : opt.key;
      if (remainder.includes("/")) continue;
      merged.push({ ...opt, indexing: true });
    }

    for (const item of listedByKey.values()) {
      merged.push(item);
    }

    return merged;
  }, [deletedTombstones, listState.objects, optimisticUploads, prefix]);

  const mergedFolders = useMemo(() => {
    const folderSet = new Set(listState.folders);
    for (const opt of optimisticUploads) {
      if (prefix && !opt.key.startsWith(prefix)) continue;
      const remainder = prefix ? opt.key.slice(prefix.length) : opt.key;
      const slashIdx = remainder.indexOf("/");
      if (slashIdx > 0) {
        folderSet.add(`${prefix}${remainder.slice(0, slashIdx + 1)}`);
      }
    }
    return Array.from(folderSet).sort((a, b) => a.localeCompare(b));
  }, [listState.folders, optimisticUploads, prefix]);

  const totalActualBytes = useMemo(
    () => mergedObjects.reduce((sum, item) => sum + item.size, 0),
    [mergedObjects],
  );

  useEffect(() => {
    if (isLoading || !connected) return;
    let countedBytes = 0;
    for (const item of mergedObjects) {
      countedBytes += item.countedSizeBytes;
    }
    onObjectsLoaded({
      folders: mergedFolders,
      objects: mergedObjects,
      actualBytes: totalActualBytes,
      countedBytes,
      isTruncated: listState.isTruncated,
    });
  }, [
    connected,
    isLoading,
    listState.isTruncated,
    mergedFolders,
    mergedObjects,
    onObjectsLoaded,
    totalActualBytes,
  ]);

  const queryLower = searchQuery.trim().toLowerCase();
  const visibleFolders = useMemo(
    () =>
      queryLower
        ? mergedFolders.filter((f) => f.toLowerCase().includes(queryLower))
        : mergedFolders,
    [mergedFolders, queryLower],
  );

  const visibleObjects = useMemo(
    () =>
      queryLower
        ? mergedObjects.filter(
            (o) =>
              o.key.toLowerCase().includes(queryLower) ||
              o.name.toLowerCase().includes(queryLower),
          )
        : mergedObjects,
    [mergedObjects, queryLower],
  );

  const inspectedObject = useMemo(
    () => mergedObjects.find((o) => o.key === inspectedKey) ?? null,
    [inspectedKey, mergedObjects],
  );

  const validSelectedKeys = useMemo(() => {
    const present = new Set(mergedObjects.map((o) => o.key));
    return selectedKeys.filter((k) => present.has(k));
  }, [mergedObjects, selectedKeys]);

  const handleLoadMore = async () => {
    if (!listState.nextContinuationToken || loadingMore) return;
    setLoadingMore(true);
    try {
      const data = await fetchPage(listState.nextContinuationToken);
      setListState((prev) => {
        const existing = new Set(prev.objects.map((o) => o.key));
        const appended = data.objects.filter((o) => !existing.has(o.key));
        const folderUnion = Array.from(
          new Set([...prev.folders, ...data.folders]),
        ).sort((a, b) => a.localeCompare(b));
        return {
          ...prev,
          folders: folderUnion,
          objects: [...prev.objects, ...appended],
          nextContinuationToken: data.nextContinuationToken,
          isTruncated: data.isTruncated,
        };
      });
      onReconcileListedKeys(data.objects.map((o) => o.key));
    } catch (err: unknown) {
      onNotify({
        kind: "danger",
        title: "Failed to load next page",
        description: err instanceof Error ? err.message : "ListObjectsV2 error.",
      });
    } finally {
      setLoadingMore(false);
    }
  };

  const handleManualRefresh = () => {
    if (!connected || !bucket) return;
    fetchPage(null)
      .then((data) => {
        setListState({
          scope,
          folders: data.folders,
          objects: data.objects,
          nextContinuationToken: data.nextContinuationToken,
          isTruncated: data.isTruncated,
          error: null,
        });
        onReconcileListedKeys(data.objects.map((o) => o.key));
        onNotify({ kind: "info", title: "Listing refreshed" });
      })
      .catch((err: unknown) => {
        onNotify({
          kind: "danger",
          title: "Refresh failed",
          description: err instanceof Error ? err.message : "Unable to list bucket.",
        });
      });
  };

  const toggleSelect = (key: string) => {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const toggleSelectAll = () => {
    if (validSelectedKeys.length === visibleObjects.length) {
      setSelectedKeys([]);
    } else {
      setSelectedKeys(visibleObjects.map((o) => o.key));
    }
  };

  const prefixSegments = useMemo(() => {
    if (!prefix) return [];
    const parts = prefix.replace(/\/+$/, "").split("/").filter(Boolean);
    return parts.map((label, idx) => ({
      label,
      fullPrefix: `${parts.slice(0, idx + 1).join("/")}/`,
    }));
  }, [prefix]);

  const hasAuthFailure =
    !connected ||
    listState.error?.status === 401 ||
    doctorReport?.checks.some(
      (c) => c.status === "fail" && (c.httpStatus === 401 || c.id === "env"),
    );

  // Clean multi-user BYOK connect screen when no bucket session is active
  if (!connected) {
    return (
      <div className="py-6 sm:py-12">
        <ConnectBucketForm
          initialEndpoint={endpoint}
          onConnected={onConnected}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="sr-only">Object Explorer — {bucket}</h1>

      {/* Compact Single-Line Stats Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-secondary">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono tabular-nums">
          <span className="font-medium text-primary">
            {isLoading
              ? "…"
              : `${mergedObjects.length}${listState.isTruncated ? "+" : ""}`}{" "}
            {mergedObjects.length === 1 ? "file" : "files"}
          </span>
          <span className="text-muted">·</span>
          <span>
            {isLoading ? "…" : visibleFolders.length}{" "}
            {visibleFolders.length === 1 ? "folder" : "folders"}
          </span>
          <span className="text-muted">·</span>
          <span>{isLoading ? "…" : formatBytes(totalActualBytes)} total</span>
        </div>
        <span className="font-mono text-[11px] text-muted">Encrypted SSE-S3</span>
      </div>

      {/* Toolbar: Breadcrumbs + Folder Share + Filter + View Switcher */}
      <div className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-surface-2 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav
            aria-label="Bucket prefix breadcrumbs"
            className="flex min-w-0 flex-wrap items-center gap-1 font-mono text-xs"
          >
            <button
              type="button"
              onClick={() => onPrefixChange("")}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2 transition-colors",
                prefix === ""
                  ? "bg-surface-3 font-semibold text-primary"
                  : "text-secondary hover:bg-surface-3 hover:text-primary",
              )}
            >
              <Home className="size-3.5 text-accent-pink" aria-hidden="true" />
              <span className="max-w-44 truncate">{bucket}</span>
            </button>

            {prefixSegments.map((seg, idx) => {
              const isLast = idx === prefixSegments.length - 1;
              return (
                <div key={seg.fullPrefix} className="flex items-center gap-1">
                  <ChevronRight className="size-3.5 text-muted" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => onPrefixChange(seg.fullPrefix)}
                    className={cn(
                      "inline-flex h-7 items-center rounded-md px-2 transition-colors",
                      isLast
                        ? "bg-surface-3 font-semibold text-primary"
                        : "text-secondary hover:bg-surface-3 hover:text-primary",
                    )}
                  >
                    {seg.label}
                  </button>
                </div>
              );
            })}
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-disabled={!prefix ? "true" : undefined}
              onClick={() => {
                if (!prefix) {
                  onNotify({
                    kind: "info",
                    title: "Open a folder first",
                    description:
                      "Shelby folder shares require a non-empty prefix.",
                  });
                  return;
                }
                onShareFolder(prefix);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-default bg-surface-3 px-3 text-xs font-medium text-primary transition-colors hover:bg-surface-4 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            >
              <Share2 className="size-3.5 text-accent-coral" aria-hidden="true" />
              <span>Share Folder</span>
            </button>

            <button
              type="button"
              onClick={handleManualRefresh}
              aria-label="Refresh bucket listing"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-1 px-2.5 text-xs font-medium text-secondary transition-colors hover:border-border-default hover:text-primary"
            >
              <RefreshCw
                className={cn("size-3.5", isLoading && "animate-spin")}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>

            <div
              role="group"
              aria-label="View layout"
              className="inline-flex items-center rounded-lg border border-border-subtle bg-surface-1 p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === "table"}
                onClick={() => setViewMode("table")}
                aria-label="Table view"
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors",
                  viewMode === "table"
                    ? "bg-surface-3 text-primary"
                    : "text-muted hover:text-primary",
                )}
              >
                <List className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Table</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "grid"}
                onClick={() => setViewMode("grid")}
                aria-label="Grid view"
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors",
                  viewMode === "grid"
                    ? "bg-surface-3 text-primary"
                    : "text-muted hover:text-primary",
                )}
              >
                <Grid2x2 className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Grid</span>
              </button>
            </div>
          </div>
        </div>

        {/* Filter + Multi-Select Delete Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
          <div className="relative min-w-52 flex-1 sm:max-w-sm">
            <label htmlFor={searchId} className="visually-hidden">
              Filter objects in current prefix
            </label>
            <Search
              className="pointer-events-none absolute start-3 top-1/2 size-3.5 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              id={searchId}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter current prefix…"
              className="h-9 w-full rounded-lg border border-border-default bg-surface-3 ps-9 pe-3 text-sm text-primary placeholder:text-muted"
            />
          </div>

          {validSelectedKeys.length > 0 ? (
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs tabular-nums text-secondary">
                {validSelectedKeys.length} selected
              </span>
              <button
                type="button"
                aria-disabled={readOnly ? "true" : undefined}
                onClick={() => {
                  if (readOnly) {
                    onNotify({
                      kind: "info",
                      title: "Disabled in Read-Only mode",
                    });
                    return;
                  }
                  setDeleteTargets(validSelectedKeys);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-status-danger-border bg-status-danger-bg px-3 text-xs font-semibold text-status-danger transition-colors hover:bg-status-danger hover:text-accent-pink-ink aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>Delete Selected</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedKeys([])}
                className="inline-flex h-8 items-center rounded-lg border border-border-subtle px-2.5 text-xs text-secondary hover:text-primary"
              >
                Clear
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Inline Error Banner */}
      {listState.error ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-xl border border-status-danger-border bg-status-danger-bg p-4 text-sm text-status-danger sm:flex-row sm:items-start sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">{listState.error.message}</p>
              {listState.error.fix ? (
                <p className="mt-1 text-xs opacity-90">{listState.error.fix}</p>
              ) : null}
            </div>
          </div>
          {hasAuthFailure ? (
            <button
              type="button"
              onClick={onOpenDoctor}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-status-danger-border bg-surface-2 px-3 text-xs font-semibold text-primary hover:bg-surface-3"
            >
              <Stethoscope className="size-3.5" aria-hidden="true" />
              <span>Run Doctor</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Explorer Workspace + Optional Right Inspector */}
      <div
        className={cn(
          "grid items-start gap-5",
          inspectedObject ? "xl:grid-cols-[minmax(0,1fr)_22rem]" : "grid-cols-1",
        )}
      >
        <div className="min-w-0 space-y-4">
          {!isLoading && visibleFolders.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {visibleFolders.map((folderPrefix) => {
                const displayName = folderPrefix
                  .slice(prefix.length)
                  .replace(/\/$/, "");
                return (
                  <div
                    key={folderPrefix}
                    className="group flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-2 p-2.5 transition-colors hover:border-border-default hover:bg-surface-3"
                  >
                    <button
                      type="button"
                      onClick={() => onPrefixChange(folderPrefix)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                    >
                      <Folder
                        className="size-4 shrink-0 text-accent-coral"
                        aria-hidden="true"
                      />
                      <span
                        className="truncate font-mono text-xs font-medium text-primary"
                        title={folderPrefix}
                      >
                        {displayName}/
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onShareFolder(folderPrefix)}
                      aria-label={`Share folder ${displayName}`}
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-4 hover:text-primary"
                    >
                      <Share2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}

          {isLoading ? (
            <div className="space-y-2 rounded-xl border border-border-subtle bg-surface-2 p-4">
              {Array.from({ length: 5 }).map((_, idx) => (
                <div key={idx} className="shelby-skeleton h-11 w-full" />
              ))}
            </div>
          ) : visibleObjects.length === 0 && visibleFolders.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border-default bg-surface-2 px-6 py-14 text-center">
              <div className="flex size-12 items-center justify-center rounded-xl border border-border-default bg-surface-3 text-accent-pink">
                <FolderOpen className="size-6" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-primary">
                {searchQuery
                  ? "No matching objects"
                  : prefix
                    ? `Empty folder: ${prefix}`
                    : `"${bucket}" is empty`}
              </h2>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-secondary">
                {searchQuery
                  ? "Try clearing your search filter."
                  : "Upload datasets, checkpoints, or media to browse, verify, and share them."}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="inline-flex h-9 items-center rounded-lg border border-border-default bg-surface-3 px-4 text-xs font-medium text-primary hover:bg-surface-4"
                  >
                    Clear filter
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-disabled={readOnly ? "true" : undefined}
                    onClick={() => {
                      if (readOnly) {
                        onNotify({
                          kind: "info",
                          title: "Uploads disabled in Read-Only mode",
                        });
                        return;
                      }
                      onOpenUpload();
                    }}
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent-pink px-4 text-sm font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                  >
                    <Upload className="size-4" aria-hidden="true" />
                    <span>Upload Files</span>
                  </button>
                )}
              </div>
            </div>
          ) : viewMode === "table" ? (
            <div
              tabIndex={0}
              role="region"
              aria-labelledby={tableCaptionId}
              className="shelby-table-wrapper"
            >
              <table className="shelby-table text-xs">
                <caption id={tableCaptionId} className="visually-hidden">
                  Objects in bucket {bucket} {prefix ? `under prefix ${prefix}` : "at root"}
                </caption>
                <thead>
                  <tr className="border-b border-border-subtle text-[11px] font-semibold uppercase tracking-wider text-muted">
                    <th scope="col" className="w-10 px-3 py-3">
                      <input
                        type="checkbox"
                        checked={
                          visibleObjects.length > 0 &&
                          validSelectedKeys.length === visibleObjects.length
                        }
                        onChange={toggleSelectAll}
                        aria-label="Select all listed objects"
                        className="size-4 rounded"
                      />
                    </th>
                    <th scope="col" className="px-3 py-3">
                      Object Key
                    </th>
                    <th scope="col" className="px-3 py-3">
                      Size
                    </th>
                    <th scope="col" className="px-3 py-3">
                      ETag
                    </th>
                    <th scope="col" className="px-3 py-3">
                      Modified
                    </th>
                    <th scope="col" className="px-3 py-3 text-end">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {visibleObjects.map((item) => {
                    const checked = validSelectedKeys.includes(item.key);
                    const active = inspectedKey === item.key;
                    const kind = getMediaKind(item.key);
                    const RowIcon =
                      kind === "image"
                        ? FileImage
                        : kind === "video"
                          ? Film
                          : kind === "audio"
                            ? Music
                            : kind === "text"
                              ? FileCode2
                              : HardDrive;

                    return (
                      <tr
                        key={item.key}
                        className={cn(
                          "transition-colors hover:bg-surface-3/60",
                          active && "bg-accent-tint/60",
                        )}
                      >
                        <td className="px-3 py-2.5" data-label="Select">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelect(item.key)}
                            aria-label={`Select ${item.name}`}
                            className="size-4 rounded"
                          />
                        </td>
                        <th scope="row" className="max-w-xs px-3 py-2.5 font-normal">
                          <button
                            type="button"
                            onClick={() => setInspectedKey(item.key)}
                            className="flex min-w-0 max-w-full items-center gap-2 text-start"
                          >
                            <RowIcon
                              className="size-4 shrink-0 text-accent-coral"
                              aria-hidden="true"
                            />
                            <span
                              className="truncate font-mono text-xs font-medium text-primary hover:underline"
                              title={item.key}
                            >
                              {truncateMiddle(item.name, 46)}
                            </span>
                            {item.indexing ? (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-status-warning-border bg-status-warning-bg px-1.5 py-0.5 text-[10px] font-medium text-status-warning">
                                <Clock className="size-2.5" aria-hidden="true" />
                                <span>Indexing</span>
                              </span>
                            ) : null}
                          </button>
                        </th>
                        <td
                          className="whitespace-nowrap px-3 py-2.5 font-mono tabular-nums text-primary"
                          data-label="Size"
                        >
                          {formatBytes(item.size)}
                        </td>
                        <td
                          className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-secondary"
                          data-label="ETag"
                        >
                          {item.etagInfo?.normalized
                            ? truncateMiddle(item.etagInfo.normalized, 16)
                            : "—"}
                        </td>
                        <td
                          className="whitespace-nowrap px-3 py-2.5 font-mono tabular-nums text-secondary"
                          data-label="Modified"
                        >
                          {formatDateShort(item.lastModified)}
                        </td>
                        <td
                          className="whitespace-nowrap px-3 py-2.5 text-end"
                          data-label="Actions"
                        >
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setPreviewObject(item)}
                              aria-label={`Preview ${item.name}`}
                              className="inline-flex size-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface-4 hover:text-primary"
                            >
                              <Eye className="size-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-disabled={!item.canPresign ? "true" : undefined}
                              aria-label={
                                item.canPresign
                                  ? `Share ${item.name}`
                                  : `Cannot presign ${item.name}`
                              }
                              onClick={() => {
                                if (!item.canPresign) {
                                  onNotify({
                                    kind: "warning",
                                    title: "Cannot presign dot-segment key",
                                    description:
                                      "Keys containing '.' or '..' segments cannot be presigned by Shelby.",
                                  });
                                  return;
                                }
                                onShareObject(item);
                              }}
                              className="inline-flex size-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface-4 hover:text-primary aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
                            >
                              <Share2 className="size-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onVerifyObject(item)}
                              aria-label={`Verify MD5 for ${item.name}`}
                              className="inline-flex size-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface-4 hover:text-status-success"
                            >
                              <ShieldCheck className="size-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenSnippets(item)}
                              aria-label={`Copy integration snippets for ${item.name}`}
                              className="inline-flex size-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface-4 hover:text-accent-coral"
                            >
                              <Code2 className="size-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-disabled={readOnly ? "true" : undefined}
                              aria-label={`Delete ${item.name}`}
                              onClick={() => {
                                if (readOnly) {
                                  onNotify({
                                    kind: "info",
                                    title: "Disabled in Read-Only mode",
                                  });
                                  return;
                                }
                                setDeleteTargets([item.key]);
                              }}
                              className="inline-flex size-7 items-center justify-center rounded-md text-secondary transition-colors hover:bg-status-danger-bg hover:text-status-danger aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {visibleObjects.map((item) => {
                const active = inspectedKey === item.key;
                return (
                  <article
                    key={item.key}
                    className={cn(
                      "shelby-grid-item flex flex-col overflow-hidden rounded-xl border bg-surface-2 transition-colors",
                      active
                        ? "border-accent-pink"
                        : "border-border-subtle hover:border-border-default",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewObject(item)}
                      className="block w-full text-start"
                      aria-label={`Preview ${item.name}`}
                    >
                      <LazyGridThumbnail bucket={bucket} item={item} />
                    </button>

                    <div className="flex flex-1 flex-col justify-between gap-2 p-3">
                      <div>
                        <button
                          type="button"
                          onClick={() => setInspectedKey(item.key)}
                          className="w-full truncate text-start font-mono text-xs font-semibold text-primary hover:underline"
                          title={item.key}
                        >
                          {item.name}
                        </button>
                        <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-muted">
                          <span>{formatBytes(item.size)}</span>
                          <span>{formatDateShort(item.lastModified)}</span>
                        </div>
                        {item.indexing ? (
                          <span className="mt-1.5 inline-flex items-center gap-1 rounded border border-status-warning-border bg-status-warning-bg px-1.5 py-0.5 text-[10px] font-medium text-status-warning">
                            Indexing
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center justify-between gap-1 border-t border-border-subtle pt-2">
                        <button
                          type="button"
                          onClick={() => setInspectedKey(item.key)}
                          className="rounded-md px-2 py-1 text-[11px] font-medium text-secondary hover:bg-surface-3 hover:text-primary"
                        >
                          Inspect
                        </button>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-disabled={!item.canPresign ? "true" : undefined}
                            aria-label={`Share ${item.name}`}
                            onClick={() => {
                              if (!item.canPresign) return;
                              onShareObject(item);
                            }}
                            className="inline-flex size-7 items-center justify-center rounded-md text-secondary hover:bg-surface-3 hover:text-primary aria-disabled:opacity-40"
                          >
                            <Share2 className="size-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-disabled={readOnly ? "true" : undefined}
                            aria-label={`Delete ${item.name}`}
                            onClick={() => {
                              if (readOnly) return;
                              setDeleteTargets([item.key]);
                            }}
                            className="inline-flex size-7 items-center justify-center rounded-md text-secondary hover:bg-status-danger-bg hover:text-status-danger aria-disabled:opacity-40"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {listState.isTruncated && listState.nextContinuationToken ? (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                disabled={loadingMore}
                onClick={handleLoadMore}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-border-default bg-surface-2 px-4 text-xs font-medium text-primary transition-colors hover:bg-surface-3 disabled:opacity-60"
              >
                <span>{loadingMore ? "Loading…" : "Load more"}</span>
              </button>
            </div>
          ) : null}
        </div>

        {inspectedObject ? (
          <ObjectInspector
            bucket={bucket}
            object={inspectedObject}
            readOnly={readOnly}
            onClose={() => setInspectedKey(null)}
            onPreview={(item) => setPreviewObject(item)}
            onShare={onShareObject}
            onVerify={onVerifyObject}
            onOpenSnippets={onOpenSnippets}
            onDelete={(item) => setDeleteTargets([item.key])}
            onNotify={onNotify}
          />
        ) : null}
      </div>

      <MediaLightbox
        open={previewObject !== null}
        onClose={() => setPreviewObject(null)}
        bucket={bucket}
        object={previewObject}
        onNotify={onNotify}
      />

      <DeleteDialog
        open={deleteTargets.length > 0}
        onClose={() => setDeleteTargets([])}
        bucket={bucket}
        keys={deleteTargets}
        onDeleted={(deleted) => {
          const deletedSet = new Set(deleted);
          setListState((prev) => ({
            ...prev,
            objects: prev.objects.filter((o) => !deletedSet.has(o.key)),
          }));
          onDeletedKeys(deleted);
          setSelectedKeys((prev) => prev.filter((k) => !deletedSet.has(k)));
          if (inspectedKey && deletedSet.has(inspectedKey)) {
            setInspectedKey(null);
          }
          onNotify({
            kind: "success",
            title:
              deleted.length === 1
                ? "Object deleted"
                : `${deleted.length} objects deleted`,
          });
        }}
      />
    </div>
  );
}
