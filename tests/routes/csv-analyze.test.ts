import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-identity", () => ({
  requireIdentity: vi.fn(),
  isClerkUserId: (userId: string) => userId.startsWith("user_"),
}));
vi.mock("@/lib/auth/request-origin", () => ({
  requireRequestOrigin: vi.fn(),
}));
vi.mock("@/lib/limits/consume-quota", () => ({
  consumeQuota: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: vi.fn(),
  isSupabaseConfigured: () =>
    Boolean(
      process.env.SUPABASE_URL?.trim() &&
        (process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
          process.env.SUPABASE_SECRET_KEY?.trim()),
    ),
}));
vi.mock("@/lib/csv/analyze-sales", () => ({
  analyzeSpreadsheetCsv: vi.fn(),
}));
vi.mock("@/lib/ai/chat-runtime", () => ({
  resolveChatProvider: vi.fn(() => "xavani"),
}));
import { requireIdentity } from "@/lib/auth/require-identity";
import { requireRequestOrigin } from "@/lib/auth/request-origin";
import { consumeQuota } from "@/lib/limits/consume-quota";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { analyzeSpreadsheetCsv } from "@/lib/csv/analyze-sales";
import { POST } from "@/app/api/csv/analyze/route";

const ORIGIN = "https://omera.example";

function post(body: unknown): Request {
  return new Request("https://omera.example/api/csv/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  const env = process.env as Record<string, string | undefined>;
  env["NODE_ENV"] = "test";
  env["SUPABASE_URL"] = "https://supabase.example";
  env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-key";

  vi.mocked(requireIdentity).mockResolvedValue({
    userId: "omera-user-1",
    authUserId: "user_test_clerk",
  });
  vi.mocked(requireRequestOrigin).mockImplementation(() => undefined);
  vi.mocked(consumeQuota).mockResolvedValue({ allowed: true, remaining: 29 });
  vi.mocked(getSupabaseAdmin).mockReturnValue({} as never);
  vi.mocked(analyzeSpreadsheetCsv).mockResolvedValue({
    fileName: "sales.csv",
    rowCount: 1,
    columnCount: 2,
    goal: "overview",
    previewHeaders: ["Item", "Qty"],
    previewRows: [["Widget", "2"]],
    charts: [],
    analysis: { headline: "Ok", metrics: [], insights: [], nextSteps: [] },
  } as never);
});

afterEach(() => {
  const env = process.env as Record<string, string | undefined>;
  delete env["SUPABASE_URL"];
  delete env["SUPABASE_SERVICE_ROLE_KEY"];
});

describe("csv analyze route", () => {
  it("cloud_csv_consumes_the_csv_feature_quota", async () => {
    const response = await POST(
      post({ fileName: "sales.csv", csv: "Item,Qty\nWidget,2\n", goal: "overview" }),
    );
    expect(response.status).toBe(200);
    expect(vi.mocked(consumeQuota)).toHaveBeenCalledWith(
      expect.anything(),
      "omera-user-1",
      30,
      "csv",
    );
  });

  it("accepts_an_xlsx_file_name_with_csv_body", async () => {
    const response = await POST(
      post({ fileName: "sales.xlsx", csv: "Item,Qty\nWidget,2\n", goal: "overview" }),
    );
    expect(response.status).toBe(200);
    expect(vi.mocked(analyzeSpreadsheetCsv)).toHaveBeenCalledWith(
      "Item,Qty\nWidget,2\n",
      "sales.xlsx",
      "overview",
      expect.anything(),
    );
  });

  it("accepts_an_uppercase_xlsx_file_name_with_csv_body", async () => {
    const response = await POST(
      post({ fileName: "SALES.XLSX", csv: "Item,Qty\nWidget,2\n", goal: "overview" }),
    );
    expect(response.status).toBe(200);
    expect(vi.mocked(analyzeSpreadsheetCsv)).toHaveBeenCalled();
  });

  it("empty_csv_returns_400_without_consuming_quota", async () => {
    const response = await POST(
      post({ fileName: "sales.csv", csv: "Item,Qty\n", goal: "overview" }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "INVALID_REQUEST" });
    expect(vi.mocked(consumeQuota)).not.toHaveBeenCalled();
    expect(vi.mocked(analyzeSpreadsheetCsv)).not.toHaveBeenCalled();
  });

  it("denied_csv_quota_returns_429", async () => {
    vi.mocked(consumeQuota).mockResolvedValue({
      allowed: false,
      code: "QUOTA_EXCEEDED",
    });
    const response = await POST(
      post({ fileName: "sales.csv", csv: "Item,Qty\nWidget,2\n", goal: "overview" }),
    );
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "QUOTA_EXCEEDED" });
    expect(vi.mocked(analyzeSpreadsheetCsv)).not.toHaveBeenCalled();
  });
});
