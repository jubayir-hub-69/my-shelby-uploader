"use client";

import { useCallback, useEffect, useRef } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from "lucide-react";

import { cn } from "@/lib/shelby/cn";

export type ToastKind = "success" | "info" | "warning" | "danger";

export interface ToastInput {
  kind: ToastKind;
  title: string;
  description?: string;
}

export interface ToastItem extends ToastInput {
  id: string;
  createdAt: number;
}

export interface ToastRegionProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

interface AriaNotifyDocument extends Document {
  ariaNotify?: (
    message: string,
    options?: { priority?: "normal" | "high" },
  ) => void;
}

const AUTO_DISMISS_MS = 5500;

function hasOpenModalDialog(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector("dialog:modal") !== null;
}

export function ToastRegion({ toasts, onDismiss }: ToastRegionProps) {
  const stackRef = useRef<HTMLDivElement | null>(null);
  const pausedRef = useRef<boolean>(false);
  const announcedIdsRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Map<string, number>>(new Map());

  const latestAnnouncement =
    toasts.length > 0
      ? `${toasts[toasts.length - 1].title}${
          toasts[toasts.length - 1].description
            ? `. ${toasts[toasts.length - 1].description}`
            : ""
        }`
      : "";

  // Announce newly added toasts via ariaNotify when supported (aria-live fallback stays mounted below)
  useEffect(() => {
    if (typeof document === "undefined") return;
    const doc = document as AriaNotifyDocument;
    for (const toast of toasts) {
      if (announcedIdsRef.current.has(toast.id)) continue;
      announcedIdsRef.current.add(toast.id);
      if (typeof doc.ariaNotify === "function") {
        const message = toast.description
          ? `${toast.title}. ${toast.description}`
          : toast.title;
        try {
          doc.ariaNotify(message, {
            priority: toast.kind === "danger" ? "high" : "normal",
          });
        } catch {
          // Live region fallback handles announcement
        }
      }
    }
  }, [toasts]);

  // Promote/hide the popover="manual" stack in the top layer; suppress while a modal <dialog> is open
  useEffect(() => {
    const el = stackRef.current;
    if (!el) return;

    const shouldShow = toasts.length > 0 && !hasOpenModalDialog();
    const supportsPopover = typeof el.showPopover === "function";

    if (shouldShow) {
      if (supportsPopover) {
        try {
          if (!el.matches(":popover-open")) {
            el.showPopover();
          }
        } catch {
          el.classList.add(":popover-open");
        }
      } else {
        el.classList.add(":popover-open");
      }
    } else if (supportsPopover) {
      try {
        if (el.matches(":popover-open")) {
          el.hidePopover();
        }
      } catch {
        el.classList.remove(":popover-open");
      }
    } else {
      el.classList.remove(":popover-open");
    }
  }, [toasts]);

  // Auto-dismiss non-danger toasts while unfocused and unhovered
  useEffect(() => {
    const timers = timersRef.current;
    const activeIds = new Set(toasts.map((t) => t.id));

    for (const [id, handle] of timers.entries()) {
      if (!activeIds.has(id)) {
        window.clearTimeout(handle);
        timers.delete(id);
      }
    }

    for (const toast of toasts) {
      if (toast.kind === "danger") continue;
      if (timers.has(toast.id)) continue;

      const schedule = (delay: number) => {
        const handle = window.setTimeout(() => {
          timers.delete(toast.id);
          if (pausedRef.current || hasOpenModalDialog()) {
            schedule(2000);
            return;
          }
          onDismiss(toast.id);
        }, delay);
        timers.set(toast.id, handle);
      };

      schedule(AUTO_DISMISS_MS);
    }

    return () => {
      // Timers are cleaned up individually as toasts are dismissed
    };
  }, [toasts, onDismiss]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const handle of timers.values()) {
        window.clearTimeout(handle);
      }
      timers.clear();
    };
  }, []);

  const handleManualDismiss = useCallback(
    (id: string) => {
      const currentIdx = toasts.findIndex((t) => t.id === id);
      onDismiss(id);
      // Move focus to adjacent remaining toast button if user dismissed with keyboard
      window.requestAnimationFrame(() => {
        const container = stackRef.current;
        if (!container) return;
        const buttons = container.querySelectorAll<HTMLButtonElement>(
          "button[data-toast-close]",
        );
        if (buttons.length > 0) {
          const nextIdx = Math.min(Math.max(currentIdx, 0), buttons.length - 1);
          buttons[nextIdx]?.focus();
        }
      });
    },
    [onDismiss, toasts],
  );

  return (
    <>
      <div
        ref={stackRef}
        popover="manual"
        role="region"
        aria-label="Notifications"
        className="shelby-toast-stack"
        onMouseEnter={() => {
          pausedRef.current = true;
        }}
        onMouseLeave={() => {
          pausedRef.current = false;
        }}
        onFocusCapture={() => {
          pausedRef.current = true;
        }}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            pausedRef.current = false;
          }
        }}
      >
        {toasts.map((toast) => {
          const icon =
            toast.kind === "success" ? (
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0 text-status-success"
                aria-hidden="true"
              />
            ) : toast.kind === "warning" ? (
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0 text-status-warning"
                aria-hidden="true"
              />
            ) : toast.kind === "danger" ? (
              <XCircle
                className="mt-0.5 size-4 shrink-0 text-status-danger"
                aria-hidden="true"
              />
            ) : (
              <Info
                className="mt-0.5 size-4 shrink-0 text-status-info"
                aria-hidden="true"
              />
            );

          return (
            <div
              key={toast.id}
              className={cn(
                "shelby-toast",
                toast.kind === "success" && "border-status-success-border",
                toast.kind === "warning" && "border-status-warning-border",
                toast.kind === "danger" && "border-status-danger-border",
                toast.kind === "info" && "border-status-info-border",
              )}
            >
              {icon}
              <div className="min-w-0 flex-1">
                <p className="font-medium text-primary">{toast.title}</p>
                {toast.description ? (
                  <p className="mt-0.5 break-words text-xs text-secondary">
                    {toast.description}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                data-toast-close=""
                onClick={() => handleManualDismiss(toast.id)}
                aria-label={`Dismiss notification: ${toast.title}`}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-3 hover:text-primary"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Pre-mounted polite live region fallback for browsers without ariaNotify() */}
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {latestAnnouncement}
      </div>
    </>
  );
}
