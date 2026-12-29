"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Code2,
  File,
  Folder,
  FolderOpen,
  Palette,
  Search,
  Share2,
  ShieldCheck,
  Stethoscope,
  SunMoon,
  Upload,
  X,
} from "lucide-react";

import { attachDialogLightDismiss } from "@/components/explorer/media-queue";
import { cn } from "@/lib/shelby/cn";
import type { ShelbyObjectItem } from "@/lib/shelby/types";

export type WorkspaceTabId =
  | "explorer"
  | "upload"
  | "verify-doctor"
  | "integrate"
  | "media-studio";

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  prefix: string;
  folders: string[];
  objects: ShelbyObjectItem[];
  readOnly: boolean;
  onNavigateTab: (tab: WorkspaceTabId, opts?: { section?: "doctor" | "verifier" }) => void;
  onOpenPrefix: (prefix: string) => void;
  onInspectObject: (item: ShelbyObjectItem) => void;
  onShareFolder: () => void;
  onCycleTheme: () => void;
}

interface PaletteEntry {
  id: string;
  group: "Views" | "Actions" | "Folders" | "Objects";
  label: string;
  hint?: string;
  Icon: typeof Search;
  disabled?: boolean;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  prefix,
  folders,
  objects,
  readOnly,
  onNavigateTab,
  onOpenPrefix,
  onInspectObject,
  onShareFolder,
  onCycleTheme,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const inputId = useId();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
      window.requestAnimationFrame(() => inputRef.current?.focus());
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    return attachDialogLightDismiss(dialog, onClose);
  }, [onClose]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const list: PaletteEntry[] = [
      {
        id: "nav-explorer",
        group: "Views",
        label: "Object Explorer",
        hint: "Browse prefixes & objects",
        Icon: FolderOpen,
        run: () => onNavigateTab("explorer"),
      },
      {
        id: "nav-upload",
        group: "Views",
        label: "Upload Center",
        hint: readOnly ? "Read-Only Demo" : "Single & 10–64 MiB multipart",
        Icon: Upload,
        run: () => onNavigateTab("upload"),
      },
      {
        id: "nav-doctor",
        group: "Views",
        label: "Shelby Connection Doctor",
        hint: "Read-only diagnostics & opt-in probe",
        Icon: Stethoscope,
        run: () => onNavigateTab("verify-doctor", { section: "doctor" }),
      },
      {
        id: "nav-verifier",
        group: "Views",
        label: "Cryptographic MD5 / ETag Verifier",
        hint: "Local hash-wasm vs HeadObject ETag",
        Icon: ShieldCheck,
        run: () => onNavigateTab("verify-doctor", { section: "verifier" }),
      },
      {
        id: "nav-integrate",
        group: "Views",
        label: "Integrate & Shelby MCP Snippets",
        hint: "AWS CLI, boto3, JS SDK, DuckDB, rclone, MCP",
        Icon: Code2,
        run: () => onNavigateTab("integrate"),
      },
      {
        id: "nav-studio",
        group: "Views",
        label: "Media Studio",
        hint: "Visual asset composer & attribution stamp",
        Icon: Palette,
        run: () => onNavigateTab("media-studio"),
      },
      {
        id: "act-share-folder",
        group: "Actions",
        label: prefix ? `Share Folder (${prefix})` : "Share Current Folder",
        hint: prefix ? "Sign /_auth/folder link" : "Open a subfolder prefix first",
        Icon: Share2,
        disabled: !prefix,
        run: onShareFolder,
      },
      {
        id: "act-theme",
        group: "Actions",
        label: "Cycle Color Theme",
        hint: "System / Dark / Light",
        Icon: SunMoon,
        run: onCycleTheme,
      },
    ];

    for (const folder of folders.slice(0, 12)) {
      list.push({
        id: `folder-${folder}`,
        group: "Folders",
        label: folder,
        hint: "Open prefix",
        Icon: Folder,
        run: () => onOpenPrefix(folder),
      });
    }

    for (const obj of objects.slice(0, 20)) {
      list.push({
        id: `obj-${obj.key}`,
        group: "Objects",
        label: obj.key,
        hint: "Open in Explorer",
        Icon: File,
        run: () => onInspectObject(obj),
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return list;

    return list.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.hint ?? "").toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q),
    );
  }, [
    folders,
    objects,
    onCycleTheme,
    onInspectObject,
    onNavigateTab,
    onOpenPrefix,
    onShareFolder,
    prefix,
    query,
    readOnly,
  ]);

  const clampedIndex = entries.length > 0 ? Math.min(activeIndex, entries.length - 1) : 0;

  const executeEntry = (entry: PaletteEntry | undefined) => {
    if (!entry || entry.disabled) return;
    onClose();
    entry.run();
  };

  return (
    <dialog
      ref={dialogRef}
      className="shelby-dialog"
      data-size="md"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = "";
        }
        setQuery("");
        setActiveIndex(0);
        onClose();
      }}
    >
      <div className="flex flex-col">
        <div className="flex items-center gap-2 border-b border-border-subtle bg-surface-1 px-4 py-3">
          <Search className="size-4 shrink-0 text-accent-pink" aria-hidden="true" />
          <label htmlFor={inputId} id={titleId} className="visually-hidden">
            Command palette search
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((prev) =>
                  entries.length === 0 ? 0 : (prev + 1) % entries.length,
                );
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((prev) =>
                  entries.length === 0
                    ? 0
                    : (prev - 1 + entries.length) % entries.length,
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                executeEntry(entries[clampedIndex]);
              }
            }}
            placeholder="Jump to view, prefix, object, or action…"
            className="h-8 flex-1 bg-transparent text-sm text-primary placeholder:text-muted focus-visible:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-surface-3 hover:text-primary"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {entries.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-muted">
              No matching views, prefixes, or listed objects.
            </p>
          ) : (
            <ul role="listbox" aria-label="Commands" className="space-y-0.5">
              {entries.map((entry, idx) => {
                const EntryIcon = entry.Icon;
                const selected = idx === clampedIndex;
                return (
                  <li key={entry.id} role="option" aria-selected={selected}>
                    <button
                      type="button"
                      aria-disabled={entry.disabled ? "true" : undefined}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => executeEntry(entry)}
                      className={cn(
                        "flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-start text-xs transition-colors",
                        selected
                          ? "bg-surface-3 text-primary"
                          : "text-secondary hover:bg-surface-3/60 hover:text-primary",
                        entry.disabled && "cursor-not-allowed opacity-50",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <EntryIcon
                          className={cn(
                            "size-4 shrink-0",
                            selected ? "text-accent-pink" : "text-muted",
                          )}
                          aria-hidden="true"
                        />
                        <span className="truncate font-medium text-primary">
                          {entry.label}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted">
                        {entry.hint ?? entry.group}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border-subtle bg-surface-1 px-4 py-2 text-[11px] text-muted">
          <span>↑↓ Navigate · Enter Select · Esc Close</span>
          <span className="font-mono">⌘K / Ctrl+K</span>
        </div>
      </div>
    </dialog>
  );
}
