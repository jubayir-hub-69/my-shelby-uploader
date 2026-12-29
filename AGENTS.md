<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Shelby Studio v2 — Shelby Private Beta S3 Invariants

Before modifying any Shelby integration code (`lib/shelby/*`, `app/api/shelby/*`, or UI actions), obey every verified Shelby Private Beta rule (reference: `https://docs.shelby.xyz/llms-full.txt` and `https://github.com/shelby/shelby-quickstart/blob/main/AGENTS.md`):

- **Server-Only Secrets:** Never expose `SHELBY_ACCESS_KEY_ID` or `SHELBY_SECRET_ACCESS_KEY` to client code (`NEXT_PUBLIC_` is forbidden). Shelby has no browser CORS and no presigned PUT/DELETE/LIST uploads — all writes, deletes, listings, and presign operations must run in `runtime = "nodejs"` Route Handlers with `Cache-Control: no-store`.
- **Mandatory S3 Client Config:** `endpoint: "https://s3.beta.shelby.xyz"` (or `SHELBY_S3_ENDPOINT`), `region: "default"`, `forcePathStyle: true`, `requestChecksumCalculation: "WHEN_REQUIRED"`, and **`responseChecksumValidation: "WHEN_REQUIRED"`** (omitting `responseChecksumValidation` causes presigned GET URLs to fail with `501 NotImplemented`).
- **Unsupported Operations — Never Call:**
  - Do **not** use `DeleteObjectsCommand` in the AWS JS SDK (returns plain-text `404` and deletes nothing); always use single-key `DeleteObjectCommand`.
  - Do **not** call `CopyObject` / server-side rename (`501 NotImplemented`), `CreateBucket` / `DeleteBucket` (buckets are managed in `console.shelby.xyz`), or bucket policy/CORS/lifecycle APIs.
  - Do **not** rely on `If-Match` on `PutObject` for concurrency control (not enforced yet); use atomic `If-None-Match: *` for create-only single-part writes and fast-fail `HeadObject` pre-check on multipart create.
- **Limits & Key Rules:**
  - Object key length `<= 958` UTF-8 bytes (`959–1024` bytes fail with `500 InternalError`). Hard-reject `.` and `..` path segments on new uploads (cannot be presigned); disable presign on pre-existing dot-segment keys.
  - User metadata (`x-amz-meta-*`) `<= 2 KB`.
  - `ListObjectsV2` `max-keys <= 1000` (values `> 1000` return `400 InvalidArgument`).
  - Multipart uploads: `partSize` between `10 MiB` and `64 MiB` in browser proxy mode (avoids 10 MiB minimum counted storage amplification; stays `<= 3,000` parts -> up to `~187.5 GiB` inside Node RAM / Nginx `128m`), always call `AbortMultipartUpload` on failure/cancel, and ignore the internal `Location` returned by `CompleteMultipartUpload`.
  - Presigned GET/HEAD URLs & `/_auth/folder` shares: `1s` to `604,800s` (7 days max); never send `ResponseCacheControl` or `ResponseExpires` (`400`).
- **Runtime Quirks:**
  - Decode plain-text `401` auth/clock-skew responses before AWS JS SDK XML parsing turns them into opaque XML parse errors.
  - Handle read-after-write listing lag with optimistic UI + `HeadObject` confirmation and short delete tombstones.
  - Cap concurrent client presigned media loads (`max 3`) and keep `<video>`/`<audio>` click-to-load (`preload="none"`) to avoid `503 SlowDown` (`Retry-After: 1`). Never route presigned URLs through `next/image`.
  - Honor `SHELBY_STUDIO_ACCESS_TOKEN` (timing-safe cookie gate) and `SHELBY_STUDIO_READ_ONLY=true` (`403` on mutating routes & active probe).

## Browser Support & UI Platform Policy

- **Baseline Target:** Allow Baseline Newly Available web platform features (`light-dark()`, native `<dialog>` with `closedby`, `popover="manual"`, `@container` queries, native `<progress>`), pairing non-Widely-Available features only with lightweight progressive enhancement fallbacks (`<= 25` lines, zero external polyfill packages).
- **Accessibility & Styling:** Maintain WCAG 2.1 AA contrast (`>= 4.5:1` text, `>= 3:1` UI borders), Forced Colors Mode fallbacks, `prefers-reduced-motion`, explicit `<label htmlFor>`, native `<dialog>` modals (never `alert()`/`confirm()`), and Tailwind CSS v4 semantic tokens from `app/globals.css`.
