import { expect, test } from "@playwright/test";
import { mockFormFlow } from "./form-flow-mocks";

/**
 * Completed-form failure flow: a save failure prevents advancement and an
 * export failure keeps the session in review.
 * BLOCKED until the Playwright binaries and Clerk test keys exist:
 * written but not run end-to-end here, so no pass is claimed.
 */
test.describe("completed form failures", () => {
  test("a save failure prevents advancement", async ({ page }) => {
    test.setTimeout(120_000);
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

    // The failure is visible and the flow does not advance.
    await expect(page.getByRole("alert")).toContainText(/save failed/i);
    await expect(page.getByText("Field 1 of")).toBeVisible();
  });

  test("an export failure keeps the session in review", async ({ page }) => {
    test.setTimeout(120_000);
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
    await expect(page.getByRole("alert")).toContainText(/export failed/i);
    // Still in review: the download button is still available for retry.
    await expect(
      page.getByRole("button", { name: "Download completed PDF" }),
    ).toBeVisible();
  });
});
