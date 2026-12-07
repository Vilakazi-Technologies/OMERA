import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/ai/openrouter-client", () => ({
  completeOpenRouterJsonString: vi.fn(),
  completeOpenRouterVisionJsonString: vi.fn(),
  getOpenRouterConfig: vi.fn(),
  getOpenRouterVisionConfig: vi.fn(),
  isOpenRouterConfigured: vi.fn(() => true),
}));

import {
  completeOpenRouterJsonString,
  completeOpenRouterVisionJsonString,
  getOpenRouterConfig,
  getOpenRouterVisionConfig,
} from "@/lib/ai/openrouter-client";
import { POST as completeJson } from "@/app/api/store/complete-json/route";
import { POST as completeVisionJson } from "@/app/api/store/complete-vision-json/route";

const SECRET = "test-store-secret";

function jsonPost(url: string, body: unknown, secret = SECRET): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-vilatech-store-secret": secret,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env["VILATECH_STORE_SECRET"] = SECRET;
  vi.mocked(getOpenRouterConfig).mockReturnValue({
    apiKey: "test-key",
    model: "test-model",
  });
  vi.mocked(getOpenRouterVisionConfig).mockReturnValue({
    apiKey: "test-key",
    model: "vision-model",
  });
  vi.mocked(completeOpenRouterJsonString).mockResolvedValue("raw-json");
  vi.mocked(completeOpenRouterVisionJsonString).mockResolvedValue(
    "raw-vision-json",
  );
});

afterEach(() => {
  delete process.env["VILATECH_STORE_SECRET"];
});

describe("store gateway body limits", () => {
  it("complete-json_rejects_an_oversize_body_with_413", async () => {
    const response = await completeJson(
      jsonPost("https://omera.example/api/store/complete-json", {
        system: "sys",
        user: "x".repeat(300_000),
      }),
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "REQUEST_TOO_LARGE" });
    expect(vi.mocked(completeOpenRouterJsonString)).not.toHaveBeenCalled();
  });

  it("complete-json_accepts_a_normal_body", async () => {
    const response = await completeJson(
      jsonPost("https://omera.example/api/store/complete-json", {
        system: "sys",
        user: "hello",
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ raw: "raw-json" });
    expect(vi.mocked(completeOpenRouterJsonString)).toHaveBeenCalledWith(
      expect.anything(),
      "sys",
      "hello",
    );
  });

  it("authorize_runs_before_the_body_limit_check", async () => {
    const response = await completeJson(
      jsonPost(
        "https://omera.example/api/store/complete-json",
        { system: "sys", user: "x".repeat(300_000) },
        "wrong-secret",
      ),
    );
    expect(response.status).toBe(401);
    expect(vi.mocked(completeOpenRouterJsonString)).not.toHaveBeenCalled();
  });

  it("complete-vision-json_rejects_an_oversize_body_with_413", async () => {
    const response = await completeVisionJson(
      jsonPost("https://omera.example/api/store/complete-vision-json", {
        system: "sys",
        user: "scan this",
        imageDataUrl: `data:image/png;base64,${"x".repeat(8_100_000)}`,
      }),
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "REQUEST_TOO_LARGE" });
    expect(
      vi.mocked(completeOpenRouterVisionJsonString),
    ).not.toHaveBeenCalled();
  });

  it("complete-vision-json_accepts_a_normal_body", async () => {
    const response = await completeVisionJson(
      jsonPost("https://omera.example/api/store/complete-vision-json", {
        system: "sys",
        user: "scan this",
        imageDataUrl: "data:image/png;base64,abc",
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ raw: "raw-vision-json" });
  });
});
