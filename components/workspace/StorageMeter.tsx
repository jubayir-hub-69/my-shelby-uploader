"use client";

import { useId } from "react";
import { ExternalLink, HardDrive } from "lucide-react";

import { formatBytes } from "@/components/explorer/media-queue";
import { SHELBY_FREE_TIER_STORAGE_BYTES } from "@/lib/shelby/types";

export interface StorageMeterProps {
  actualBytes: number;
  estimatedCountedBytes: number;
  objectCount: number;
  isTruncated: boolean;
}

export function StorageMeter({
  actualBytes,
  estimatedCountedBytes,
  objectCount,
  isTruncated,
}: StorageMeterProps) {
  const labelId = useId();
  const ratio = Math.min(
    1,
    estimatedCountedBytes / SHELBY_FREE_TIER_STORAGE_BYTES,
  );
  const percent = Math.round(ratio * 1000) / 10;

  const progressState =
    percent >= 95 ? "danger" : percent >= 80 ? "warning" : "default";

  return (
    <section
      aria-labelledby={labelId}
      className="rounded-xl border border-border-subtle bg-surface-2 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <HardDrive className="size-3.5 text-accent-coral" aria-hidden="true" />
          <h2 id={labelId} className="text-xs font-semibold text-primary">
            Free-Tier Estimate
          </h2>
        </div>
        <span className="font-mono text-[11px] font-medium tabular-nums text-secondary">
          {percent.toFixed(1)}%
        </span>
      </div>

      <div className="mt-2">
        <progress
          className="shelby-progress"
          data-state={progressState}
          value={Math.min(100, percent)}
          max={100}
          aria-labelledby={labelId}
        />
      </div>

      <dl className="mt-2.5 grid grid-cols-2 gap-2 text-[11px]">
        <div>
          <dt className="text-muted">Counted (10 MiB min)</dt>
          <dd className="font-mono font-medium tabular-nums text-primary">
            {formatBytes(estimatedCountedBytes)} / 10 GiB
          </dd>
        </div>
        <div className="text-end">
          <dt className="text-muted">Actual ({objectCount}{isTruncated ? "+" : ""})</dt>
          <dd className="font-mono font-medium tabular-nums text-secondary">
            {formatBytes(actualBytes)}
          </dd>
        </div>
      </dl>

      <p className="mt-2 text-[11px] leading-relaxed text-muted">
        {isTruncated
          ? "Listed pages only. Each object/part counts as >= 10 MiB on Free plan."
          : "Each object/part counts as >= 10 MiB on Free plan (Paid: $20/TiB-mo actual bytes, 3× free egress then $10/TiB)."}
      </p>

      <a
        href="https://console.shelby.xyz"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2.5 inline-flex w-full items-center justify-between rounded-lg border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-[11px] font-medium text-secondary transition-colors hover:border-border-default hover:text-primary"
      >
        <span>Billing &amp; Egress in Console</span>
        <ExternalLink className="size-3" aria-hidden="true" />
      </a>
    </section>
  );
}
