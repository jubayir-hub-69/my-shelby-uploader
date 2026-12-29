import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

import { getRuntimeMode, getStudioAuthConfig } from "./env";
import { jsonNoStore } from "./errors";
import { resolveRequestShelbyConfig } from "./session";
import type { AuthStatusResponse } from "./types";

export const STUDIO_SESSION_COOKIE = "shelby_studio_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24h

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeEqualStrings(a: string, b: string): boolean {
  return timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function signSessionPayload(expiresAtSec: number, token: string): string {
  const payload = `v1.${expiresAtSec}`;
  const sig = createHmac("sha256", sha256Buffer(`shelby-studio:${token}`))
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

function verifySessionCookie(cookieValue: string, token: string): boolean {
  const parts = cookieValue.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const expiresAtSec = Number.parseInt(parts[1], 10);
  if (!Number.isFinite(expiresAtSec)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (expiresAtSec <= nowSec) return false;
  const expected = signSessionPayload(expiresAtSec, token);
  return safeEqualStrings(cookieValue, expected);
}

export function verifyPasscode(candidate: string): boolean {
  const { accessToken } = getStudioAuthConfig();
  if (!accessToken) return true;
  return safeEqualStrings(candidate, accessToken);
}

export function createSessionCookieHeader(): string {
  const { accessToken, isProduction } = getStudioAuthConfig();
  if (!accessToken) {
    throw new Error("SHELBY_STUDIO_ACCESS_TOKEN is not configured");
  }
  const expiresAtSec = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const value = signSessionPayload(expiresAtSec, accessToken);
  const attrs = [
    `${STUDIO_SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isProduction) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export function clearSessionCookieHeader(): string {
  const { isProduction } = getStudioAuthConfig();
  const attrs = [
    `${STUDIO_SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isProduction) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export async function isRequestAuthenticated(): Promise<boolean> {
  const { accessToken } = getStudioAuthConfig();
  if (!accessToken) return true;
  const cookieStore = await cookies();
  const session = cookieStore.get(STUDIO_SESSION_COOKIE)?.value;
  if (!session) return false;
  return verifySessionCookie(session, accessToken);
}

export async function getAuthStatus(): Promise<AuthStatusResponse> {
  const auth = getStudioAuthConfig();
  const resolved = await resolveRequestShelbyConfig();
  const runtimeMode = getRuntimeMode();

  // BYOK users own their own bucket via encrypted HttpOnly cookie:
  // never locked by server-.env access tokens or read-only demo mode.
  if (resolved.source === "byok") {
    return {
      authRequired: false,
      authenticated: true,
      readOnly: false,
      unprotectedProduction: false,
      configured: true,
      runtimeMode,
    };
  }

  // Disconnected multi-user state: ready to connect via BYOK form; never unprotectedProduction.
  if (resolved.source === "none") {
    return {
      authRequired: false,
      authenticated: true,
      readOnly: false,
      unprotectedProduction: false,
      configured: false,
      runtimeMode,
    };
  }

  // Server .env fallback mode: honors SHELBY_STUDIO_ACCESS_TOKEN & SHELBY_STUDIO_READ_ONLY.
  const authenticated = await isRequestAuthenticated();
  return {
    authRequired: auth.accessToken !== null,
    authenticated,
    readOnly: auth.readOnly,
    unprotectedProduction:
      auth.isProduction && !auth.accessToken && !auth.readOnly,
    configured: true,
    runtimeMode,
  };
}

/**
 * DAL security guard executed at the entry of every /api/shelby/* Route Handler.
 * - BYOK cookie sessions ("byok") own their own bucket and always get full read/write access.
 * - Server .env fallback ("env") enforces SHELBY_STUDIO_ACCESS_TOKEN & SHELBY_STUDIO_READ_ONLY.
 * - Unconnected ("none") returns null here so route handlers report a clean disconnected state.
 */
export async function assertStudioAccess(options?: {
  write?: boolean;
}): Promise<Response | null> {
  const resolved = await resolveRequestShelbyConfig();

  if (resolved.source !== "env") {
    return null;
  }

  const auth = getStudioAuthConfig();

  if (auth.accessToken) {
    const authenticated = await isRequestAuthenticated();
    if (!authenticated) {
      return jsonNoStore(
        {
          error: {
            code: "STUDIO_AUTH_REQUIRED",
            message: "Workspace passcode required to access Shelby Studio API.",
            status: 401,
            fix: "Unlock the workspace with SHELBY_STUDIO_ACCESS_TOKEN, or connect your own Shelby bucket.",
          },
        },
        { status: 401 },
      );
    }
  }

  if (options?.write && auth.readOnly) {
    return jsonNoStore(
      {
        error: {
          code: "READ_ONLY_MODE",
          message:
            "This shared server bucket is in Read-Only mode (SHELBY_STUDIO_READ_ONLY=true).",
          status: 403,
          fix: "Connect your own Shelby bucket for full read/write access, or unset SHELBY_STUDIO_READ_ONLY on a private host.",
        },
      },
      { status: 403 },
    );
  }

  return null;
}
