import { describe, expect, it } from "vitest";
import {
  businessDay,
  dailySummary,
  defaultRateForRole,
  elapsedPaidHours,
  endsNextDay,
  hourLabel,
  hourlyCoverage,
  inferDepartment,
  matchEmployee,
  mergeSuggestions,
  nameKey,
  normalizeDepartment,
  paidHours,
  resolveRate,
  salaryToHourly,
  scheduleVsForecast,
  shiftSpan,
  weekDates,
  weekStartOf,
  weeklyOvertime,
  type RosterEmployee,
  type ScheduleShift,
} from "./schedule";

let n = 0;
const shift = (o: Partial<ScheduleShift> & { start: string; end: string }): ScheduleShift => ({
  employeeKey: `e${++n}`,
  employeeName: "Pat",
  role: "Server",
  department: "FOH",
  date: "2026-12-02",
  breakMinutes: 0,
  hourlyRate: 20,
  ...o,
});

describe("time helpers", () => {
  it("handles shifts that cross midnight", () => {
    expect(endsNextDay("17:00", "01:00")).toBe(true);
    expect(endsNextDay("09:00", "17:00")).toBe(false);
    expect(shiftSpan({ start: "17:00", end: "01:00" })).toEqual({ startMin: 1020, endMin: 1500 });
    expect(paidHours({ start: "17:00", end: "01:00", breakMinutes: 30 })).toBe(7.5);
    expect(paidHours({ start: "11:00", end: "19:00", breakMinutes: 0 })).toBe(8);
  });
  it("finds the week and the business day", () => {
    expect(weekStartOf("2026-12-02")).toBe("2026-11-30"); // Wed -> Monday
    expect(weekStartOf("2026-12-06")).toBe("2026-11-30"); // Sunday belongs to the Monday week
    expect(weekStartOf("2026-12-06", 0)).toBe("2026-12-06");
    expect(weekDates("2026-11-30")).toHaveLength(7);
    expect(businessDay("2026-12-03", 30)).toEqual({ date: "2026-12-02", minutes: 1470 });
    expect(businessDay("2026-12-03", 5 * 60)).toEqual({ date: "2026-12-03", minutes: 300 });
  });
  it("formats hour labels", () => {
    expect([0, 11, 12, 13, 24, 25].map(hourLabel)).toEqual(["12am", "11am", "12pm", "1pm", "12am", "1am"]);
  });
  it("counts elapsed paid hours, including a shift still running after midnight", () => {
    const s = shift({ start: "17:00", end: "01:00" });
    expect(elapsedPaidHours(s, "2026-12-02", 21 * 60)).toBe(4);
    expect(elapsedPaidHours(s, "2026-12-02", 16 * 60)).toBe(0);
    expect(elapsedPaidHours(s, "2026-12-03", 30)).toBe(7.5); // next day 00:30: still going
    expect(elapsedPaidHours(s, "2026-12-03", 60 + 1)).toBe(8);
    expect(elapsedPaidHours(s, "2026-12-01", 600)).toBe(0); // future shift
  });
});

describe("departments, roles and wages", () => {
  it("infers a department from a role title", () => {
    expect(inferDepartment("Line Cook")).toBe("BOH");
    expect(inferDepartment("Dishwasher")).toBe("BOH");
    expect(inferDepartment("Server")).toBe("FOH");
    expect(inferDepartment("Bartender")).toBe("FOH");
    expect(inferDepartment("General Manager")).toBe("MGMT");
    expect(inferDepartment("Kitchen Manager")).toBe("MGMT");
    expect(inferDepartment("Wizard")).toBeNull();
  });
  it("normalizes a department column", () => {
    expect(normalizeDepartment("Front of House")).toBe("FOH");
    expect(normalizeDepartment("kitchen")).toBe("BOH");
    expect(normalizeDepartment("Management")).toBe("MGMT");
    expect(normalizeDepartment("")).toBeNull();
    expect(normalizeDepartment("Sous Chef")).toBe("BOH");
  });
  it("prefers the org's role default over the built-in estimate", () => {
    expect(defaultRateForRole("server", [{ role: "Server", hourlyRate: 17.5 }])).toEqual({ rate: 17.5, source: "role_default" });
    expect(defaultRateForRole("Server")).toEqual({ rate: 20, source: "builtin_default" });
    expect(defaultRateForRole("Wizard")).toBeNull();
  });
  const emp = (o: Partial<RosterEmployee> = {}): RosterEmployee => ({ id: "1", name: "Pat Quinn", role: "Server", department: "FOH", payType: "hourly", hourlyRate: 22, annualSalary: null, overtimeExempt: false, externalIds: {}, ...o });
  it("resolves a rate: file, then employee, then salary, then role default", () => {
    expect(resolveRate({ fileRate: 25, employee: emp(), role: "Server" })).toEqual({ rate: 25, source: "file" });
    expect(resolveRate({ fileRate: null, employee: emp(), role: "Server" })).toEqual({ rate: 22, source: "employee" });
    expect(resolveRate({ fileRate: null, employee: emp({ payType: "salary", annualSalary: 83200, hourlyRate: null }), role: "Manager" })).toEqual({ rate: 40, source: "employee" });
    expect(resolveRate({ fileRate: null, employee: emp({ hourlyRate: null }), role: "Server", roleDefaults: [{ role: "Server", hourlyRate: 18 }] })).toEqual({ rate: 18, source: "role_default" });
    expect(resolveRate({ fileRate: null, role: "Wizard" })).toEqual({ rate: 0, source: "missing" });
    expect(salaryToHourly(104000)).toBe(50);
  });
  it("matches employees by external id, then name regardless of order or punctuation", () => {
    const roster = [emp({ id: "1", name: "Pat Quinn", externalIds: { "7shifts": "9001" } }), emp({ id: "2", name: "Sam Lee" })];
    expect(matchEmployee(roster, "Whoever", "9001")).toMatchObject({ kind: "match", employee: { id: "1" } });
    expect(matchEmployee(roster, "Quinn, Pat")).toMatchObject({ kind: "match", employee: { id: "1" } });
    expect(matchEmployee(roster, "  sam  LEE ")).toMatchObject({ kind: "match", employee: { id: "2" } });
    expect(matchEmployee(roster, "Alex Kim")).toEqual({ kind: "none" });
    expect(matchEmployee([...roster, emp({ id: "3", name: "Sam Lee" })], "Sam Lee").kind).toBe("ambiguous");
    expect(nameKey("O'Neil, Jo-Ann")).toBe(nameKey("Jo-Ann O'Neil"));
  });
});

describe("hourlyCoverage", () => {
  it("counts people, labor hours and cost per hour, by department", () => {
    const shifts = [
      shift({ employeeKey: "a", start: "11:00", end: "15:00", hourlyRate: 20 }),
      shift({ employeeKey: "b", start: "12:30", end: "15:00", hourlyRate: 30, department: "BOH", role: "Cook" }),
    ];
    const c = hourlyCoverage(shifts, "2026-12-02");
    expect(c.map((x) => x.hour)).toEqual([11, 12, 13, 14]);
    const h12 = c.find((x) => x.hour === 12)!;
    expect(h12.people).toBe(2);
    expect(h12.laborHours).toBe(1.5); // a: 1h, b: 0.5h
    expect(h12.cost).toBe(35); // 20 + 15
    expect(h12.byDept.FOH.people).toBe(1);
    expect(h12.byDept.BOH).toEqual({ people: 1, laborHours: 0.5, cost: 15 });
    expect(h12.byDept.MGMT.people).toBe(0);
    expect(c.find((x) => x.hour === 11)!.people).toBe(1);
  });
  it("runs past midnight into hours 24+ and ignores other dates", () => {
    const shifts = [shift({ start: "22:00", end: "02:00" }), shift({ start: "10:00", end: "12:00", date: "2026-12-03" })];
    const c = hourlyCoverage(shifts, "2026-12-02");
    expect(c.map((x) => x.hour)).toEqual([22, 23, 24, 25]);
  });
  it("spreads an unpaid break across the shift", () => {
    const c = hourlyCoverage([shift({ start: "10:00", end: "14:00", breakMinutes: 60 })], "2026-12-02");
    expect(c.reduce((s, x) => s + x.laborHours, 0)).toBeCloseTo(3, 5);
    expect(c[0].laborHours).toBe(0.75);
  });
  it("hourly cost adds up to the shift cost", () => {
    const shifts = [shift({ start: "11:15", end: "19:45", breakMinutes: 30, hourlyRate: 23.5 }), shift({ start: "16:00", end: "00:30", hourlyRate: 31 })];
    const total = hourlyCoverage(shifts, "2026-12-02").reduce((s, x) => s + x.cost, 0);
    const expected = paidHours(shifts[0]) * 23.5 + paidHours(shifts[1]) * 31;
    expect(total).toBeCloseTo(expected, 1);
  });
});

describe("dailySummary", () => {
  it("totals hours, cost and people by day and department", () => {
    const shifts = [
      shift({ employeeKey: "a", start: "11:00", end: "19:00", date: "2026-12-02", hourlyRate: 20 }),
      shift({ employeeKey: "a", start: "11:00", end: "19:00", date: "2026-12-03", hourlyRate: 20 }),
      shift({ employeeKey: "b", start: "12:00", end: "20:00", date: "2026-12-02", department: "BOH", hourlyRate: 30 }),
    ];
    const [d1, d2, d3] = dailySummary(shifts, ["2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(d1).toMatchObject({ shifts: 2, people: 2, laborHours: 16, cost: 400 });
    expect(d1.byDept.BOH).toEqual({ shifts: 1, laborHours: 8, cost: 240 });
    expect(d2).toMatchObject({ shifts: 1, laborHours: 8, cost: 160 });
    expect(d3).toMatchObject({ shifts: 0, laborHours: 0, cost: 0 });
  });
});

describe("weeklyOvertime", () => {
  const week = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"];
  const longWeek = (key: string, days: number, hoursPerDay: number, extra: Partial<ScheduleShift> = {}) =>
    week.slice(0, days).map((date) => shift({ employeeKey: key, employeeName: key, date, start: "10:00", end: `${String(10 + hoursPerDay).padStart(2, "0")}:00`, ...extra }));
  it("flags people scheduled over the line, near it, and ok", () => {
    const shifts = [...longWeek("over", 6, 8), ...longWeek("near", 5, 8, {}), ...longWeek("ok", 4, 8)];
    shifts.push(shift({ employeeKey: "near", employeeName: "near", date: "2026-12-06", start: "10:00", end: "11:00" })); // 41? no: 40 + 1
    const rows = weeklyOvertime(shifts, { weekOf: "2026-12-02" });
    const by = Object.fromEntries(rows.map((r) => [r.employeeKey, r]));
    expect(by.over).toMatchObject({ scheduledHours: 48, projectedHours: 48, overtimeHours: 8, status: "over" });
    expect(by.over.premiumCost).toBe(80); // 8h x $20 x 0.5
    expect(by.near.projectedHours).toBe(41);
    expect(by.near.status).toBe("over");
    expect(by.ok).toMatchObject({ projectedHours: 32, status: "ok", overtimeHours: 0 });
    expect(rows[0].employeeKey).toBe("over");
  });
  it("marks 'near' within the warning window", () => {
    const rows = weeklyOvertime(longWeek("p", 5, 7.6, {}).map((s) => ({ ...s, end: "17:36" })), { weekOf: "2026-12-02" });
    expect(rows[0].projectedHours).toBe(38);
    expect(rows[0].status).toBe("near");
  });
  it("only counts the requested week and keeps salaried staff exempt", () => {
    const other = shift({ employeeKey: "x", date: "2026-12-10", start: "08:00", end: "20:00" });
    const mgr = longWeek("mgr", 6, 9, { overtimeExempt: true });
    const rows = weeklyOvertime([other, ...mgr], { weekOf: "2026-12-02" });
    expect(rows.find((r) => r.employeeKey === "x")).toBeUndefined();
    expect(rows[0]).toMatchObject({ employeeKey: "mgr", status: "exempt", overtimeHours: 0, premiumCost: 0 });
  });
  it("uses worked-so-far plus what is still scheduled", () => {
    const shifts = longWeek("p", 6, 8); // 48 scheduled; Mon-Sat
    // It is Wednesday 2pm. The schedule says 2 full days done + 4h of Wednesday = 20h. They actually worked 26h.
    const rows = weeklyOvertime(shifts, { weekOf: "2026-12-02", worked: { p: 26 }, now: { date: "2026-12-02", minutes: 14 * 60 } });
    // ahead = 48 - 20 = 28, so projected = 54
    expect(rows[0]).toMatchObject({ workedHours: 26, projectedHours: 54, overtimeHours: 14, status: "over" });
  });
});

describe("weeklyOvertime with a state policy", () => {
  const days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"];
  const tens = days.map((date) => shift({ employeeKey: "t", employeeName: "t", date, start: "10:00", end: "20:00", hourlyRate: 20 }));
  it("California counts daily overtime even under 40 a week", () => {
    const fed = weeklyOvertime(tens, { weekOf: "2026-12-02", policy: { state: "WA" } });
    expect(fed[0]).toMatchObject({ projectedHours: 40, overtimeHours: 0, status: "near" });
    const ca = weeklyOvertime(tens, { weekOf: "2026-12-02", policy: { state: "CA" } });
    expect(ca[0]).toMatchObject({ overtimeHours: 8, premiumCost: 80, status: "over", doubleTimeHours: 0 });
  });
  it("exempt stays exempt under a state policy", () => {
    const ca = weeklyOvertime(tens.map((s) => ({ ...s, overtimeExempt: true })), { weekOf: "2026-12-02", policy: { state: "CA" } });
    expect(ca[0]).toMatchObject({ status: "exempt", overtimeHours: 0 });
  });
});

describe("scheduleVsForecast", () => {
  // Eleven hours of dinner service, 4 staff all night at $25/h; $100 SPLH target at 25%.
  const flat = (sales: number, hours = [17, 18, 19, 20, 21]) => hours.map((hour) => ({ hour, sales, share: 0 }));
  const crew = (count: number, start = "17:00", end = "22:00") =>
    Array.from({ length: count }, (_, i) => shift({ employeeKey: `c${i}`, employeeName: `c${i}`, start, end, hourlyRate: 25 }));
  const targets = { targetLaborPct: 0.25, targetSplh: 100 };

  it("is quiet when staffing matches the forecast", () => {
    const r = scheduleVsForecast(crew(4), "2026-12-02", flat(400), targets);
    expect(r.hours.every((h) => h.status === "ok")).toBe(true);
    expect(r.suggestions).toEqual([]);
    expect(r.laborPct).toBeCloseTo(0.25, 5);
    expect(r.varianceDollars).toBe(0);
    expect(r.splh).toBe(100);
  });
  it("flags overstaffed hours and suggests a cut, never below the minimum", () => {
    const r = scheduleVsForecast(crew(6), "2026-12-02", flat(300), targets);
    // needed = 3 labor hours/hour, have 6 -> cut up to 3
    expect(r.hours[0]).toMatchObject({ status: "over", change: 3, dollars: 75 });
    expect(r.overHours).toBe(5);
    expect(r.suggestions).toHaveLength(1);
    expect(r.suggestions[0]).toMatchObject({ kind: "cut", fromHour: 17, toHour: 22, people: 3, dollars: 375 });
    expect(r.suggestions[0].text).toBe("Cut 3 FOH from 5pm to 10pm, saving about $375");
    const slow = scheduleVsForecast(crew(4), "2026-12-02", flat(60), targets); // needed 0.6: floor(surplus)=3 but min people 2
    expect(slow.hours[0].change).toBe(2);
    const floor = scheduleVsForecast(crew(2), "2026-12-02", flat(60), targets);
    expect(floor.hours.every((h) => h.status === "ok")).toBe(true);
  });
  it("flags understaffed hours and suggests an add", () => {
    const r = scheduleVsForecast(crew(3), "2026-12-02", [{ hour: 18, sales: 700, share: 0 }, ...flat(300).filter((h) => h.hour !== 18)], targets);
    const h18 = r.hours.find((h) => h.hour === 18)!;
    expect(h18).toMatchObject({ status: "under", change: 4, neededHours: 7 });
    expect(h18.dollars).toBe(100);
    expect(r.suggestions.find((s) => s.kind === "add")).toMatchObject({ fromHour: 18, toHour: 19, people: 4, department: null, text: "Add 4 people from 6pm to 7pm, about $100 more labor" });
    expect(r.underHours).toBe(1);
  });
  it("mentions the peak when one hour in a run needs more than the rest", () => {
    const hours = [
      { hour: 14, status: "over", change: 2, dollars: 40, department: "FOH" },
      { hour: 15, status: "over", change: 5, dollars: 100, department: "FOH" },
      { hour: 16, status: "over", change: 2, dollars: 40, department: "FOH" },
    ] as never;
    expect(mergeSuggestions(hours)[0].text).toBe("Cut 2 FOH from 2pm to 5pm (5 at 3pm), saving about $120");
  });
  it("ignores small gaps inside the tolerance and treats no-sales hours as prep", () => {
    const r = scheduleVsForecast(crew(4, "15:00", "22:00"), "2026-12-02", flat(380), targets); // 3.8 needed vs 4: fine
    expect(r.hours.find((h) => h.hour === 18)!.status).toBe("ok");
    expect(r.hours.find((h) => h.hour === 15)).toMatchObject({ status: "prep", change: 0, laborPct: null });
  });
  it("derives the SPLH target from the average rate and the labor target", () => {
    const r = scheduleVsForecast(crew(4), "2026-12-02", flat(400), { targetLaborPct: 0.25 });
    expect(r.targets.targetSplh).toBe(100);
  });
  it("includes forecast hours with nobody scheduled as understaffed", () => {
    const r = scheduleVsForecast(crew(2, "17:00", "19:00"), "2026-12-02", flat(400), targets);
    expect(r.hours.find((h) => h.hour === 20)).toMatchObject({ people: 0, status: "under", change: 4 });
  });
  it("merges only consecutive hours of the same kind", () => {
    const hrs = [17, 18, 20].map((hour) => ({ hour, forecastSales: 0, people: 4, laborHours: 4, laborCost: 100, laborPct: 0.5, splh: 50, neededHours: 1, status: "over" as const, change: 2, dollars: 50, department: "FOH" as const }));
    const s = mergeSuggestions(hrs);
    expect(s.map((x) => [x.fromHour, x.toHour])).toEqual([[17, 19], [20, 21]]);
    expect(s[0]).toMatchObject({ people: 2, dollars: 100 });
  });
  it("handles a day with no schedule or no forecast", () => {
    const none = scheduleVsForecast([], "2026-12-02", flat(300), targets);
    expect(none.scheduledCost).toBe(0);
    expect(none.underHours).toBe(5);
    const noForecast = scheduleVsForecast(crew(3), "2026-12-02", [], targets);
    expect(noForecast.laborPct).toBeNull();
    expect(noForecast.hours.every((h) => h.status === "prep")).toBe(true);
  });
});
