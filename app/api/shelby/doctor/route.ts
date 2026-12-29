import { performance } from "node:perf_hooks";
import {
  HeadBucketCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";

import { assertStudioAccess } from "@/lib/shelby/auth";
import {
  computeCredentialFingerprint,
  getShelbyClient,
  type RequestShelbyContext,
} from "@/lib/shelby/client";
import {
  getRuntimeCapabilities,
  getShelbyEnvDiagnostics,
} from "@/lib/shelby/env";
import { jsonNoStore, mapShelbyError } from "@/lib/shelby/errors";
import { resolveRequestShelbyConfig } from "@/lib/shelby/session";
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
  const resolved = await resolveRequestShelbyConfig();
  const capabilities = getRuntimeCapabilities(resolved.source);
  const endpoint =
    resolved.source === "none"
      ? resolved.endpoint
      : resolved.credentials.endpoint;
  const checks: DoctorCheckItem[] = [];

  // 1. Credentials check (strictly boolean diagnostics, never echoes secrets)
  if (resolved.source === "byok") {
    const startsWithSHLB = resolved.credentials.accessKeyId.startsWith("SHLB");
    checks.push({
      id: "env",
      label: "Active Session Credentials (BYOK Cookie)",
      status: startsWithSHLB ? "pass" : "warn",
      summary: startsWithSHLB
        ? "Connected via AES-256-GCM encrypted HttpOnly session cookie."
        : "Connected via BYOK cookie, but Access Key ID does not start with 'SHLB'.",
      details: {
        source: "byok",
        endpoint,
        accessKeyStartsWithSHLB: startsWithSHLB,
        bucketConfigured: true,
      },
    });
  } else if (resolved.source === "env") {
    const envDiag = getShelbyEnvDiagnostics();
    checks.push({
      id: "env",
      label: "Server Environment Variables",
      status: envDiag.accessKeyStartsWithSHLB ? "pass" : "warn",
      summary: envDiag.accessKeyStartsWithSHLB
        ? "Server SHELBY_* credentials and bucket are configured."
        : "Credentials are set, but SHELBY_ACCESS_KEY_ID does not start with 'SHLB'.",
      fix: envDiag.accessKeyStartsWithSHLB
        ? undefined
        : "Verify you copied the Access Key ID (starts with SHLB…) from console.shelby.xyz.",
      details: {
        source: "env",
        endpoint,
        accessKeyStartsWithSHLB: envDiag.accessKeyStartsWithSHLB,
        secretDiffersFromAccessKey: envDiag.secretDiffersFromAccessKey,
        bucketConfigured: envDiag.bucketPresent,
      },
    });
  } else {
    checks.push({
      id: "env",
      label: "Bucket Connection",
      status: "fail",
      summary: "No Shelby bucket is connected in this browser session or server environment.",
      fix: "Connect your bucket using your Access Key ID (SHLB…) and Secret from console.shelby.xyz.",
      details: {
        source: "none",
        endpoint,
      },
    });
  }

  // 2. Endpoint reachability & clock skew check (read-only HEAD against Shelby S3 endpoint)
  let clockSkewSeconds: number | null = null;
  try {
    const t0 = performance.now();
    const res = await fetch(`${endpoint}/`, {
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
        summary:
          "Endpoint reachable, but no HTTP Date header was returned to measure skew.",
        latencyMs,
        httpStatus: res.status,
      });
    }
  } catch (err) {
    checks.push({
      id: "clock",
      label: "Endpoint Reachability & Clock Skew",
      status: "fail",
      summary: `Could not reach ${endpoint}: ${err instanceof Error ? err.message : "Network error"}`,
      fix: "Check outbound HTTPS access and endpoint hostname.",
    });
  }

  let keyScope: KeyScope = "unknown";

  if (resolved.source === "none") {
    const report: DoctorReport = {
      ok: false,
      checkedAt,
      endpoint,
      configuredBucket: null,
      keyScope,
      clockSkewSeconds,
      capabilities,
      checks,
    };
    return jsonNoStore(report);
  }

  const ctx: RequestShelbyContext = {
    source: resolved.source,
    credentials: resolved.credentials,
    fingerprint: computeCredentialFingerprint(resolved.credentials),
  };
  const { s3, defaultBucket } = getShelbyClient(ctx);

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
        ? `Authenticated (${keyScope === "project" ? `Whole-project key: ${names.length} buckets` : "Single-bucket key"}); bucket verified.`
        : `Authenticated, but bucket "${defaultBucket}" was not in the ${names.length} reachable bucket(s).`,
      latencyMs,
      httpStatus: res.$metadata.httpStatusCode ?? 200,
      requestId: res.$metadata.requestId,
      fix: foundConfigured
        ? undefined
        : "Reconnect with a bucket owned by this access key in console.shelby.xyz.",
      details: {
        bucketsReachable: names.length,
        configuredBucketMatched: foundConfigured,
        keyScope,
      },
    });
  } catch (err) {
    const mapped = mapShelbyError(err, ctx.credentials);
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
    const mapped = mapShelbyError(err, ctx.credentials);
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
    const mapped = mapShelbyError(err, ctx.credentials);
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
      const signed = await presignObjectUrl(ctx, {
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
      const mapped = mapShelbyError(err, ctx.credentials);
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
    endpoint,
    configuredBucket: defaultBucket,
    keyScope,
    clockSkewSeconds,
    capabilities,
    checks,
  };

  return jsonNoStore(report);
}
