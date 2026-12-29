import { connection } from "next/server";

import { WorkspaceShell } from "@/components/workspace/WorkspaceShell";
import { getAuthStatus } from "@/lib/shelby/auth";
import { getRuntimeCapabilities } from "@/lib/shelby/env";
import { getSessionStatus } from "@/lib/shelby/session";

export default async function HomePage() {
  // Opt into request-time rendering so encrypted BYOK cookies & runtime env vars are always fresh
  await connection();

  const [initialSession, initialAuth, capabilities] = await Promise.all([
    getSessionStatus(),
    getAuthStatus(),
    Promise.resolve(getRuntimeCapabilities()),
  ]);

  return (
    <WorkspaceShell
      initialSession={initialSession}
      initialAuth={initialAuth}
      capabilities={capabilities}
    />
  );
}
