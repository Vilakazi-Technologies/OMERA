import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-identity", () => ({
  requireIdentity: vi.fn(),
  isClerkUserId: (userId: string) => userId.startsWith("user_"),
}));
vi.mock("@/lib/limits/rate-limit", () => ({
  allowRequest: vi.fn(() => true),
}));
vi.mock("@/lib/auth/request-origin", () => ({
  requireRequestOrigin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: vi.fn(),
}));
vi.mock("@/lib/db/form-sessions", () => ({
  applyAnswerPatch: vi.fn(),
  deleteFormSession: vi.fn(),
  getFormSession: vi.fn(),
}));
import { requireIdentity } from "@/lib/auth/require-identity";
import { allowRequest } from "@/lib/limits/rate-limit";
import { requireRequestOrigin } from "@/lib/auth/request-origin";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  applyAnswerPatch,
  deleteFormSession,
  getFormSession,
  type FormSessionRecord,
} from "@/lib/db/form-sessions";
import { DELETE, GET, PATCH } from "@/app/api/forms/sessions/[id]/route";

const SESSION_ID = "session-1";

function stored(): FormSessionRecord {
  return {
    id: SESSION_ID,
    fileName: "form.pdf",
    storagePath: "omera-user-1/session-1/form.pdf",
    fields: [
      {
        id: "full_name",
        label: "Full name",
        type: "text",
        required: true,
        prompt: "What is your full name?",
        kind: "text",
      },
      {
        id: "method",
        label: "Contact method",
        type: "text",
        required: false,
        prompt: "How should we contact you?",
        kind: "choice",
        options: ["Email", "Phone"],
      },
      {
        id: "permission",
        label: "Permission",
        type: "text",
        required: false,
        prompt: "May we contact you?",
        kind: "checkbox",
      },
    ],
    currentIndex: 0,
    languageId: "eng",
    documentSha256: "abc",
    documentKind: "acroform",
    revision: 3,
    status: "in_progress",
    brief: null,
  };
}

function patchRequest(body: unknown): Request {
  return new Request(`https://omera.example/api/forms/sessions/${SESSION_ID}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.mocked(allowRequest).mockReturnValue(true);
  vi.mocked(requireIdentity).mockResolvedValue({
    userId: "omera-user-1",
    authUserId: "auth-1",
  } as never);
  vi.mocked(requireRequestOrigin).mockReturnValue(undefined);
  vi.mocked(getFormSession).mockResolvedValue(stored());
  vi.mocked(applyAnswerPatch).mockImplementation(
    async (_id, _user, patch) =>
      ({ ...stored(), fields: patch.fields, revision: patch.revision }) as never,
  );
});

it("an_unknown_answer_id_returns_400", async () => {
  const response = await PATCH(
    patchRequest({ answers: { invented: "x" }, revision: 3 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toStrictEqual({ error: "UNKNOWN_ANSWER_ID" });
  expect(vi.mocked(applyAnswerPatch)).not.toHaveBeenCalled();
});

it("an_incremental_save_without_required_values_succeeds", async () => {
  const response = await PATCH(
    patchRequest({ answers: { method: "Email" }, revision: 3 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { revision: number };
  expect(body.revision).toBe(4);
  expect(vi.mocked(applyAnswerPatch)).toHaveBeenCalledWith(
    SESSION_ID,
    "omera-user-1",
    expect.objectContaining({ revision: 4 }),
    { expectedRevision: 3 },
  );
});

it("an_invalid_choice_returns_400", async () => {
  const response = await PATCH(
    patchRequest({
      answers: { full_name: "Thendo", method: "Carrier pigeon" },
      revision: 3,
    }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toStrictEqual({ error: "INVALID_CHOICE" });
  expect(vi.mocked(applyAnswerPatch)).not.toHaveBeenCalled();
});

it("a_stale_revision_returns_409", async () => {
  const response = await PATCH(
    patchRequest({ answers: { full_name: "Thendo" }, revision: 2 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(response.status).toBe(409);
  expect(await response.json()).toStrictEqual({ error: "REVISION_CONFLICT" });
  expect(vi.mocked(applyAnswerPatch)).not.toHaveBeenCalled();
});

it("a_patch_on_a_completed_session_reopens_review", async () => {
  vi.mocked(getFormSession).mockResolvedValueOnce({
    ...stored(),
    status: "completed",
  });
  const response = await PATCH(
    patchRequest({ answers: { full_name: "Thendo" }, revision: 3 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(response.status).toBe(200);
  expect(vi.mocked(applyAnswerPatch)).toHaveBeenCalledWith(
    SESSION_ID,
    "omera-user-1",
    expect.objectContaining({ revision: 4, status: "review" }),
    { expectedRevision: 3 },
  );
});

it("two_sequential_patches_with_the_same_revision_second_conflicts", async () => {
  let current = stored();
  vi.mocked(getFormSession).mockImplementation(async () => current);
  vi.mocked(applyAnswerPatch).mockImplementation(
    async (_id, _user, patch, opts) => {
      // Simulate the CAS the db layer now enforces atomically.
      if (
        opts &&
        typeof opts === "object" &&
        "expectedRevision" in opts &&
        opts.expectedRevision !== current.revision
      ) {
        throw Object.assign(new Error("REVISION_CONFLICT"), {
          code: "REVISION_CONFLICT",
          status: 409,
        });
      }
      current = {
        ...current,
        fields: patch.fields,
        revision: patch.revision,
      };
      return current as never;
    },
  );
  const first = await PATCH(
    patchRequest({ answers: { full_name: "Thendo" }, revision: 3 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(first.status).toBe(200);
  expect(vi.mocked(applyAnswerPatch)).toHaveBeenCalledWith(
    SESSION_ID,
    "omera-user-1",
    expect.objectContaining({ revision: 4 }),
    { expectedRevision: 3 },
  );
  const second = await PATCH(
    patchRequest({ answers: { full_name: "Second" }, revision: 3 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(second.status).toBe(409);
  expect(await second.json()).toStrictEqual({ error: "REVISION_CONFLICT" });
});

it("another_users_session_returns_404", async () => {
  // The scoped lookup for another user finds nothing: existence is not leaked.
  vi.mocked(getFormSession).mockResolvedValueOnce(null);
  const response = await GET(
    new Request(`https://omera.example/api/forms/sessions/${SESSION_ID}`),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(response.status).toBe(404);
  expect(vi.mocked(getFormSession)).toHaveBeenCalledWith(
    SESSION_ID,
    "omera-user-1",
  );
});

it("a_deletion_removes_the_owned_objects", async () => {
  const removed: string[][] = [];
  let attempts = 0;
  vi.mocked(deleteFormSession).mockResolvedValueOnce({
    deleted: true,
    storagePath: "omera-user-1/session-1/form.pdf",
  });
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          removed.push(paths);
          attempts += 1;
          // A transient object failure is retried before giving up.
          return attempts === 1 ? { error: new Error("flaky") } : { error: null };
        },
      }),
    },
  } as never);
  const response = await DELETE(
    new Request(`https://omera.example/api/forms/sessions/${SESSION_ID}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({ deleted: true });
  expect(removed).toEqual([
    ["omera-user-1/session-1/form.pdf"],
    ["omera-user-1/session-1/form.pdf"],
  ]);
});

it("a_registration_answer_is_paired_with_the_legal_name_server_side", async () => {
  vi.mocked(getFormSession).mockResolvedValueOnce({
    ...stored(),
    fields: [
      {
        id: "reg",
        label: "Company registration",
        type: "text",
        required: true,
        prompt: "What is your company registration number?",
        kind: "text",
      },
    ],
  });
  const response = await PATCH(
    patchRequest({ answers: { reg: "2020/123456/07" }, revision: 3 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(response.status).toBe(200);
  const patch = vi.mocked(applyAnswerPatch).mock.calls[0][2];
  expect(patch.fields[0]?.value).toBe(
    "2020/123456/07, MPETHWA TECHNOLOGIES (Pty) Ltd",
  );
});

it("a_non_integer_or_string_current_index_returns_400", async () => {
  for (const currentIndex of ["2", 1.5, -1, null]) {
    const response = await PATCH(
      patchRequest({
        answers: { full_name: "Thendo" },
        revision: 3,
        currentIndex,
      }),
      { params: Promise.resolve({ id: SESSION_ID }) },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toStrictEqual({
      error: "INVALID_REQUEST",
    });
  }
  expect(vi.mocked(applyAnswerPatch)).not.toHaveBeenCalled();
});

it("a_clerk_fallback_identity_fails_closed_on_read_patch_and_delete", async () => {
  vi.mocked(requireIdentity).mockResolvedValue({
    userId: "user_clerkfallback1",
    authUserId: "user_clerkfallback1",
  } as never);
  const read = await GET(
    new Request(`https://omera.example/api/forms/sessions/${SESSION_ID}`),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(read.status).toBe(503);
  expect(await read.json()).toStrictEqual({
    error: "SERVICE_UNAVAILABLE",
  });
  const patch = await PATCH(
    patchRequest({ answers: { full_name: "Thendo" }, revision: 3 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(patch.status).toBe(503);
  const del = await DELETE(
    new Request(`https://omera.example/api/forms/sessions/${SESSION_ID}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(del.status).toBe(503);
  expect(vi.mocked(applyAnswerPatch)).not.toHaveBeenCalled();
  expect(vi.mocked(deleteFormSession)).not.toHaveBeenCalled();
});

it("patch_and_delete_are_rate_limited", async () => {
  vi.mocked(allowRequest).mockReturnValue(false);
  const patch = await PATCH(
    patchRequest({ answers: { full_name: "Thendo" }, revision: 3 }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(patch.status).toBe(429);
  expect(await patch.json()).toStrictEqual({ error: "RATE_LIMITED" });
  expect(vi.mocked(allowRequest)).toHaveBeenCalledWith(
    "forms-patch:omera-user-1",
    300,
    60_000,
  );
  expect(vi.mocked(applyAnswerPatch)).not.toHaveBeenCalled();

  vi.mocked(allowRequest).mockReturnValue(false);
  const del = await DELETE(
    new Request(`https://omera.example/api/forms/sessions/${SESSION_ID}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  expect(del.status).toBe(429);
  expect(vi.mocked(allowRequest)).toHaveBeenCalledWith(
    "forms-delete:omera-user-1",
    30,
    60_000,
  );
  expect(vi.mocked(deleteFormSession)).not.toHaveBeenCalled();
});

it("a_failed_object_removal_after_retries_logs_name_only_and_502s", async () => {
  vi.mocked(deleteFormSession).mockResolvedValueOnce({
    deleted: true,
    storagePath: "omera-user-1/session-1/form.pdf",
  });
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    storage: {
      from: () => ({
        remove: async () => ({ error: new Error("SECRET_REMOVE_9x") }),
      }),
    },
  } as never);
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const response = await DELETE(
      new Request(`https://omera.example/api/forms/sessions/${SESSION_ID}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: SESSION_ID }) },
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toStrictEqual({
      error: "OBJECT_DELETE_FAILED",
    });
    expect(spy).toHaveBeenCalledWith(
      "[forms/session] OBJECT_DELETE_FAILED",
      "Error",
    );
    expect(spy.mock.calls.flat().map(String).join(" ")).not.toContain(
      "SECRET_REMOVE_9x",
    );
  } finally {
    spy.mockRestore();
  }
});
