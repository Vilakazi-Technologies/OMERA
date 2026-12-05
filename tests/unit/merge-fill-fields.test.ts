import { expect, it } from "vitest";
import { mergeFillFields } from "@/lib/forms/merge-fill-fields";
import type { StoredFormField } from "@/lib/db/form-sessions";

function field(
  id: string,
  label: string,
  kind: StoredFormField["kind"] = "text",
): StoredFormField {
  return {
    id,
    label,
    type: "text",
    required: true,
    prompt: `What is the ${label}?`,
    kind,
  };
}

it("keeps AcroForm ids and adds printed blanks the widgets missed", () => {
  const merged = mergeFillFields(
    [field("full_name", "Full name")],
    [field("field_1_full_name", "Full name"), field("field_2_csd_number", "CSD number")],
  );
  expect(merged.find((row) => row.label === "Full name")?.id).toBe("full_name");
  expect(merged.map((row) => row.label)).toEqual(
    expect.arrayContaining(["Full name", "CSD number"]),
  );
});

it.each([
  ["Price", "Unit price"],
  ["Name", "Company name"],
  ["Date", "Date of birth"],
])("keeps distinct fields %j and %j as separate questions", (first, second) => {
  const merged = mergeFillFields(
    [field("first_field", first)],
    [field("second_field", second)],
  );
  expect(merged.map((row) => row.label)).toEqual(
    expect.arrayContaining([first, second]),
  );
  expect(merged).toHaveLength(2);
});

it("does not collapse a multi-token subset that is not a prefix", () => {
  const merged = mergeFillFields(
    [field("unit_price", "Unit price")],
    [field("price_per_unit", "Price per unit")],
  );
  expect(merged.map((row) => row.label)).toEqual(
    expect.arrayContaining(["Unit price", "Price per unit"]),
  );
  expect(merged).toHaveLength(2);
});

it("still collapses a label that extends a two-token label as a prefix", () => {
  const merged = mergeFillFields(
    [field("unit_price", "Unit price")],
    [field("unit_price_ex_vat", "Unit price excluding VAT")],
  );
  expect(merged).toHaveLength(1);
  expect(merged[0]?.label).toBe("Unit price");
});

it("still collapses exact duplicates differing only by case or punctuation", () => {
  const merged = mergeFillFields(
    [field("unit_price", "Unit price:")],
    [field("unit_price_2", "unit price.")],
  );
  expect(merged).toHaveLength(1);
});

it("does not duplicate Name when Full name already exists", () => {
  const merged = mergeFillFields(
    [field("field_1_full_name", "Full name")],
    [field("field_1_name", "Name")],
  );
  expect(merged).toHaveLength(1);
  expect(merged[0]?.label).toBe("Full name");
});
