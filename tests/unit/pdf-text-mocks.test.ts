import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDocumentProxy: vi.fn(),
  getScreenshot: vi.fn(),
  parserDestroy: vi.fn(),
  parserParams: [] as unknown[],
}));

vi.mock("@/lib/forms/pdfjs-dom", () => ({ ensurePdfJsDom: vi.fn() }));
vi.mock("unpdf", () => ({ getDocumentProxy: mocks.getDocumentProxy }));
vi.mock("pdf-parse", () => ({
  PDFParse: class {
    constructor(params: unknown) {
      mocks.parserParams.push(params);
    }
    getScreenshot(...args: unknown[]) {
      return mocks.getScreenshot(...args);
    }
    destroy() {
      return mocks.parserDestroy();
    }
  },
}));

import {
  extractPdfDocument,
  screenshotPdfPages,
} from "@/lib/forms/pdf-text";
import { inferFieldsFromExtractedText } from "@/lib/forms/infer-from-text";

type Item = {
  str?: unknown;
  hasEOL?: unknown;
  transform?: unknown;
  width?: unknown;
};

/** Item with pdf.js geometry: transform [a b c d e f], e = x-start, f = y. */
function geom(
  str: string,
  x: number,
  y: number,
  width = 20,
  hasEOL = false,
): Item {
  return { str, transform: [12, 0, 0, 12, x, y], width, hasEOL };
}

function fakePage(items: Item[]) {
  return { getTextContent: vi.fn(async () => ({ items })) };
}

function fakePdf(
  numPages: number,
  pages: Array<ReturnType<typeof fakePage>>,
  extra: Record<string, unknown> = {},
) {
  const getPage = vi.fn(async (pageNumber: number) => {
    const page = pages[pageNumber - 1];
    if (!page) throw new Error(`missing page ${pageNumber}`);
    return page;
  });
  return {
    numPages,
    getPage,
    destroy: vi.fn(async () => undefined),
    ...extra,
  };
}

const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // "%PDF" magic only; unpdf is mocked

beforeEach(() => {
  mocks.getDocumentProxy.mockReset();
  mocks.getScreenshot.mockReset();
  mocks.parserDestroy.mockReset();
  mocks.parserDestroy.mockResolvedValue(undefined);
  mocks.parserParams.length = 0;
});

describe("extractPdfDocument with mocked unpdf", () => {
  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["negative", -1],
  ])("rejects a non-finite/negative numPages (%s) as MALFORMED_PDF", async (_label, numPages) => {
    mocks.getDocumentProxy.mockResolvedValue(fakePdf(numPages, []));
    await expect(
      extractPdfDocument(Buffer.from(BYTES)),
    ).rejects.toThrow("MALFORMED_PDF");
  });

  it("returns an empty document for a zero-page PDF without reading pages", async () => {
    const pdf = fakePdf(0, []);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result).toEqual({ pages: [], text: "", totalPages: 0, truncated: false });
    expect(pdf.getPage).not.toHaveBeenCalled();
  });

  it("keeps only string-bearing items, stringifies values, and honors hasEOL", async () => {
    const pdf = fakePdf(1, [
      fakePage([
        { str: "Hello", hasEOL: true },
        { str: null },
        { str: undefined },
        {},
        { str: 42, hasEOL: false },
        { str: " world", hasEOL: true },
      ]),
    ]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.pages).toEqual([
      { pageNumber: 1, text: "Hello\n42 world" },
    ]);
    expect(result.text).toBe("Hello\n42 world");
    expect(result.truncated).toBe(false);
  });

  it("emits tabular lines as pipe-joined cells, preserving empty cells", async () => {
    const pdf = fakePdf(1, [
      fakePage([
        geom("Item", 40, 700, 23),
        geom(" ", 63, 700, 117),
        geom("Qty", 180, 700, 19),
        geom("Unit price", 300, 700, 51),
        geom("Amount", 440, 700, 41, true),
        geom("Widget", 40, 660, 37, true),
        geom("Gadget", 40, 620, 39),
        geom("3", 180, 620, 7),
        geom("R10", 300, 620, 22),
        geom("R30", 440, 620, 22, true),
      ]),
    ]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe(
      "Item | Qty | Unit price | Amount\nWidget |  |  |\nGadget | 3 | R10 | R30",
    );
  });

  it("leaves prose lines byte-identical next to a tabular block", async () => {
    const pdf = fakePdf(1, [
      fakePage([
        geom("Item", 40, 700, 23),
        geom("Qty", 180, 700, 19),
        geom("Unit price", 300, 700, 51),
        geom("Amount", 440, 700, 41, true),
        geom("Gadget", 40, 620, 39),
        geom("3", 180, 620, 7),
        geom("R10", 300, 620, 22),
        geom("R30", 440, 620, 22, true),
        geom("This is a sentence of prose that spans the page.", 40, 560, 279, true),
        geom("Second prose line follows here.", 40, 530, 180, true),
      ]),
    ]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe(
      "Item | Qty | Unit price | Amount\nGadget | 3 | R10 | R30\nThis is a sentence of prose that spans the page.\nSecond prose line follows here.",
    );
  });

  // Two separator-free tables on one page: A at x=40/180/300, then B at
  // x=40/180/500. Each block must emit over its OWN columns; the page-wide
  // union would render B's header as "Name | Date |  | Signature".
  const twoTablesItems = (): Item[] => [
    geom("Item", 40, 700, 23),
    geom("Price", 180, 700, 28),
    geom("Amount", 300, 700, 41, true),
    geom("Widget", 40, 660, 37),
    geom("R10", 180, 660, 22),
    geom("R30", 300, 660, 22, true),
    geom("Name", 40, 620, 30),
    geom("Date", 180, 620, 25),
    geom("Signature", 500, 620, 55, true),
    geom("Alice", 40, 580, 30),
    geom("2026-01-01", 180, 580, 58, true),
    geom("Bob", 40, 540, 22),
    geom("2026-01-02", 180, 540, 58),
    geom("Signed", 500, 540, 38, true),
  ];

  it("emits two stacked tables over their own columns", async () => {
    const pdf = fakePdf(1, [fakePage(twoTablesItems())]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe(
      "Item | Price | Amount\nWidget | R10 | R30\nName | Date | Signature\nAlice | 2026-01-01 |\nBob | 2026-01-02 | Signed",
    );
  });

  it("asks table-B rows under table-B headers, not table-A headers", async () => {
    const pdf = fakePdf(1, [fakePage(twoTablesItems())]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    const labels = inferFieldsFromExtractedText(result.text).map(
      (field) => field.label,
    );
    expect(labels).toContain("Alice — Signature");
    expect(labels.some((label) => label.startsWith("Alice — Price"))).toBe(false);
    expect(labels.some((label) => label.startsWith("Alice — Amount"))).toBe(false);
    expect(labels.some((label) => label.startsWith("Name —"))).toBe(false);
  });

  it("still splits stacked tables separated only by a blank line", async () => {
    const items = twoTablesItems();
    items.splice(6, 0, geom(" ", 40, 640, 5, true));
    const pdf = fakePdf(1, [fakePage(items)]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe(
      "Item | Price | Amount\nWidget | R10 | R30\n \nName | Date | Signature\nAlice | 2026-01-01 |\nBob | 2026-01-02 | Signed",
    );
  });

  it("splits at table B after a transcending superset totals row (R4)", async () => {
    // A totals row occupying A's columns PLUS B's Signature x must not
    // poison the split test for B's header: B still starts its own block.
    const pdf = fakePdf(1, [
      fakePage([
        geom("Item", 40, 700, 23),
        geom("Qty", 180, 700, 19),
        geom("Price", 300, 700, 28, true),
        geom("Widget", 40, 660, 37),
        geom("2", 180, 660, 7),
        geom("R10", 300, 660, 22, true),
        geom("Total ", 40, 620, 35),
        geom("5 ", 180, 620, 10),
        geom("R40 ", 300, 620, 25),
        geom("checked", 500, 620, 45, true),
        geom("Name", 40, 580, 30),
        geom("Date", 180, 580, 25),
        geom("Signature", 500, 580, 55, true),
        geom("Alice", 40, 540, 30),
        geom("2026-01-01", 180, 540, 58, true),
      ]),
    ]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe(
      "Item | Qty | Price\nWidget | 2 | R10\nTotal 5 R40 checked\nName | Date | Signature\nAlice | 2026-01-01 |",
    );
    const labels = inferFieldsFromExtractedText(result.text).map(
      (field) => field.label,
    );
    expect(labels).toContain("Alice — Signature");
    expect(labels.some((label) => label.startsWith("Alice — Price"))).toBe(false);
    expect(labels.some((label) => label.startsWith("Name — Price"))).toBe(false);
  });

  it("falls back to the original join when widths are missing, NaN, or negative", async () => {
    const noWidth = (str: string, x: number, y: number, hasEOL = false): Item => ({
      str,
      transform: [12, 0, 0, 12, x, y],
      hasEOL,
    });
    const pdf = fakePdf(1, [
      fakePage([
        geom("Alpha", 40, 700, -5),
        geom("Beta", 180, 700, -5),
        geom("Gamma", 300, 700, -5, true),
        geom("Delta", 40, 660, Number.NaN),
        geom("Epsilon", 180, 660, Number.NaN),
        geom("Zeta", 300, 660, Number.NaN, true),
        noWidth("Eta", 40, 620),
        noWidth("Theta", 180, 620),
        noWidth("Iota", 300, 620, true),
      ]),
    ]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe("AlphaBetaGamma\nDeltaEpsilonZeta\nEtaThetaIota");
    expect(result.text).not.toContain("|");
  });

  it("falls back to the original join when widths are zero", async () => {
    const pdf = fakePdf(1, [
      fakePage([
        geom("Alpha", 40, 700, 0),
        geom("Beta", 180, 700, 0),
        geom("Gamma", 300, 700, 0, true),
        geom("Delta", 40, 660, 0),
        geom("Epsilon", 180, 660, 0),
        geom("Zeta", 300, 660, 0, true),
      ]),
    ]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe("AlphaBetaGamma\nDeltaEpsilonZeta");
  });

  it("does not treat a single-line or headers-only row as a table", async () => {
    const pdf = fakePdf(1, [
      fakePage([
        geom("Item ", 40, 700, 23),
        geom("Qty ", 180, 700, 19),
        geom("Unit price ", 300, 700, 51),
        geom("Amount", 440, 700, 41, true),
      ]),
    ]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe("Item Qty Unit price Amount");
  });

  it("strips page markers in their variants and drops empty pages from joined text", async () => {
    const pdf = fakePdf(3, [
      fakePage([{ str: "Alpha -- 1 of 3 --", hasEOL: true }, { str: "Beta" }]),
      fakePage([]),
      fakePage([{ str: "--  3   of   3  --", hasEOL: true }, { str: "Tail" }]),
    ]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.pages.map((page) => page.text)).toEqual([
      "Alpha \nBeta",
      "",
      "Tail",
    ]);
    expect(result.text).toBe("Alpha \nBeta\n\nTail");
    expect(result.text).not.toMatch(/--\s*\d+\s+of\s+\d+\s*--/);
  });

  it("classifies a password failure from a page read as ENCRYPTED_PDF and logs only the error name", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getDocumentProxy.mockResolvedValue(
      fakePdf(1, [
        {
          getTextContent: vi.fn(async () => {
            throw new Error("SECRET password prompt SECRET");
          }),
        },
      ]),
    );
    await expect(
      extractPdfDocument(Buffer.from(BYTES)),
    ).rejects.toThrow("ENCRYPTED_PDF");
    const logged = spy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("SECRET");
    spy.mockRestore();
  });

  it("rejects as MALFORMED_PDF when a later page fails to load, leaking no message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const pdf = fakePdf(2, [fakePage([{ str: "First page" }])]);
    // getPage is called for page 1 first; make that call succeed, page 2 fail.
    pdf.getPage.mockReset();
    pdf.getPage
      .mockResolvedValueOnce(fakePage([{ str: "First page" }]))
      .mockRejectedValueOnce(new Error("SECRET_PAGE_MARKER"));
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    await expect(
      extractPdfDocument(Buffer.from(BYTES)),
    ).rejects.toThrow("MALFORMED_PDF");
    const logged = spy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("SECRET_PAGE_MARKER");
    expect(pdf.destroy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("logs UnknownError and rejects MALFORMED_PDF for a non-Error failure", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getDocumentProxy.mockRejectedValue("SECRET_NONERROR");
    await expect(
      extractPdfDocument(Buffer.from(BYTES)),
    ).rejects.toThrow("MALFORMED_PDF");
    const logged = spy.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("UnknownError");
    expect(logged).not.toContain("SECRET_NONERROR");
    spy.mockRestore();
  });

  it("still returns text when destroy is not a function", async () => {
    mocks.getDocumentProxy.mockResolvedValue(
      fakePdf(1, [fakePage([{ str: "Kept text" }])], { destroy: "nope" }),
    );
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe("Kept text");
  });

  it("still returns text when the document has no destroy method", async () => {
    const pdf = fakePdf(1, [fakePage([{ str: "Kept text" }])]);
    delete (pdf as { destroy?: unknown }).destroy;
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES));
    expect(result.text).toBe("Kept text");
  });

  it("still returns text when destroy throws or rejects", async () => {
    const throwing = fakePdf(
      1,
      [fakePage([{ str: "Kept text" }])],
      {
        destroy: () => {
          throw new Error("destroy boom");
        },
      },
    );
    mocks.getDocumentProxy.mockResolvedValue(throwing);
    expect((await extractPdfDocument(Buffer.from(BYTES))).text).toBe("Kept text");

    const rejecting = fakePdf(
      1,
      [fakePage([{ str: "Kept text" }])],
      { destroy: vi.fn(async () => Promise.reject(new Error("destroy boom"))) },
    );
    mocks.getDocumentProxy.mockResolvedValue(rejecting);
    expect((await extractPdfDocument(Buffer.from(BYTES))).text).toBe("Kept text");
  });

  it("passes a supplied password through to unpdf getDocumentProxy", async () => {
    const pdf = fakePdf(1, [fakePage([{ str: "Unlocked text" }])]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    const result = await extractPdfDocument(Buffer.from(BYTES), {
      password: "test1234",
    });
    expect(result.text).toBe("Unlocked text");
    expect(mocks.getDocumentProxy).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      { password: "test1234" },
    );
  });

  it.each([
    ["No password given", 1],
    ["Incorrect Password", 2],
  ])("maps PasswordException %s (code %s) to ENCRYPTED_PDF", async (message, code) => {
    const error = Object.assign(new Error(message), {
      name: "PasswordException",
      code,
    });
    mocks.getDocumentProxy.mockRejectedValue(error);
    await expect(
      extractPdfDocument(Buffer.from(BYTES), { password: "wrong" }),
    ).rejects.toThrow("ENCRYPTED_PDF");
  });

  it("calls a function destroy exactly once on success", async () => {
    const pdf = fakePdf(1, [fakePage([{ str: "Kept text" }])]);
    mocks.getDocumentProxy.mockResolvedValue(pdf);
    await extractPdfDocument(Buffer.from(BYTES));
    expect(pdf.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("screenshotPdfPages with mocked pdf-parse", () => {
  it("requests only valid targeted pages and keeps only data URLs", async () => {
    mocks.getScreenshot.mockResolvedValue({
      pages: [
        { dataUrl: "data:image/png;base64,AAA" },
        { dataUrl: "https://example.com/not-data.png" },
        { dataUrl: undefined },
        { dataUrl: 123 },
        {},
        { dataUrl: "data:image/jpeg;base64,BBB" },
      ],
    });
    const result = await screenshotPdfPages(BYTES, 10, [2, 0, -1, 1.5, 3]);
    expect(result).toEqual([
      "data:image/png;base64,AAA",
      "data:image/jpeg;base64,BBB",
    ]);
    expect(mocks.getScreenshot).toHaveBeenCalledTimes(1);
    expect(mocks.getScreenshot).toHaveBeenCalledWith({
      partial: [2, 3],
      desiredWidth: 1024,
      imageDataUrl: true,
      imageBuffer: false,
    });
    expect(mocks.parserDestroy).toHaveBeenCalled();
  });

  it("falls back to the first-N request when no targeted page is valid", async () => {
    mocks.getScreenshot.mockResolvedValue({
      pages: [{ dataUrl: "data:image/png;base64,CCC" }],
    });
    const result = await screenshotPdfPages(BYTES, 4, [0, -2, 1.5]);
    expect(result).toEqual(["data:image/png;base64,CCC"]);
    expect(mocks.getScreenshot).toHaveBeenCalledWith({
      first: 4,
      desiredWidth: 1024,
      imageDataUrl: true,
      imageBuffer: false,
    });
  });

  it("retries with the first-N request when the first attempt returns no pages", async () => {
    mocks.getScreenshot
      .mockResolvedValueOnce({ pages: [] })
      .mockResolvedValueOnce({
        pages: [{ dataUrl: "data:image/png;base64,SECOND" }],
      });
    const result = await screenshotPdfPages(BYTES);
    expect(result).toEqual(["data:image/png;base64,SECOND"]);
    expect(mocks.getScreenshot).toHaveBeenCalledTimes(2);
    expect(mocks.getScreenshot).toHaveBeenLastCalledWith({
      first: 10,
      desiredWidth: 1024,
      imageDataUrl: true,
      imageBuffer: false,
    });
  });

  it("retries when the first attempt throws", async () => {
    mocks.getScreenshot
      .mockRejectedValueOnce(new Error("SECRET_SCREENSHOT"))
      .mockResolvedValueOnce({
        pages: [{ dataUrl: "data:image/png;base64,RETRY" }],
      });
    const result = await screenshotPdfPages(BYTES, 10, [1]);
    expect(result).toEqual(["data:image/png;base64,RETRY"]);
    expect(mocks.getScreenshot).toHaveBeenCalledTimes(2);
    expect(mocks.parserDestroy).toHaveBeenCalledTimes(2);
  });

  it("returns [] when both attempts throw", async () => {
    mocks.getScreenshot.mockRejectedValue(new Error("always fails"));
    await expect(screenshotPdfPages(BYTES)).resolves.toEqual([]);
    expect(mocks.getScreenshot).toHaveBeenCalledTimes(2);
  });

  it("threads a password into the screenshot parser when supplied", async () => {
    mocks.getScreenshot.mockResolvedValue({
      pages: [{ dataUrl: "data:image/png;base64,PW" }],
    });
    const result = await screenshotPdfPages(BYTES, 10, [1], {
      password: "test1234",
    });
    expect(result).toEqual(["data:image/png;base64,PW"]);
    expect(mocks.parserParams).toEqual([{ data: BYTES, password: "test1234" }]);
  });

  it("returns [] when the retry after an empty first attempt throws", async () => {
    mocks.getScreenshot
      .mockResolvedValueOnce({ pages: [{ dataUrl: "not-a-data-url" }] })
      .mockRejectedValueOnce(new Error("retry fails"));
    await expect(screenshotPdfPages(BYTES, 10, [1])).resolves.toEqual([]);
  });
});
