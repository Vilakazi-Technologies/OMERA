import { ensurePdfJsDom } from "@/lib/forms/pdfjs-dom";
import { FORM_PDF_READ_PAGE_LIMIT, FORM_VISION_MAX_PAGES } from "@/lib/forms/pdf-limits";
import { getDocumentProxy } from "unpdf";

ensurePdfJsDom();

export function classifyPdfReadError(error: unknown): "ENCRYPTED_PDF" | "MALFORMED_PDF" {
  if (!(error instanceof Error)) return "MALFORMED_PDF";
  if (
    error.message === "ENCRYPTED_PDF" ||
    error.name === "EncryptedPDFError" ||
    // pdf.js PasswordException: "No password given" (code 1) and
    // "Incorrect Password" (code 2) — both mean ENCRYPTED_PDF to callers.
    error.name === "PasswordException" ||
    /encrypt|password/i.test(error.message)
  ) {
    return "ENCRYPTED_PDF";
  }
  return "MALFORMED_PDF";
}

export type ExtractPdfOptions = {
  maxPages?: number;
  /** User password for an encrypted PDF; used only for this read, never stored. */
  password?: string;
};

export type PdfPageText = {
  pageNumber: number;
  text: string;
};

export type PdfTextDocument = {
  pages: PdfPageText[];
  text: string;
  totalPages: number;
  truncated: boolean;
  /** Set when a scan was briefed from page images, or from a thin extract. */
  briefingText?: string;
  /** True when page images need OPENROUTER_API_KEY and it is not set. */
  visionKeyMissing?: boolean;
};

export function joinPdfPageText(pages: PdfPageText[]): string {
  return pages
    .map((page) => page.text.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

async function destroyQuietly(target: unknown): Promise<void> {
  try {
    if (!target || typeof target !== "object" || !("destroy" in target)) return;
    const destroy = (target as { destroy?: unknown }).destroy;
    if (typeof destroy === "function") await (destroy as () => unknown).call(target);
  } catch {
    // pdf.js destroy can reject (or be missing) on serverless after a
    // successful parse. Never let cleanup replace extracted text.
  }
}

type PdfTextItem = {
  str?: unknown;
  hasEOL?: unknown;
  transform?: unknown;
  width?: unknown;
};

/** X-starts within this many points belong to the same column. */
const COLUMN_TOLERANCE_PT = 6;

/** X-start/width from a pdf.js text item, or null when geometry is unusable. */
function itemGeometry(item: PdfTextItem): { x: number; width: number } | null {
  const transform = item.transform;
  if (!transform || typeof transform !== "object") return null;
  const values = [0, 1, 2, 3, 4, 5].map(
    (index) => (transform as Record<number, unknown>)[index],
  );
  if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) {
    return null;
  }
  const [, b, c, , x] = values as number[];
  // Rotated/diagonal text has no column layout to recover; keep it verbatim.
  if (Math.abs(b) > 0.5 || Math.abs(c) > 0.5) return null;
  // Missing/NaN/non-positive widths make the span check vacuous, which
  // would let prose-shaped lines convert; treat such geometry as unusable.
  if (
    typeof item.width !== "number" ||
    !Number.isFinite(item.width) ||
    item.width <= 0
  ) {
    return null;
  }
  return { x, width: item.width };
}

/**
 * Render one page, recovering table cells from item geometry when the page
 * really is tabular. Probe (pdf-lib table at x=40/180/300/440): pdf.js
 * returns each cell as its own item with transform [size 0 0 size x y],
 * inserts wide synthetic space items between columns, and simply omits
 * empty cells, so the plain join loses both the columns and the blanks.
 *
 * A block is tabular when at least 3 item x-starts cluster (6pt)
 * on at least 2 lines and at least 2 lines occupy 2+ of those columns.
 * Only lines whose every content item sits in a shared column without
 * spanning into the next column are re-emitted as "cell | cell" lines
 * (empty cells preserved) over their own block's recurring columns —
 * stacked separator-free tables must never share a page-wide union.
 * Every other line — and every non-tabular page — keeps the exact
 * original join, so prose stays byte-identical.
 */
function renderPdfPageText(rawItems: PdfTextItem[]): string {
  const items = rawItems.filter((item) => item.str != null);
  const originalSegment = (segment: number[]): string =>
    segment
      .map((index) => {
        const item = items[index]!;
        return `${String(item.str)}${item.hasEOL ? "\n" : ""}`;
      })
      .join("");
  const original = items
    .map((item) => `${String(item.str)}${item.hasEOL ? "\n" : ""}`)
    .join("");

  // Lines are the hasEOL segments the original join already emits.
  const lines: Array<{ items: number[]; endedEOL: boolean }> = [];
  let current: number[] = [];
  items.forEach((item, index) => {
    current.push(index);
    if (item.hasEOL) {
      lines.push({ items: current, endedEOL: true });
      current = [];
    }
  });
  if (current.length) lines.push({ items: current, endedEOL: false });
  if (lines.length < 2) return original;

  const isContent = (index: number) =>
    String(items[index]!.str).trim().length > 0;
  const geometry = new Map<number, { x: number; width: number }>();
  items.forEach((item, index) => {
    if (!isContent(index)) return;
    const found = itemGeometry(item);
    if (found) geometry.set(index, found);
  });
  if (!geometry.size) return original;

  // Cluster item x-starts across lines (tolerance 6pt, bounded per page).
  const clusters: Array<{ sum: number; count: number; lines: Set<number> }> = [];
  lines.forEach((line, lineIndex) => {
    for (const index of line.items) {
      const point = geometry.get(index);
      if (!point) continue;
      let best: (typeof clusters)[number] | undefined;
      for (const cluster of clusters) {
        const center = cluster.sum / cluster.count;
        if (
          Math.abs(point.x - center) <= COLUMN_TOLERANCE_PT &&
          (!best || Math.abs(point.x - center) < Math.abs(point.x - best.sum / best.count))
        ) {
          best = cluster;
        }
      }
      if (best) {
        best.sum += point.x;
        best.count += 1;
        best.lines.add(lineIndex);
      } else {
        clusters.push({ sum: point.x, count: 1, lines: new Set([lineIndex]) });
      }
    }
  });
  const shared = clusters
    .filter((cluster) => cluster.lines.size >= 2)
    .map((cluster) => cluster.sum / cluster.count)
    .sort((a, b) => a - b);
  if (shared.length < 3) return original;

  // A line is a clean table line when every content item maps to a shared
  // column and none spans into the next column (prose sentences do).
  type LineState = {
    clean: boolean;
    blank: boolean;
    occupied: Set<number>;
    columnOf: Map<number, number>;
  };
  const states: LineState[] = lines.map((line) => {
    const columnOf = new Map<number, number>();
    const occupied = new Set<number>();
    let clean = true;
    let hasContent = false;
    for (const index of line.items) {
      if (!isContent(index)) continue;
      hasContent = true;
      const point = geometry.get(index);
      if (!point) {
        clean = false;
        continue;
      }
      let column = -1;
      let nearest = Number.POSITIVE_INFINITY;
      shared.forEach((center, columnIndex) => {
        const distance = Math.abs(point.x - center);
        if (distance <= COLUMN_TOLERANCE_PT && distance < nearest) {
          nearest = distance;
          column = columnIndex;
        }
      });
      if (column === -1) {
        clean = false;
        continue;
      }
      const next = shared[column + 1];
      if (
        next !== undefined &&
        point.width > 0 &&
        point.x + point.width > next + COLUMN_TOLERANCE_PT
      ) {
        clean = false;
        continue;
      }
      columnOf.set(index, column);
      occupied.add(column);
    }
    return { clean: clean && hasContent, blank: !hasContent, occupied, columnOf };
  });

  // Contiguous clean lines form a block, but separator-free stacked
  // tables also abut: a line that introduces a new column while dropping
  // an established one (present on 2+ lines of the current block) starts
  // a new block. Blank lines are transparent; anything else breaks it.
  // Each block then converts over its OWN recurring columns only — never
  // the page-wide union, which would mislabel the second table's rows
  // under the first table's headers downstream.
  const emissionColumns = new Map<number, number[]>();
  let block: number[] = [];
  let blockUnion = new Set<number>();
  const flushBlock = () => {
    if (!block.length) return;
    const columnLines = new Map<number, number>();
    for (const lineIndex of block) {
      for (const column of states[lineIndex]!.occupied) {
        columnLines.set(column, (columnLines.get(column) ?? 0) + 1);
      }
    }
    // This block's columns, in x order: columns recurring within the
    // block, plus any column on its first (header) line — a header-only
    // column is still real, its cells below are simply all empty.
    const firstLineOccupied = states[block[0]!]!.occupied;
    const blockColumns = shared
      .map((_, column) => column)
      .filter(
        (column) =>
          (columnLines.get(column) ?? 0) >= 2 || firstLineOccupied.has(column),
      );
    const blockColumnSet = new Set(blockColumns);
    const multiColumn = block.filter(
      (lineIndex) =>
        [...states[lineIndex]!.occupied].filter((column) =>
          blockColumnSet.has(column),
        ).length >= 2,
    ).length;
    if (blockColumns.length >= 3 && multiColumn >= 2) {
      for (const lineIndex of block) {
        // Lines using a column outside this block's columns cannot be
        // placed without inventing cells; keep them verbatim.
        const fitsBlock = [...states[lineIndex]!.occupied].every((column) =>
          blockColumnSet.has(column),
        );
        if (fitsBlock) emissionColumns.set(lineIndex, blockColumns);
      }
    }
    block = [];
    blockUnion = new Set();
  };
  states.forEach((state, lineIndex) => {
    if (state.blank) return;
    if (!state.clean) {
      flushBlock();
      return;
    }
    if (block.length) {
      const established = new Set<number>();
      for (const column of blockUnion) {
        const linesSeen = block.filter((index) =>
          states[index]!.occupied.has(column),
        ).length;
        if (linesSeen >= 2) established.add(column);
      }
      // Test against the established set, not the union: a transitional
      // superset line (e.g. a totals row reaching into the next table's
      // columns) must not make the next table's new column look old.
      const introduces = [...state.occupied].some(
        (column) => !established.has(column),
      );
      const dropsEstablished = [...established].some(
        (column) => !state.occupied.has(column),
      );
      if (introduces && dropsEstablished) flushBlock();
    }
    block.push(lineIndex);
    for (const column of state.occupied) blockUnion.add(column);
  });
  flushBlock();
  if (!emissionColumns.size) return original;

  return lines
    .map((line, lineIndex) => {
      const columns = emissionColumns.get(lineIndex);
      if (!columns) return originalSegment(line.items);
      const state = states[lineIndex]!;
      const cellOfColumn = new Map(columns.map((column, cell) => [column, cell]));
      const cells = columns.map(() => "");
      const filled = columns.map(() => false);
      let pendingSpace = "";
      let lastColumn = -1;
      for (const index of line.items) {
        const text = String(items[index]!.str);
        if (!text.trim()) {
          pendingSpace += text;
          continue;
        }
        const column = cellOfColumn.get(state.columnOf.get(index)!)!;
        if (filled[column] && lastColumn === column) cells[column] += pendingSpace;
        cells[column] += text;
        filled[column] = true;
        lastColumn = column;
        pendingSpace = "";
      }
      const joined = cells
        .map((cell) => cell.replace(/\s*\n\s*/g, " ").trim())
        .join(" | ")
        .trimEnd();
      return `${joined}${line.endedEOL ? "\n" : ""}`;
    })
    .join("");
}

/**
 * Text extraction for Node 24 / Vercel. pdf-parse's pdf.js 5 worker +
 * DOMMatrix viewport path throws MALFORMED_PDF there even when the file
 * is a readable RFP. unpdf inlines the worker and uses getTextContent.
 */
export async function extractPdfDocument(
  buffer: Buffer,
  maxPagesOrOptions: number | ExtractPdfOptions = FORM_PDF_READ_PAGE_LIMIT,
): Promise<PdfTextDocument> {
  ensurePdfJsDom();
  const maxPages =
    typeof maxPagesOrOptions === "number"
      ? maxPagesOrOptions
      : (maxPagesOrOptions.maxPages ?? FORM_PDF_READ_PAGE_LIMIT);
  const password =
    typeof maxPagesOrOptions === "object"
      ? maxPagesOrOptions.password
      : undefined;
  const data = Uint8Array.from(buffer);
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    // unpdf's getDocumentProxy forwards DocumentInitParameters, so a
    // user password decrypts for this read only (never stored/logged).
    pdf = password
      ? await getDocumentProxy(data, { password })
      : await getDocumentProxy(data);
    // Page-count pre-check, then per-page extraction up to the limit
    // only: pages past FORM_PDF_READ_PAGE_LIMIT are never extracted.
    // The per-page join below replicates unpdf's getPageText exactly
    // (items with str, hasEOL -> "\n", joined with ""), preserving the
    // output format extractText(mergePages:false) produced.
    const totalPages = pdf.numPages;
    if (!Number.isFinite(totalPages) || totalPages < 0) {
      throw new Error("MALFORMED_PDF");
    }
    const limit = Math.min(totalPages, maxPages);
    const pageTexts: string[] = [];
    for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = renderPdfPageText(
        content.items as PdfTextItem[],
      );
      pageTexts.push(text);
    }
    const pages: PdfPageText[] = pageTexts.map((text, index) => ({
      pageNumber: index + 1,
      text: (text ?? "").replace(/\n?--\s*\d+\s+of\s+\d+\s*--\n?/g, "\n").trim(),
    }));
    return {
      pages,
      text: joinPdfPageText(pages),
      totalPages,
      truncated: totalPages > pages.length,
    };
  } catch (error) {
    console.error(
      "[pdf-text] extract failed",
      error instanceof Error ? error.name : "UnknownError",
    );
    throw new Error(classifyPdfReadError(error), { cause: error });
  } finally {
    await destroyQuietly(pdf);
  }
}

export async function extractTextFromPdf(
  buffer: Buffer,
  options?: ExtractPdfOptions,
): Promise<string> {
  return (await extractPdfDocument(buffer, options)).text;
}

async function screenshotOnce(
  bytes: Uint8Array,
  maxPages: number,
  pageNumbers?: number[],
  password?: string,
): Promise<string[]> {
  ensurePdfJsDom();
  const { PDFParse } = await import("pdf-parse");
  // pdf-parse LoadParameters extends DocumentInitParameters, so the same
  // user password decrypts for screenshots; omitted when not supplied.
  const parser = new PDFParse({
    data: bytes,
    ...(password ? { password } : {}),
  });
  try {
    const partial =
      pageNumbers
        ?.filter((n) => Number.isInteger(n) && n >= 1)
        .slice(0, FORM_VISION_MAX_PAGES) ?? [];
    const result = await parser.getScreenshot({
      ...(partial.length ? { partial } : { first: maxPages }),
      desiredWidth: 1024,
      imageDataUrl: true,
      imageBuffer: false,
    });
    return result.pages
      .map((page) => page.dataUrl)
      .filter(
        (url): url is string =>
          typeof url === "string" && url.startsWith("data:image/"),
      );
  } finally {
    await destroyQuietly(parser);
  }
}

/** Rasterize selected pages so vision can read labels on scans. */
export async function screenshotPdfPages(
  bytes: Uint8Array,
  maxPages = FORM_VISION_MAX_PAGES,
  pageNumbers?: number[],
  options?: { password?: string },
): Promise<string[]> {
  try {
    const first = await screenshotOnce(
      bytes,
      maxPages,
      pageNumbers,
      options?.password,
    );
    if (first.length) return first;
  } catch {
    // Retry with the first N pages when targeted pages fail (odd page trees).
  }
  try {
    return await screenshotOnce(bytes, maxPages, undefined, options?.password);
  } catch {
    return [];
  }
}
