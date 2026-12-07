import { expect, it } from "vitest";
import { fallbackFormFields, humanizeFieldId } from "@/lib/forms/field-labels";

it("humanizes_pdf_field_ids", () => {
  expect(humanizeFieldId("full_name")).toBe("Full name");
  expect(humanizeFieldId("employerName")).toBe("Employer Name");
});

it("builds_fallback_fields_without_ai", () => {
  const fields = fallbackFormFields([
    { id: "tax_number", kind: "text", required: true, initialValue: "" },
  ]);
  expect(fields[0].label).toBe("Tax number");
  expect(fields[0].required).toBe(true);
});

it("copies_issuer_prefill_into_the_stored_field", () => {
  const fields = fallbackFormFields([
    { id: "tax_number", kind: "text", required: true, initialValue: "ISSUER VALUE" },
    { id: "agree", kind: "checkbox", required: false, initialValue: true },
  ]);
  expect(fields[0].initialValue).toBe("ISSUER VALUE");
  expect(fields[1].initialValue).toBe(true);
});

it("downgrades_a_choice_with_no_options_to_a_text_field", () => {
  const fields = fallbackFormFields([
    { id: "method", kind: "choice", required: true, initialValue: "", options: [] },
  ]);
  expect(fields[0].kind).toBe("text");
  expect(fields[0].options).toBeUndefined();
});

it("prefers_widget_tooltips_over_field_ids", () => {
  const fields = fallbackFormFields([
    {
      id: "topmostSubform[0].f1_01",
      kind: "text",
      required: true,
      initialValue: "",
      widgetLabel: "Name of bidder",
    },
  ]);
  expect(fields[0].label).toBe("Name of bidder");
});
