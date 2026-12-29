import {
  CompleteMultipartUploadCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { z } from "zod";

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
  ShelbyAppError,
  withShelbyRetry,
} from "@/lib/shelby/errors";
import { analyzeEtag } from "@/lib/shelby/etags";
import {
  SHELBY_MAX_PARTS,
  type MultipartCompleteResponse,
} from "@/lib/shelby/types";
import {
  canPresignKey,
  computeCountedStorageBytes,
  validateUploadKey,
} from "@/lib/shelby/validation";

export const runtime = "nodejs";
export const maxDuration = 120;

const completeMultipartSchema = z.object({
  bucket: z.string().trim().min(1).optional(),
  key: z.string().min(1),
  uploadId: z.string().trim().min(1),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(SHELBY_MAX_PARTS),
        etag: z.string().trim().min(1),
      }),
    )
    .min(1)
    .max(SHELBY_MAX_PARTS),
});

export async function POST(request: Request): Promise<Response> {
  const denied = await assertStudioAccess({ write: true });
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    const body: unknown = await request.json();
    const parsed = completeMultipartSchema.safeParse(body);
    if (!parsed.success) {
      throw new ShelbyAppError({
        code: "INVALID_REQUEST",
        message:
          parsed.error.issues[0]?.message ??
          "Invalid multipart completion payload.",
        status: 400,
      });
    }

    const keyCheck = validateUploadKey(parsed.data.key);
    if (!keyCheck.ok) {
      throw new ShelbyAppError({
        code: keyCheck.code,
        message: keyCheck.error,
        status: 400,
      });
    }

    const sortedParts = [...parsed.data.parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => ({
        PartNumber: p.partNumber,
        ETag: p.etag,
      }));

    ctx = await requireRequestShelbyContext();
    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(ctx, parsed.data.bucket);

    // Note: Shelby's CompleteMultipartUpload returns an internal Location value.
    // We intentionally ignore res.Location and address the object by bucket + key.
    const completeRes = await s3.send(
      new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: keyCheck.key,
        UploadId: parsed.data.uploadId,
        MultipartUpload: {
          Parts: sortedParts,
        },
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

    const etag = headRes?.ETag ?? completeRes.ETag ?? null;
    const etagInfo = analyzeEtag(etag);
    const size = headRes?.ContentLength ?? 0;

    const payload: MultipartCompleteResponse = {
      bucket,
      key: keyCheck.key,
      size,
      countedSizeBytes: computeCountedStorageBytes(size, sortedParts.length),
      contentType: headRes?.ContentType ?? "application/octet-stream",
      etag,
      etagInfo,
      partCount: sortedParts.length,
      lastModified: headRes?.LastModified
        ? headRes.LastModified.toISOString()
        : new Date().toISOString(),
      metadata: headRes?.Metadata ?? {},
      canPresign: canPresignKey(keyCheck.key),
      requestId: headRes?.$metadata.requestId ?? completeRes.$metadata.requestId,
    };

    return jsonNoStore(payload);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
