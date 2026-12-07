import { describe, expect, it } from "vitest";
import {
  parseStrictXavaniFields,
  validateAnswerPatch,
  validateSubmittedAnswers,
  type CanonicalFieldDef,
} from "@/lib/forms/contracts";

const DEFS: CanonicalFieldDef[] = [
  { id: "full_name", kind: "text", required: true },
  { id: "permission", kind: "checkbox", required: false },
  { id: "method", kind: "choice", required: false, options: ["Email", "Phone"] },
];

const SUBSET_DEFS = DEFS;

function responseFor(
  ids: Array<{ id: string; label?: string; prompt?: string; options?: string[] }>,
) {
  return {
    fields: ids.map((entry) => ({
      label: `Label ${entry.id}`,
      prompt: `Question for ${entry.id}?`,
      ...entry,
    })),
  };
}

it("a_duplicate_field_id_is_rejected", () => {
  const response = responseFor([
    { id: "full_name" },
    { id: "full_name" },
    { id: "permission" },
    { id: "method" },
  ]);
  expect(() => parseStrictXavaniFields(response, DEFS)).toThrow(
    "DUPLICATE_FIELD_ID",
  );
});

it("an_added_field_id_is_rejected", () => {
  const response = responseFor([
    { id: "full_name" },
    { id: "permission" },
    { id: "method" },
    { id: "invented_field" },
  ]);
  expect(() => parseStrictXavaniFields(response, DEFS)).toThrow(
    "ADDED_FIELD_ID",
  );
});

it("an_omitted_field_id_is_rejected", () => {
  const response = responseFor([{ id: "full_name" }, { id: "permission" }]);
  expect(() => parseStrictXavaniFields(response, DEFS)).toThrow(
    "OMITTED_FIELD_ID",
  );
});

it("an_invalid_option_is_rejected", () => {
  const response = responseFor([
    { id: "full_name" },
    { id: "permission" },
    { id: "method", options: ["Email", "Carrier pigeon"] },
  ]);
  expect(() => parseStrictXavaniFields(response, DEFS)).toThrow(
    "INVALID_OPTION",
  );
});

it("exact_coverage_passes", () => {
  const response = responseFor([
    { id: "full_name" },
    { id: "permission" },
    { id: "method", options: ["Email", "Phone"] },
  ]);
  expect(parseStrictXavaniFields(response, DEFS)).toStrictEqual([
    { id: "full_name", label: "Label full_name", prompt: "Question for full_name?" },
    { id: "permission", label: "Label permission", prompt: "Question for permission?" },
    { id: "method", label: "Label method", prompt: "Question for method?" },
  ]);
});

describe("validateSubmittedAnswers", () => {
  it("an_incremental_subset_without_required_values_passes", () => {
    expect(() =>
      validateSubmittedAnswers(SUBSET_DEFS, { method: "Email" }),
    ).not.toThrow();
  });

  it("an_unknown_answer_id_is_rejected", () => {
    expect(() => validateSubmittedAnswers(SUBSET_DEFS, { invented: "x" })).toThrow(
      "UNKNOWN_ANSWER_ID",
    );
  });

  it("an_invalid_choice_is_rejected", () => {
    expect(() =>
      validateSubmittedAnswers(SUBSET_DEFS, { method: "Carrier pigeon" }),
    ).toThrow("INVALID_CHOICE");
  });

  it("a_wrong_value_type_is_rejected", () => {
    expect(() =>
      validateSubmittedAnswers(SUBSET_DEFS, { full_name: true as never }),
    ).toThrow("INVALID_ANSWER_TYPE");
  });

  it("an_answer_over_the_length_cap_is_rejected", () => {
    expect(() =>
      validateSubmittedAnswers(SUBSET_DEFS, {
        full_name: "x".repeat(10_001),
      }),
    ).toThrow("VALUE_TOO_LONG");
    expect(() =>
      validateSubmittedAnswers(SUBSET_DEFS, {
        full_name: "x".repeat(10_000),
      }),
    ).not.toThrow();
  });
});

describe("validateAnswerPatch with issuer prefill", () => {
  const PREFILLED_DEFS: CanonicalFieldDef[] = [
    { id: "full_name", kind: "text", required: true, initialValue: "ISSUER VALUE" },
    { id: "agree", kind: "checkbox", required: true, initialValue: true },
    {
      id: "method",
      kind: "choice",
      required: true,
      options: ["Email", "Phone"],
      initialValue: "Email",
    },
  ];

  it("an_untouched_required_field_with_an_initial_value_passes", () => {
    expect(() => validateAnswerPatch(PREFILLED_DEFS, {})).not.toThrow();
  });

  it("an_explicitly_blanked_required_field_does_not_fall_back_to_initial", () => {
    expect(() =>
      validateAnswerPatch(PREFILLED_DEFS, { full_name: "" }),
    ).toThrow("MISSING_REQUIRED_VALUE");
    expect(() =>
      validateAnswerPatch(PREFILLED_DEFS, { agree: false }),
    ).toThrow("MISSING_REQUIRED_VALUE");
    expect(() =>
      validateAnswerPatch(PREFILLED_DEFS, { method: "" }),
    ).toThrow("MISSING_REQUIRED_VALUE");
  });

  it("an_answer_over_the_length_cap_is_rejected", () => {
    expect(() =>
      validateAnswerPatch(DEFS, {
        full_name: "x".repeat(10_001),
        permission: false,
      }),
    ).toThrow("VALUE_TOO_LONG");
    expect(() =>
      validateAnswerPatch(DEFS, {
        full_name: "x".repeat(10_000),
        permission: false,
      }),
    ).not.toThrow();
  });

  it("an_untouched_required_field_with_an_empty_initial_is_missing", () => {
    const defs: CanonicalFieldDef[] = [
      { id: "full_name", kind: "text", required: true, initialValue: "" },
      { id: "agree", kind: "checkbox", required: true, initialValue: false },
    ];
    expect(() => validateAnswerPatch(defs, {})).toThrow(
      "MISSING_REQUIRED_VALUE",
    );
  });
});
