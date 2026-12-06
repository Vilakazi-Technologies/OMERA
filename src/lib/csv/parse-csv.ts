export type CsvTable = {
  headers: string[];
  rows: string[][];
  /** 0-based index of the header row in the source (before title rows). */
  headerRowIndex?: number;
};

const MAX_ROWS = 5000;
const MAX_COLS = 64;

export type CsvDelimiter = "," | ";" | "\t";

/**
 * Delimiter vote over the first up-to-5 non-empty lines: counts are summed
 * across those lines (quote-aware, per line) so a title line containing a
 * stray comma or semicolon cannot outvote the data lines below it. Blank
 * and whitespace-only lines are skipped without voting. A delimiter wins
 * only when strictly most frequent; ties fall back to comma.
 */
export function detectCsvDelimiter(raw: string): CsvDelimiter {
  const text = raw.replace(/^\uFEFF/, "");
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let lineCommas = 0;
  let lineSemis = 0;
  let lineTabs = 0;
  let linesSeen = 0;
  let inQuotes = false;
  let lineHasContent = false;
  const commitLine = () => {
    if (!lineHasContent) return;
    commas += lineCommas;
    semis += lineSemis;
    tabs += lineTabs;
    linesSeen += 1;
  };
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
      commitLine();
      lineCommas = 0;
      lineSemis = 0;
      lineTabs = 0;
      lineHasContent = false;
      if (linesSeen >= 5) break;
      continue;
    }
    if (ch !== " " && ch !== "\t" && ch !== "\u00A0") lineHasContent = true;
    if (ch === ",") lineCommas += 1;
    if (ch === ";") lineSemis += 1;
    if (ch === "\t") lineTabs += 1;
  }
  if (linesSeen < 5) commitLine();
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
    if (ch === "\n" || ch === "\r") {
      row.push(cell.trim());
      cell = "";
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      if (ch === "\r" && next === "\n") i += 1;
      if (rows.length > MAX_ROWS) break;
      continue;
    }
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
  return { headers, rows: dataRows, headerRowIndex: headerIndex };
}

const PREFIX_CURRENCY = /^(ZAR|USD|EUR|[R$€£])/i;
const SUFFIX_CURRENCY = /(ZAR|USD|EUR|[R$€£])$/i;

/**
 * Plain amounts, currency prefixes/suffixes and codes, thousands
 * separators, comma decimals, exponent forms, dot-edge forms, percent
 * points, trailing-minus and accounting-parenthesis negatives. Sign,
 * parenthesis, percent, and currency layers are stripped exactly once
 * each (paren/sign may recur inside a parenthesis), and any negative
 * layer applies a single -Math.abs at the end, so "-(123)" and "(-123)"
 * both read as -123 without double negation.
 */
export function parseCsvNumber(value: string): number | null {
  let text = value.trim();
  if (!text) return null;
  // Spaces go first: "1 2 3" reads as 123, "123 ZAR" as "123ZAR".
  text = text.replace(/[\s\u00A0]/g, "");
  if (!text) return null;

  let negative = false;
  let percentStripped = false;
  const stripLeadingSign = () => {
    if (text.startsWith("-")) {
      negative = true;
      text = text.slice(1);
    } else if (text.startsWith("+")) {
      text = text.slice(1);
    }
  };
  const stripTrailingMinus = () => {
    if (text.length > 1 && text.endsWith("-")) {
      negative = true;
      text = text.slice(0, -1);
    }
  };

  const stripOneTrailingPercent = () => {
    if (!percentStripped && text.endsWith("%")) {
      percentStripped = true;
      text = text.slice(0, -1);
    }
  };

  stripLeadingSign();
  // One trailing % is stripped BEFORE paren validation so a percent
  // outside the parentheses ("(123)%") parses, while "(123)%%" still
  // fails validation after its single strip. The post-paren call below
  // handles a percent inside the parentheses ("(123%)"); the shared
  // flag guarantees exactly one strip in total.
  stripOneTrailingPercent();
  if (text.startsWith("(")) {
    if (!text.endsWith(")")) return null;
    negative = true;
    text = text.slice(1, -1);
  }
  stripOneTrailingPercent();
  stripTrailingMinus();
  stripLeadingSign();
  text = text.replace(PREFIX_CURRENCY, "");
  stripLeadingSign();
  if (SUFFIX_CURRENCY.test(text)) {
    text = text.replace(SUFFIX_CURRENCY, "");
  }
  stripTrailingMinus();
  if (!text || !/\d/.test(text)) return null;

  // Split the exponent off first so comma-decimal handling sees only the
  // mantissa ("1,5e3" -> mantissa "1,5", exponent "e3").
  const exponentMatch = /^([^eE]+)([eE][+-]?\d+)?$/.exec(text);
  if (!exponentMatch) return null;
  let mantissa = exponentMatch[1];
  const exponent = exponentMatch[2] ?? "";

  const lastDot = mantissa.lastIndexOf(".");
  const lastComma = mantissa.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    if (lastComma > lastDot) {
      mantissa = mantissa.replace(/\./g, "").replace(",", ".");
    } else {
      mantissa = mantissa.replace(/,/g, "");
    }
  } else if (lastComma >= 0) {
    if (/^\d{1,3}(,\d{3})+$/.test(mantissa)) {
      mantissa = mantissa.replace(/,/g, "");
    } else if (/^\d+,\d+$/.test(mantissa)) {
      mantissa = mantissa.replace(",", ".");
    } else {
      return null;
    }
  }

  if (mantissa.startsWith(".")) mantissa = `0${mantissa}`;
  if (mantissa.endsWith(".")) mantissa = `${mantissa}0`;

  const cleaned = `${mantissa}${exponent}`;
  if (!/^\d+(\.\d+)?([eE][+-]?\d+)?$/.test(cleaned)) return null;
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
  /** Values in this column that parsed as numbers. */
  parsedCount: number;
  /** Total values examined in this column (the threshold denominator). */
  totalCount: number;
};

export function columnStatistics(table: CsvTable): ColumnStats[] {
  return table.headers.map((header, colIndex) => {
    const values = table.rows.map((row) => row[colIndex] ?? "");
    const numbers = values
      .map(parseCsvNumber)
      .filter((n): n is number => n !== null);
    const numeric = numbers.length >= Math.ceil(values.length * 0.4);
    if (!numeric || numbers.length === 0) {
      return {
        header,
        numeric: false,
        sum: null,
        count: values.filter((v) => v.trim()).length,
        min: null,
        max: null,
        parsedCount: numbers.length,
        totalCount: values.length,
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
      parsedCount: numbers.length,
      totalCount: values.length,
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
