import {
  spreadsheetToText,
  zipEntryUncompressedSize,
} from "@/lib/csv/read-spreadsheet";
import { FORM_PDF_TEXT_CHAR_BUDGET } from "@/lib/forms/pdf-limits";

export const DOCX_ENTRY_BUDGET_BYTES = 32_000_000;

function clip(text: string): string {
  return text.replace(/\u0000/g, "").slice(0, FORM_PDF_TEXT_CHAR_BUDGET);
}

/** Readable characters from a file we could not parse as Word. */
export function printableExcerpt(bytes: Uint8Array): string {
  const slice = bytes.subarray(0, Math.min(bytes.length, 8_000));
  const text = Buffer.from(slice).toString("utf8");
  return clip(
    text
      .replace(/[^\p{L}\p{N}\p{P}\p{Z}\n]/gu, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );
}

export async function extractDocxText(
  bytes: Uint8Array,
  options?: { maxDecompressedBytes?: number },
): Promise<string> {
  const budget =
    typeof options?.maxDecompressedBytes === "number" &&
    Number.isFinite(options.maxDecompressedBytes) &&
    options.maxDecompressedBytes >= 0
      ? options.maxDecompressedBytes
      : DOCX_ENTRY_BUDGET_BYTES;
  try {
    // Pre-check the declared size before mammoth decompresses anything:
    // a zip bomb must not materialize word/document.xml unboundedly.
    const declaredSize = await zipEntryUncompressedSize(
      bytes,
      "word/document.xml",
    );
    if (declaredSize === null) {
      const missing = new Error("DOCX_ENTRY_MISSING");
      missing.name = "DocxEntryMissingError";
      throw missing;
    }
    if (declaredSize > budget) {
      const tooLarge = new Error("DOCX_TOO_LARGE");
      tooLarge.name = "DocxTooLargeError";
      throw tooLarge;
    }
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    return clip(result.value ?? "");
  } catch (error) {
    console.error(
      "[forms/office-text]",
      "docx",
      error instanceof Error ? error.name : "UnknownError",
    );
    return "";
  }
}

function safeErrorLabel(error: unknown): string {
  if (error instanceof Error) {
    if (
      error.message === "EMPTY_SPREADSHEET" ||
      error.message === "SPREADSHEET_TOO_LARGE"
    ) {
      return error.message;
    }
    return error.name;
  }
  return "UnknownError";
}

/**
 * Sheet rows as text. Empty or over-budget workbooks return "" — callers
 * brief them as thin/no-fields rather than showing printable zip garbage.
 * Never fall back to printableExcerpt for zip bytes.
 */
export async function extractXlsxText(bytes: Uint8Array): Promise<string> {
  try {
    return clip(await spreadsheetToText(bytes));
  } catch (error) {
    console.error("[forms/office-text]", "xlsx", safeErrorLabel(error));
    return "";
  }
}

export async function extractDocText(bytes: Uint8Array): Promise<string> {
  const loaded = await import("word-extractor");
  const WordExtractor =
    (loaded as { default?: new () => WordExtractorLike }).default ??
    (loaded as unknown as new () => WordExtractorLike);
  const extractor = new WordExtractor();
  const extracted = await extractor.extract(Buffer.from(bytes));
  const parts = [extracted.getBody?.() ?? "", extracted.getFooters?.() ?? ""];
  return clip(parts.join("\n"));
}

type WordExtractorLike = {
  extract(source: Buffer): Promise<{
    getBody?: () => string;
    getFooters?: () => string;
  }>;
};

export async function readOfficeText(
  kind: "docx" | "doc" | "xlsx",
  bytes: Uint8Array,
  options?: { maxDecompressedBytes?: number },
): Promise<string> {
  if (kind === "docx") {
    // Zip bytes must never fall through to printableExcerpt: a corrupt
    // or over-budget DOCX briefs as thin instead of showing zip garbage.
    return extractDocxText(bytes, options);
  }
  if (kind === "xlsx") {
    // extractXlsxText already swallows EMPTY_SPREADSHEET /
    // SPREADSHEET_TOO_LARGE to "" and logs only a safe label; zip bytes
    // must never fall through to printableExcerpt below.
    return extractXlsxText(bytes);
  }
  try {
    const text = await extractDocText(bytes);
    if (text.trim()) return text;
  } catch (error) {
    console.error(
      "[forms/office-text]",
      kind,
      error instanceof Error ? error.name : "UnknownError",
    );
  }
  return printableExcerpt(bytes);
}
