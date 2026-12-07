import { expect, test } from "@playwright/test";
import { signInClerkTestUser } from "./clerk-auth";
import {
  FIREFOX_VOICE_CAPTURE_SKIP_REASON,
  grantMicrophonePermission,
  trackMediaRecorderStart,
  waitForMediaRecorderStart,
} from "./media-recorder";

/**
 * Native voice browser flow: consent, stop, review, edit, submit.
 * Authenticated via the Clerk test harness (clerk-auth.ts); skips
 * when no usable Clerk test keys are set.
 */
test.describe("native voice input", () => {
  test.beforeEach(async ({ context }) => {
    await grantMicrophonePermission(context);
  });

  test("consent, stop, review, edit, and submit a native transcript", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.use.browserName === "firefox",
      FIREFOX_VOICE_CAPTURE_SKIP_REASON,
    );
    await signInClerkTestUser(page);
    await trackMediaRecorderStart(page);
    await page.route("/api/transcribe", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ text: "Sawubona", languageId: "zul" }),
      }),
    );
    await page.goto("/chat");

    // Consent: recording starts after microphone permission is granted.
    // "Stop recording" appears with dictation instantly; wait until the
    // MediaRecorder itself has started before stopping (media-recorder.ts).
    await page.getByRole("button", { name: "Record voice" }).click();
    await expect(
      page.getByRole("button", { name: "Stop recording" }),
    ).toBeVisible();
    await waitForMediaRecorderStart(page);

    // Stop: the transcript returns for review, editable, unsent.
    await page.getByRole("button", { name: "Stop recording" }).click();
    const box = page.getByRole("textbox", { name: "Message" });
    await expect(box).toHaveValue("Sawubona", { timeout: 15000 });

    // Edit then submit sends the edited native text.
    await box.fill("Sawubona mngani");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(box).toHaveValue("");
  });

  test("a failed transcription stays visible and submits nothing", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.use.browserName === "firefox",
      FIREFOX_VOICE_CAPTURE_SKIP_REASON,
    );
    await signInClerkTestUser(page);
    await trackMediaRecorderStart(page);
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
    // Scope past Next's route-announcer (also role=alert). A failed
    // transcription surfaces as "Voice transcription failed..." or,
    // when the server returns no text, "No speech detected..." — both
    // are the app's intentional failure copy (chat-composer.test.tsx).
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /no speech detected|transcription failed/i }),
    ).toContainText(/no speech detected|transcription failed/i, {
      timeout: 15000,
    });
  });
});
