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
 * each entry is materialized where that metadata is available, and again
 * on the actual decompressed bytes while each entry streams in through
 * JSZip's internalStream — so a forged declared size cannot smuggle an
 * oversized entry past the cap. Both paths throw
 * Error("SPREADSHEET_TOO_LARGE").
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
  // CDATA spans are verbatim text: lift them out behind placeholders so
  // the entity pass below cannot decode "&amp;" that was literal CDATA
  // content, then restore them untouched.
  const cdataSpans: string[] = [];
  const protectedText = text.replace(
    /<!\[CDATA\[([\s\S]*?)\]\]>/g,
    (_match: string, inner: string) => {
      const token = `\u0000${cdataSpans.length}\u0000`;
      cdataSpans.push(inner);
      return token;
    },
  );
  // Pre-combine adjacent surrogate-pair numeric refs (hex or decimal)
  // into the single code point they encode; lone surrogates fall through
  // to the main pass and become U+FFFD there.
  const combinedText = protectedText.replace(
    /&#(?:x([0-9a-fA-F]+)|(\d+));&#(?:x([0-9a-fA-F]+)|(\d+));/g,
    (
      match: string,
      hexHi: string | undefined,
      decHi: string | undefined,
      hexLo: string | undefined,
      decLo: string | undefined,
    ) => {
      const hi =
        hexHi !== undefined
          ? Number.parseInt(hexHi, 16)
          : Number.parseInt(decHi ?? "", 10);
      const lo =
        hexLo !== undefined
          ? Number.parseInt(hexLo, 16)
          : Number.parseInt(decLo ?? "", 10);
      if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
        const codePoint = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
        return `&#${codePoint};`;
      }
      return match;
    },
  );
  // Single pass: replacements are never rescanned, so "&#38;quot;"
  // decodes to the literal "&quot;" instead of double-decoding to '"'.
  const decoded = combinedText.replace(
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
  if (cdataSpans.length === 0) return decoded;
  return decoded.replace(
    /\u0000(\d+)\u0000/g,
    (_match: string, index: string) =>
      cdataSpans[Number(index)] ?? _match,
  );
}

function attrValue(attrs: string, name: string): string | null {
  // Anchor at the start of the attribute list or after whitespace so a
  // name that is merely the tail of another attribute (the "t" of
  // ct="s") is never matched.
  const pattern = new RegExp(
    `(?:^|\\s)${name.replace(":", "\\:")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
  );
  const match = pattern.exec(attrs);
  if (!match) return null;
  return match[1] ?? match[2] ?? null;
}

/**
 * Cheap tag-balance guard run before the lazy regex extraction below:
 * an unterminated <row>/<c>/<si> makes those regexes scan quadratically,
 * so unbalanced input is rejected in one linear pass instead. Counts
 * every opening tag against closing tags plus self-closing tags.
 */
function assertBalancedTags(xml: string, tag: string): void {
  const openings =
    xml.match(new RegExp(`<${tag}(?=[\\s/>])[^>]*>`, "g")) ?? [];
  const selfClosing = openings.filter((open) =>
    open.endsWith("/>"),
  ).length;
  const closings =
    xml.match(new RegExp(`</${tag}\\s*>`, "g")) ?? [];
  if (openings.length > closings.length + selfClosing) {
    throw new Error("MALFORMED_SPREADSHEET");
  }
}

/** Concatenates every <t> run inside an XML fragment (rich-text safe). */
function textRuns(fragment: string): string {
  // Phonetic guides (<rPh>) carry their own <t> runs; they are not part
  // of the cell text and must not be concatenated into it.
  const withoutPhonetic = fragment
    .replace(/<rPh\b[^>]*\/>/g, "")
    .replace(/<rPh\b[^>]*>([\s\S]*?)<\/rPh>/g, "");
  let out = "";
  for (const match of withoutPhonetic.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
    out += decodeXmlEntities(match[1]);
  }
  return out;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  assertBalancedTags(xml, "si");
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
  assertBalancedTags(xml, "row");
  assertBalancedTags(xml, "c");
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
 * Adds one entry's ACTUAL decompressed byte count to the budget and
 * throws SPREADSHEET_TOO_LARGE once the cumulative total exceeds the
 * limit. Shared by the streaming path (called per chunk) and the
 * no-internalStream fallback (called once with the materialized text's
 * byte length), so neither path ever accounts by declared size — a
 * forged small declared size cannot understate usage in either.
 */
export function accumulateEntryBytes(
  budget: DecompressionBudget,
  byteLength: number,
): void {
  budget.used += byteLength;
  if (budget.used > budget.limit) {
    throw new Error("SPREADSHEET_TOO_LARGE");
  }
}

type ZipEntryStream = {
  on(event: "data", callback: (chunk: string) => void): ZipEntryStream;
  on(event: "end", callback: () => void): ZipEntryStream;
  on(event: "error", callback: (error: Error) => void): ZipEntryStream;
  resume(): ZipEntryStream;
  pause(): ZipEntryStream;
};

/**
 * Reads one zip entry as text under the decompression budget.
 * Verified against jszip 3.10.2: after loadAsync each file entry carries
 * `_data.uncompressedSize` (not exposed in JSZip's public types), so an
 * honest-but-huge entry is rejected BEFORE it is materialized. Declared
 * sizes can lie, though, so the entry is then consumed through JSZip's
 * `internalStream("string")` (present at runtime on every JSZipObject,
 * absent from the public types) and the budget is re-enforced on the
 * actual decompressed bytes as each chunk arrives: crossing the budget
 * pauses the stream, drops further chunks, and rejects with
 * SPREADSHEET_TOO_LARGE — ahead of JSZip's own end-of-stream size
 * mismatch error for forged headers. If `internalStream` is ever
 * unavailable, falls back to async() and then accounts the materialized
 * text's ACTUAL byte length through the same accumulateEntryBytes
 * helper (post-materialization check; the declared-size pre-check above
 * remains the early guard for honest-but-huge entries).
 */
async function readEntryText(
  entry: JSZip.JSZipObject,
  budget: DecompressionBudget,
): Promise<string> {
  const knownSize = (
    entry as unknown as { _data?: { uncompressedSize?: unknown } }
  )._data?.uncompressedSize;
  const hasKnownSize =
    typeof knownSize === "number" && Number.isFinite(knownSize);
  if (hasKnownSize && budget.used + knownSize > budget.limit) {
    throw new Error("SPREADSHEET_TOO_LARGE");
  }

  const internalStream = (
    entry as unknown as {
      internalStream?: (type: string) => ZipEntryStream;
    }
  ).internalStream;
  if (typeof internalStream !== "function") {
    const text = await entry.async("string");
    accumulateEntryBytes(
      budget,
      new TextEncoder().encode(text).byteLength,
    );
    return text;
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const chunks: string[] = [];
    const encoder = new TextEncoder();
    const stream = internalStream.call(entry, "string");
    stream
      .on("data", (chunk: string) => {
        if (settled) return;
        try {
          accumulateEntryBytes(
            budget,
            encoder.encode(chunk).byteLength,
          );
        } catch {
          settled = true;
          try {
            stream.pause();
          } catch {
            // Pausing is best-effort; the settled flag already stops
            // accumulation and the rejection below is authoritative.
          }
          reject(new Error("SPREADSHEET_TOO_LARGE"));
          return;
        }
        chunks.push(chunk);
      })
      .on("error", (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      })
      .on("end", () => {
        if (settled) return;
        settled = true;
        // Actual bytes were already committed per chunk above.
        resolve(chunks.join(""));
      });
    stream.resume();
  });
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
  return { headers, rows, headerRowIndex: 0 };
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
