import JSZip from "jszip";
import { expect, it, vi } from "vitest";
import {
  extractDocxText,
  readOfficeText,
} from "@/lib/forms/office-text";
import { zipEntryUncompressedSize } from "@/lib/csv/read-spreadsheet";

async function docxBytes(documentXml: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file("word/document.xml", documentXml);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const DOCUMENT_XML = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Supplier name: ______</w:t></w:r></w:p></w:body></w:document>`;

it("reports the uncompressed size of a zip entry", async () => {
  const bytes = await docxBytes(DOCUMENT_XML);
  expect(await zipEntryUncompressedSize(bytes, "word/document.xml")).toBe(
    DOCUMENT_XML.length,
  );
  expect(await zipEntryUncompressedSize(bytes, "word/missing.xml")).toBeNull();
});

it("extracts text from a valid docx", async () => {
  const bytes = await docxBytes(DOCUMENT_XML);
  expect(await extractDocxText(bytes)).toMatch(/Supplier name/);
});

it("returns empty for a corrupt docx zip", async () => {
  const bytes = new TextEncoder().encode("this is not a zip at all");
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(await extractDocxText(bytes)).toBe("");
    expect(await readOfficeText("docx", bytes)).toBe("");
    // Name-only logging: the failure label, never the zip contents.
    expect(spy.mock.calls.flat().map(String).join(" ")).not.toContain(
      "not a zip",
    );
  } finally {
    spy.mockRestore();
  }
});

it("returns empty for a truncated docx zip", async () => {
  const bytes = await docxBytes(DOCUMENT_XML);
  const truncated = bytes.slice(0, Math.floor(bytes.length / 2));
  expect(await extractDocxText(truncated)).toBe("");
});

it("returns empty when document.xml exceeds the decompression budget", async () => {
  const bytes = await docxBytes(DOCUMENT_XML);
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(
      await extractDocxText(bytes, { maxDecompressedBytes: 10 }),
    ).toBe("");
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it("returns empty for a zip without word/document.xml", async () => {
  const zip = new JSZip();
  zip.file("word/styles.xml", "<styles/>");
  const bytes = await zip.generateAsync({ type: "uint8array" });
  expect(await extractDocxText(bytes)).toBe("");
});
