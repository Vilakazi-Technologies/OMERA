import { expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { readFileSync } from "node:fs";
import { answerQuestion } from "@/lib/forms/questions";
import {
  pairRegistrationIdentity,
  RECORDED_LEGAL_NAME,
} from "@/lib/forms/registration-identity";
import { CAPABILITIES } from "@/components/landing/capabilities";

it("pairs a supplied registration number with the recorded legal name", () => {
  expect(RECORDED_LEGAL_NAME).toBe("MPETHWA TECHNOLOGIES (Pty) Ltd");
  expect(pairRegistrationIdentity("2020/123456/07", RECORDED_LEGAL_NAME)).toBe(
    "2020/123456/07, MPETHWA TECHNOLOGIES (Pty) Ltd",
  );
});

it("does not invent a registration number or a second company", () => {
  expect(pairRegistrationIdentity(null, RECORDED_LEGAL_NAME)).toBeNull();
  expect(pairRegistrationIdentity("MPETHWA TECHNOLOGIES (Pty) Ltd", RECORDED_LEGAL_NAME)).toBeNull();
  expect(pairRegistrationIdentity("2020/123456/07", "")).toBeNull();
});

it("does not pair the legal name on the client", () => {
  const flow = answerQuestion(
    {
      fields: [
        {
          id: "reg",
          label: "Company registration",
          prompt: "Company registration",
          required: true,
        },
      ],
      currentIndex: 0,
      languageId: "eng",
    },
    "2020/123456/07",
  );
  // Pairing is server-side (PATCH): the client keeps the typed answer.
  expect(flow.fields[0]?.value).toBe("2020/123456/07");
});

it("accepts a registration answer that already includes the name", () => {
  const flow = answerQuestion(
    {
      fields: [
        {
          id: "reg",
          label: "Company registration",
          prompt: "Company registration",
          required: true,
        },
      ],
      currentIndex: 0,
      languageId: "eng",
    },
    "2020/123456/07, MPETHWA TECHNOLOGIES (Pty) Ltd",
  );
  expect(flow.fields[0]?.value).toBe("2020/123456/07, MPETHWA TECHNOLOGIES (Pty) Ltd");
});

it("keeps the legal name off the marketing site and out of client code", () => {
  const clientSources = [
    readFileSync("src/app/(platform)/form/page.tsx", "utf8"),
    readFileSync("src/lib/forms/questions.ts", "utf8"),
  ].join("\n");
  expect(clientSources).not.toContain("MPETHWA TECHNOLOGIES");
  expect(clientSources).not.toContain("registration-identity");
  const marketing = [
    ...CAPABILITIES.map((item) => `${item.title} ${item.description}`),
    readFileSync("src/components/landing/landing-page.tsx", "utf8"),
  ].join("\n");
  expect(marketing).not.toContain("Vilakazi Technologies");
  expect(marketing).not.toContain("MPETHWA TECHNOLOGIES");
  expect(marketing).not.toContain("2020/123456/07");
});
