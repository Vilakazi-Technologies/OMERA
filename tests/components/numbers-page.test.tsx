// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import NumbersPage from "@/app/(platform)/numbers/page";

const fixture = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../fixtures/results-sample.csv"),
  "utf8",
);

function colLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function textCell(col: number, row: number, value: string): string {
  return `<c r="${colLetter(col)}${row}" t="inlineStr"><is><t>${value}</t></is></c>`;
}

function numberCell(col: number, row: number, value: number): string {
  return `<c r="${colLetter(col)}${row}"><v>${value}</v></c>`;
}

/** Builds the same results table as results-sample.csv, as a real .xlsx zip. */
async function buildResultsXlsx(sheetRowsXml?: string): Promise<Uint8Array> {
  const headers = [
    "Month",
    "Cost of Sales",
    "Gross Profit",
    "Operating Expenses",
    "Tax",
    "Net Profit",
  ];
  const data: Array<[string, number, number, number, number, number]> = [
    ["Jan", 84210, 31840, 22150, 2460, 7230],
    ["Feb", 90110, 29440, 24880, 1810, 2750],
    ["Mar", 97330, 27120, 25640, 980, 500],
  ];
  const rowsXml =
    sheetRowsXml ??
    `<row r="1">${headers.map((h, c) => textCell(c, 1, h)).join("")}</row>` +
      data
        .map(([label, ...values], r) => {
          const cells = values.map((v, c) => numberCell(c + 1, r + 2, v));
          return `<row r="${r + 2}">${textCell(0, r + 2, label)}${cells.join("")}</row>`;
        })
        .join("");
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

afterEach(() => {
  cleanup();
});

describe("numbers page", () => {
  it("turns an uploaded results csv into manager steps", async () => {
    render(<NumbersPage />);
    const input = document.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("missing file input");
    const file = new File([fixture], "results-sample.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: async () => fixture });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByRole("heading", { name: /net profit is down/i })).toBeInTheDocument();
    expect(screen.getByText(/gross margin is thin/i)).toBeInTheDocument();
    expect(screen.getByText(/fell from/i)).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByRole("listitem").length).toBeLessThanOrEqual(5);
  });

  it("accepts an .xlsx results file and reads the same figures", async () => {
    render(<NumbersPage />);
    const input = document.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("missing file input");
    expect(input.getAttribute("accept")).toContain(".xlsx");
    const file = xlsxFile("results-sample.xlsx", await buildResultsXlsx());
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByRole("heading", { name: /net profit is down/i })).toBeInTheDocument();
    expect(screen.getByText(/gross margin is thin/i)).toBeInTheDocument();
  });

  it("explains an .xlsx with no data rows instead of generic failure", async () => {
    render(<NumbersPage />);
    const input = document.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("missing file input");
    const file = xlsxFile("empty.xlsx", await buildResultsXlsx(""));
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(/no data rows/i);
  });

  it("rejects a corrupt .xlsx as not a readable spreadsheet", async () => {
    render(<NumbersPage />);
    const input = document.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("missing file input");
    const file = xlsxFile(
      "broken.xlsx",
      new TextEncoder().encode("this is not a zip"),
    );
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /not a readable \.xlsx spreadsheet/i,
    );
  });
});
