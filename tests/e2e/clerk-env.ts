import { existsSync, readFileSync } from "node:fs";

/**
 * Shared, secret-free helpers for the optional Clerk e2e harness.
 *
 * Authenticated specs need a real Clerk *test* instance
 * (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` / `CLERK_SECRET_KEY` in
 * `.env.local`). When those keys are absent — or are the dummy values
 * used by CI (`pk_test_` for `dummy.clerk.accounts.dev` +
 * `sk_test_dummy`) — the harness must degrade to "skip authenticated
 * specs" instead of failing every public spec. Values are only ever
 * read into this process; they are never logged or written to disk.
 */

export const E2E_CLERK_TEST_EMAIL = "e2e-clerk@example.com";

const PUBLISHABLE_KEY_NAME = "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY";
const SECRET_KEY_NAME = "CLERK_SECRET_KEY";

/** Reads the two Clerk keys from `.env.local` (no logging of values). */
export function readClerkKeysFromDotEnvLocal(dotEnvPath = ".env.local"): {
  publishableKey?: string;
  secretKey?: string;
} {
  const fromEnv: { publishableKey?: string; secretKey?: string } = {};
  if (process.env[PUBLISHABLE_KEY_NAME]) {
    fromEnv.publishableKey = process.env[PUBLISHABLE_KEY_NAME];
  }
  if (process.env[SECRET_KEY_NAME]) {
    fromEnv.secretKey = process.env[SECRET_KEY_NAME];
  }
  if (fromEnv.publishableKey && fromEnv.secretKey) return fromEnv;
  if (!existsSync(dotEnvPath)) return fromEnv;

  for (const rawLine of readFileSync(dotEnvPath, "utf8").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const name = line.slice(0, eq).trim();
    const value = line
      .slice(eq + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, "$2");
    if (name === PUBLISHABLE_KEY_NAME && !fromEnv.publishableKey) {
      fromEnv.publishableKey = value;
    } else if (name === SECRET_KEY_NAME && !fromEnv.secretKey) {
      fromEnv.secretKey = value;
    }
  }
  return fromEnv;
}

/**
 * Derives the Clerk Frontend API host from a publishable key:
 * base64url-decode the suffix after `pk_test_`/`pk_live_`, e.g.
 * `pk_test_<base64url("app.clerk.accounts.dev$")>`.
 */
export function frontendApiFromPublishableKey(
  publishableKey: string,
): string | undefined {
  const suffix = publishableKey.replace(/^pk_(test|live)_/, "");
  if (!suffix || suffix === publishableKey) return undefined;
  try {
    const decoded = Buffer.from(suffix, "base64url").toString("utf8");
    const host = decoded.replace(/\$$/, "").trim();
    return host || undefined;
  } catch {
    return undefined;
  }
}

/**
 * True only when both keys look like a real Clerk *test* instance:
 * a `pk_test_` publishable key on a `*.clerk.accounts.dev` host plus an
 * `sk_test_` secret. Live keys (`pk_live_`/`sk_live_`), non-Clerk hosts,
 * the CI dummy pair, and missing keys do not pass.
 */
export function hasUsableClerkKeys(keys = readClerkKeysFromDotEnvLocal()): boolean {
  const { publishableKey, secretKey } = keys;
  if (!publishableKey || !secretKey) return false;
  if (secretKey === "sk_test_dummy") return false;
  if (!secretKey.startsWith("sk_test_")) return false;
  if (!publishableKey.startsWith("pk_test_")) return false;
  const host = frontendApiFromPublishableKey(publishableKey);
  if (!host || host === "dummy.clerk.accounts.dev") return false;
  if (!host.endsWith(".clerk.accounts.dev")) return false;
  return true;
}

/**
 * Loads the Clerk keys from `.env.local` into `process.env` (without
 * overwriting values already present) so helpers that read env at call
 * time (`@clerk/testing` sign-in, Backend client) see them. Returns the
 * keys that are now usable.
 */
export function loadClerkKeysIntoProcessEnv(): {
  publishableKey?: string;
  secretKey?: string;
  usable: boolean;
} {
  const keys = readClerkKeysFromDotEnvLocal();
  if (keys.publishableKey && !process.env[PUBLISHABLE_KEY_NAME]) {
    process.env[PUBLISHABLE_KEY_NAME] = keys.publishableKey;
  }
  if (keys.secretKey && !process.env[SECRET_KEY_NAME]) {
    process.env[SECRET_KEY_NAME] = keys.secretKey;
  }
  return { ...keys, usable: hasUsableClerkKeys(keys) };
}
