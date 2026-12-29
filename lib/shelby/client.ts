import "server-only";

import { createHash } from "node:crypto";
import { ListBucketsCommand, S3Client } from "@aws-sdk/client-s3";

import { getShelbyCredentialsOrNull, type ShelbyCredentials } from "./env";
import {
  ShelbyAppError,
  ShelbyPlainText401Error,
  withShelbyRetry,
} from "./errors";
import {
  SHELBY_REGION,
  type BucketInfo,
  type BucketsResponse,
  type KeyScope,
} from "./types";
import { isValidBucketName } from "./validation";

interface CachedClientEntry {
  fingerprint: string;
  client: S3Client;
}

interface CachedBucketsEntry {
  fingerprint: string;
  expiresAt: number;
  buckets: BucketInfo[];
  requestId?: string;
}

const globalForShelby = globalThis as typeof globalThis & {
  __shelbyS3Cache?: CachedClientEntry;
  __shelbyBucketsCache?: CachedBucketsEntry;
};

const BUCKET_CACHE_TTL_MS = 30_000;

function computeCredentialFingerprint(creds: ShelbyCredentials): string {
  return createHash("sha256")
    .update(`${creds.endpoint}|${creds.accessKeyId}|${creds.secretAccessKey}`)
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
        typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk),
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

export function requireShelbyCredentials(): ShelbyCredentials {
  const creds = getShelbyCredentialsOrNull();
  if (!creds) {
    throw new ShelbyAppError({
      code: "SHELBY_NOT_CONFIGURED",
      message:
        "Shelby credentials are missing or still set to placeholders in server environment variables.",
      status: 503,
      fix: "Set SHELBY_ACCESS_KEY_ID (SHLB…), SHELBY_SECRET_ACCESS_KEY, and SHELBY_BUCKET in .env.local from console.shelby.xyz.",
    });
  }
  return creds;
}

export function getShelbyClient(): {
  s3: S3Client;
  defaultBucket: string;
  endpoint: string;
  fingerprint: string;
} {
  const creds = requireShelbyCredentials();
  const fingerprint = computeCredentialFingerprint(creds);

  if (globalForShelby.__shelbyS3Cache?.fingerprint === fingerprint) {
    return {
      s3: globalForShelby.__shelbyS3Cache.client,
      defaultBucket: creds.bucket,
      endpoint: creds.endpoint,
      fingerprint,
    };
  }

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

  globalForShelby.__shelbyS3Cache = { fingerprint, client };
  return {
    s3: client,
    defaultBucket: creds.bucket,
    endpoint: creds.endpoint,
    fingerprint,
  };
}

export async function listReachableBuckets(options?: {
  bypassCache?: boolean;
}): Promise<BucketsResponse> {
  const { s3, defaultBucket, fingerprint } = getShelbyClient();
  const now = Date.now();

  if (
    !options?.bypassCache &&
    globalForShelby.__shelbyBucketsCache &&
    globalForShelby.__shelbyBucketsCache.fingerprint === fingerprint &&
    globalForShelby.__shelbyBucketsCache.expiresAt > now
  ) {
    const cached = globalForShelby.__shelbyBucketsCache;
    const scope: KeyScope =
      cached.buckets.length > 1
        ? "project"
        : cached.buckets.length === 1
          ? "single-bucket"
          : "unknown";
    return {
      defaultBucket,
      scope,
      buckets: cached.buckets,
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
  globalForShelby.__shelbyBucketsCache = {
    fingerprint,
    expiresAt: now + BUCKET_CACHE_TTL_MS,
    buckets,
    requestId,
  };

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
 * Resolves the target bucket safely:
 * - Defaults to SHELBY_BUCKET with zero extra network round-trips.
 * - If a different bucket is requested (Whole-project key switcher), verifies it
 *   against the key's reachable ListBuckets allowlist.
 */
export async function resolveAuthorizedBucket(
  requestedBucket?: string | null,
): Promise<string> {
  const { defaultBucket } = getShelbyClient();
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

  const { buckets } = await listReachableBuckets();
  const allowed = buckets.some((b) => b.name === candidate);
  if (!allowed) {
    throw new ShelbyAppError({
      code: "BUCKET_NOT_IN_SCOPE",
      message: `Bucket "${candidate}" is not reachable by the configured Shelby access key.`,
      status: 403,
      fix: "Select a bucket listed by your access key or switch to a project-scoped key.",
    });
  }

  return candidate;
}
