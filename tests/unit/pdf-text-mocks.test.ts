import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDocumentProxy: vi.fn(),
  getScreenshot: vi.fn(),
  parserDestroy: vi.fn(),
}));

vi.mock("@/lib/forms/pdfjs-dom", () => ({ ensurePdfJsDom: vi.fn() }));
vi.mock("unpdf", () => ({ getDocumentProxy: mocks.getDocumentProxy }));
vi.mock("pdf-parse", () => ({
  PDFParse: class {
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

type Item = { str?: unknown; hasEOL?: unknown };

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

  it("returns [] when the retry after an empty first attempt throws", async () => {
    mocks.getScreenshot
      .mockResolvedValueOnce({ pages: [{ dataUrl: "not-a-data-url" }] })
      .mockRejectedValueOnce(new Error("retry fails"));
    await expect(screenshotPdfPages(BYTES, 10, [1])).resolves.toEqual([]);
  });
});
