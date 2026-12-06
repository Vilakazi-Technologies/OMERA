import { describe, expect, it, vi, afterEach } from "vitest";
import {
  buildGoogleSearchQuery,
  buildWebResearchSystemContext,
  buildWebResearchSystemContextBounded,
  formatWebResearchContext,
  questionNeedsCurrentFacts,
  shouldResearchOnGoogle,
} from "@/lib/search/web-research";

vi.mock("server-only", () => ({}));

describe("shouldResearchOnGoogle", () => {
  it("skips greetings and runs for substantive messages", () => {
    expect(shouldResearchOnGoogle("hi")).toBe(false);
    expect(shouldResearchOnGoogle("Thanks!")).toBe(false);
    expect(
      shouldResearchOnGoogle("What is the CIPC annual return fee in 2026?"),
    ).toBe(true);
    expect(
      shouldResearchOnGoogle("Help me price tutoring in Johannesburg"),
    ).toBe(true);
  });
});

describe("questionNeedsCurrentFacts", () => {
  it("selects fee and date questions and skips a greeting", () => {
    expect(questionNeedsCurrentFacts("hi there")).toBe(false);
    expect(
      questionNeedsCurrentFacts("What is the CIPC annual return fee in 2026?"),
    ).toBe(true);
  });

  it("selects current-affairs signals and skips plain creative requests", () => {
    expect(questionNeedsCurrentFacts("Write a poem about the sea.")).toBe(
      false,
    );
    expect(
      questionNeedsCurrentFacts("What is the weather forecast for Durban?"),
    ).toBe(true);
    expect(
      questionNeedsCurrentFacts("Did the election move the dollar?"),
    ).toBe(true);
  });
});

describe("buildWebResearchSystemContextBounded gating", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("skips research entirely for a plain question", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const block = await buildWebResearchSystemContextBounded(
      "Write a poem about the sea.",
      undefined,
      {
        NODE_ENV: "test",
        GOOGLE_SEARCH_API_KEY: "test-key",
        GOOGLE_SEARCH_ENGINE_ID: "test-cx",
      },
    );
    expect(block).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("runs research for a current-facts question", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("customsearch")) {
          return Response.json({
            items: [
              {
                title: "CIPC",
                link: "https://www.cipc.co.za/fees",
                snippet: "Annual return fee is R100",
              },
            ],
          });
        }
        return Response.json({ data: [] });
      }),
    );
    const block = await buildWebResearchSystemContextBounded(
      "What is the CIPC annual return fee in 2026?",
      undefined,
      {
        NODE_ENV: "test",
        GOOGLE_SEARCH_API_KEY: "test-key",
        GOOGLE_SEARCH_ENGINE_ID: "test-cx",
      },
    );
    expect(block).toContain("https://www.cipc.co.za/fees");
  });
});

describe("buildWebResearchSystemContext", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("puts mocked Google hits into the reply context", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("customsearch")) {
          return Response.json({
            items: [
              {
                title: "CIPC",
                link: "https://www.cipc.co.za/fees",
                snippet: "Annual return fee is R100",
              },
            ],
          });
        }
        return Response.json({ data: [] });
      }),
    );
    const block = await buildWebResearchSystemContext(
      "What is the CIPC annual return fee in 2026?",
      undefined,
      {
        NODE_ENV: "test",
        GOOGLE_SEARCH_API_KEY: "test-key",
        GOOGLE_SEARCH_ENGINE_ID: "test-cx",
      },
    );
    expect(block).toContain("https://www.cipc.co.za/fees");
    expect(block).toContain("Annual return fee is R100");
  });

  it("names the Google env vars and still calls Reddit when the key is missing", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const block = await buildWebResearchSystemContext(
      "What is the CIPC annual return fee in 2026?",
      undefined,
      { NODE_ENV: "test" },
    );
    expect(block).toContain("GOOGLE_SEARCH_API_KEY");
    expect(block).toContain("GOOGLE_SEARCH_ENGINE_ID");
    const calls = fetchMock.mock.calls as unknown as Array<[RequestInfo | URL]>;
    expect(String(calls[0]?.[0])).toContain("pullpush.io");
  });
});

describe("buildGoogleSearchQuery", () => {
  it("uses the first line and caps length", () => {
    expect(buildGoogleSearchQuery("Line one\nLine two")).toBe("Line one");
    expect(buildGoogleSearchQuery("  spaced   words  ")).toBe("spaced words");
  });

  it("strips google command phrasing", () => {
    expect(buildGoogleSearchQuery("The AI must Google VILATECH")).toBe(
      "VILATECH",
    );
  });
});

describe("formatWebResearchContext", () => {
  it("formats hits with URLs", () => {
    const block = formatWebResearchContext(
      "CIPC fees",
      [
        {
          title: "CIPC",
          link: "https://www.cipc.co.za/",
          snippet: "Company registration",
        },
      ],
      "2026-03-20T12:00:00Z",
    );
    expect(block).toContain("Google web search");
    expect(block).toContain("https://www.cipc.co.za/");
    expect(block).toContain("CIPC fees");
  });

  it("returns guidance when there are no hits", () => {
    const block = formatWebResearchContext("vilatech", [], "2026-03-20T12:00:00Z");
    expect(block).toContain("no results");
    expect(block).toContain("NEVER say you cannot browse");
  });

  it("instructs the model to cite Reddit snapshots honestly", () => {
    const block = formatWebResearchContext("calculus", [], "2026-03-20T12:00:00Z");
    expect(block).toContain("Reddit community research");
    expect(block).toContain("cached public opinion");
  });
});

describe("googleCustomSearch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns parsed hits when configured", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          items: [
            {
              title: "Example",
              link: "https://example.com/page",
              snippet: "Snippet text",
            },
          ],
        }),
      ),
    );
    const { googleCustomSearch } = await import(
      "@/lib/search/google-custom-search"
    );
    const hits = await googleCustomSearch("example query", undefined, {
      NODE_ENV: "test",
      GOOGLE_SEARCH_API_KEY: "key",
      GOOGLE_SEARCH_ENGINE_ID: "cx",
    });
    expect(hits).toEqual([
      {
        title: "Example",
        link: "https://example.com/page",
        snippet: "Snippet text",
      },
    ]);
  });
});
