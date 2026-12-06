// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock("@/context/app-provider", () => ({
  useApp: vi.fn(),
}));
vi.mock("@/lib/omera-sync", () => ({
  persistMessage: vi.fn(async () => undefined),
  persistConversationTitle: vi.fn(async () => undefined),
  persistCompletedAnswer: vi.fn(async () => true),
}));

// NOTE: chat-model-select is intentionally NOT mocked here — this suite
// exercises the real select against the page's model-change callback.

import ChatPage from "@/app/(platform)/chat/page";
import { useApp } from "@/context/app-provider";
import {
  authAppValue,
  resetAuthFixture,
} from "../fixtures/authenticated-app";

function fetchUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function modelsFetchCalls(): unknown[][] {
  return vi
    .mocked(fetch)
    .mock.calls.filter((call) => fetchUrl(call[0]).includes("/api/ai/models"));
}

function installFetchRouter() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = fetchUrl(input);
      if (url.includes("/api/ai/models")) {
        return Response.json({
          provider: "openrouter",
          models: [
            {
              id: "omera",
              label: "Omera",
              kind: "primary",
              available: true,
              description: "Omera",
            },
          ],
        });
      }
      return new Response(JSON.stringify({}), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  resetAuthFixture();
  vi.mocked(useApp).mockImplementation(() => authAppValue() as never);
  installFetchRouter();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("chat page model catalog fetch", () => {
  it("fetches_the_model_catalog_once_across_page_rerenders", async () => {
    const { rerender } = render(<ChatPage />);
    // The real compact select appears once the catalog has loaded.
    await screen.findByLabelText("Chat model");
    await waitFor(() => {
      expect(modelsFetchCalls()).toHaveLength(1);
    });

    rerender(<ChatPage />);
    rerender(<ChatPage />);
    rerender(<ChatPage />);

    await waitFor(() => {
      expect(screen.getByLabelText("Chat model")).toBeVisible();
    });
    expect(modelsFetchCalls()).toHaveLength(1);
  });
});
