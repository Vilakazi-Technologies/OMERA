import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse } from "@/lib/http/api-error";
import { requireIdentity } from "@/lib/auth/require-identity";
import { requireRequestOrigin } from "@/lib/auth/request-origin";
import { getConversation, insertMessage } from "@/lib/db/conversations";
import { isSupabaseConfigured } from "@/lib/supabase/admin";
import {
  createMessageSchema,
  parseWithSchema,
  readConversationJson,
} from "@/lib/http/conversation-request";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Params) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Supabase not configured" },
      { status: 503 },
    );
  }
  try {
    const identity = await requireIdentity();
    requireRequestOrigin(req);
    const { id } = await params;
    const conversation = await getConversation(id, identity.userId);
    if (!conversation) throw new ApiError("NOT_FOUND", 404);

    const body = parseWithSchema(
      createMessageSchema,
      await readConversationJson(req),
    );

    const message = await insertMessage(id, body.role, body.content);
    return NextResponse.json({ message });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
