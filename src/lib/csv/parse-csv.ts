export type CsvTable = {
  headers: string[];
  rows: string[][];
};

const MAX_ROWS = 5000;
const MAX_COLS = 64;

export type CsvDelimiter = "," | ";" | "\t";

/** Delimiter vote on the first non-empty line: a delimiter wins only when strictly most frequent. */
export function detectCsvDelimiter(raw: string): CsvDelimiter {
  const text = raw.replace(/^\uFEFF/, "");
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let inQuotes = false;
  let lineHasContent = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      lineHasContent = true;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      if (!lineHasContent) {
        commas = 0;
        semis = 0;
        tabs = 0;
        continue;
      }
      break;
    }
    if (ch !== " " && ch !== "\t" && ch !== "\u00A0") lineHasContent = true;
    if (ch === ",") commas += 1;
    if (ch === ";") semis += 1;
    if (ch === "\t") tabs += 1;
  }
  if (tabs > commas && tabs > semis) return "\t";
  return semis > commas ? ";" : ",";
}

/**
 * Header-row sniff over the first up to 5 rows: the first row with >=2
 * non-empty cells, >=60% non-numeric cells, and a numeric cell in the next
 * row. Falls back to row 0 (covers all-text and single-column files).
 * Narrow sparse-row guard: a later candidate only loses to row 0 when
 * row 0 looks like a header and row 1 does not (a sparse first data row),
 * so a multi-cell title row above a real header in row 1 is still skipped.
 */
function looksLikeHeader(row: string[]): boolean {
  const cells = row.map((c) => c.trim()).filter(Boolean);
  if (cells.length < 2) return false;
  const nonNumeric = cells.filter((c) => parseCsvNumber(c) === null).length;
  return nonNumeric / cells.length >= 0.6;
}

function findHeaderRowIndex(rows: string[][]): number {
  const limit = Math.min(5, rows.length - 1);
  let candidate = -1;
  for (let i = 0; i < limit; i += 1) {
    if (!looksLikeHeader(rows[i])) continue;
    const next = rows[i + 1];
    if (!next.some((c) => parseCsvNumber(c) !== null)) continue;
    candidate = i;
    break;
  }
  if (candidate <= 0) return 0;
  if (looksLikeHeader(rows[0]) && !looksLikeHeader(rows[1])) return 0;
  return candidate;
}

/** Parse a simple RFC-style CSV (comma, semicolon, or tab, optional quotes). */
export function parseCsvText(raw: string, delimiter?: CsvDelimiter): CsvTable {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { headers: [], rows: [] };
  const separator = delimiter ?? detectCsvDelimiter(text);

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === separator) {
      row.push(cell.trim());
      cell = "";
      continue;
    }
    if (ch === "\n" || (ch === "\r" && next === "\n")) {
      row.push(cell.trim());
      cell = "";
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      if (ch === "\r") i += 1;
      if (rows.length > MAX_ROWS) break;
      continue;
    }
    if (ch === "\r") continue;
    cell += ch;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((value) => value.length > 0)) rows.push(row);
  }

  if (rows.length === 0) return { headers: [], rows: [] };

  const width = Math.min(
    MAX_COLS,
    rows.reduce((max, r) => Math.max(max, r.length), 0),
  );
  const normalized = rows.map((r) => {
    const copy = r.slice(0, width);
    while (copy.length < width) copy.push("");
    return copy;
  });

  const headerIndex = findHeaderRowIndex(normalized);
  const headers = normalized[headerIndex].map(
    (h, index) => h || `Column ${index + 1}`,
  );
  const dataRows = normalized.slice(headerIndex + 1);
  return { headers, rows: dataRows };
}

/** Plain amounts, currency prefixes, thousands separators, comma decimals, percent points, and accounting negatives. */
export function parseCsvNumber(value: string): number | null {
  let trimmed = value.trim();
  if (!trimmed) return null;
  let negative = false;
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    negative = true;
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (trimmed.endsWith("%")) {
    trimmed = trimmed.slice(0, -1).trim();
  }
  if (!trimmed) return null;
  let cleaned = trimmed
    .replace(/[\s\u00A0]/g, "")
    .replace(/^(R|\$|€|£)/i, "");
  if (!cleaned) return null;

  const lastDot = cleaned.lastIndexOf(".");
  const lastComma = cleaned.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    if (lastComma > lastDot) {
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (lastComma >= 0) {
    if (/^-?\d{1,3}(,\d{3})+$/.test(cleaned)) {
      cleaned = cleaned.replace(/,/g, "");
    } else if (/^-?\d+,\d+$/.test(cleaned)) {
      cleaned = cleaned.replace(",", ".");
    } else {
      return null;
    }
  }

  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number.parseFloat(cleaned);
  if (!Number.isFinite(n)) return null;
  return negative ? -Math.abs(n) : n;
}

export type ColumnStats = {
  header: string;
  numeric: boolean;
  sum: number | null;
  count: number;
  min: number | null;
  max: number | null;
};

export function columnStatistics(table: CsvTable): ColumnStats[] {
  return table.headers.map((header, colIndex) => {
    const values = table.rows.map((row) => row[colIndex] ?? "");
    const numbers = values
      .map(parseCsvNumber)
      .filter((n): n is number => n !== null);
    const numeric = numbers.length >= Math.max(1, Math.floor(values.length * 0.4));
    if (!numeric || numbers.length === 0) {
      return {
        header,
        numeric: false,
        sum: null,
        count: values.filter((v) => v.trim()).length,
        min: null,
        max: null,
      };
    }
    let sum = 0;
    let min = numbers[0];
    let max = numbers[0];
    for (const n of numbers) {
      sum += n;
      if (n < min) min = n;
      if (n > max) max = n;
    }
    return {
      header,
      numeric: true,
      sum,
      count: numbers.length,
      min,
      max,
    };
  });
}

export function formatMoney(amount: number, currency = "ZAR"): string {
  try {
    return new Intl.NumberFormat("en-ZA", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return amount.toFixed(2);
  }
}
