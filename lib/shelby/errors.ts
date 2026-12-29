import "server-only";

import type { ShelbyCredentials } from "./env";
import type { ShelbyApiError } from "./types";

export class ShelbyAppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly fix?: string;
  readonly requestId?: string;
  readonly retryAfterSeconds?: number;
  readonly details?: Record<string, unknown>;

  constructor(params: {
    code: string;
    message: string;
    status: number;
    fix?: string;
    requestId?: string;
    retryAfterSeconds?: number;
    details?: Record<string, unknown>;
  }) {
    super(params.message);
    this.name = "ShelbyAppError";
    this.code = params.code;
    this.status = params.status;
    this.fix = params.fix;
    this.requestId = params.requestId;
    this.retryAfterSeconds = params.retryAfterSeconds;
    this.details = params.details;
  }
}

export class ShelbyPlainText401Error extends ShelbyAppError {
  readonly rawBody: string;

  constructor(rawBody: string, requestId?: string) {
    const decoded = decodeShelby401Message(rawBody);
    super({
      code: "SHELBY_AUTH_ERROR",
      message: decoded.message,
      status: 401,
      fix: decoded.fix,
      requestId,
    });
    this.name = "ShelbyPlainText401Error";
    this.rawBody = rawBody;
  }
}

export function decodeShelby401Message(rawText: string): {
  message: string;
  fix: string;
} {
  const cleaned = rawText.trim().slice(0, 300);
  const lower = cleaned.toLowerCase();

  if (lower.includes("timestamp") || lower.includes("clock")) {
    return {
      message: `Shelby authentication rejected (401): ${cleaned || "Request timestamp is too far from server time"}`,
      fix: "System clock skew must be under 15 minutes. Enable automatic NTP time synchronization on the host running Shelby Studio.",
    };
  }
  if (lower.includes("api key not found")) {
    return {
      message: `Shelby authentication rejected (401): ${cleaned}`,
      fix: "Access Key ID must start with SHLB… and differ from your Secret Access Key. Copy both distinct values from console.shelby.xyz.",
    };
  }
  if (lower.includes("invalid signature")) {
    return {
      message: `Shelby authentication rejected (401): ${cleaned}`,
      fix: "Your access key ID or secret is wrong/revoked, or a proxy rewrote a signed header. Copy both values again from console.shelby.xyz.",
    };
  }
  if (lower.includes("invalid s3 credential")) {
    return {
      message: `Shelby authentication rejected (401): ${cleaned}`,
      fix: "Access key ID and secret do not match or come from different keys. Copy both from the same access key in console.shelby.xyz.",
    };
  }
  if (lower.includes("anonymous")) {
    return {
      message: `Shelby authentication rejected (401): ${cleaned}`,
      fix: "Request was missing a valid SigV4 signature. Verify your Access Key ID, Secret Access Key, and region='default'.",
    };
  }

  return {
    message: cleaned
      ? `Shelby authentication failed (401): ${cleaned}`
      : "Shelby authentication failed (401 Unauthorized).",
    fix: "Verify your Access Key ID (SHLB…), Secret Access Key, and clock skew (< 15 minutes).",
  };
}

interface AwsLikeError {
  name?: string;
  Code?: string;
  code?: string;
  message?: string;
  $metadata?: {
    httpStatusCode?: number;
    requestId?: string;
  };
  $response?: {
    statusCode?: number;
    headers?: Record<string, string | undefined>;
  };
}

function asAwsError(err: unknown): AwsLikeError {
  if (typeof err === "object" && err !== null) {
    return err as AwsLikeError;
  }
  return {};
}

function sanitizeText(
  text: string,
  creds?: Pick<ShelbyCredentials, "accessKeyId" | "secretAccessKey"> | null,
): string {
  const candidates = [
    process.env.SHELBY_ACCESS_KEY_ID,
    process.env.SHELBY_SECRET_ACCESS_KEY,
    process.env.SHELBY_SESSION_SECRET,
    creds?.accessKeyId,
    creds?.secretAccessKey,
  ];
  let out = text;
  for (const secret of candidates) {
    if (secret && secret.length > 4) {
      out = out.replaceAll(secret, "[REDACTED]");
    }
  }
  return out;
}

export function mapShelbyError(
  err: unknown,
  creds?: Pick<ShelbyCredentials, "accessKeyId" | "secretAccessKey"> | null,
): ShelbyAppError {
  if (err instanceof ShelbyAppError) {
    return err;
  }

  const awsErr = asAwsError(err);
  const httpStatus =
    awsErr.$metadata?.httpStatusCode ?? awsErr.$response?.statusCode;
  const requestId = awsErr.$metadata?.requestId;
  const rawCode = awsErr.Code ?? awsErr.name ?? awsErr.code ?? "";
  const rawMessage = sanitizeText(
    awsErr.message ?? (err instanceof Error ? err.message : "Unexpected Shelby error"),
    creds,
  );
  const retryAfterRaw = awsErr.$response?.headers?.["retry-after"];
  const retryAfterSeconds = retryAfterRaw
    ? Math.max(1, Number.parseInt(retryAfterRaw, 10) || 1)
    : undefined;

  // Plain-text 401 from Shelby gateway often surfaces in AWS SDK v3 as an XML parse error.
  if (
    httpStatus === 401 ||
    /xml|deserialization|char '<' expected/i.test(rawMessage)
  ) {
    const decoded = decodeShelby401Message(
      httpStatus === 401 ? rawMessage : "Authentication rejected (plain-text 401)",
    );
    return new ShelbyAppError({
      code: "SHELBY_AUTH_ERROR",
      message: decoded.message,
      status: 401,
      fix: decoded.fix,
      requestId,
    });
  }

  if (rawCode === "PreconditionFailed" || httpStatus === 412) {
    return new ShelbyAppError({
      code: "OBJECT_ALREADY_EXISTS",
      message: "Object already exists (Create-Only If-None-Match: * blocked overwrite).",
      status: 412,
      fix: "Choose a new key/version path (e.g. model/v2/weights.bin) or disable Create-Only mode to overwrite.",
      requestId,
    });
  }

  if (rawCode === "EntityTooLarge") {
    return new ShelbyAppError({
      code: "STORAGE_QUOTA_OR_SIZE_EXCEEDED",
      message:
        "Shelby rejected the upload with 400 EntityTooLarge (Free-plan 10 GiB counted storage cap reached, or single PUT/part exceeded 5 GiB).",
      status: 400,
      fix: "Delete unused objects in Explorer, upgrade your plan at console.shelby.xyz, or use multipart upload for files > 5 GiB.",
      requestId,
    });
  }

  if (rawCode === "EntityTooSmall") {
    return new ShelbyAppError({
      code: "PART_TOO_SMALL",
      message: "Multipart upload part was smaller than Shelby's 5 MiB minimum (10 MiB recommended).",
      status: 400,
      fix: "Use parts of at least 10 MiB for all non-final parts.",
      requestId,
    });
  }

  if (rawCode === "BadDigest") {
    return new ShelbyAppError({
      code: "CHECKSUM_MISMATCH",
      message: "Content-MD5 verification failed (400 BadDigest): bytes changed in transit.",
      status: 400,
      fix: "Retry the upload and check that no proxy modifies the binary request body.",
      requestId,
    });
  }

  if (rawCode === "MetadataTooLarge") {
    return new ShelbyAppError({
      code: "METADATA_TOO_LARGE",
      message: "User metadata (x-amz-meta-*) exceeded Shelby's 2 KiB limit.",
      status: 400,
      fix: "Reduce custom metadata keys/values to 2,048 bytes total.",
      requestId,
    });
  }

  if (rawCode === "MissingContentLength" || httpStatus === 411) {
    return new ShelbyAppError({
      code: "MISSING_CONTENT_LENGTH",
      message: "Shelby requires an explicit Content-Length header on uploads.",
      status: 411,
      fix: "Ensure the upload payload has a known byte length.",
      requestId,
    });
  }

  if (rawCode === "InvalidArgument") {
    return new ShelbyAppError({
      code: "INVALID_ARGUMENT",
      message: `Shelby rejected an argument (400 InvalidArgument): ${rawMessage}`,
      status: 400,
      fix: "Verify max-keys <= 1,000, multipart parts <= 3,000, and presigned expiry between 1 and 604,800 seconds.",
      requestId,
    });
  }

  if (rawCode === "AccessDenied" || httpStatus === 403) {
    return new ShelbyAppError({
      code: "BUCKET_ACCESS_DENIED",
      message: "Access denied for this bucket or operation (403 AccessDenied).",
      status: 403,
      fix: "Ensure this Access Key ID belongs to this bucket or its parent project in console.shelby.xyz.",
      requestId,
    });
  }

  if (rawCode === "NoSuchBucket") {
    return new ShelbyAppError({
      code: "BUCKET_NOT_FOUND",
      message: "Bucket not found or outside the access key's scope (404 NoSuchBucket).",
      status: 404,
      fix: "Verify the bucket name matches a bucket reachable by this access key in console.shelby.xyz.",
      requestId,
    });
  }

  if (rawCode === "NoSuchKey" || rawCode === "NotFound" || httpStatus === 404) {
    return new ShelbyAppError({
      code: "OBJECT_NOT_FOUND",
      message: "Object was not found in the bucket (404).",
      status: 404,
      requestId,
    });
  }

  if (rawCode === "NotImplemented" || httpStatus === 501) {
    return new ShelbyAppError({
      code: "NOT_IMPLEMENTED",
      message: `Operation or parameter is not supported by Shelby S3 (501 NotImplemented): ${rawMessage}`,
      status: 501,
      fix: "Shelby does not support CopyObject, aws-chunked uploads, x-amz-checksum-mode, or SSE-C/SSE-KMS.",
      requestId,
    });
  }

  if (rawCode === "SlowDown" || (httpStatus === 503 && retryAfterSeconds !== undefined)) {
    return new ShelbyAppError({
      code: "CONCURRENT_DOWNLOAD_LIMIT",
      message:
        "Shelby concurrent download limit reached (503 SlowDown). Every GET, range read, and presigned view counts toward your org's limit.",
      status: 503,
      fix: "Wait 1 second and retry, or reduce simultaneous previews/downloads.",
      requestId,
      retryAfterSeconds: retryAfterSeconds ?? 1,
    });
  }

  if (rawCode === "ServiceUnavailable" || httpStatus === 503) {
    return new ShelbyAppError({
      code: "READ_AFTER_WRITE_RETRY",
      message:
        "Shelby temporarily returned 503 ServiceUnavailable (common briefly after a write, overwrite, or delete while indexing settles).",
      status: 503,
      fix: "Retry after a short backoff.",
      requestId,
      retryAfterSeconds: retryAfterSeconds ?? 1,
    });
  }

  if (httpStatus === 500 || rawCode === "InternalError") {
    return new ShelbyAppError({
      code: "SHELBY_INTERNAL_ERROR",
      message: `Shelby returned 500 InternalError: ${rawMessage}`,
      status: 500,
      fix: "Check that the object key is <= 958 UTF-8 bytes and retry if an overwrite was in progress.",
      requestId,
    });
  }

  return new ShelbyAppError({
    code: rawCode || "SHELBY_REQUEST_FAILED",
    message: rawMessage,
    status: httpStatus && httpStatus >= 400 && httpStatus < 600 ? httpStatus : 500,
    requestId,
  });
}

export function jsonNoStore<T>(
  data: T,
  init?: { status?: number; headers?: Record<string, string> },
): Response {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(JSON.stringify(data), {
    status: init?.status ?? 200,
    headers,
  });
}

export function errorResponse(
  err: unknown,
  creds?: Pick<ShelbyCredentials, "accessKeyId" | "secretAccessKey"> | null,
): Response {
  const mapped = mapShelbyError(err, creds);
  const body: ShelbyApiError = {
    error: {
      code: mapped.code,
      message: mapped.message,
      status: mapped.status,
      ...(mapped.fix ? { fix: mapped.fix } : {}),
      ...(mapped.requestId ? { requestId: mapped.requestId } : {}),
      ...(mapped.retryAfterSeconds
        ? { retryAfterSeconds: mapped.retryAfterSeconds }
        : {}),
      ...(mapped.details ? { details: mapped.details } : {}),
    },
  };
  const headers: Record<string, string> = {};
  if (mapped.retryAfterSeconds) {
    headers["Retry-After"] = String(mapped.retryAfterSeconds);
  }
  return jsonNoStore(body, { status: mapped.status, headers });
}

export async function withShelbyRetry<T>(
  operation: () => Promise<T>,
  maxRetries = 2,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await operation();
    } catch (err) {
      const mapped = mapShelbyError(err);
      const retryable =
        mapped.status === 503 ||
        mapped.code === "CONCURRENT_DOWNLOAD_LIMIT" ||
        mapped.code === "READ_AFTER_WRITE_RETRY";
      if (!retryable || attempt >= maxRetries) {
        throw mapped;
      }
      const delayMs =
        mapped.retryAfterSeconds !== undefined
          ? mapped.retryAfterSeconds * 1000
          : 350 * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      attempt += 1;
    }
  }
}
