/**
 * What people actually send: PDF, legacy Word (.doc), Word (.docx), and
 * Excel spreadsheets (.xlsx).
 * Classification uses the name, the MIME type, and the file header.
 * A PDF or Word name is never treated as an unsupported format.
 */

export type ReceivedKind = "pdf" | "docx" | "doc" | "xlsx";

export type ReceivedDocument = {
  kind: ReceivedKind;
  /** True only when the bytes start with %PDF-. */
  trustedPdf: boolean;
};

const PDF_MIMES = new Set([
  "application/pdf",
  "application/x-pdf",
  "application/acrobat",
  "application/vnd.pdf",
  "application/octet-stream",
]);

export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const DOC_MIME = "application/msword";
export const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function baseMime(contentType: string): string {
  return contentType.split(";")[0].trim().toLowerCase();
}

function extension(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot === -1 ? "" : base.slice(dot).toLowerCase();
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function isOle(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

function looksLikeDocx(bytes: Uint8Array): boolean {
  if (!isZip(bytes)) return false;
  const slice = bytes.subarray(0, Math.min(bytes.length, 80_000));
  return Buffer.from(slice).toString("latin1").includes("word/document.xml");
}

function looksLikeXlsx(bytes: Uint8Array): boolean {
  if (!isZip(bytes)) return false;
  const slice = bytes.subarray(0, Math.min(bytes.length, 80_000));
  return Buffer.from(slice).toString("latin1").includes("xl/workbook.xml");
}

export function isPdfMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  return new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";
}

/**
 * PDF and Word are always accepted. Spreadsheets are accepted as zip
 * workbooks (or named spreadsheet zips). Other types return null so the
 * route can ask for a PDF, Word, or Excel file without calling the upload
 * a rejected format.
 *
 * Order matters: pdf magic, then docx, then xlsx, then doc/OLE, then the
 * pdf name/mime fallbacks. Checking docx before xlsx means a Word file
 * that happens to carry an xl/ part is never stolen by the spreadsheet
 * branch; real producers put only one of word/ or xl/workbook.xml in a zip.
 */
export function classifyReceivedFile(input: {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
}): ReceivedDocument | null {
  const ext = extension(input.fileName);
  const mime = baseMime(input.contentType);
  const pdfMagic = isPdfMagic(input.bytes);

  if (pdfMagic) return { kind: "pdf", trustedPdf: true };

  const namedDocx = ext === ".docx" || mime === DOCX_MIME;
  const namedDoc = ext === ".doc" || mime === DOC_MIME;
  if (namedDocx || looksLikeDocx(input.bytes)) {
    return { kind: "docx", trustedPdf: false };
  }
  const namedXlsx = ext === ".xlsx" || mime === XLSX_MIME;
  if (looksLikeXlsx(input.bytes) || (namedXlsx && isZip(input.bytes))) {
    return { kind: "xlsx", trustedPdf: false };
  }
  if (namedDoc || isOle(input.bytes)) {
    return { kind: "doc", trustedPdf: false };
  }
  const pdfMime = PDF_MIMES.has(mime) && mime !== "application/octet-stream";
  if (ext === ".pdf" || pdfMime) {
    return { kind: "pdf", trustedPdf: false };
  }
  return null;
}
