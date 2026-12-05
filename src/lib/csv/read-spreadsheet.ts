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
 * - Legacy BIFF .xls files are not supported (they are not zips).
 *
 * JSZip only offers an async unzip API, so these readers return promises.
 * Throws Error("EMPTY_SPREADSHEET") when there is no worksheet, no sheet
 * rows, or a header row with no data rows.
 */

const MAX_ROWS = 5000;
const MAX_COLS = 64;

function decodeXmlEntities(text: string): string {
  const withoutCdata = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return withoutCdata
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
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
  // t="str" formula strings and default numeric cells: raw stored text.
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

async function firstSheetPath(zip: JSZip): Promise<string> {
  const workbookFile = zip.file("xl/workbook.xml");
  if (!workbookFile) throw new Error("EMPTY_SPREADSHEET");
  const workbookXml = await workbookFile.async("string");
  const sheetMatch = /<sheet\b([^>]*?)(?:\/>|>)/.exec(workbookXml);
  if (!sheetMatch) throw new Error("EMPTY_SPREADSHEET");
  const relId = attrValue(sheetMatch[1], "r:id");

  let target: string | null = null;
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (relsFile && relId) {
    const relsXml = await relsFile.async("string");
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
): Promise<CsvTable> {
  const zip = await JSZip.loadAsync(bytes);
  const sheetPath = await firstSheetPath(zip);
  const sheetFile = zip.file(sheetPath);
  if (!sheetFile) throw new Error("EMPTY_SPREADSHEET");
  const sharedFile = zip.file("xl/sharedStrings.xml");
  const sharedStrings = parseSharedStrings(
    sharedFile ? await sharedFile.async("string") : null,
  );
  const sheetXml = await sheetFile.async("string");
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

/** Sheet rows as plain text (" | " between cells), capped at the shared text budget. */
export async function spreadsheetToText(bytes: Uint8Array): Promise<string> {
  const table = await readSpreadsheetTable(bytes);
  const text = [table.headers, ...table.rows]
    .map((row) => row.join(" | "))
    .join("\n");
  return text.slice(0, FORM_PDF_TEXT_CHAR_BUDGET);
}

function escapeCsvCell(cell: string): string {
  if (/[",\r\n]/.test(cell)) {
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
