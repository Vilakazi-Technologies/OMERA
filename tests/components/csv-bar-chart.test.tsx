// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { CsvBarChart } from "@/components/csv-bar-chart";

afterEach(() => {
  cleanup();
});

describe("CsvBarChart negative values", () => {
  it("scales widths by absolute value and marks negative bars distinctly", () => {
    const { container } = render(
      <CsvBarChart
        chart={{
          id: "losses",
          title: "Profit by month",
          labels: ["Jan", "Feb", "Mar"],
          values: [100, -50, 25],
          valueFormat: "currency",
        }}
      />,
    );
    const bars = container.querySelectorAll("li > div:last-child > div");
    expect(bars).toHaveLength(3);
    // |value| / |max| * 100: 100%, 50%, 25% — a negative value must not
    // collapse to the old minimum-width positive bar.
    expect((bars[0] as HTMLElement).style.width).toBe("100%");
    expect((bars[1] as HTMLElement).style.width).toBe("50%");
    expect((bars[2] as HTMLElement).style.width).toBe("25%");
    expect(bars[0]?.className).not.toContain("rose");
    expect(bars[1]?.className).toContain("rose");
    expect(bars[2]?.className).not.toContain("rose");
  });
});
