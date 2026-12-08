import { describe, expect, it } from "vitest";
import { DEFAULT_HOURS, describeDay, isOpenAt, maskShares, openFraction, openHours, sanitizeHours, serviceOn, serviceSpan } from "./hours-of-service";

const split = { closed: false, windows: [{ open: 11 * 60, close: 14 * 60 + 30 }, { open: 17 * 60, close: 22 * 60 }] };

describe("hours of service", () => {
  it("defaults to 11am-10pm daily", () => {
    expect(DEFAULT_HOURS).toHaveLength(7);
    expect(serviceSpan(DEFAULT_HOURS[0])).toEqual({ open: 11, close: 22 });
  });
  it("sanitizes: bad input falls back, overlaps merge, after-midnight closes", () => {
    expect(sanitizeHours("nope")).toEqual(DEFAULT_HOURS);
    const h = sanitizeHours([
      { closed: true, windows: [] },
      { closed: false, windows: [{ open: 600, close: 900 }, { open: 840, close: 1320 }] },
      { closed: false, windows: [{ open: 1020, close: 60 }] },
      ...Array.from({ length: 4 }, () => ({ closed: false, windows: [{ open: 660, close: 1320 }] })),
    ]);
    expect(h[0].closed).toBe(true);
    expect(h[1].windows).toEqual([{ open: 600, close: 1320 }]);
    expect(h[2].windows[0]).toEqual({ open: 1020, close: 1500 });
  });
  it("split service: gap hours are closed", () => {
    expect(openFraction(split, 14)).toBe(0.5);
    expect(openFraction(split, 15)).toBe(0);
    expect(isOpenAt(split, 16 * 60)).toBe(false);
    expect(openHours(split)).toEqual([11, 12, 13, 14, 17, 18, 19, 20, 21]);
    expect(describeDay(split)).toBe("11am–2:30pm, 5pm–10pm");
  });
  it("serviceOn picks the weekday (Sunday = 0)", () => {
    const h = sanitizeHours(DEFAULT_HOURS.map((d, i) => (i === 1 ? { closed: true, windows: d.windows } : d)));
    expect(serviceOn(h, "2026-12-07").closed).toBe(true); // a Monday
    expect(serviceOn(h, "2026-12-08").closed).toBe(false);
  });
  it("maskShares clips the curve to open hours and fills new hours from the fallback", () => {
    const shares = { 11: 0.1, 12: 0.2, 15: 0.1, 18: 0.4, 19: 0.2 };
    const m = maskShares(shares, split, { 11: 1, 12: 1, 13: 1, 14: 1, 17: 1, 18: 1, 19: 1, 20: 1, 21: 1 });
    expect(m[15]).toBeUndefined();
    expect(m[13]).toBeGreaterThan(0);
    expect(Object.values(m).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(maskShares(shares, { closed: true, windows: [] })).toEqual({});
  });
});
