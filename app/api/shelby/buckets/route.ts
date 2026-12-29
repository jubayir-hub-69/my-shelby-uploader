import type { NextRequest } from "next/server";

import { assertStudioAccess } from "@/lib/shelby/auth";
import {
  listReachableBuckets,
  requireRequestShelbyContext,
  type RequestShelbyContext,
} from "@/lib/shelby/client";
import { errorResponse, jsonNoStore } from "@/lib/shelby/errors";

export const runtime = "nodejs";

export async function GET(request: NextRequest): Promise<Response> {
  const denied = await assertStudioAccess();
  if (denied) return denied;

  let ctx: RequestShelbyContext | null = null;
  try {
    ctx = await requireRequestShelbyContext();
    const bypassCache = request.nextUrl.searchParams.get("refresh") === "1";
    const result = await listReachableBuckets(ctx, { bypassCache });
    return jsonNoStore(result);
  } catch (err) {
    return errorResponse(err, ctx?.credentials);
  }
}
