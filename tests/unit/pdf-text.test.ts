import { PDFDocument, StandardFonts } from "pdf-lib";
import { expect, it } from "vitest";
import { classifyPdfReadError, extractTextFromPdf } from "@/lib/forms/pdf-text";
import { inferFieldsFromExtractedText } from "@/lib/forms/infer-from-text";

it("classifies password errors separately from generic parse failures", () => {
  const encrypted = new Error("No password given");
  encrypted.name = "EncryptedPDFError";
  expect(classifyPdfReadError(encrypted)).toBe("ENCRYPTED_PDF");
  expect(classifyPdfReadError(new Error("bad xref"))).toBe("MALFORMED_PDF");
});

it("classifies encrypted PDFs by exact message, name, and message text", () => {
  expect(classifyPdfReadError(new Error("ENCRYPTED_PDF"))).toBe("ENCRYPTED_PDF");
  const byName = new Error("generic failure");
  byName.name = "EncryptedPDFError";
  expect(classifyPdfReadError(byName)).toBe("ENCRYPTED_PDF");
  expect(
    classifyPdfReadError(new Error("a password is required")),
  ).toBe("ENCRYPTED_PDF");
  expect(
    classifyPdfReadError(new Error("document is encrypted")),
  ).toBe("ENCRYPTED_PDF");
});

it("classifies pdf.js PasswordException shapes as encrypted", () => {
  // Probe of the real encrypted fixture (unpdf/pdf.js): no password gives
  // PasswordException "No password given" code 1; a wrong one gives
  // "Incorrect Password" code 2. Both must stay ENCRYPTED_PDF.
  for (const [message, code] of [
    ["No password given", 1],
    ["Incorrect Password", 2],
  ] as const) {
    const error = Object.assign(new Error(message), {
      name: "PasswordException",
      code,
    });
    expect(classifyPdfReadError(error)).toBe("ENCRYPTED_PDF");
  }
});

it("classifies non-Error values as malformed, even encrypted-looking ones", () => {
  for (const value of [
    "ENCRYPTED_PDF",
    "password required",
    null,
    undefined,
    42,
    { message: "password required" },
    ["ENCRYPTED_PDF"],
  ]) {
    expect(classifyPdfReadError(value)).toBe("MALFORMED_PDF");
  }
});

it("extracts text through unpdf / pdf.js getTextContent", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("Omera parser fixture", { x: 40, y: 700, size: 12, font });
  const result = await extractTextFromPdf(Buffer.from(await pdf.save()));
  expect(result).toContain("Omera parser fixture");
});

import { PDFParse } from "pdf-parse";
import { vi } from "vitest";

/** Pricing-table PDF drawn cell-by-cell at distinct x positions (probe geometry). */
async function pricingTablePdf(filled: boolean): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  const cols = [40, 180, 300, 440];
  ["Item", "Qty", "Unit price", "Amount"].forEach((text, index) =>
    page.drawText(text, { x: cols[index], y: 700, size: 12, font }),
  );
  const widget = filled ? ["Widget", "2", "R10", "R20"] : ["Widget"];
  widget.forEach((text, index) =>
    page.drawText(text, { x: cols[index], y: 660, size: 12, font }),
  );
  ["Gadget", "3", "R10", "R30"].forEach((text, index) =>
    page.drawText(text, { x: cols[index], y: 620, size: 12, font }),
  );
  return Buffer.from(await pdf.save());
}

it("extracts a drawn pricing table as pipe-joined cells and asks per empty cell", async () => {
  const { extractPdfDocument } = await import("@/lib/forms/pdf-text");
  const result = await extractPdfDocument(await pricingTablePdf(false));
  expect(result.text).toContain("Item | Qty | Unit price | Amount");
  expect(result.text).toContain("Widget |  |  |");
  expect(result.text).toContain("Gadget | 3 | R10 | R30");
  const fields = inferFieldsFromExtractedText(result.text);
  expect(fields.map((field) => field.label)).toContain("Widget — Unit price");
});

it("asks no questions from a fully filled pricing table", async () => {
  const { extractPdfDocument } = await import("@/lib/forms/pdf-text");
  const result = await extractPdfDocument(await pricingTablePdf(true));
  expect(result.text).toContain("Widget | 2 | R10 | R20");
  expect(inferFieldsFromExtractedText(result.text)).toEqual([]);
});

async function textPdf(pages: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = pdf.addPage();
    if (text) page.drawText(text, { x: 40, y: 700, size: 12, font });
  }
  return Buffer.from(await pdf.save());
}

it("returns only the text on a single page without synthetic markers", async () => {
  const result = await extractTextFromPdf(await textPdf(["First page content"]));
  expect(result).toBe("First page content");
});

it("extracts distinct pages in order without synthetic page markers", async () => {
  const result = await extractTextFromPdf(
    await textPdf(["First page alpha", "Second page beta", "Third page gamma"]),
  );
  expect(result).toBe("First page alpha\n\nSecond page beta\n\nThird page gamma");
  expect(result).not.toMatch(/--\s*\d+\s+of\s+\d+\s*--/);
});

it("reads only up to the page limit and reports truncation", async () => {
  const { extractPdfDocument } = await import("@/lib/forms/pdf-text");
  const result = await extractPdfDocument(
    await textPdf(["Page one text", "Page two text", "Page three text"]),
    2,
  );
  expect(result.totalPages).toBe(3);
  expect(result.pages.map((page) => page.pageNumber)).toEqual([1, 2]);
  expect(result.text).toBe("Page one text\n\nPage two text");
  expect(result.truncated).toBe(true);
});

it("returns an empty string for a real blank PDF", async () => {
  expect(await extractTextFromPdf(await textPdf([""]))).toBe("");
});

it("preserves every byte of the input Buffer", async () => {
  const input = await textPdf(["Immutable input"]);
  const before = Buffer.from(input);
  expect(await extractTextFromPdf(input)).toBe("Immutable input");
  expect(Buffer.compare(input, before)).toBe(0);
});

it("reads only a Buffer subview and preserves unrelated surrounding bytes", async () => {
  const pdf = await textPdf(["Subview content"]);
  const prefix = Buffer.from("Unrelated prefix, not a PDF\n");
  const suffix = Buffer.from("\nUnrelated suffix, not a PDF");
  const backing = Buffer.concat([prefix, pdf, suffix]);
  const before = Buffer.from(backing);
  const input = backing.subarray(prefix.length, prefix.length + pdf.length);
  expect(input.byteOffset).toBeGreaterThan(backing.byteOffset);
  expect(await extractTextFromPdf(input)).toBe("Subview content");
  expect(Buffer.compare(backing, before)).toBe(0);
  expect(Buffer.compare(input, pdf)).toBe(0);
});

it.each([
  ["invalid", Buffer.from("This is not a PDF")],
  ["empty", Buffer.alloc(0)],
])("rejects %s input rather than fabricating text", async (_label, input) => {
  await expect(extractTextFromPdf(input)).rejects.toThrow();
});

it("reads only the first 80 pages by default in an 81-page PDF", async () => {
  const { extractPdfDocument } = await import("@/lib/forms/pdf-text");
  const pages = Array.from({ length: 81 }, (_, i) =>
    `P${String(i + 1).padStart(2, "0")}MARKER`,
  );
  const result = await extractPdfDocument(await textPdf(pages));
  expect(result.totalPages).toBe(81);
  expect(result.pages).toHaveLength(80);
  expect(result.pages[79]?.pageNumber).toBe(80);
  expect(result.truncated).toBe(true);
  expect(result.text).toContain("P80MARKER");
  expect(result.text).not.toContain("P81MARKER");
});

it("strips synthetic page markers from real extracted text", async () => {
  expect(await extractTextFromPdf(await textPdf(["Hello -- 1 of 1 --"]))).toBe(
    "Hello",
  );
  expect(await extractTextFromPdf(await textPdf(["-- 1 of 1 --"]))).toBe("");
});

it("is not truncated when the page count is within the limit", async () => {
  const { extractPdfDocument } = await import("@/lib/forms/pdf-text");
  const result = await extractPdfDocument(await textPdf(["Only page"]));
  expect(result.totalPages).toBe(1);
  expect(result.truncated).toBe(false);
});

it("keeps extracted text even when document cleanup is unavailable", async () => {
  expect(await extractTextFromPdf(await textPdf(["Parsed before cleanup"]))).toBe(
    "Parsed before cleanup",
  );
});

it("keeps the parse error when the file is not a PDF", async () => {
  await expect(
    extractTextFromPdf(Buffer.from("Invalid PDF before cleanup rejection")),
  ).rejects.toThrow("MALFORMED_PDF");
});

// Encrypted fixture generated with qpdf 12 (AES-256, user password
// "test1234", drawn label plus a full_name AcroForm field before encrypting).
async function encryptedFixture(): Promise<Buffer> {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  return Buffer.from(
    readFileSync(join(process.cwd(), "tests/fixtures/encrypted-form.pdf")),
  );
}

it("rejects the encrypted fixture without a password as ENCRYPTED_PDF", async () => {
  const { extractPdfDocument } = await import("@/lib/forms/pdf-text");
  await expect(
    extractPdfDocument(await encryptedFixture()),
  ).rejects.toThrow("ENCRYPTED_PDF");
});

it("rejects the encrypted fixture with a wrong password as ENCRYPTED_PDF", async () => {
  const { extractPdfDocument } = await import("@/lib/forms/pdf-text");
  await expect(
    extractPdfDocument(await encryptedFixture(), { password: "wrong" }),
  ).rejects.toThrow("ENCRYPTED_PDF");
});

it("reads the encrypted fixture with the correct password", async () => {
  const { extractPdfDocument } = await import("@/lib/forms/pdf-text");
  const result = await extractPdfDocument(await encryptedFixture(), {
    password: "test1234",
  });
  expect(result.text).toContain("Full name");
  expect(result.totalPages).toBe(1);
});

it("destroys the screenshot parser after a render attempt", async () => {
  const { screenshotPdfPages } = await import("@/lib/forms/pdf-text");
  const destroy = vi.spyOn(PDFParse.prototype, "destroy");
  await screenshotPdfPages(new Uint8Array(await textPdf(["Screenshot cleanup"])));
  expect(destroy).toHaveBeenCalled();
});
