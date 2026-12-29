import { performance } from "node:perf_hooks";
import {
  HeadBucketCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";

import { assertStudioAccess } from "@/lib/shelby/auth";
import { getShelbyClient } from "@/lib/shelby/client";
import {
  getRuntimeCapabilities,
  getShelbyEnvDiagnostics,
} from "@/lib/shelby/env";
import { jsonNoStore, mapShelbyError } from "@/lib/shelby/errors";
import { presignObjectUrl } from "@/lib/shelby/signing";
import type {
  DoctorCheckItem,
  DoctorReport,
  KeyScope,
} from "@/lib/shelby/types";
import { canPresignKey } from "@/lib/shelby/validation";

export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  const denied = await assertStudioAccess();
  if (denied) return denied;

  const checkedAt = new Date().toISOString();
  const envDiag = getShelbyEnvDiagnostics();
  const capabilities = getRuntimeCapabilities();
  const checks: DoctorCheckItem[] = [];

  // 1. Environment variables check (strictly boolean diagnostics, never echoes secrets)
  if (envDiag.configured) {
    checks.push({
      id: "env",
      label: "Server Environment Variables",
      status: envDiag.accessKeyStartsWithSHLB ? "pass" : "warn",
      summary: envDiag.accessKeyStartsWithSHLB
        ? "All required SHELBY_* credentials and bucket are configured server-side."
        : "Credentials are set, but SHELBY_ACCESS_KEY_ID does not start with 'SHLB'.",
      fix: envDiag.accessKeyStartsWithSHLB
        ? undefined
        : "Verify you copied the Access Key ID (starts with SHLB…) from console.shelby.xyz.",
      details: {
        endpoint: envDiag.endpoint,
        accessKeyStartsWithSHLB: envDiag.accessKeyStartsWithSHLB,
        secretDiffersFromAccessKey: envDiag.secretDiffersFromAccessKey,
        bucketConfigured: envDiag.bucketPresent,
      },
    });
  } else {
    const problems: string[] = [];
    if (!envDiag.accessKeyPresent || !envDiag.accessKeyNonPlaceholder) {
      problems.push("SHELBY_ACCESS_KEY_ID is missing or placeholder");
    }
    if (!envDiag.secretPresent || !envDiag.secretNonPlaceholder) {
      problems.push("SHELBY_SECRET_ACCESS_KEY is missing or placeholder");
    }
    if (
      envDiag.accessKeyPresent &&
      envDiag.secretPresent &&
      !envDiag.secretDiffersFromAccessKey
    ) {
      problems.push("SHELBY_ACCESS_KEY_ID and SHELBY_SECRET_ACCESS_KEY must be two distinct values");
    }
    if (!envDiag.bucketPresent || !envDiag.bucketNonPlaceholder) {
      problems.push("SHELBY_BUCKET is missing or placeholder");
    }
    if (
      envDiag.accessKeyHasWhitespace ||
      envDiag.secretHasWhitespace ||
      envDiag.bucketHasWhitespace
    ) {
      problems.push("One or more env values contain leading/trailing whitespace");
    }

    checks.push({
      id: "env",
      label: "Server Environment Variables",
      status: "fail",
      summary: problems.join("; "),
      fix: "Copy .env.example to .env.local and fill in your Free 10 GiB credentials from console.shelby.xyz.",
    });
  }

  // 2. Endpoint reachability & clock skew check (read-only HEAD against Shelby S3 endpoint)
  let clockSkewSeconds: number | null = null;
  try {
    const t0 = performance.now();
    const res = await fetch(`${envDiag.endpoint}/`, {
      method: "HEAD",
      cache: "no-store",
    });
    const latencyMs = Math.round(performance.now() - t0);
    const serverDate = res.headers.get("date");
    const serverMs = serverDate ? Date.parse(serverDate) : Number.NaN;
    if (Number.isFinite(serverMs)) {
      clockSkewSeconds = Math.round((Date.now() - serverMs) / 1000);
      const absSkew = Math.abs(clockSkewSeconds);
      checks.push({
        id: "clock",
        label: "Endpoint Reachability & Clock Skew",
        status: absSkew < 900 ? "pass" : "fail",
        summary:
          absSkew < 900
            ? `Endpoint reachable; clock skew is ${clockSkewSeconds >= 0 ? `+${clockSkewSeconds}` : clockSkewSeconds}s (< 900s limit).`
            : `Clock skew is ${clockSkewSeconds}s, exceeding Shelby's 15-minute (900s) SigV4 window.`,
        latencyMs,
        httpStatus: res.status,
        fix:
          absSkew >= 900
            ? "Enable automatic NTP time sync on the server host."
            : undefined,
        details: {
          serverDateHeader: serverDate,
          clockSkewSeconds,
        },
      });
    } else {
      checks.push({
        id: "clock",
        label: "Endpoint Reachability & Clock Skew",
        status: "warn",
        summary: "Endpoint reachable, but no HTTP Date header was returned to measure skew.",
        latencyMs,
        httpStatus: res.status,
      });
    }
  } catch (err) {
    checks.push({
      id: "clock",
      label: "Endpoint Reachability & Clock Skew",
      status: "fail",
      summary: `Could not reach ${envDiag.endpoint}: ${err instanceof Error ? err.message : "Network error"}`,
      fix: "Check outbound HTTPS access and SHELBY_S3_ENDPOINT.",
    });
  }

  let keyScope: KeyScope = "unknown";

  if (!envDiag.configured) {
    const report: DoctorReport = {
      ok: false,
      checkedAt,
      endpoint: envDiag.endpoint,
      configuredBucket: envDiag.bucketName,
      keyScope,
      clockSkewSeconds,
      capabilities,
      checks,
    };
    return jsonNoStore(report);
  }

  const { s3, defaultBucket } = getShelbyClient();

  // 3. ListBuckets (verifies SigV4 auth + discovers single-bucket vs whole-project key scope)
  try {
    const t0 = performance.now();
    const res = await s3.send(new ListBucketsCommand({}));
    const latencyMs = Math.round(performance.now() - t0);
    const names = (res.Buckets ?? [])
      .map((b) => b.Name)
      .filter((n): n is string => Boolean(n));
    const foundConfigured = names.includes(defaultBucket);
    keyScope =
      names.length > 1
        ? "project"
        : names.length === 1
          ? "single-bucket"
          : "unknown";

    checks.push({
      id: "listBuckets",
      label: "SigV4 Authentication (ListBuckets)",
      status: foundConfigured ? "pass" : "fail",
      summary: foundConfigured
        ? `Authenticated (${keyScope === "project" ? `Whole-project key: ${names.length} buckets` : "Single-bucket key"}); configured bucket verified.`
        : `Authenticated, but configured bucket "${defaultBucket}" was not in the ${names.length} reachable bucket(s).`,
      latencyMs,
      httpStatus: res.$metadata.httpStatusCode ?? 200,
      requestId: res.$metadata.requestId,
      fix: foundConfigured
        ? undefined
        : "Update SHELBY_BUCKET to one of the buckets owned by this access key in console.shelby.xyz.",
      details: {
        bucketsReachable: names.length,
        configuredBucketMatched: foundConfigured,
        keyScope,
      },
    });
  } catch (err) {
    const mapped = mapShelbyError(err);
    checks.push({
      id: "listBuckets",
      label: "SigV4 Authentication (ListBuckets)",
      status: "fail",
      summary: mapped.message,
      httpStatus: mapped.status,
      requestId: mapped.requestId,
      fix: mapped.fix,
    });
  }

  // 4. HeadBucket (verifies path-style access & region)
  try {
    const t0 = performance.now();
    const res = await s3.send(new HeadBucketCommand({ Bucket: defaultBucket }));
    const latencyMs = Math.round(performance.now() - t0);
    checks.push({
      id: "headBucket",
      label: "Bucket Reachability (HeadBucket)",
      status: "pass",
      summary: `Path-style HeadBucket succeeded for "${defaultBucket}".`,
      latencyMs,
      httpStatus: res.$metadata.httpStatusCode ?? 200,
      requestId: res.$metadata.requestId,
      details: {
        bucketRegion: res.BucketRegion ?? "default",
      },
    });
  } catch (err) {
    const mapped = mapShelbyError(err);
    checks.push({
      id: "headBucket",
      label: "Bucket Reachability (HeadBucket)",
      status: "fail",
      summary: mapped.message,
      httpStatus: mapped.status,
      requestId: mapped.requestId,
      fix: mapped.fix,
    });
  }

  // 5. ListObjectsV2 (max-keys=1, read-only)
  let sampleKey: string | null = null;
  try {
    const t0 = performance.now();
    const res = await s3.send(
      new ListObjectsV2Command({ Bucket: defaultBucket, MaxKeys: 1 }),
    );
    const latencyMs = Math.round(performance.now() - t0);
    const keyCount = res.KeyCount ?? res.Contents?.length ?? 0;
    sampleKey = res.Contents?.[0]?.Key ?? null;

    checks.push({
      id: "listObjects",
      label: "Object Listing (ListObjectsV2 max-keys=1)",
      status: "pass",
      summary:
        keyCount > 0
          ? `Listing succeeded (bucket contains objects; truncated=${Boolean(res.IsTruncated)}).`
          : "Listing succeeded (bucket is currently empty and ready for uploads).",
      latencyMs,
      httpStatus: res.$metadata.httpStatusCode ?? 200,
      requestId: res.$metadata.requestId,
      details: {
        keyCount,
        isTruncated: Boolean(res.IsTruncated),
      },
    });
  } catch (err) {
    const mapped = mapShelbyError(err);
    checks.push({
      id: "listObjects",
      label: "Object Listing (ListObjectsV2 max-keys=1)",
      status: "fail",
      summary: mapped.message,
      httpStatus: mapped.status,
      requestId: mapped.requestId,
      fix: mapped.fix,
    });
  }

  // 6. Optional zero-egress Presigned HEAD self-test when bucket has a presignable object
  if (sampleKey && canPresignKey(sampleKey)) {
    try {
      const signed = await presignObjectUrl({
        s3,
        bucket: defaultBucket,
        key: sampleKey,
        method: "HEAD",
        expiresIn: 60,
      });
      const t0 = performance.now();
      const res = await fetch(signed.url, { method: "HEAD", cache: "no-store" });
      const latencyMs = Math.round(performance.now() - t0);
      checks.push({
        id: "presignedHead",
        label: "Presigned HEAD Verification (Zero Egress)",
        status: res.ok ? "pass" : "fail",
        summary: res.ok
          ? "Server-signed HEAD URL accepted by Shelby (region='default', responseChecksumValidation='WHEN_REQUIRED')."
          : `Presigned HEAD returned HTTP ${res.status}.`,
        latencyMs,
        httpStatus: res.status,
        requestId: res.headers.get("x-amz-request-id") ?? undefined,
        fix: res.ok
          ? undefined
          : "Check region='default', forcePathStyle=true, responseChecksumValidation='WHEN_REQUIRED', and host clock skew.",
      });
    } catch (err) {
      const mapped = mapShelbyError(err);
      checks.push({
        id: "presignedHead",
        label: "Presigned HEAD Verification (Zero Egress)",
        status: "fail",
        summary: mapped.message,
        httpStatus: mapped.status,
        fix: mapped.fix,
      });
    }
  } else {
    checks.push({
      id: "presignedHead",
      label: "Presigned HEAD Verification (Zero Egress)",
      status: "skip",
      summary: sampleKey
        ? "Skipped (first listed object contains '.' or '..' segments and cannot be presigned)."
        : "Skipped (bucket is empty; upload an object or run the opt-in probe to verify presigned HEAD).",
    });
  }

  const ok = checks.every((c) => c.status !== "fail");

  const report: DoctorReport = {
    ok,
    checkedAt,
    endpoint: envDiag.endpoint,
    configuredBucket: defaultBucket,
    keyScope,
    clockSkewSeconds,
    capabilities,
    checks,
  };

  return jsonNoStore(report);
}
