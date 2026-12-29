"use client";

import { useId } from "react";
import { ExternalLink, HelpCircle } from "lucide-react";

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
      className="rounded-xl border border-border-subtle bg-surface-2 px-3 py-2.5"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <h2 id={labelId} className="font-medium text-secondary">
          Storage
        </h2>
        <span className="font-mono font-semibold tabular-nums text-primary">
          {formatBytes(actualBytes)}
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

      <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
        <a
          href="https://console.shelby.xyz"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-medium text-secondary transition-colors hover:text-primary"
        >
          <span>Console</span>
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>

        <details className="group relative">
          <summary
            aria-label="Storage quota & pricing info"
            className="inline-flex cursor-pointer list-none items-center gap-1 text-muted transition-colors hover:text-primary [&::-webkit-details-marker]:hidden"
          >
            <span className="font-mono tabular-nums">
              {percent.toFixed(0)}% of 10 GiB
            </span>
            <HelpCircle className="size-3" aria-hidden="true" />
          </summary>
          <p className="mt-2 rounded-lg border border-border-subtle bg-surface-1 p-2 text-[11px] leading-relaxed text-secondary">
            Listed ({objectCount}
            {isTruncated ? "+" : ""}): ~{formatBytes(estimatedCountedBytes)} counted
            (10 MiB min/object on Free plan; Paid $20/TiB-mo actual bytes, 3× free
            egress).
          </p>
        </details>
      </div>
    </section>
  );
}
