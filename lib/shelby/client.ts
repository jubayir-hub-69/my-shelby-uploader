import "server-only";

import { createHash } from "node:crypto";
import { ListBucketsCommand, S3Client } from "@aws-sdk/client-s3";

import type { ShelbyCredentials } from "./env";
import {
  ShelbyAppError,
  ShelbyPlainText401Error,
  withShelbyRetry,
} from "./errors";
import {
  resolveRequestShelbyConfig,
  type ActiveShelbySource,
} from "./session";
import {
  SHELBY_REGION,
  type BucketInfo,
  type BucketsResponse,
  type KeyScope,
} from "./types";
import { isValidBucketName } from "./validation";

export interface RequestShelbyContext {
  source: ActiveShelbySource;
  credentials: ShelbyCredentials;
  fingerprint: string;
}

interface CachedClientEntry {
  client: S3Client;
  expiresAt: number;
}

interface CachedBucketsEntry {
  buckets: BucketInfo[];
  requestId?: string;
  expiresAt: number;
}

const MAX_CACHED_TENANTS = 32;
const TENANT_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes

const globalForShelby = globalThis as typeof globalThis & {
  __shelbyTenantClients?: Map<string, CachedClientEntry>;
  __shelbyTenantBuckets?: Map<string, CachedBucketsEntry>;
};

function getClientCache(): Map<string, CachedClientEntry> {
  if (!globalForShelby.__shelbyTenantClients) {
    globalForShelby.__shelbyTenantClients = new Map();
  }
  return globalForShelby.__shelbyTenantClients;
}

function getBucketsCache(): Map<string, CachedBucketsEntry> {
  if (!globalForShelby.__shelbyTenantBuckets) {
    globalForShelby.__shelbyTenantBuckets = new Map();
  }
  return globalForShelby.__shelbyTenantBuckets;
}

function pruneAndBoundCache<T extends { expiresAt: number }>(
  cache: Map<string, T>,
  now: number,
  onEvict?: (entry: T) => void,
): void {
  for (const [k, entry] of cache.entries()) {
    if (entry.expiresAt <= now) {
      cache.delete(k);
      onEvict?.(entry);
    }
  }
  while (cache.size >= MAX_CACHED_TENANTS) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (evicted) onEvict?.(evicted);
  }
}

export function computeCredentialFingerprint(creds: ShelbyCredentials): string {
  return createHash("sha256")
    .update(`${creds.accessKeyId}\0${creds.secretAccessKey}\0${creds.endpoint}`)
    .digest("hex");
}

async function readStreamToText(body: unknown): Promise<string> {
  if (!body) return "";
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString("utf8");
  }
  if (
    typeof body === "object" &&
    body !== null &&
    Symbol.asyncIterator in body
  ) {
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
      chunks.push(
        typeof chunk === "string"
          ? Buffer.from(chunk, "utf8")
          : Buffer.from(chunk),
      );
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  return "";
}

interface RawHttpResponseLike {
  statusCode?: number;
  headers?: Record<string, string | undefined>;
  body?: unknown;
}

/**
 * Intercepts Shelby's plain-text HTTP 401 responses before AWS SDK v3's S3 XML
 * deserializer throws an opaque "XML parse error".
 * Uses priority: "low" so it runs inner to deserializerMiddleware.
 */
function attachPlainText401Middleware(client: S3Client): void {
  client.middlewareStack.add(
    (next) => async (args) => {
      const result = await next(args);
      const response = result.response as RawHttpResponseLike | undefined;
      if (response && response.statusCode === 401) {
        const contentType = String(
          response.headers?.["content-type"] ?? "",
        ).toLowerCase();
        if (!contentType.includes("xml")) {
          const text = await readStreamToText(response.body);
          const requestId = response.headers?.["x-amz-request-id"];
          throw new ShelbyPlainText401Error(text, requestId);
        }
      }
      return result;
    },
    {
      step: "deserialize",
      name: "shelbyPlainText401Middleware",
      priority: "low",
      override: true,
    },
  );
}

/**
 * Creates a fresh, Shelby-compliant S3Client for the given credentials.
 * Used both for ephemeral credential verification in /api/shelby/session
 * and for populating the bounded per-tenant cache.
 */
export function createShelbyS3Client(creds: ShelbyCredentials): S3Client {
  const client = new S3Client({
    endpoint: creds.endpoint,
    region: SHELBY_REGION,
    credentials: {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
    },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 4,
    retryMode: "adaptive",
  });

  attachPlainText401Middleware(client);
  return client;
}

/**
 * Resolves the active caller's isolated Shelby context (BYOK encrypted cookie -> server .env fallback).
 * Throws 503 SHELBY_NOT_CONFIGURED when neither is connected.
 */
export async function requireRequestShelbyContext(): Promise<RequestShelbyContext> {
  const resolved = await resolveRequestShelbyConfig();
  if (resolved.source === "none") {
    throw new ShelbyAppError({
      code: "SHELBY_NOT_CONFIGURED",
      message:
        "No Shelby bucket is connected yet. Connect your bucket with your Shelby access key to continue.",
      status: 503,
      fix: "Get a free 10 GiB bucket and Access Key (SHLB…) at console.shelby.xyz and connect it in Shelby Studio.",
    });
  }

  return {
    source: resolved.source,
    credentials: resolved.credentials,
    fingerprint: computeCredentialFingerprint(resolved.credentials),
  };
}

/**
 * Returns an S3Client strictly isolated to ctx.fingerprint from a bounded
 * multi-tenant cache (max 32 entries, 2 min TTL). Never shares clients across users.
 */
export function getShelbyClient(ctx: RequestShelbyContext): {
  s3: S3Client;
  defaultBucket: string;
  endpoint: string;
  fingerprint: string;
  source: ActiveShelbySource;
} {
  const cache = getClientCache();
  const now = Date.now();
  const existing = cache.get(ctx.fingerprint);

  if (existing && existing.expiresAt > now) {
    // Refresh LRU recency
    cache.delete(ctx.fingerprint);
    cache.set(ctx.fingerprint, existing);
    return {
      s3: existing.client,
      defaultBucket: ctx.credentials.bucket,
      endpoint: ctx.credentials.endpoint,
      fingerprint: ctx.fingerprint,
      source: ctx.source,
    };
  }

  if (existing) {
    cache.delete(ctx.fingerprint);
  }
  pruneAndBoundCache(cache, now);

  const client = createShelbyS3Client(ctx.credentials);
  cache.set(ctx.fingerprint, {
    client,
    expiresAt: now + TENANT_CACHE_TTL_MS,
  });

  return {
    s3: client,
    defaultBucket: ctx.credentials.bucket,
    endpoint: ctx.credentials.endpoint,
    fingerprint: ctx.fingerprint,
    source: ctx.source,
  };
}

export async function listReachableBuckets(
  ctx: RequestShelbyContext,
  options?: { bypassCache?: boolean },
): Promise<BucketsResponse> {
  const { s3, defaultBucket, fingerprint } = getShelbyClient(ctx);
  const cache = getBucketsCache();
  const now = Date.now();
  const cached = cache.get(fingerprint);

  if (!options?.bypassCache && cached && cached.expiresAt > now) {
    const bucketsWithDefault = cached.buckets.map((b) => ({
      ...b,
      isDefault: b.name === defaultBucket,
    }));
    const scope: KeyScope =
      bucketsWithDefault.length > 1
        ? "project"
        : bucketsWithDefault.length === 1
          ? "single-bucket"
          : "unknown";
    return {
      defaultBucket,
      scope,
      buckets: bucketsWithDefault,
      requestId: cached.requestId,
    };
  }

  const res = await withShelbyRetry(() => s3.send(new ListBucketsCommand({})));
  const buckets: BucketInfo[] = (res.Buckets ?? [])
    .filter((b): b is { Name: string; CreationDate?: Date } => Boolean(b.Name))
    .map((b) => ({
      name: b.Name,
      creationDate: b.CreationDate ? b.CreationDate.toISOString() : null,
      isDefault: b.Name === defaultBucket,
    }))
    .sort((a, b) => {
      if (a.isDefault) return -1;
      if (b.isDefault) return 1;
      return a.name.localeCompare(b.name);
    });

  const requestId = res.$metadata.requestId;
  if (cached) {
    cache.delete(fingerprint);
  }
  pruneAndBoundCache(cache, now);
  cache.set(fingerprint, {
    buckets,
    requestId,
    expiresAt: now + TENANT_CACHE_TTL_MS,
  });

  const scope: KeyScope =
    buckets.length > 1
      ? "project"
      : buckets.length === 1
        ? "single-bucket"
        : "unknown";

  return {
    defaultBucket,
    scope,
    buckets,
    requestId,
  };
}

/**
 * Resolves the target bucket safely for this isolated caller context:
 * - Defaults to the caller's connected bucket with zero extra network round-trips.
 * - If a different bucket is requested (Whole-project key switcher), verifies it
 *   against this caller's own ListBuckets allowlist.
 */
export async function resolveAllowedBucket(
  ctx: RequestShelbyContext,
  requestedBucket?: string | null,
): Promise<string> {
  const defaultBucket = ctx.credentials.bucket;
  const candidate = requestedBucket?.trim();
  if (!candidate || candidate === defaultBucket) {
    return defaultBucket;
  }

  if (!isValidBucketName(candidate)) {
    throw new ShelbyAppError({
      code: "INVALID_BUCKET",
      message: "Invalid bucket name format.",
      status: 400,
    });
  }

  const { buckets } = await listReachableBuckets(ctx);
  const allowed = buckets.some((b) => b.name === candidate);
  if (!allowed) {
    throw new ShelbyAppError({
      code: "BUCKET_NOT_IN_SCOPE",
      message: `Bucket "${candidate}" is not reachable by this Shelby access key.`,
      status: 403,
      fix: "Select a bucket owned by this access key or connect a project-scoped key.",
    });
  }

  return candidate;
}

export const resolveAuthorizedBucket = resolveAllowedBucket;
