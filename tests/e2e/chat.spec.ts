import { expect, test } from "@playwright/test";
import { signInClerkTestUser } from "./clerk-auth";

const STREAM_BODY =
  'data: {"token":"Start with one paying customer."}\n\ndata: [DONE]\n\n';

/**
 * Chat browser flow. Authenticated via the Clerk test harness
 * (clerk-auth.ts); skips when no usable Clerk test keys are set.
 */
test("chat completes a business request without vendor text or stuck controls", async ({
  page,
}) => {
  await signInClerkTestUser(page);
  await page.route("/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ userId: "e2e-user" }),
    }),
  );
  await page.route("/api/conversations", (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          conversation: {
            id: "e2e-conversation",
            title: "New chat",
            mode: "chat",
            messages: [],
            updatedAt: Date.now(),
          },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ conversations: [] }),
    });
  });
  await page.route("/api/chat", (route) =>
    route.fulfill({
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
      body: STREAM_BODY,
    }),
  );

  await page.goto("/chat");
  // The platform layout gates on Clerk useAuth restoring the session
  // ("Loading Omera…" until then), which can exceed the 5s default on
  // a cold /chat compile.
  await expect(
    page.getByRole("heading", { name: "What does your business need next?" }),
  ).toBeVisible({ timeout: 30_000 });
  await page
    .getByRole("button", { name: "Help me obtain my first paying customer." })
    .click();
  await expect(
    page.getByText("Start with one paying customer."),
  ).toBeVisible();
  await expect(page.getByRole("textbox")).toBeEnabled();

  const copy = await page.content();
  for (const vendor of [
    "OpenAI",
    "ChatGPT",
    "GPT-4",
    "gpt-4o",
    "Metropolitan",
  ]) {
    expect(copy).not.toContain(vendor);
  }
});
