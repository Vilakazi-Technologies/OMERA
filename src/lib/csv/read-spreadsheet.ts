import JSZip from "jszip";
import type { CsvTable } from "@/lib/csv/parse-csv";
import { FORM_PDF_TEXT_CHAR_BUDGET } from "@/lib/forms/pdf-limits";

/**
 * Minimal isomorphic .xlsx reader (browser + server, no Node-only APIs).
 *
 * An .xlsx file is a zip of XML parts. This reader unzips it with JSZip,
 * resolves the first worksheet through xl/workbook.xml +
 * xl/_rels/workbook.xml.rels, and extracts its rows handling shared
 * strings (t="s"), inline strings (t="inlineStr"), formula strings
 * (t="str"), booleans (t="b") and plain numeric cells (raw <v> text).
 *
 * Limitations:
 * - Only the first worksheet is read.
 * - Date cells appear as Excel serial numbers (the raw stored value);
 *   number/date formatting from styles is not applied.
 * - Formula cells yield their cached stored value, not a recomputation.
 *   Error cells (t="e") pass through as their stored text (e.g. #DIV/0!).
 * - Merged cells are ignored: only each cell's own stored value is read
 *   (Excel stores the value in the top-left cell of a merge).
 * - At most the first 5000 non-empty rows and 64 columns are kept;
 *   anything beyond that is silently truncated (mirrors parseCsvText).
 * - Legacy BIFF .xls files are not supported (they are not zips).
 *
 * Decompression budget: the uncompressed sizes of the entries actually
 * read (workbook, rels, shared strings, first sheet) are totalled and
 * capped — by default 32 MB, overridable via options.maxDecompressedBytes.
 * The budget is enforced from JSZip's uncompressedSize metadata before
 * each entry is materialized where that metadata is available, throwing
 * Error("SPREADSHEET_TOO_LARGE") instead of decompressing unboundedly.
 * Declared uncompressed sizes are trusted for the pre-check; patched
 * headers fail closed via JSZip size-mismatch.
 *
 * JSZip only offers an async unzip API, so these readers return promises.
 * Throws Error("EMPTY_SPREADSHEET") when there is no worksheet, no sheet
 * rows, or a header row with no data rows.
 */

const MAX_ROWS = 5000;
const MAX_COLS = 64;
const DEFAULT_MAX_DECOMPRESSED_BYTES = 32_000_000;

export type ReadSpreadsheetOptions = {
  /** Total uncompressed byte budget across entries read. Default 32,000,000. */
  maxDecompressedBytes?: number;
};

const NAMED_ENTITIES: Record<string, string> = {
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  amp: "&",
};

function decodeXmlEntities(text: string): string {
  const withoutCdata = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  // Single pass: replacements are never rescanned, so "&#38;quot;"
  // decodes to the literal "&quot;" instead of double-decoding to '"'.
  return withoutCdata.replace(
    /&#x([0-9a-fA-F]+);|&#(\d+);|&(quot|apos|lt|gt|amp);/g,
    (
      _match: string,
      hex: string | undefined,
      dec: string | undefined,
      named: string | undefined,
    ) => {
      if (named !== undefined) return NAMED_ENTITIES[named] ?? _match;
      const codePoint =
        hex !== undefined
          ? Number.parseInt(hex, 16)
          : Number.parseInt(dec ?? "", 10);
      if (
        !Number.isFinite(codePoint) ||
        codePoint < 0 ||
        codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)
      ) {
        return "\uFFFD";
      }
      return String.fromCodePoint(codePoint);
    },
  );
}

function attrValue(attrs: string, name: string): string | null {
  const pattern = new RegExp(
    `${name.replace(":", "\\:")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
  );
  const match = pattern.exec(attrs);
  if (!match) return null;
  return match[1] ?? match[2] ?? null;
}

/** Concatenates every <t> run inside an XML fragment (rich-text safe). */
function textRuns(fragment: string): string {
  let out = "";
  for (const match of fragment.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
    out += decodeXmlEntities(match[1]);
  }
  return out;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  for (const match of xml.matchAll(
    /<si\b[^>]*(?:\/>|>([\s\S]*?)<\/si>)/g,
  )) {
    strings.push(match[1] === undefined ? "" : textRuns(match[1]));
  }
  return strings;
}

function columnIndexFromRef(ref: string): number | null {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0];
  if (!letters) return null;
  let index = 0;
  for (const ch of letters.toUpperCase()) {
    index = index * 26 + (ch.charCodeAt(0) - 64);
  }
  return index - 1;
}

function cellValue(
  attrs: string,
  inner: string,
  sharedStrings: string[],
): string {
  const type = attrValue(attrs, "t") ?? "";
  const inlineMatch = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner);
  if (type === "inlineStr" || (!/<v\b/.test(inner) && inlineMatch)) {
    return textRuns(inlineMatch ? inlineMatch[1] : inner).trim();
  }
  const valueMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
  if (!valueMatch) return "";
  const raw = valueMatch[1];
  if (type === "s") {
    const index = Number.parseInt(raw.trim(), 10);
    return (sharedStrings[index] ?? "").trim();
  }
  if (type === "b") {
    const lowered = raw.trim().toLowerCase();
    if (lowered === "1" || lowered === "true") return "TRUE";
    if (lowered === "0" || lowered === "false") return "FALSE";
    return lowered;
  }
  // t="str" formula strings, t="e" error text, and default numeric cells: raw stored text.
  return decodeXmlEntities(raw).trim();
}

function parseSheetRows(xml: string, sharedStrings: string[]): string[][] {
  const dataMatch = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml);
  if (!dataMatch) return [];
  const rows: string[][] = [];
  for (const rowMatch of dataMatch[1].matchAll(
    /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g,
  )) {
    const rowInner = rowMatch[1] ?? "";
    const cells: string[] = [];
    let nextCol = 0;
    for (const cellMatch of rowInner.matchAll(
      /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      const attrs = cellMatch[1] ?? "";
      const ref = attrValue(attrs, "r");
      const fromRef = ref ? columnIndexFromRef(ref) : null;
      const col = fromRef ?? nextCol;
      nextCol = col + 1;
      if (col >= MAX_COLS) continue;
      while (cells.length < col) cells.push("");
      cells[col] = cellValue(attrs, cellMatch[2] ?? "", sharedStrings);
    }
    if (cells.some((value) => value.trim().length > 0)) {
      rows.push(cells);
      if (rows.length >= MAX_ROWS) break;
    }
  }
  return rows;
}

type DecompressionBudget = { limit: number; used: number };

function makeBudget(options?: ReadSpreadsheetOptions): DecompressionBudget {
  const requested = options?.maxDecompressedBytes;
  const limit =
    typeof requested === "number" &&
    Number.isFinite(requested) &&
    requested >= 0
      ? requested
      : DEFAULT_MAX_DECOMPRESSED_BYTES;
  return { limit, used: 0 };
}

/**
 * Reads one zip entry as text under the decompression budget.
 * Verified against jszip 3.10.2: after loadAsync each file entry carries
 * `_data.uncompressedSize` (not exposed in JSZip's public types), so the
 * budget is enforced BEFORE the entry is materialized. If that metadata
 * is ever unavailable, falls back to checking length right after the read.
 */
async function readEntryText(
  entry: JSZip.JSZipObject,
  budget: DecompressionBudget,
): Promise<string> {
  const knownSize = (
    entry as unknown as { _data?: { uncompressedSize?: unknown } }
  )._data?.uncompressedSize;
  if (typeof knownSize === "number" && Number.isFinite(knownSize)) {
    if (budget.used + knownSize > budget.limit) {
      throw new Error("SPREADSHEET_TOO_LARGE");
    }
    budget.used += knownSize;
    return entry.async("string");
  }
  const text = await entry.async("string");
  budget.used += text.length;
  if (budget.used > budget.limit) {
    throw new Error("SPREADSHEET_TOO_LARGE");
  }
  return text;
}

/**
 * Declared uncompressed size of one zip entry, from JSZip metadata read
 * before the entry is materialized. Returns null when the entry is
 * missing or the metadata is unavailable (callers fail closed), and
 * rejects when the bytes are not a readable zip.
 */
export async function zipEntryUncompressedSize(
  bytes: Uint8Array,
  entryName: string,
): Promise<number | null> {
  const zip = await JSZip.loadAsync(bytes);
  const entry = zip.file(entryName);
  if (!entry) return null;
  const knownSize = (
    entry as unknown as { _data?: { uncompressedSize?: unknown } }
  )._data?.uncompressedSize;
  return typeof knownSize === "number" && Number.isFinite(knownSize)
    ? knownSize
    : null;
}

async function firstSheetPath(
  zip: JSZip,
  budget: DecompressionBudget,
): Promise<string> {
  const workbookFile = zip.file("xl/workbook.xml");
  if (!workbookFile) throw new Error("EMPTY_SPREADSHEET");
  const workbookXml = await readEntryText(workbookFile, budget);
  const sheetMatch = /<sheet\b([^>]*?)(?:\/>|>)/.exec(workbookXml);
  if (!sheetMatch) throw new Error("EMPTY_SPREADSHEET");
  const relId = attrValue(sheetMatch[1], "r:id");

  let target: string | null = null;
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (relsFile && relId) {
    const relsXml = await readEntryText(relsFile, budget);
    for (const relMatch of relsXml.matchAll(
      /<Relationship\b([^>]*?)(?:\/>|>)/g,
    )) {
      if (attrValue(relMatch[1], "Id") === relId) {
        target = attrValue(relMatch[1], "Target");
        break;
      }
    }
  }
  const resolved = target ?? "worksheets/sheet1.xml";
  const stripped = resolved.replace(/^\//, "").replace(/^\.\.\//, "");
  return stripped.startsWith("xl/") ? stripped : `xl/${stripped}`;
}

/** First worksheet of an .xlsx file as headers + string rows. */
export async function readSpreadsheetTable(
  bytes: Uint8Array,
  options?: ReadSpreadsheetOptions,
): Promise<CsvTable> {
  const budget = makeBudget(options);
  const zip = await JSZip.loadAsync(bytes);
  const sheetPath = await firstSheetPath(zip, budget);
  const sheetFile = zip.file(sheetPath);
  if (!sheetFile) throw new Error("EMPTY_SPREADSHEET");
  const sharedFile = zip.file("xl/sharedStrings.xml");
  const sharedStrings = parseSharedStrings(
    sharedFile ? await readEntryText(sharedFile, budget) : null,
  );
  const sheetXml = await readEntryText(sheetFile, budget);
  const rawRows = parseSheetRows(sheetXml, sharedStrings);
  if (rawRows.length === 0) throw new Error("EMPTY_SPREADSHEET");

  const width = Math.min(
    MAX_COLS,
    rawRows.reduce((max, r) => Math.max(max, r.length), 0),
  );
  const normalized = rawRows.map((r) => {
    const copy = r.slice(0, width);
    while (copy.length < width) copy.push("");
    return copy;
  });
  const headers = normalized[0].map((h, index) => h || `Column ${index + 1}`);
  const rows = normalized.slice(1);
  if (rows.length === 0) throw new Error("EMPTY_SPREADSHEET");
  return { headers, rows };
}

/**
 * Caps text at the shared budget without splitting a row (or a surrogate
 * pair): cut at the last newline at or before the cap when one exists,
 * otherwise hard-slice and back off a trailing lone high surrogate.
 */
function truncateToTextBudget(text: string): string {
  const cap = FORM_PDF_TEXT_CHAR_BUDGET;
  if (text.length <= cap) return text;
  const newline = text.lastIndexOf("\n", cap - 1);
  if (newline > 0) return text.slice(0, newline + 1);
  const hard = text.slice(0, cap);
  const lastCode = hard.charCodeAt(hard.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) return hard.slice(0, -1);
  return hard;
}

/** Sheet rows as plain text (" | " between cells), capped at the shared text budget. */
export async function spreadsheetToText(
  bytes: Uint8Array,
  options?: ReadSpreadsheetOptions,
): Promise<string> {
  const table = await readSpreadsheetTable(bytes, options);
  const text = [table.headers, ...table.rows]
    .map((row) => row.join(" | "))
    .join("\n");
  return truncateToTextBudget(text);
}

function escapeCsvCell(cell: string): string {
  // Quote on ";" and "\t" as well as ","/quote/newline: downstream
  // consumers re-detect the delimiter from the first line, so an
  // unquoted ";" or tab in a header could flip the detected delimiter.
  if (/[",;\r\n\t]/.test(cell)) {
    return `"${cell.replace(/"/g, '""')}"`;
  }
  return cell;
}

/** RFC-style comma CSV for a table, so existing CSV pipelines can consume spreadsheets unchanged. */
export function tableToCsvText(table: CsvTable): string {
  const lines = [table.headers, ...table.rows].map((row) =>
    row.map(escapeCsvCell).join(","),
  );
  return lines.join("\n");
}
