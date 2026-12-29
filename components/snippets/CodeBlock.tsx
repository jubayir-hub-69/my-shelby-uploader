"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/shelby/cn";

export interface CodeBlockProps {
  title: string;
  language: string;
  code: string;
  fileHint?: string;
  className?: string;
  onCopied?: (title: string) => void;
  onCopyFailed?: () => void;
}

async function writeClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    el.style.pointerEvents = "none";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function CodeBlock({
  title,
  language,
  code,
  fileHint,
  className,
  onCopied,
  onCopyFailed,
}: CodeBlockProps): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    const ok = await writeClipboard(code);
    if (ok) {
      setCopied(true);
      onCopied?.(title);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
      }, 2000);
    } else {
      onCopyFailed?.();
    }
  }

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border-subtle bg-surface-2",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-1 px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate text-xs font-semibold text-primary">
            {title}
          </span>
          <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11px] uppercase text-secondary">
            {language}
          </span>
          {fileHint && (
            <code className="truncate font-mono text-[11px] text-muted">
              {fileHint}
            </code>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={`Copy ${title}`}
          className={cn(
            "shelby-touch-target inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
            copied
              ? "border-status-success-border bg-status-success-bg text-status-success"
              : "border-border-default bg-surface-2 text-primary hover:bg-surface-3",
          )}
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Copy
            </>
          )}
        </button>
      </div>

      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-primary">
        <code>{code}</code>
      </pre>
    </div>
  );
}
