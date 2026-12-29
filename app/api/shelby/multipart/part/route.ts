import { createHash } from "node:crypto";
import { UploadPartCommand } from "@aws-sdk/client-s3";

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
} from "@/lib/shelby/errors";
import {
  SHELBY_BROWSER_MAX_PART_BYTES,
  SHELBY_MAX_PARTS,
  type MultipartPartResponse,
} from "@/lib/shelby/types";
import { validateUploadKey } from "@/lib/shelby/validation";

export const runtime = "nodejs";
export const maxDuration = 300;

function decodeHeaderKey(raw: string | null): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Uploads one binary multipart chunk (10–64 MiB; last part may be smaller)
 * with explicit Content-Length and real Content-MD5 verification.
 */
export async function PUT(request: Request): Promise<Response> {
  const denied = await assertStudioAccess({ write: true });
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    ctx = await requireRequestShelbyContext();
    const capabilities = getRuntimeCapabilities(ctx.source);
    if (!capabilities.multipartSupported) {
      throw new ShelbyAppError({
        code: "MULTIPART_UNSUPPORTED_ON_VERCEL",
        message: "Multipart part uploads are unavailable on Vercel Serverless.",
        status: 400,
      });
    }

    const rawKey = decodeHeaderKey(request.headers.get("x-shelby-key"));
    const keyCheck = validateUploadKey(rawKey);
    if (!keyCheck.ok) {
      throw new ShelbyAppError({
        code: keyCheck.code,
        message: keyCheck.error,
        status: 400,
      });
    }

    const uploadId = request.headers.get("x-shelby-upload-id")?.trim();
    if (!uploadId) {
      throw new ShelbyAppError({
        code: "MISSING_UPLOAD_ID",
        message: "X-Shelby-Upload-Id header is required.",
        status: 400,
      });
    }

    const partNumberRaw = request.headers.get("x-shelby-part-number")?.trim();
    const partNumber = partNumberRaw ? Number.parseInt(partNumberRaw, 10) : NaN;
    if (
      !Number.isInteger(partNumber) ||
      partNumber < 1 ||
      partNumber > SHELBY_MAX_PARTS
    ) {
      throw new ShelbyAppError({
        code: "INVALID_PART_NUMBER",
        message: `X-Shelby-Part-Number must be an integer between 1 and ${SHELBY_MAX_PARTS}.`,
        status: 400,
      });
    }

    const declaredLengthRaw = request.headers.get("content-length");
    if (declaredLengthRaw) {
      const declared = Number.parseInt(declaredLengthRaw, 10);
      if (
        Number.isFinite(declared) &&
        declared > SHELBY_BROWSER_MAX_PART_BYTES
      ) {
        throw new ShelbyAppError({
          code: "PART_EXCEEDS_CAP",
          message: "Multipart part exceeds the 64 MiB browser chunk ceiling.",
          status: 413,
        });
      }
    }

    const buffer = Buffer.from(await request.arrayBuffer());
    if (buffer.byteLength === 0) {
      throw new ShelbyAppError({
        code: "EMPTY_PART",
        message: "Multipart part body must not be empty.",
        status: 400,
      });
    }
    if (buffer.byteLength > SHELBY_BROWSER_MAX_PART_BYTES) {
      throw new ShelbyAppError({
        code: "PART_EXCEEDS_CAP",
        message: `Multipart part (${buffer.byteLength} bytes) exceeds 64 MiB browser cap.`,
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
        message: `Part ${partNumber} Content-MD5 did not match client-supplied digest.`,
        status: 400,
      });
    }

    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(
      ctx,
      request.headers.get("x-shelby-bucket"),
    );

    const res = await s3.send(
      new UploadPartCommand({
        Bucket: bucket,
        Key: keyCheck.key,
        UploadId: uploadId,
        PartNumber: partNumber,
        Body: buffer,
        ContentLength: buffer.byteLength,
        ContentMD5: md5Base64,
      }),
    );

    const etag = res.ETag ?? `"${md5Hex}"`;
    const payload: MultipartPartResponse = {
      partNumber,
      etag,
      md5Hex,
      size: buffer.byteLength,
    };

    return jsonNoStore(payload);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
