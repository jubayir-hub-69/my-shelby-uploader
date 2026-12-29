import { createHash, randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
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
  mapShelbyError,
  withShelbyRetry,
} from "@/lib/shelby/errors";
import { stripEtagQuotes } from "@/lib/shelby/etags";
import { presignObjectUrl } from "@/lib/shelby/signing";
import type { ProbeReport, ProbeStep } from "@/lib/shelby/types";

export const runtime = "nodejs";
export const maxDuration = 60;

const probeBodySchema = z
  .object({
    bucket: z.string().trim().min(1).optional(),
  })
  .optional();

const PROBE_BYTES = 4096; // 4 KiB deterministic payload

export async function POST(request: Request): Promise<Response> {
  const denied = await assertStudioAccess({ write: true });
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    let rawBody: unknown = undefined;
    try {
      const text = await request.text();
      if (text.trim().length > 0) {
        rawBody = JSON.parse(text);
      }
    } catch {
      rawBody = undefined;
    }

    const parsed = probeBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "INVALID_REQUEST",
            message: "Invalid probe request payload.",
            status: 400,
          },
        },
        { status: 400 },
      );
    }

    ctx = await requireRequestShelbyContext();
    const { s3 } = getShelbyClient(ctx);
    const bucket = await resolveAllowedBucket(ctx, parsed.data?.bucket);
    const probeKey = `_shelby_studio_probe/${randomUUID()}.bin`;
    const payload = randomBytes(PROBE_BYTES);
    const md5Digest = createHash("md5").update(payload).digest();
    const md5Hex = md5Digest.toString("hex");
    const md5Base64 = md5Digest.toString("base64");

    const ranAt = new Date().toISOString();
    const steps: ProbeStep[] = [];
    const totalStart = performance.now();
    let putSucceeded = false;
    let cleanedUp = false;
    let cleanupError: string | undefined;

    try {
      // 1. Durable Clay-coded PutObject with Content-MD5 & If-None-Match: *
      {
        const t0 = performance.now();
        const putRes = await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: probeKey,
            Body: payload,
            ContentLength: payload.byteLength,
            ContentType: "application/octet-stream",
            ContentMD5: md5Base64,
            IfNoneMatch: "*",
            Metadata: {
              source: "shelby-studio-probe",
            },
          }),
        );
        const latencyMs = Math.round(performance.now() - t0);
        putSucceeded = true;
        steps.push({
          id: "put",
          label: "Durable PutObject (Content-MD5 + Clay Commit)",
          status: "pass",
          latencyMs,
          httpStatus: putRes.$metadata.httpStatusCode ?? 200,
          requestId: putRes.$metadata.requestId,
          detail: `Committed ${PROBE_BYTES} B with ETag ${putRes.ETag ?? "n/a"}.`,
        });
      }

      // 2. Immediate HeadObject (read-after-write consistency & ETag === MD5)
      {
        const t0 = performance.now();
        const headRes = await withShelbyRetry(() =>
          s3.send(new HeadObjectCommand({ Bucket: bucket, Key: probeKey })),
        );
        const latencyMs = Math.round(performance.now() - t0);
        const remoteEtag = headRes.ETag
          ? stripEtagQuotes(headRes.ETag).toLowerCase()
          : "";
        const etagMatches = remoteEtag === md5Hex;
        steps.push({
          id: "head",
          label: "Immediate Read-After-Write HeadObject & MD5 Match",
          status: etagMatches ? "pass" : "warn",
          latencyMs,
          httpStatus: headRes.$metadata.httpStatusCode ?? 200,
          requestId: headRes.$metadata.requestId,
          detail: etagMatches
            ? `Immediate HEAD succeeded; ETag matches local MD5 (${md5Hex.slice(0, 12)}…).`
            : `HEAD succeeded, but ETag (${remoteEtag || "missing"}) differed from MD5 (${md5Hex}).`,
        });
      }

      // 3. HTTP 206 Range Read (first 1,024 bytes)
      {
        const t0 = performance.now();
        const getRes = await withShelbyRetry(() =>
          s3.send(
            new GetObjectCommand({
              Bucket: bucket,
              Key: probeKey,
              Range: "bytes=0-1023",
            }),
          ),
        );
        const slice = getRes.Body
          ? Buffer.from(await getRes.Body.transformToByteArray())
          : Buffer.alloc(0);
        const latencyMs = Math.round(performance.now() - t0);
        const exactMatch =
          slice.byteLength === 1024 &&
          slice.equals(payload.subarray(0, 1024));
        steps.push({
          id: "rangeGet",
          label: "HTTP 206 Range Read (bytes=0-1023)",
          status: exactMatch ? "pass" : "fail",
          latencyMs,
          httpStatus: getRes.$metadata.httpStatusCode ?? 206,
          requestId: getRes.$metadata.requestId,
          detail: exactMatch
            ? "Verified exact 1,024-byte slice round-trip integrity."
            : `Expected 1,024 matching bytes, received ${slice.byteLength}.`,
        });
      }

      // 4. Presigned HEAD check (no credentials, verifies WHEN_REQUIRED + region default)
      {
        const signed = await presignObjectUrl(ctx, {
          bucket,
          key: probeKey,
          method: "HEAD",
          expiresIn: 60,
        });
        const t0 = performance.now();
        const headHttp = await fetch(signed.url, {
          method: "HEAD",
          cache: "no-store",
        });
        const latencyMs = Math.round(performance.now() - t0);
        steps.push({
          id: "presignedHead",
          label: "Presigned HEAD URL (Unauthenticated)",
          status: headHttp.ok ? "pass" : "fail",
          latencyMs,
          httpStatus: headHttp.status,
          requestId: headHttp.headers.get("x-amz-request-id") ?? undefined,
          detail: headHttp.ok
            ? `Presigned HEAD returned HTTP ${headHttp.status} (Cache-Control: ${headHttp.headers.get("cache-control") ?? "n/a"}).`
            : `Presigned HEAD failed with HTTP ${headHttp.status}.`,
        });
      }

      // 5. Listing visibility observation (honestly shows Shelby's few-second listing lag)
      {
        const t0 = performance.now();
        let listed = false;
        let lastReqId: string | undefined;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (attempt > 0) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }
          const listRes = await s3.send(
            new ListObjectsV2Command({
              Bucket: bucket,
              Prefix: probeKey,
              MaxKeys: 1,
            }),
          );
          lastReqId = listRes.$metadata.requestId;
          if ((listRes.Contents ?? []).some((item) => item.Key === probeKey)) {
            listed = true;
            break;
          }
        }
        const latencyMs = Math.round(performance.now() - t0);
        steps.push({
          id: "listingLag",
          label: "Listing Index Visibility (ListObjectsV2)",
          status: listed ? "pass" : "warn",
          latencyMs,
          httpStatus: 200,
          requestId: lastReqId,
          detail: listed
            ? "Object appeared in ListObjectsV2."
            : "Not yet indexed within ~1.5s — expected Shelby listing lag (GET/HEAD were immediate).",
        });
      }
    } finally {
      if (putSucceeded) {
        try {
          const t0 = performance.now();
          const delRes = await s3.send(
            new DeleteObjectCommand({ Bucket: bucket, Key: probeKey }),
          );
          const latencyMs = Math.round(performance.now() - t0);
          cleanedUp = true;
          steps.push({
            id: "delete",
            label: "Cleanup DeleteObjectCommand",
            status: "pass",
            latencyMs,
            httpStatus: delRes.$metadata.httpStatusCode ?? 204,
            requestId: delRes.$metadata.requestId,
            detail: "Temporary probe object deleted cleanly.",
          });
        } catch (cleanupErr) {
          const mapped = mapShelbyError(cleanupErr, ctx.credentials);
          cleanedUp = false;
          cleanupError = mapped.message;
          steps.push({
            id: "delete",
            label: "Cleanup DeleteObjectCommand",
            status: "fail",
            latencyMs: 0,
            httpStatus: mapped.status,
            detail: `Failed to delete probe object ${probeKey}: ${mapped.message}`,
          });
        }
      }
    }

    const totalMs = Math.round(performance.now() - totalStart);
    const ok = steps.every((s) => s.status !== "fail") && cleanedUp;

    const report: ProbeReport = {
      ok,
      ranAt,
      bucket,
      probeKey,
      payloadBytes: PROBE_BYTES,
      cleanedUp,
      ...(cleanupError ? { cleanupError } : {}),
      steps,
      totalMs,
      note: "All measurements are real Shelby S3 Gateway timings. The 4 KiB probe object was deleted immediately; on the Free plan, hourly storage snapshots clear deleted objects on the next cycle.",
    };

    return jsonNoStore(report);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
