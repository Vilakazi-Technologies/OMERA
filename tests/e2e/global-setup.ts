import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  E2E_CLERK_TEST_EMAIL,
  loadClerkKeysIntoProcessEnv,
} from "./clerk-env";

/**
 * Generates the deterministic AcroForm fixture the form specs upload:
 * two text fields ("full_name", "company") with drawn labels.
 * The generated PDF is gitignored; field names and labels are fixed.
 */
export default async function globalSetup(): Promise<void> {
  const fixturePath = "tests/e2e/fixtures/g4-acroform.pdf";
  mkdirSync(dirname(fixturePath), { recursive: true });

  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();

  page.drawText("Full name", {
    x: 72,
    y: 700,
    size: 12,
    font,
    color: rgb(0, 0, 0),
  });
  const fullName = form.createTextField("full_name");
  fullName.addToPage(page, { x: 72, y: 664, width: 300, height: 24 });

  page.drawText("Company", {
    x: 72,
    y: 620,
    size: 12,
    font,
    color: rgb(0, 0, 0),
  });
  const company = form.createTextField("company");
  company.addToPage(page, { x: 72, y: 584, width: 300, height: 24 });

  const bytes = await doc.save();
  writeFileSync(fixturePath, bytes);

  await setupClerkTesting();
}

/**
 * Optional Clerk harness (see clerk-auth.ts / clerk-env.ts).
 *
 * With usable `pk_test_`/`sk_test_` keys in `.env.local`:
 *   1. `clerkSetup()` from `@clerk/testing/playwright` fetches a
 *      testing token via the Clerk Backend API;
 *   2. the shared e2e test user is found-or-created via the Backend
 *      API (`clerkClient().users`), so `clerk.signIn({ emailAddress })`
 *      ticket sign-in can use it in every authenticated spec.
 *
 * Without usable keys (absent or the CI dummy pair) this is a logged
 * no-op: public specs still run and authenticated specs skip. Key
 * values are never logged.
 */
async function setupClerkTesting(): Promise<void> {
  const { secretKey, usable } = loadClerkKeysIntoProcessEnv();
  if (!usable || !secretKey) {
    console.log(
      "[e2e] Clerk keys absent/dummy; authenticated specs will skip",
    );
    return;
  }

  try {
    const { clerkSetup } = await import("@clerk/testing/playwright");
    await clerkSetup();

    // Backend client from @clerk/backend (the client @clerk/testing
    // itself uses): @clerk/nextjs/server cannot be imported in plain
    // Node ESM outside the Next.js bundler.
    const { createClerkClient } = await import("@clerk/backend");
    const client = createClerkClient({ secretKey });
    const existing = await client.users.getUserList({
      emailAddress: [E2E_CLERK_TEST_EMAIL],
    });
    if (!existing.data || existing.data.length === 0) {
      const base = {
        emailAddress: [E2E_CLERK_TEST_EMAIL],
        firstName: "E2E",
        lastName: "Clerk",
      };
      try {
        await client.users.createUser({
          ...base,
          skipPasswordRequirement: true,
        });
      } catch {
        // Instances that only allow password sign-in reject a
        // passwordless user; retry with a password derived at runtime
        // from the secret key (never stored in the repo).
        const derived = createHash("sha256")
          .update(secretKey)
          .digest("hex")
          .slice(0, 20);
        await client.users.createUser({
          ...base,
          password: `E2e!9${derived}`,
        });
      }
    }
    console.log("[e2e] Clerk testing setup ready (test user ensured)");
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "unknown Clerk setup error";
    throw new Error(
      `Clerk e2e setup failed (check pk_test_/sk_test_ in .env.local): ${message}`,
    );
  }
}
