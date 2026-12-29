import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

import {
  getRuntimeMode,
  getShelbyEnvDiagnostics,
  getStudioAuthConfig,
} from "./env";
import { jsonNoStore } from "./errors";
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
  const diag = getShelbyEnvDiagnostics();
  const authenticated = await isRequestAuthenticated();

  return {
    authRequired: auth.accessToken !== null,
    authenticated,
    readOnly: auth.readOnly,
    unprotectedProduction:
      auth.isProduction && !auth.accessToken && !auth.readOnly,
    configured: diag.configured,
    runtimeMode: getRuntimeMode(),
  };
}

/**
 * DAL security guard executed at the entry of every /api/shelby/* Route Handler.
 * Returns a ready Response (401/403) when blocked, or null when permitted.
 */
export async function assertStudioAccess(options?: {
  write?: boolean;
}): Promise<Response | null> {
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
            fix: "Unlock the workspace with SHELBY_STUDIO_ACCESS_TOKEN.",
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
            "This Shelby Studio instance is running in Read-Only Demo mode (SHELBY_STUDIO_READ_ONLY=true).",
          status: 403,
          fix: "Unset SHELBY_STUDIO_READ_ONLY (or set it to false) on a private deployment to enable uploads, deletes, and active probes.",
        },
      },
      { status: 403 },
    );
  }

  return null;
}
