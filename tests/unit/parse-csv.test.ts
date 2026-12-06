import { describe, expect, it } from "vitest";
import { buildSpreadsheetCharts } from "@/lib/csv/build-charts";
import {
  columnStatistics,
  detectCsvDelimiter,
  formatMoney,
  parseCsvNumber,
  parseCsvText,
} from "@/lib/csv/parse-csv";

describe("parseCsvText", () => {
  it("parses headers and rows", () => {
    const table = parseCsvText("date,amount\n2026-01-01,100\n2026-01-02,250");
    expect(table.headers).toEqual(["date", "amount"]);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[1][1]).toBe("250");
  });

  it("handles quoted commas", () => {
    const table = parseCsvText('item,note\n"Widget, large",ok');
    expect(table.rows[0][0]).toBe("Widget, large");
  });

  it("splits semicolon files and keeps comma decimals", () => {
    const table = parseCsvText("item;amount\nWidget;1200,50");
    expect(table.headers).toEqual(["item", "amount"]);
    expect(table.rows[0]).toEqual(["Widget", "1200,50"]);
  });

  it("detects and splits tab-separated files", () => {
    expect(detectCsvDelimiter("a\tb\n1\t2")).toBe("\t");
    const table = parseCsvText("a\tb\n1\t2");
    expect(table.headers).toEqual(["a", "b"]);
    expect(table.rows).toEqual([["1", "2"]]);
  });

  it("only lets tabs win when they are strictly most frequent", () => {
    expect(detectCsvDelimiter("a,b\tc\n1,2\t3")).toBe(",");
  });

  it("finds the real header below title rows", () => {
    const table = parseCsvText(
      [
        "Sales report",
        "Generated 2026-01-01",
        "Item,Qty,Amount",
        "Widget,2,150",
        "Gadget,3,250",
      ].join("\n"),
    );
    expect(table.headers).toEqual(["Item", "Qty", "Amount"]);
    expect(table.rows).toEqual([
      ["Widget", "2", "150"],
      ["Gadget", "3", "250"],
    ]);
    expect(table.headerRowIndex).toBe(2);
  });

  it("reports headerRowIndex 0 when the first row is the header", () => {
    const table = parseCsvText("date,amount\n2026-01-01,100\n2026-01-02,250");
    expect(table.headerRowIndex).toBe(0);
  });

  it("finds the real header below a multi-cell title row", () => {
    const table = parseCsvText(
      "ACME Ltd,Annual Report 2026\nItem,Qty,Amount\nWidget,2,150",
    );
    expect(table.headers).toEqual(["Item", "Qty", "Amount"]);
    expect(table.rows).toEqual([["Widget", "2", "150"]]);
  });

  it("keeps row 0 as header when the first data row has no numeric cell", () => {
    // A sparse first data row must not make a later data row look like the header.
    const table = parseCsvText(
      "Name,Phone,Email\nIncomplete Only,,\nNomsa Dlamini,0831112222,nomsa@example.com\nSecond Person,0840000000,second@example.com",
    );
    expect(table.headers).toEqual(["Name", "Phone", "Email"]);
    expect(table.rows).toHaveLength(3);
    expect(table.rows[0][0]).toBe("Incomplete Only");
  });

  it("falls back to the first row for single-column files", () => {
    const table = parseCsvText("Title\nWidget\nGadget");
    expect(table.headers).toEqual(["Title"]);
    expect(table.rows).toEqual([["Widget"], ["Gadget"]]);
  });

  it("falls back to the first row for all-text tables", () => {
    const table = parseCsvText("a,b\nx,y\nz,w");
    expect(table.headers).toEqual(["a", "b"]);
    expect(table.rows).toEqual([
      ["x", "y"],
      ["z", "w"],
    ]);
  });
});

describe("columnStatistics coverage threshold", () => {
  it("does not call 1-of-3 numeric", () => {
    const stats = columnStatistics({
      headers: ["Mixed"],
      rows: [["1"], ["x"], ["y"]],
    });
    expect(stats[0]?.numeric).toBe(false);
    expect(stats[0]?.parsedCount).toBe(1);
    expect(stats[0]?.totalCount).toBe(3);
  });

  it("does not call 2-of-7 numeric", () => {
    const stats = columnStatistics({
      headers: ["Mixed"],
      rows: [["1"], ["2"], ["x"], ["x"], ["x"], ["x"], ["x"]],
    });
    expect(stats[0]?.numeric).toBe(false);
    expect(stats[0]?.parsedCount).toBe(2);
    expect(stats[0]?.totalCount).toBe(7);
  });

  it("calls 2-of-5 numeric and reports coverage", () => {
    const stats = columnStatistics({
      headers: ["Mixed"],
      rows: [["1"], ["2"], ["x"], ["x"], ["x"]],
    });
    expect(stats[0]?.numeric).toBe(true);
    expect(stats[0]?.parsedCount).toBe(2);
    expect(stats[0]?.totalCount).toBe(5);
    expect(stats[0]?.sum).toBe(3);
  });
});

describe("detectCsvDelimiter vote over the first lines", () => {
  it("lets semicolon data outvote a comma in the title line", () => {
    const text = [
      "Sales, Marketing and;ision report",
      "Widget;2;150",
      "Gadget;3;250",
      "Gizmo;1;75",
    ].join("\n");
    expect(detectCsvDelimiter(text)).toBe(";");
  });

  it("keeps a clean comma file on comma", () => {
    expect(detectCsvDelimiter("a,b,c\n1,2,3\n4,5,6")).toBe(",");
  });

  it("keeps a clean tab file on tab", () => {
    expect(detectCsvDelimiter("a\tb\tc\n1\t2\t3\n4\t5\t6")).toBe("\t");
  });
});

describe("parseCsvText CR-only line endings", () => {
  it("treats bare carriage returns as row breaks", () => {
    const table = parseCsvText("a,b\r1,2\r3,4");
    expect(table.headers).toEqual(["a", "b"]);
    expect(table.rows).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });
});

describe("columnStatistics", () => {
  it("sums numeric amount columns", () => {
    const table = parseCsvText(
      "product,sales,cost\nA,1000,400\nB,500,200",
    );
    const stats = columnStatistics(table);
    const sales = stats.find((s) => s.header === "sales");
    expect(sales?.sum).toBe(1500);
  });
});

describe("parseCsvNumber", () => {
  it("reads thousands separators and comma decimals", () => {
    expect(parseCsvNumber("1,234.50")).toBe(1234.5);
    expect(parseCsvNumber("1,234")).toBe(1234);
    expect(parseCsvNumber("1200,50")).toBe(1200.5);
    expect(parseCsvNumber("R 1 200")).toBe(1200);
  });

  it("reads space-grouped comma decimals", () => {
    expect(parseCsvNumber("1 234,56")).toBe(1234.56);
  });

  it("reads percent points keeping the value as-is", () => {
    expect(parseCsvNumber("12,5%")).toBe(12.5);
  });

  it("reads accounting parentheses as negative", () => {
    expect(parseCsvNumber("(1 234,56)")).toBe(-1234.56);
  });

  it("reads an R prefix with space-grouped comma decimals", () => {
    expect(parseCsvNumber("R 1 234,56")).toBe(1234.56);
  });

  it("reads a $ prefix with comma thousands and dot decimals", () => {
    expect(parseCsvNumber("$1,234.56")).toBe(1234.56);
  });

  it("returns null for degenerate number-like strings", () => {
    const nullCases = ["()", "%", "R", "-", "(123", "12,5%%", "9".repeat(400)];
    for (const value of nullCases) {
      expect(parseCsvNumber(value), value.slice(0, 20)).toBeNull();
    }
  });

  it("reads euro and pound prefixes in both decimal styles", () => {
    expect(parseCsvNumber("€1.234,56")).toBe(1234.56);
    expect(parseCsvNumber("£1,234.56")).toBe(1234.56);
  });

  it("reads an explicit leading plus and sign-before-currency forms", () => {
    expect(parseCsvNumber("+123")).toBe(123);
    expect(parseCsvNumber("+1.5")).toBe(1.5);
    expect(parseCsvNumber("-R123")).toBe(-123);
    expect(parseCsvNumber("+$5")).toBe(5);
    expect(parseCsvNumber("-€1.234,56")).toBe(-1234.56);
    expect(parseCsvNumber("R-123")).toBe(-123);
  });

  it("reads exponent forms including comma-decimal exponents", () => {
    expect(parseCsvNumber("1e5")).toBe(100000);
    expect(parseCsvNumber("1.5E-3")).toBeCloseTo(0.0015);
    expect(parseCsvNumber("1,5e3")).toBe(1500);
    expect(parseCsvNumber("2E2")).toBe(200);
  });

  it("reads trailing currency symbols and codes and prefix codes", () => {
    expect(parseCsvNumber("123€")).toBe(123);
    expect(parseCsvNumber("123 ZAR")).toBe(123);
    expect(parseCsvNumber("123 USD")).toBe(123);
    expect(parseCsvNumber("123 EUR")).toBe(123);
    expect(parseCsvNumber("ZAR 123")).toBe(123);
    expect(parseCsvNumber("USD1,234.56")).toBe(1234.56);
    expect(parseCsvNumber("EUR 1.234,56")).toBe(1234.56);
    expect(parseCsvNumber("zar 42")).toBe(42);
  });

  it("reads trailing-minus negatives without double negation", () => {
    expect(parseCsvNumber("123-")).toBe(-123);
    expect(parseCsvNumber("-(123)")).toBe(-123);
    expect(parseCsvNumber("(-123)")).toBe(-123);
    expect(parseCsvNumber("-(1 234,56)")).toBe(-1234.56);
  });

  it("reads an accounting-paren percent outside the parentheses once", () => {
    expect(parseCsvNumber("(123)%")).toBe(-123);
    expect(parseCsvNumber("(12,5)%")).toBe(-12.5);
    expect(parseCsvNumber("-(123)%")).toBe(-123);
    // Percent inside the parens keeps working, as before.
    expect(parseCsvNumber("(123%)")).toBe(-123);
  });

  it("keeps double-percent and unterminated-paren forms null", () => {
    expect(parseCsvNumber("(123)%%")).toBeNull();
    expect(parseCsvNumber("12,5%%")).toBeNull();
    expect(parseCsvNumber("(123")).toBeNull();
  });

  it("reads leading-dot and trailing-dot forms", () => {
    expect(parseCsvNumber(".5")).toBe(0.5);
    expect(parseCsvNumber("5.")).toBe(5);
    expect(parseCsvNumber("-.5")).toBe(-0.5);
    expect(parseCsvNumber(".")).toBeNull();
  });

  it("keeps degenerate strings null alongside the widened formats", () => {
    const nullCases = [
      "()",
      "%",
      "R",
      "-",
      "(123",
      "12,5%%",
      "9".repeat(400),
      "1e",
      "e5",
      "1e999",
      "ZAR",
      "123abc",
    ];
    for (const value of nullCases) {
      expect(parseCsvNumber(value), value.slice(0, 20)).toBeNull();
    }
    // One trailing percent is still stripped, as before.
    expect(parseCsvNumber("12,5%")).toBe(12.5);
    expect(parseCsvNumber("1 2 3")).toBe(123);
  });
});

describe("detectCsvDelimiter with leading blank lines", () => {
  it("skips leading blank lines", () => {
    expect(detectCsvDelimiter("\n\na;b")).toBe(";");
  });

  it("skips whitespace-only first lines", () => {
    expect(detectCsvDelimiter("   \n\na;b")).toBe(";");
    expect(detectCsvDelimiter("  \n  \na;b")).toBe(";");
  });
});

describe("buildSpreadsheetCharts with comma decimals", () => {
  it("chart totals match columnStatistics for a comma-decimal column", () => {
    const table = parseCsvText(
      "item;amount\nA;1 234,56\nB;2 000,00\nA;1 000,00",
    );
    const stats = columnStatistics(table);
    const amount = stats.find((s) => s.header === "amount");
    expect(amount?.sum).toBeCloseTo(4234.56);

    const charts = buildSpreadsheetCharts(table);
    const top = charts.find((c) => c.id === "top-categories");
    expect(top).toBeDefined();
    expect(top?.labels).toEqual(["A", "B"]);
    expect(top?.values[0]).toBeCloseTo(2234.56);
    const chartTotal = (top?.values ?? []).reduce((sum, v) => sum + v, 0);
    expect(chartTotal).toBeCloseTo(amount!.sum!);
  });
});

describe("buildSpreadsheetCharts column preference", () => {
  it("charts by the money column rather than the first numeric column", () => {
    const table = parseCsvText(
      [
        "Item,Qty,Amount,Status",
        "Widget,2,150,ok",
        "Gadget,3,250,ok",
        "Widget,1,50,bad",
        "Gadget,2,20,bad",
      ].join("\n"),
    );
    const charts = buildSpreadsheetCharts(table);
    const top = charts.find((c) => c.id === "top-categories");
    expect(top).toBeDefined();
    expect(top?.title).toContain("by Amount");
    expect(top?.valueFormat).toBe("currency");
    expect(top?.labels).toEqual(["Gadget", "Widget"]);
    expect(top?.values).toEqual([270, 200]);
  });

  it("uses number format when only a non-money numeric column exists", () => {
    const table = parseCsvText(
      [
        "Item,Qty,Status",
        "Widget,2,ok",
        "Gadget,3,ok",
        "Widget,1,bad",
        "Gadget,2,bad",
      ].join("\n"),
    );
    const charts = buildSpreadsheetCharts(table);
    const top = charts.find((c) => c.id === "top-categories");
    expect(top).toBeDefined();
    expect(top?.title).toContain("by Qty");
    expect(top?.valueFormat).toBe("number");
  });

  it("prefers a category column with at least three distinct values", () => {
    const table = parseCsvText(
      [
        "Item,Region,Amount",
        "Alpha,North,100",
        "Beta,South,200",
        "Gamma,North,300",
        "Delta,South,400",
        "Alpha,South,50",
        "Beta,North,60",
      ].join("\n"),
    );
    const charts = buildSpreadsheetCharts(table);
    const top = charts.find((c) => c.id === "top-categories");
    expect(top).toBeDefined();
    expect(top?.title).toContain("Top Item by Amount");
    expect(top?.labels).toEqual(["Delta", "Gamma", "Beta", "Alpha"]);
  });
});

describe("formatMoney", () => {
  it("formats ZAR", () => {
    expect(formatMoney(1234.5)).toContain("1");
  });
});
