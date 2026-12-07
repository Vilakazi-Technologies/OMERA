import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseCsvText, type CsvTable } from "@/lib/csv/parse-csv";
import {
  accumulateEntryBytes,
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

/**
 * Patches the uncompressed-size fields (local header + central directory)
 * of one entry down to 10 bytes while leaving the real data untouched, so
 * a reader that only trusts declared sizes is fooled but a streaming
 * reader counts the actual decompressed bytes.
 */
function forgeSheetUncompressedSize(
  source: Uint8Array,
  sheetTarget: string,
  forgedSize = 10,
): Uint8Array {
  const bytes = new Uint8Array(source);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entryName = `xl/${sheetTarget}`;
  const signatureAt = (offset: number) =>
    view.getUint32(offset, true);

  // End of central directory: search backwards for PK\x05\x06.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (signatureAt(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("no end of central directory");
  let central = view.getUint32(eocd + 16, true);

  for (;;) {
    if (signatureAt(central) !== 0x02014b50) break;
    const nameLen = view.getUint16(central + 28, true);
    const extraLen = view.getUint16(central + 30, true);
    const commentLen = view.getUint16(central + 32, true);
    const name = new TextDecoder().decode(
      bytes.subarray(central + 46, central + 46 + nameLen),
    );
    if (name === entryName) {
      view.setUint32(central + 24, forgedSize, true);
      const local = view.getUint32(central + 42, true);
      if (signatureAt(local) !== 0x04034b50) {
        throw new Error("local header signature mismatch");
      }
      view.setUint32(local + 22, forgedSize, true);
      return bytes;
    }
    central += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`entry not found: ${entryName}`);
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
    expect(table.headerRowIndex).toBe(0);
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

  it("strips phonetic rPh runs from shared and inline strings", async () => {
    const shared =
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<si><r><t>Main</t></r><rPh sb="1" ea="3"><t>PHONETIC</t></rPh></si>` +
      `</sst>`;
    const bytes = await buildWorkbook({
      sharedStringsXml: shared,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Word</t></is></c>` +
        `<c r="B1" t="inlineStr"><is><t>Note</t></is></c></row>` +
        `<row r="2"><c r="A2" t="s"><v>0</v></c>` +
        `<c r="B2" t="inlineStr"><is><r><t>Keep</t></r><rPh sb="1" ea="2"><t>DROP</t></rPh></is></c></row>`,
    });
    const table = await readSpreadsheetTable(bytes);
    expect(table.rows).toEqual([["Main", "Keep"]]);
  });

  it("keeps CDATA content verbatim without decoding its entities", async () => {
    const shared =
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<si><t><![CDATA[A &amp; B &#65;]]></t></si>` +
      `<si><t>Fish &amp; Chips</t></si>` +
      `</sst>`;
    const bytes = await buildWorkbook({
      sharedStringsXml: shared,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>` +
        `<row r="2"><c r="A2" t="s"><v>0</v></c></row>` +
        `<row r="3"><c r="A3" t="s"><v>1</v></c></row>`,
    });
    const table = await readSpreadsheetTable(bytes);
    expect(table.rows).toEqual([["A &amp; B &#65;"], ["Fish & Chips"]]);
  });

  it("decodes adjacent surrogate-pair numeric refs into one code point", async () => {
    const shared =
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<si><t>&#xD83D;&#xDE00;</t></si>` +
      `<si><t>&#55357;&#56832;</t></si>` +
      `<si><t>lone &#xD83D; ref</t></si>` +
      `</sst>`;
    const bytes = await buildWorkbook({
      sharedStringsXml: shared,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>` +
        `<row r="2"><c r="A2" t="s"><v>0</v></c></row>` +
        `<row r="3"><c r="A3" t="s"><v>1</v></c></row>` +
        `<row r="4"><c r="A4" t="s"><v>2</v></c></row>`,
    });
    const table = await readSpreadsheetTable(bytes);
    expect(table.rows).toEqual([
      ["\u{1F600}"],
      ["\u{1F600}"],
      ["lone \uFFFD ref"],
    ]);
  });

  it("does not match a ct attribute tail as the cell type attribute", async () => {
    const shared =
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<si><t>Shared</t></si>` +
      `</sst>`;
    const bytes = await buildWorkbook({
      sharedStringsXml: shared,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c>` +
        `<c r="B1" t="inlineStr"><is><t>Qty</t></is></c></row>` +
        `<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" ct="s"><v>42</v></c></row>`,
    });
    const table = await readSpreadsheetTable(bytes);
    expect(table.rows).toEqual([["Shared", "42"]]);
  });

  it("throws MALFORMED_SPREADSHEET fast for a sheet of unterminated rows", async () => {
    const header =
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>`;
    const bytes = await buildWorkbook({
      sharedStringsXml: null,
      sheetRowsXml: header + "<row><c>".repeat(48_000),
    });
    await expect(readSpreadsheetTable(bytes)).rejects.toThrow(
      "MALFORMED_SPREADSHEET",
    );
  });

  it("throws MALFORMED_SPREADSHEET for unterminated shared strings", async () => {
    const bytes = await buildWorkbook({
      sharedStringsXml:
        `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<si><t>Item</t></si>` +
        "<si><t>never closed".repeat(100),
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><t>Widget</t></is></c></row>`,
    });
    await expect(readSpreadsheetTable(bytes)).rejects.toThrow(
      "MALFORMED_SPREADSHEET",
    );
  });

  it("throws SPREADSHEET_TOO_LARGE under a forged declared size via streaming", async () => {
    const bytes = await buildWorkbook({
      sharedStringsXml: null,
      sheetRowsXml:
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><t>${"x".repeat(200_000)}</t></is></c></row>`,
    });
    const forged = forgeSheetUncompressedSize(bytes, "worksheets/sheet1.xml");
    await expect(
      readSpreadsheetTable(forged, { maxDecompressedBytes: 100_000 }),
    ).rejects.toThrow("SPREADSHEET_TOO_LARGE");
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

describe("accumulateEntryBytes (shared decompression accounting)", () => {
  // Both the streaming path (per chunk) and the no-internalStream
  // fallback (once, with the materialized text's ACTUAL byte length)
  // account through this helper, so a forged declared size cannot
  // understate usage in either path. Forcing the fallback itself in an
  // integration test is impractical: with forged headers JSZip's own
  // end-of-stream size-mismatch error pre-empts the fallback check
  // (still fail-closed, different message), so actual-byte accounting
  // is pinned here at the shared helper both paths use.
  it("adds actual bytes under the limit without throwing", () => {
    const budget = { limit: 100_000, used: 90_000 };
    accumulateEntryBytes(budget, 5_000);
    expect(budget.used).toBe(95_000);
  });

  it("throws SPREADSHEET_TOO_LARGE when actual bytes cross the budget", () => {
    const budget = { limit: 100_000, used: 0 };
    // A forged declared size of 10 must not matter: only the actual
    // 200_000 decompressed bytes passed in are counted.
    expect(() => accumulateEntryBytes(budget, 200_000)).toThrow(
      "SPREADSHEET_TOO_LARGE",
    );
  });

  it("accounts cumulatively across entries", () => {
    const budget = { limit: 100_000, used: 0 };
    accumulateEntryBytes(budget, 60_000);
    expect(() => accumulateEntryBytes(budget, 50_000)).toThrow(
      "SPREADSHEET_TOO_LARGE",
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
      headerRowIndex: 0,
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
      headerRowIndex: 0,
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
      headerRowIndex: 0,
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
