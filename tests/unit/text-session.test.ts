import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/forms/document-brief", () => ({
  buildDocumentBrief: vi.fn(async () => {
    throw new Error("CHAT_UNAVAILABLE");
  }),
}));
import { extractXlsxText } from "@/lib/forms/office-text";
import { prepareTextForm } from "@/lib/forms/text-session";

async function buildXlsx(
  rows: Array<Array<string>>,
): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  const escapeXml = (value: string) =>
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  const cols = ["A", "B", "C", "D", "E", "F"];
  const sheetRows = rows
    .map((row, rowIndex) => {
      const cells = row
        .map(
          (cell, colIndex) =>
            `<c r="${cols[colIndex]}${rowIndex + 1}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`,
        )
        .join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

describe("xlsx text-session bridge", () => {
  it("extractXlsxText returns sheet text for a readable workbook", async () => {
    const bytes = await buildXlsx([
      ["Item", "Qty", "Unit price"],
      ["Widget", "2", "12.5"],
    ]);
    const text = await extractXlsxText(bytes);
    expect(text).toContain("Item | Qty | Unit price");
    expect(text).toContain("Widget | 2 | 12.5");
  });

  it("extractXlsxText returns empty string instead of printable zip garbage for a non-workbook zip", async () => {
    const zip = new JSZip();
    zip.file("hello.txt", "not a spreadsheet at all");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    expect(await extractXlsxText(bytes)).toBe("");
  });

  it("synthesizes fields from headers when text inference finds none", async () => {
    const bytes = await buildXlsx([
      ["Item", "Qty", "Unit price"],
      ["Widget", "2", "12.5"],
      ["Gadget", "1", "4"],
    ]);
    const prepared = await prepareTextForm({
      kind: "xlsx",
      bytes,
      fileName: "pricing.xlsx",
      languageId: "eng",
    });
    const labels = prepared.fields.map((field) => field.label);
    expect(labels).toContain("Unit price");
    expect(prepared.fields.length).toBeGreaterThan(0);
    expect(prepared.thin).toBe(false);
    const unitPrice = prepared.fields.find(
      (field) => field.label === "Unit price",
    );
    expect(unitPrice?.kind).toBe("text");
    expect(unitPrice?.prompt).toContain("Unit price");
    // ids are unique even if headers repeat a shape
    expect(new Set(prepared.fields.map((field) => field.id)).size).toBe(
      prepared.fields.length,
    );
  });

  it("does not synthesize header fields when text inference already found fields", async () => {
    // First cell carries a labeled blank so infer-from-text finds "Full name";
    // the header bridge must not then duplicate the sheet as questions.
    const bytes = await buildXlsx([
      ["Full name: ______", "Qty", "Unit price"],
      ["Widget", "2", "12.5"],
    ]);
    const prepared = await prepareTextForm({
      kind: "xlsx",
      bytes,
      fileName: "form.xlsx",
      languageId: "eng",
    });
    const labels = prepared.fields.map((field) => field.label);
    expect(labels.some((label) => /full name/i.test(label))).toBe(true);
    expect(labels).not.toContain("Unit price");
  });

  it("an empty spreadsheet is thin with no fields", async () => {
    const zip = new JSZip();
    zip.file(
      "xl/workbook.xml",
      `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets></sheets></workbook>`,
    );
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const prepared = await prepareTextForm({
      kind: "xlsx",
      bytes,
      fileName: "empty.xlsx",
      languageId: "eng",
    });
    expect(prepared.thin).toBe(true);
    expect(prepared.fields).toEqual([]);
  });
});
