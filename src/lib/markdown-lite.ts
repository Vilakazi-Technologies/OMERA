/**
 * Markdown-lite: a small, safe subset for rendering chat answers.
 *
 * Supported blocks: paragraphs, `-`/`*` bullet lists, numbered lists,
 * `#`-`######` headings, fenced code blocks, and GFM tables (only when a
 * `|---|` separator row follows a pipe row). Supported inline runs:
 * `**bold**`, `` `code` ``, and `[text](url)` links for http/https URLs
 * only. Everything else — including raw HTML and other URL schemes — stays
 * literal text, so rendering this output with React text nodes is safe.
 */

export type Run =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string };

export type Block =
  | { type: "paragraph"; runs: Run[] }
  | { type: "list"; ordered: boolean; items: Run[][] }
  | { type: "heading"; level: number; runs: Run[] }
  | { type: "code"; text: string }
  | { type: "table"; head: Run[][]; rows: Run[][][] };

const SAFE_LINK = /^https?:\/\//i;
const UNSAFE_HREF_CHARS = /[\s"'<>`\\\x00-\x1f\x7f]/;
const HEADING = /^(\#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const ORDERED = /^\s*\d+[.)]\s+(.*)$/;
const SEPARATOR_CELL = /^:?-{3,}:?$/;

function parseInline(text: string): Run[] {
  const runs: Run[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) {
      runs.push({ type: "text", text: buffer });
      buffer = "";
    }
  };

  let i = 0;
  while (i < text.length) {
    if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        runs.push({ type: "bold", text: text.slice(i + 2, end) });
        i = end + 2;
        continue;
      }
      buffer += "**";
      i += 2;
      continue;
    }

    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        runs.push({ type: "code", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      buffer += "`";
      i += 1;
      continue;
    }

    if (text[i] === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (
        closeBracket > i + 1 &&
        text[closeBracket + 1] === "("
      ) {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (SAFE_LINK.test(href) && !UNSAFE_HREF_CHARS.test(href)) {
            flush();
            runs.push({ type: "link", text: label, href });
          } else {
            // Unsafe or unsupported scheme: keep the whole span literal.
            buffer += text.slice(i, closeParen + 1);
          }
          i = closeParen + 1;
          continue;
        }
      }
      buffer += "[";
      i += 1;
      continue;
    }

    buffer += text[i];
    i += 1;
  }
  flush();
  return runs;
}

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function isSeparatorRow(line: string, expectedCells?: number): boolean {
  if (!line.includes("-")) return false;
  const cells = splitRow(line);
  if (expectedCells !== undefined && cells.length !== expectedCells) {
    return false;
  }
  return cells.length > 0 && cells.every((cell) => SEPARATOR_CELL.test(cell));
}

export function parseMarkdownLite(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];

  const isBlank = (line: string) => line.trim().length === 0;
  const isFence = (line: string) => line.trimStart().startsWith("```");
  const isTableStart = (index: number) =>
    lines[index].includes("|") &&
    index + 1 < lines.length &&
    isSeparatorRow(lines[index + 1], splitRow(lines[index]).length);
  const startsBlock = (index: number) => {
    const line = lines[index];
    return (
      isFence(line) ||
      HEADING.test(line.trim()) ||
      BULLET.test(line) ||
      ORDERED.test(line) ||
      isTableStart(index)
    );
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }

    if (isFence(line)) {
      const start = i + 1;
      let end = start;
      while (end < lines.length && !isFence(lines[end])) end += 1;
      blocks.push({ type: "code", text: lines.slice(start, end).join("\n") });
      i = end < lines.length ? end + 1 : end;
      continue;
    }

    const heading = HEADING.exec(line.trim());
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length,
        runs: parseInline(heading[2].trim()),
      });
      i += 1;
      continue;
    }

    if (isTableStart(i)) {
      const head = splitRow(line).map((cell) => parseInline(cell));
      i += 2;
      const rows: Run[][][] = [];
      while (
        i < lines.length &&
        !isBlank(lines[i]) &&
        lines[i].includes("|")
      ) {
        rows.push(splitRow(lines[i]).map((cell) => parseInline(cell)));
        i += 1;
      }
      blocks.push({ type: "table", head, rows });
      continue;
    }

    if (BULLET.test(line)) {
      const items: Run[][] = [];
      while (i < lines.length) {
        const item = BULLET.exec(lines[i]);
        if (!item) break;
        items.push(parseInline(item[1].trim()));
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    if (ORDERED.test(line)) {
      const items: Run[][] = [];
      while (i < lines.length) {
        const item = ORDERED.exec(lines[i]);
        if (!item) break;
        items.push(parseInline(item[1].trim()));
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    const parts = [line.trim()];
    i += 1;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(i)) {
      parts.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", runs: parseInline(parts.join(" ")) });
  }

  return blocks;
}
