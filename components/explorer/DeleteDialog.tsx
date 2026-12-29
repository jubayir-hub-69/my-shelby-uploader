"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, Trash2, X } from "lucide-react";

import { attachDialogLightDismiss } from "@/components/explorer/media-queue";
import type { DeleteObjectsResponse, ShelbyApiError } from "@/lib/shelby/types";

export interface DeleteDialogProps {
  open: boolean;
  onClose: () => void;
  bucket: string;
  keys: string[];
  onDeleted: (deletedKeys: string[]) => void;
}

export function DeleteDialog({
  open,
  onClose,
  bucket,
  keys,
  onDeleted,
}: DeleteDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    return attachDialogLightDismiss(dialog, () => {
      if (!deleting) onClose();
    });
  }, [deleting, onClose]);

  const handleConfirmDelete = async () => {
    if (keys.length === 0 || deleting) return;
    setDeleting(true);
    setError(null);

    try {
      const res = await fetch("/api/shelby/objects", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bucket, keys }),
      });

      if (!res.ok) {
        let msg = `Delete failed (HTTP ${res.status}).`;
        try {
          const body = (await res.json()) as ShelbyApiError;
          if (body.error?.message) msg = body.error.message;
        } catch {
          // ignore
        }
        setError(msg);
        return;
      }

      const data = (await res.json()) as DeleteObjectsResponse;
      if (data.deleted.length > 0) {
        onDeleted(data.deleted);
      }

      if (data.failed.length > 0) {
        setError(
          `${data.deleted.length} deleted, ${data.failed.length} failed (${data.failed[0].key}: ${data.failed[0].message}).`,
        );
        return;
      }

      onClose();
    } catch {
      setError("Network error contacting /api/shelby/objects.");
    } finally {
      setDeleting(false);
    }
  };

  const previewKeys = keys.slice(0, 5);
  const remaining = Math.max(0, keys.length - previewKeys.length);

  return (
    <dialog
      ref={dialogRef}
      className="shelby-dialog"
      data-size="sm"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = "";
        }
        setError(null);
        onClose();
      }}
    >
      <div className="flex flex-col gap-4 p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-status-danger-border bg-status-danger-bg text-status-danger">
              <AlertTriangle className="size-5" aria-hidden="true" />
            </div>
            <div>
              <h1 id={titleId} className="text-base font-semibold text-primary">
                Delete {keys.length === 1 ? "object" : `${keys.length} objects`}?
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-secondary">
                Shelby has no bucket versioning or undo. Each object is deleted
                individually via{" "}
                <code className="font-mono text-primary">DeleteObjectCommand</code>.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            aria-label="Close delete confirmation"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-3 hover:text-primary disabled:opacity-50"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border-subtle bg-surface-1 p-2.5 font-mono text-xs text-primary">
          {previewKeys.map((k) => (
            <li key={k} className="truncate" title={k}>
              {k}
            </li>
          ))}
          {remaining > 0 ? (
            <li className="text-muted">+{remaining} more object(s)</li>
          ) : null}
        </ul>

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs text-status-danger"
          >
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            autoFocus
            disabled={deleting}
            onClick={onClose}
            className="inline-flex h-10 items-center justify-center rounded-lg border border-border-default bg-surface-2 px-4 text-sm font-medium text-primary transition-colors hover:bg-surface-3 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={handleConfirmDelete}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-status-danger-border bg-status-danger-bg px-4 text-sm font-semibold text-status-danger transition-colors hover:bg-status-danger hover:text-accent-pink-ink disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Trash2 className="size-4" aria-hidden="true" />
            <span>{deleting ? "Deleting…" : "Delete Permanently"}</span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
