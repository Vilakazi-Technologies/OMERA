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

describe("formatMoney", () => {
  it("formats ZAR", () => {
    expect(formatMoney(1234.5)).toContain("1");
  });
});
