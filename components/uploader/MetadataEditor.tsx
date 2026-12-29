"use client";

import { useId, useRef } from "react";
import {
  AlertTriangle,
  Brain,
  Database,
  Film,
  Plus,
  Tag,
  Trash2,
} from "lucide-react";

import { cn } from "@/lib/shelby/cn";
import { SHELBY_MAX_METADATA_BYTES } from "@/lib/shelby/types";
import {
  utf8ByteLength,
  validateUserMetadata,
} from "@/lib/shelby/validation";

export interface MetadataEntry {
  id: string;
  key: string;
  value: string;
}

export interface MetadataEditorProps {
  entries: MetadataEntry[];
  onChange: (entries: MetadataEntry[]) => void;
  disabled?: boolean;
}

interface MetadataPreset {
  id: string;
  label: string;
  description: string;
  icon: "checkpoint" | "dataset" | "media";
  pairs: ReadonlyArray<{ key: string; value: string }>;
}

const METADATA_KEY_RE = /^[a-z0-9][a-z0-9_-]*$/;
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]*$/;

const METADATA_PRESETS: readonly MetadataPreset[] = [
  {
    id: "ml-checkpoint",
    label: "ML Checkpoint",
    description: "PyTorch weights & training step tags",
    icon: "checkpoint",
    pairs: [
      { key: "artifact-type", value: "checkpoint" },
      { key: "framework", value: "pytorch" },
      { key: "precision", value: "bf16" },
      { key: "step", value: "10000" },
    ],
  },
  {
    id: "dataset-shard",
    label: "Dataset Shard",
    description: "Parquet split & schema lineage tags",
    icon: "dataset",
    pairs: [
      { key: "dataset-split", value: "train" },
      { key: "format", value: "parquet" },
      { key: "schema-version", value: "v1" },
      { key: "lineage", value: "curated" },
    ],
  },
  {
    id: "media-asset",
    label: "Media Asset",
    description: "Source pipeline & color-space metadata",
    icon: "media",
    pairs: [
      { key: "media-role", value: "source" },
      { key: "pipeline", value: "shelby-studio" },
      { key: "color-space", value: "srgb" },
      { key: "usage", value: "internal" },
    ],
  },
];

export function metadataEntriesToRecord(
  entries: MetadataEntry[],
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const entry of entries) {
    const cleanKey = entry.key
      .trim()
      .toLowerCase()
      .replace(/^x-amz-meta-/, "");
    const cleanVal = entry.value.trim();
    if (!cleanKey && !cleanVal) continue;
    record[cleanKey || entry.key] = cleanVal;
  }
  return record;
}

export function calculateMetadataBytes(entries: MetadataEntry[]): number {
  let total = 0;
  for (const entry of entries) {
    const cleanKey = entry.key
      .trim()
      .toLowerCase()
      .replace(/^x-amz-meta-/, "");
    const cleanVal = entry.value.trim();
    if (!cleanKey && !cleanVal) continue;
    total += utf8ByteLength(cleanKey) + utf8ByteLength(cleanVal);
  }
  return total;
}

function PresetIcon({ icon }: { icon: MetadataPreset["icon"] }) {
  switch (icon) {
    case "checkpoint":
      return <Brain className="size-3.5 shrink-0" aria-hidden="true" />;
    case "dataset":
      return <Database className="size-3.5 shrink-0" aria-hidden="true" />;
    case "media":
      return <Film className="size-3.5 shrink-0" aria-hidden="true" />;
  }
}

export function MetadataEditor({
  entries,
  onChange,
  disabled = false,
}: MetadataEditorProps): React.JSX.Element {
  const baseId = useId();
  const nextIdRef = useRef(1);

  const allocateId = () => {
    const id = `meta-${nextIdRef.current}`;
    nextIdRef.current += 1;
    return id;
  };

  const record = metadataEntriesToRecord(entries);
  const validation = validateUserMetadata(record);
  const usedBytes = calculateMetadataBytes(entries);
  const percent = Math.min(
    100,
    Math.round((usedBytes / SHELBY_MAX_METADATA_BYTES) * 100),
  );
  const meterState: "default" | "warning" | "danger" =
    usedBytes > SHELBY_MAX_METADATA_BYTES
      ? "danger"
      : usedBytes >= Math.floor(SHELBY_MAX_METADATA_BYTES * 0.8)
        ? "warning"
        : "default";

  // Detect duplicate normalized keys
  const keyCounts = new Map<string, number>();
  for (const entry of entries) {
    const normalizedKey = entry.key
      .trim()
      .toLowerCase()
      .replace(/^x-amz-meta-/, "");
    if (!normalizedKey) continue;
    keyCounts.set(normalizedKey, (keyCounts.get(normalizedKey) ?? 0) + 1);
  }

  const handleAddRow = () => {
    if (disabled) return;
    onChange([...entries, { id: allocateId(), key: "", value: "" }]);
  };

  const handleUpdateRow = (
    id: string,
    field: "key" | "value",
    nextValue: string,
  ) => {
    if (disabled) return;
    onChange(
      entries.map((entry) =>
        entry.id === id ? { ...entry, [field]: nextValue } : entry,
      ),
    );
  };

  const handleRemoveRow = (id: string) => {
    if (disabled) return;
    onChange(entries.filter((entry) => entry.id !== id));
  };

  const handleApplyPreset = (preset: MetadataPreset) => {
    if (disabled) return;
    const byKey = new Map<string, MetadataEntry>();
    const preserved: MetadataEntry[] = [];

    for (const entry of entries) {
      const normalized = entry.key
        .trim()
        .toLowerCase()
        .replace(/^x-amz-meta-/, "");
      if (!normalized && !entry.value.trim()) continue;
      byKey.set(normalized, entry);
      preserved.push(entry);
    }

    const updated = [...preserved];
    for (const pair of preset.pairs) {
      const existing = byKey.get(pair.key);
      if (existing) {
        const idx = updated.findIndex((item) => item.id === existing.id);
        if (idx >= 0) {
          updated[idx] = { ...existing, key: pair.key, value: pair.value };
        }
      } else {
        updated.push({
          id: allocateId(),
          key: pair.key,
          value: pair.value,
        });
      }
    }

    onChange(updated);
  };

  const handleClearAll = () => {
    if (disabled) return;
    onChange([]);
  };

  return (
    <div className="rounded-xl border border-border-subtle bg-surface-1 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Tag className="size-4 text-accent-pink" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-primary">
            Custom User Metadata{" "}
            <span className="font-mono text-xs font-normal text-muted">
              (x-amz-meta-*)
            </span>
          </h3>
        </div>
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "font-mono text-xs tabular-nums",
              meterState === "danger"
                ? "font-semibold text-status-danger"
                : meterState === "warning"
                  ? "text-status-warning"
                  : "text-muted",
            )}
          >
            {usedBytes.toLocaleString()} / {SHELBY_MAX_METADATA_BYTES.toLocaleString()} B
            {" "}({percent}%)
          </span>
          {entries.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              disabled={disabled}
              className="text-xs font-medium text-muted underline-offset-2 transition-colors hover:text-status-danger hover:underline disabled:opacity-50"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="mt-2">
        <progress
          className="shelby-progress"
          data-state={meterState}
          value={Math.min(usedBytes, SHELBY_MAX_METADATA_BYTES)}
          max={SHELBY_MAX_METADATA_BYTES}
          aria-label="User metadata size usage out of 2,048 bytes"
        />
      </div>

      {/* AI/ML Presets */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted">Presets:</span>
        {METADATA_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => handleApplyPreset(preset)}
            disabled={disabled}
            title={preset.description}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-secondary transition-colors hover:border-border-default hover:bg-surface-3 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <PresetIcon icon={preset.icon} />
            {preset.label}
          </button>
        ))}
      </div>

      {/* Rows */}
      {entries.length > 0 ? (
        <div className="mt-3 space-y-2.5">
          <div
            className="hidden grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] gap-2 px-1 text-[11px] font-medium uppercase tracking-wide text-muted sm:grid"
            aria-hidden="true"
          >
            <span>Header Key</span>
            <span>Value (ASCII)</span>
            <span className="w-8 text-center">Del</span>
          </div>

          {entries.map((entry, index) => {
            const keyInputId = `${baseId}-key-${entry.id}`;
            const valInputId = `${baseId}-val-${entry.id}`;
            const rowErrId = `${baseId}-err-${entry.id}`;

            const trimmedKey = entry.key
              .trim()
              .toLowerCase()
              .replace(/^x-amz-meta-/, "");
            const trimmedVal = entry.value.trim();
            const isBlankRow = !trimmedKey && !trimmedVal;

            const keyInvalid =
              !isBlankRow && (!trimmedKey || !METADATA_KEY_RE.test(trimmedKey));
            const valInvalid = !isBlankRow && !PRINTABLE_ASCII_RE.test(trimmedVal);
            const isDuplicate =
              Boolean(trimmedKey) && (keyCounts.get(trimmedKey) ?? 0) > 1;

            const rowError = keyInvalid
              ? "Key must start with a-z/0-9 and use lowercase letters, digits, hyphens, or underscores."
              : valInvalid
                ? "Value must use printable ASCII characters only (no newlines)."
                : isDuplicate
                  ? `Duplicate key "${trimmedKey}": the last row will overwrite earlier ones.`
                  : null;

            return (
              <div key={entry.id} className="space-y-1">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto]">
                  <div className="flex items-center rounded-lg border border-border-subtle bg-surface-2 focus-within:border-accent-pink">
                    <label htmlFor={keyInputId} className="visually-hidden">
                      Metadata key {index + 1}
                    </label>
                    <span
                      className="select-none border-r border-border-subtle bg-surface-3/60 px-2 py-2 font-mono text-xs text-muted"
                      aria-hidden="true"
                    >
                      x-amz-meta-
                    </span>
                    <input
                      id={keyInputId}
                      type="text"
                      value={entry.key}
                      onChange={(e) =>
                        handleUpdateRow(entry.id, "key", e.target.value)
                      }
                      disabled={disabled}
                      placeholder="model-version"
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={keyInvalid ? "true" : undefined}
                      aria-describedby={rowError ? rowErrId : undefined}
                      className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 font-mono text-xs text-primary placeholder:text-muted/70 focus:outline-none disabled:opacity-60"
                    />
                  </div>

                  <div className="flex items-center">
                    <label htmlFor={valInputId} className="visually-hidden">
                      Metadata value {index + 1}
                    </label>
                    <input
                      id={valInputId}
                      type="text"
                      value={entry.value}
                      onChange={(e) =>
                        handleUpdateRow(entry.id, "value", e.target.value)
                      }
                      disabled={disabled}
                      placeholder="v2-bf16"
                      autoComplete="off"
                      aria-invalid={valInvalid ? "true" : undefined}
                      aria-describedby={rowError ? rowErrId : undefined}
                      className="w-full rounded-lg border border-border-subtle bg-surface-2 px-2.5 py-1.5 font-mono text-xs text-primary placeholder:text-muted/70 focus:border-accent-pink focus:outline-none disabled:opacity-60"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => handleRemoveRow(entry.id)}
                    disabled={disabled}
                    aria-label={`Remove metadata row ${index + 1}`}
                    className="shelby-touch-target inline-flex h-8 w-8 items-center justify-center self-center rounded-lg border border-border-subtle bg-surface-2 text-muted transition-colors hover:border-status-danger-border hover:bg-status-danger-bg hover:text-status-danger disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </button>
                </div>

                {rowError && (
                  <p
                    id={rowErrId}
                    className={cn(
                      "px-1 text-xs",
                      keyInvalid || valInvalid
                        ? "text-status-danger"
                        : "text-status-warning",
                    )}
                  >
                    {rowError}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted">
          No custom headers attached. Add key/value pairs or pick an AI/ML preset above
          (Shelby caps total user metadata at 2 KiB).
        </p>
      )}

      {/* Global validation error (e.g. > 2048 B) */}
      {!validation.ok && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs text-status-danger"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{validation.error}</span>
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleAddRow}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-2 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          Add Metadata Header
        </button>
        <span className="text-[11px] text-muted">
          Attached to every queued upload in this batch
        </span>
      </div>
    </div>
  );
}
