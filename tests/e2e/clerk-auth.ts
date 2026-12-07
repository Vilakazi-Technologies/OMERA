import { test, type Page } from "@playwright/test";
import {
  clerk,
  clerkSetup,
  setupClerkTestingToken,
} from "@clerk/testing/playwright";
import {
  E2E_CLERK_TEST_EMAIL,
  loadClerkKeysIntoProcessEnv,
} from "./clerk-env";

/**
 * Per-test Clerk sign-in following the installed `@clerk/testing`
 * (v2.x) Playwright pattern:
 *
 *   1. `clerkSetup()` in global setup fetches a testing token via the
 *      Clerk Backend API and sets `CLERK_TESTING_TOKEN` / `CLERK_FAPI`.
 *   2. `setupClerkTestingToken({ page })` registers a context route for
 *      the Frontend API that appends the testing token (bot/captcha
 *      bypass) — must run before the first navigation in the test.
 *   3. `clerk.signIn({ page, emailAddress })` creates a ticket sign-in
 *      token for the pre-created Backend test user and activates the
 *      session in the browser. Requires a public page first (we use
 *      `/`, which loads ClerkProvider) — never goto a protected page
 *      before signing in, or middleware redirects to `/login`.
 *
 * When no usable Clerk test keys are configured (absent or CI dummy),
 * authenticated specs skip cleanly instead of failing on a login
 * redirect.
 */

let clerkSetupPromise: Promise<void> | undefined;

async function ensureClerkTestingEnv(): Promise<boolean> {
  const { usable } = loadClerkKeysIntoProcessEnv();
  if (!usable) return false;
  if (!process.env.CLERK_TESTING_TOKEN || !process.env.CLERK_FAPI) {
    // Workers normally inherit these from global setup; mint them here
    // as well so a worker never depends on that inheritance alone.
    clerkSetupPromise ??= clerkSetup();
    await clerkSetupPromise;
  }
  return true;
}

/**
 * Clerk's ticket `setActive` can reload the current page more than
 * once while the session settles (observed repeatedly on WebKit and
 * Firefox: several navigations to `/` after sign-in). A spec-level
 * `goto("/chat")` issued in that window is interrupted by the next
 * Clerk reload. Wait until main-frame navigations have been quiet
 * for a short window AND Clerk is loaded with a user on the final
 * page, so the next navigation is race-free.
 */
async function waitForSignInNavigationsToSettle(page: Page): Promise<void> {
  const quietMs = 1500;
  const deadline = Date.now() + 20_000;
  let lastNavigationAt = Date.now();
  const onNavigated = (frame: { url(): string }) => {
    if (frame === page.mainFrame()) lastNavigationAt = Date.now();
  };
  page.on("framenavigated", onNavigated);
  try {
    while (Date.now() < deadline) {
      if (Date.now() - lastNavigationAt >= quietMs) {
        const ready = await page
          .evaluate(
            () =>
              Boolean(
                window.Clerk?.loaded &&
                  window.Clerk?.user !== null &&
                  window.Clerk?.user !== undefined,
              ),
          )
          .catch(() => false);
        if (ready) return;
      }
      await page.waitForTimeout(200);
    }
    throw new Error(
      "Clerk session did not settle within 20s (user still absent) — check CLERK keys/instance health",
    );
  } finally {
    page.off("framenavigated", onNavigated);
  }
}

export async function signInClerkTestUser(page: Page): Promise<void> {
  const usable = await ensureClerkTestingEnv();
  test.skip(
    !usable,
    "Clerk test keys not configured (set pk_test_/sk_test_ in .env.local); skipping authenticated spec",
  );
  await setupClerkTestingToken({ page });
  await page.goto("/");
  await clerk.signIn({ page, emailAddress: E2E_CLERK_TEST_EMAIL });
  await waitForSignInNavigationsToSettle(page);
}
