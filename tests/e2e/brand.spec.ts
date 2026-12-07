import { expect, test } from "@playwright/test";
import { signInClerkTestUser } from "./clerk-auth";
import {
  FIREFOX_VOICE_CAPTURE_SKIP_REASON,
  grantMicrophonePermission,
  trackMediaRecorderStart,
  waitForMediaRecorderStart,
} from "./media-recorder";

/**
 * Brand-safety browser checks: user-facing surfaces never expose
 * provider names or credentials, even on failure paths. The `/chat`
 * checks are authenticated via the Clerk test harness
 * (clerk-auth.ts) and skip without usable Clerk test keys.
 */
// "Xavani" is intentionally not forbidden: "Omera · Xavani" chat branding
// is deliberate public branding (landing demo), not leaked internals.
const INTERNAL_NAMES = [
  "OpenAI",
  "ChatGPT",
  "gpt-4o",
  "Lelapa",
  "Vulavula",
  "Whisper",
  "Supabase",
  "SERVICE_ROLE",
  "API_KEY",
];

test.describe("brand safety", () => {
  test("the landing page names no internal providers", async ({ page }) => {
    await page.goto("/");
    const copy = await page.content();
    for (const name of INTERNAL_NAMES) {
      expect(copy).not.toContain(name);
    }
    await expect(page.getByText("Omera").first()).toBeVisible();
    await expect(page.getByText("VILATECH").first()).toBeVisible();
  });

  test("a failed chat round trip leaks no provider detail", async ({
    page,
  }) => {
    await signInClerkTestUser(page);
    await page.route("/api/chat", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "SERVICE_UNAVAILABLE" }),
      }),
    );
    await page.goto("/chat");
    const box = page.getByRole("textbox", { name: "Message" });
    await box.fill("Smoke check");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("alert")).toBeVisible({ timeout: 15000 });

    const copy = await page.content();
    for (const name of INTERNAL_NAMES) {
      expect(copy).not.toContain(name);
    }
  });

  test("a failed transcription leaks no provider detail", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.use.browserName === "firefox",
      FIREFOX_VOICE_CAPTURE_SKIP_REASON,
    );
    await signInClerkTestUser(page);
    await trackMediaRecorderStart(page);
    await grantMicrophonePermission(page.context());
    await page.route("/api/transcribe", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "VOICE_UNAVAILABLE" }),
      }),
    );
    await page.goto("/chat");
    await page.getByRole("button", { name: "Record voice" }).click();
    await waitForMediaRecorderStart(page);
    await page.getByRole("button", { name: "Stop recording" }).click();
    // Scoped past Next's route-announcer (also role=alert); failure copy
    // is "Voice transcription failed..." / "No speech detected..."
    // (chat-composer.test.tsx accepts either).
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /no speech detected|transcription failed/i }),
    ).toContainText(/no speech detected|transcription failed/i, {
      timeout: 15000,
    });

    const copy = await page.content();
    for (const name of INTERNAL_NAMES) {
      expect(copy).not.toContain(name);
    }
  });
});
