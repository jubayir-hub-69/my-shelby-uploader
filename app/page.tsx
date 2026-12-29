import { connection } from "next/server";

import { WorkspaceShell } from "@/components/workspace/WorkspaceShell";
import { getAuthStatus } from "@/lib/shelby/auth";
import {
  getRuntimeCapabilities,
  getShelbyEnvDiagnostics,
} from "@/lib/shelby/env";

export default async function HomePage() {
  // Opt into request-time rendering so Docker/Node deployments always read live runtime env vars
  await connection();

  const [initialAuth, capabilities, envDiag] = await Promise.all([
    getAuthStatus(),
    Promise.resolve(getRuntimeCapabilities()),
    Promise.resolve(getShelbyEnvDiagnostics()),
  ]);

  return (
    <WorkspaceShell
      initialAuth={initialAuth}
      capabilities={capabilities}
      initialBucket={envDiag.bucketName ?? ""}
      endpoint={envDiag.endpoint}
      configured={envDiag.configured}
    />
  );
}
