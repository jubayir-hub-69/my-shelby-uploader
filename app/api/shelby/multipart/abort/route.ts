import { AbortMultipartUploadCommand } from "@aws-sdk/client-s3";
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
} from "@/lib/shelby/errors";
import type { MultipartAbortResponse } from "@/lib/shelby/types";
import { validateExistingKey } from "@/lib/shelby/validation";

export const runtime = "nodejs";

const abortMultipartSchema = z.object({
  bucket: z.string().trim().min(1).optional(),
  key: z.string().min(1),
  uploadId: z.string().trim().min(1),
});

/**
 * Aborts an in-progress multipart upload immediately.
 * Parses raw text JSON so navigator.sendBeacon() works cleanly on tab unload.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = await assertStudioAccess({ write: true });
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    const text = await request.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ShelbyAppError({
        code: "INVALID_JSON",
        message: "Abort payload must be valid JSON.",
        status: 400,
      });
    }

    const parsed = abortMultipartSchema.safeParse(body);
    if (!parsed.success) {
      throw new ShelbyAppError({
        code: "INVALID_REQUEST",
        message:
          parsed.error.issues[0]?.message ?? "Invalid multipart abort payload.",
        status: 400,
      });
    }

    const keyCheck = validateExistingKey(parsed.data.key);
    if (!keyCheck.ok) {
      throw new ShelbyAppError({
        code: keyCheck.code,
        message: keyCheck.error,
        status: 400,
      });
    }

    ctx = await requireRequestShelbyContext();
    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(ctx, parsed.data.bucket);

    await s3.send(
      new AbortMultipartUploadCommand({
        Bucket: bucket,
        Key: keyCheck.key,
        UploadId: parsed.data.uploadId,
      }),
    );

    const payload: MultipartAbortResponse = {
      aborted: true,
      bucket,
      key: keyCheck.key,
      uploadId: parsed.data.uploadId,
    };

    return jsonNoStore(payload);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
