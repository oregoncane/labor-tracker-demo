import { describe, expect, it } from "vitest";
import { adjustedTotals, applyOverrides, clearOverride, reshapeShares, sanitizeOverrides, setOverride, splitByDaypart } from "./sales-overrides";

const base = [
  { date: "2026-12-24", am: 1000, pm: 3000 },
  { date: "2026-12-25", am: 0, pm: 0, closed: true },
];

describe("sales overrides", () => {
  it("splits a day by daypart at 4pm", () => {
    expect(splitByDaypart({ 12: 0.25, 13: 0.25, 18: 0.5 }, 4000)).toEqual({ am: 2000, pm: 2000 });
    expect(splitByDaypart({ 0: 0.5, 23: 0.5 }, 100)).toEqual({ am: 0, pm: 100 });
  });
  it("applies part then day overrides, with labels", () => {
    const out = applyOverrides(base, [
      { date: "2026-12-24", part: "PM", mode: "pct", value: 20, label: "Holiday" },
      { date: "2026-12-24", part: "AM", mode: "amount", value: 2500, label: "Private party" },
    ]);
    expect(out[0]).toMatchObject({ am: 2500, pm: 3600, total: 6100, adjusted: { day: false, AM: true, PM: true } });
    expect(out[0].labels).toEqual(["Holiday", "Private party"]);
    const day = applyOverrides(base, [{ date: "2026-12-24", part: "day", mode: "amount", value: 8000, label: "Banquet/event" }]);
    expect(day[0]).toMatchObject({ am: 2000, pm: 6000, total: 8000 });
    const pct = applyOverrides(base, [{ date: "2026-12-24", part: "day", mode: "pct", value: -50 }]);
    expect(pct[0].total).toBe(2000);
    const closed = applyOverrides(base, [{ date: "2026-12-25", part: "day", mode: "amount", value: 5000 }]);
    expect(closed[1]).toMatchObject({ am: 0, pm: 5000 });
    expect(adjustedTotals(out)).toMatchObject({ base: 4000, total: 6100, adjustedCells: 2 });
  });
  it("set / clear / sanitize", () => {
    let l = setOverride([], { date: "2026-12-24", part: "AM", mode: "pct", value: 10 });
    l = setOverride(l, { date: "2026-12-24", part: "AM", mode: "pct", value: 30 });
    expect(l).toHaveLength(1);
    expect(clearOverride(l, "2026-12-24", "AM")).toEqual([]);
    expect(sanitizeOverrides([{ date: "bad", part: "AM", mode: "pct", value: 1 }, { date: "2026-12-24", part: "x", mode: "amount", value: 5, label: " Holiday " }, { date: "2026-12-24", part: "PM", mode: "amount", value: -1 }])).toEqual([
      { date: "2026-12-24", part: "day", mode: "amount", value: 5, label: "Holiday" },
    ]);
  });
  it("reshapes the hourly curve so each part carries its amount", () => {
    const sh = reshapeShares({ 12: 0.2, 13: 0.2, 18: 0.3, 19: 0.3 }, 3000, 1000);
    expect(sh[12] + sh[13]).toBeCloseTo(0.75, 6);
    expect(sh[18] + sh[19]).toBeCloseTo(0.25, 6);
  });
});
