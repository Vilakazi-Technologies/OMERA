// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user-1" }),
  useClerk: () => ({ signOut: vi.fn(async () => undefined) }),
}));

import { AppProvider, useApp } from "@/context/app-provider";
import type { Conversation } from "@/lib/types";

type AppValue = ReturnType<typeof useApp>;

let latestApp: AppValue | null = null;

function Probe() {
  const app = useApp();
  useEffect(() => {
    latestApp = app;
  });
  return null;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let serverConversations: Conversation[] = [];
let postCount = 0;
let lastPostMode: string | null = null;

function installFetchRouter() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.endsWith("/api/auth/session")) {
        return jsonResponse(
          { userId: "user-1", persistence: "supabase" },
          200,
        );
      }
      if (url.endsWith("/api/conversations") && init?.method === "POST") {
        postCount += 1;
        const body = JSON.parse(String(init.body ?? "{}")) as {
          mode?: string;
        };
        lastPostMode = body.mode ?? null;
        const mode = body.mode === "form" ? "form" : "chat";
        return jsonResponse(
          {
            conversation: {
              id: `conv-post-${postCount}`,
              title: mode === "form" ? "Form fill" : "New chat",
              mode,
              messages: [],
              updatedAt: Date.now(),
            } satisfies Conversation,
          },
          200,
        );
      }
      if (url.endsWith("/api/conversations")) {
        return jsonResponse({ conversations: serverConversations }, 200);
      }
      return jsonResponse({}, 404);
    }),
  );
}

function seed(conversations: Conversation[]) {
  serverConversations = conversations;
  localStorage.setItem(
    "omera-app-v2",
    JSON.stringify({
      conversations,
      languageId: "eng",
      languageExplicit: false,
    }),
  );
}

async function renderReadyProvider() {
  render(
    <AppProvider>
      <Probe />
    </AppProvider>,
  );
  await waitFor(() => {
    expect(latestApp?.sessionChecked).toBe(true);
    expect(latestApp?.persistence).toBe("supabase");
    expect(latestApp?.userId).toBe("user-1");
  });
}

async function createConversation(mode: "chat" | "form"): Promise<string> {
  let id = "";
  await act(async () => {
    id = await latestApp!.createConversation(mode);
  });
  return id;
}

const EMPTY_CHAT: Conversation = {
  id: "conv-empty",
  title: "New chat",
  mode: "chat",
  messages: [],
  updatedAt: 1,
};

const FILLED_CHAT: Conversation = {
  id: "conv-filled",
  title: "Pricing help",
  mode: "chat",
  messages: [{ id: "m-1", role: "user", content: "Help me price.", createdAt: 1 }],
  updatedAt: 2,
};

beforeEach(() => {
  localStorage.clear();
  serverConversations = [];
  postCount = 0;
  lastPostMode = null;
  latestApp = null;
  installFetchRouter();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("app provider new-chat creation", () => {
  it("new_chat_reuses_an_existing_empty_chat_without_posting", async () => {
    seed([EMPTY_CHAT]);
    await renderReadyProvider();
    const id = await createConversation("chat");
    expect(id).toBe("conv-empty");
    expect(postCount).toBe(0);
    expect(latestApp!.activeId).toBe("conv-empty");
    expect(latestApp!.conversations).toHaveLength(1);
  });

  it("new_chat_creates_when_the_newest_chat_has_messages", async () => {
    seed([FILLED_CHAT]);
    await renderReadyProvider();
    const id = await createConversation("chat");
    expect(postCount).toBe(1);
    expect(lastPostMode).toBe("chat");
    expect(id).toBe("conv-post-1");
    expect(latestApp!.activeId).toBe("conv-post-1");
    expect(latestApp!.conversations).toHaveLength(2);
  });

  it("double_new_chat_trigger_reuses_the_same_empty_chat", async () => {
    seed([EMPTY_CHAT]);
    await renderReadyProvider();
    const first = await createConversation("chat");
    const second = await createConversation("chat");
    expect(first).toBe("conv-empty");
    expect(second).toBe("conv-empty");
    expect(postCount).toBe(0);
    expect(latestApp!.conversations).toHaveLength(1);
  });

  it("concurrent_new_chat_calls_share_one_creation", async () => {
    seed([FILLED_CHAT]);
    await renderReadyProvider();
    let ids: string[] = [];
    await act(async () => {
      ids = await Promise.all([
        latestApp!.createConversation("chat"),
        latestApp!.createConversation("chat"),
      ]);
    });
    expect(postCount).toBe(1);
    expect(ids[0]).toBe("conv-post-1");
    expect(ids[1]).toBe("conv-post-1");
    expect(latestApp!.conversations).toHaveLength(2);
  });

  it("form_mode_creation_is_unaffected_by_empty_chats", async () => {
    seed([EMPTY_CHAT]);
    await renderReadyProvider();
    const id = await createConversation("form");
    expect(postCount).toBe(1);
    expect(lastPostMode).toBe("form");
    expect(id).toBe("conv-post-1");
    expect(latestApp!.activeId).toBe("conv-post-1");
  });
});
