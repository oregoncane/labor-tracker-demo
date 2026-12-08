import { describe, expect, it } from "vitest";
import { dailyCap, dailyRuleFor, multiplierAt, normalizeState, otStartsAt, ruleNote, stateRule, weekPay, wouldCauseOvertime } from "./overtime";

const week = (hours: number[], start = "2026-12-07") =>
  hours.map((h, i) => ({ date: new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), hours: h }));

describe("stateRule", () => {
  it("defaults to the federal weekly rule", () => {
    expect(stateRule("").otAfter).toBeNull();
    expect(stateRule("WA").otAfter).toBeNull();
    expect(stateRule("wa").note).toMatch(/40/);
  });
  it("knows the daily states", () => {
    expect(stateRule("CA")).toMatchObject({ otAfter: 8, dtAfter: 12, seventhDay: true });
    expect(stateRule("AK")).toMatchObject({ otAfter: 8, dtAfter: null });
    expect(stateRule("CO")).toMatchObject({ otAfter: 12 });
    expect(stateRule("NV")).toMatchObject({ otAfter: 8, underMinWageMultiple: 1.5 });
  });
  it("normalizes names and codes", () => {
    expect(normalizeState("california")).toBe("CA");
    expect(normalizeState(" nv ")).toBe("NV");
    expect(normalizeState("Narnia")).toBe("");
  });
});

describe("weekPay", () => {
  it("federal: only hours past 40 are overtime", () => {
    const p = weekPay(week([10, 10, 10, 10, 5]), 20, { state: "WA" });
    expect(p).toMatchObject({ regular: 40, overtime: 5, double: 0 });
    expect(p.premium).toBe(50);
    expect(p.cost).toBe(45 * 20 + 50);
  });
  it("California: daily 8 and 12, no double counting with weekly", () => {
    // 5 x 10h = 50h: 2h daily OT each day (10h OT), regular 40 -> no extra weekly OT.
    const p = weekPay(week([10, 10, 10, 10, 10]), 20, { state: "CA" });
    expect(p).toMatchObject({ regular: 40, overtime: 10, double: 0 });
    const long = weekPay(week([13]), 20, { state: "CA" });
    expect(long).toMatchObject({ regular: 8, overtime: 4, double: 1 });
    expect(long.premium).toBe(4 * 10 + 1 * 20);
  });
  it("California: weekly OT still applies on top of daily when regular hours pass 40", () => {
    const p = weekPay(week([8, 8, 8, 8, 8, 6]), 20, { state: "CA" });
    expect(p).toMatchObject({ regular: 40, overtime: 6 });
  });
  it("California 7th consecutive day: 1.5x first 8, 2x after", () => {
    const p = weekPay(week([4, 4, 4, 4, 4, 4, 10]), 20, { state: "CA" });
    const seventh = p.days[6];
    expect(seventh).toMatchObject({ seventhDay: true, regular: 0, overtime: 8, double: 2 });
    // The same week in Washington: 34h, no overtime.
    expect(weekPay(week([4, 4, 4, 4, 4, 4, 10]), 20, { state: "WA" }).overtime).toBe(0);
  });
  it("Alaska daily 8, Colorado daily 12", () => {
    expect(weekPay(week([9]), 20, { state: "AK" }).overtime).toBe(1);
    expect(weekPay(week([11]), 20, { state: "CO" }).overtime).toBe(0);
    expect(weekPay(week([13]), 20, { state: "CO" }).overtime).toBe(1);
  });
  it("Nevada: daily rule only under 1.5x the minimum wage", () => {
    expect(weekPay(week([10]), 15, { state: "NV", minWage: 12 }).overtime).toBe(2);
    expect(weekPay(week([10]), 18, { state: "NV", minWage: 12 }).overtime).toBe(0);
    expect(dailyRuleFor({ state: "NV", minWage: 14 }, 18).otAfter).toBe(8);
    expect(ruleNote({ state: "NV", minWage: 12 })).toMatch(/\$18\.00/);
  });
  it("exempt people are straight time", () => {
    expect(weekPay(week([12, 12, 12, 12]), 30, { state: "CA" }, { exempt: true })).toMatchObject({ overtime: 0, double: 0, premium: 0 });
  });
  it("prior hours count toward the 40", () => {
    expect(weekPay(week([8]), 20, { state: "TX" }, { priorRegularHours: 36 }).overtime).toBe(4);
  });
});

describe("helpers", () => {
  it("wouldCauseOvertime", () => {
    const have = week([8, 8, 8, 8]);
    expect(wouldCauseOvertime(have, { date: "2026-12-11", hours: 8 }, 20, { state: "WA" })).toBe(false);
    expect(wouldCauseOvertime(have, { date: "2026-12-11", hours: 9 }, 20, { state: "WA" })).toBe(true);
    expect(wouldCauseOvertime([], { date: "2026-12-11", hours: 9 }, 20, { state: "CA" })).toBe(true);
    expect(wouldCauseOvertime([], { date: "2026-12-11", hours: 9 }, 20, { state: "WA" })).toBe(false);
  });
  it("dailyCap", () => {
    expect(dailyCap({ state: "CA" }, 20)).toBe(8);
    expect(dailyCap({ state: "OR" }, 20)).toBe(Infinity);
  });
  it("otStartsAt for live views", () => {
    expect(otStartsAt({ state: "WA" }, 20, { weekRegularBefore: 36 })).toMatchObject({ otAt: 4, reason: "weekly" });
    expect(otStartsAt({ state: "CA" }, 20, { weekRegularBefore: 10 })).toMatchObject({ otAt: 8, dtAt: 12, reason: "daily" });
    expect(otStartsAt({ state: "CA" }, 20, { consecutiveDaysBefore: 6 })).toMatchObject({ otAt: 0, dtAt: 8, reason: "seventh" });
    expect(otStartsAt({ state: "WA" }, 20, {}).otAt).toBe(40);
    expect(multiplierAt(9, { otAt: 8, dtAt: 12 })).toBe(1.5);
    expect(multiplierAt(12, { otAt: 8, dtAt: 12 })).toBe(2);
    expect(multiplierAt(3, { otAt: 8, dtAt: 12 })).toBe(1);
  });
});
