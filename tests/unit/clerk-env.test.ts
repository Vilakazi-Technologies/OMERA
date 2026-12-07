import { expect, it } from "vitest";
import { hasUsableClerkKeys } from "../e2e/clerk-env";

function publishableKey(prefix: "pk_test_" | "pk_live_", host: string): string {
  return prefix + Buffer.from(`${host}$`).toString("base64url");
}

const TEST_HOST = "app.clerk.accounts.dev";
const TEST_SECRET = "sk_test_example123"; // gitleaks:allow -- fake fixture, not a real key

it("accepts a pk_test_ key on a *.clerk.accounts.dev host with an sk_test_ secret", () => {
  expect(
    hasUsableClerkKeys({
      publishableKey: publishableKey("pk_test_", TEST_HOST),
      secretKey: TEST_SECRET,
    }),
  ).toBe(true);
});

it("rejects a pk_live_ publishable key even on a test-looking host", () => {
  expect(
    hasUsableClerkKeys({
      publishableKey: publishableKey("pk_live_", TEST_HOST),
      secretKey: TEST_SECRET,
    }),
  ).toBe(false);
});

it("rejects a pk_test_ key whose decoded host is not *.clerk.accounts.dev", () => {
  expect(
    hasUsableClerkKeys({
      publishableKey: publishableKey("pk_test_", "clerk.example.com"),
      secretKey: TEST_SECRET,
    }),
  ).toBe(false);
});

it("rejects a live secret key", () => {
  expect(
    hasUsableClerkKeys({
      publishableKey: publishableKey("pk_test_", TEST_HOST),
      secretKey: "sk_live_example123", // gitleaks:allow -- fake fixture, not a real key
    }),
  ).toBe(false);
});

it("still rejects the CI dummy pair and missing keys", () => {
  expect(
    hasUsableClerkKeys({
      publishableKey: publishableKey("pk_test_", "dummy.clerk.accounts.dev"),
      secretKey: "sk_test_dummy",
    }),
  ).toBe(false);
  expect(hasUsableClerkKeys({})).toBe(false);
  expect(
    hasUsableClerkKeys({
      publishableKey: publishableKey("pk_test_", TEST_HOST),
      secretKey: "sk_test_dummy",
    }),
  ).toBe(false);
});
