"use client";

import {
  AlertTriangle,
  Bot,
  Code2,
  Database,
  Download,
  ExternalLink,
  FolderSync,
  Info,
  KeyRound,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Terminal,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { cn } from "@/lib/shelby/cn";
import { generateIntegrationSnippets } from "@/lib/shelby/snippets";
import type { SnippetBundle, SnippetContext } from "@/lib/shelby/types";
import { validateUploadKey } from "@/lib/shelby/validation";

import { CodeBlock } from "./CodeBlock";

export interface IntegrationViewProps {
  bucket: string;
  endpoint: string;
  context: SnippetContext;
  onContextChange: (ctx: SnippetContext) => void;
  onNotify: (toast: {
    kind: "success" | "info" | "warning" | "danger";
    title: string;
    description?: string;
  }) => void;
}

type IntegrationTabId = SnippetBundle["recommendedTab"];
type McpClientId = keyof SnippetBundle["mcp"];

interface TabMeta {
  id: IntegrationTabId;
  label: string;
  shortLabel: string;
  language: string;
  title: string;
  icon: typeof Terminal;
  notes: string[];
}

const INTEGRATION_TABS: TabMeta[] = [
  {
    id: "awsCli",
    label: "AWS CLI v2",
    shortLabel: "AWS CLI v2",
    language: "bash",
    title: "AWS CLI v2 — Shelby Profile & Operations",
    icon: Terminal,
    notes: [
      "Sets region='default', addressing_style=path, 10MB multipart chunksize, and request_checksum_calculation=when_required (avoids unsupported aws-chunked streaming).",
      "Shelby does not support server-side CopyObject: aws s3 mv and Shelby-to-Shelby cp return 501 NotImplemented.",
    ],
  },
  {
    id: "python",
    label: "Python (boto3)",
    shortLabel: "Python",
    language: "python",
    title: "Python (boto3) — Shelby S3 Client & Presign",
    icon: Code2,
    notes: [
      "Uses addressing_style='path' and request_checksum_calculation='when_required' in botocore Config.",
      "64 MiB TransferConfig chunks stay well within Shelby's 3,000-part limit (~187.5 GiB per file) and avoid 10 MiB minimum part amplification.",
    ],
  },
  {
    id: "javascript",
    label: "JavaScript (AWS SDK v3)",
    shortLabel: "JS SDK v3",
    language: "typescript",
    title: "Node.js / TypeScript (@aws-sdk/client-s3)",
    icon: Code2,
    notes: [
      "responseChecksumValidation: 'WHEN_REQUIRED' is mandatory — omitting it causes presigned GET URLs to fail with 501 NotImplemented.",
      "Always delete one key at a time with DeleteObjectCommand (DeleteObjectsCommand fails with plain-text 404 in AWS JS SDK).",
    ],
  },
  {
    id: "duckdb",
    label: "DuckDB (httpfs)",
    shortLabel: "DuckDB",
    language: "sql",
    title: "DuckDB — Zero-Download S3 Query (httpfs)",
    icon: Database,
    notes: [
      "Uses official Shelby CREATE SECRET syntax with URL_STYLE 'path' and REGION 'default' (no SCOPE clause needed).",
      "Reads Parquet, CSV, and JSONL directly over HTTP 206 Range requests without downloading whole datasets.",
    ],
  },
  {
    id: "rclone",
    label: "rclone",
    shortLabel: "rclone",
    language: "bash",
    title: "rclone — Bulk Dataset Sync & Integrity Check",
    icon: FolderSync,
    notes: [
      "Redirects rclone config create output to /dev/null so credentials stay out of terminal scrollback.",
      "Uses --checksum to avoid unsupported server-side mtime CopyObject updates; add --download to verify multipart objects byte-for-byte.",
    ],
  },
  {
    id: "mcp",
    label: "Shelby MCP (@shelby-protocol/mcp)",
    shortLabel: "Shelby MCP",
    language: "json",
    title: "Shelby MCP Server Configuration",
    icon: Bot,
    notes: [
      "Requires Node.js >= 22.12 and a scoped Agent Key (shelbyagent_…) created under Integrations in console.shelby.xyz.",
    ],
  },
];

const MCP_CLIENTS: Array<{
  id: McpClientId;
  label: string;
  language: string;
  filePath: string;
}> = [
  {
    id: "cursor",
    label: "Cursor",
    language: "json",
    filePath: "~/.cursor/mcp.json",
  },
  {
    id: "claudeCode",
    label: "Claude Code",
    language: "bash",
    filePath: "~/.claude.json (--scope user)",
  },
  {
    id: "codex",
    label: "Codex",
    language: "toml",
    filePath: "~/.codex/config.toml",
  },
  {
    id: "geminiCli",
    label: "Gemini CLI",
    language: "json",
    filePath: "~/.gemini/settings.json",
  },
];

const SHELBY_SKILLS_INSTALL_CMD = "npx skills add shelby/shelby-skills";

const OS_KEYCHAIN_SNIPPET = `# macOS Keychain (store once, then omit the env block from your MCP config):
security add-generic-password -s shelby-mcp -a SHELBY_AGENT_KEY -w

# Linux Secret Service (libsecret / GNOME Keyring / KWallet):
secret-tool store --label="Shelby MCP" service shelby-mcp account SHELBY_AGENT_KEY`;

export function IntegrationView({
  bucket,
  endpoint,
  context,
  onContextChange,
  onNotify,
}: IntegrationViewProps): React.JSX.Element {
  const effectiveContext: SnippetContext = useMemo(
    () => ({
      ...context,
      bucket: context.bucket || bucket,
      endpoint: context.endpoint || endpoint,
    }),
    [context, bucket, endpoint],
  );

  const bundle = useMemo(
    () => generateIntegrationSnippets(effectiveContext),
    [effectiveContext],
  );

  // Start on bundle.recommendedTab until the user explicitly chooses a tab
  const [manualTab, setManualTab] = useState<IntegrationTabId | null>(null);
  const activeTab: IntegrationTabId = manualTab ?? bundle.recommendedTab;

  const [mcpClient, setMcpClient] = useState<McpClientId>("cursor");

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const mcpTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const keyValidation = effectiveContext.key?.trim()
    ? validateUploadKey(effectiveContext.key)
    : null;

  function selectTab(next: IntegrationTabId) {
    setManualTab(next);
  }

  function handleTabKeyDown(
    e: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") {
      nextIndex = (index + 1) % INTEGRATION_TABS.length;
    } else if (e.key === "ArrowLeft") {
      nextIndex = (index - 1 + INTEGRATION_TABS.length) % INTEGRATION_TABS.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = INTEGRATION_TABS.length - 1;
    }
    if (nextIndex !== null) {
      e.preventDefault();
      selectTab(INTEGRATION_TABS[nextIndex].id);
      tabRefs.current[nextIndex]?.focus();
    }
  }

  function handleMcpTabKeyDown(
    e: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") {
      nextIndex = (index + 1) % MCP_CLIENTS.length;
    } else if (e.key === "ArrowLeft") {
      nextIndex = (index - 1 + MCP_CLIENTS.length) % MCP_CLIENTS.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = MCP_CLIENTS.length - 1;
    }
    if (nextIndex !== null) {
      e.preventDefault();
      setMcpClient(MCP_CLIENTS[nextIndex].id);
      mcpTabRefs.current[nextIndex]?.focus();
    }
  }

  function handleUpdateKey(nextKey: string) {
    const filename = nextKey.trim()
      ? nextKey.trim().split("/").pop()
      : undefined;
    onContextChange({
      ...effectiveContext,
      key: nextKey,
      filename,
    });
  }

  function handleUpdatePrefix(nextPrefix: string) {
    onContextChange({
      ...effectiveContext,
      prefix: nextPrefix,
    });
  }

  function handleClearContext() {
    onContextChange({
      bucket: effectiveContext.bucket,
      endpoint: effectiveContext.endpoint,
      key: "",
      prefix: "",
      filename: undefined,
      contentType: undefined,
    });
  }

  function handleCopied(title: string) {
    onNotify({
      kind: "success",
      title: "Copied to clipboard",
      description: title,
    });
  }

  function handleCopyFailed() {
    onNotify({
      kind: "danger",
      title: "Copy failed",
      description: "Clipboard access was denied by the browser.",
    });
  }

  const activeTabMeta =
    INTEGRATION_TABS.find((t) => t.id === activeTab) ?? INTEGRATION_TABS[0];
  const activeMcpMeta =
    MCP_CLIENTS.find((c) => c.id === mcpClient) ?? MCP_CLIENTS[0];

  const activeNonMcpCode =
    activeTab === "awsCli"
      ? bundle.awsCli
      : activeTab === "python"
        ? bundle.python
        : activeTab === "javascript"
          ? bundle.javascript
          : activeTab === "duckdb"
            ? bundle.duckdb
            : activeTab === "rclone"
              ? bundle.rclone
              : "";

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight text-primary">
            Integrate &amp; MCP Snippets
          </h1>
          <p className="max-w-3xl text-sm text-secondary">
            Copy-ready, Shelby-Private-Beta-compliant commands for CLI, Python, Node.js, DuckDB,
            rclone, and AI coding agents via{" "}
            <code className="font-mono text-xs text-primary">@shelby-protocol/mcp</code>.
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-status-success-border bg-status-success-bg px-3 py-1 text-xs font-medium text-status-success">
          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
          Zero-Secret Output ($SHELBY_* env vars only)
        </span>
      </header>

      {/* Editable Target Key & Prefix Bar */}
      <section
        aria-label="Snippet target context"
        className="rounded-xl border border-border-subtle bg-surface-1 p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-secondary">
            <span>Target Bucket:</span>
            <code className="rounded bg-surface-2 px-2 py-0.5 font-mono font-semibold text-primary">
              {effectiveContext.bucket || "your-shelby-bucket"}
            </code>
            <span className="text-muted">·</span>
            <code className="rounded bg-surface-2 px-2 py-0.5 font-mono text-secondary">
              {effectiveContext.endpoint}
            </code>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleUpdateKey("datasets/train-0001.parquet")}
              className="rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-secondary transition-colors hover:border-border-default hover:text-primary"
            >
              Sample: .parquet
            </button>
            <button
              type="button"
              onClick={() => handleUpdateKey("evals/prompts.jsonl")}
              className="rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-secondary transition-colors hover:border-border-default hover:text-primary"
            >
              Sample: .jsonl
            </button>
            {(effectiveContext.key || effectiveContext.prefix) && (
              <button
                type="button"
                onClick={handleClearContext}
                className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-muted transition-colors hover:text-primary"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="snippet-target-key"
              className="block text-xs font-medium text-primary"
            >
              Target Object Key
            </label>
            <input
              id="snippet-target-key"
              type="text"
              value={effectiveContext.key ?? ""}
              onChange={(e) => handleUpdateKey(e.target.value)}
              placeholder="datasets/example.parquet"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={keyValidation && !keyValidation.ok ? "true" : undefined}
              className={cn(
                "w-full rounded-lg border bg-surface-2 px-3 py-2 font-mono text-sm text-primary placeholder:text-muted",
                keyValidation && !keyValidation.ok
                  ? "border-status-danger-border"
                  : "border-border-default",
              )}
            />
            {keyValidation && !keyValidation.ok ? (
              <p className="text-xs text-status-danger">{keyValidation.error}</p>
            ) : (
              <p className="text-[11px] text-muted">
                Tip: Parquet, CSV, or JSONL keys auto-generate typed DuckDB{" "}
                <code className="font-mono">httpfs</code> queries.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="snippet-target-prefix"
              className="block text-xs font-medium text-primary"
            >
              Target Folder Prefix
            </label>
            <input
              id="snippet-target-prefix"
              type="text"
              value={effectiveContext.prefix ?? ""}
              onChange={(e) => handleUpdatePrefix(e.target.value)}
              placeholder="datasets/v1/"
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-lg border border-border-default bg-surface-2 px-3 py-2 font-mono text-sm text-primary placeholder:text-muted"
            />
            <p className="text-[11px] text-muted">
              Used for <code className="font-mono">aws s3 ls</code>,{" "}
              <code className="font-mono">rclone copy</code>, and wildcard DuckDB globs.
            </p>
          </div>
        </div>
      </section>

      {/* Main 6-Tab Semantic Tablist */}
      <div className="space-y-4">
        <div
          role="tablist"
          aria-label="Integration tool snippets"
          className="flex gap-1 overflow-x-auto border-b border-border-subtle"
        >
          {INTEGRATION_TABS.map((tab, idx) => {
            const Icon = tab.icon;
            const isSelected = activeTab === tab.id;
            const isRecommendedDuckDb =
              tab.id === "duckdb" && bundle.recommendedTab === "duckdb";

            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`integration-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={`integration-panel-${tab.id}`}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => selectTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={cn(
                  "shelby-tab shelby-touch-target inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-3.5 py-2.5 text-sm font-medium transition-colors",
                  isSelected
                    ? "text-primary"
                    : "text-muted hover:text-primary",
                )}
              >
                <Icon
                  className={cn(
                    "h-4 w-4 shrink-0",
                    isSelected ? "text-accent-pink" : "text-muted",
                  )}
                  aria-hidden="true"
                />
                <span>{tab.label}</span>
                {isRecommendedDuckDb && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-status-success-border bg-status-success-bg px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-status-success">
                    <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                    Recommended
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Active Tabpanel */}
        <div
          id={`integration-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`integration-tab-${activeTab}`}
          className="space-y-4"
        >
          {activeTab !== "mcp" ? (
            <>
              <CodeBlock
                title={activeTabMeta.title}
                language={activeTabMeta.language}
                code={activeNonMcpCode}
                onCopied={handleCopied}
                onCopyFailed={handleCopyFailed}
              />

              <div className="rounded-xl border border-border-subtle bg-surface-1 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  <Info className="h-3.5 w-3.5 text-accent-coral" aria-hidden="true" />
                  Shelby Private Beta Notes
                </div>
                <ul className="mt-2 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-secondary">
                  {activeTabMeta.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </div>
            </>
          ) : (
            <div className="space-y-5">
              {/* Explicit Security Warning Banner */}
              <div
                role="region"
                aria-label="MCP Agent Key security warning"
                className="rounded-xl border border-status-warning-border bg-status-warning-bg p-4 text-sm text-status-warning"
              >
                <div className="flex items-start gap-3">
                  <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                  <div className="space-y-1.5">
                    <h2 className="font-semibold">
                      Security Rule: Home Directory or OS Keychain Only — Never Commit{" "}
                      <code className="font-mono">shelbyagent_</code> Keys
                    </h2>
                    <p className="text-xs leading-relaxed">
                      Always place <code className="font-mono">SHELBY_AGENT_KEY</code> in your user
                      home-directory MCP config (e.g.{" "}
                      <code className="font-mono">~/.cursor/mcp.json</code>,{" "}
                      <code className="font-mono">~/.claude.json</code>) or store it in your OS
                      keychain under service <code className="font-mono">shelby-mcp</code>. Never
                      commit <code className="font-mono">shelbyagent_</code> keys into
                      project-level repos (<code className="font-mono">.cursor/mcp.json</code>,{" "}
                      <code className="font-mono">.mcp.json</code>), and scope{" "}
                      <code className="font-mono">--allow-dir</code> to a dedicated folder.
                    </p>
                  </div>
                </div>
              </div>

              {/* Client Switcher (Cursor / Claude Code / Codex / Gemini CLI) */}
              <div className="space-y-3 rounded-xl border border-border-subtle bg-surface-1 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-primary">
                      Select AI Coding Client
                    </h2>
                    <p className="text-xs text-secondary">
                      Requires Node.js &ge; 22.12 and a scoped Agent Key from{" "}
                      <a
                        href="https://console.shelby.xyz"
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-accent-pink underline underline-offset-2"
                      >
                        console.shelby.xyz → Integrations
                      </a>
                      .
                    </p>
                  </div>

                  <div
                    role="tablist"
                    aria-label="MCP client configuration selector"
                    className="inline-flex flex-wrap rounded-lg border border-border-subtle bg-surface-2 p-1"
                  >
                    {MCP_CLIENTS.map((client, idx) => {
                      const selected = mcpClient === client.id;
                      return (
                        <button
                          key={client.id}
                          ref={(el) => {
                            mcpTabRefs.current[idx] = el;
                          }}
                          id={`mcp-client-tab-${client.id}`}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          aria-controls={`mcp-client-panel-${client.id}`}
                          tabIndex={selected ? 0 : -1}
                          onClick={() => setMcpClient(client.id)}
                          onKeyDown={(e) => handleMcpTabKeyDown(e, idx)}
                          className={cn(
                            "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                            selected
                              ? "bg-accent-pink text-accent-pink-ink"
                              : "text-secondary hover:bg-surface-3 hover:text-primary",
                          )}
                        >
                          {client.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  id={`mcp-client-panel-${activeMcpMeta.id}`}
                  role="tabpanel"
                  aria-labelledby={`mcp-client-tab-${activeMcpMeta.id}`}
                >
                  <CodeBlock
                    title={`${activeMcpMeta.label} — @shelby-protocol/mcp`}
                    language={activeMcpMeta.language}
                    fileHint={activeMcpMeta.filePath}
                    code={bundle.mcp[activeMcpMeta.id]}
                    onCopied={handleCopied}
                    onCopyFailed={handleCopyFailed}
                  />
                </div>
              </div>

              {/* Claude Desktop .mcpb + shelby-skills Row */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="flex flex-col justify-between gap-4 rounded-xl border border-border-subtle bg-surface-1 p-5">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 text-sm font-semibold text-primary">
                      <Download className="h-4 w-4 text-accent-pink" aria-hidden="true" />
                      Claude Desktop One-Click Extension (.mcpb)
                    </div>
                    <p className="text-xs leading-relaxed text-secondary">
                      Install Shelby directly into Claude Desktop using the official signed{" "}
                      <code className="font-mono text-primary">shelby.mcpb</code> bundle. Paste
                      your scoped <code className="font-mono text-primary">shelbyagent_</code> key
                      in Claude Desktop&apos;s extension settings.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <a
                      href="https://console.shelby.xyz/downloads/shelby.mcpb"
                      target="_blank"
                      rel="noreferrer"
                      className="shelby-touch-target inline-flex items-center gap-2 rounded-lg bg-accent-pink px-3.5 py-2 text-xs font-semibold text-accent-pink-ink transition-colors hover:bg-accent-pink-hover"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      Download shelby.mcpb
                    </a>
                    <a
                      href="https://console.shelby.xyz"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-secondary hover:text-primary"
                    >
                      Create Agent Key
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                </div>

                <div className="space-y-3 rounded-xl border border-border-subtle bg-surface-1 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-primary">
                      <Sparkles className="h-4 w-4 text-accent-coral" aria-hidden="true" />
                      Official Agent Skill (shelby/shelby-skills)
                    </div>
                    <a
                      href="https://github.com/shelby/shelby-skills"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-accent-pink hover:underline"
                    >
                      GitHub
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                  <p className="text-xs leading-relaxed text-secondary">
                    Teaches coding agents Shelby Private Beta S3 invariants (path-style,{" "}
                    <code className="font-mono">WHEN_REQUIRED</code> checksums, single-key deletes,
                    958-byte key limits).
                  </p>
                  <CodeBlock
                    title="Install shelby/shelby-skills"
                    language="bash"
                    code={SHELBY_SKILLS_INSTALL_CMD}
                    onCopied={handleCopied}
                    onCopyFailed={handleCopyFailed}
                  />
                </div>
              </div>

              {/* OS Keychain Secret Store Snippet */}
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-medium text-secondary">
                  <AlertTriangle className="h-3.5 w-3.5 text-status-warning" aria-hidden="true" />
                  <span>
                    Prefer OS Secret Store over plaintext config files (service{" "}
                    <code className="font-mono text-primary">shelby-mcp</code>):
                  </span>
                </div>
                <CodeBlock
                  title="OS Keychain Setup (shelby-mcp)"
                  language="bash"
                  code={OS_KEYCHAIN_SNIPPET}
                  onCopied={handleCopied}
                  onCopyFailed={handleCopyFailed}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
