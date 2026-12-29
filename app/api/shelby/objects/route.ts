import {
  DeleteObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import type { NextRequest } from "next/server";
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
  mapShelbyError,
  withShelbyRetry,
} from "@/lib/shelby/errors";
import { analyzeEtag } from "@/lib/shelby/etags";
import type {
  DeleteFailureItem,
  DeleteObjectsResponse,
  ListObjectsResponse,
  ShelbyObjectItem,
} from "@/lib/shelby/types";
import {
  canPresignKey,
  clampMaxKeys,
  computeCountedStorageBytes,
  validateExistingKey,
} from "@/lib/shelby/validation";

export const runtime = "nodejs";

export async function GET(request: NextRequest): Promise<Response> {
  const denied = await assertStudioAccess();
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    const params = request.nextUrl.searchParams;
    const requestedBucket = params.get("bucket");
    const prefix = (params.get("prefix") ?? "").replace(/^\/+/, "");
    const delimiter = params.has("delimiter")
      ? (params.get("delimiter") ?? "")
      : "/";
    const continuationToken = params.get("continuationToken") || undefined;
    const rawMaxKeys = params.get("maxKeys");
    const maxKeys = clampMaxKeys(
      rawMaxKeys ? Number.parseInt(rawMaxKeys, 10) : 200,
      200,
    );

    ctx = await requireRequestShelbyContext();
    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(ctx, requestedBucket);

    const res = await withShelbyRetry(() =>
      s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix || undefined,
          Delimiter: delimiter || undefined,
          ContinuationToken: continuationToken,
          MaxKeys: maxKeys,
        }),
      ),
    );

    const folders = (res.CommonPrefixes ?? [])
      .map((cp) => cp.Prefix)
      .filter((p): p is string => Boolean(p))
      .sort((a, b) => a.localeCompare(b));

    let pageActualBytes = 0;
    let pageEstimatedCountedBytes = 0;

    const objects: ShelbyObjectItem[] = (res.Contents ?? [])
      .filter((item): item is typeof item & { Key: string } => Boolean(item.Key))
      .filter(
        (item) => !(prefix && item.Key === prefix && (item.Size ?? 0) === 0),
      )
      .map((item) => {
        const size = item.Size ?? 0;
        const etagInfo = analyzeEtag(item.ETag);
        const countedSizeBytes = computeCountedStorageBytes(
          size,
          etagInfo?.partCount,
        );
        pageActualBytes += size;
        pageEstimatedCountedBytes += countedSizeBytes;

        const trimmedName =
          prefix && item.Key.startsWith(prefix)
            ? item.Key.slice(prefix.length)
            : item.Key;

        return {
          key: item.Key,
          name: trimmedName || item.Key,
          size,
          countedSizeBytes,
          lastModified: item.LastModified
            ? item.LastModified.toISOString()
            : null,
          etag: item.ETag ?? null,
          etagInfo,
          isMultipart: etagInfo?.format === "multipart",
          partCount: etagInfo?.partCount ?? null,
          isLegacyEtag: etagInfo?.format === "legacy-non-md5",
          canPresign: canPresignKey(item.Key),
          storageClass: item.StorageClass ?? "STANDARD",
        };
      });

    const payload: ListObjectsResponse = {
      bucket,
      prefix,
      delimiter,
      folders,
      objects,
      nextContinuationToken: res.NextContinuationToken ?? null,
      isTruncated: Boolean(res.IsTruncated),
      keyCount: objects.length + folders.length,
      pageActualBytes,
      pageEstimatedCountedBytes,
      requestId: res.$metadata.requestId,
    };

    return jsonNoStore(payload);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}

const deleteBodySchema = z
  .object({
    bucket: z.string().trim().min(1).optional(),
    key: z.string().min(1).optional(),
    keys: z.array(z.string().min(1)).min(1).max(50).optional(),
    ifMatch: z.string().trim().min(1).optional(),
  })
  .refine((data) => Boolean(data.key) || Boolean(data.keys?.length), {
    message: "Provide either 'key' or a non-empty 'keys' array (max 50).",
  });

const DELETE_CONCURRENCY = 4;

/**
 * Deletes keys ONE AT A TIME via DeleteObjectCommand.
 * NEVER uses DeleteObjectsCommand (returns plain-text 404 in AWS SDK JS v3 on Shelby).
 */
export async function DELETE(request: Request): Promise<Response> {
  const denied = await assertStudioAccess({ write: true });
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    const body: unknown = await request.json();
    const parsed = deleteBodySchema.safeParse(body);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "INVALID_REQUEST",
            message:
              parsed.error.issues[0]?.message ??
              "Provide 'key' or 'keys' (1..50).",
            status: 400,
          },
        },
        { status: 400 },
      );
    }

    const rawKeys =
      parsed.data.keys ?? (parsed.data.key ? [parsed.data.key] : []);
    const uniqueKeys = Array.from(new Set(rawKeys));
    const validatedKeys: string[] = [];
    const failed: DeleteFailureItem[] = [];

    for (const rawKey of uniqueKeys) {
      const check = validateExistingKey(rawKey);
      if (check.ok) {
        validatedKeys.push(check.key);
      } else {
        failed.push({
          key: rawKey,
          code: check.code,
          message: check.error,
          status: 400,
        });
      }
    }

    ctx = await requireRequestShelbyContext();
    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(ctx, parsed.data.bucket);
    const deleted: string[] = [];
    const useIfMatch =
      validatedKeys.length === 1 ? parsed.data.ifMatch : undefined;

    for (let i = 0; i < validatedKeys.length; i += DELETE_CONCURRENCY) {
      const batch = validatedKeys.slice(i, i + DELETE_CONCURRENCY);
      await Promise.all(
        batch.map(async (key) => {
          try {
            await s3.send(
              new DeleteObjectCommand({
                Bucket: bucket,
                Key: key,
                IfMatch: useIfMatch,
              }),
            );
            deleted.push(key);
          } catch (err) {
            const mapped = mapShelbyError(err, ctx?.credentials);
            failed.push({
              key,
              code: mapped.code,
              message: mapped.message,
              status: mapped.status,
            });
          }
        }),
      );
    }

    const response: DeleteObjectsResponse = {
      bucket,
      deleted,
      failed,
    };

    const status =
      deleted.length === 0 && failed.length > 0 ? failed[0].status : 200;
    return jsonNoStore(response, { status });
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
