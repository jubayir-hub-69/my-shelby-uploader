import { z } from "zod";

import {
  clearSessionCookieHeader,
  createSessionCookieHeader,
  getAuthStatus,
  verifyPasscode,
} from "@/lib/shelby/auth";
import { errorResponse, jsonNoStore } from "@/lib/shelby/errors";

export const runtime = "nodejs";

const loginSchema = z.object({
  token: z.string().min(1, "Passcode is required"),
});

export async function GET(): Promise<Response> {
  try {
    const status = await getAuthStatus();
    return jsonNoStore(status);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const body: unknown = await request.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "INVALID_REQUEST",
            message: parsed.error.issues[0]?.message ?? "Passcode is required.",
            status: 400,
          },
        },
        { status: 400 },
      );
    }

    const current = await getAuthStatus();
    if (!current.authRequired) {
      return jsonNoStore(current);
    }

    if (!verifyPasscode(parsed.data.token)) {
      return jsonNoStore(
        {
          error: {
            code: "INVALID_PASSCODE",
            message: "Invalid workspace passcode.",
            status: 401,
          },
        },
        { status: 401 },
      );
    }

    const cookieHeader = createSessionCookieHeader();
    return jsonNoStore(
      { ...current, authenticated: true },
      { status: 200, headers: { "Set-Cookie": cookieHeader } },
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(): Promise<Response> {
  try {
    const current = await getAuthStatus();
    const clearCookie = clearSessionCookieHeader();
    return jsonNoStore(
      { ...current, authenticated: !current.authRequired },
      { status: 200, headers: { "Set-Cookie": clearCookie } },
    );
  } catch (err) {
    return errorResponse(err);
  }
}
