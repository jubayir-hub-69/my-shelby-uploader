import {
  CreateMultipartUploadCommand,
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
import { getRuntimeCapabilities } from "@/lib/shelby/env";
import {
  errorResponse,
  jsonNoStore,
  mapShelbyError,
  ShelbyAppError,
} from "@/lib/shelby/errors";
import type { MultipartCreateResponse } from "@/lib/shelby/types";
import {
  computeBrowserMultipartPlan,
  validateUploadKey,
  validateUserMetadata,
} from "@/lib/shelby/validation";

export const runtime = "nodejs";
export const maxDuration = 60;

const createMultipartSchema = z.object({
  bucket: z.string().trim().min(1).optional(),
  key: z.string().min(1),
  contentType: z.string().trim().min(1).optional(),
  totalSize: z.number().int().positive(),
  metadata: z.record(z.string(), z.string()).optional(),
  ifNoneMatch: z.boolean().optional(),
});

export async function POST(request: Request): Promise<Response> {
  const denied = await assertStudioAccess({ write: true });
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    ctx = await requireRequestShelbyContext();
    const capabilities = getRuntimeCapabilities(ctx.source);
    if (!capabilities.multipartSupported) {
      throw new ShelbyAppError({
        code: "MULTIPART_UNSUPPORTED_ON_VERCEL",
        message:
          "Browser multipart uploads are disabled on Vercel Serverless because Vercel caps request payloads at 4.5 MB while Shelby requires parts >= 5 MiB (>= 10 MiB recommended).",
        status: 400,
        fix: "Use the pre-filled AWS CLI / rclone command for files > 4 MiB, or self-host Shelby Studio on Node.js / Docker.",
      });
    }

    const body: unknown = await request.json();
    const parsed = createMultipartSchema.safeParse(body);
    if (!parsed.success) {
      throw new ShelbyAppError({
        code: "INVALID_REQUEST",
        message:
          parsed.error.issues[0]?.message ?? "Invalid multipart create payload.",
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

    const metaCheck = validateUserMetadata(parsed.data.metadata);
    if (!metaCheck.ok) {
      throw new ShelbyAppError({
        code: metaCheck.code,
        message: metaCheck.error,
        status: 400,
      });
    }

    const plan = computeBrowserMultipartPlan(parsed.data.totalSize);
    if (!plan.ok) {
      throw new ShelbyAppError({
        code: plan.code,
        message: plan.error,
        status: 400,
      });
    }

    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(ctx, parsed.data.bucket);

    let createOnlyPrecheckPassed = false;
    let createOnlyNote: string | undefined;

    if (parsed.data.ifNoneMatch) {
      try {
        await s3.send(
          new HeadObjectCommand({ Bucket: bucket, Key: keyCheck.key }),
        );
        throw new ShelbyAppError({
          code: "OBJECT_ALREADY_EXISTS",
          message: `Object "${keyCheck.key}" already exists (Create-Only pre-check blocked multipart upload).`,
          status: 412,
          fix: "Upload to a new versioned key or disable Create-Only mode.",
        });
      } catch (err) {
        if (err instanceof ShelbyAppError && err.status === 412) {
          throw err;
        }
        const mapped = mapShelbyError(err, ctx.credentials);
        if (mapped.status !== 404) {
          throw mapped;
        }
        createOnlyPrecheckPassed = true;
        createOnlyNote =
          "Create-Only pre-check confirmed key did not exist at upload start (note: atomic If-None-Match: * is documented on single-part PutObject; a narrow race window exists if another writer targets the same key concurrently during multipart transfer).";
      }
    }

    const res = await s3.send(
      new CreateMultipartUploadCommand({
        Bucket: bucket,
        Key: keyCheck.key,
        ContentType: parsed.data.contentType ?? "application/octet-stream",
        Metadata:
          Object.keys(metaCheck.normalized).length > 0
            ? metaCheck.normalized
            : undefined,
      }),
    );

    if (!res.UploadId) {
      throw new ShelbyAppError({
        code: "MULTIPART_INIT_FAILED",
        message: "Shelby did not return an UploadId for CreateMultipartUpload.",
        status: 502,
        requestId: res.$metadata.requestId,
      });
    }

    const payload: MultipartCreateResponse = {
      bucket,
      key: keyCheck.key,
      uploadId: res.UploadId,
      partSize: plan.partSize,
      totalParts: plan.totalParts,
      totalSize: parsed.data.totalSize,
      createOnlyPrecheckPassed,
      ...(createOnlyNote ? { createOnlyNote } : {}),
    };

    return jsonNoStore(payload, { status: 201 });
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
