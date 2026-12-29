import { HeadBucketCommand, ListBucketsCommand } from "@aws-sdk/client-s3";
import { z } from "zod";

import { createShelbyS3Client } from "@/lib/shelby/client";
import type { ShelbyCredentials } from "@/lib/shelby/env";
import {
  errorResponse,
  jsonNoStore,
  ShelbyAppError,
} from "@/lib/shelby/errors";
import {
  clearByokSessionCookieHeader,
  createByokSessionCookieHeader,
  getEnvFallbackSessionStatus,
  getSessionStatus,
  validateShelbyEndpointUrl,
} from "@/lib/shelby/session";
import type {
  SessionKeyScope,
  SessionStatusResponse,
} from "@/lib/shelby/types";
import { isValidBucketName } from "@/lib/shelby/validation";

export const runtime = "nodejs";

const connectSessionSchema = z
  .object({
    accessKeyId: z
      .string()
      .trim()
      .min(1, "Access Key ID is required")
      .refine((v) => !/\s/.test(v), "Access Key ID must not contain whitespace")
      .refine(
        (v) => v.startsWith("SHLB"),
        "Shelby Access Key IDs start with 'SHLB'. Copy the Access Key ID (not the secret) from console.shelby.xyz.",
      ),
    secretAccessKey: z
      .string()
      .trim()
      .min(1, "Secret Access Key is required")
      .refine(
        (v) => !/\s/.test(v),
        "Secret Access Key must not contain whitespace",
      ),
    bucket: z
      .string()
      .trim()
      .min(1, "Bucket name is required")
      .refine(
        (v) => isValidBucketName(v),
        "Enter a valid Shelby bucket name (letters, digits, '.', '-', '_').",
      ),
    endpoint: z.string().trim().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.accessKeyId === val.secretAccessKey) {
      ctx.addIssue({
        code: "custom",
        path: ["secretAccessKey"],
        message:
          "Access Key ID and Secret Access Key must be two distinct values from console.shelby.xyz.",
      });
    }
  });

export async function GET(): Promise<Response> {
  try {
    const status = await getSessionStatus();
    return jsonNoStore(status);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request): Promise<Response> {
  let candidateCreds: ShelbyCredentials | null = null;
  try {
    const body: unknown = await request.json();
    const parsed = connectSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new ShelbyAppError({
        code: "INVALID_SESSION_CREDENTIALS",
        message:
          parsed.error.issues[0]?.message ??
          "Invalid Shelby credentials payload.",
        status: 400,
      });
    }

    const endpointCheck = validateShelbyEndpointUrl(parsed.data.endpoint);
    if (!endpointCheck.ok) {
      throw new ShelbyAppError({
        code: "INVALID_ENDPOINT",
        message: endpointCheck.error,
        status: 400,
      });
    }

    candidateCreds = {
      accessKeyId: parsed.data.accessKeyId,
      secretAccessKey: parsed.data.secretAccessKey,
      bucket: parsed.data.bucket,
      endpoint: endpointCheck.endpoint,
    };

    // Ephemeral client — verifies live against Shelby BEFORE setting any cookie or caching.
    const probeClient = createShelbyS3Client(candidateCreds);

    const listRes = await probeClient.send(new ListBucketsCommand({}));
    const reachableNames = (listRes.Buckets ?? [])
      .map((b) => b.Name)
      .filter((name): name is string => Boolean(name));

    const keyScope: SessionKeyScope =
      reachableNames.length > 1
        ? "whole-project"
        : reachableNames.length === 1
          ? "single-bucket"
          : "unknown";

    if (
      reachableNames.length > 0 &&
      !reachableNames.includes(candidateCreds.bucket)
    ) {
      throw new ShelbyAppError({
        code: "BUCKET_NOT_IN_SCOPE",
        message: `Bucket "${candidateCreds.bucket}" is not reachable by this access key.`,
        status: 403,
        fix: `Double-check the bucket name in console.shelby.xyz (this key currently reaches ${reachableNames.length} bucket${reachableNames.length === 1 ? "" : "s"}).`,
      });
    }

    await probeClient.send(
      new HeadBucketCommand({ Bucket: candidateCreds.bucket }),
    );

    const cookieHeader = createByokSessionCookieHeader({
      accessKeyId: candidateCreds.accessKeyId,
      secretAccessKey: candidateCreds.secretAccessKey,
      bucket: candidateCreds.bucket,
      endpoint: candidateCreds.endpoint,
      connectedAt: new Date().toISOString(),
      keyScope,
    });

    const response: SessionStatusResponse = {
      connected: true,
      source: "byok",
      bucket: candidateCreds.bucket,
      endpoint: candidateCreds.endpoint,
      keyScope,
      canDisconnect: true,
    };

    return jsonNoStore(response, {
      status: 200,
      headers: { "Set-Cookie": cookieHeader },
    });
  } catch (err) {
    return errorResponse(err, candidateCreds);
  }
}

export async function DELETE(): Promise<Response> {
  try {
    const clearCookie = clearByokSessionCookieHeader();
    const fallbackStatus = getEnvFallbackSessionStatus();
    return jsonNoStore(fallbackStatus, {
      status: 200,
      headers: { "Set-Cookie": clearCookie },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
