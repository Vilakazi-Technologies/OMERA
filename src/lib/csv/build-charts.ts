import type { CsvTable } from "@/lib/csv/parse-csv";
import { columnStatistics, parseCsvNumber } from "@/lib/csv/parse-csv";
import type { CsvChartSeries } from "@/lib/csv/analysis-types";

const MONEY_HEADER = /\b(amount|revenue|sales|total|price|profit|cost|income|turnover)\b/i;

function isMoneyHeader(header: string): boolean {
  return MONEY_HEADER.test(header);
}

function categoryColumn(table: CsvTable): number {
  const stats = columnStatistics(table);
  // Prefer a column with at least three distinct values; a two-value
  // column (e.g. a status flag) is only a fallback when nothing better
  // exists. Within a tier, the fewest distinct values wins (as before).
  let best = -1;
  let bestScore = Infinity;
  let fallback = -1;
  let fallbackScore = Infinity;
  for (let col = 0; col < table.headers.length; col += 1) {
    if (stats[col]?.numeric) continue;
    const values = table.rows
      .map((row) => row[col]?.trim() ?? "")
      .filter(Boolean);
    const unique = new Set(values).size;
    if (unique >= 2 && unique <= 24 && values.length > unique) {
      if (unique >= 3) {
        if (unique < bestScore) {
          bestScore = unique;
          best = col;
        }
      } else if (unique < fallbackScore) {
        fallbackScore = unique;
        fallback = col;
      }
    }
  }
  return best >= 0 ? best : fallback;
}

function valueColumn(table: CsvTable): number {
  const stats = columnStatistics(table);
  // Prefer a money-ish header among the numeric columns; a quantity
  // column sitting first must not become the chart's value axis.
  const moneyIndex = stats.findIndex(
    (s) => s.numeric && (s.sum ?? 0) !== 0 && isMoneyHeader(s.header),
  );
  if (moneyIndex >= 0) return moneyIndex;
  return stats.findIndex((s) => s.numeric && (s.sum ?? 0) !== 0);
}

export function buildSpreadsheetCharts(table: CsvTable): CsvChartSeries[] {
  const charts: CsvChartSeries[] = [];
  const catCol = categoryColumn(table);
  const valCol = valueColumn(table);
  if (catCol >= 0 && valCol >= 0 && catCol !== valCol) {
    const totals = new Map<string, number>();
    for (const row of table.rows) {
      const label = row[catCol]?.trim() || "Other";
      const n = parseCsvNumber(row[valCol] ?? "");
      if (n === null) continue;
      totals.set(label, (totals.get(label) ?? 0) + n);
    }
    const ranked = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    if (ranked.length > 0) {
      charts.push({
        id: "top-categories",
        title: `Top ${table.headers[catCol]} by ${table.headers[valCol]}`,
        labels: ranked.map(([label]) => label),
        values: ranked.map(([, value]) => value),
        valueFormat: isMoneyHeader(table.headers[valCol])
          ? "currency"
          : "number",
      });
    }
  }

  const stats = columnStatistics(table).filter((s) => s.numeric && s.sum !== null);
  if (stats.length > 0 && charts.length === 0) {
    const shown = stats.slice(0, 8);
    charts.push({
      id: "column-totals",
      title: "Numeric column totals",
      labels: shown.map((s) => s.header),
      values: shown.map((s) => s.sum ?? 0),
      valueFormat: shown.every((s) => isMoneyHeader(s.header))
        ? "currency"
        : "number",
    });
  }

  return charts;
}
