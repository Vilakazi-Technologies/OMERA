import { expect, test } from "@playwright/test";
import { signInClerkTestUser } from "./clerk-auth";
import { mockFormFlow } from "./form-flow-mocks";

/**
 * Completed-form failure flow: a save failure prevents advancement and an
 * export failure keeps the session in review.
 * Authenticated via the Clerk test harness (clerk-auth.ts); skips
 * when no usable Clerk test keys are set.
 */
test.describe("completed form failures", () => {
  test("a save failure prevents advancement", async ({ page }) => {
    test.setTimeout(120_000);
    await signInClerkTestUser(page);
    await mockFormFlow(page, { patchShouldFail: true });
    await page.goto("/form");

    const upload = page.locator('input[type="file"]');
    await upload.setInputFiles("tests/e2e/fixtures/g4-acroform.pdf");
    await expect(
      page.getByRole("button", { name: "Start filling" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Start filling" }).click();
    await expect(page.getByText("Field 1 of")).toBeVisible();

    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill("Thendo");
    await page.getByRole("button", { name: "Send message" }).click();

    // The failure is visible and the flow does not advance. Scoped
    // past Next's route-announcer (also role=alert).
    await expect(
      page.getByRole("alert").filter({ hasText: /save failed/i }),
    ).toContainText(/save failed/i);
    await expect(page.getByText("Field 1 of")).toBeVisible();
  });

  test("an export failure keeps the session in review", async ({ page }) => {
    test.setTimeout(120_000);
    await signInClerkTestUser(page);
    await mockFormFlow(page, { exportShouldFail: true });
    await page.goto("/form");

    const upload = page.locator('input[type="file"]');
    await upload.setInputFiles("tests/e2e/fixtures/g4-acroform.pdf");
    await expect(
      page.getByRole("button", { name: "Start filling" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Start filling" }).click();
    await expect(page.getByText("Field 1 of")).toBeVisible();

    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill("Thendo");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Field 2 of")).toBeVisible();

    await composer.fill("Thohoyandou");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByRole("button", { name: "Download completed PDF" }),
    ).toBeVisible({ timeout: 30000 });

    await page.getByRole("button", { name: "Download completed PDF" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: /export failed/i }),
    ).toContainText(/export failed/i);
    // Still in review: the download button is still available for retry.
    await expect(
      page.getByRole("button", { name: "Download completed PDF" }),
    ).toBeVisible();
  });
});
