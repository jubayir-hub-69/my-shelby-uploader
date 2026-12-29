"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Code2,
  Database,
  ExternalLink,
  FolderOpen,
  Lock,
  LogOut,
  Menu,
  Palette,
  Plug,
  Search,
  ShieldCheck,
  Stethoscope,
  Unplug,
  Upload,
  X,
} from "lucide-react";

import { ExplorerView } from "@/components/explorer/ExplorerView";
import { clearMediaQueueCache } from "@/components/explorer/media-queue";
import { FolderShareModal } from "@/components/share/FolderShareModal";
import { ShareObjectModal } from "@/components/share/ShareObjectModal";
import { IntegrationView } from "@/components/snippets/IntegrationView";
import { MediaStudioView } from "@/components/studio/MediaStudioView";
import { ConnectBucketForm } from "@/components/ui/ConnectBucketForm";
import { ConnectBucketModal } from "@/components/ui/ConnectBucketModal";
import { PasscodeGate } from "@/components/ui/PasscodeGate";
import {
  cycleThemePreference,
  ThemeToggle,
} from "@/components/ui/ThemeToggle";
import {
  ToastRegion,
  type ToastInput,
  type ToastItem,
} from "@/components/ui/ToastRegion";
import { UploadView } from "@/components/uploader/UploadView";
import { VerifyDoctorView } from "@/components/verifier/VerifyDoctorView";
import {
  CommandPalette,
  type WorkspaceTabId,
} from "@/components/workspace/CommandPalette";
import { StorageMeter } from "@/components/workspace/StorageMeter";
import { cn } from "@/lib/shelby/cn";
import type {
  AuthStatusResponse,
  BucketInfo,
  BucketsResponse,
  DoctorReport,
  RuntimeCapabilities,
  SessionStatusResponse,
  ShelbyObjectItem,
  SnippetContext,
} from "@/lib/shelby/types";

export interface WorkspaceShellProps {
  initialSession: SessionStatusResponse;
  initialAuth: AuthStatusResponse;
  capabilities: RuntimeCapabilities;
}

const NAV_ITEMS: ReadonlyArray<{
  id: WorkspaceTabId;
  label: string;
  Icon: typeof FolderOpen;
  group: "primary" | "tools";
}> = [
  { id: "explorer", label: "Explorer", Icon: FolderOpen, group: "primary" },
  { id: "upload", label: "Upload", Icon: Upload, group: "primary" },
  { id: "verify-doctor", label: "Verify & Doctor", Icon: ShieldCheck, group: "primary" },
  { id: "integrate", label: "Integrate", Icon: Code2, group: "primary" },
  { id: "media-studio", label: "Media Studio", Icon: Palette, group: "tools" },
];

function ShelbyMark() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="size-6 shrink-0"
    >
      <rect width="64" height="64" rx="16" fill="#151112" />
      <rect
        x="1.5"
        y="1.5"
        width="61"
        height="61"
        rx="14.5"
        stroke="#4A3F40"
        strokeWidth="1.5"
      />
      <path
        d="M32 11L49.5 21.1V28.4L42.8 32.2V24.9L32 18.7L21.2 24.9V32.2L14.5 28.4V21.1L32 11Z"
        fill="#FF77C9"
      />
      <path
        d="M14.5 35.6L21.2 31.8V39.1L32 45.3L42.8 39.1V31.8L49.5 35.6V42.9L32 53L14.5 42.9V35.6Z"
        fill="#FF77C9"
      />
      <path
        d="M32 24.5L38.5 28.25V35.75L32 39.5L25.5 35.75V28.25L32 24.5Z"
        fill="#FD8565"
      />
    </svg>
  );
}

export function WorkspaceShell({
  initialSession,
  initialAuth,
  capabilities,
}: WorkspaceShellProps) {
  const bucketSelectId = useId();
  const drawerRef = useRef<HTMLDialogElement | null>(null);
  const drawerScrollerRef = useRef<HTMLDivElement | null>(null);
  const drawerSheetRef = useRef<HTMLDivElement | null>(null);
  const drawerOpenRef = useRef(false);

  const [session, setSession] = useState<SessionStatusResponse>(initialSession);
  const [auth, setAuth] = useState<AuthStatusResponse>(initialAuth);
  const [activeTab, setActiveTab] = useState<WorkspaceTabId>("explorer");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [prodWarningDismissed, setProdWarningDismissed] = useState(false);

  // Bucket & navigation state
  const [activeBucket, setActiveBucket] = useState(initialSession.bucket ?? "");
  const [buckets, setBuckets] = useState<BucketInfo[]>(
    initialSession.bucket
      ? [{ name: initialSession.bucket, creationDate: null, isDefault: true }]
      : [],
  );
  const [prefix, setPrefix] = useState("");
  const [selectedObjectKey, setSelectedObjectKey] = useState<string | null>(null);
  const [explorerRefreshNonce, setExplorerRefreshNonce] = useState(0);
  const [sessionVersion, setSessionVersion] = useState(0);

  // Listing snapshot for StorageMeter & CommandPalette
  const [listingSummary, setListingSummary] = useState<{
    folders: string[];
    objects: ShelbyObjectItem[];
    actualBytes: number;
    countedBytes: number;
    isTruncated: boolean;
  }>({
    folders: [],
    objects: [],
    actualBytes: 0,
    countedBytes: 0,
    isTruncated: false,
  });

  // Listing-lag optimistic uploads & 15s delete tombstones
  const [optimisticUploads, setOptimisticUploads] = useState<ShelbyObjectItem[]>([]);
  const [deletedTombstones, setDeletedTombstones] = useState<Record<string, number>>({});

  // Doctor report
  const [doctorReport, setDoctorReport] = useState<DoctorReport | null>(null);
  const [verifyFocus, setVerifyFocus] = useState<{
    section: "doctor" | "verifier";
    key?: string;
    nonce: number;
  }>({ section: "doctor", nonce: 0 });

  // Snippets context
  const [snippetContext, setSnippetContext] = useState<SnippetContext>({
    bucket: initialSession.bucket ?? "",
    endpoint: initialSession.endpoint,
  });

  // Share Modals
  const [shareObject, setShareObject] = useState<ShelbyObjectItem | null>(null);
  const [shareFolderPrefix, setShareFolderPrefix] = useState<string | null>(null);

  // Top-layer native popover="manual" toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const handleNotify = useCallback((toast: ToastInput) => {
    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `toast-${Date.now()}-${Math.floor(performance.now() * 1000)}`;
    setToasts((prev) => [
      ...prev.slice(-3),
      { ...toast, id, createdAt: Date.now() },
    ]);
  }, []);

  const handleDismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // BYOK users own their bucket -> always full read/write & never gated by server passcode
  const effectiveReadOnly = session.source === "env" ? capabilities.readOnly : false;
  const passcodeLocked =
    session.source === "env" && auth.authRequired && !auth.authenticated;
  const canAccessApi = session.connected && !passcodeLocked;
  const activeEndpoint = session.endpoint;

  // Global Cmd/Ctrl+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!passcodeLocked) {
          setCommandOpen((prev) => !prev);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [passcodeLocked]);

  // Read-only Doctor check + reachable bucket discovery whenever connected session changes
  useEffect(() => {
    if (!canAccessApi) return;
    const controller = new AbortController();

    fetch("/api/shelby/doctor", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as DoctorReport;
      })
      .then((report) => {
        if (!controller.signal.aborted && report) {
          setDoctorReport(report);
        }
      })
      .catch(() => {
        // Doctor tab surfaces detailed connectivity errors on demand
      });

    fetch("/api/shelby/buckets", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as BucketsResponse;
      })
      .then((data) => {
        if (!controller.signal.aborted && data && data.buckets.length > 0) {
          setBuckets(data.buckets);
          setActiveBucket((prev) => prev || data.defaultBucket);
        }
      })
      .catch(() => {
        // Keep activeBucket fallback
      });

    return () => controller.abort();
  }, [canAccessApi, sessionVersion]);

  // Native swipeable mobile <dialog className="shelby-drawer"> controller
  const openMobileDrawer = useCallback(async () => {
    const dialog = drawerRef.current;
    const scroller = drawerScrollerRef.current;
    if (!dialog || !scroller || dialog.open) return;

    drawerOpenRef.current = true;
    setDrawerOpen(true);
    dialog.showModal();

    if (typeof CSS === "undefined" || !CSS.supports("scroll-initial-target", "nearest")) {
      scroller.scrollTo({ left: scroller.offsetWidth, behavior: "instant" });
      await new Promise<void>((resolve) =>
        window.requestAnimationFrame(() =>
          window.requestAnimationFrame(() => resolve()),
        ),
      );
    }
    scroller.scrollTo({ left: 0, behavior: "auto" });
  }, []);

  const closeMobileDrawer = useCallback(() => {
    const scroller = drawerScrollerRef.current;
    if (!scroller) return;
    scroller.scrollTo({ left: scroller.offsetWidth, behavior: "auto" });
  }, []);

  useEffect(() => {
    const dialog = drawerRef.current;
    const scroller = drawerScrollerRef.current;
    const sheet = drawerSheetRef.current;
    if (!dialog || !scroller || !sheet) return;

    const threshold = Math.max(0.001, 1 / Math.max(320, window.innerWidth));
    const observer = new IntersectionObserver(
      (entries) => {
        const latest = entries.at(-1);
        if (!latest || !drawerOpenRef.current) return;
        if (latest.intersectionRatio < threshold && dialog.open) {
          drawerOpenRef.current = false;
          dialog.close();
          setDrawerOpen(false);
        }
      },
      { root: dialog, threshold: [threshold, 1] },
    );
    observer.observe(sheet);

    let removeScrollFallback: (() => void) | undefined;
    if (typeof CSS === "undefined" || !CSS.supports("animation-timeline", "scroll()")) {
      const onScroll = () => {
        const ratio = Math.max(
          0,
          Math.min(1, 1 - scroller.scrollLeft / Math.max(1, sheet.offsetWidth)),
        );
        dialog.style.setProperty("--drawer-backdrop", String(ratio));
      };
      scroller.addEventListener("scroll", onScroll, { passive: true });
      removeScrollFallback = () => scroller.removeEventListener("scroll", onScroll);
    }

    return () => {
      observer.disconnect();
      removeScrollFallback?.();
    };
  }, []);

  const handleSessionConnected = useCallback(
    (nextSession: SessionStatusResponse) => {
      clearMediaQueueCache();
      setSession(nextSession);
      const nextBucket = nextSession.bucket ?? "";
      setActiveBucket(nextBucket);
      setBuckets(
        nextBucket
          ? [{ name: nextBucket, creationDate: null, isDefault: true }]
          : [],
      );
      setPrefix("");
      setSelectedObjectKey(null);
      setOptimisticUploads([]);
      setDeletedTombstones({});
      setDoctorReport(null);
      setListingSummary({
        folders: [],
        objects: [],
        actualBytes: 0,
        countedBytes: 0,
        isTruncated: false,
      });
      setSnippetContext({
        bucket: nextBucket,
        endpoint: nextSession.endpoint,
      });
      setSessionVersion((v) => v + 1);
      setExplorerRefreshNonce((n) => n + 1);
      setActiveTab("explorer");
      handleNotify({
        kind: "success",
        title: `Connected to ${nextBucket}`,
      });
    },
    [handleNotify],
  );

  const handleDisconnectSession = async () => {
    if (disconnecting) return;
    setDisconnecting(true);
    try {
      const res = await fetch("/api/shelby/session", { method: "DELETE" });
      const nextSession: SessionStatusResponse = res.ok
        ? ((await res.json()) as SessionStatusResponse)
        : {
            connected: false,
            source: "none",
            bucket: null,
            endpoint: session.endpoint,
            canDisconnect: false,
          };

      clearMediaQueueCache();
      setSession(nextSession);
      const nextBucket = nextSession.bucket ?? "";
      setActiveBucket(nextBucket);
      setBuckets(
        nextBucket
          ? [{ name: nextBucket, creationDate: null, isDefault: true }]
          : [],
      );
      setPrefix("");
      setSelectedObjectKey(null);
      setOptimisticUploads([]);
      setDeletedTombstones({});
      setDoctorReport(null);
      setListingSummary({
        folders: [],
        objects: [],
        actualBytes: 0,
        countedBytes: 0,
        isTruncated: false,
      });
      setSnippetContext({
        bucket: nextBucket,
        endpoint: nextSession.endpoint,
      });
      setSessionVersion((v) => v + 1);
      setExplorerRefreshNonce((n) => n + 1);
      setActiveTab("explorer");
      handleNotify({
        kind: "info",
        title: nextSession.connected
          ? `Disconnected key · using ${nextSession.bucket}`
          : "Bucket disconnected",
      });
    } catch {
      handleNotify({
        kind: "danger",
        title: "Could not disconnect session",
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const handleBucketSwitch = (nextBucket: string) => {
    if (nextBucket === activeBucket) return;
    clearMediaQueueCache();
    setActiveBucket(nextBucket);
    setPrefix("");
    setSelectedObjectKey(null);
    setOptimisticUploads([]);
    setDeletedTombstones({});
    setSnippetContext((prev) => ({
      ...prev,
      bucket: nextBucket,
      key: undefined,
      prefix: undefined,
    }));
  };

  const handleUploaded = useCallback((item: ShelbyObjectItem) => {
    setOptimisticUploads((prev) => [
      { ...item, indexing: true },
      ...prev.filter((existing) => existing.key !== item.key),
    ]);
    window.setTimeout(() => setExplorerRefreshNonce((n) => n + 1), 2500);
    window.setTimeout(() => setExplorerRefreshNonce((n) => n + 1), 6000);
  }, []);

  const handleReconcileListedKeys = useCallback((listedKeys: string[]) => {
    if (listedKeys.length === 0) return;
    const set = new Set(listedKeys);
    setOptimisticUploads((prev) => {
      const remaining = prev.filter((item) => !set.has(item.key));
      return remaining.length === prev.length ? prev : remaining;
    });
  }, []);

  const handleDeletedKeys = useCallback((keys: string[]) => {
    const now = Date.now();
    setDeletedTombstones((prev) => {
      const next = { ...prev };
      for (const k of keys) next[k] = now;
      return next;
    });
    setOptimisticUploads((prev) => prev.filter((item) => !keys.includes(item.key)));
    window.setTimeout(() => setExplorerRefreshNonce((n) => n + 1), 3500);
    window.setTimeout(() => {
      setDeletedTombstones((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const k of keys) {
          if (next[k] === now) {
            delete next[k];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 15_000);
  }, []);

  const handleOpenSnippets = useCallback(
    (ctx: SnippetContext) => {
      setSnippetContext({
        ...ctx,
        bucket: ctx.bucket || activeBucket,
        endpoint: ctx.endpoint || activeEndpoint,
      });
      setActiveTab("integrate");
    },
    [activeBucket, activeEndpoint],
  );

  const handleNavigateTab = useCallback(
    (tab: WorkspaceTabId, opts?: { section?: "doctor" | "verifier"; key?: string }) => {
      if (tab === "verify-doctor" && (opts?.section || opts?.key)) {
        setVerifyFocus((prev) => ({
          section: opts.section ?? prev.section,
          key: opts.key,
          nonce: prev.nonce + 1,
        }));
      }
      setActiveTab(tab);
      closeMobileDrawer();
    },
    [closeMobileDrawer],
  );

  const handleSignOutPasscode = async () => {
    try {
      await fetch("/api/shelby/auth", { method: "DELETE" });
    } catch {
      // Force local lock regardless
    }
    clearMediaQueueCache();
    setAuth((prev) => ({ ...prev, authenticated: false }));
    handleNotify({ kind: "info", title: "Signed out of Shelby Studio" });
  };

  const doctorHealthy = doctorReport?.ok === true;
  const doctorFailed = doctorReport !== null && !doctorReport.ok;

  const renderSidebarNav = (mobile: boolean) => (
    <div className="flex h-full flex-col justify-between gap-4 p-3">
      <div className="space-y-4">
        {/* Brand Row */}
        <div className="flex items-center justify-between gap-2 px-1.5 pt-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <ShelbyMark />
            {!sidebarCollapsed || mobile ? (
              <div className="min-w-0">
                <span className="block truncate text-sm font-bold tracking-tight text-primary">
                  Shelby Studio
                </span>
                <span className="block font-mono text-[10px] text-muted">
                  Shelby S3
                </span>
              </div>
            ) : null}
          </div>
          {mobile ? (
            <button
              type="button"
              autoFocus
              onClick={closeMobileDrawer}
              aria-label="Close navigation menu"
              className="inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface-3 hover:text-primary"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-3 hover:text-primary"
            >
              {sidebarCollapsed ? (
                <ChevronRight className="size-4" aria-hidden="true" />
              ) : (
                <ChevronLeft className="size-4" aria-hidden="true" />
              )}
            </button>
          )}
        </div>

        {/* Active Bucket Card */}
        {!sidebarCollapsed || mobile ? (
          <div className="rounded-xl border border-border-subtle bg-surface-2 p-2.5">
            {session.connected ? (
              <>
                <div className="flex items-center justify-between gap-1.5">
                  <label
                    htmlFor={mobile ? `${bucketSelectId}-m` : bucketSelectId}
                    className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted"
                  >
                    <Database className="size-3 text-accent-pink" aria-hidden="true" />
                    <span>Bucket</span>
                  </label>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        closeMobileDrawer();
                        setConnectModalOpen(true);
                      }}
                      title="Switch or connect another bucket"
                      aria-label="Switch or connect bucket"
                      className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-3 hover:text-primary"
                    >
                      <ArrowLeftRight className="size-3" aria-hidden="true" />
                    </button>
                    {session.canDisconnect ? (
                      <button
                        type="button"
                        disabled={disconnecting}
                        onClick={() => void handleDisconnectSession()}
                        title="Disconnect bucket session"
                        aria-label="Disconnect bucket"
                        className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-status-danger-bg hover:text-status-danger disabled:opacity-50"
                      >
                        <Unplug className="size-3" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </div>

                {buckets.length > 1 ? (
                  <select
                    id={mobile ? `${bucketSelectId}-m` : bucketSelectId}
                    value={activeBucket}
                    onChange={(e) => handleBucketSwitch(e.target.value)}
                    className="mt-1.5 h-8 w-full rounded-lg border border-border-default bg-surface-3 px-2 font-mono text-xs text-primary"
                  >
                    {buckets.map((b) => (
                      <option key={b.name} value={b.name}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p
                    id={mobile ? `${bucketSelectId}-m` : bucketSelectId}
                    className="mt-1 truncate font-mono text-xs font-medium text-primary"
                    title={activeBucket}
                  >
                    {activeBucket}
                  </p>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  closeMobileDrawer();
                  setConnectModalOpen(true);
                }}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-accent-pink px-3 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover"
              >
                <Plug className="size-3.5" aria-hidden="true" />
                <span>Connect Bucket</span>
              </button>
            )}
          </div>
        ) : null}

        {/* Primary Workspace Nav */}
        <nav aria-label={mobile ? "Mobile workspace" : "Workspace"} className="space-y-1">
          {NAV_ITEMS.filter((item) => item.group === "primary").map((item) => {
            const Icon = item.Icon;
            const current = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={current ? "page" : undefined}
                onClick={() => handleNavigateTab(item.id)}
                title={sidebarCollapsed && !mobile ? item.label : undefined}
                className={cn(
                  "shelby-touch-target relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors",
                  current
                    ? "bg-surface-3 text-primary"
                    : "text-secondary hover:bg-surface-2 hover:text-primary",
                  sidebarCollapsed && !mobile && "justify-center px-0",
                )}
              >
                {current ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-1.5 start-0 w-0.5 rounded-full bg-accent-pink"
                  />
                ) : null}
                <Icon
                  className={cn(
                    "size-4 shrink-0",
                    current ? "text-accent-pink" : "text-muted",
                  )}
                  aria-hidden="true"
                />
                {!sidebarCollapsed || mobile ? <span>{item.label}</span> : null}
              </button>
            );
          })}

          <div className="pt-3">
            {!sidebarCollapsed || mobile ? (
              <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                Tools
              </p>
            ) : (
              <div className="mx-2 my-1 border-t border-border-subtle" />
            )}
            {NAV_ITEMS.filter((item) => item.group === "tools").map((item) => {
              const Icon = item.Icon;
              const current = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={current ? "page" : undefined}
                  onClick={() => handleNavigateTab(item.id)}
                  title={sidebarCollapsed && !mobile ? item.label : undefined}
                  className={cn(
                    "shelby-touch-target relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors",
                    current
                      ? "bg-surface-3 text-primary"
                      : "text-secondary hover:bg-surface-2 hover:text-primary",
                    sidebarCollapsed && !mobile && "justify-center px-0",
                  )}
                >
                  {current ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-1.5 start-0 w-0.5 rounded-full bg-accent-pink"
                    />
                  ) : null}
                  <Icon
                    className={cn(
                      "size-4 shrink-0",
                      current ? "text-accent-pink" : "text-muted",
                    )}
                    aria-hidden="true"
                  />
                  {!sidebarCollapsed || mobile ? <span>{item.label}</span> : null}
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      {/* Compact Storage Footer (only when connected) */}
      {session.connected && (!sidebarCollapsed || mobile) ? (
        <StorageMeter
          actualBytes={listingSummary.actualBytes}
          estimatedCountedBytes={listingSummary.countedBytes}
          objectCount={listingSummary.objects.length}
          isTruncated={listingSummary.isTruncated}
        />
      ) : null}
    </div>
  );

  return (
    <div className="flex min-h-dvh">
      {/* Desktop Sidebar */}
      <aside
        aria-label="Workspace sidebar"
        className={cn(
          "sticky top-0 hidden h-dvh shrink-0 border-e border-border-subtle bg-surface-1 transition-[width] duration-200 md:block",
          sidebarCollapsed ? "w-16" : "w-60",
        )}
      >
        {renderSidebarNav(false)}
      </aside>

      {/* Mobile Swipeable Native <dialog className="shelby-drawer"> */}
      <dialog
        ref={drawerRef}
        id="mobile-nav-drawer"
        className="shelby-drawer"
        aria-label="Workspace navigation"
        onClick={(e) => {
          if (drawerSheetRef.current && !drawerSheetRef.current.contains(e.target as Node)) {
            closeMobileDrawer();
          }
        }}
        onCancel={(e) => {
          if (e.cancelable) {
            e.preventDefault();
            closeMobileDrawer();
          }
        }}
      >
        <div ref={drawerScrollerRef} className="shelby-drawer-scroller">
          <div ref={drawerSheetRef} className="shelby-drawer-sheet">
            {renderSidebarNav(true)}
          </div>
        </div>
      </dialog>

      {/* Right Column: Clean Topbar + Main + Footer */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-border-subtle bg-header px-4 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={openMobileDrawer}
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              aria-controls="mobile-nav-drawer"
              className="inline-flex size-9 items-center justify-center rounded-lg border border-border-default bg-surface-2 text-primary hover:bg-surface-3 md:hidden"
            >
              <Menu className="size-4" aria-hidden="true" />
            </button>

            <p className="truncate text-sm font-semibold tracking-tight text-primary sm:text-base">
              {NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? "Shelby Studio"}
            </p>

            {effectiveReadOnly ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-status-info-border bg-status-info-bg px-2.5 py-0.5 text-[11px] font-semibold text-status-info">
                <Lock className="size-3" aria-hidden="true" />
                <span>Read-Only</span>
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Command Palette Trigger */}
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="Open command palette (Ctrl+K)"
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-border-default bg-surface-2 px-2.5 text-xs text-secondary transition-colors hover:bg-surface-3 hover:text-primary"
            >
              <Search className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="hidden rounded border border-border-subtle bg-surface-1 px-1.5 py-0.5 font-mono text-[10px] text-muted sm:inline">
                ⌘K
              </kbd>
            </button>

            {/* Status Pill (Healthy / Alert when connected; Connect when disconnected) */}
            {session.connected ? (
              <button
                type="button"
                onClick={() =>
                  handleNavigateTab("verify-doctor", { section: "doctor" })
                }
                className={cn(
                  "inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                  doctorHealthy
                    ? "border-status-success-border bg-status-success-bg text-status-success"
                    : doctorFailed
                      ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                      : "border-border-default bg-surface-2 text-secondary hover:bg-surface-3 hover:text-primary",
                )}
              >
                <Stethoscope className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden md:inline">
                  {doctorHealthy ? "Healthy" : doctorFailed ? "Alert" : "Status"}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConnectModalOpen(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent-pink px-3 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover"
              >
                <Plug className="size-3.5" aria-hidden="true" />
                <span>Connect</span>
              </button>
            )}

            {/* Primary Upload CTA (shown when connected) */}
            {session.connected ? (
              <button
                type="button"
                aria-disabled={effectiveReadOnly ? "true" : undefined}
                onClick={() => {
                  if (effectiveReadOnly) {
                    handleNotify({
                      kind: "info",
                      title: "Disabled in Read-Only mode",
                    });
                    return;
                  }
                  setActiveTab("upload");
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent-pink px-3 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                <Upload className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Upload</span>
              </button>
            ) : null}

            <ThemeToggle compact />

            {session.source === "env" && auth.authRequired && auth.authenticated ? (
              <button
                type="button"
                onClick={handleSignOutPasscode}
                aria-label="Sign out of Shelby Studio"
                className="inline-flex size-9 items-center justify-center rounded-lg border border-border-default bg-surface-2 text-secondary transition-colors hover:bg-surface-3 hover:text-primary"
              >
                <LogOut className="size-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </header>

        {/* Main Workspace Region */}
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 px-4 py-6 focus:outline-none sm:px-6"
        >
          {/* Only warn about unprotected server credentials when using shared server .env in production */}
          {session.source === "env" &&
          capabilities.unprotectedProduction &&
          !prodWarningDismissed ? (
            <div
              role="status"
              className="flex items-start justify-between gap-3 rounded-xl border border-status-warning-border bg-status-warning-bg px-4 py-3 text-xs text-status-warning"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <p className="leading-relaxed">
                  Server credentials are active in production without{" "}
                  <code className="font-mono">SHELBY_STUDIO_ACCESS_TOKEN</code> or{" "}
                  <code className="font-mono">SHELBY_STUDIO_READ_ONLY=true</code>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProdWarningDismissed(true)}
                aria-label="Dismiss production warning"
                className="inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-surface-3/40"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {activeTab === "explorer" ? (
            <ExplorerView
              bucket={activeBucket}
              endpoint={activeEndpoint}
              prefix={prefix}
              connected={session.connected}
              readOnly={effectiveReadOnly}
              doctorReport={doctorReport}
              optimisticUploads={optimisticUploads}
              deletedTombstones={deletedTombstones}
              refreshNonce={explorerRefreshNonce}
              selectedObjectKey={selectedObjectKey}
              onSelectObjectKey={setSelectedObjectKey}
              onConnected={handleSessionConnected}
              onPrefixChange={(nextPrefix) => {
                setPrefix(nextPrefix);
                setSelectedObjectKey(null);
              }}
              onObjectsLoaded={setListingSummary}
              onReconcileListedKeys={handleReconcileListedKeys}
              onDeletedKeys={handleDeletedKeys}
              onShareObject={(item) => setShareObject(item)}
              onShareFolder={(p) => setShareFolderPrefix(p)}
              onVerifyObject={(item) =>
                handleNavigateTab("verify-doctor", {
                  section: "verifier",
                  key: item.key,
                })
              }
              onOpenSnippets={(item) =>
                handleOpenSnippets({
                  bucket: activeBucket,
                  key: item.key,
                  prefix,
                  endpoint: activeEndpoint,
                  filename: item.name,
                })
              }
              onOpenUpload={() => setActiveTab("upload")}
              onOpenDoctor={() =>
                handleNavigateTab("verify-doctor", { section: "doctor" })
              }
              onNotify={handleNotify}
            />
          ) : null}

          {activeTab === "upload" ? (
            session.connected ? (
              <UploadView
                bucket={activeBucket}
                currentPrefix={prefix}
                capabilities={capabilities}
                readOnly={effectiveReadOnly}
                onUploaded={handleUploaded}
                onOpenSnippets={handleOpenSnippets}
                onNotify={handleNotify}
                onNavigateExplorer={(targetPrefix?: string) => {
                  if (typeof targetPrefix === "string") {
                    setPrefix(targetPrefix);
                  }
                  setActiveTab("explorer");
                }}
              />
            ) : (
              <div className="py-6 sm:py-12">
                <ConnectBucketForm
                  initialEndpoint={activeEndpoint}
                  onConnected={handleSessionConnected}
                />
              </div>
            )
          ) : null}

          {activeTab === "verify-doctor" ? (
            session.connected ? (
              <VerifyDoctorView
                key={`${verifyFocus.section}:${verifyFocus.key ?? ""}:${verifyFocus.nonce}:${sessionVersion}`}
                bucket={activeBucket}
                endpoint={activeEndpoint}
                initialKey={verifyFocus.key}
                initialSection={verifyFocus.section}
                capabilities={capabilities}
                readOnly={effectiveReadOnly}
                doctorReport={doctorReport}
                onDoctorUpdated={setDoctorReport}
                onNotify={handleNotify}
              />
            ) : (
              <div className="py-6 sm:py-12">
                <ConnectBucketForm
                  initialEndpoint={activeEndpoint}
                  onConnected={handleSessionConnected}
                />
              </div>
            )
          ) : null}

          {activeTab === "integrate" ? (
            <IntegrationView
              bucket={activeBucket}
              endpoint={activeEndpoint}
              context={snippetContext}
              onContextChange={setSnippetContext}
              onNotify={handleNotify}
            />
          ) : null}

          {activeTab === "media-studio" ? (
            session.connected ? (
              <MediaStudioView
                bucket={activeBucket}
                currentPrefix={prefix}
                capabilities={capabilities}
                readOnly={effectiveReadOnly}
                onUploaded={handleUploaded}
                onNotify={handleNotify}
                onNavigateExplorer={(targetPrefix?: string) => {
                  if (typeof targetPrefix === "string") {
                    setPrefix(targetPrefix);
                  }
                  setActiveTab("explorer");
                }}
              />
            ) : (
              <div className="py-6 sm:py-12">
                <ConnectBucketForm
                  initialEndpoint={activeEndpoint}
                  onConnected={handleSessionConnected}
                />
              </div>
            )
          ) : null}
        </main>

        {/* Clean Theme-Aware Footer */}
        <footer className="border-t border-border-subtle bg-surface-1/70 px-4 py-3.5 sm:px-6">
          <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-2.5 text-xs text-muted sm:flex-row">
            <p>
              <strong className="font-semibold text-primary">Shelby Studio</strong> ·
              S3 Workspace for Shelby
            </p>
            <nav aria-label="Shelby ecosystem links" className="flex flex-wrap items-center gap-4">
              {[
                { label: "Shelby.xyz", href: "https://shelby.xyz" },
                { label: "Console", href: "https://console.shelby.xyz" },
                { label: "Docs", href: "https://docs.shelby.xyz/tools/s3-gateway" },
                { label: "GitHub", href: "https://github.com/shelby/shelby-quickstart" },
                { label: "Discord", href: "https://discord.gg/shelbyserves" },
              ].map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-secondary transition-colors hover:text-primary"
                >
                  <span>{link.label}</span>
                  <ExternalLink className="size-3 opacity-60" aria-hidden="true" />
                </a>
              ))}
            </nav>
          </div>
        </footer>
      </div>

      {/* Modals, Command Palette, Passcode Gate & Top-Layer Toast Region */}
      <ConnectBucketModal
        open={connectModalOpen}
        onClose={() => setConnectModalOpen(false)}
        initialBucket={activeBucket}
        initialEndpoint={activeEndpoint}
        onConnected={handleSessionConnected}
      />

      <ShareObjectModal
        open={shareObject !== null}
        onClose={() => setShareObject(null)}
        bucket={activeBucket}
        object={shareObject}
        endpoint={activeEndpoint}
        onNotify={handleNotify}
      />

      <FolderShareModal
        open={shareFolderPrefix !== null}
        onClose={() => setShareFolderPrefix(null)}
        bucket={activeBucket}
        prefix={shareFolderPrefix ?? ""}
        endpoint={activeEndpoint}
        onNotify={handleNotify}
      />

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        prefix={prefix}
        folders={listingSummary.folders}
        objects={listingSummary.objects}
        readOnly={effectiveReadOnly}
        onNavigateTab={handleNavigateTab}
        onOpenPrefix={(p) => {
          setPrefix(p);
          setActiveTab("explorer");
        }}
        onInspectObject={(item) => {
          setActiveTab("explorer");
          setSelectedObjectKey(item.key);
        }}
        onShareFolder={() => {
          if (prefix) setShareFolderPrefix(prefix);
        }}
        onCycleTheme={() => {
          const next = cycleThemePreference();
          handleNotify({ kind: "info", title: `Theme set to ${next}` });
        }}
      />

      <PasscodeGate
        open={passcodeLocked}
        onUnlocked={() => {
          setAuth((prev) => ({ ...prev, authenticated: true }));
          handleNotify({
            kind: "success",
            title: "Workspace unlocked",
          });
        }}
      />

      <ToastRegion toasts={toasts} onDismiss={handleDismissToast} />
    </div>
  );
}
