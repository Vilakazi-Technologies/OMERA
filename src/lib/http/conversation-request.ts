import { z } from "zod";
import { ApiError } from "@/lib/http/api-error";
import { readJsonBody } from "@/lib/http/read-body";

/**
 * Read a bounded JSON body for conversation writes. Malformed JSON maps to
 * INVALID_REQUEST (400); an oversize body keeps readJsonBody's
 * REQUEST_TOO_LARGE (413).
 */
export async function readConversationJson(request: Request): Promise<unknown> {
  try {
    return await readJsonBody(request);
  } catch (error) {
    if (error instanceof ApiError && error.code === "INVALID_JSON") {
      throw new ApiError("INVALID_REQUEST", 400);
    }
    throw error;
  }
}

export function parseWithSchema<T>(
  schema: z.ZodType<T>,
  raw: unknown,
): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ApiError("INVALID_REQUEST", 400);
  return parsed.data;
}

export const createConversationSchema = z
  .object({
    mode: z.enum(["chat", "form"]).optional(),
    title: z.string().trim().max(200).optional(),
  })
  .strict();

export const createMessageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string().refine((text) => {
      const trimmed = text.trim();
      return trimmed.length >= 1 && trimmed.length <= 100_000;
    }),
  })
  .strict();

export const patchConversationSchema = z
  .object({
    title: z.string().trim().max(200).optional(),
  })
  .strict();
