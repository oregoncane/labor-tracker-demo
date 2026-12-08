import { describe, expect, it } from "vitest";
import {
  addDays,
  backtest,
  baselineFor,
  bookedCoversAt,
  buildDailyActuals,
  daysBetween,
  daypartOf,
  easterSunday,
  forecastDay,
  forecastRange,
  holdoutBacktest,
  holidayDate,
  holidayOn,
  holidayRatio,
  hourlyShares,
  isNormalDay,
  prepareContext,
  reservationPace,
  seasonalityFactor,
  splitHourly,
  weekdayOf,
  yoyFactor,
  type CalendarEvent,
  type DailyActual,
  type ReservationLike,
} from "./forecast";
import { generateSampleData, mulberry32 } from "./forecast-sample";

/** Build history from a function of the date. Returning null/undefined omits the day. */
function history(from: string, to: string, fn: (date: string) => number | null | undefined, extra?: (date: string) => Partial<DailyActual>): DailyActual[] {
  const out: DailyActual[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const v = fn(d);
    if (v === null || v === undefined) continue;
    out.push({ date: d, netSales: v, covers: null, checks: null, hourly: null, ...(extra?.(d) ?? {}) });
  }
  return out;
}
const ctxOf = (h: DailyActual[], reservations: ReservationLike[] = [], events: CalendarEvent[] = []) => prepareContext({ history: h, reservations, events });

// Wednesday 2026-12-02 is the "now" in most tests.
const NOW = "2026-12-02";
const WEEKDAY_SALES = [9000, 6000, 7000, 8000, 9500, 14000, 16000]; // Sun..Sat, no holidays handled
const byWeekday = (d: string) => WEEKDAY_SALES[weekdayOf(d)];

describe("date helpers", () => {
  it("computes weekdays, offsets and leap years", () => {
    expect(weekdayOf("2026-12-02")).toBe(3); // Wednesday
    expect(weekdayOf("2026-11-26")).toBe(4); // Thursday
    expect(weekdayOf("2000-01-01")).toBe(6);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(daysBetween("2026-01-01", "2027-01-01")).toBe(365);
    expect(daysBetween("2026-12-02", "2026-11-25")).toBe(-7);
  });
});

describe("holidays are matched by holiday, not by date", () => {
  it("floats Thanksgiving to the 4th Thursday of November", () => {
    expect(holidayDate("thanksgiving", 2024)).toBe("2024-11-28");
    expect(holidayDate("thanksgiving", 2025)).toBe("2025-11-27");
    expect(holidayDate("thanksgiving", 2026)).toBe("2026-11-26");
    expect(holidayDate("thanksgiving", 2027)).toBe("2027-11-25");
    expect(holidayDate("black_friday", 2026)).toBe("2026-11-27");
    expect(holidayDate("thanksgiving_eve", 2026)).toBe("2026-11-25");
  });
  it("computes Easter (Western) correctly", () => {
    expect(easterSunday(2024)).toBe("2024-03-31");
    expect(easterSunday(2025)).toBe("2025-04-20");
    expect(easterSunday(2026)).toBe("2026-04-05");
    expect(easterSunday(2027)).toBe("2027-03-28");
    expect(holidayDate("good_friday", 2026)).toBe("2026-04-03");
  });
  it("handles Mother's Day, Father's Day, Memorial, Labor and MLK", () => {
    expect(holidayDate("mothers_day", 2026)).toBe("2026-05-10");
    expect(holidayDate("mothers_day", 2025)).toBe("2025-05-11");
    expect(holidayDate("fathers_day", 2026)).toBe("2026-06-21");
    expect(holidayDate("memorial_day", 2026)).toBe("2026-05-25");
    expect(holidayDate("memorial_day", 2027)).toBe("2027-05-31");
    expect(holidayDate("labor_day", 2026)).toBe("2026-09-07");
    expect(holidayDate("mlk_day", 2026)).toBe("2026-01-19");
    expect(holidayDate("nope", 2026)).toBeNull();
  });
  it("identifies a date's holiday and returns null for ordinary days", () => {
    expect(holidayOn("2026-11-26")).toEqual({ id: "thanksgiving", name: "Thanksgiving" });
    expect(holidayOn("2025-11-27")?.id).toBe("thanksgiving");
    expect(holidayOn("2025-11-26")?.id).toBe("thanksgiving_eve");
    expect(holidayOn("2026-12-25")?.id).toBe("christmas");
    expect(holidayOn("2026-12-02")).toBeNull();
    expect(holidayOn("2026-07-04")?.id).toBe("independence_day");
  });
});

describe("buildDailyActuals", () => {
  it("uses the whole-day row when present, with hourly detail alongside", () => {
    const r = buildDailyActuals([
      { date: "2026-01-02", hour: -1, daypart: "", netSales: 1000, covers: 30, checks: 12 },
      { date: "2026-01-02", hour: 18, daypart: "", netSales: 600, covers: null, checks: null },
      { date: "2026-01-02", hour: 19, daypart: "", netSales: 400, covers: null, checks: null },
    ]);
    expect(r).toEqual([{ date: "2026-01-02", netSales: 1000, covers: 30, checks: 12, hourly: { 18: 600, 19: 400 } }]);
  });
  it("sums hourly-only days", () => {
    const r = buildDailyActuals([
      { date: "2026-01-02", hour: 18, daypart: "", netSales: 600, covers: 20, checks: 9 },
      { date: "2026-01-02", hour: 19, daypart: "", netSales: 400, covers: 10, checks: 6 },
    ]);
    expect(r[0]).toMatchObject({ netSales: 1000, covers: 30, checks: 15, hourly: { 18: 600, 19: 400 } });
  });
  it("sums daypart rows and keeps covers null when absent; output is date sorted", () => {
    const r = buildDailyActuals([
      { date: "2026-01-03", hour: -1, daypart: "Dinner", netSales: 700, covers: null, checks: null },
      { date: "2026-01-02", hour: -1, daypart: "Lunch", netSales: 300, covers: null, checks: null },
      { date: "2026-01-02", hour: -1, daypart: "Dinner", netSales: 700, covers: null, checks: null },
    ]);
    expect(r.map((x) => [x.date, x.netSales, x.covers, x.hourly])).toEqual([["2026-01-02", 1000, null, null], ["2026-01-03", 700, null, null]]);
  });
});

describe("normal days", () => {
  it("excludes holidays, closed days, impact events and missing days", () => {
    const h = history("2026-11-20", "2026-11-30", () => 1000).map((d) => (d.date === "2026-11-22" ? { ...d, netSales: 0 } : d));
    const ctx = ctxOf(h, [], [{ date: "2026-11-24", name: "Big game", impactPct: 0.2 }, { date: "2026-11-25", name: "Note only" }]);
    expect(isNormalDay(ctx, "2026-11-21")).toBe(true);
    expect(isNormalDay(ctx, "2026-11-22")).toBe(false); // closed
    expect(isNormalDay(ctx, "2026-11-24")).toBe(false); // adjusted event
    expect(isNormalDay(ctx, "2026-11-25")).toBe(false); // Thanksgiving eve
    expect(isNormalDay(ctx, "2026-11-26")).toBe(false); // Thanksgiving
    expect(isNormalDay(ctx, "2026-11-28")).toBe(true);
    expect(isNormalDay(ctx, "2026-10-01")).toBe(false); // no data
  });
  it("keeps informational events (no impact) in the baseline", () => {
    const ctx = ctxOf(history("2026-11-01", "2026-11-10", () => 1000), [], [{ date: "2026-11-03", name: "Note", kind: "event" }]);
    expect(isNormalDay(ctx, "2026-11-03")).toBe(true);
  });
});

describe("baseline: same weekday, recent weeks weighted", () => {
  it("weights recent weeks more", () => {
    // Wednesdays: 1000 (oldest) ... recent ones larger.
    const wed = ["2026-10-07", "2026-10-14", "2026-10-21", "2026-10-28", "2026-11-04", "2026-11-11", "2026-11-18", "2026-11-25"];
    const vals = [1000, 1000, 1000, 1000, 1000, 1000, 1000, 2000];
    const ctx = ctxOf(history("2026-10-01", "2026-11-30", (d) => (wed.includes(d) ? vals[wed.indexOf(d)] : 500)));
    // 2026-11-25 is Thanksgiving eve (holiday): excluded, so the newest normal Wed is 11-18.
    const b = baselineFor(ctx, NOW, "2026-12-01")!;
    expect(b.samples[0].date).toBe("2026-11-18");
    expect(b.samples.every((s) => s.date !== "2026-11-25")).toBe(true);
    expect(b.value).toBeCloseTo(1000, 6);
    const ctx2 = ctxOf(history("2026-10-01", "2026-11-30", (d) => (weekdayOf(d) === 3 ? (d >= "2026-11-10" ? 2000 : 1000) : 500)));
    const b2 = baselineFor(ctx2, NOW, "2026-12-01", 4)!;
    expect(b2.value).toBeGreaterThan(1500); // recent 2000s dominate 4 samples
  });

  it("uses exponential decay weights", () => {
    const ctx = ctxOf(history("2026-09-01", "2026-12-01", (d) => (weekdayOf(d) === 3 ? (d === "2026-11-18" ? 2000 : 1000) : 100)));
    const b = baselineFor(ctx, NOW, "2026-12-01", 8, 0.5)!;
    // First sample (11-18; 11-25 is a holiday eve) has weight 1; the rest decay 0.5^i.
    expect(b.samples[0]).toMatchObject({ date: "2026-11-18", weight: 1 });
    expect(b.samples[1].weight).toBe(0.5);
    const wsum = b.samples.reduce((s, x) => s + x.weight, 0);
    expect(b.value).toBeCloseTo(b.samples.reduce((s, x) => s + x.sales * x.weight, 0) / wsum, 9);
    expect(b.value).toBeGreaterThan(1400);
  });

  it("only uses days known at the time (skips same-weekday dates after lastKnown)", () => {
    const ctx = ctxOf(history("2026-09-01", "2026-12-20", (d) => (weekdayOf(d) === 3 ? (d > "2026-12-01" ? 99999 : 1000) : 100)));
    const b = baselineFor(ctx, "2026-12-16", "2026-12-01")!;
    expect(b.samples.every((s) => s.date <= "2026-12-01")).toBe(true);
    expect(b.value).toBeCloseTo(1000, 6);
  });

  it("returns null with no same-weekday data, and a zero baseline when the weekday is always closed", () => {
    expect(baselineFor(ctxOf(history("2026-11-01", "2026-11-03", () => 100)), "2026-12-10", "2026-12-01")).toBeNull();
    const closedMon = ctxOf(history("2026-09-01", "2026-12-01", (d) => (weekdayOf(d) === 1 ? 0 : 500)));
    const b = baselineFor(closedMon, "2026-12-07", "2026-12-01")!;
    expect(b.value).toBe(0);
    expect(b.closedShare).toBe(1);
  });

  it("measures dispersion", () => {
    const ctx = ctxOf(history("2026-09-01", "2026-12-01", (d) => (weekdayOf(d) === 3 ? (daysBetween("2026-09-01", d) % 14 === 1 ? 800 : 1200) : 0.01)));
    expect(baselineFor(ctx, NOW, "2026-12-01")!.cv).toBeGreaterThan(0.1);
    const flat = ctxOf(history("2026-09-01", "2026-12-01", () => 1000));
    expect(baselineFor(flat, NOW, "2026-12-01")!.cv).toBeCloseTo(0, 9);
  });
});

describe("year-over-year trend", () => {
  it("measures growth against the same weekday-aligned window last year", () => {
    const ctx = ctxOf(history("2025-01-01", "2026-12-01", (d) => (d >= "2026-01-01" ? byWeekday(d) * 1.1 : byWeekday(d))));
    const y = yoyFactor(ctx, "2026-12-01")!;
    expect(y.factor).toBeCloseTo(1.1, 2);
    expect(y.days).toBeGreaterThan(20);
  });
  it("is null without a prior year, or with too little overlap", () => {
    expect(yoyFactor(ctxOf(history("2026-06-01", "2026-12-01", () => 1000)), "2026-12-01")).toBeNull();
    expect(yoyFactor(ctxOf(history("2025-11-25", "2025-11-30", () => 1000).concat(history("2026-11-25", "2026-12-01", () => 1100))), "2026-12-01")).toBeNull();
  });
  it("ignores holidays inside the window", () => {
    const h = history("2025-01-01", "2026-12-01", (d) => byWeekday(d) * (d >= "2026-01-01" ? 1.05 : 1));
    const ctx = ctxOf(h.map((x) => (x.date === "2026-11-26" ? { ...x, netSales: 1 } : x))); // junk on Thanksgiving
    expect(yoyFactor(ctx, "2026-12-01")!.factor).toBeCloseTo(1.05, 2);
  });
});

describe("seasonality by week of year", () => {
  // Each year December runs 20% above November.
  const seasonal = (d: string) => byWeekday(d) * (d.slice(5, 7) === "12" || d.slice(5, 10) >= "12-01" ? 1.2 : 1);
  it("lifts a December forecast made from November data", () => {
    const ctx = ctxOf(history("2023-06-01", "2026-11-30", seasonal));
    const s = seasonalityFactor(ctx, "2026-12-16", "2026-11-30")!;
    expect(s.years).toBe(3);
    expect(s.factor).toBeGreaterThan(1.05);
    expect(s.factor).toBeLessThan(1.2); // shrunk toward 1
  });
  it("is neutral in a flat world", () => {
    const ctx = ctxOf(history("2023-06-01", "2026-11-30", byWeekday));
    expect(seasonalityFactor(ctx, "2026-12-16", "2026-11-30")!.factor).toBeCloseTo(1, 2);
  });
  it("is null with under a year of history", () => {
    expect(seasonalityFactor(ctxOf(history("2026-01-01", "2026-11-30", byWeekday)), "2026-12-16", "2026-11-30")).toBeNull();
  });
  it("clamps absurd ratios", () => {
    const ctx = ctxOf(history("2025-01-01", "2026-11-30", (d) => (d >= "2025-12-01" && d <= "2025-12-31" ? byWeekday(d) * 20 : byWeekday(d))));
    expect(seasonalityFactor(ctx, "2026-12-16", "2026-11-30")!.factor).toBeLessThanOrEqual(1.6);
  });
});

describe("holiday alignment", () => {
  // Thanksgiving runs at 50% of a normal Thursday in 2024 and 2025 (and is on a different date each year).
  const hist = history("2024-01-01", "2026-11-20", (d) => {
    const hol = holidayOn(d);
    if (hol?.id === "thanksgiving") return byWeekday(d) * 0.5;
    return byWeekday(d);
  });
  const ctx = ctxOf(hist);

  it("expresses a prior holiday as a ratio to that year's normal weekday level", () => {
    const r = holidayRatio(ctx, "thanksgiving", "2026-11-26")!;
    expect(r.ratio).toBeCloseTo(0.5, 6);
    expect(r.years).toBe(2);
    expect(r.lastYearSales).toBe(byWeekday("2025-11-27") * 0.5);
  });

  it("forecasts the holiday from prior holidays, not from the same date or weekday level", () => {
    const f = forecastDay(ctx, "2026-11-26", { asOf: "2026-11-21" });
    expect(f.factors.holiday).toMatchObject({ id: "thanksgiving", ratio: 0.5, years: 2 });
    expect(f.value).toBeGreaterThan(byWeekday("2026-11-26") * 0.45);
    expect(f.value).toBeLessThan(byWeekday("2026-11-26") * 0.55);
    // A naive same-weekday forecast would say ~8000.
    expect(f.value).toBeLessThan(5000);
  });

  it("does not let the holiday pollute the next normal Thursday's baseline", () => {
    const f = forecastDay(ctx, "2026-12-03", { asOf: "2026-12-01" }); // a Thursday after Thanksgiving
    expect(Math.abs(f.value / byWeekday("2026-12-03") - 1)).toBeLessThan(0.02);
  });

  it("returns null ratio, a note and a wider range when the holiday has no history", () => {
    const young = ctxOf(history("2026-06-01", "2026-11-20", byWeekday));
    const f = forecastDay(young, "2026-11-26", { asOf: "2026-11-21" });
    expect(f.factors.holiday).toMatchObject({ ratio: null, years: 0 });
    expect(f.notes.join(" ")).toMatch(/No prior Thanksgiving/);
    const normal = forecastDay(young, "2026-11-19", { asOf: "2026-11-18" });
    expect((f.high - f.low) / f.value).toBeGreaterThan((normal.high - normal.low) / normal.value);
  });

  it("treats a holiday that was always closed as closed", () => {
    const h = history("2024-01-01", "2026-12-01", (d) => (holidayOn(d)?.id === "christmas" ? 0 : byWeekday(d)));
    const f = forecastDay(ctxOf(h), "2026-12-25", { asOf: "2026-12-02" });
    expect(f.closed).toBe(true);
    expect(f.value).toBe(0);
    expect(f.notes.join(" ")).toMatch(/closed in every prior year/);
  });

  it("lines up Mother's Day by the holiday, whatever the date", () => {
    const h = history("2024-01-01", "2026-05-01", (d) => (holidayOn(d)?.id === "mothers_day" ? byWeekday(d) * 1.8 : byWeekday(d)));
    const f = forecastDay(ctxOf(h), "2026-05-10", { asOf: "2026-05-05" });
    expect(f.factors.holiday?.id).toBe("mothers_day");
    expect(f.value).toBeGreaterThan(byWeekday("2026-05-10") * 1.6);
  });
});

describe("events", () => {
  const base = history("2026-08-01", "2026-12-01", byWeekday);
  it("applies a manual impact to the forecast and reports it", () => {
    const events = [{ date: "2026-12-09", name: "Convention in town", impactPct: 0.25 }];
    const plain = forecastDay(ctxOf(base), "2026-12-09", { asOf: NOW });
    const withEvent = forecastDay(ctxOf(base, [], events), "2026-12-09", { asOf: NOW });
    expect(withEvent.value / plain.value).toBeCloseTo(1.25, 2);
    expect(withEvent.factors.event).toEqual({ names: ["Convention in town"], factor: 1.25 });
  });
  it("spans multi-day events", () => {
    const events = [{ date: "2026-12-08", endDate: "2026-12-10", name: "Expo", impactPct: -0.2 }];
    const ctx = ctxOf(base, [], events);
    expect(forecastDay(ctx, "2026-12-09", { asOf: NOW }).factors.event?.factor).toBe(0.8);
    expect(forecastDay(ctx, "2026-12-11", { asOf: NOW }).factors.event).toBeNull();
  });
  it("a closure event forecasts zero", () => {
    const f = forecastDay(ctxOf(base, [], [{ date: "2026-12-09", name: "Kitchen remodel", kind: "closure" }]), "2026-12-09", { asOf: NOW });
    expect(f.closed).toBe(true);
    expect(f.value).toBe(0);
  });
  it("keeps adjusted event days out of future baselines", () => {
    const h = history("2026-08-01", "2026-12-01", (d) => (d === "2026-11-18" ? 30000 : byWeekday(d)));
    const noted = forecastDay(ctxOf(h, [], [{ date: "2026-11-18", name: "Private buyout", impactPct: 2 }]), NOW, { asOf: NOW });
    const unnoted = forecastDay(ctxOf(h), NOW, { asOf: NOW });
    expect(noted.value).toBeLessThan(unnoted.value);
    expect(noted.value).toBeCloseTo(byWeekday(NOW), -1);
  });
});

describe("reservation pace", () => {
  // Eight past Wednesdays, each with 100 final booked covers and $10,000 sales; 60 of the 100 were booked
  // by 2 days before. (Two Wednesdays inside the lookback are holiday eves/neighbours, so use Tuesdays.)
  const PAST = ["2026-11-03", "2026-10-27", "2026-10-20", "2026-10-13", "2026-10-06", "2026-09-29", "2026-09-22", "2026-09-15"]; // Tuesdays
  const TARGET = "2026-12-08"; // a Tuesday
  const AS_OF = "2026-12-06"; // lead = 2 days
  const mkRes = (date: string, parties: { size: number; leadDays: number; status?: ReservationLike["status"]; channel?: string }[]) =>
    parties.map((p) => ({ date, time: "19:00", partySize: p.size, status: p.status ?? ("seated" as const), bookedAt: `${addDays(date, -p.leadDays)}T12:00`, channel: p.channel }));
  const pastRes = () => PAST.flatMap((d) => mkRes(d, [{ size: 60, leadDays: 5 }, { size: 40, leadDays: 1 }]));
  const hist = history("2026-09-01", "2026-12-05", (d) => (PAST.includes(d) ? 10000 : weekdayOf(d) === 2 ? 10000 : 5000), (d) => (PAST.includes(d) ? { covers: 300 } : {}));

  it("projects the final booked covers from what is on the books at this lead time", () => {
    const res = [...pastRes(), ...mkRes(TARGET, [{ size: 90, leadDays: 5 }])]; // 90 booked by lead 2; normally 60 -> 100
    const ctx = ctxOf(hist, res);
    const base = baselineFor(ctx, TARGET, "2026-12-05")!;
    const p = reservationPace(ctx, TARGET, AS_OF, "2026-12-05", base)!;
    expect(p.bookedCovers).toBe(90);
    expect(p.expectedFinalCovers).toBeCloseTo(150, 0); // 90 / 0.6
    expect(p.typicalFinalCovers).toBeCloseTo(100, 0);
    expect(p.paceIndex).toBeCloseTo(1.5, 1);
    expect(p.samples).toBe(8);
    expect(p.estimate).toBeGreaterThan(14000); // 150 booked -> ~$15,000
  });

  it("applies covers x average check when covers are known", () => {
    const res = [...pastRes(), ...mkRes(TARGET, [{ size: 90, leadDays: 5 }])];
    const ctx = ctxOf(hist, res);
    const p = reservationPace(ctx, TARGET, AS_OF, "2026-12-05", baselineFor(ctx, TARGET, "2026-12-05"))!;
    // 300 covers / 100 booked = 3x; $10,000 / 300 = $33.33 check.
    expect(p.avgCheck).toBeCloseTo(33.33, 1);
    expect(p.expectedCovers).toBeCloseTo(450, 0);
    expect(p.estimate).toBeCloseTo(15000, -1);
  });

  it("matching pace leaves the forecast unchanged and a hot pace raises it", () => {
    const flat = ctxOf(hist, [...pastRes(), ...mkRes(TARGET, [{ size: 60, leadDays: 5 }])]);
    const hot = ctxOf(hist, [...pastRes(), ...mkRes(TARGET, [{ size: 90, leadDays: 5 }])]);
    const none = ctxOf(hist, pastRes());
    const f0 = forecastDay(none, TARGET, { asOf: AS_OF }).value;
    const f1 = forecastDay(flat, TARGET, { asOf: AS_OF }).value;
    const f2 = forecastDay(hot, TARGET, { asOf: AS_OF }).value;
    expect(f1).toBeCloseTo(f0, -2);
    expect(f2).toBeGreaterThan(f0 * 1.02);
    expect(forecastDay(hot, TARGET, { asOf: AS_OF }).factors.reservations?.used).toBe(true);
  });

  it("excludes cancelled reservations and walk-ins, and bookings made after as-of", () => {
    const res = [
      ...pastRes(),
      ...mkRes(TARGET, [
        { size: 10, leadDays: 5 },
        { size: 20, leadDays: 5, status: "cancelled" },
        { size: 30, leadDays: 5, channel: "walk-in" },
        { size: 40, leadDays: 0 }, // booked on TARGET itself, after AS_OF
        { size: 5, leadDays: 2, status: "no_show" }, // counts as booked
      ]),
    ];
    const ctx = ctxOf(hist, res);
    expect(bookedCoversAt(ctx, TARGET, AS_OF)).toBe(15);
    expect(bookedCoversAt(ctx, TARGET, TARGET)).toBe(55);
  });

  it("explains why it is not used", () => {
    const base = baselineFor(ctxOf(hist), TARGET, "2026-12-05");
    // no reservations at all for the target date
    expect(reservationPace(ctxOf(hist, pastRes()), TARGET, AS_OF, "2026-12-05", base)).toBeNull();
    // only cancelled on file
    const onlyCancelled = ctxOf(hist, [...pastRes(), ...mkRes(TARGET, [{ size: 4, leadDays: 3, status: "cancelled" }])]);
    expect(reservationPace(onlyCancelled, TARGET, AS_OF, "2026-12-05", base)).toMatchObject({ used: false, reason: expect.stringMatching(/No active reservations/) });
    // too few comparable days
    const few = ctxOf(hist, [...pastRes().slice(0, 6), ...mkRes(TARGET, [{ size: 50, leadDays: 3 }])]);
    expect(reservationPace(few, TARGET, AS_OF, "2026-12-05", base)).toMatchObject({ used: false, reason: expect.stringMatching(/Not enough past days/) });
    // history lacks booking dates
    const noDates = pastRes().map((r) => ({ ...r, bookedAt: null }));
    const nd = ctxOf(hist, [...noDates, ...mkRes(TARGET, [{ size: 50, leadDays: 3 }])]);
    expect(reservationPace(nd, TARGET, AS_OF, "2026-12-05", base)).toMatchObject({ used: false, reason: expect.stringMatching(/booking dates/) });
  });

  it("works the same day without booking dates in history (everything is final by then)", () => {
    const noDates = pastRes().map((r) => ({ ...r, bookedAt: null }));
    const ctx = ctxOf(hist, [...noDates, ...mkRes(TARGET, [{ size: 120, leadDays: 3 }]).map((r) => ({ ...r, bookedAt: null }))]);
    const p = reservationPace(ctx, TARGET, TARGET, "2026-12-07", baselineFor(ctx, TARGET, "2026-12-07"))!;
    expect(p.leadDays).toBe(0);
    expect(p.paceIndex).toBeCloseTo(1.2, 1);
    expect(p.expectedFinalCovers).toBe(120);
  });

  it("gives reservations little weight when they do not track sales", () => {
    // Sales vary a lot by day, but booked covers are constant: reservations tell us nothing.
    const noisy = history("2026-09-01", "2026-12-05", (d) => (PAST.includes(d) ? 7000 + (PAST.indexOf(d) % 2 ? 4000 : 0) : weekdayOf(d) === 2 ? 9000 : 5000));
    const informative = history("2026-09-01", "2026-12-05", (d) => (PAST.includes(d) ? 7000 + (PAST.indexOf(d) % 2 ? 4000 : 0) : weekdayOf(d) === 2 ? 9000 : 5000));
    const flatRes = PAST.flatMap((d) => mkRes(d, [{ size: 60, leadDays: 5 }, { size: 40, leadDays: 1 }]));
    const trackRes = PAST.flatMap((d, i) => mkRes(d, [{ size: i % 2 ? 90 : 50, leadDays: 5 }, { size: i % 2 ? 60 : 30, leadDays: 1 }]));
    const target = mkRes(TARGET, [{ size: 90, leadDays: 5 }]);
    const wFlat = reservationPace(ctxOf(noisy, [...flatRes, ...target]), TARGET, AS_OF, "2026-12-05", baselineFor(ctxOf(noisy), TARGET, "2026-12-05"))!.weight;
    const wTrack = reservationPace(ctxOf(informative, [...trackRes, ...target]), TARGET, AS_OF, "2026-12-05", baselineFor(ctxOf(informative), TARGET, "2026-12-05"))!.weight;
    expect(wTrack).toBeGreaterThan(wFlat);
    expect(wTrack).toBeLessThanOrEqual(0.7);
  });
});

describe("hourly curve", () => {
  it("uses the restaurant's own hourly history when there is enough", () => {
    const h = history("2026-10-01", "2026-12-01", (d) => (weekdayOf(d) === 3 ? 1000 : 500), (d) => (weekdayOf(d) === 3 ? { hourly: { 17: 100, 18: 300, 19: 400, 20: 200 } } : {}));
    const f = forecastDay(ctxOf(h), NOW, { asOf: NOW });
    expect(f.curveSource).toBe("history");
    expect(f.hourly.map((p) => p.hour)).toEqual([17, 18, 19, 20]);
    expect(f.hourly.map((p) => p.share)).toEqual([0.1, 0.3, 0.4, 0.2].map((x) => expect.closeTo(x, 6)));
  });
  it("falls back to the default casual-dining shape and flags it", () => {
    const f = forecastDay(ctxOf(history("2026-10-01", "2026-12-01", byWeekday)), NOW, { asOf: NOW });
    expect(f.curveSource).toBe("default");
    expect(Math.max(...f.hourly.map((p) => p.sales))).toBe(f.hourly.find((p) => p.hour === 19)!.sales);
  });
  it("hourly sales and dayparts add up to the forecast", () => {
    const f = forecastDay(ctxOf(history("2026-10-01", "2026-12-01", byWeekday)), "2026-12-04", { asOf: NOW });
    expect(f.hourly.reduce((s, p) => s + p.sales, 0)).toBeCloseTo(f.value, 0);
    expect(f.dayparts.reduce((s, p) => s + p.sales, 0)).toBeCloseTo(f.value, 0);
    expect(f.hourly.reduce((s, p) => s + p.share, 0)).toBeCloseTo(1, 6);
  });
  it("needs at least two days of hourly history", () => {
    const one = history("2026-11-01", "2026-12-01", () => 1000, (d) => (d === "2026-11-18" ? { hourly: { 18: 500, 19: 500 } } : {}));
    expect(hourlyShares(ctxOf(one), NOW, "2026-12-01").source).toBe("default");
  });
  it("splits totals and classifies dayparts", () => {
    const s = splitHourly(1000, { 12: 0.25, 16: 0.25, 19: 0.5 });
    expect(s.hourly.map((p) => p.sales)).toEqual([250, 250, 500]);
    expect(s.dayparts).toEqual([{ name: "Lunch", sales: 250, share: 0.25 }, { name: "Afternoon", sales: 250, share: 0.25 }, { name: "Dinner", sales: 500, share: 0.5 }]);
    expect(daypartOf(14)).toBe("Lunch");
    expect(daypartOf(15)).toBe("Afternoon");
    expect(daypartOf(17)).toBe("Dinner");
  });
});

describe("forecastDay", () => {
  it("reproduces a constant weekly pattern", () => {
    const ctx = ctxOf(history("2026-06-01", "2026-12-01", byWeekday));
    for (const d of ["2026-12-02", "2026-12-04", "2026-12-05", "2026-12-06"]) {
      const f = forecastDay(ctx, d, { asOf: NOW });
      expect(f.value).toBeCloseTo(byWeekday(d), -1);
      expect(f.confidence).toBe("high");
      expect(f.low).toBeLessThanOrEqual(f.value);
      expect(f.high).toBeGreaterThanOrEqual(f.value);
    }
  });

  it("follows a level shift in recent weeks", () => {
    const ctx = ctxOf(history("2026-06-01", "2026-12-01", (d) => byWeekday(d) * (d >= "2026-10-15" ? 1.2 : 1)));
    expect(forecastDay(ctx, "2026-12-04", { asOf: NOW }).value).toBeGreaterThan(byWeekday("2026-12-04") * 1.15);
  });

  it("reports closed for a weekday the restaurant never opens", () => {
    const ctx = ctxOf(history("2026-06-01", "2026-12-01", (d) => (weekdayOf(d) === 1 ? 0 : byWeekday(d))));
    const f = forecastDay(ctx, "2026-12-07", { asOf: NOW });
    expect(f).toMatchObject({ closed: true, value: 0, low: 0, high: 0 });
  });

  it("does not guess when a weekday has no history", () => {
    const f = forecastDay(ctxOf(history("2026-11-30", "2026-12-01", () => 1000)), "2026-12-10", { asOf: NOW });
    expect(f.value).toBe(0);
    expect(f.confidence).toBe("low");
    expect(f.notes[0]).toMatch(/Not enough history/);
  });

  it("blends last year's comparable day, trended by YoY, with the recent baseline", () => {
    // This year runs 10% over last year. Last year's early-December Friday was unusually strong.
    const h = history("2025-01-01", "2026-12-01", (d) => {
      if (d === "2025-12-05") return byWeekday(d) * 1.5; // last year's comparable Friday (364 days before 2026-12-04)
      return byWeekday(d) * (d >= "2026-01-01" ? 1.1 : 1);
    });
    const f = forecastDay(ctxOf(h), "2026-12-04", { asOf: NOW });
    expect(f.factors.estimates.B).not.toBeNull();
    expect(f.factors.estimates.B!).toBeGreaterThan(f.factors.estimates.A!);
    expect(f.value).toBeGreaterThan(f.factors.estimates.A!);
    expect(f.value).toBeLessThan(f.factors.estimates.B!);
    expect(f.factors.yoy!.factor).toBeCloseTo(1.1, 1);
  });

  it("widens the range further out and with noisier history", () => {
    const rnd = mulberry32(5);
    const noisy = ctxOf(history("2026-06-01", "2026-12-01", (d) => byWeekday(d) * (0.8 + 0.4 * rnd())));
    const calm = ctxOf(history("2026-06-01", "2026-12-01", byWeekday));
    const spread = (f: ReturnType<typeof forecastDay>) => (f.high - f.low) / f.value;
    expect(spread(forecastDay(noisy, "2026-12-02", { asOf: NOW }))).toBeGreaterThan(spread(forecastDay(calm, "2026-12-02", { asOf: NOW })));
    expect(spread(forecastDay(calm, "2026-12-16", { asOf: NOW }))).toBeGreaterThan(spread(forecastDay(calm, "2026-12-02", { asOf: NOW })));
  });

  it("sizes the range from a back-test MAPE when supplied", () => {
    const ctx = ctxOf(history("2026-06-01", "2026-12-01", byWeekday));
    const f = forecastDay(ctx, "2026-12-02", { asOf: NOW, calibratedMape: 0.1 });
    expect((f.high - f.low) / f.value).toBeCloseTo(2 * 1.28 * 0.125, 2);
    expect(f.confidence).not.toBe("high");
  });

  it("derives covers and average check from history when covers are recorded", () => {
    const ctx = ctxOf(history("2026-06-01", "2026-12-01", byWeekday, (d) => ({ covers: Math.round(byWeekday(d) / 40) })));
    const f = forecastDay(ctx, "2026-12-04", { asOf: NOW });
    expect(f.avgCheck).toBeCloseTo(40, 0);
    expect(f.covers).toBeCloseTo(byWeekday("2026-12-04") / 40, -1);
  });

  it("forecastRange returns consecutive days", () => {
    const r = forecastRange(ctxOf(history("2026-06-01", "2026-12-01", byWeekday)), "2026-12-02", 14, { asOf: NOW });
    expect(r).toHaveLength(14);
    expect(r.map((f) => f.date)[13]).toBe("2026-12-15");
    expect(r.every((f) => f.value > 0)).toBe(true);
  });
});

describe("no look-ahead: a forecast only uses what was known at the time", () => {
  const sample = generateSampleData({ today: NOW });
  const asOf = "2026-10-20";
  const target = "2026-10-27";
  const reference = forecastDay(prepareContext(sample), target, { asOf });

  it("is unchanged when sales on or after as-of are altered", () => {
    const tampered = sample.history.map((d) => (d.date >= asOf ? { ...d, netSales: d.netSales * 5 + 1000, hourly: null } : d));
    const f = forecastDay(prepareContext({ ...sample, history: tampered }), target, { asOf });
    expect(f.value).toBe(reference.value);
    expect(f.hourly).toEqual(reference.hourly);
  });

  it("is unchanged by bookings made after as-of", () => {
    const extra: ReservationLike[] = Array.from({ length: 30 }, (_, i) => ({
      date: target, time: "19:00", partySize: 8, status: "booked", bookedAt: `${addDays(asOf, 1 + (i % 5))}T10:00`,
    }));
    const f = forecastDay(prepareContext({ ...sample, reservations: [...sample.reservations, ...extra] }), target, { asOf });
    expect(f.value).toBe(reference.value);
  });
});

describe("back-test", () => {
  const sample = generateSampleData({ today: NOW });
  const ctx = prepareContext(sample);

  it("scores held-out history with MAPE, bias, coverage and lift over the naive method", () => {
    const r = holdoutBacktest(ctx, 90, 1)!;
    expect(r.n).toBeGreaterThan(80);
    expect(r.mape).toBeLessThan(0.09);
    expect(r.mape).toBeGreaterThan(0.02); // the data has real noise: a near-zero MAPE would mean a leak
    expect(Math.abs(r.bias!)).toBeLessThan(0.04);
    expect(r.coverage!).toBeGreaterThan(0.6);
    expect(r.coverage!).toBeLessThan(0.97);
    expect(r.naiveMape!).toBeGreaterThan(r.mape!);
    expect(r.lift!).toBeGreaterThan(0.1);
    expect(r.byWeekday).toHaveLength(7);
    expect(r.points[0]).toHaveProperty("predicted");
    expect(r.horizonDays).toBe(1);
  });

  it("is more accurate nearer the day than weeks ahead", () => {
    const near = backtest(ctx, { from: "2026-08-01", to: "2026-11-30", horizonDays: 0 });
    const far = backtest(ctx, { from: "2026-08-01", to: "2026-11-30", horizonDays: 21 });
    expect(near.mape!).toBeLessThan(far.mape! + 0.005);
  });

  it("scores holidays within a sensible band once prior years exist", () => {
    const r = backtest(ctx, { from: "2026-01-01", to: "2026-11-30", horizonDays: 1 });
    const hol = r.points.filter((p) => p.holiday);
    expect(hol.length).toBeGreaterThan(8);
    const holMape = hol.reduce((s, p) => s + p.ape, 0) / hol.length;
    expect(holMape).toBeLessThan(0.12);
    expect(r.mapeExcludingHolidays!).toBeLessThan(0.09);
  });

  it("is near zero on perfectly regular data and skips closed days", () => {
    const h = history("2025-01-01", "2026-12-01", (d) => (weekdayOf(d) === 1 ? 0 : byWeekday(d)));
    const r = backtest(ctxOf(h), { from: "2026-10-01", to: "2026-11-15", horizonDays: 1 });
    expect(r.mape!).toBeLessThan(0.01);
    expect(r.points.every((p) => weekdayOf(p.date) !== 1)).toBe(true);
  });

  it("returns empty metrics when there is nothing to score", () => {
    const r = backtest(ctxOf([]), { from: "2026-10-01", to: "2026-10-10" });
    expect(r).toMatchObject({ n: 0, mape: null, wape: null, bias: null, coverage: null, lift: null });
    expect(holdoutBacktest(ctxOf([]))).toBeNull();
  });

  it("reservations help (or at least do not hurt) the same-day forecast", () => {
    const withRes = backtest(ctx, { from: "2026-09-02", to: "2026-12-01", horizonDays: 0 });
    const without = backtest(prepareContext({ history: sample.history, events: sample.events }), { from: "2026-09-02", to: "2026-12-01", horizonDays: 0 });
    expect(withRes.mape!).toBeLessThanOrEqual(without.mape! + 0.003);
  });
});

describe("sample data generator", () => {
  const a = generateSampleData({ today: NOW });
  it("is deterministic", () => {
    const b = generateSampleData({ today: NOW });
    expect(b.history).toEqual(a.history);
    expect(b.reservations).toEqual(a.reservations);
    expect(generateSampleData({ today: NOW, seed: 1 }).history[10].netSales).not.toBe(a.history[10].netSales);
  });
  it("covers three years ending yesterday, at roughly $5M a year", () => {
    expect(a.history).toHaveLength(1095);
    expect(a.history[a.history.length - 1].date).toBe("2026-12-01");
    const lastYear = a.history.slice(-365).reduce((s, d) => s + d.netSales, 0);
    expect(lastYear).toBeGreaterThan(4_500_000);
    expect(lastYear).toBeLessThan(5_500_000);
    const firstYear = a.history.slice(0, 365).reduce((s, d) => s + d.netSales, 0);
    expect(lastYear / firstYear).toBeGreaterThan(1.05); // growth over two years
  });
  it("is closed Christmas and Thanksgiving, busy on Valentine's and Mother's Day", () => {
    const get = (d: string) => a.history.find((x) => x.date === d)!.netSales;
    expect(get("2025-12-25")).toBe(0);
    expect(get("2025-11-27")).toBe(0);
    expect(get("2026-02-14")).toBeGreaterThan(get("2026-02-07") * 1.2);
    expect(get("2026-05-10")).toBeGreaterThan(get("2026-05-03") * 1.4);
  });
  it("has hourly detail for recent days and reservations with booking dates", () => {
    expect(a.history[a.history.length - 1].hourly).not.toBeNull();
    expect(a.history[0].hourly).toBeNull();
    expect(a.reservations.every((r) => r.bookedAt !== null && r.bookedAt.slice(0, 10) <= NOW)).toBe(true);
    expect(new Set(a.reservations.map((r) => r.status))).toEqual(new Set(["seated", "cancelled", "no_show", "booked"]));
    expect(a.reservations.some((r) => r.date > NOW)).toBe(true);
    expect(a.reservations.filter((r) => r.date >= NOW).every((r) => r.status !== "seated")).toBe(true);
  });
  it("rolls up consistently through buildDailyActuals", () => {
    const rolled = buildDailyActuals(a.salesRows);
    const direct = new Map(a.history.map((d) => [d.date, d.netSales]));
    for (const r of rolled.slice(-30)) expect(r.netSales).toBe(direct.get(r.date));
  });
});
