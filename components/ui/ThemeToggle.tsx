"use client";

import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

import { cn } from "@/lib/shelby/cn";

export type ThemePreference = "system" | "dark" | "light";

const STORAGE_KEY = "color-scheme";
const THEME_EVENT = "shelby-theme-change";

function readStoredPreference(): ThemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    if (val === "dark" || val === "light") return val;
  } catch {
    // Storage unavailable
  }
  return "system";
}

function subscribePreference(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};

  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === STORAGE_KEY) {
      applyThemeToDocument(readStoredPreference());
      onChange();
    }
  };

  window.addEventListener("storage", onStorage);
  window.addEventListener(THEME_EVENT, onChange);

  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(THEME_EVENT, onChange);
  };
}

function getServerPreference(): ThemePreference {
  return "system";
}

export function applyThemeToDocument(pref: ThemePreference): void {
  if (typeof document === "undefined") return;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "color-scheme";
    document.head.appendChild(meta);
  }

  if (pref === "dark" || pref === "light") {
    meta.setAttribute("content", pref);
    document.documentElement.dataset.theme = pref;
  } else {
    meta.setAttribute("content", "dark light");
    document.documentElement.removeAttribute("data-theme");
  }
}

export function setThemePreference(next: ThemePreference): void {
  if (typeof window !== "undefined") {
    try {
      if (next === "system") {
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, next);
      }
    } catch {
      // Still apply even when storage is blocked
    }
  }
  applyThemeToDocument(next);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(THEME_EVENT));
  }
}

export function cycleThemePreference(): ThemePreference {
  const current = readStoredPreference();
  const next: ThemePreference =
    current === "system" ? "dark" : current === "dark" ? "light" : "system";
  setThemePreference(next);
  return next;
}

export interface ThemeToggleProps {
  compact?: boolean;
  className?: string;
}

const OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  Icon: typeof Monitor;
}> = [
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "light", label: "Light", Icon: Sun },
  { value: "system", label: "System", Icon: Monitor },
];

export function ThemeToggle({ compact = false, className }: ThemeToggleProps) {
  const preference = useSyncExternalStore(
    subscribePreference,
    readStoredPreference,
    getServerPreference,
  );

  if (compact) {
    const active =
      OPTIONS.find((opt) => opt.value === preference) ?? OPTIONS[2];
    const ActiveIcon = active.Icon;
    return (
      <button
        type="button"
        onClick={() => cycleThemePreference()}
        aria-label={`Color theme: ${active.label}. Click to cycle theme.`}
        className={cn(
          "inline-flex h-9 items-center gap-1.5 rounded-lg border border-border-default bg-surface-2 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-surface-3",
          className,
        )}
      >
        <ActiveIcon className="size-3.5 text-accent-coral" aria-hidden="true" />
        <span className="hidden sm:inline">{active.label}</span>
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label="Color theme"
      className={cn(
        "inline-flex items-center rounded-lg border border-border-subtle bg-surface-1 p-0.5",
        className,
      )}
    >
      {OPTIONS.map(({ value, label, Icon }) => {
        const selected = preference === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={selected}
            onClick={() => setThemePreference(value)}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors",
              selected
                ? "bg-surface-3 text-primary shadow-xs"
                : "text-muted hover:text-primary",
            )}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
