import { describe, expect, it } from "vitest";
import {
  buildPeriods,
  buildShiftSummary,
  decodeSnapshot,
  encodeSnapshot,
  hourCost,
  replayActions,
  sanitizeSnapshot,
  summaryFromHash,
  summaryUrl,
  type ShiftSnapshot,
} from "./shift-summary";

const base = (): ShiftSnapshot => ({
  v: 1,
  kind: "restaurant",
  restaurant: "Test Bistro",
  date: "2026-12-04",
  dayLabel: "Friday",
  now: 4,
  closeLabel: "4pm",
  hours: [
    { label: "12pm", forecastSales: 1000, actualSales: 900 },
    { label: "1pm", forecastSales: 1000, actualSales: 800 },
    { label: "2pm", forecastSales: 1000, actualSales: 800 },
    { label: "3pm", forecastSales: 1000, actualSales: 700 },
  ],
  departments: [
    { id: "foh", label: "Front of house" },
    { id: "mgmt", label: "Management" },
  ],
  shifts: [
    { id: "m", name: "Manager", role: "Manager", dept: "mgmt", wage: 40, start: 0, end: 4, mgmt: true },
    { id: "a", name: "Server A", role: "Server", dept: "foh", wage: 20, start: 0, end: 4 },
    { id: "b", name: "Server B", role: "Server", dept: "foh", wage: 20, start: 0, end: 4, training: true },
    { id: "c", name: "Server C", role: "Server", dept: "foh", wage: 20, start: 4, end: 4, onCall: true },
  ],
  actions: [{ hour: 2, kind: "send-home", shiftId: "a" }],
  flags: [{ hour: 2, title: "Sales 15.0% under forecast", detail: "Send Server A home", tone: "warning" }],
  targetPct: 0.3,
});

describe("labor core", () => {
  it("charges time-and-a-half after 8 hours", () => {
    const s = { start: 0, end: 10, wage: 20 };
    expect(hourCost(s, 7)).toBe(20);
    expect(hourCost(s, 8)).toBe(30);
    expect(hourCost(s, 10)).toBe(0);
  });
  it("replays send home and call in in order", () => {
    const snap = base();
    const spans = replayActions(snap.shifts, [...snap.actions, { hour: 3, kind: "call-in", shiftId: "c" }], 4);
    expect(spans.a).toEqual({ start: 0, end: 2 });
    expect(spans.c).toEqual({ start: 3, end: 4 });
    expect(spans.b).toEqual({ start: 0, end: 4 });
  });
});

describe("buildShiftSummary", () => {
  const s = buildShiftSummary(base());
  it("totals sales vs forecast", () => {
    expect(s.closed).toBe(true);
    expect(s.sales.actualToDate).toBe(3200);
    expect(s.sales.forecastTotal).toBe(4000);
    expect(s.sales.variancePct).toBeCloseTo(-0.2, 6);
    expect(s.sales.projectedTotal).toBe(3200);
  });
  it("compares labor with the schedule by department", () => {
    const foh = s.departments.find((d) => d.id === "foh")!;
    expect(foh.schedHours).toBe(8);
    expect(foh.actualHours).toBe(6);
    expect(foh.schedCost).toBe(160);
    expect(foh.actualCost).toBe(120);
    expect(s.labor.schedCost).toBe(320);
    expect(s.labor.actualCost).toBe(280);
    expect(s.labor.actualPct).toBeCloseTo(280 / 3200, 6);
    expect(s.labor.splh).toBeCloseTo(3200 / 10, 6);
  });
  it("records each action's saving and the outcome without the actions", () => {
    expect(s.actions).toEqual([{ hour: 2, at: "2pm", kind: "send-home", who: "Server A", role: "Server", hours: -2, dollars: -40 }]);
    expect(s.outcome.withoutCost).toBe(320);
    expect(s.outcome.withoutPct).toBeCloseTo(0.1, 6);
    expect(s.outcome.savedCost).toBe(40);
    expect(s.outcome.savedHours).toBe(2);
    expect(s.timeline.map((t) => t.type)).toEqual(["flag", "action"]);
    expect(s.narrative).toMatch(/sent home Server A at 2pm/);
    expect(s.narrative).toMatch(/saving 2 hrs and \$40/);
  });
  it("costs a call-in as added labor", () => {
    const snap = base();
    snap.actions = [{ hour: 1, kind: "call-in", shiftId: "c" }];
    const r = buildShiftSummary(snap);
    expect(r.actions[0].hours).toBe(3);
    expect(r.actions[0].dollars).toBe(60);
    expect(r.outcome.savedCost).toBe(-60);
    expect(r.narrative).toMatch(/adding 3 hrs/);
  });
  it("projects the rest of the day mid-shift from the sales ratio", () => {
    const snap = base();
    snap.now = 2;
    const r = buildShiftSummary(snap);
    expect(r.closed).toBe(false);
    expect(r.sales.actualToDate).toBe(1700);
    expect(r.sales.projectedTotal).toBeCloseTo(1700 + 2000 * 0.85, 6);
    expect(r.hours[2].actualSales).toBeNull();
    expect(r.asOf).toBe("As of 2pm");
  });
  it("splits day labor from management and training when asked", () => {
    const snap = base();
    snap.dayExcludesMgmtTraining = true;
    const r = buildShiftSummary(snap);
    expect(r.dayView!.excludedCost).toBe(240); // manager 160 + trainee 80
    expect(r.dayView!.cost).toBe(40);
    expect(r.dayView!.pct).toBeCloseTo(40 / 3200, 6);
    expect(r.labor.actualCost).toBe(280); // all-in unchanged
    expect(buildShiftSummary(base()).dayView).toBeNull();
  });
  it("reports overtime by department", () => {
    const snap = base();
    snap.hours = Array.from({ length: 10 }, (_, i) => ({ label: `h${i}`, forecastSales: 100, actualSales: 100 }));
    snap.now = 10;
    snap.closeLabel = "close";
    snap.shifts = [{ id: "x", name: "X", role: "Server", dept: "foh", wage: 20, start: 0, end: 10 }];
    snap.actions = [];
    const r = buildShiftSummary(snap);
    expect(r.departments[0].otHours).toBe(2);
    expect(r.departments[0].otCost).toBe(20);
    expect(r.labor.actualCost).toBe(220);
  });
});

describe("share link", () => {
  it("round-trips a snapshot through the URL, notes included", () => {
    const snap = { ...base(), notes: "Busy patio; 86'd the salmon at 8." };
    const enc = encodeSnapshot(snap);
    expect(enc).toMatch(/^[A-Za-z0-9+\-$]+$/);
    const back = decodeSnapshot(enc)!;
    expect(back).toEqual(snap);
    expect(buildShiftSummary(back).labor).toEqual(buildShiftSummary(snap).labor);
  });
  it("builds and reads a hash route", () => {
    const url = summaryUrl("https://example.com/demo/#labor", base());
    expect(url.startsWith("https://example.com/demo/#/summary/")).toBe(true);
    const hash = url.slice(url.indexOf("#"));
    expect(decodeSnapshot(summaryFromHash(hash)!)!.restaurant).toBe("Test Bistro");
    expect(summaryFromHash("#labor")).toBeNull();
  });
  it("is compact enough for a link", () => {
    expect(encodeSnapshot(base()).length).toBeLessThan(1200);
  });
  it("rejects garbage and sanitizes bad fields", () => {
    expect(decodeSnapshot("not-a-real-payload")).toBeNull();
    expect(sanitizeSnapshot({ v: 2 })).toBeNull();
    const evil = { ...base(), restaurant: "x".repeat(500), shifts: [...base().shifts, { id: "z", dept: "nope", wage: 1, start: 0, end: 1 }], actions: [{ hour: 1, kind: "delete", shiftId: "a" }] };
    const s = sanitizeSnapshot(JSON.parse(JSON.stringify(evil)))!;
    expect(s.restaurant.length).toBe(80);
    expect(s.shifts.map((x) => x.id)).not.toContain("z");
    expect(s.actions).toEqual([]);
  });
});

describe("week to date and month to date", () => {
  const day = () => ({ forecastSales: 4000, actualSales: 3600, labor: { hourly: 600, manager: 300, training: 50 }, schedLabor: { hourly: 700, manager: 300, training: 0 } });
  const withPeriods = (): ShiftSnapshot => ({ ...base(), now: 4, periods: buildPeriods("2026-12-04", day) });

  it("splits the Monday-start week and the calendar month around the shift date", () => {
    const [w, m] = buildPeriods("2026-12-04", day);
    expect(w.label).toBe("Week of Nov 30");
    expect([w.prior.days, w.rest.days]).toEqual([4, 2]); // Mon-Thu before Friday, Sat-Sun after
    expect(m.label).toBe("December 2026");
    expect([m.prior.days, m.rest.days]).toEqual([3, 27]);
    expect(w.prior.sales).toBe(4 * 3600); // past days use actuals
    expect(w.rest.sales).toBe(2 * 4000); // future days use the forecast
    expect(w.rest.labor).toEqual({ hourly: 1400, manager: 600, training: 0 }); // and scheduled labor
  });

  it("adds today's actuals and projects at pace, with labor % against a % budget", () => {
    const s = buildShiftSummary(withPeriods());
    const w = s.periods.find((p) => p.id === "wtd")!;
    expect(w.daysElapsed).toBe(5);
    expect(w.daysTotal).toBe(7);
    expect(w.sales.toDate).toBe(17600);
    expect(w.sales.forecastToDate).toBe(20000);
    expect(w.sales.varAmt).toBe(-2400);
    expect(w.sales.varPct).toBeCloseTo(-0.12);
    expect(w.sales.projected).toBeCloseTo(17600 + 8000 * 0.88);
    // today: manager 4h x $40, Server A 2h x $20 (sent home), Server B training 4h x $20
    expect(w.labor.hourly).toBe(2440);
    expect(w.labor.manager).toBe(1360);
    expect(w.labor.training).toBe(280);
    expect(w.labor.total).toBe(4080);
    expect(w.labor.pct).toBeCloseTo(4080 / 17600);
    expect(w.labor.budget).toBe(5280); // 30% of sales to date
    expect(w.labor.varAmt).toBe(-1200);
    expect(w.labor.projected).toBe(4080 + 2000);
    expect(w.labor.projectedBudget).toBeCloseTo(0.3 * w.sales.projected);
    const m = s.periods.find((p) => p.id === "mtd")!;
    expect(m.sales.toDate).toBe(3 * 3600 + 3200);
    expect(m.sales.forecastTotal).toBe(31 * 4000);
    expect(s.narrative).toContain("week to date");
  });

  it("prorates a dollar budget by forecast sales to date", () => {
    const s = buildShiftSummary({ ...withPeriods(), laborBudget: { mode: "dollars", week: 7000, month: 31000 } });
    const w = s.periods[0];
    expect(w.labor.budget).toBe(5000); // 7000 x 20000 / 28000
    expect(w.labor.projectedBudget).toBe(7000);
    expect(s.periods[1].labor.budget).toBe(4000); // 31000 x 16000 / 124000
  });

  it("guests to date and pace when the day has guest counts", () => {
    const g = () => ({ ...day(), forecastGuests: 50, actualGuests: 40 });
    const snap: ShiftSnapshot = {
      ...base(),
      kind: "churrasco",
      hours: base().hours.map((h) => ({ ...h, forecastGuests: 10, actualGuests: 8 })),
      periods: buildPeriods("2026-12-04", g),
    };
    const w = buildShiftSummary(snap).periods[0];
    expect(w.guests).not.toBeNull();
    expect(w.guests!.toDate).toBe(4 * 40 + 32);
    expect(w.guests!.forecastToDate).toBe(4 * 50 + 40);
    expect(w.guests!.projected).toBe(Math.round(192 + 100 * (192 / 240)));
  });

  it("periods and budget survive the share link; bad data is dropped", () => {
    const snap = { ...withPeriods(), laborBudget: { mode: "dollars" as const, week: 7000, month: 31000 } };
    const back = decodeSnapshot(encodeSnapshot(snap))!;
    expect(back.periods).toEqual(snap.periods);
    expect(back.laborBudget).toEqual(snap.laborBudget);
    const bad = sanitizeSnapshot({ ...snap, periods: [{ id: "year", prior: {}, rest: {} }, snap.periods![0]], laborBudget: { mode: "pct", pct: "lots" } })!;
    expect(bad.periods).toHaveLength(1);
    expect(bad.laborBudget).toBeUndefined();
    expect(encodeSnapshot(snap).length).toBeLessThan(1600);
  });
});

describe("state overtime marks on shifts", () => {
  it("hourCost uses otAt / dtAt when present and otAfter otherwise", () => {
    const base = { start: 0, end: 12, wage: 20 };
    expect(hourCost(base, 8)).toBe(30);
    expect(hourCost({ ...base, otAt: 99, dtAt: 99 }, 10)).toBe(20);
    expect(hourCost({ ...base, otAt: 4, dtAt: 99 }, 4)).toBe(30);
    expect(hourCost({ ...base, otAt: 8, dtAt: 10 }, 11)).toBe(40);
  });
  it("sanitize keeps valid marks and the rule note", () => {
    const snap = sanitizeSnapshot({ v: 1, kind: "restaurant", restaurant: "R", date: "2026-12-08", dayLabel: "Tuesday", now: 1, hours: [{ label: "5pm", forecastSales: 100, actualSales: 90 }], closeLabel: "6pm", departments: [{ id: "foh", label: "FOH" }], shifts: [{ id: "a", name: "A", role: "Server", dept: "foh", wage: 20, start: 0, end: 1, otAt: 4, dtAt: 99 }, { id: "b", name: "B", role: "Server", dept: "foh", wage: 20, start: 0, end: 1, otAt: -3 }], actions: [], flags: [], targetPct: 0.3, otRule: "Washington: weekly 40" });
    expect(snap?.shifts[0]).toMatchObject({ otAt: 4, dtAt: 99 });
    expect(snap?.shifts[1].otAt).toBeUndefined();
    expect(snap?.otRule).toMatch(/Washington/);
  });
});
