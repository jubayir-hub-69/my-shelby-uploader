import "server-only";

import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import {
  getSignedUrl,
  S3RequestPresigner,
} from "@aws-sdk/s3-request-presigner";
import { formatUrl } from "@aws-sdk/util-format-url";

import { getShelbyClient, type RequestShelbyContext } from "./client";
import { ShelbyAppError } from "./errors";
import type {
  FolderShareResponse,
  PresignMethod,
  PresignResponse,
} from "./types";
import {
  buildAttachmentDisposition,
  canPresignKey,
  validateFolderSharePrefix,
  validatePresignExpiry,
} from "./validation";

export interface PresignObjectParams {
  bucket: string;
  key: string;
  method: PresignMethod;
  expiresIn: number;
  download?: boolean;
  responseContentType?: string;
  responseContentLanguage?: string;
  responseContentEncoding?: string;
}

/**
 * Signs a read-only GET or HEAD presigned object URL for Shelby using the
 * caller's isolated RequestShelbyContext (region: "default", forcePathStyle: true,
 * responseChecksumValidation: "WHEN_REQUIRED").
 */
export async function presignObjectUrl(
  ctx: RequestShelbyContext,
  params: PresignObjectParams,
): Promise<PresignResponse> {
  const { bucket, key, method, expiresIn, download = false } = params;
  const { s3 } = getShelbyClient(ctx);

  if (!canPresignKey(key)) {
    throw new ShelbyAppError({
      code: "KEY_NOT_PRESIGNABLE",
      message:
        "Shelby cannot presign object keys containing '.' or '..' path segments or exceeding 958 UTF-8 bytes.",
      status: 400,
      fix: "Download this object through your server or re-upload it under a clean key without '.' / '..' segments.",
    });
  }

  const expiryCheck = validatePresignExpiry(expiresIn);
  if (!expiryCheck.ok) {
    throw new ShelbyAppError({
      code: "INVALID_EXPIRY",
      message: expiryCheck.error,
      status: 400,
    });
  }

  const filename = key.split("/").pop() || "download";

  let url: string;
  if (method === "HEAD") {
    url = await getSignedUrl(
      s3,
      new HeadObjectCommand({ Bucket: bucket, Key: key }),
      { expiresIn: expiryCheck.seconds },
    );
  } else {
    url = await getSignedUrl(
      s3,
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentDisposition: download
          ? buildAttachmentDisposition(filename)
          : undefined,
        ResponseContentType: params.responseContentType || undefined,
        ResponseContentLanguage: params.responseContentLanguage || undefined,
        ResponseContentEncoding: params.responseContentEncoding || undefined,
      }),
      { expiresIn: expiryCheck.seconds },
    );
  }

  const expiresAt = new Date(
    Date.now() + expiryCheck.seconds * 1000,
  ).toISOString();

  return {
    url,
    method,
    bucket,
    key,
    expiresIn: expiryCheck.seconds,
    expiresAt,
    download: method === "GET" && download,
    filename: method === "GET" && download ? filename : undefined,
    warnings: [
      "Treat this presigned URL like a password — anyone with it can read the object until it expires.",
      "Every GET counts toward Shelby egress and concurrent download limits; responses include Cache-Control: private, no-store.",
      "Individual links cannot be revoked early without disabling or rotating the signing access key in console.shelby.xyz.",
    ],
  };
}

/**
 * Exact Shelby folder-share signing extension (GET /_auth/folder?bucket=...&prefix=...).
 * Mirrors shelby-quickstart/recipes/share-files/server.ts using the caller's isolated client.
 */
export async function getSignedFolderUrl(
  ctx: RequestShelbyContext,
  { Bucket, Prefix }: { Bucket: string; Prefix: string },
  { expiresIn = 600 }: { expiresIn?: number } = {},
): Promise<FolderShareResponse> {
  const { s3 } = getShelbyClient(ctx);

  const prefixCheck = validateFolderSharePrefix(Prefix);
  if (!prefixCheck.ok) {
    throw new ShelbyAppError({
      code: prefixCheck.code,
      message: prefixCheck.error,
      status: 400,
    });
  }

  const expiryCheck = validatePresignExpiry(expiresIn);
  if (!expiryCheck.ok) {
    throw new ShelbyAppError({
      code: "INVALID_EXPIRY",
      message: expiryCheck.error,
      status: 400,
    });
  }

  const endpoint = await s3.config.endpoint?.();
  if (endpoint?.protocol !== "https:") {
    throw new ShelbyAppError({
      code: "HTTPS_REQUIRED",
      message:
        "Shelby folder shares require an HTTPS endpoint (__Host-Shelby-Folder-Access cookie is Secure).",
      status: 400,
    });
  }

  const presigner = new S3RequestPresigner({ ...s3.config });
  const signed = await presigner.presign(
    {
      method: "GET",
      protocol: endpoint.protocol,
      hostname: endpoint.hostname,
      port: endpoint.port,
      path: `${endpoint.path.replace(/\/+$/, "")}/_auth/folder`,
      query: { bucket: Bucket, prefix: prefixCheck.key },
      headers: {},
    },
    { expiresIn: expiryCheck.seconds },
  );

  const url = formatUrl(signed);
  const expiresAt = new Date(
    Date.now() + expiryCheck.seconds * 1000,
  ).toISOString();

  return {
    url,
    bucket: Bucket,
    prefix: prefixCheck.key,
    expiresIn: expiryCheck.seconds,
    expiresAt,
    cookieName: "__Host-Shelby-Folder-Access",
    recipientNotes: [
      "Open the link directly in a browser (clicked or pasted into the address bar).",
      "Shelby sets the __Host-Shelby-Folder-Access (SameSite=Lax) cookie and redirects (303) to an S3 ListObjectsV2 XML listing.",
      "In that same browser, open any object under the shared prefix at its plain URL (https://s3.beta.shelby.xyz/<bucket>/<key>) with no query string.",
      "Access ends when the link expires, a browser holds one folder share cookie at a time, and cross-site fetch()/<img> tags will not send the cookie.",
    ],
  };
}
