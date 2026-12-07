import { NextResponse } from "next/server";
import {
  completeOpenRouterJsonString,
  getOpenRouterConfig,
  isOpenRouterConfigured,
} from "@/lib/ai/openrouter-client";
import { resolveOpenRouterModelId } from "@/lib/ai/openrouter-models";
import { authorizeStoreGateway } from "@/lib/store-gateway/authorize";
import { ApiError, apiErrorResponse } from "@/lib/http/api-error";
import { readJsonBody } from "@/lib/http/read-body";

export const runtime = "nodejs";

const COMPLETE_JSON_BODY_LIMIT = 256_000;

/** Lorraine Beauté — JSON completion via same OpenRouter / Gemini stack as ViLATECH AI chat. */
export async function POST(req: Request) {
  const denied = authorizeStoreGateway(req);
  if (denied) return denied;

  if (!isOpenRouterConfigured()) {
    return NextResponse.json({ error: "OpenRouter not configured on ViLATECH AI" }, { status: 503 });
  }

  let body: { system?: string; user?: string };
  try {
    const raw = await readJsonBody(req, COMPLETE_JSON_BODY_LIMIT);
    body =
      raw && typeof raw === "object"
        ? (raw as { system?: string; user?: string })
        : {};
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) {
      return apiErrorResponse(error);
    }
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body.system || !body.user) {
    return NextResponse.json({ error: "system and user required" }, { status: 400 });
  }

  try {
    const config = getOpenRouterConfig();
    const raw = await completeOpenRouterJsonString(config, body.system, body.user);
    return NextResponse.json({
      raw,
      model: resolveOpenRouterModelId(),
      poweredBy: "ViLATECH AI · Gemini 2.5 Flash",
    });
  } catch {
    return NextResponse.json({ error: "Completion failed" }, { status: 502 });
  }
}
