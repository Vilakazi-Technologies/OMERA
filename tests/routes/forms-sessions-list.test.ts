import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-identity", () => ({
  requireIdentity: vi.fn(),
  isClerkUserId: (userId: string) => userId.startsWith("user_"),
}));
vi.mock("@/lib/limits/rate-limit", () => ({
  allowRequest: vi.fn(() => true),
}));
vi.mock("@/lib/db/form-sessions", () => ({
  listFormSessions: vi.fn(),
  applyAnswerPatch: vi.fn(),
  deleteFormSession: vi.fn(),
  getFormSession: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: vi.fn(),
}));
import { requireIdentity } from "@/lib/auth/require-identity";
import { allowRequest } from "@/lib/limits/rate-limit";
import { listFormSessions } from "@/lib/db/form-sessions";
import { GET } from "@/app/api/forms/sessions/route";

beforeEach(() => {
  vi.mocked(allowRequest).mockReturnValue(true);
  vi.mocked(requireIdentity).mockResolvedValue({
    userId: "omera-user-1",
    authUserId: "auth-1",
  } as never);
  vi.mocked(listFormSessions).mockResolvedValue([] as never);
});

it("the_list_returns_the_users_sessions", async () => {
  const response = await GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({ sessions: [] });
  expect(vi.mocked(listFormSessions)).toHaveBeenCalledWith("omera-user-1");
  expect(vi.mocked(allowRequest)).toHaveBeenCalledWith(
    "forms-list:omera-user-1",
    120,
    60_000,
  );
});

it("the_list_is_rate_limited", async () => {
  vi.mocked(allowRequest).mockReturnValue(false);
  const response = await GET();
  expect(response.status).toBe(429);
  expect(await response.json()).toStrictEqual({ error: "RATE_LIMITED" });
  expect(vi.mocked(listFormSessions)).not.toHaveBeenCalled();
});

it("a_clerk_fallback_identity_fails_closed_on_the_list", async () => {
  vi.mocked(requireIdentity).mockResolvedValueOnce({
    userId: "user_clerkfallback1",
    authUserId: "user_clerkfallback1",
  } as never);
  const response = await GET();
  expect(response.status).toBe(503);
  expect(await response.json()).toStrictEqual({
    error: "SERVICE_UNAVAILABLE",
  });
  expect(vi.mocked(listFormSessions)).not.toHaveBeenCalled();
});
