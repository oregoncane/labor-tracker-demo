import { describe, expect, it } from "vitest";
import type { Forecast } from "./forecast";
import { applyHoursToForecast } from "./forecast-hours";
import { DEFAULT_HOURS } from "./hours-of-service";

const f: Forecast = {
  date: "2026-12-08", // Tuesday
  weekday: 2,
  closed: false,
  value: 10000,
  low: 9000,
  high: 11000,
  confidence: "high",
  covers: 250,
  avgCheck: 40,
  hourly: [
    { hour: 12, sales: 2000, share: 0.2 },
    { hour: 13, sales: 1000, share: 0.1 },
    { hour: 18, sales: 4000, share: 0.4 },
    { hour: 19, sales: 3000, share: 0.3 },
  ],
  dayparts: [{ name: "Lunch", sales: 3000, share: 0.3 }, { name: "Afternoon", sales: 0, share: 0 }, { name: "Dinner", sales: 7000, share: 0.7 }],
  curveSource: "history",
  factors: { baseline: null, seasonality: null, yoy: null, holiday: null } as unknown as Forecast["factors"],
  notes: [],
};

describe("applyHoursToForecast", () => {
  it("leaves the forecast alone with default hours", () => {
    expect(applyHoursToForecast(f, DEFAULT_HOURS)).toBe(f);
    expect(applyHoursToForecast(f, null)).toBe(f);
  });
  it("closed day forecasts nothing", () => {
    const h = DEFAULT_HOURS.map((d, i) => (i === 2 ? { ...d, closed: true } : d));
    expect(applyHoursToForecast(f, h)).toMatchObject({ closed: true, value: 0, hourly: [] });
  });
  it("dinner-only drops the lunch sales", () => {
    const h = DEFAULT_HOURS.map((d, i) => (i === 2 ? { closed: false, windows: [{ open: 17 * 60, close: 22 * 60 }] } : d));
    const out = applyHoursToForecast(f, h);
    expect(out.value).toBe(7000);
    expect(out.hourly.every((x) => x.hour >= 17)).toBe(true);
    expect(out.dayparts.find((p) => p.name === "Dinner")!.sales).toBeCloseTo(7000, 0);
  });
});
