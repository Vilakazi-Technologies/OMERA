import { expect, it } from "vitest";
import {
  askForFillItem,
  humanQuestionLabel,
  isAnswerOrAttachItem,
  isBoilerplateInstruction,
  isJunkFragment,
  isModelFillItem,
  promptForFillItem,
} from "@/lib/forms/fill-item-filter";

it("never treats disqualification scraps as fill-in questions", () => {
  expect(
    isBoilerplateInstruction(
      "the paid will be disqualified automatically",
      "the paid will be disqualified automatically",
      "the bid will be disqualified automatically:",
    ),
  ).toBe(true);
  expect(
    isModelFillItem(
      "the paid will be disqualified automatically",
      "What is your paid",
    ),
  ).toBe(false);
  expect(isJunkFragment("paid")).toBe(true);
  expect(
    isAnswerOrAttachItem(
      "the bid will be disqualified automatically",
      "the paid will be disqualified automatically:",
    ),
  ).toBe(false);
});

it("asks amount labels as amounts", () => {
  for (const label of ["Bid price", "Unit price", "Amount requested", "Total"]) {
    expect(askForFillItem(label, "text"), label).toMatch(/amount/i);
  }
  expect(askForFillItem("Widget — Unit price", "text")).toMatch(/amount/i);
});

it("asks quantity labels as quantities", () => {
  for (const label of ["Qty", "Quantity"]) {
    expect(askForFillItem(label, "text"), label).toMatch(/quantity|how many/i);
  }
});

it("asks date labels as dates", () => {
  for (const label of ["Date of signing", "Expiry date"]) {
    expect(askForFillItem(label, "text"), label).toMatch(/date/i);
    expect(askForFillItem(label, "text"), label).toMatch(/^What date\b/i);
  }
});

it("asks ID and reference labels as numbers", () => {
  for (const label of ["ID number", "Reference number", "Account number"]) {
    expect(askForFillItem(label, "text"), label).toMatch(/number/i);
    expect(askForFillItem(label, "text"), label).toMatch(/^What number\b/i);
  }
});

it("keeps the generic wording for labels that are not amount, quantity, date or number", () => {
  expect(askForFillItem("Full name", "text")).toBe("What should I enter for Full name?");
  expect(askForFillItem("Department", "text")).toBe("What should I enter for Department?");
  expect(askForFillItem("Company name", "text")).toBe(
    "What should I enter for Company name?",
  );
});

it("keeps signature, question and returnable wording ahead of the numeric branches", () => {
  expect(askForFillItem("Signature", "signature")).toBe(
    "Say or type the name to sign for Signature.",
  );
  expect(askForFillItem("What quantity do you require?", "text")).toBe(
    "What quantity do you require?",
  );
  expect(askForFillItem("SBD 4", "text")).toMatch(/attach/i);
});

it("keeps real tender blanks and SBD returnables", () => {
  expect(isAnswerOrAttachItem("NAME OF BIDDER", "NAME OF BIDDER: …………")).toBe(
    true,
  );
  expect(isAnswerOrAttachItem("SBD 4", "Bidders Disclosure (SBD 4)")).toBe(true);
  expect(isModelFillItem("CSD number", "What is the CSD number?")).toBe(true);
});

it("keeps a box after a colon as a real fill-in", () => {
  expect(isAnswerOrAttachItem("Consent", "Consent: [ ]")).toBe(true);
});

it("keeps ordinary form labels so generic PDFs are not over-filtered", () => {
  expect(isAnswerOrAttachItem("Full name", "Full name: ______")).toBe(true);
  expect(isAnswerOrAttachItem("Department", "Department: ______")).toBe(true);
  expect(isAnswerOrAttachItem("Employee number", "Employee number: ______")).toBe(
    true,
  );
  expect(isModelFillItem("First name", "What is your first name?")).toBe(true);
  expect(isModelFillItem("Email address", "What is the email address?")).toBe(
    true,
  );
});

it("drops page markers, mid-sentence scraps, and warning lines that end in a blank", () => {
  expect(isJunkFragment("Page 4")).toBe(true);
  expect(isJunkFragment("Page 4 of 12")).toBe(true);
  expect(isJunkFragment("— 3 —")).toBe(true);
  expect(isJunkFragment("what is your paid")).toBe(true);
  expect(humanQuestionLabel("the paid will be disqualified automatically")).toBe(
    null,
  );
  expect(
    isBoilerplateInstruction(
      "the bid will be disqualified automatically",
      "the bid will be disqualified automatically",
      "the bid will be disqualified automatically: ______",
    ),
  ).toBe(true);
  expect(
    isAnswerOrAttachItem(
      "following documents the bid will be",
      "following documents the bid will be: ______",
    ),
  ).toBe(false);
  expect(promptForFillItem("paid", "text")).toBe("");
  expect(promptForFillItem("NAME OF BIDDER", "text")).toBe("Bidder name");
  expect(promptForFillItem("CSD number", "text")).toBe("CSD number");
  expect(promptForFillItem("Tax reference", "text")).toBe("Tax reference");
  expect(promptForFillItem("Signature", "signature")).toBe("Signature");
});
