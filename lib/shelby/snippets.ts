import {
  SHELBY_DEFAULT_ENDPOINT,
  type SnippetBundle,
  type SnippetContext,
} from "./types";

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function detectDuckDbReader(key?: string): "parquet" | "csv" | "json" | "generic" {
  const lower = (key ?? "").toLowerCase();
  if (lower.endsWith(".parquet") || lower.endsWith(".pq")) return "parquet";
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) return "csv";
  if (lower.endsWith(".json") || lower.endsWith(".jsonl") || lower.endsWith(".ndjson")) {
    return "json";
  }
  return "generic";
}

function stripProtocol(endpoint: string): string {
  return endpoint.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

/**
 * Generates zero-secret, Shelby-Private-Beta-compliant code & CLI snippets.
 * Never embeds real credentials — always references $SHELBY_* env variables.
 */
export function generateIntegrationSnippets(ctx: SnippetContext): SnippetBundle {
  const endpoint = (ctx.endpoint || SHELBY_DEFAULT_ENDPOINT).replace(/\/+$/, "");
  const endpointHost = stripProtocol(endpoint);
  const bucket = ctx.bucket || "your-shelby-bucket";
  const key = ctx.key?.replace(/^\/+/, "");
  const prefix = ctx.prefix?.replace(/^\/+/, "") || "";
  const targetKey = key || `${prefix || "datasets/"}example.parquet`;
  const targetPrefix = prefix || (key?.includes("/") ? key.slice(0, key.lastIndexOf("/") + 1) : "");
  const localFilename = ctx.filename || targetKey.split("/").pop() || "file.bin";
  const duckKind = detectDuckDbReader(key);

  const awsCli = [
    "# 1. Configure Shelby profile (once — sets path-style, 10 MiB parts, disables aws-chunked)",
    'aws configure set aws_access_key_id "$SHELBY_ACCESS_KEY_ID" --profile shelby',
    'aws configure set aws_secret_access_key "$SHELBY_SECRET_ACCESS_KEY" --profile shelby',
    "aws configure set region default --profile shelby",
    `aws configure set endpoint_url ${shellQuote(endpoint)} --profile shelby`,
    "aws configure set s3.addressing_style path --profile shelby",
    "aws configure set s3.multipart_chunksize 10MB --profile shelby",
    "aws configure set request_checksum_calculation when_required --profile shelby",
    "",
    "# 2. Work with this object / prefix (note: aws s3 mv & Shelby->Shelby cp are not supported)",
    "export AWS_PROFILE=shelby",
    key
      ? `aws s3 cp ${shellQuote(`s3://${bucket}/${key}`)} ${shellQuote(`./${localFilename}`)}`
      : `aws s3 ls ${shellQuote(`s3://${bucket}/${targetPrefix}`)}`,
    `aws s3 cp ${shellQuote(`./${localFilename}`)} ${shellQuote(`s3://${bucket}/${targetKey}`)}`,
    key
      ? `aws s3 presign ${shellQuote(`s3://${bucket}/${key}`)} --expires-in 3600`
      : `# For files > 29 GiB (3,000-part limit), raise chunksize: aws configure set s3.multipart_chunksize 64MB --profile shelby`,
  ].join("\n");

  const python = [
    "import os",
    "import boto3",
    "from botocore.config import Config",
    "from boto3.s3.transfer import TransferConfig",
    "",
    "s3 = boto3.client(",
    '    "s3",',
    `    endpoint_url=${JSON.stringify(endpoint)},`,
    '    aws_access_key_id=os.environ["SHELBY_ACCESS_KEY_ID"],',
    '    aws_secret_access_key=os.environ["SHELBY_SECRET_ACCESS_KEY"],',
    '    region_name="default",',
    "    config=Config(",
    '        s3={"addressing_style": "path"},',
    '        request_checksum_calculation="when_required",',
    "    ),",
    ")",
    `bucket = os.environ.get("SHELBY_BUCKET", ${JSON.stringify(bucket)})`,
    `key = ${JSON.stringify(targetKey)}`,
    "",
    "# Large upload (>= 10 MiB parts, <= 3,000 parts -> ~187 GiB @ 64 MiB)",
    "s3.upload_file(",
    `    ${JSON.stringify(localFilename)},`,
    "    bucket,",
    "    key,",
    "    Config=TransferConfig(multipart_chunksize=64 * 1024 * 1024),",
    ")",
    "",
    "# Presigned GET link (region='default', max 604800s / 7 days)",
    'url = s3.generate_presigned_url("get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=3600)',
  ].join("\n");

  const javascript = [
    'import { createReadStream } from "node:fs";',
    'import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";',
    'import { Upload } from "@aws-sdk/lib-storage";',
    'import { getSignedUrl } from "@aws-sdk/s3-request-presigner";',
    "",
    "const s3 = new S3Client({",
    `  endpoint: process.env.SHELBY_S3_ENDPOINT ?? ${JSON.stringify(endpoint)},`,
    '  region: "default",',
    "  credentials: {",
    "    accessKeyId: process.env.SHELBY_ACCESS_KEY_ID!,",
    "    secretAccessKey: process.env.SHELBY_SECRET_ACCESS_KEY!,",
    "  },",
    "  forcePathStyle: true,",
    '  requestChecksumCalculation: "WHEN_REQUIRED",',
    '  responseChecksumValidation: "WHEN_REQUIRED", // Required for presigned GET URLs',
    "});",
    "",
    `const Bucket = process.env.SHELBY_BUCKET ?? ${JSON.stringify(bucket)};`,
    `const Key = ${JSON.stringify(targetKey)};`,
    "",
    "// Stream multipart upload (>= 10 MiB parts, aborts parts automatically on error)",
    "await new Upload({",
    "  client: s3,",
    "  params: { Bucket, Key, Body: createReadStream(" + JSON.stringify(localFilename) + ") },",
    "  partSize: 64 * 1024 * 1024,",
    "  leavePartsOnError: false,",
    "}).done();",
    "",
    "// Confirm immediately with HeadObject (listings lag writes by a few seconds)",
    "const head = await s3.send(new HeadObjectCommand({ Bucket, Key }));",
    "const link = await getSignedUrl(s3, new GetObjectCommand({ Bucket, Key }), { expiresIn: 3600 });",
    "// Always delete one key at a time (DeleteObjectsCommand is unsupported in JS SDK):",
    "// await s3.send(new DeleteObjectCommand({ Bucket, Key }));",
  ].join("\n");

  const duckQuery =
    duckKind === "parquet"
      ? `SELECT * FROM read_parquet(${sqlString(`s3://${bucket}/${targetKey}`)}) LIMIT 20;`
      : duckKind === "csv"
        ? `SELECT * FROM read_csv(${sqlString(`s3://${bucket}/${targetKey}`)}) LIMIT 20;`
        : duckKind === "json"
          ? `SELECT * FROM read_json_auto(${sqlString(`s3://${bucket}/${targetKey}`)}) LIMIT 20;`
          : `SELECT * FROM read_parquet(${sqlString(`s3://${bucket}/${targetPrefix}*.parquet`)}) LIMIT 20;`;

  const duckdb = [
    "INSTALL httpfs;",
    "LOAD httpfs;",
    "",
    "CREATE SECRET shelby (",
    "    TYPE s3,",
    "    KEY_ID getenv('SHELBY_ACCESS_KEY_ID'),",
    "    SECRET getenv('SHELBY_SECRET_ACCESS_KEY'),",
    "    REGION 'default',",
    `    ENDPOINT ${sqlString(endpointHost)},`,
    "    URL_STYLE 'path'",
    ");",
    "SET s3_uploader_max_parts_per_file = 3000;",
    "",
    duckQuery,
  ].join("\n");

  const rcloneRemoteTarget = targetPrefix
    ? `shelby:${bucket}/${targetPrefix.replace(/\/+$/, "")}`
    : `shelby:${bucket}`;

  const rclone = [
    "# 1. Create remote (redirect to /dev/null so secrets stay out of terminal history)",
    "rclone config create shelby s3 \\",
    "  provider=Other \\",
    `  endpoint=${shellQuote(endpoint)} \\`,
    '  access_key_id="$SHELBY_ACCESS_KEY_ID" \\',
    '  secret_access_key="$SHELBY_SECRET_ACCESS_KEY" \\',
    "  region=default \\",
    "  force_path_style=true \\",
    "  chunk_size=10Mi \\",
    "  max_upload_parts=3000 >/dev/null",
    "",
    "# 2. Copy & verify (--checksum avoids unsupported server-side CopyObject mtime updates)",
    `rclone copy ./local-dir ${shellQuote(rcloneRemoteTarget)} --checksum --progress`,
    `rclone check ./local-dir ${shellQuote(rcloneRemoteTarget)} --one-way`,
    "# For byte-for-byte verification on multipart files, add --download",
  ].join("\n");

  const mcpCursor = JSON.stringify(
    {
      mcpServers: {
        shelby: {
          command: "npx",
          args: ["@shelby-protocol/mcp@latest", "--allow-dir", "/path/to/your/files"],
          env: {
            SHELBY_AGENT_KEY: "<your shelbyagent_ key from console.shelby.xyz>",
          },
        },
      },
    },
    null,
    2,
  );

  const mcpClaudeCode = [
    "# Save to user scope (~/.claude.json) — NEVER commit agent keys to project configs (requires Node >= 22.12)",
    "claude mcp add shelby --scope user \\",
    "  --env SHELBY_AGENT_KEY='${SHELBY_AGENT_KEY}' \\",
    "  -- npx @shelby-protocol/mcp@latest --allow-dir /path/to/your/files",
  ].join("\n");

  const mcpCodex = [
    "# ~/.codex/config.toml (requires Node >= 22.12)",
    "[mcp_servers.shelby]",
    'command = "npx"',
    'args = ["@shelby-protocol/mcp@latest", "--allow-dir", "/path/to/your/files"]',
    "startup_timeout_sec = 60",
    "",
    "[mcp_servers.shelby.env]",
    'SHELBY_AGENT_KEY = "<your shelbyagent_ key>"',
  ].join("\n");

  const mcpGeminiCli = JSON.stringify(
    {
      mcpServers: {
        shelby: {
          command: "npx",
          args: ["@shelby-protocol/mcp@latest", "--allow-dir", "/path/to/your/files"],
          env: {
            SHELBY_AGENT_KEY: "<your shelbyagent_ key>",
          },
        },
      },
    },
    null,
    2,
  );

  return {
    awsCli,
    python,
    javascript,
    duckdb,
    rclone,
    mcp: {
      cursor: mcpCursor,
      claudeCode: mcpClaudeCode,
      codex: mcpCodex,
      geminiCli: mcpGeminiCli,
    },
    recommendedTab: duckKind !== "generic" ? "duckdb" : "awsCli",
  };
}

/**
 * Generates targeted upload fallback commands when a file exceeds Vercel's 4 MiB cap
 * or the 187.5 GiB browser multipart ceiling.
 */
export function generateLargeUploadCommands(params: {
  bucket: string;
  key: string;
  localFileName: string;
  fileSizeBytes: number;
  endpoint?: string;
}): { awsCli: string; rclone: string; recommendedChunkMiB: number } {
  const endpoint = (params.endpoint || SHELBY_DEFAULT_ENDPOINT).replace(/\/+$/, "");
  const gib = 1024 * 1024 * 1024;
  const recommendedChunkMiB =
    params.fileSizeBytes > 180 * gib
      ? 512
      : params.fileSizeBytes > 25 * gib
        ? 64
        : 10;

  const awsCli = [
    `# Upload ${params.localFileName} directly to Shelby (${recommendedChunkMiB} MiB parts, <= 3,000 parts)`,
    `aws configure set s3.multipart_chunksize ${recommendedChunkMiB}MB --profile shelby`,
    `aws s3 cp ${shellQuote(`./${params.localFileName}`)} ${shellQuote(`s3://${params.bucket}/${params.key}`)} --profile shelby`,
  ].join("\n");

  const rclone = [
    `# Or upload with rclone (auto-scales parts within Shelby's 3,000-part limit)`,
    `rclone copyto ${shellQuote(`./${params.localFileName}`)} ${shellQuote(`shelby:${params.bucket}/${params.key}`)} \\`,
    `  --s3-endpoint ${shellQuote(endpoint)} --s3-region default --s3-force-path-style \\`,
    `  --s3-chunk-size ${recommendedChunkMiB}Mi --s3-max-upload-parts 3000 --checksum --progress`,
  ].join("\n");

  return { awsCli, rclone, recommendedChunkMiB };
}
