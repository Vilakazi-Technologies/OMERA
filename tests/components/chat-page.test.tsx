// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const { updateConversation } = authFixtureFns;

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
vi.mock("@/components/chat-model-select", () => ({
  ChatModelSelect: () => null,
}));

import ChatPage from "@/app/(platform)/chat/page";
import { MessageBubble } from "@/components/message-bubble";
import { useApp } from "@/context/app-provider";
import {
  persistCompletedAnswer,
  persistConversationTitle,
  persistMessage,
} from "@/lib/omera-sync";
import {
  authAppValue,
  authFixtureFns,
  authFixtureState,
  resetAuthFixture,
} from "../fixtures/authenticated-app";

function sseBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function tokenStream(tokens: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const token of tokens) {
        controller.enqueue(
          sseBytes(`data: ${JSON.stringify({ token })}\n\n`),
        );
      }
      controller.enqueue(sseBytes("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

function errorStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(sseBytes('data: {"error":"CHAT_UNAVAILABLE"}\n\n'));
      controller.close();
    },
  });
}

function partialThenErrorStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        sseBytes('data: {"token":"Partial answer "}\n\n'),
      );
      controller.enqueue(sseBytes('data: {"error":"CHAT_UNAVAILABLE"}\n\n'));
      controller.close();
    },
  });
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function fetchUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function chatFetchCalls() {
  return vi.mocked(fetch).mock.calls.filter((call) =>
    fetchUrl(call[0]).includes("/api/chat"),
  );
}

function installFetchRouter(
  chatHandler: () => Promise<Response>,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = fetchUrl(input);
      if (url.includes("/api/chat")) {
        return chatHandler();
      }
      return jsonResponse({}, 404);
    }),
  );
}

beforeEach(() => {
  resetAuthFixture();
  vi.mocked(useApp).mockImplementation(() => authAppValue() as never);
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID !== "function"
  ) {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      value: () => Math.random().toString(36).slice(2),
      configurable: true,
    });
  }
  installFetchRouter(async () => jsonResponse({ ok: true }, 200));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function sendDraft(text: string) {
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

describe("chat page stream lifecycle", () => {
  it("the_busy_state_resets_after_a_stream_failure", async () => {
    installFetchRouter(
      async () => ({ ok: true, body: errorStream() }) as Response,
    );
    render(<ChatPage />);
    await sendDraft("Help me price my service.");
    await waitFor(
      () => {
        expect(screen.getByRole("textbox")).not.toBeDisabled();
        expect(chatFetchCalls()).toHaveLength(3);
      },
      { timeout: 5000 },
    );
  });

  it("a_failed_draft_is_preserved_for_retry", async () => {
    installFetchRouter(
      async () => ({ ok: true, body: errorStream() }) as Response,
    );
    render(<ChatPage />);
    await sendDraft("Help me obtain my first customer.");
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(3);
    }, { timeout: 5000 });
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText("Help me obtain my first customer.")).toBeVisible();

    installFetchRouter(
      async () => ({ ok: true, body: tokenStream(["All good"]) }) as Response,
    );
    fireEvent.click(retry);
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(1);
    });
    await waitFor(() => {
      const calls = updateConversation.mock.calls as unknown[][];
      expect(JSON.stringify(calls)).toContain("All good");
    });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("announces_completion_in_a_live_region_on_natural_stream_end", async () => {
    installFetchRouter(
      async () => ({ ok: true, body: tokenStream(["All good"]) }) as Response,
    );
    render(<ChatPage />);
    await sendDraft("Help me price my service.");
    await waitFor(
      () => {
        expect(screen.getByText("Omera replied.")).toBeInTheDocument();
      },
      { timeout: 5000 },
    );
    const liveRegion = screen
      .getByText("Omera replied.")
      .closest("[aria-live]");
    expect(liveRegion).not.toBeNull();
    expect(liveRegion).toHaveAttribute("aria-live", "polite");

    // Starting a new send clears the live-region announcement while the
    // next reply is still in flight.
    let resolveHeld!: (value: Response) => void;
    installFetchRouter(
      () =>
        new Promise<Response>((resolve) => {
          resolveHeld = resolve;
        }) as Promise<Response>,
    );
    await sendDraft("Follow-up question.");
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(1);
    });
    const heldRegion = document.querySelector('[aria-live="polite"]');
    expect(heldRegion).not.toBeNull();
    expect(heldRegion?.textContent).toBe("");
    resolveHeld({
      ok: true,
      body: tokenStream(["Second answer"]),
    } as Response);
  });

  it("a_failed_draft_banner_clears_when_switching_conversations", async () => {
    const convA = {
      id: "conv-a",
      title: "New chat",
      mode: "chat" as const,
      messages: [],
      updatedAt: 1,
    };
    const convB = { ...convA, id: "conv-b" };
    resetAuthFixture({ conversations: [convA, convB], activeId: "conv-a" });
    installFetchRouter(
      async () => ({ ok: true, body: errorStream() }) as Response,
    );
    const { rerender } = render(<ChatPage />);
    await sendDraft("Help me obtain my first customer.");
    expect(
      await screen.findByRole("button", { name: "Retry" }, { timeout: 5000 }),
    ).toBeVisible();

    (authFixtureState() as unknown as { activeId: string | null }).activeId =
      "conv-b";
    rerender(<ChatPage />);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });
  });

  it("a_partial_answer_is_kept_on_final_failure_and_replaced_on_retry", async () => {
    installFetchRouter(
      async () => ({ ok: true, body: partialThenErrorStream() }) as Response,
    );
    render(<ChatPage />);
    await sendDraft("Help me price my service.");
    await screen.findByRole("button", { name: "Retry" }, { timeout: 5000 });
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(3);
    });

    // Final failure keeps the partial assistant text instead of resetting
    // the conversation back to the pre-stream base messages.
    const calls = vi.mocked(updateConversation).mock.calls as unknown as Array<
      [string, { messages: Array<{ role: string; content: string }> }]
    >;
    const lastPatch = calls[calls.length - 1]?.[1];
    expect(lastPatch?.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Partial answer ",
    });

    const retryButton = screen.getByRole("button", { name: "Retry" });
    const callsBeforeRetry = calls.length;
    installFetchRouter(
      async () => ({ ok: true, body: tokenStream(["Full answer"]) }) as Response,
    );
    fireEvent.click(retryButton);
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(1);
    });
    await waitFor(() => {
      const retryCalls = vi
        .mocked(updateConversation)
        .mock.calls.slice(callsBeforeRetry);
      expect(JSON.stringify(retryCalls)).toContain("Full answer");
      expect(JSON.stringify(retryCalls)).not.toContain("Partial answer");
    });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("late_tokens_after_cancellation_are_ignored", async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    const held = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    let resolveFetch!: (value: Response) => void;
    installFetchRouter(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }) as Promise<Response>,
    );
    const { unmount } = render(<ChatPage />);
    await sendDraft("Help me improve cash flow.");
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(1);
    });
    resolveFetch({ ok: true, body: held } as Response);
    await waitFor(() => {
      expect(streamController).not.toBeNull();
    });
    const callsAtUnmount = updateConversation.mock.calls.length;
    unmount();
    streamController!.enqueue(sseBytes('data: {"token":"late"}\n\n'));
    streamController!.enqueue(sseBytes("data: [DONE]\n\n"));
    streamController!.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const laterCalls = updateConversation.mock.calls.slice(callsAtUnmount);
    expect(JSON.stringify(laterCalls)).not.toContain("late");
  });

  it("a_selected_language_is_sent_with_the_request", async () => {
    installFetchRouter(
      async () => ({ ok: true, body: tokenStream(["Sharp"]) }) as Response,
    );
    const { rerender } = render(<ChatPage />);
    await sendDraft("Help me price my service.");
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(1);
    });
    const defaultBody = JSON.parse(
      chatFetchCalls()[0][1]!.body as string,
    );
    expect(defaultBody.replyLanguageId).toBeNull();

    fireEvent.change(screen.getByLabelText(/speaking language/i), {
      target: { value: "zul" },
    });
    rerender(<ChatPage />);
    await sendDraft("Ngisize ngithole ikhasimende lami lokuqala.");
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(2);
    });
    const explicitBody = JSON.parse(
      chatFetchCalls()[1][1]!.body as string,
    );
    expect(explicitBody.replyLanguageId).toBe("zul");
  });

  it("a_quota_denial_shows_the_daily_limit_copy", async () => {
    installFetchRouter(async () =>
      jsonResponse({ error: "QUOTA_EXCEEDED" }, 429),
    );
    render(<ChatPage />);
    await sendDraft("Help me price my service.");
    expect(
      await screen.findByText(
        /today's chat limit.*resets at midnight UTC/i,
        undefined,
        { timeout: 5000 },
      ),
    ).toBeVisible();
  });

  it("a_failed_save_is_visible_and_retryable", async () => {
    resetAuthFixture({ persistence: "supabase" });
    let persistCalls = 0;
    const flakyPersist = async () => {
      persistCalls += 1;
      if (persistCalls <= 3) throw new Error("PERSIST_MESSAGE_FAILED:500");
      return undefined;
    };
    vi.mocked(persistMessage).mockImplementation(flakyPersist);
    vi.mocked(persistConversationTitle).mockImplementation(flakyPersist);
    vi.mocked(persistCompletedAnswer).mockImplementation(async () => {
      await flakyPersist();
      return true;
    });
    installFetchRouter(
      async () => ({ ok: true, body: tokenStream(["Saved?"]) }) as Response,
    );
    render(<ChatPage />);
    await sendDraft("Remember this.");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/couldn't save/i);
    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
    expect(persistCalls).toBeGreaterThan(3);
  });
});

describe("message bubble markdown-lite rendering", () => {
  function assistant(content: string) {
    return { id: "m-1", role: "assistant" as const, content, createdAt: 0 };
  }

  it("renders headings, lists, links, code and tables for assistant answers", () => {
    const { container } = render(
      <MessageBubble
        message={assistant(
          [
            "## Plan",
            "",
            "See [the guide](https://example.com/guide) and run `npm test`.",
            "",
            "- first step",
            "- second **step**",
            "",
            "1. one",
            "2. two",
            "",
            "```ts",
            "const answer = 42;",
            "```",
            "",
            "| Item | Cost |",
            "|---|---|",
            "| Boots | R900 |",
          ].join("\n"),
        )}
      />,
    );
    expect(screen.getByRole("heading", { name: "Plan" })).toBeVisible();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    const link = screen.getByRole("link", { name: "the guide" });
    expect(link).toHaveAttribute("href", "https://example.com/guide");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(container.querySelector("pre code")?.textContent).toBe(
      "const answer = 42;",
    );
    expect(screen.getByRole("columnheader", { name: "Cost" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "R900" })).toBeVisible();
    expect(screen.getByText("first step")).toBeVisible();
  });

  it("never turns unsafe links or raw HTML into markup", () => {
    const { container } = render(
      <MessageBubble
        message={assistant("[x](javascript:alert(1)) <script>alert(2)</script>")}
      />,
    );
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("[x](javascript:alert(1))");
    expect(container.textContent).toContain("<script>alert(2)</script>");
  });

  it("keeps user messages as plain text", () => {
    const { container } = render(
      <MessageBubble
        message={{
          id: "m-2",
          role: "user",
          content: "**not bold**\n- not a list",
          createdAt: 0,
        }}
      />,
    );
    expect(container.querySelector("strong")).toBeNull();
    expect(container.querySelector("li")).toBeNull();
    expect(container.textContent).toContain("**not bold**");
  });

  it("renders nothing for an empty assistant message", () => {
    const { container } = render(<MessageBubble message={assistant("  ")} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("new-chat creation guards", () => {
  function pendingCreates() {
    const resolvers: Array<(id: string) => void> = [];
    authFixtureFns.createConversation.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    return resolvers;
  }

  it("mount_with_zero_conversations_creates_exactly_once", async () => {
    resetAuthFixture({ conversations: [], activeId: null });
    pendingCreates();
    render(
      <StrictMode>
        <ChatPage />
      </StrictMode>,
    );
    await waitFor(() => {
      expect(authFixtureFns.createConversation).toHaveBeenCalledTimes(1);
    });
    expect(authFixtureFns.createConversation).toHaveBeenCalledWith("chat");
  });

  it("repeated_new_chat_triggers_reuse_the_pending_creation", async () => {
    resetAuthFixture({ conversations: [], activeId: null });
    const resolvers = pendingCreates();
    const view = render(
      <StrictMode>
        <ChatPage />
      </StrictMode>,
    );
    view.rerender(
      <StrictMode>
        <ChatPage />
      </StrictMode>,
    );
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });
    expect(authFixtureFns.createConversation).toHaveBeenCalledTimes(1);
  });

  it("an_empty_new_conversation_never_spawns_another", async () => {
    resetAuthFixture();
    authFixtureFns.createConversation.mockImplementation(async () => "conv-x");
    render(
      <StrictMode>
        <ChatPage />
      </StrictMode>,
    );
    await screen.findByRole("textbox");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(authFixtureFns.createConversation).not.toHaveBeenCalled();
  });

  it("sending_while_creation_is_pending_targets_the_created_conversation", async () => {
    resetAuthFixture({
      persistence: "supabase",
      conversations: [],
      activeId: null,
    });
    vi.mocked(persistMessage).mockResolvedValue(undefined);
    vi.mocked(persistConversationTitle).mockResolvedValue(undefined);
    vi.mocked(persistCompletedAnswer).mockResolvedValue(true);
    const resolvers = pendingCreates();
    installFetchRouter(
      async () => ({ ok: true, body: tokenStream(["Hello back"]) }) as Response,
    );
    render(<ChatPage />);
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });
    await sendDraft("Help me price my service.");
    resolvers.forEach((resolve, index) => {
      resolve(index === 0 ? "conv-created" : "conv-other");
    });
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(1);
    });
    expect(authFixtureFns.createConversation).toHaveBeenCalledTimes(1);
    const body = JSON.parse(chatFetchCalls()[0][1]!.body as string);
    expect(body.conversationId).toBe("conv-created");
    expect(JSON.stringify(updateConversation.mock.calls)).toContain(
      "conv-created",
    );
  });

  it("a_second_send_while_creation_is_pending_is_a_no_op", async () => {
    resetAuthFixture({
      persistence: "supabase",
      conversations: [],
      activeId: null,
    });
    vi.mocked(persistMessage).mockResolvedValue(undefined);
    vi.mocked(persistConversationTitle).mockResolvedValue(undefined);
    vi.mocked(persistCompletedAnswer).mockResolvedValue(true);
    const resolvers = pendingCreates();
    installFetchRouter(
      async () => ({ ok: true, body: tokenStream(["Hello back"]) }) as Response,
    );
    render(<ChatPage />);
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });
    const chip = screen.getByRole("button", {
      name: /validate a business idea/i,
    });
    fireEvent.click(chip);
    expect(chip).toBeDisabled();
    // The composer must also be disabled during the creation window:
    // otherwise Enter submits into a no-op send and the composer clears
    // the typed message, losing it silently with no failedDraft banner.
    expect(screen.getByRole("textbox")).toBeDisabled();
    fireEvent.click(chip);

    resolvers.forEach((resolve) => resolve("conv-created"));
    await waitFor(() => {
      expect(chatFetchCalls()).toHaveLength(1);
    });
    expect(authFixtureFns.createConversation).toHaveBeenCalledTimes(1);
    const userSaves = vi
      .mocked(persistMessage)
      .mock.calls.filter((call) => call[1] === "user");
    expect(userSaves).toHaveLength(1);
  });
});
