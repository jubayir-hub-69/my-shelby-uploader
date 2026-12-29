import "server-only";

import {
  SHELBY_BROWSER_MAX_MULTIPART_BYTES,
  SHELBY_BROWSER_MAX_PART_BYTES,
  SHELBY_DEFAULT_ENDPOINT,
  SHELBY_MAX_PARTS,
  SHELBY_MEDIA_CONCURRENCY_LIMIT,
  SHELBY_MIN_PART_BYTES,
  SHELBY_SINGLE_PART_THRESHOLD_BYTES,
  SHELBY_VERCEL_MAX_UPLOAD_BYTES,
  type RuntimeCapabilities,
  type RuntimeMode,
  type SessionSource,
} from "./types";

export interface ShelbyCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint: string;
}

export interface ShelbyEnvDiagnostics {
  endpoint: string;
  accessKeyPresent: boolean;
  accessKeyNonPlaceholder: boolean;
  accessKeyStartsWithSHLB: boolean;
  accessKeyHasWhitespace: boolean;
  secretPresent: boolean;
  secretNonPlaceholder: boolean;
  secretDiffersFromAccessKey: boolean;
  secretHasWhitespace: boolean;
  bucketPresent: boolean;
  bucketNonPlaceholder: boolean;
  bucketHasWhitespace: boolean;
  bucketName: string | null;
  configured: boolean;
}

export interface StudioAuthConfig {
  accessToken: string | null;
  readOnly: boolean;
  isProduction: boolean;
}

export function isPlaceholderValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower.includes("your_") ||
    lower.includes("placeholder") ||
    lower.includes("changeme") ||
    lower === "shlb_your_access_key_id" ||
    lower === "<your access key id>" ||
    lower === "<your secret>" ||
    lower === "<your bucket name>"
  );
}

export function getShelbyEndpoint(): string {
  const raw = (process.env.SHELBY_S3_ENDPOINT ?? "").trim();
  if (!raw) return SHELBY_DEFAULT_ENDPOINT;
  return raw.replace(/\/+$/, "");
}

export function getShelbyEnvDiagnostics(): ShelbyEnvDiagnostics {
  const accessKeyId = process.env.SHELBY_ACCESS_KEY_ID ?? "";
  const secretAccessKey = process.env.SHELBY_SECRET_ACCESS_KEY ?? "";
  const bucket = process.env.SHELBY_BUCKET ?? "";
  const endpoint = getShelbyEndpoint();

  const accessKeyPresent = accessKeyId.length > 0;
  const accessKeyNonPlaceholder = !isPlaceholderValue(accessKeyId);
  const accessKeyStartsWithSHLB = accessKeyId.startsWith("SHLB");
  const accessKeyHasWhitespace = /\s/.test(accessKeyId);

  const secretPresent = secretAccessKey.length > 0;
  const secretNonPlaceholder = !isPlaceholderValue(secretAccessKey);
  const secretDiffersFromAccessKey =
    accessKeyPresent && secretPresent && accessKeyId !== secretAccessKey;
  const secretHasWhitespace = /\s/.test(secretAccessKey);

  const bucketPresent = bucket.length > 0;
  const bucketNonPlaceholder = !isPlaceholderValue(bucket);
  const bucketHasWhitespace = /\s/.test(bucket);

  const configured =
    accessKeyPresent &&
    accessKeyNonPlaceholder &&
    !accessKeyHasWhitespace &&
    secretPresent &&
    secretNonPlaceholder &&
    secretDiffersFromAccessKey &&
    !secretHasWhitespace &&
    bucketPresent &&
    bucketNonPlaceholder &&
    !bucketHasWhitespace;

  return {
    endpoint,
    accessKeyPresent,
    accessKeyNonPlaceholder,
    accessKeyStartsWithSHLB,
    accessKeyHasWhitespace,
    secretPresent,
    secretNonPlaceholder,
    secretDiffersFromAccessKey,
    secretHasWhitespace,
    bucketPresent,
    bucketNonPlaceholder,
    bucketHasWhitespace,
    bucketName: bucketPresent && bucketNonPlaceholder ? bucket.trim() : null,
    configured,
  };
}

export function getShelbyCredentialsOrNull(): ShelbyCredentials | null {
  const diag = getShelbyEnvDiagnostics();
  if (!diag.configured) return null;
  return {
    accessKeyId: (process.env.SHELBY_ACCESS_KEY_ID ?? "").trim(),
    secretAccessKey: (process.env.SHELBY_SECRET_ACCESS_KEY ?? "").trim(),
    bucket: (process.env.SHELBY_BUCKET ?? "").trim(),
    endpoint: diag.endpoint,
  };
}

export function getStudioAuthConfig(): StudioAuthConfig {
  const rawToken = (process.env.SHELBY_STUDIO_ACCESS_TOKEN ?? "").trim();
  const rawReadOnly = (process.env.SHELBY_STUDIO_READ_ONLY ?? "")
    .trim()
    .toLowerCase();
  return {
    accessToken: rawToken.length > 0 ? rawToken : null,
    readOnly: rawReadOnly === "true" || rawReadOnly === "1",
    isProduction: process.env.NODE_ENV === "production",
  };
}

export function allowCustomShelbyEndpoints(): boolean {
  const raw = (process.env.SHELBY_ALLOW_CUSTOM_ENDPOINTS ?? "")
    .trim()
    .toLowerCase();
  return raw === "true" || raw === "1";
}

export function getRuntimeMode(): RuntimeMode {
  return process.env.VERCEL === "1" ? "vercel" : "self-hosted";
}

/**
 * Returns runtime capabilities scoped to the active credential source:
 * - "byok": user owns their own bucket -> NEVER read-only / passcode-locked / unprotectedProduction
 * - "env": server fallback credentials -> honors SHELBY_STUDIO_READ_ONLY & SHELBY_STUDIO_ACCESS_TOKEN
 * - "none": disconnected multi-user state -> ready to connect, unprotectedProduction is false
 */
export function getRuntimeCapabilities(
  source?: SessionSource,
): RuntimeCapabilities {
  const runtimeMode = getRuntimeMode();
  const auth = getStudioAuthConfig();
  const isVercel = runtimeMode === "vercel";
  const effectiveSource: SessionSource =
    source ?? (getShelbyEnvDiagnostics().configured ? "env" : "none");
  const isEnvBacked = effectiveSource === "env";

  return {
    runtimeMode,
    nodeVersion: process.version,
    maxSingleUploadBytes: isVercel
      ? SHELBY_VERCEL_MAX_UPLOAD_BYTES
      : SHELBY_SINGLE_PART_THRESHOLD_BYTES,
    multipartSupported: !isVercel,
    maxBrowserMultipartBytes: isVercel
      ? SHELBY_VERCEL_MAX_UPLOAD_BYTES
      : SHELBY_BROWSER_MAX_MULTIPART_BYTES,
    minPartBytes: SHELBY_MIN_PART_BYTES,
    maxPartBytes: SHELBY_BROWSER_MAX_PART_BYTES,
    maxParts: SHELBY_MAX_PARTS,
    readOnly: isEnvBacked ? auth.readOnly : false,
    authRequired: isEnvBacked ? auth.accessToken !== null : false,
    unprotectedProduction:
      isEnvBacked && auth.isProduction && !auth.accessToken && !auth.readOnly,
    mediaConcurrencyLimit: SHELBY_MEDIA_CONCURRENCY_LIMIT,
  };
}
