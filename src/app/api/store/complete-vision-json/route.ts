import { NextResponse } from "next/server";
import {
  completeOpenRouterVisionJsonString,
  getOpenRouterVisionConfig,
  isOpenRouterConfigured,
} from "@/lib/ai/openrouter-client";
import { authorizeStoreGateway } from "@/lib/store-gateway/authorize";
import { ApiError, apiErrorResponse } from "@/lib/http/api-error";
import { readJsonBody } from "@/lib/http/read-body";

export const runtime = "nodejs";

const COMPLETE_VISION_JSON_BODY_LIMIT = 8_000_000;

/** Lorraine Beauté skin scan — vision + JSON via ViLATECH AI OpenRouter. */
export async function POST(req: Request) {
  const denied = authorizeStoreGateway(req);
  if (denied) return denied;

  if (!isOpenRouterConfigured()) {
    return NextResponse.json({ error: "OpenRouter not configured on ViLATECH AI" }, { status: 503 });
  }

  let body: { system?: string; user?: string; imageDataUrl?: string };
  try {
    const raw = await readJsonBody(
      req,
      COMPLETE_VISION_JSON_BODY_LIMIT,
    );
    body =
      raw && typeof raw === "object"
        ? (raw as { system?: string; user?: string; imageDataUrl?: string })
        : {};
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) {
      return apiErrorResponse(error);
    }
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body.system || !body.user || !body.imageDataUrl) {
    return NextResponse.json({ error: "system, user, and imageDataUrl required" }, { status: 400 });
  }

  try {
    const config = getOpenRouterVisionConfig();
    const raw = await completeOpenRouterVisionJsonString(
      config,
      body.system,
      body.user,
      body.imageDataUrl
    );
    return NextResponse.json({
      raw,
      model: config.model,
      poweredBy: config.model.includes("flash-lite")
        ? "ViLATECH AI · Gemini 2.5 Flash Lite"
        : "ViLATECH AI · Gemini 2.5 Flash",
    });
  } catch (err) {
    console.error(
      "[complete-vision-json] vision completion failed",
      err instanceof Error ? err.name : "UnknownError",
    );
    return NextResponse.json({ error: "Vision completion failed" }, { status: 502 });
  }
}
