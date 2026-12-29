import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import type { NextRequest } from "next/server";

import { assertStudioAccess } from "@/lib/shelby/auth";
import {
  getShelbyClient,
  requireRequestShelbyContext,
  resolveAllowedBucket,
  type RequestShelbyContext,
} from "@/lib/shelby/client";
import { getRuntimeMode } from "@/lib/shelby/env";
import {
  errorResponse,
  jsonNoStore,
  withShelbyRetry,
} from "@/lib/shelby/errors";
import {
  SHELBY_IMAGE_PROXY_MAX_BYTES,
  SHELBY_PREVIEW_MAX_BYTES,
  SHELBY_VERCEL_MAX_UPLOAD_BYTES,
  type PreviewResponse,
} from "@/lib/shelby/types";
import {
  isImageContentType,
  validateExistingKey,
} from "@/lib/shelby/validation";

export const runtime = "nodejs";

/**
 * Server-proxied object preview endpoint (avoids browser cross-origin fetch()
 * against Shelby S3, which does not support CORS configuration):
 * - mode=text (default): Range bytes=0-262143 (256 KiB cap) decoded as UTF-8
 * - mode=image: Capped same-origin image bytes for Media Studio HTML5 Canvas import
 */
export async function GET(request: NextRequest): Promise<Response> {
  const denied = await assertStudioAccess();
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    const params = request.nextUrl.searchParams;
    const rawKey = params.get("key") ?? "";
    const mode = params.get("mode") === "image" ? "image" : "text";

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
    const bucket = await resolveAllowedBucket(ctx, params.get("bucket"));

    const head = await withShelbyRetry(() =>
      s3.send(new HeadObjectCommand({ Bucket: bucket, Key: keyCheck.key })),
    );

    const contentLength = head.ContentLength ?? 0;
    const contentType = head.ContentType ?? "application/octet-stream";

    if (mode === "image") {
      if (!isImageContentType(contentType)) {
        return jsonNoStore(
          {
            error: {
              code: "UNSUPPORTED_IMAGE_TYPE",
              message: `Object Content-Type "${contentType}" is not a supported raster image (PNG, JPEG, WebP, GIF, AVIF).`,
              status: 415,
            },
          },
          { status: 415 },
        );
      }

      const maxImageBytes =
        getRuntimeMode() === "vercel"
          ? SHELBY_VERCEL_MAX_UPLOAD_BYTES
          : SHELBY_IMAGE_PROXY_MAX_BYTES;

      if (contentLength > maxImageBytes) {
        return jsonNoStore(
          {
            error: {
              code: "IMAGE_TOO_LARGE_FOR_CANVAS_PROXY",
              message: `Image is ${contentLength} bytes, exceeding the ${Math.round(maxImageBytes / (1024 * 1024))} MiB canvas proxy limit.`,
              status: 413,
            },
          },
          { status: 413 },
        );
      }

      const imgRes = await withShelbyRetry(() =>
        s3.send(new GetObjectCommand({ Bucket: bucket, Key: keyCheck.key })),
      );
      const bytes = imgRes.Body
        ? await imgRes.Body.transformToByteArray()
        : new Uint8Array(0);

      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(bytes.byteLength),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
      });
    }

    if (contentLength === 0) {
      const empty: PreviewResponse = {
        bucket,
        key: keyCheck.key,
        contentType,
        contentLength: 0,
        bytesRead: 0,
        truncated: false,
        text: "",
        requestId: head.$metadata.requestId,
      };
      return jsonNoStore(empty);
    }

    const endByte = Math.min(contentLength - 1, SHELBY_PREVIEW_MAX_BYTES - 1);
    const getRes = await withShelbyRetry(() =>
      s3.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: keyCheck.key,
          Range: `bytes=0-${endByte}`,
        }),
      ),
    );

    const bytes = getRes.Body
      ? await getRes.Body.transformToByteArray()
      : new Uint8Array(0);
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);

    const payload: PreviewResponse = {
      bucket,
      key: keyCheck.key,
      contentType,
      contentLength,
      bytesRead: bytes.byteLength,
      truncated: contentLength > bytes.byteLength,
      text,
      requestId: getRes.$metadata.requestId,
    };

    return jsonNoStore(payload);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
