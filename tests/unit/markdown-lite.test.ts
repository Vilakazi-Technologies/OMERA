import { describe, expect, it } from "vitest";
import { parseMarkdownLite, type Block, type Run } from "@/lib/markdown-lite";

function paragraph(blocks: Block[]): Extract<Block, { type: "paragraph" }> {
  const found = blocks.find((b) => b.type === "paragraph") as
    | Extract<Block, { type: "paragraph" }>
    | undefined;
  if (!found) throw new Error(`no paragraph in ${JSON.stringify(blocks)}`);
  return found;
}

function joined(runs: Run[]): string {
  return runs.map((r) => r.text).join("");
}

describe("parseMarkdownLite inline runs", () => {
  it("parses a paragraph with bold, code and link runs", () => {
    const blocks = parseMarkdownLite(
      "Hello **world** and `code` plus [docs](https://example.com) end",
    );
    expect(blocks).toHaveLength(1);
    expect(paragraph(blocks).runs).toEqual([
      { type: "text", text: "Hello " },
      { type: "bold", text: "world" },
      { type: "text", text: " and " },
      { type: "code", text: "code" },
      { type: "text", text: " plus " },
      { type: "link", text: "docs", href: "https://example.com" },
      { type: "text", text: " end" },
    ]);
  });

  it("keeps http links but renders other schemes as literal text", () => {
    const safe = parseMarkdownLite("[site](http://example.com/a?b=1)");
    expect(paragraph(safe).runs).toEqual([
      { type: "link", text: "site", href: "http://example.com/a?b=1" },
    ]);

    for (const input of [
      "[x](javascript:alert(1))",
      "[x](data:text/html;base64,PHNjcmlwdD4=)",
      "[x](/local/path)",
      "[x](ftp://example.com/file)",
    ]) {
      const blocks = parseMarkdownLite(input);
      const runs = paragraph(blocks).runs;
      expect(runs.every((r) => r.type === "text")).toBe(true);
      expect(joined(runs)).toBe(input);
    }
  });

  it("renders hrefs with whitespace, quotes or angle brackets as literal text", () => {
    for (const input of [
      '[t](https://x.co "t")',
      "[t](https://x.co/a b)",
      "[t](https://x.co/<script>)",
      "[t](https://x.co/'q')",
      '[t](https://x.co/"q")',
    ]) {
      const runs = paragraph(parseMarkdownLite(input)).runs;
      expect(runs.every((r) => r.type === "text")).toBe(true);
      expect(joined(runs)).toBe(input);
    }
  });

  it("renders hrefs with backticks, backslashes or control chars as literal text", () => {
    for (const input of [
      "[t](https://x.co/`q`)",
      "[t](https://x.co/a\\b)",
      "[t](https://x.co/a\u0001b)",
      "[t](https://x.co/a\u007fb)",
    ]) {
      const runs = paragraph(parseMarkdownLite(input)).runs;
      expect(runs.every((r) => r.type === "text")).toBe(true);
      expect(joined(runs)).toBe(input);
    }
    const safe = paragraph(parseMarkdownLite("[ok](https://example.com/a?b=1)")).runs;
    expect(safe).toContainEqual({
      type: "link",
      text: "ok",
      href: "https://example.com/a?b=1",
    });
  });

  it("treats raw HTML as plain text, never markup", () => {
    const blocks = parseMarkdownLite('<script>alert(1)</script> and <b>hi</b>');
    const runs = paragraph(blocks).runs;
    expect(runs).toEqual([
      { type: "text", text: '<script>alert(1)</script> and <b>hi</b>' },
    ]);
  });

  it("leaves unclosed bold, code and link markers literal", () => {
    for (const input of [
      "Hello **world",
      "Run `npm test now",
      "See [docs](https://example.com",
    ]) {
      const runs = paragraph(parseMarkdownLite(input)).runs;
      expect(runs.every((r) => r.type === "text")).toBe(true);
      expect(joined(runs)).toBe(input);
    }
  });

  it("joins soft line breaks inside a paragraph with a space", () => {
    const blocks = parseMarkdownLite("line one\nline **two**");
    expect(blocks).toHaveLength(1);
    expect(joined(paragraph(blocks).runs)).toBe("line one line two");
  });
});

describe("parseMarkdownLite blocks", () => {
  it("parses a bullet list with inline runs in items", () => {
    const blocks = parseMarkdownLite("- one\n- two **bold**\n- three `x`");
    expect(blocks).toHaveLength(1);
    const block = blocks[0];
    if (block.type !== "list") throw new Error("expected list");
    expect(block.ordered).toBe(false);
    expect(block.items.map((item) => joined(item))).toEqual([
      "one",
      "two bold",
      "three x",
    ]);
    expect(block.items[1]).toContainEqual({ type: "bold", text: "bold" });
    expect(block.items[2]).toContainEqual({ type: "code", text: "x" });
  });

  it("parses a numbered list as ordered", () => {
    const blocks = parseMarkdownLite("1. first\n2. second\n10. tenth");
    const block = blocks[0];
    if (block.type !== "list") throw new Error("expected list");
    expect(block.ordered).toBe(true);
    expect(block.items.map((item) => joined(item))).toEqual([
      "first",
      "second",
      "tenth",
    ]);
  });

  it("splits adjacent bullet and numbered lists into separate blocks", () => {
    const blocks = parseMarkdownLite("- a\n1. b");
    expect(blocks.map((b) => b.type)).toEqual(["list", "list"]);
  });

  it("parses headings with their level and inline runs", () => {
    const blocks = parseMarkdownLite("## Heading **bold**");
    expect(blocks).toHaveLength(1);
    const block = blocks[0];
    if (block.type !== "heading") throw new Error("expected heading");
    expect(block.level).toBe(2);
    expect(block.runs).toEqual([
      { type: "text", text: "Heading " },
      { type: "bold", text: "bold" },
    ]);

    const h1 = parseMarkdownLite("# Top")[0];
    if (h1.type !== "heading") throw new Error("expected heading");
    expect(h1.level).toBe(1);

    // Seven hashes is not a heading.
    expect(parseMarkdownLite("####### too deep")[0].type).toBe("paragraph");
  });

  it("parses fenced code blocks verbatim, ignoring the info string", () => {
    const blocks = parseMarkdownLite("```ts\nconst x = 1;\n**not bold**\n```");
    expect(blocks).toEqual([{ type: "code", text: "const x = 1;\n**not bold**" }]);

    const unclosed = parseMarkdownLite("```\nopen ended");
    expect(unclosed).toEqual([{ type: "code", text: "open ended" }]);
  });

  it("parses a GFM table only when a separator row follows the header", () => {
    const blocks = parseMarkdownLite(
      "| Name | Age |\n|---|---|\n| Ana | 30 |\n| Ben | 41 |",
    );
    expect(blocks).toHaveLength(1);
    const block = blocks[0];
    if (block.type !== "table") throw new Error("expected table");
    expect(block.head.map((cell) => joined(cell))).toEqual(["Name", "Age"]);
    expect(block.rows.map((row) => row.map((cell) => joined(cell)))).toEqual([
      ["Ana", "30"],
      ["Ben", "41"],
    ]);
  });

  it("parses inline runs inside table cells", () => {
    const blocks = parseMarkdownLite("| **Name** |\n|---|\n| `x` |");
    const block = blocks[0];
    if (block.type !== "table") throw new Error("expected table");
    expect(block.head[0]).toEqual([{ type: "bold", text: "Name" }]);
    expect(block.rows[0][0]).toEqual([{ type: "code", text: "x" }]);
  });

  it("keeps pipes as paragraph text without a valid separator row", () => {
    const noSeparator = parseMarkdownLite("a | b\njust more text");
    expect(noSeparator[0].type).toBe("paragraph");
    expect(joined(paragraph(noSeparator).runs)).toContain("a | b");

    const mismatched = parseMarkdownLite("| a | b |\n|---|");
    expect(mismatched[0].type).toBe("paragraph");
  });

  it("orders mixed blocks and ends lists at blank lines", () => {
    const blocks = parseMarkdownLite(
      "## Title\n\nIntro text.\n\n- one\n- two\n\nClosing **note**.",
    );
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "list",
      "paragraph",
    ]);
    const list = blocks[2];
    if (list.type !== "list") throw new Error("expected list");
    expect(list.items).toHaveLength(2);
  });

  it("returns no blocks for empty or whitespace-only input", () => {
    expect(parseMarkdownLite("")).toEqual([]);
    expect(parseMarkdownLite("  \n\n  ")).toEqual([]);
  });
});
