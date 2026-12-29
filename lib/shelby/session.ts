import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { isIP } from "node:net";
import { cookies } from "next/headers";
import { z } from "zod";

import {
  allowCustomShelbyEndpoints,
  getShelbyCredentialsOrNull,
  getShelbyEndpoint,
  type ShelbyCredentials,
} from "./env";
import { ShelbyAppError } from "./errors";
import {
  SHELBY_DEFAULT_ENDPOINT,
  type SessionKeyScope,
  type SessionSource,
  type SessionStatusResponse,
} from "./types";
import { isValidBucketName } from "./validation";

export const BYOK_SESSION_COOKIE = "shelby_studio_creds";
const BYOK_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days
const COOKIE_VERSION = "v1";
const COOKIE_AAD = Buffer.from("shelby_studio_creds:v1", "utf8");
const DEV_FALLBACK_SESSION_SECRET =
  "shelby-studio-local-dev-byok-session-secret-v1";

export interface ByokSessionPayload {
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint: string;
  connectedAt: string;
  keyScope?: SessionKeyScope;
}

export type ResolvedShelbyConfig =
  | {
      source: "byok";
      credentials: ShelbyCredentials;
      connectedAt: string;
      keyScope: SessionKeyScope;
    }
  | {
      source: "env";
      credentials: ShelbyCredentials;
    }
  | {
      source: "none";
      credentials: null;
      endpoint: string;
    };

const sessionPayloadSchema = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  bucket: z.string().min(1),
  endpoint: z.string().min(1),
  connectedAt: z.string().min(1),
  keyScope: z.enum(["single-bucket", "whole-project", "unknown"]).optional(),
});

function isPrivateOrBlockedHost(rawHost: string): boolean {
  const host = rawHost
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    host === "0.0.0.0"
  ) {
    return true;
  }

  // Block hex/decimal integer IP obfuscations (e.g. 2130706433 or 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    return true;
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const octets = host.split(".").map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((n) => !Number.isFinite(n))) {
      return true;
    }
    const [a, b] = octets;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return true;
    }
    // Always block bare IPv4 literals as S3 endpoints for SSRF defense-in-depth
    return true;
  }

  if (ipVersion === 6 || host.includes(":")) {
    return true;
  }

  return false;
}

/**
 * Validates and normalizes a Shelby S3 endpoint URL with strict SSRF protection.
 * - Requires HTTPS with no embedded credentials, query, or hash
 * - Always blocks localhost, private/link-local/IMDS ranges, and raw IP literals
 * - By default restricts hostname to s3.beta.shelby.xyz or *.shelby.xyz
 *   unless SHELBY_ALLOW_CUSTOM_ENDPOINTS=true is set on the server.
 */
export function validateShelbyEndpointUrl(
  rawEndpoint?: string | null,
): { ok: true; endpoint: string } | { ok: false; error: string } {
  const trimmed = (rawEndpoint ?? "").trim();
  if (!trimmed) {
    return { ok: true, endpoint: SHELBY_DEFAULT_ENDPOINT };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "Endpoint must be a valid HTTPS URL (e.g. https://s3.beta.shelby.xyz).",
    };
  }

  if (url.protocol !== "https:") {
    return {
      ok: false,
      error: "Endpoint must use HTTPS.",
    };
  }

  if (url.username || url.password || url.search || url.hash) {
    return {
      ok: false,
      error: "Endpoint URL must not contain credentials, query parameters, or fragments.",
    };
  }

  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (isPrivateOrBlockedHost(host)) {
    return {
      ok: false,
      error: "Endpoint hostname is blocked by SSRF protection (private/local hosts and IP literals are forbidden).",
    };
  }

  const customAllowed = allowCustomShelbyEndpoints();
  const isOfficialShelbyHost =
    host === "s3.beta.shelby.xyz" ||
    (host.endsWith(".shelby.xyz") && host.length > ".shelby.xyz".length);

  if (!customAllowed && !isOfficialShelbyHost) {
    return {
      ok: false,
      error:
        "Endpoint must be https://s3.beta.shelby.xyz or a *.shelby.xyz hostname (set SHELBY_ALLOW_CUSTOM_ENDPOINTS=true for self-hosted gateways).",
    };
  }

  if (!customAllowed && url.port && url.port !== "443") {
    return {
      ok: false,
      error: "Custom ports are not permitted on Shelby endpoints.",
    };
  }

  const cleanPath = url.pathname.replace(/\/+$/, "");
  const normalized = `${url.origin}${cleanPath}`;
  return { ok: true, endpoint: normalized };
}

function resolveSessionEncryptionKeyOrNull(): Buffer | null {
  const configured =
    process.env.SHELBY_SESSION_SECRET?.trim() ||
    process.env.SHELBY_STUDIO_ACCESS_TOKEN?.trim() ||
    process.env.SHELBY_SECRET_ACCESS_KEY?.trim() ||
    "";

  if (configured.length > 0) {
    return createHash("sha256")
      .update(`shelby-studio-byok-v1:${configured}`, "utf8")
      .digest();
  }

  if (process.env.NODE_ENV !== "production") {
    return createHash("sha256")
      .update(`shelby-studio-byok-v1:${DEV_FALLBACK_SESSION_SECRET}`, "utf8")
      .digest();
  }

  return null;
}

function requireSessionEncryptionKey(): Buffer {
  const key = resolveSessionEncryptionKeyOrNull();
  if (!key) {
    throw new ShelbyAppError({
      code: "SESSION_SECRET_MISSING",
      message:
        "Server encryption key SHELBY_SESSION_SECRET is not configured for BYOK sessions.",
      status: 500,
      fix: "Set a random 32+ character SHELBY_SESSION_SECRET environment variable in your deployment settings (e.g. openssl rand -base64 32).",
    });
  }
  return key;
}

export function encryptByokSession(payload: ByokSessionPayload): string {
  const key = requireSessionEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(COOKIE_AAD);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    COOKIE_VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

export function decryptByokSession(rawCookie: string): ByokSessionPayload | null {
  const key = resolveSessionEncryptionKeyOrNull();
  if (!key) return null;

  const parts = rawCookie.split(".");
  if (parts.length !== 4 || parts[0] !== COOKIE_VERSION) {
    return null;
  }

  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    if (iv.byteLength !== 12 || tag.byteLength !== 16 || ciphertext.byteLength === 0) {
      return null;
    }

    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(COOKIE_AAD);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");

    const parsedJson: unknown = JSON.parse(decrypted);
    const parsed = sessionPayloadSchema.safeParse(parsedJson);
    if (!parsed.success) return null;

    const endpointCheck = validateShelbyEndpointUrl(parsed.data.endpoint);
    if (!endpointCheck.ok) return null;
    if (!isValidBucketName(parsed.data.bucket)) return null;

    return {
      ...parsed.data,
      endpoint: endpointCheck.endpoint,
    };
  } catch {
    return null;
  }
}

export function createByokSessionCookieHeader(
  payload: ByokSessionPayload,
): string {
  const value = encryptByokSession(payload);
  const attrs = [
    `${BYOK_SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${BYOK_COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (process.env.NODE_ENV === "production") {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export function clearByokSessionCookieHeader(): string {
  const attrs = [
    `${BYOK_SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (process.env.NODE_ENV === "production") {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export async function readByokSessionFromCookies(): Promise<ByokSessionPayload | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(BYOK_SESSION_COOKIE)?.value;
  if (!raw) return null;
  return decryptByokSession(raw);
}

/**
 * Resolves Shelby credentials for the current request in strict priority order:
 * 1. Valid encrypted HttpOnly BYOK cookie -> source: "byok" (isolated to caller, full RW)
 * 2. Valid server .env credentials -> source: "env" (local/self-hosted fallback)
 * 3. Neither -> source: "none" (disconnected; prompts user to connect bucket)
 */
export async function resolveRequestShelbyConfig(): Promise<ResolvedShelbyConfig> {
  const byok = await readByokSessionFromCookies();
  if (byok) {
    return {
      source: "byok",
      credentials: {
        accessKeyId: byok.accessKeyId,
        secretAccessKey: byok.secretAccessKey,
        bucket: byok.bucket,
        endpoint: byok.endpoint,
      },
      connectedAt: byok.connectedAt,
      keyScope: byok.keyScope ?? "unknown",
    };
  }

  const envCreds = getShelbyCredentialsOrNull();
  if (envCreds) {
    return {
      source: "env",
      credentials: envCreds,
    };
  }

  return {
    source: "none",
    credentials: null,
    endpoint: getShelbyEndpoint(),
  };
}

/**
 * Safe Server Component & Route Handler helper returning non-secret session status.
 */
export async function getSessionStatus(): Promise<SessionStatusResponse> {
  const resolved = await resolveRequestShelbyConfig();

  if (resolved.source === "byok") {
    return {
      connected: true,
      source: "byok",
      bucket: resolved.credentials.bucket,
      endpoint: resolved.credentials.endpoint,
      keyScope: resolved.keyScope,
      canDisconnect: true,
    };
  }

  if (resolved.source === "env") {
    return {
      connected: true,
      source: "env",
      bucket: resolved.credentials.bucket,
      endpoint: resolved.credentials.endpoint,
      keyScope: "unknown",
      canDisconnect: false,
    };
  }

  return {
    connected: false,
    source: "none",
    bucket: null,
    endpoint: resolved.endpoint,
    canDisconnect: false,
  };
}

export function getEnvFallbackSessionStatus(): SessionStatusResponse {
  const envCreds = getShelbyCredentialsOrNull();
  if (envCreds) {
    return {
      connected: true,
      source: "env",
      bucket: envCreds.bucket,
      endpoint: envCreds.endpoint,
      keyScope: "unknown",
      canDisconnect: false,
    };
  }
  return {
    connected: false,
    source: "none",
    bucket: null,
    endpoint: getShelbyEndpoint(),
    canDisconnect: false,
  };
}

export type ActiveShelbySource = Exclude<SessionSource, "none">;
