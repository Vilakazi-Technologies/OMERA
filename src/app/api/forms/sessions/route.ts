import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse } from "@/lib/http/api-error";
import {
  isClerkUserId,
  requireIdentity,
} from "@/lib/auth/require-identity";
import { allowRequest } from "@/lib/limits/rate-limit";
import { listFormSessions } from "@/lib/db/form-sessions";
import { toClientSession } from "@/app/api/forms/sessions/[id]/route";

export async function GET() {
  try {
    const identity = await requireIdentity();
    if (isClerkUserId(identity.userId)) {
      throw new ApiError("SERVICE_UNAVAILABLE", 503);
    }
    if (!allowRequest(`forms-list:${identity.userId}`, 120, 60_000)) {
      throw new ApiError("RATE_LIMITED", 429);
    }
    const sessions = await listFormSessions(identity.userId);
    return NextResponse.json({ sessions: sessions.map(toClientSession) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
