import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: vi.fn(),
}));
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  listFormSessions,
  updateFormSession,
} from "@/lib/db/form-sessions";

const ROW = {
  id: "session-1",
  file_name: "form.pdf",
  storage_path: "u/s/form.pdf",
  fields_json: [{ id: "full_name" }],
  current_index: 2,
  language_id: "eng",
  document_sha256: "abc",
  document_kind: "acroform",
  revision: 4,
  status: "review",
};

type Captured = {
  update: unknown[];
  eqs: [string, unknown][][];
  selects: string[];
  results?: { data: unknown; error: unknown }[];
};

function adminFake(captured: Captured) {
  captured.eqs ??= [];
  captured.selects ??= [];
  return {
    from: () => ({
      update: (patch: unknown) => {
        captured.update.push(patch);
        const eqs: [string, unknown][] = [];
        captured.eqs.push(eqs);
        const builder: Record<string, unknown> = {
          eq: (column: string, value: unknown) => {
            eqs.push([column, value]);
            return builder;
          },
          select: (columns: string) => {
            captured.selects.push(columns);
            return builder;
          },
          single: async () =>
            captured.results?.shift() ?? { data: ROW, error: null },
        };
        return builder;
      },
    }),
  } as never;
}

function newCaptured(): Captured {
  return { update: [], eqs: [], selects: [] };
}

beforeEach(() => {
  vi.resetAllMocks();
});

it("a_status_only_completion_update_never_touches_stored_answers", async () => {
  const captured = newCaptured();
  vi.mocked(getSupabaseAdmin).mockReturnValue(adminFake(captured));
  const record = await updateFormSession("session-1", "omera-user-1", {
    status: "completed",
  });
  expect(captured.update).toHaveLength(1);
  const sent = captured.update[0] as Record<string, unknown>;
  expect(sent).not.toHaveProperty("fields_json");
  expect(sent["status"]).toBe("completed");
  expect(record.fields).toStrictEqual([{ id: "full_name" }]);
  expect(record.status).toBe("review");
});

it("an_expected_revision_adds_a_revision_predicate", async () => {
  const captured = newCaptured();
  vi.mocked(getSupabaseAdmin).mockReturnValue(adminFake(captured));
  await updateFormSession(
    "session-1",
    "omera-user-1",
    { status: "completed" },
    { expectedRevision: 3 },
  );
  expect(captured.eqs).toHaveLength(1);
  expect(captured.eqs[0]).toContainEqual(["revision", 3]);
  expect(captured.eqs[0]).toContainEqual(["id", "session-1"]);
  expect(captured.eqs[0]).toContainEqual(["user_id", "omera-user-1"]);
});

it("a_revision_mismatch_zero_rows_throws_revision_conflict", async () => {
  const captured = newCaptured();
  captured.results = [
    {
      data: null,
      error: {
        code: "PGRST116",
        message:
          "JSON object requested, multiple (or no) rows returned",
      },
    },
  ];
  vi.mocked(getSupabaseAdmin).mockReturnValue(adminFake(captured));
  let caught: unknown;
  try {
    await updateFormSession(
      "session-1",
      "omera-user-1",
      { revision: 4 },
      { expectedRevision: 3 },
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  const err = caught as Error & { code?: string; status?: number };
  expect(err.code ?? err.message).toBe("REVISION_CONFLICT");
  expect(err.status).toBe(409);
});

it("a_revision_predicate_is_applied_on_the_brief_retry_too", async () => {
  const captured = newCaptured();
  captured.results = [
    {
      data: null,
      error: { code: "PGRST204", message: "brief_json column missing" },
    },
    { data: ROW, error: null },
  ];
  vi.mocked(getSupabaseAdmin).mockReturnValue(adminFake(captured));
  await updateFormSession(
    "session-1",
    "omera-user-1",
    { status: "completed" },
    { expectedRevision: 7 },
  );
  expect(captured.eqs).toHaveLength(2);
  expect(captured.eqs[0]).toContainEqual(["revision", 7]);
  expect(captured.eqs[1]).toContainEqual(["revision", 7]);
});

it("the_session_list_is_bounded_and_newest_first", async () => {
  const limits: number[] = [];
  const orders: unknown[] = [];
  const builder: Record<string, unknown> = {
    eq: () => builder,
    order: (...args: unknown[]) => {
      orders.push(args);
      return builder;
    },
    limit: (n: number) => {
      limits.push(n);
      return Promise.resolve({ data: [ROW], error: null });
    },
  };
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    from: () => ({ select: () => builder }),
  } as never);
  const sessions = await listFormSessions("omera-user-1");
  expect(sessions).toHaveLength(1);
  expect(orders).toEqual([["updated_at", { ascending: false }]]);
  expect(limits).toEqual([500]);
});
