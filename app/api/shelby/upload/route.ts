import { createHash } from "node:crypto";
import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

import { assertStudioAccess } from "@/lib/shelby/auth";
import {
  getShelbyClient,
  requireRequestShelbyContext,
  resolveAllowedBucket,
  type RequestShelbyContext,
} from "@/lib/shelby/client";
import { getRuntimeCapabilities } from "@/lib/shelby/env";
import {
  errorResponse,
  jsonNoStore,
  ShelbyAppError,
  withShelbyRetry,
} from "@/lib/shelby/errors";
import { analyzeEtag } from "@/lib/shelby/etags";
import type { UploadResponse } from "@/lib/shelby/types";
import {
  canPresignKey,
  computeCountedStorageBytes,
  validateUploadKey,
  validateUserMetadata,
} from "@/lib/shelby/validation";

export const runtime = "nodejs";
export const maxDuration = 60;

function decodeHeaderKey(raw: string | null): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseMetadataHeader(
  raw: string | null,
): Record<string, string> | undefined {
  if (!raw) return undefined;
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    throw new ShelbyAppError({
      code: "INVALID_METADATA_HEADER",
      message: "X-Shelby-Metadata must be valid base64url-encoded JSON.",
      status: 400,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new ShelbyAppError({
      code: "INVALID_METADATA_HEADER",
      message: "X-Shelby-Metadata JSON could not be parsed.",
      status: 400,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ShelbyAppError({
      code: "INVALID_METADATA_HEADER",
      message: "X-Shelby-Metadata must decode to a string key-value object.",
      status: 400,
    });
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v !== "string") {
      throw new ShelbyAppError({
        code: "INVALID_METADATA_VALUE",
        message: `Metadata value for "${k}" must be a string.`,
        status: 400,
      });
    }
    out[k] = v;
  }
  return out;
}

/**
 * Single-part raw binary upload (PutObjectCommand) with real Content-MD5
 * verification and optional atomic Create-Only mode (If-None-Match: *).
 * - Vercel Serverless: <= 4 MiB (safety margin under 4.5 MB function payload cap)
 * - Self-Hosted Node.js: <= 10 MiB (larger files use /api/shelby/multipart/*)
 */
export async function POST(request: Request): Promise<Response> {
  const denied = await assertStudioAccess({ write: true });
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    ctx = await requireRequestShelbyContext();
    const capabilities = getRuntimeCapabilities(ctx.source);

    const rawKey = decodeHeaderKey(request.headers.get("x-shelby-key"));
    const keyCheck = validateUploadKey(rawKey);
    if (!keyCheck.ok) {
      throw new ShelbyAppError({
        code: keyCheck.code,
        message: keyCheck.error,
        status: 400,
      });
    }

    const metadataRaw = parseMetadataHeader(
      request.headers.get("x-shelby-metadata"),
    );
    const metaCheck = validateUserMetadata(metadataRaw);
    if (!metaCheck.ok) {
      throw new ShelbyAppError({
        code: metaCheck.code,
        message: metaCheck.error,
        status: 400,
      });
    }

    const declaredLengthRaw = request.headers.get("content-length");
    if (declaredLengthRaw) {
      const declaredLength = Number.parseInt(declaredLengthRaw, 10);
      if (
        Number.isFinite(declaredLength) &&
        declaredLength > capabilities.maxSingleUploadBytes
      ) {
        const limitMiB = Math.round(
          capabilities.maxSingleUploadBytes / (1024 * 1024),
        );
        throw new ShelbyAppError({
          code:
            capabilities.runtimeMode === "vercel"
              ? "VERCEL_PAYLOAD_LIMIT"
              : "USE_MULTIPART_UPLOAD",
          message:
            capabilities.runtimeMode === "vercel"
              ? `File exceeds Vercel's ${limitMiB} MiB safe upload cap (4.5 MB platform limit).`
              : `File exceeds the ${limitMiB} MiB single-part threshold. Use /api/shelby/multipart/* for files > ${limitMiB} MiB.`,
          status: 413,
          fix:
            capabilities.runtimeMode === "vercel"
              ? "Upload larger files via the pre-filled AWS CLI / rclone snippet, or self-host Shelby Studio on Node.js / Docker for multipart uploads up to 187.5 GiB."
              : "Use the multipart session endpoints (/api/shelby/multipart/create -> part -> complete).",
        });
      }
    }

    const buffer = Buffer.from(await request.arrayBuffer());
    if (buffer.byteLength > capabilities.maxSingleUploadBytes) {
      const limitMiB = Math.round(
        capabilities.maxSingleUploadBytes / (1024 * 1024),
      );
      throw new ShelbyAppError({
        code:
          capabilities.runtimeMode === "vercel"
            ? "VERCEL_PAYLOAD_LIMIT"
            : "USE_MULTIPART_UPLOAD",
        message: `Payload (${buffer.byteLength} bytes) exceeds the ${limitMiB} MiB single-part limit.`,
        status: 413,
      });
    }

    const md5Digest = createHash("md5").update(buffer).digest();
    const md5Base64 = md5Digest.toString("base64");
    const md5Hex = md5Digest.toString("hex");

    const clientMd5 = request.headers.get("x-shelby-content-md5")?.trim();
    if (clientMd5 && clientMd5 !== md5Base64) {
      throw new ShelbyAppError({
        code: "CLIENT_MD5_MISMATCH",
        message:
          "Computed server Content-MD5 did not match the client-supplied digest.",
        status: 400,
        fix: "Retry the upload; the request payload may have been truncated in transit.",
      });
    }

    const contentType =
      request.headers.get("x-shelby-content-type")?.trim() ||
      request.headers.get("content-type")?.trim() ||
      "application/octet-stream";

    const ifNoneMatchHeader = request.headers
      .get("x-shelby-if-none-match")
      ?.trim();
    const ifNoneMatch = ifNoneMatchHeader === "*" ? "*" : undefined;

    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(
      ctx,
      request.headers.get("x-shelby-bucket"),
    );

    const putRes = await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: keyCheck.key,
        Body: buffer,
        ContentLength: buffer.byteLength,
        ContentType: contentType,
        ContentMD5: md5Base64,
        Metadata:
          Object.keys(metaCheck.normalized).length > 0
            ? metaCheck.normalized
            : undefined,
        IfNoneMatch: ifNoneMatch,
      }),
    );

    let headRes = null;
    try {
      headRes = await withShelbyRetry(() =>
        s3.send(new HeadObjectCommand({ Bucket: bucket, Key: keyCheck.key })),
      );
    } catch {
      headRes = null;
    }

    const etag = headRes?.ETag ?? putRes.ETag ?? `"${md5Hex}"`;
    const etagInfo = analyzeEtag(etag);
    const size = headRes?.ContentLength ?? buffer.byteLength;

    const payload: UploadResponse = {
      bucket,
      key: keyCheck.key,
      size,
      countedSizeBytes: computeCountedStorageBytes(size, etagInfo?.partCount),
      contentType: headRes?.ContentType ?? contentType,
      etag,
      etagInfo,
      md5Hex,
      md5Base64,
      lastModified: headRes?.LastModified
        ? headRes.LastModified.toISOString()
        : new Date().toISOString(),
      metadata: headRes?.Metadata ?? metaCheck.normalized,
      canPresign: canPresignKey(keyCheck.key),
      requestId: headRes?.$metadata.requestId ?? putRes.$metadata.requestId,
    };

    return jsonNoStore(payload, { status: 201 });
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
