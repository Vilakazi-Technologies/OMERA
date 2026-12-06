import { NextResponse } from "next/server";
import { buildModelCatalog } from "@/lib/ai/model-catalog";
import { resolveChatProvider } from "@/lib/ai/chat-runtime";
import {
  databaseReachable,
  overallStatus,
  xavaniHealth,
} from "@/lib/health/status";
import { getSupabaseAdmin, isSupabaseConfigured } from "@/lib/supabase/admin";
import { isGoogleWebSearchConfigured } from "@/lib/search/google-custom-search";

export const runtime = "nodejs";

/** Hard bound on the database reachability probe. */
const DB_TIMEOUT_MS = 8000;

export async function GET() {
  const xavani = xavaniHealth();
  const dbConfigured = isSupabaseConfigured();
  let dbReachable: boolean | null = null;
  if (dbConfigured) {
    dbReachable = await databaseReachable(async () => {
      const admin = getSupabaseAdmin();
      // Real GET, not a HEAD count probe: HEAD returns 204/no-error even
      // when the table is missing from the schema cache (PGRST205 on GET).
      const { error } = await admin
        .from("omera_conversations")
        .select("id")
        .limit(1);
      if (error) throw error;
    }, DB_TIMEOUT_MS);
  }
  const database = { configured: dbConfigured, reachable: dbReachable };
  const catalog = buildModelCatalog();
  const primary = catalog.models.find((m) => m.kind === "primary");
  return NextResponse.json({
    status: overallStatus({ xavani, database }),
    service: "omera",
    chat: {
      ...xavani,
      provider: resolveChatProvider(),
      primaryModel: primary?.id ?? null,
      primaryLabel: primary?.label ?? null,
    },
    voice: {
      configured: Boolean(
        process.env.LELAPA_API_KEY?.trim() ||
          process.env.OPENROUTER_API_KEY?.trim(),
      ),
    },
    webResearch: {
      configured: isGoogleWebSearchConfigured(),
      provider: "google-custom-search",
    },
    forms: {
      storage: dbConfigured,
      ai: catalog.provider !== "unconfigured",
    },
    csvInsights: {
      available: catalog.provider !== "unconfigured",
      formats: ["csv", "xlsx"],
    },
    database,
  });
}
