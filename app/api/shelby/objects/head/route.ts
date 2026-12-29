import { HeadObjectCommand } from "@aws-sdk/client-s3";
import type { NextRequest } from "next/server";

import { assertStudioAccess } from "@/lib/shelby/auth";
import {
  getShelbyClient,
  requireRequestShelbyContext,
  resolveAllowedBucket,
  type RequestShelbyContext,
} from "@/lib/shelby/client";
import {
  errorResponse,
  jsonNoStore,
  withShelbyRetry,
} from "@/lib/shelby/errors";
import { analyzeEtag } from "@/lib/shelby/etags";
import type { HeadObjectResponse } from "@/lib/shelby/types";
import {
  canPresignKey,
  computeCountedStorageBytes,
  validateExistingKey,
} from "@/lib/shelby/validation";

export const runtime = "nodejs";

export async function GET(request: NextRequest): Promise<Response> {
  const denied = await assertStudioAccess();
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    const rawKey = request.nextUrl.searchParams.get("key") ?? "";
    const keyCheck = validateExistingKey(rawKey);
    if (!keyCheck.ok) {
      return jsonNoStore(
        {
          error: {
            code: keyCheck.code,
            message: keyCheck.error,
            status: 400,
          },
        },
        { status: 400 },
      );
    }

    ctx = await requireRequestShelbyContext();
    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(
      ctx,
      request.nextUrl.searchParams.get("bucket"),
    );

    const res = await withShelbyRetry(() =>
      s3.send(new HeadObjectCommand({ Bucket: bucket, Key: keyCheck.key })),
    );

    const contentLength = res.ContentLength ?? 0;
    const etagInfo = analyzeEtag(res.ETag);
    const countedSizeBytes = computeCountedStorageBytes(
      contentLength,
      etagInfo?.partCount,
    );

    const payload: HeadObjectResponse = {
      bucket,
      key: keyCheck.key,
      contentLength,
      countedSizeBytes,
      contentType: res.ContentType ?? "application/octet-stream",
      lastModified: res.LastModified ? res.LastModified.toISOString() : null,
      etag: res.ETag ?? null,
      etagInfo,
      metadata: res.Metadata ?? {},
      cacheControl: res.CacheControl ?? null,
      contentDisposition: res.ContentDisposition ?? null,
      contentEncoding: res.ContentEncoding ?? null,
      contentLanguage: res.ContentLanguage ?? null,
      serverSideEncryption: res.ServerSideEncryption ?? "AES256 (SSE-S3)",
      encryptionNote:
        "Always-on Shelby-managed encryption at rest (SSE-S3); SSE-C and SSE-KMS are not accepted.",
      erasureCodingNote:
        "Clay codes: 10 data + 6 parity chunks across storage nodes (1.6× overhead, survives up to 6 simultaneous node losses).",
      canPresign: canPresignKey(keyCheck.key),
      requestId: res.$metadata.requestId,
    };

    return jsonNoStore(payload);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
