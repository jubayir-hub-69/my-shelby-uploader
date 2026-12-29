import { z } from "zod";

import { assertStudioAccess } from "@/lib/shelby/auth";
import {
  requireRequestShelbyContext,
  resolveAllowedBucket,
  type RequestShelbyContext,
} from "@/lib/shelby/client";
import {
  errorResponse,
  jsonNoStore,
  ShelbyAppError,
} from "@/lib/shelby/errors";
import { getSignedFolderUrl } from "@/lib/shelby/signing";
import { SHELBY_MAX_PRESIGN_SECONDS } from "@/lib/shelby/types";

export const runtime = "nodejs";

const folderShareSchema = z.object({
  bucket: z.string().trim().min(1).optional(),
  prefix: z.string().trim().min(1, "Folder prefix must not be empty"),
  expiresIn: z
    .number()
    .int()
    .min(1)
    .max(SHELBY_MAX_PRESIGN_SECONDS)
    .default(600),
});

export async function POST(request: Request): Promise<Response> {
  const denied = await assertStudioAccess();
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    const body: unknown = await request.json();
    const parsed = folderShareSchema.safeParse(body);
    if (!parsed.success) {
      throw new ShelbyAppError({
        code: "INVALID_FOLDER_SHARE_REQUEST",
        message:
          parsed.error.issues[0]?.message ?? "Invalid folder share request.",
        status: 400,
      });
    }

    ctx = await requireRequestShelbyContext();
    const bucket = await resolveAllowedBucket(ctx, parsed.data.bucket);

    const result = await getSignedFolderUrl(
      ctx,
      { Bucket: bucket, Prefix: parsed.data.prefix },
      { expiresIn: parsed.data.expiresIn },
    );

    // Folder share URLs are bearer credentials: never log or cache them.
    return jsonNoStore(result);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
