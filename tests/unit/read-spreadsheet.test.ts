import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseCsvText, type CsvTable } from "@/lib/csv/parse-csv";
import {
  readSpreadsheetTable,
  spreadsheetToText,
  tableToCsvText,
} from "@/lib/csv/read-spreadsheet";

/**
 * Builds a minimal .xlsx (zip) in-test: workbook + rels pointing at a
 * non-default sheet path, optional shared strings, and caller-supplied
 * sheet rows. Exercises inlineStr, shared-string, numeric, boolean and
 * formula-string cells the way Excel/Google Sheets emit them.
 */
async function buildWorkbook(opts: {
  sheetRowsXml?: string;
  sharedStringsXml?: string | null;
  workbookXml?: string | null;
  relsXml?: string | null;
  sheetTarget?: string;
}): Promise<Uint8Array> {
  const target = opts.sheetTarget ?? "worksheets/sheet1.xml";
  const zip = new JSZip();
  const workbookXml =
    opts.workbookXml === undefined
      ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`
      : opts.workbookXml;
  if (workbookXml !== null) zip.file("xl/workbook.xml", workbookXml);
  const relsXml =
    opts.relsXml === undefined
      ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${target}"/></Relationships>`
      : opts.relsXml;
  if (relsXml !== null) zip.file("xl/_rels/workbook.xml.rels", relsXml);
  if (opts.sharedStringsXml) {
    zip.file("xl/sharedStrings.xml", opts.sharedStringsXml);
  }
  if (opts.sheetRowsXml !== undefined) {
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${opts.sheetRowsXml}</sheetData></worksheet>`;
    zip.file(`xl/${target}`, sheetXml);
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const SHARED = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="6" uniqueCount="6">` +
  `<si><t>Qty</t></si>` +
  `<si><t>Unit price</t></si>` +
  `<si><t>Widget</t></si>` +
  `<si><r><t>Gad</t></r><r><t>get</t></r></si>` +
  `<si><t>Fish &amp; Chips</t></si>` +
  `<si><t>Say &quot;hi&quot;</t></si>` +
  `</sst>`;

const MAIN_ROWS =
  `<row r="1">` +
  `<c r="A1" t="inlineStr"><is><t>Item</t></is></c>` +
  `<c r="B1" t="s"><v>0</v></c>` +
  `<c r="C1" t="s"><v>1</v></c>` +
  `</row>` +
  `<row r="2">` +
  `<c r="A2" t="s"><v>2</v></c>` +
  `<c r="B2"><v>2</v></c>` +
  `<c r="C2"><v>12.5</v></c>` +
  `</row>` +
  `<row r="3">` +
  `<c r="A3" t="inlineStr"><is><t>Widget, large</t></is></c>` +
  `<c r="B3"><v>3</v></c>` +
  `<c r="C3"><v>9.25</v></c>` +
  `</row>` +
  `<row r="4">` +
  `<c r="A4" t="s"><v>3</v></c>` +
  `<c r="B4"><v>1</v></c>` +
  `<c r="C4"><v>4</v></c>` +
  `</row>` +
  `<row r="5">` +
  `<c r="A5" t="s"><v>4</v></c>` +
  `<c r="B5" t="b"><v>1</v></c>` +
  `<c r="C5" t="str"><v>formula-result</v></c>` +
  `</row>` +
  `<row r="6">` +
  `<c r="A6" t="s"><v>5</v></c>` +
  `<c r="B6"><v>5</v></c>` +
  `<c r="C6"><v>6</v></c>` +
  `</row>`;

describe("readSpreadsheetTable", () => {
  it("reads the first worksheet via workbook rels, with numeric cells as raw strings", async () => {
    const bytes = await buildWorkbook({
      sheetRowsXml: MAIN_ROWS,
      sharedStringsXml: SHARED,
      // Non-default sheet path proves the rels target is honoured.
      sheetTarget: "worksheets/data.xml",
    });
    const table = await readSpreadsheetTable(bytes);
    expect(table.headers).toEqual(["Item", "Qty", "Unit price"]);
    expect(table.rows).toEqual([
      ["Widget", "2", "12.5"],
      ["Widget, large", "3", "9.25"],
      // Rich-text shared string runs are concatenated.
      ["Gadget", "1", "4"],
      // Boolean and formula-string cells, &amp; entity decoded.
      ["Fish & Chips", "TRUE", "formula-result"],
      // &quot; entities decoded.
      ['Say "hi"', "5", "6"],
    ]);
  });

  it("pads ragged rows and falls back to Column N for blank headers", async () => {
    const bytes = await buildWorkbook({
      sharedStringsXml: null,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c>` +
        `<c r="C1" t="inlineStr"><is><t>Price</t></is></c></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><t>Widget</t></is></c></row>`,
    });
    const table = await readSpreadsheetTable(bytes);
    expect(table.headers).toEqual(["Item", "Column 2", "Price"]);
    expect(table.rows).toEqual([["Widget", "", ""]]);
  });

  it("throws EMPTY_SPREADSHEET for a workbook with no sheets", async () => {
    const bytes = await buildWorkbook({
      workbookXml: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets></sheets></workbook>`,
      sheetRowsXml: undefined,
    });
    await expect(readSpreadsheetTable(bytes)).rejects.toThrow(
      "EMPTY_SPREADSHEET",
    );
  });

  it("throws EMPTY_SPREADSHEET for a sheet with no rows", async () => {
    const bytes = await buildWorkbook({ sheetRowsXml: "" });
    await expect(readSpreadsheetTable(bytes)).rejects.toThrow(
      "EMPTY_SPREADSHEET",
    );
  });

  it("replaces out-of-range numeric refs with U+FFFD and never double-decodes", async () => {
    const shared =
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<si><t>Bad &#x110000; and &#xD800; refs</t></si>` +
      `<si><t>&#38;quot;</t></si>` +
      `<si><t>&#38;amp;</t></si>` +
      `<si><t>&#65;&#x42;</t></si>` +
      `</sst>`;
    const row = (r: number, sharedIndex: number, secondCell: string) =>
      `<row r="${r}"><c r="A${r}" t="s"><v>${sharedIndex}</v></c>${secondCell}</row>`;
    const bytes = await buildWorkbook({
      sharedStringsXml: shared,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c>` +
        `<c r="B1" t="inlineStr"><is><t>Qty</t></is></c></row>` +
        row(2, 0, `<c r="B2"><v>1</v></c>`) +
        row(3, 1, `<c r="B3"><v>2</v></c>`) +
        row(4, 2, `<c r="B4"><v>3</v></c>`) +
        // Valid decimal/hex refs still decode; t="e" error cells pass through as text.
        row(5, 3, `<c r="B5" t="e"><v>#DIV/0!</v></c>`),
    });
    const table = await readSpreadsheetTable(bytes);
    expect(table.rows).toEqual([
      ["Bad \uFFFD and \uFFFD refs", "1"],
      ["&quot;", "2"],
      ["&amp;", "3"],
      ["AB", "#DIV/0!"],
    ]);
  });

  it("throws SPREADSHEET_TOO_LARGE when decompressed entries exceed the budget", async () => {
    const bytes = await buildWorkbook({
      sharedStringsXml: null,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><t>${"x".repeat(1_000_000)}</t></is></c></row>`,
    });
    await expect(
      readSpreadsheetTable(bytes, { maxDecompressedBytes: 100_000 }),
    ).rejects.toThrow("SPREADSHEET_TOO_LARGE");
    await expect(
      spreadsheetToText(bytes, { maxDecompressedBytes: 100_000 }),
    ).rejects.toThrow("SPREADSHEET_TOO_LARGE");
    // The same bytes are fine under the default budget.
    const table = await readSpreadsheetTable(bytes);
    expect(table.headers).toEqual(["Item"]);
    expect(table.rows[0][0]).toHaveLength(1_000_000);
  });

  it("throws EMPTY_SPREADSHEET for bytes that are not a workbook zip", async () => {
    const zip = new JSZip();
    zip.file("hello.txt", "not a spreadsheet");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    await expect(readSpreadsheetTable(bytes)).rejects.toThrow(
      "EMPTY_SPREADSHEET",
    );
  });
});

describe("spreadsheetToText", () => {
  it("joins rows with ' | ' and newlines, header first", async () => {
    const bytes = await buildWorkbook({
      sheetRowsXml: MAIN_ROWS,
      sharedStringsXml: SHARED,
    });
    const text = await spreadsheetToText(bytes);
    const lines = text.split("\n");
    expect(lines[0]).toBe("Item | Qty | Unit price");
    expect(lines[1]).toBe("Widget | 2 | 12.5");
    expect(text).toContain("Widget, large | 3 | 9.25");
  });

  it("cuts at the last newline at or before the cap, not mid-row", async () => {
    const manyRows = Array.from({ length: 1000 }, (_, i) => {
      const r = i + 2;
      return `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${"y".repeat(100)}</t></is></c></row>`;
    }).join("");
    const bytes = await buildWorkbook({
      sharedStringsXml: null,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>` +
        manyRows,
    });
    const text = await spreadsheetToText(bytes);
    expect(text.length).toBeLessThanOrEqual(80_000);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("backs off a lone high surrogate when no newline falls within the cap", async () => {
    const headerCell = `a${"😀".repeat(50_000)}`;
    const bytes = await buildWorkbook({
      sharedStringsXml: null,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>${headerCell}</t></is></c></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c></row>`,
    });
    const text = await spreadsheetToText(bytes);
    expect(text.length).toBeLessThanOrEqual(80_000);
    expect(text.length).toBe(79_999);
    const lastCode = text.charCodeAt(text.length - 1);
    expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
  });

  it("caps total characters at the shared text budget", async () => {
    const longCell = "x".repeat(90_000);
    const bytes = await buildWorkbook({
      sharedStringsXml: null,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><t>${longCell}</t></is></c></row>`,
    });
    const text = await spreadsheetToText(bytes);
    expect(text.length).toBeLessThanOrEqual(80_000);
  });
});

describe("tableToCsvText", () => {
  it("round-trips through parseCsvText for cells with commas, quotes and newlines", () => {
    const table: CsvTable = {
      headers: ["Item", "Note", "Qty"],
      rows: [
        ["Widget, large", 'Say "hi"', "2"],
        ["Multi\nline", "plain", "3"],
      ],
    };
    const csv = tableToCsvText(table);
    expect(csv).toContain('"Widget, large"');
    expect(csv).toContain('"Say ""hi"""');
    expect(parseCsvText(csv)).toEqual(table);
  });

  it("round-trips headers and cells containing semicolons", () => {
    const table: CsvTable = {
      headers: ["Qty; sold; total", "Price"],
      rows: [
        ["a;b", "12.5"],
        ["c", "9"],
      ],
    };
    const csv = tableToCsvText(table);
    expect(csv).toContain('"Qty; sold; total"');
    expect(parseCsvText(csv)).toEqual(table);
  });

  it("round-trips headers and cells containing tabs", () => {
    const table: CsvTable = {
      headers: ["A\tB\tC", "Qty"],
      rows: [
        ["a\tb", "2"],
        ["plain", "3"],
      ],
    };
    const csv = tableToCsvText(table);
    expect(csv).toContain('"A\tB\tC"');
    expect(parseCsvText(csv)).toEqual(table);
  });

  it("joins simple tables with commas and newlines", () => {
    const table: CsvTable = {
      headers: ["Item", "Qty"],
      rows: [["Widget", "2"]],
    };
    expect(tableToCsvText(table)).toBe("Item,Qty\nWidget,2");
  });
});
