import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { classifyReceivedFile } from "@/lib/forms/received-document";

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

async function zipWith(entries: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(entries)) {
    zip.file(path, body);
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

describe("classifyReceivedFile xlsx", () => {
  it("classifies a zip containing xl/workbook.xml as xlsx", async () => {
    const bytes = await zipWith({
      "xl/workbook.xml": "<workbook/>",
      "xl/worksheets/sheet1.xml": "<worksheet/>",
    });
    const received = classifyReceivedFile({
      fileName: "pricing.xlsx",
      contentType: XLSX_MIME,
      bytes,
    });
    expect(received?.kind).toBe("xlsx");
    expect(received?.trustedPdf).toBe(false);
  });

  it("classifies by workbook.xml even when the name and mime are generic", async () => {
    const bytes = await zipWith({ "xl/workbook.xml": "<workbook/>" });
    const received = classifyReceivedFile({
      fileName: "upload",
      contentType: "application/octet-stream",
      bytes,
    });
    expect(received?.kind).toBe("xlsx");
  });

  it("classifies a named spreadsheet with zip magic even without a workbook entry", async () => {
    const bytes = await zipWith({ "hello.txt": "not a spreadsheet" });
    const received = classifyReceivedFile({
      fileName: "pricing.xlsx",
      contentType: XLSX_MIME,
      bytes,
    });
    expect(received?.kind).toBe("xlsx");
  });

  it("does not let a spreadsheet mime steal non-zip bytes", async () => {
    const received = classifyReceivedFile({
      fileName: "pricing.xlsx",
      contentType: XLSX_MIME,
      bytes: new TextEncoder().encode("definitely not a zip"),
    });
    expect(received).toBeNull();
  });

  it("returns null for a plain zip with no workbook and no spreadsheet name", async () => {
    const bytes = await zipWith({ "hello.txt": "not a spreadsheet" });
    const received = classifyReceivedFile({
      fileName: "archive.zip",
      contentType: "application/zip",
      bytes,
    });
    expect(received).toBeNull();
  });

  it("keeps a docx zip as docx even when it also contains an xl part", async () => {
    // docx is checked before xlsx, so a real Word file is never stolen
    // merely because a producer (or a test) put an xl/ part beside word/.
    const bytes = await zipWith({
      "word/document.xml": "<w:document/>",
      "xl/workbook.xml": "<workbook/>",
    });
    const received = classifyReceivedFile({
      fileName: "form.docx",
      contentType: DOCX_MIME,
      bytes,
    });
    expect(received?.kind).toBe("docx");
  });

  it("keeps existing pdf and doc classifications unchanged", async () => {
    const pdf = classifyReceivedFile({
      fileName: "form.pdf",
      contentType: "application/pdf",
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]),
    });
    expect(pdf).toEqual({ kind: "pdf", trustedPdf: true });

    const legacyDoc = classifyReceivedFile({
      fileName: "form.doc",
      contentType: "application/msword",
      bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    });
    expect(legacyDoc?.kind).toBe("doc");
  });
});
