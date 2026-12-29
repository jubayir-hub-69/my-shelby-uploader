"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Eye, EyeOff, Lock, ShieldCheck } from "lucide-react";

import type { ShelbyApiError } from "@/lib/shelby/types";

export interface PasscodeGateProps {
  open: boolean;
  onUnlocked: () => void;
}

export function PasscodeGate({ open, onUnlocked }: PasscodeGateProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  const [token, setToken] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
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

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const candidate = token.trim();
    if (!candidate) {
      setError("Enter the workspace passcode to unlock Shelby Studio.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/shelby/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: candidate }),
      });

      if (!res.ok) {
        let message = "Invalid workspace passcode.";
        try {
          const body = (await res.json()) as ShelbyApiError;
          if (body.error?.message) {
            message = body.error.message;
          }
        } catch {
          // Keep fallback
        }
        setError(message);
        return;
      }

      setToken("");
      setError(null);
      onUnlocked();
    } catch {
      setError("Network error contacting /api/shelby/auth. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="shelby-dialog"
      data-size="sm"
      aria-labelledby={titleId}
      {...({ closedby: "none" } as Record<string, string>)}
      onCancel={(e) => {
        // Locked gate: Escape cannot bypass authentication
        if (open) {
          e.preventDefault();
        }
      }}
    >
      <div className="flex flex-col gap-5 p-6">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border-default bg-surface-3 text-accent-pink">
            <Lock className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 id={titleId} className="text-lg font-semibold tracking-tight text-primary">
              Unlock Shelby Studio
            </h1>
            <p id={hintId} className="mt-1 text-xs leading-relaxed text-secondary">
              This deployment is protected by{" "}
              <code className="font-mono text-primary">SHELBY_STUDIO_ACCESS_TOKEN</code>.
              Credentials stay server-side; unlocking issues an HttpOnly session cookie.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={inputId}
              className="text-xs font-medium text-primary"
            >
              Workspace Passcode
            </label>
            <div className="relative flex items-center">
              <input
                id={inputId}
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                autoFocus
                required
                value={token}
                onChange={(e) => {
                  setToken(e.target.value);
                  if (error) setError(null);
                }}
                aria-invalid={error ? "true" : undefined}
                aria-describedby={error ? errorId : hintId}
                placeholder="Enter passcode…"
                className="h-11 w-full rounded-lg border border-border-default bg-surface-3 py-2 ps-3 pe-11 font-mono text-sm text-primary placeholder:text-muted"
              />
              <button
                type="button"
                aria-pressed={showPassword}
                aria-label={showPassword ? "Hide passcode" : "Show passcode"}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute end-1.5 inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-4 hover:text-primary"
              >
                {showPassword ? (
                  <EyeOff className="size-4" aria-hidden="true" />
                ) : (
                  <Eye className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>
            {error ? (
              <p
                id={errorId}
                role="alert"
                className="text-xs font-medium text-status-danger"
              >
                {error}
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent-pink px-4 text-sm font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ShieldCheck className="size-4" aria-hidden="true" />
            <span>{submitting ? "Verifying…" : "Unlock Workspace"}</span>
          </button>
        </form>
      </div>
    </dialog>
  );
}
