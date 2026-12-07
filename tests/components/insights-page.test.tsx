// @vitest-environment jsdom
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import InsightsPage from "@/app/(platform)/insights/page";

function colLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function textCell(col: number, row: number, value: string): string {
  return `<c r="${colLetter(col)}${row}" t="inlineStr"><is><t>${value}</t></is></c>`;
}

function numberCell(col: number, row: number, value: number): string {
  return `<c r="${colLetter(col)}${row}"><v>${value}</v></c>`;
}

/** Builds a tiny Item|Qty|Unit price workbook; pass "" rows for an empty sheet. */
async function buildXlsx(sheetRowsXml?: string): Promise<Uint8Array> {
  const rowsXml =
    sheetRowsXml ??
    `<row r="1">${textCell(0, 1, "Item")}${textCell(1, 1, "Qty")}${textCell(2, 1, "Unit price")}</row>` +
      `<row r="2">${textCell(0, 2, "Widget")}${numberCell(1, 2, 2)}${numberCell(2, 2, 12.5)}</row>` +
      `<row r="3">${textCell(0, 3, "Gadget")}${numberCell(1, 3, 3)}${numberCell(2, 3, 9.25)}</row>`;
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

function xlsxFile(name: string, bytes: Uint8Array): File {
  const file = new File([""], name, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () =>
      bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ),
  });
  return file;
}

function pickFile(input: HTMLInputElement, file: File) {
  fireEvent.change(input, { target: { files: [file] } });
}

function fileInput(): HTMLInputElement {
  const input = document.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error("missing file input");
  return input;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("insights page", () => {
  it("resets_the_file_input_after_picking_so_the_same_file_can_be_repicked", async () => {
    render(<InsightsPage />);
    const input = fileInput();
    const csvFile = new File([""], "data.csv", { type: "text/csv" });
    Object.defineProperty(csvFile, "text", {
      value: async () => "Item,Qty\nWidget,2",
    });
    pickFile(input, csvFile);
    expect(await screen.findByText("data.csv")).toBeVisible();
    expect(input.value).toBe("");
  });

  it("converts an uploaded .xlsx to CSV text for the analyze pipeline", async () => {
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        bodies.push(String(init?.body ?? ""));
        return {
          ok: true,
          json: async () => ({
            fileName: "sales.xlsx",
            rowCount: 2,
            columnCount: 3,
            goal: "overview",
            previewHeaders: ["Item", "Qty", "Unit price"],
            previewRows: [["Widget", "2", "12.5"]],
            charts: [],
            analysis: {
              headline: "Widgets are moving",
              metrics: [{ name: "Rows", value: "2" }],
              insights: ["Qty is small"],
              nextSteps: ["Send more quotes"],
            },
          }),
        };
      }),
    );

    render(<InsightsPage />);
    const input = fileInput();
    expect(input.getAttribute("accept")).toContain(".xlsx");
    pickFile(input, xlsxFile("sales.xlsx", await buildXlsx()));

    expect(await screen.findByText("sales.xlsx")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /run analysis/i }));

    expect(
      await screen.findByRole("heading", { name: /widgets are moving/i }),
    ).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0])).toEqual({
      fileName: "sales.xlsx",
      csv: "Item,Qty,Unit price\nWidget,2,12.5\nGadget,3,9.25",
      goal: "overview",
    });
  });

  it("shows the daily spreadsheet limit copy when the quota is exhausted", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        json: async () => ({ error: "QUOTA_EXCEEDED" }),
      })),
    );
    render(<InsightsPage />);
    const csvFile = new File(["Item,Qty\nWidget,2\n"], "sales.csv", {
      type: "text/csv",
    });
    Object.defineProperty(csvFile, "text", {
      value: async () => "Item,Qty\nWidget,2\n",
    });
    pickFile(fileInput(), csvFile);
    expect(await screen.findByText("sales.csv")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /run analysis/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /today's spreadsheet analysis limit.*resets at midnight UTC/i,
    );
  });

  it("shows a too-large message instead of sending when the converted CSV exceeds the route limit", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      json: async () => ({}),
    }));
    vi.stubGlobal("fetch", fetchFn);
    const longCell = "x".repeat(520_000);
    const rowsXml =
      `<row r="1">${textCell(0, 1, "Item")}${textCell(1, 1, "Note")}</row>` +
      `<row r="2">${textCell(0, 2, "Widget")}${textCell(1, 2, longCell)}</row>`;
    render(<InsightsPage />);
    pickFile(fileInput(), xlsxFile("big.xlsx", await buildXlsx(rowsXml)));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /converted.*too large|too large.*converted/i,
    );
    expect(fetchFn).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /run analysis/i })).toBeNull();
  });

  it("guards on the serialized JSON body length, not the raw CSV length", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      json: async () => ({}),
    }));
    vi.stubGlobal("fetch", fetchFn);
    // Raw CSV is just under 512_000 bytes, but the JSON request body
    // (fileName + csv + goal envelope) pushes it over the route limit.
    const longCell = "x".repeat(511_970);
    const rowsXml =
      `<row r="1">${textCell(0, 1, "Item")}${textCell(1, 1, "Note")}</row>` +
      `<row r="2">${textCell(0, 2, "Widget")}${textCell(1, 2, longCell)}</row>`;
    render(<InsightsPage />);
    pickFile(fileInput(), xlsxFile("big.xlsx", await buildXlsx(rowsXml)));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /converted.*too large|too large.*converted/i,
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("blocks at submit when a longer goal id pushes the serialized body over the limit", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      json: async () => ({}),
    }));
    vi.stubGlobal("fetch", fetchFn);
    // Pick-side and submit-side both serialize {fileName, csv, goal}, so
    // the goal is the only input that can differ between them. Tune the
    // CSV so the body fits exactly with the pick-time goal ("overview")
    // and overflows with "costs_profit" (4 bytes longer), selected after
    // picking. This pins the submit-side re-measure in runAnalysis.
    const csvWith = (n: number) => `Item,Note\nWidget,${"x".repeat(n)}`;
    const serializedLen = (n: number, goal: string) =>
      new TextEncoder().encode(
        JSON.stringify({ fileName: "big.xlsx", csv: csvWith(n), goal }),
      ).byteLength;
    const longLen = 512_000 - serializedLen(0, "overview");
    expect(serializedLen(longLen, "overview")).toBe(512_000);
    expect(serializedLen(longLen, "costs_profit")).toBeGreaterThan(512_000);
    const rowsXml =
      `<row r="1">${textCell(0, 1, "Item")}${textCell(1, 1, "Note")}</row>` +
      `<row r="2">${textCell(0, 2, "Widget")}${textCell(1, 2, "x".repeat(longLen))}</row>`;
    render(<InsightsPage />);
    pickFile(fileInput(), xlsxFile("big.xlsx", await buildXlsx(rowsXml)));

    // Pick passed: the configure step shows the file, with no alert yet.
    expect(await screen.findByText("big.xlsx")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /costs & profit/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /run analysis/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /converted.*too large|too large.*converted/i,
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("explains an .xlsx with no data rows", async () => {
    render(<InsightsPage />);
    pickFile(fileInput(), xlsxFile("empty.xlsx", await buildXlsx("")));

    expect(await screen.findByRole("alert")).toHaveTextContent(/no data rows/i);
  });
});
