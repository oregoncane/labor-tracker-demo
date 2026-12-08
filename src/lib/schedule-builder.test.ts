import { describe, expect, it } from "vitest";
import { addDays, weekdayOf, type SalesRowLike } from "./forecast";
import { generateSampleData } from "./forecast-sample";
import { generateSampleLaborHistory, SAMPLE_TRUE_RATIOS } from "./labor-history-sample";
import {
  applyOverrides,
  assignShifts,
  averageCheck,
  buildSchedule,
  builderCsv,
  builtToScheduleShifts,
  DEFAULT_SETTINGS,
  learnRules,
  operatingHours,
  shiftsToLaborHistory,
  slotNeed,
  spreadProjection,
  stackShifts,
  type BuiltShift,
  type PositionRule,
} from "./schedule-builder";
import { parseScheduleCsv } from "./schedule-import";
import { paidHours, type RosterEmployee } from "./schedule";

const TODAY = "2026-12-02";
const sample = generateSampleData({ today: TODAY, years: 2 });
const labor = generateSampleLaborHistory(sample.salesRows, TODAY);
const history = { salesRows: sample.salesRows, laborRows: labor, events: sample.events };
const WEEK = "2026-12-07"; // Monday
const week = buildSchedule({ history, projection: { start: WEEK, days: 7, total: 95000 }, settings: { targetLaborPct: 0.27 } });

const rule = (over: Partial<PositionRule> = {}): PositionRule => ({
  position: "Server", department: "FOH", driver: "guests", ratio: 10, ratioLabel: "", minOpen: 1, max: 20, openingCrew: 0, openLeadMinutes: 0, closingCrew: 0, closeTailMinutes: 0,
  rampMinutes: 0, cutsPerHalfHour: 10, minShiftHours: 4, maxShiftHours: 8, window: null, hourlyRate: 20, ratioSource: "default", samples: 0, ...over,
});
const at = (need: number[], hhmm: string) => need[(Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) / 30];

describe("learnRules", () => {
  const learned = learnRules(history, { ...DEFAULT_SETTINGS, targetLaborPct: 0.27 });
  it("learns a ratio per position from busy hours on well-run days", () => {
    const by = (p: string) => learned.rules.find((r) => r.position === p)!;
    expect(learned.learned.wellRunBasis).toBe("target");
    expect(learned.learned.wellRunDays).toBeGreaterThan(20);
    expect(learned.learned.wellRunDays).toBeLessThan(learned.learned.laborDays); // heavy days are left out
    for (const p of ["Server", "Line Cook", "Bartender", "Host", "Dishwasher"]) expect(by(p).ratioSource).toBe("history");
    // Close to what the sample was staffed with (whole people per hour make it a little lower).
    for (const t of SAMPLE_TRUE_RATIOS.filter((x) => x.driver !== "fixed" && x.position !== "Food Runner")) {
      const r = by(t.position).ratio;
      expect(r).toBeGreaterThan(t.ratio * 0.7);
      expect(r).toBeLessThan(t.ratio * 1.15);
    }
    expect(by("Bartender").driver).toBe("sales");
    expect(by("Manager").driver).toBe("fixed");
    expect(by("Server").hourlyRate).toBe(17); // from the file's labor $ / hours
  });
  it("excludes over-staffed days: the same history without the filter learns a lower (looser) ratio", () => {
    const loose = learnRules(history, { ...DEFAULT_SETTINGS, targetLaborPct: 0.9 });
    const tight = learned.rules.find((r) => r.position === "Server")!.ratio;
    expect(loose.rules.find((r) => r.position === "Server")!.ratio).toBeLessThanOrEqual(tight);
  });
  it("falls back to the best third of days when almost none met the target", () => {
    const strict = learnRules(history, { ...DEFAULT_SETTINGS, targetLaborPct: 0.05 });
    expect(strict.learned.wellRunBasis).toBe("best_third");
    expect(strict.warnings.join(" ")).toMatch(/best third/);
  });
  it("uses defaults (with a warning) when there is no labor history, and always has a manager", () => {
    const none = learnRules({ salesRows: sample.salesRows }, DEFAULT_SETTINGS);
    expect(none.rules.every((r) => r.ratioSource === "default")).toBe(true);
    expect(none.warnings.join(" ")).toMatch(/No labor history/);
    const noMgr = learnRules({ salesRows: sample.salesRows, laborRows: labor.filter((r) => r.department !== "MGMT") }, DEFAULT_SETTINGS);
    expect(noMgr.rules[0]).toMatchObject({ position: "Manager", minOpen: 1 });
  });
});

describe("averageCheck", () => {
  it("uses hourly covers by daypart when present, else daily covers, else the default", () => {
    const rows: SalesRowLike[] = [];
    for (let i = 0; i < 10; i++) {
      const date = addDays("2026-10-01", i);
      rows.push({ date, hour: 12, daypart: "", netSales: 600, covers: 30, checks: null }); // $20 lunch
      rows.push({ date, hour: 19, daypart: "", netSales: 2000, covers: 40, checks: null }); // $50 dinner
    }
    expect(averageCheck(rows)).toMatchObject({ Lunch: 20, Dinner: 50, source: "hourly_covers" });
    expect(averageCheck(sample.salesRows).source).toBe("daily_covers");
    expect(averageCheck([{ date: "2026-10-01", hour: -1, daypart: "", netSales: 100, covers: null, checks: null }], 33)).toMatchObject({ Lunch: 33, source: "default" });
  });
});

describe("spreadProjection", () => {
  it("spreads a weekly total by the forecast's weekday pattern and keeps the total exact", () => {
    const s = spreadProjection(history, { start: WEEK, days: 7, total: 95000 });
    expect(s.curveSource).toBe("history");
    expect(Math.round(s.days.reduce((a, d) => a + d.sales, 0) * 100) / 100).toBe(95000);
    const sat = s.days.find((d) => weekdayOf(d.date) === 6)!.sales;
    const mon = s.days.find((d) => weekdayOf(d.date) === 1)!.sales;
    expect(sat / mon).toBeGreaterThan(1.6);
    for (const d of s.days) expect(Object.values(d.shares).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
  });
  it("honors per-day amounts and spreads the rest of the total over the other days", () => {
    const s = spreadProjection(history, { start: WEEK, days: 7, total: 100000, daily: { "2026-12-12": 30000 } });
    expect(s.days.find((d) => d.date === "2026-12-12")!.sales).toBe(30000);
    expect(Math.round(s.days.reduce((a, d) => a + d.sales, 0))).toBe(100000);
    const only = spreadProjection(history, { start: WEEK, days: 2, daily: { "2026-12-07": 9000, "2026-12-08": 9500 } });
    expect(only.days.map((d) => d.sales)).toEqual([9000, 9500]);
    const over = spreadProjection(history, { start: WEEK, days: 2, total: 1000, daily: { "2026-12-07": 9000 } });
    expect(over.warnings.join(" ")).toMatch(/exceed the period total/);
  });
  it("handles holidays: Christmas (closed in the history) gets nothing, the month total lands on open days", () => {
    const s = spreadProjection(history, { start: "2026-12-01", days: 31, total: 450000 });
    const xmas = s.days.find((d) => d.date === "2026-12-25")!;
    expect(xmas).toMatchObject({ closed: true, sales: 0, holiday: "Christmas Day" });
    expect(s.days.find((d) => d.date === "2026-12-31")!.sales).toBeGreaterThan(s.days.find((d) => d.date === "2026-12-30")!.sales); // NYE lift
    expect(Math.round(s.days.reduce((a, d) => a + d.sales, 0))).toBe(450000);
  });
  it("uses a default week and curve with little history", () => {
    const s = spreadProjection({ salesRows: [] }, { start: WEEK, days: 7, total: 70000 });
    expect(s.curveSource).toBe("default");
    expect(s.warnings.join(" ")).toMatch(/Less than 4 weeks/);
    expect(Math.round(s.days.reduce((a, d) => a + d.sales, 0))).toBe(70000);
  });
});

describe("slotNeed", () => {
  const hourly = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21].map((hour) => ({ hour, sales: 0, guests: hour >= 18 && hour < 21 ? 60 : 10 }));
  it("applies the ratio with rounding slack, minimums and the max", () => {
    const need = slotNeed(rule({ ratio: 10 }), hourly, 11, 22, 0.2);
    expect(at(need, "12:00")).toBe(1);
    expect(at(need, "18:00")).toBe(6);
    expect(at(need, "22:00")).toBe(0);
    expect(at(slotNeed(rule({ ratio: 10, max: 4 }), hourly, 11, 22, 0.2), "19:00")).toBe(4);
    expect(at(slotNeed(rule({ ratio: 11.9 }), hourly, 11, 22, 0.2), "19:00")).toBe(5); // 5.04 -> 5 with 0.2 slack
    expect(at(slotNeed(rule({ ratio: 11.5 }), hourly, 11, 22, 0.2), "19:00")).toBe(6); // 5.2 -> 6
  });
  it("ramps in before the rise and staggers cuts after it", () => {
    const need = slotNeed(rule({ ratio: 10, rampMinutes: 60, cutsPerHalfHour: 2 }), hourly, 11, 22, 0.2);
    expect([at(need, "16:30"), at(need, "17:00"), at(need, "17:30"), at(need, "18:00")]).toEqual([1, 6, 6, 6]);
    expect([at(need, "20:30"), at(need, "21:00"), at(need, "21:30")]).toEqual([6, 4, 2]);
  });
  it("adds opening and closing crews outside open hours, and fixed windows", () => {
    const need = slotNeed(rule({ ratio: 10, openingCrew: 2, openLeadMinutes: 60, closingCrew: 1, closeTailMinutes: 30 }), hourly, 11, 22, 0.2);
    expect([at(need, "09:30"), at(need, "10:00"), at(need, "10:30"), at(need, "22:00"), at(need, "22:30")]).toEqual([0, 2, 2, 1, 0]);
    const prep = slotNeed(rule({ driver: "fixed", minOpen: 1, window: { start: 8, end: 14 } }), hourly, 11, 22, 0.2);
    expect([at(prep, "07:30"), at(prep, "08:00"), at(prep, "13:30"), at(prep, "14:00")]).toEqual([0, 1, 1, 0]);
  });
});

describe("stackShifts", () => {
  const curve = (pairs: [number, number, number][]) => {
    const need = new Array(52).fill(0);
    for (const [from, to, n] of pairs) for (let i = from * 2; i < to * 2; i++) need[i] = n;
    return need;
  };
  it("covers the need with staggered starts; the longest-on leaves first", () => {
    const s = stackShifts(curve([[11, 17, 1], [17, 22, 3]]), 4, 8);
    // The opener hits the 8h max at 7pm; the relief would only work 3h, so they start at 6pm (4h minimum).
    expect(s.map((x) => [x.startSlot / 2, x.endSlot / 2])).toEqual([[11, 19], [17, 22], [17, 22], [18, 22]]);
  });
  it("respects min and max shift length", () => {
    for (const x of stackShifts(curve([[10, 23, 2], [18, 20, 4]]), 4, 8)) {
      const len = (x.endSlot - x.startSlot) / 2;
      expect(len).toBeGreaterThanOrEqual(4);
      expect(len).toBeLessThanOrEqual(8);
    }
  });
  it("lengthens a short end-of-night shift by starting earlier rather than idling past close", () => {
    const s = stackShifts(curve([[20, 22, 1]]), 4, 8);
    expect(s.map((x) => [x.startSlot / 2, x.endSlot / 2])).toEqual([[18, 22]]);
  });
});

describe("operatingHours", () => {
  it("reads open/close from the curve, treating 0-3am as the same night", () => {
    expect(operatingHours({ 11: 0.1, 21: 0.9 })).toEqual({ open: 11, close: 22 });
    expect(operatingHours({ 17: 0.5, 23: 0.3, 0: 0.15, 1: 0.05 })).toEqual({ open: 17, close: 26 });
    expect(operatingHours({})).toBeNull();
  });
});

describe("buildSchedule (week)", () => {
  it("produces shifts for every open day with labor totals that add up", () => {
    expect(week.days).toHaveLength(7);
    expect(week.totals.sales).toBe(95000);
    const sumCost = Math.round(week.shifts.reduce((a, s) => a + s.cost, 0) * 100) / 100;
    expect(week.totals.laborCost).toBeCloseTo(sumCost, 1);
    for (const d of week.days) {
      expect(d.laborCost).toBeCloseTo(d.byDepartment.FOH.cost + d.byDepartment.BOH.cost + d.byDepartment.MGMT.cost, 1);
      expect(d.splh).toBeCloseTo(d.sales / d.laborHours, 1);
    }
    expect(week.totals.laborPct!).toBeGreaterThan(0.2);
    expect(week.totals.laborPct!).toBeLessThan(0.32);
  });
  it("staffs busy days heavier than slow days and keeps a manager on every open hour", () => {
    const sat = week.days.find((d) => d.weekday === 6)!;
    const mon = week.days.find((d) => d.weekday === 1)!;
    expect(sat.laborHours).toBeGreaterThan(mon.laborHours);
    expect(Math.max(...Object.values(sat.headcount.Server))).toBeGreaterThan(Math.max(...Object.values(mon.headcount.Server)));
    for (const d of week.days) for (let h = d.open!; h < d.close!; h++) expect(d.scheduled.Manager?.[h % 24] ?? 0).toBeGreaterThanOrEqual(1);
  });
  it("covers the recommended headcount in every hour", () => {
    for (const d of week.days) {
      for (const [pos, hours] of Object.entries(d.headcount)) {
        for (const [h, n] of Object.entries(hours)) expect(d.scheduled[pos]?.[Number(h)] ?? 0).toBeGreaterThanOrEqual(n);
      }
    }
  });
  it("breaks: 30 unpaid minutes on shifts of 6h+, and paid hours match the template math", () => {
    for (const s of week.shifts) {
      const span = (s.endMin - s.startMin) / 60;
      expect(s.breakMinutes).toBe(span >= 6 ? 30 : 0);
      expect(s.paidHours).toBeCloseTo(paidHours(s), 6);
    }
  });
  it("never schedules a clopen or overtime, even for placeholders", () => {
    const byPerson = new Map<string, BuiltShift[]>();
    for (const s of week.shifts) byPerson.set(s.employeeName, [...(byPerson.get(s.employeeName) ?? []), s]);
    for (const [, list] of byPerson) {
      expect(list.reduce((a, s) => a + s.paidHours, 0)).toBeLessThanOrEqual(40);
      const sorted = list.sort((a, b) => a.date.localeCompare(b.date));
      expect(new Set(sorted.map((s) => s.date)).size).toBe(sorted.length); // one shift a day
      for (let i = 1; i < sorted.length; i++) {
        const gapDays = (Date.parse(sorted[i].date) - Date.parse(sorted[i - 1].date)) / 86_400_000;
        const rest = gapDays * 24 + sorted[i].startMin / 60 - sorted[i - 1].endMin / 60;
        expect(rest).toBeGreaterThanOrEqual(10);
      }
    }
  });
  it("warns about days that can't hit the target and explains the minimum-crew floor", () => {
    const slow = buildSchedule({ history, projection: { start: WEEK, days: 1, daily: { [WEEK]: 2500 } }, settings: { targetLaborPct: 0.25 } });
    expect(slow.days[0].status).toBe("over");
    expect(slow.days[0].floorPct!).toBeGreaterThan(0.25);
    expect(slow.warnings.join(" ")).toMatch(/minimum crew alone is .* can't be met/);
  });
  it("lets ratio overrides change the result (a tighter server ratio = fewer server hours)", () => {
    const base = week.shifts.filter((s) => s.position === "Server").reduce((a, s) => a + s.paidHours, 0);
    const tight = buildSchedule({ history, projection: { start: WEEK, days: 7, total: 95000 }, settings: { targetLaborPct: 0.27 }, overrides: [{ position: "Server", ratio: 20 }] });
    expect(tight.rules.find((r) => r.position === "Server")).toMatchObject({ ratio: 20, ratioSource: "override" });
    expect(tight.shifts.filter((s) => s.position === "Server").reduce((a, s) => a + s.paidHours, 0)).toBeLessThan(base);
    const noRunners = buildSchedule({ history, projection: { start: WEEK, days: 1, total: 12000 }, overrides: [{ position: "Food Runner", remove: true }] });
    expect(noRunners.shifts.some((s) => s.position === "Food Runner")).toBe(false);
  });
  it("closed days get no shifts; a month plan has weekly subtotals", () => {
    const month = buildSchedule({ history, projection: { start: "2026-12-01", days: 31, total: 450000 } });
    expect(month.days.find((d) => d.date === "2026-12-25")!.status).toBe("closed");
    expect(month.shifts.some((s) => s.date === "2026-12-25")).toBe(false);
    expect(month.weeks.map((w) => w.weekStart)).toEqual(["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]);
    expect(Math.round(month.weeks.reduce((a, w) => a + w.laborCost, 0))).toBe(Math.round(month.totals.laborCost));
  });
});

describe("roster assignment", () => {
  const emp = (id: string, name: string, role: string, extra: Partial<RosterEmployee> = {}): RosterEmployee => ({ id, name, role, department: "FOH", payType: "hourly", hourlyRate: 18, annualSalary: null, overtimeExempt: false, externalIds: {}, ...extra });
  const shift = (date: string, start: number, end: number, position = "Server"): BuiltShift => ({ date, position, department: "FOH", startMin: start * 60, endMin: end * 60, start: "", end: "", breakMinutes: 0, paidHours: end - start, hourlyRate: 17, cost: 17 * (end - start), employeeName: "", employeeId: null, placeholder: true });
  it("balances hours, never goes past 40h, and avoids clopens", () => {
    const roster = [emp("a", "Alex Rivera", "Server"), emp("b", "Blair Cedar", "server")];
    const shifts = [shift("2026-12-07", 16, 24), shift("2026-12-08", 9, 15), shift("2026-12-08", 16, 22)];
    const r = assignShifts(shifts, [], DEFAULT_SETTINGS, roster);
    const by = Object.fromEntries(r.shifts.map((s) => [`${s.date} ${s.startMin / 60}`, s.employeeName]));
    // Whoever closed Monday at midnight can't open Tuesday at 9 (9h rest < 10h).
    expect(by["2026-12-08 9"]).not.toBe(by["2026-12-07 16"]);
    expect(r.shifts.every((s) => !s.placeholder)).toBe(true);
    expect(r.shifts.find((s) => s.employeeName === "Alex Rivera")!.hourlyRate).toBe(18); // the employee's own rate
  });
  it("uses a TBD placeholder when the roster would go into overtime", () => {
    const roster = [emp("a", "Alex Rivera", "Server")];
    const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"];
    const r = assignShifts(days.map((d) => shift(d, 12, 20)), [], DEFAULT_SETTINGS, roster);
    expect(r.shifts.filter((s) => s.employeeName === "Alex Rivera")).toHaveLength(5);
    expect(r.shifts.filter((s) => s.placeholder).map((s) => s.employeeName)).toEqual(["TBD Server 1"]);
    expect(r.warnings.join(" ")).toMatch(/overtime/);
  });
  it("overtime-exempt managers can go past 40h", () => {
    const roster = [emp("m", "Morgan Pine", "Manager", { department: "MGMT", overtimeExempt: true, payType: "salary", annualSalary: 62400, hourlyRate: null })];
    const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
    const r = assignShifts(days.map((d) => shift(d, 10, 20, "Manager")), [], DEFAULT_SETTINGS, roster);
    expect(r.shifts.every((s) => s.employeeName === "Morgan Pine" && s.hourlyRate === 30)).toBe(true);
  });
  it("buildSchedule passes the roster through", () => {
    const roster = [emp("s1", "Alex Rivera", "Server"), emp("s2", "Blair Cedar", "Server"), emp("s3", "Casey Dunn", "Server")];
    const r = buildSchedule({ history, projection: { start: WEEK, days: 7, total: 95000 }, roster });
    const named = r.shifts.filter((s) => s.position === "Server" && !s.placeholder);
    expect(new Set(named.map((s) => s.employeeName))).toEqual(new Set(["Alex Rivera", "Blair Cedar", "Casey Dunn"]));
    for (const id of ["s1", "s2", "s3"]) expect(named.filter((s) => s.employeeId === id).reduce((a, s) => a + s.paidHours, 0)).toBeLessThanOrEqual(40);
  });
});

describe("export", () => {
  it("round-trips through the schedule upload (generic template)", () => {
    const csv = builderCsv(week.shifts);
    const p = parseScheduleCsv(csv);
    expect(p.format).toBe("generic");
    expect(p.errors).toEqual([]);
    expect(p.rows).toHaveLength(week.shifts.length);
    const hours = (xs: { start: string; end: string; breakMinutes: number }[]) => Math.round(xs.reduce((a, s) => a + paidHours(s), 0) * 100) / 100;
    expect(hours(p.rows)).toBeCloseTo(week.totals.laborHours, 1);
    const overnight = week.shifts.find((s) => s.endMin > 1440);
    if (overnight) expect(p.rows.find((r) => r.date === overnight.date && r.start === overnight.start && r.role === overnight.position)!.endsNextDay).toBe(true);
    expect(new Set(p.rows.map((r) => r.department))).toEqual(new Set(["FOH", "BOH", "MGMT"]));
  });
  it("converts to ScheduleShift rows and back to labor history", () => {
    const shifts = builtToScheduleShifts(week.shifts);
    expect(shifts[0]).toMatchObject({ role: week.shifts[0].position, start: week.shifts[0].start });
    const hist = shiftsToLaborHistory(shifts);
    expect(hist.reduce((a, r) => a + r.hours, 0)).toBeCloseTo(week.totals.laborHours, 1);
    expect(hist.reduce((a, r) => a + (r.laborCost ?? 0), 0)).toBeCloseTo(week.totals.laborCost, 0);
  });
});

describe("applyOverrides", () => {
  it("adds unknown positions and clamps values", () => {
    const out = applyOverrides([rule()], [{ position: "Sommelier", ratio: 80, driver: "sales" }, { position: "server", minOpen: -2, max: 0, minShiftHours: 0 }]);
    expect(out.find((r) => r.position === "Sommelier")).toMatchObject({ ratio: 80, driver: "sales", ratioSource: "override" });
    expect(out.find((r) => r.position === "Server")).toMatchObject({ minOpen: 0, max: 0, minShiftHours: 1 });
  });
});

describe("hours of service, state overtime and daypart adjustments", () => {
  // Sunday first. Closed Monday; Tuesday dinner only 5-10pm; split lunch/dinner on Wednesday; the rest 11-10.
  const allDay = { closed: false, windows: [{ open: 660, close: 1320 }] };
  const hoursOfService = [
    allDay,
    { closed: true, windows: [{ open: 660, close: 1320 }] },
    { closed: false, windows: [{ open: 1020, close: 1320 }] },
    { closed: false, windows: [{ open: 660, close: 870 }, { open: 1020, close: 1320 }] },
    allDay,
    allDay,
    allDay,
  ];
  const built = buildSchedule({ history, projection: { start: WEEK, days: 7, total: 95000 }, settings: { targetLaborPct: 0.27, hoursOfService } });

  it("closed days get no sales and no shifts; the week total lands on open days", () => {
    const mon = built.days.find((d) => d.date === WEEK)!;
    expect(mon.closed).toBe(true);
    expect(mon.sales).toBe(0);
    expect(built.shifts.some((s) => s.date === WEEK)).toBe(false);
    expect(built.totals.sales).toBeCloseTo(95000, 0);
  });
  it("a dinner-only day has no sales or demand before 5pm", () => {
    const tue = built.days.find((d) => d.date === addDays(WEEK, 1))!;
    expect(tue.open).toBe(17);
    expect(tue.hourly.filter((h) => h.hour < 17 && h.hour >= 4).every((h) => h.sales === 0)).toBe(true);
    const servers = built.shifts.filter((s) => s.date === tue.date && s.position === "Server");
    expect(Math.min(...servers.map((s) => s.startMin))).toBeGreaterThanOrEqual(15 * 60);
  });
  it("a split day has no sales between services and fewer servers in the gap than at lunch", () => {
    const wed = built.days.find((d) => d.date === addDays(WEEK, 2))!;
    expect(wed.hourly.filter((h) => h.hour === 15 || h.hour === 16).every((h) => h.sales === 0)).toBe(true);
    const at = (h: number) => (wed.headcount.Server?.[h] ?? 0);
    expect(at(16)).toBeLessThan(Math.max(at(12), at(19)));
  });
  it("a closed day with an amount is skipped with a warning", () => {
    const b = buildSchedule({ history, projection: { start: WEEK, days: 7, daily: { [WEEK]: 5000, [addDays(WEEK, 4)]: 12000 } }, settings: { hoursOfService } });
    expect(b.days[0].sales).toBe(0);
    expect(b.warnings.join(" ")).toMatch(/closed in your hours of service/);
  });
  it("California: shifts capped at 8 paid hours, no daily overtime, rule note shown", () => {
    const ca = buildSchedule({ history, projection: { start: WEEK, days: 7, total: 95000 }, settings: { otState: "CA" } });
    expect(Math.max(...ca.shifts.map((s) => s.paidHours))).toBeLessThanOrEqual(8);
    expect(ca.overtimeRule).toMatch(/California/);
    expect(ca.overtimePremium).toBe(0);
    // Federal default allows the longer manager shifts.
    expect(Math.max(...week.shifts.map((s) => s.paidHours))).toBeGreaterThan(8);
    expect(week.overtimeRule).toMatch(/40/);
  });
  it("California 7th-day rule: nobody on the roster is given a 7th straight day", () => {
    const roster: RosterEmployee[] = [{ id: "e1", name: "Ana", role: "Dishwasher", department: "BOH", hourlyRate: 18, overtimeExempt: false } as RosterEmployee];
    const rule1 = rule({ position: "Dishwasher", department: "BOH", minShiftHours: 4, maxShiftHours: 4 });
    const shifts: BuiltShift[] = Array.from({ length: 7 }, (_, i) => ({ date: addDays(WEEK, i), position: "Dishwasher", department: "BOH", startMin: 600, endMin: 840, start: "10:00", end: "14:00", breakMinutes: 0, paidHours: 4, hourlyRate: 18, cost: 72, employeeName: "", employeeId: null, placeholder: true }));
    const ca = assignShifts(shifts, [rule1], { ...DEFAULT_SETTINGS, otState: "CA" }, roster);
    expect(ca.shifts.filter((s) => s.employeeId === "e1")).toHaveLength(6);
    const wa = assignShifts(shifts, [rule1], { ...DEFAULT_SETTINGS, otState: "WA" }, roster);
    expect(wa.shifts.filter((s) => s.employeeId === "e1")).toHaveLength(7);
  });
  it("daypart amounts move sales between lunch and dinner and set the day total", () => {
    const fri = addDays(WEEK, 4);
    const b = buildSchedule({ history, projection: { start: WEEK, days: 7, total: 95000, dayparts: { [fri]: { am: 9000, pm: 6000 } } } });
    const d = b.days.find((x) => x.date === fri)!;
    expect(d.sales).toBeCloseTo(15000, 0);
    const lunch = d.hourly.filter((h) => h.hour >= 4 && h.hour < 16).reduce((a, h) => a + h.sales, 0);
    expect(lunch).toBeCloseTo(9000, -1);
  });
});
