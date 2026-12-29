import type { NextRequest } from "next/server";

import { assertStudioAccess } from "@/lib/shelby/auth";
import { listReachableBuckets } from "@/lib/shelby/client";
import { errorResponse, jsonNoStore } from "@/lib/shelby/errors";

export const runtime = "nodejs";

export async function GET(request: NextRequest): Promise<Response> {
  const denied = await assertStudioAccess();
  if (denied) return denied;

  try {
    const bypassCache = request.nextUrl.searchParams.get("refresh") === "1";
    const result = await listReachableBuckets({ bypassCache });
    return jsonNoStore(result);
  } catch (err) {
    return errorResponse(err);
  }
}
