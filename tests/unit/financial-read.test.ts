import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildFinancialRead, parsePeriodKey } from "@/lib/csv/financial-read";
import { formatMoney } from "@/lib/csv/parse-csv";

const fixture = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../fixtures/results-sample.csv"),
  "utf8",
);

describe("buildFinancialRead", () => {
  it("quotes the sample totals and tells a manager what to do", () => {
    const read = buildFinancialRead(fixture);
    const cost = 84210 + 90110 + 97330;
    const gross = 31840 + 29440 + 27120;
    const opex = 22150 + 24880 + 25640;
    const tax = 2460 + 1810 + 980;
    const net = 7230 + 2750 + 500;

    expect(read.rowCount).toBe(3);
    expect(read.missing).toEqual([]);
    expect(read.steps.length).toBeGreaterThanOrEqual(3);
    expect(read.steps.length).toBeLessThanOrEqual(5);
    expect(read.figures.find((figure) => figure.key === "costOfSales")?.total).toBe(cost);
    expect(read.figures.find((figure) => figure.key === "grossProfit")?.total).toBe(gross);
    expect(read.figures.find((figure) => figure.key === "operatingExpenses")?.total).toBe(opex);
    expect(read.figures.find((figure) => figure.key === "tax")?.total).toBe(tax);
    expect(read.figures.find((figure) => figure.key === "netProfit")?.total).toBe(net);

    const text = read.steps.join(" ");
    expect(text).toContain(formatMoney(gross));
    expect(text).toContain(formatMoney(opex));
    expect(text).toContain(formatMoney(7230));
    expect(text).toContain(formatMoney(500));
    expect(text.toLowerCase()).toContain("thin");
    expect(text.toLowerCase()).toContain("fell");
    expect(read.headline.toLowerCase()).toContain("net profit is down");
  });

  it("reads semicolon headers and still advises when tax is missing", () => {
    const read = buildFinancialRead(
      [
        "Period;COS;Gross Profit;Opex;Net Profit",
        "Q1;12000;8000;9000;1500",
        "Q2;15000;7000;11000;-500",
      ].join("\n"),
    );

    expect(read.delimiter).toBe(";");
    expect(read.missing).toEqual(["Tax"]);
    expect(read.figures.find((figure) => figure.key === "costOfSales")?.total).toBe(27000);
    expect(read.figures.find((figure) => figure.key === "operatingExpenses")?.total).toBe(20000);
    expect(read.steps.length).toBeGreaterThanOrEqual(3);
    expect(read.steps.length).toBeLessThanOrEqual(5);
    const text = read.steps.join(" ");
    expect(text).toContain(formatMoney(27000));
    expect(text.toLowerCase()).toContain("tax");
    expect(text).toContain(formatMoney(1500));
    expect(text).toContain(formatMoney(-500));
  });

  it("maps profit-before-tax and tax columns distinctly", () => {
    const read = buildFinancialRead(
      [
        "Month,Gross Profit,Profit before tax,Tax,Profit after tax",
        "Jan,10000,4000,1000,3000",
        "Feb,10000,5000,1250,3750",
      ].join("\n"),
    );
    const tax = read.figures.find((figure) => figure.key === "tax");
    const net = read.figures.find((figure) => figure.key === "netProfit");
    expect(tax?.header).toBe("Tax");
    expect(tax?.total).toBe(2250);
    expect(net?.header).toBe("Profit after tax");
    expect(net?.total).toBe(6750);
    const text = read.steps.join(" ");
    expect(text.toLowerCase()).toContain("profit before tax");
    expect(text).toContain(formatMoney(9000));
    expect(text).toContain(formatMoney(2250));
  });

  it("does not map Net Profit (before tax) as net profit", () => {
    const read = buildFinancialRead(
      [
        "Month,Gross Profit,Net Profit (before tax)",
        "Jan,10000,4000",
        "Feb,12000,5000",
      ].join("\n"),
    );
    const net = read.figures.find((figure) => figure.key === "netProfit");
    expect(net?.present).toBe(false);
    expect(net?.total).toBeNull();
    expect(read.missing).toContain("Net profit");
    expect(read.figures.find((figure) => figure.key === "grossProfit")?.total).toBe(22000);
  });

  it("does not map a percent gross profit header as money", () => {
    const read = buildFinancialRead(
      [
        "Month,Cost of Sales,Gross Profit (%)",
        "Jan,12000,20",
        "Feb,15000,22",
      ].join("\n"),
    );
    const gross = read.figures.find((figure) => figure.key === "grossProfit");
    expect(gross?.present).toBe(false);
    expect(read.missing).toContain("Gross profit");
    expect(read.figures.find((figure) => figure.key === "costOfSales")?.total).toBe(27000);
  });

  it("chooses Revenue over Deferred Revenue as sales", () => {
    const read = buildFinancialRead(
      [
        "Month,Deferred Revenue,Revenue,Cost of Sales,Gross Profit,Operating Expenses,Tax,Net Profit",
        "Jan,9000,10000,6000,4000,1000,500,2500",
        "Feb,9000,10000,6000,4000,1000,500,2500",
      ].join("\n"),
    );
    const text = read.steps.join(" ");
    expect(text).toContain('from "Revenue"');
    expect(text).toContain(formatMoney(20000));
    expect(text).not.toContain(formatMoney(18000));
  });

  it("does not choose Taxable Income as sales when Revenue exists", () => {
    const read = buildFinancialRead(
      [
        "Month,Taxable Income,Revenue,Cost of Sales,Gross Profit,Operating Expenses,Tax,Net Profit",
        "Jan,99999,10000,6000,4000,1000,500,2500",
        "Feb,99999,10000,6000,4000,1000,500,2500",
      ].join("\n"),
    );
    const text = read.steps.join(" ");
    expect(text).toContain('from "Revenue"');
    expect(text).toContain(formatMoney(20000));
    expect(text).not.toContain(formatMoney(199998));
    expect(read.figures.find((figure) => figure.key === "tax")?.header).toBe("Tax");
  });

  it("sorts descending period rows before claiming direction", () => {
    const read = buildFinancialRead(
      [
        "Month,Cost of Sales,Gross Profit,Operating Expenses,Tax,Net Profit",
        "Mar,97330,27120,25640,980,500",
        "Feb,90110,29440,24880,1810,2750",
        "Jan,84210,31840,22150,2460,7230",
      ].join("\n"),
    );
    expect(read.headline.toLowerCase()).toContain("net profit is down");
    const text = read.steps.join(" ");
    expect(text.toLowerCase()).toContain("fell");
    expect(text).toContain("(Jan)");
    expect(text).toContain("(Mar)");
    expect(text).toContain(formatMoney(7230));
    expect(text).toContain(formatMoney(500));
  });

  it("makes no up/down claim when period labels cannot be ordered", () => {
    const read = buildFinancialRead(
      [
        "Month,Cost of Sales,Gross Profit,Operating Expenses,Tax,Net Profit",
        "Period B,6000,4000,1000,500,2500",
        "Period A,6000,4000,1000,500,3000",
      ].join("\n"),
    );
    const text = read.steps.join(" ");
    expect(text).toContain("changed from");
    expect(text).not.toMatch(/\b(up|down|fell|rose|rising|falling)\b/i);
    expect(read.headline.toLowerCase()).not.toMatch(/net profit is (up|down)/);
  });

  it("makes no direction claim when the latest endpoint label is unparseable", () => {
    const read = buildFinancialRead(
      [
        "Month,Cost of Sales,Gross Profit,Operating Expenses,Tax,Net Profit",
        "Jan,6000,4000,1000,500,2500",
        "Feb,6000,4000,1000,500,2000",
        "Total,12000,8000,2000,1000,4500",
      ].join("\n"),
    );
    const text = read.steps.join(" ");
    expect(text).toContain("changed from");
    expect(text).toContain("(Total)");
    expect(text).not.toMatch(/\b(up|down|fell|rose|rising|falling)\b/i);
    expect(read.headline.toLowerCase()).not.toMatch(/net profit is (up|down)/);
  });

  it("keeps present-zero gross distinct from missing gross", () => {
    const read = buildFinancialRead(
      [
        "Month,Cost of Sales,Gross Profit,Operating Expenses,Tax,Net Profit",
        "Jan,10000,0,5000,0,-5000",
        "Feb,12000,0,6000,0,-6000",
      ].join("\n"),
    );
    const gross = read.figures.find((figure) => figure.key === "grossProfit");
    expect(gross?.present).toBe(true);
    expect(gross?.total).toBe(0);
    const text = read.steps.join(" ");
    expect(text.toLowerCase()).toContain("gross profit is zero");
    expect(text.toLowerCase()).not.toContain("gross profit is not available");
    expect(text.toLowerCase()).not.toContain("gross profit is missing");
  });

  it("notes a gross loss without a percent margin claim when gross is negative", () => {
    const read = buildFinancialRead(
      [
        "Month,Cost of Sales,Gross Profit,Operating Expenses,Tax,Net Profit",
        "Jan,15000,-1000,5000,0,-6000",
        "Feb,17000,-2000,6000,0,-8000",
      ].join("\n"),
    );
    const gross = read.figures.find((figure) => figure.key === "grossProfit");
    expect(gross?.total).toBe(-3000);
    const text = read.steps.join(" ");
    expect(text.toLowerCase()).toContain("gross loss");
    expect(text).not.toMatch(/-?[\d.,]+\s*%\s*gross margin/i);
    expect(text.toLowerCase()).not.toContain("higher than gross profit of");
    expect(text.toLowerCase()).not.toContain("margin is thin");
  });

  it("accepts comma decimals in a semicolon file", () => {
    const read = buildFinancialRead(
      "Month;Cost of Sales;Gross Profit\nJan;1200,50;800,25\nFeb;1100,00;900,75\n",
    );
    expect(read.figures.find((figure) => figure.key === "costOfSales")?.total).toBeCloseTo(2300.5);
    expect(read.figures.find((figure) => figure.key === "grossProfit")?.total).toBeCloseTo(1701);
    expect(read.missing).toContain("Tax");
    expect(read.missing).toContain("Net profit");
  });
});

describe("parsePeriodKey", () => {
  it("orders ISO months and dates", () => {
    expect(parsePeriodKey("2026-01")!).toBeLessThan(parsePeriodKey("2026-02")!);
    expect(parsePeriodKey("2026-01-02")!).toBeLessThan(parsePeriodKey("2026-01-15")!);
  });

  it("orders month names case-insensitively", () => {
    expect(parsePeriodKey("Jan 2026")).toBe(parsePeriodKey("2026-01"));
    expect(parsePeriodKey("january 2026")).toBe(parsePeriodKey("2026-01"));
    expect(parsePeriodKey("DEC 2025")!).toBeLessThan(parsePeriodKey("Jan 2026")!);
    expect(parsePeriodKey("Sept 2026")).toBe(parsePeriodKey("2026-09"));
  });

  it("orders quarter forms", () => {
    expect(parsePeriodKey("Q1 2026")!).toBeLessThan(parsePeriodKey("Q2 2026")!);
    expect(parsePeriodKey("Q2'26")).toBe(parsePeriodKey("2026-04"));
    expect(parsePeriodKey("q4 2025")!).toBeLessThan(parsePeriodKey("Q1 2026")!);
  });

  it("orders plain years and rejects unparseable labels", () => {
    expect(parsePeriodKey("2025")!).toBeLessThan(parsePeriodKey("2026")!);
    expect(parsePeriodKey("Period A")).toBeNull();
    expect(parsePeriodKey("Jan")!).toBeLessThan(parsePeriodKey("Mar")!);
    expect(parsePeriodKey("2026-13")).toBeNull();
    expect(parsePeriodKey("")).toBeNull();
  });
});
