"use client";

import { useEffect, useId, useRef } from "react";
import { Database, X } from "lucide-react";

import { attachDialogLightDismiss } from "@/components/explorer/media-queue";
import { ConnectBucketForm } from "@/components/ui/ConnectBucketForm";
import type { SessionStatusResponse } from "@/lib/shelby/types";

export interface ConnectBucketModalProps {
  open: boolean;
  onClose: () => void;
  initialBucket?: string;
  initialEndpoint?: string;
  onConnected: (session: SessionStatusResponse) => void;
}

export function ConnectBucketModal({
  open,
  onClose,
  initialBucket,
  initialEndpoint,
  onConnected,
}: ConnectBucketModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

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
    return attachDialogLightDismiss(dialog, onClose);
  }, [onClose]);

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
        onClose();
      }}
    >
      <div className="flex flex-col gap-4 p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border-default bg-surface-3 text-accent-pink">
              <Database className="size-4" aria-hidden="true" />
            </div>
            <div>
              <h1 id={titleId} className="text-base font-semibold text-primary">
                Connect Bucket
              </h1>
              <p className="text-xs text-secondary">
                Sign in with any Shelby S3 access key.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close connect bucket dialog"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-3 hover:text-primary"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <ConnectBucketForm
          compact
          initialBucket={initialBucket}
          initialEndpoint={initialEndpoint}
          onCancel={onClose}
          onConnected={(session) => {
            onConnected(session);
            onClose();
          }}
        />
      </div>
    </dialog>
  );
}
