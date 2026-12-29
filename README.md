# Shelby Studio (`my-shelby-uploader`)

[![Next.js 16](https://img.shields.io/badge/Next.js-16-151112?style=flat-square&logo=nextdotjs&logoColor=F7F1E9)](https://nextjs.org/)
[![React 19](https://img.shields.io/badge/React-19-151112?style=flat-square&logo=react&logoColor=50D2FF)](https://react.dev/)
[![Tailwind CSS v4](https://img.shields.io/badge/Tailwind_CSS-v4-151112?style=flat-square&logo=tailwindcss&logoColor=FF77C9)](https://tailwindcss.com/)
[![Shelby S3 API](https://img.shields.io/badge/Shelby-Private_Beta_S3-FF77C9?style=flat-square&labelColor=151112)](https://docs.shelby.xyz/tools/s3-gateway)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-151112?style=flat-square&logo=typescript&logoColor=50D2FF)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-9FE878?style=flat-square&labelColor=151112)](./LICENSE)

**Open-source, self-hostable Next.js 16 workspace, multipart uploader, object explorer, cryptographic MD5/ETag verifier, and presigned share hub for [Shelby](https://shelby.xyz) Private Beta S3-compatible AI object storage.**

> Built from the ground up for Shelby's S3-compatible endpoint (`https://s3.beta.shelby.xyz`), zero client-side secret exposure, and every Shelby-specific edge case handled out of the box.

---

## Visual Preview

<!-- Replace placeholder paths once live screenshots are captured in docs/screenshots/ -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/explorer-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/explorer-light.png" />
    <img alt="Shelby Studio Object Explorer Workspace" src="docs/screenshots/explorer-dark.png" width="100%" />
  </picture>
</p>

| Workspace Surface | Screenshot Slot |
| :--- | :--- |
| **Object Explorer & Inspector** (Dark / Light) | `docs/screenshots/explorer-dark.png` · `docs/screenshots/explorer-light.png` |
| **Multipart Upload Queue & Metadata Editor** | `docs/screenshots/upload-multipart.png` |
| **Presigned Object / Folder Share & Snippets** | `docs/screenshots/share-and-snippets.png` |

> **Live Demo:** [`my-shelby-uploader.vercel.app`](https://my-shelby-uploader.vercel.app) — runs in Vercel Serverless mode (full Explorer, Preview, Share, Integrity Verifier, Doctor & Snippets for buckets of any size; proxied uploads capped at `<= 4 MiB` under Vercel's 4.5 MB payload limit with 1-click CLI/rclone upload commands for larger files).

---

## Core Capabilities

- **Stateless Multi-User BYOK Sessions (1,000+ Concurrent Users)** — Anyone can connect their own Shelby bucket directly in the browser (`Connect Bucket` -> live verified via `HeadBucket` + `ListBuckets`). Credentials are encrypted with **AES-256-GCM** into an `HttpOnly; SameSite=Lax` cookie (`shelby_studio_creds`) with strict per-user client isolation — zero database needed and zero secrets exposed to client JS. Also supports automatic local `.env.local` fallback for single-user self-hosting.
- **Live Bucket Explorer & Prefix Navigator** — Hierarchical prefix browsing (`ListObjectsV2`, `Delimiter: "/"`), breadcrumbs, cursor pagination (`<= 1,000` keys/page), project-key bucket switcher (`ListBuckets`), optimistic `"Indexing"` listing-lag reconciliation, safe single-key deletes (`DeleteObjectCommand`), and compact Free-tier storage meter.
- **Universal Multi-File & Multipart Uploader** — Drag-and-drop AI datasets (`.parquet`, `.csv`, `.jsonl`), model checkpoints, archives, and media with real `Content-MD5` verification, `If-None-Match: *` Create-Only mode, `x-amz-meta-*` editor with live `<= 2 KB` meter, key validation (`<= 958` bytes + hard-reject `.`/`..` segments), AI/ML metadata presets, and `10–64 MiB` multipart uploads (`<= 3,000` parts, up to `~187.5 GiB` self-hosted) with guaranteed `AbortMultipartUpload` on cancel/error.
- **Object Inspector & `503`-Safe Preview** — `HeadObject` metadata inspection (`ETag`, `Content-Length`, `x-amz-meta-*`, `x-amz-request-id`, SSE-S3 & Clay 10+6 facts). Images/video/audio stream via short-lived presigned GET URLs (`max 3` concurrent loads, click-to-load Range 206 media); text/JSON/JSONL/CSV/Markdown stream a capped `256 KiB` slice through the server (zero cross-origin browser `fetch()`).
- **One-Click Share Hub (Object + Folder Shares)** — Expiring `GET` / `HEAD` presigned object links (`1s` to `7d`, optional `ResponseContentDisposition: attachment`) AND Shelby **Folder Share** links (`/_auth/folder` -> `__Host-Shelby-Folder-Access` cookie) for any non-empty prefix.
- **Cryptographic MD5 / ETag Verifier** — Constant-memory streaming browser MD5 (`hash-wasm`) compared directly against live `HeadObject` ETags across all three Shelby ETag types: single-part 32-hex MD5, multipart `<md5>-<N>` (with optional part-size verification), and legacy pre-Oct-2026 `-s` ETags.
- **Shelby Connection Doctor & Opt-In Probe** — Strictly read-only default doctor (env validation, clock skew `< 15m`, plain-text `401` diagnosis, `ListBuckets`, `HeadBucket`, `ListObjectsV2` RTT) plus an explicit opt-in round-trip probe (`PUT` -> `HEAD` -> `Range GET` -> listing lag -> guaranteed `DELETE` cleanup).
- **Context-Aware Dev & AI Snippet Drawer** — Zero-secret, pre-targeted commands for **AWS CLI v2**, **Python (`boto3`)**, **JavaScript (AWS SDK v3)**, **DuckDB (`httpfs`)**, **rclone (`--checksum`)**, and **Shelby MCP (`@shelby-protocol/mcp`)**.
- **Optional Media Studio** — Upgraded secondary canvas composer for adding visible attribution stamps and real `x-amz-meta-*` metadata before uploading PNG/WebP assets straight to Shelby S3.

---

## System Architecture

Shelby supports no browser CORS and no presigned uploads. `SHELBY_ACCESS_KEY_ID` and `SHELBY_SECRET_ACCESS_KEY` stay strictly inside Next.js `runtime = "nodejs"` Route Handlers (`import "server-only"`), never entering the browser bundle.

```mermaid
flowchart LR
    Browser["Browser UI<br/>(Next.js 16 · React 19 · Tailwind v4)"]
    API["Next.js Server Route Handlers<br/>(/api/shelby/* · Node.js Runtime)<br/>Auth / Read-Only Guard + SigV4"]
    Gateway["Shelby S3 Gateway<br/>(https://s3.beta.shelby.xyz)<br/>region: default · path-style"]
    Storage["Clay Erasure Coded Nodes<br/>(10+6 Chunks · Always-On SSE-S3)<br/>Aptos L1 Coordination"]

    Browser -->|"Upload / Multipart (10–64 MiB)<br/>List / Head / Delete / Doctor / Preview"| API
    API -->|"SigV4 + WHEN_REQUIRED Checksums<br/>(Zero Client Secret Exposure)"| Gateway
    Gateway --> Storage
    API -->|"Presigned GET / HEAD URL<br/>or /_auth/folder Share URL"| Browser
    Browser -.->|"Direct Media Preview & Download<br/>(Max 3 Concurrent · HTTP 206 Range)"| Gateway
```

---

## Shelby Private Beta S3 Quirks Handled

Every documented difference between Amazon S3 and Shelby's hosted gateway is enforced in code:

| Shelby S3 Requirement / Quirk | How Shelby Studio Handles It |
| :--- | :--- |
| **`region: "default"` + Path-Style** | Hard-wired on `S3Client` (`forcePathStyle: true`), matching Shelby's global `default` namespace & presign validator. |
| **Checksum `501 NotImplemented` Traps** | Sets both `requestChecksumCalculation: "WHEN_REQUIRED"` and `responseChecksumValidation: "WHEN_REQUIRED"` so uploads never send `aws-chunked` and presigned GET links omit `x-amz-checksum-mode=ENABLED`. |
| **No Browser CORS / Presigned PUTs** | All uploads, deletes, listings, and text previews proxy through server-only Next.js Route Handlers; secrets never reach client code. |
| **10 MiB Storage Minimum & 3,000-Part Cap** | Browser multipart scales `partSize` in `10–64 MiB` (`<= 3,000` parts -> up to `~187.5 GiB` self-hosted) and calls `AbortMultipartUpload` on cancel/failure so unfinished parts never consume storage. |
| **JS SDK `DeleteObjectsCommand` 404 Bug** | Always deletes one key at a time via `DeleteObjectCommand` (never calls `DeleteObjectsCommand`). |
| **No `CopyObject` / No PUT `If-Match`** | Omits unsupported server-side copy/rename; uses atomic `If-None-Match: *` on single `PutObject` and fast-fail `HeadObject` pre-check on multipart create. |
| **Plain-Text `401` Auth Errors** | Intercepts plain-text `401` responses before AWS JS SDK XML parsing turns them into opaque XML parse errors, surfacing exact credential/clock fixes. |
| **Read-After-Write Listing Lag** | Hydrates new uploads immediately as `"Committed · Indexing"` via `HeadObject` and holds short delete tombstones until `ListObjectsV2` catches up. |
| **`max-keys <= 1,000` & Key/Meta Caps** | Enforces `max-keys <= 1,000`, key length `<= 958` bytes, `x-amz-meta-* <= 2 KB`, hard-rejects `.`/`..` segments on new uploads, and disables presign on legacy dot-segment keys. |
| **`503 SlowDown` Concurrent Downloads** | Caps client presigned media fetches at `max 3` in-flight, keeps `<video>`/`<audio>` click-to-load (`preload="none"`), and honors `Retry-After` backoff. |
| **Presigned URL & Folder Share Rules** | Caps expiry at `1–604,800s` (7 days), blocks refused `ResponseCacheControl`/`ResponseExpires`, signs `/_auth/folder` only for non-empty prefixes, and keeps presigned URLs off `next/image`. |

---

## 5-Minute Quickstart (Free 10 GiB Tier)

### 1. Get Free Shelby Credentials

1. Sign in at **[console.shelby.xyz](https://console.shelby.xyz)** — no credit card required.
   - **Free plan:** **10 GiB** counted storage (`10 MiB` minimum counted per object/part) + **10 GiB/month** egress, hard-capped so you are never charged.
   - **Paid plan:** **$20/TiB-month** billed on actual bytes stored + **3× average storage** free egress each month, then **$10/TiB** overage.
2. Open your default project's **Access Keys** page, create an access key (Whole project or specific bucket), and copy:
   - Bucket name (e.g. `shelby-managed-account-1`)
   - Access Key ID (starts with `SHLB…`)
   - Secret Access Key

### 2. Configure `.env.local`

```bash
git clone https://github.com/jubayir-hub-69/my-shelby-uploader.git
cd my-shelby-uploader
npm install
cp .env.example .env.local
```

Fill in `.env.local` (never commit `.env.local` and **never prefix secrets with `NEXT_PUBLIC_`**):

| Variable | Required | Default / Example | Purpose |
| :--- | :---: | :--- | :--- |
| `SHELBY_SESSION_SECRET` | Recommended (Multi-User Prod) | 32+ char random secret | AES-256-GCM encryption key for stateless multi-user BYOK `HttpOnly` session cookies (`shelby_studio_creds`) |
| `SHELBY_ACCESS_KEY_ID` | Optional (Local/Single-Tenant) | `SHLB_...` | Optional server-side fallback S3 Access Key ID (used automatically when no BYOK cookie is active) |
| `SHELBY_SECRET_ACCESS_KEY` | Optional (Local/Single-Tenant) | `...` | Optional server-side fallback S3 signing secret (never sent to browser) |
| `SHELBY_BUCKET` | Optional (Local/Single-Tenant) | `my-first-shelby-bucket` | Optional default bucket for server `.env` mode |
| `SHELBY_S3_ENDPOINT` | No | `https://s3.beta.shelby.xyz` | Shelby S3-compatible gateway URL |
| `SHELBY_ALLOW_CUSTOM_ENDPOINTS` | No | `false` | Set `true` only if permitting non-`*.shelby.xyz` self-hosted gateway URLs (private IPs always blocked) |
| `SHELBY_STUDIO_ACCESS_TOKEN` | Optional (Shared Server Key) | Strong random secret | Passcode gate protecting shared server `.env` deployments (`HttpOnly` cookie via `/api/shelby/auth`) |
| `SHELBY_STUDIO_READ_ONLY` | Optional (Shared Server Key) | `false` | Locks writes on shared server `.env` deployments (never locks BYOK users who connected their own key) |
| `NEXT_PUBLIC_APP_URL` | Optional | `https://my-shelby-uploader.vercel.app` | Canonical origin for SEO & OpenGraph metadata |

### 3. Run Locally & Verify with Shelby Doctor

```bash
npm run dev
```

Open **`http://localhost:3000`** and check the topbar **Doctor** pill (or open **Verify & Doctor**). The read-only Doctor verifies your `.env.local`, system clock skew (`< 15 min`), `ListBuckets`, `HeadBucket`, and `ListObjectsV2` without writing any data.

---

## Deployment Guide: Vercel Serverless vs. Self-Hosted

Because Shelby has no browser CORS or presigned `PUT` uploads, all writes pass through Next.js server Route Handlers. Choose your hosting mode based on file size needs:

| Capability | Self-Hosted Node.js / Docker / Fly.io / Railway *(Recommended)* | Vercel Serverless *(Zero-Ops Demo / Explorer)* |
| :--- | :--- | :--- |
| **Explorer, Inspector, Preview, Share, Verify, Doctor, Snippets** | Full support for buckets & objects of any size | Full support for buckets & objects of any size |
| **Browser Upload Ceiling** | **Up to `~187.5 GiB`** via `10–64 MiB` streaming multipart (`<= 3,000` parts); files `> 187.5 GiB` hand off to CLI/rclone snippet | **`<= 4 MiB` safe cap** (Vercel enforces a strict 4.5 MB serverless request payload limit); larger files trigger 1-click CLI/rclone upload snippet |
| **Recommended Public Setup** | Set `SHELBY_SESSION_SECRET` (multi-user BYOK, zero server bucket keys needed) or `SHELBY_STUDIO_ACCESS_TOKEN` for private team bucket | Set `SHELBY_SESSION_SECRET` ONLY (multi-user BYOK — every visitor connects their own Shelby bucket with full read/write!) |

> **Multi-User Security:** To host a public multi-user Shelby Studio (like `my-shelby-uploader.vercel.app`), set **only `SHELBY_SESSION_SECRET`** — omit `SHELBY_ACCESS_KEY_ID` / `SHELBY_SECRET_ACCESS_KEY` on the host so every visitor securely connects their own Shelby bucket via an AES-256-GCM encrypted `HttpOnly` cookie with zero shared state.

### Self-Hosted Production (Node.js)

```bash
npm run build
npm start
```

If running behind **Nginx** for large multipart uploads (`10–64 MiB` chunks), disable request buffering and raise the chunk body limit:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 128m;
    proxy_request_buffering off;
    add_header X-Accel-Buffering no;
}
```

---

## Shelby MCP Server (`@shelby-protocol/mcp`) & AI Agent Workflows

Pair Shelby Studio with AI coding agents (**Cursor**, **Claude Code**, **Claude Desktop**, **Codex**, **Gemini CLI**) so agents can read/write training shards, datasets, and artifacts while you browse, verify, and share them visually:

1. In **[console.shelby.xyz](https://console.shelby.xyz)** -> **Integrations**, create a least-privilege **Agent Key** (`shelbyagent_…`) scoped to specific buckets (Read-Only or Read & Write, 30–180 day expiry).
2. Configure `@shelby-protocol/mcp@latest` (requires **Node.js 22.12+**) in your **home directory** config — **never commit agent keys to project-level MCP configs**.

```json
// Example: ~/.cursor/mcp.json or ~/.gemini/settings.json
{
  "mcpServers": {
    "shelby": {
      "command": "npx",
      "args": [
        "@shelby-protocol/mcp@latest",
        "--allow-dir",
        "/absolute/path/to/your/files"
      ],
      "env": {
        "SHELBY_AGENT_KEY": "<your shelbyagent_ key>"
      }
    }
  }
}
```

- **Claude Code:** `claude mcp add shelby --scope user --env SHELBY_AGENT_KEY='${SHELBY_AGENT_KEY}' -- npx @shelby-protocol/mcp@latest --allow-dir /path/to/files`
- **Claude Desktop:** Download the official extension from [`console.shelby.xyz/downloads/shelby.mcpb`](https://console.shelby.xyz/downloads/shelby.mcpb).
- **OS Secret Store (macOS / Linux):** Store under service `shelby-mcp`, account `SHELBY_AGENT_KEY` (`security add-generic-password` / `secret-tool store`) and omit the `env` block completely.
- **Agent Coding Skill:** Install Shelby's official guidance skill from [`shelby/shelby-skills`](https://github.com/shelby/shelby-skills).

---

## Project Structure & Scripts

```text
app/
  layout.tsx                  # Next.js 16 root layout, Geist + JetBrains Mono, SEO/OG, zero-FOUC theme
  globals.css                 # Shelby 2026 Tailwind v4 @theme tokens, native <dialog>/popover/<progress>
  icon.svg                    # Geometric Shelby brand SVG icon
  opengraph-image.tsx         # Dynamic 1200x630 OpenGraph social preview
  page.tsx                    # Server Component entry passing non-secret runtime capabilities
  api/shelby/                 # Server-only Node.js Route Handlers (auth, doctor, probe, buckets, objects, upload, multipart, presign, folder-share)
components/                   # Modular workspace UI (shell, explorer, uploader, share, verifier, doctor, snippets, media-studio)
lib/shelby/                   # Server-only S3 client, validation, plain-text 401 decoder, signing, ETag analyzer, snippet generator
```

```bash
npm run dev     # Start Next.js 16 Turbopack dev server
npm run build   # Production build
npm start       # Run production server
npm run lint    # ESLint (0 errors / 0 warnings target)
```

---

## Ecosystem Resources & Contributing

- [Shelby Website](https://shelby.xyz) · [Shelby Console](https://console.shelby.xyz) · [Shelby S3 Docs](https://docs.shelby.xyz/tools/s3-gateway)
- [shelby/shelby-quickstart](https://github.com/shelby/shelby-quickstart) · [shelby/shelby-skills](https://github.com/shelby/shelby-skills) · [Shelby Discord](https://discord.gg/shelbyserves)

Contributions are welcome! Please read [`AGENTS.md`](./AGENTS.md) before opening a PR so all changes preserve Shelby Private Beta S3 invariants, zero-secret-leak boundaries, and WCAG 2.1 AA accessibility.

## License

Licensed under the [MIT License](./LICENSE).
