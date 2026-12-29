import { HeadObjectCommand } from "@aws-sdk/client-s3";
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
import { presignObjectUrl } from "@/lib/shelby/signing";
import { SHELBY_MAX_PRESIGN_SECONDS } from "@/lib/shelby/types";
import { validateExistingKey } from "@/lib/shelby/validation";

export const runtime = "nodejs";

const presignSchema = z
  .object({
    bucket: z.string().trim().min(1).optional(),
    key: z.string().min(1),
    method: z.enum(["GET", "HEAD"]).default("GET"),
    expiresIn: z
      .number()
      .int()
      .min(1)
      .max(SHELBY_MAX_PRESIGN_SECONDS)
      .default(3600),
    download: z.boolean().default(false),
    responseContentType: z.string().trim().min(1).max(200).optional(),
    responseContentLanguage: z.string().trim().min(1).max(64).optional(),
    responseContentEncoding: z.string().trim().min(1).max(64).optional(),
    verifyExists: z.boolean().default(false),
    // Explicitly reject unsupported Shelby presigned overrides if sent
    responseCacheControl: z.unknown().optional(),
    responseExpires: z.unknown().optional(),
  })
  .superRefine((val, ctx) => {
    if (
      val.responseCacheControl !== undefined ||
      val.responseExpires !== undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Shelby refuses response-cache-control and response-expires on presigned URLs (all presigned responses enforce Cache-Control: private, no-store).",
      });
    }
  });

export async function POST(request: Request): Promise<Response> {
  const denied = await assertStudioAccess();
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    const body: unknown = await request.json();
    const parsed = presignSchema.safeParse(body);
    if (!parsed.success) {
      throw new ShelbyAppError({
        code: "INVALID_PRESIGN_REQUEST",
        message:
          parsed.error.issues[0]?.message ?? "Invalid presign request.",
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

    if (parsed.data.verifyExists) {
      await withShelbyRetry(() =>
        s3.send(new HeadObjectCommand({ Bucket: bucket, Key: keyCheck.key })),
      );
    }

    const result = await presignObjectUrl(ctx, {
      bucket,
      key: keyCheck.key,
      method: parsed.data.method,
      expiresIn: parsed.data.expiresIn,
      download: parsed.data.download,
      responseContentType: parsed.data.responseContentType,
      responseContentLanguage: parsed.data.responseContentLanguage,
      responseContentEncoding: parsed.data.responseContentEncoding,
    });

    // Presigned URLs are bearer credentials: never log them and never cache them.
    return jsonNoStore(result);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
