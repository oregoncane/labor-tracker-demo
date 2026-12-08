import { describe, expect, it } from "vitest";
import { blendedRate, budgetFromSchedule, compareHours, dayBudget, defaultSplhTarget, weekBudget } from "./labor-budget";

describe("labor hours budget", () => {
  it("takes the lower of the labor % and SPLH hours", () => {
    // $6,000 at 28% = $1,680 / $21 = 80 hrs; SPLH $60 -> 100 hrs: labor % binds.
    const d = dayBudget({ label: "Fri", sales: 6000, rate: 21, scheduled: 90 }, { laborPct: 0.28, splh: 60 });
    expect(d).toMatchObject({ byPct: 80, bySplh: 100, suggested: 80, binding: "labor %", variance: 10, status: "over" });
    // Cheap labor: SPLH binds.
    const s = dayBudget({ label: "Sat", sales: 6000, rate: 14, scheduled: 98 }, { laborPct: 0.28, splh: 60 });
    expect(s).toMatchObject({ suggested: 100, binding: "SPLH", status: "ok" });
  });
  it("salaried managers come off the dollars first", () => {
    const d = dayBudget({ label: "Mon", sales: 3000, rate: 20, fixedCost: 240 }, { laborPct: 0.3, splh: 50 });
    expect(d.byPct).toBe(33);
    expect(d.suggested).toBe(33);
  });
  it("closed days and the week", () => {
    const c = dayBudget({ label: "Mon", sales: 0, rate: 20, scheduled: 0, closed: true }, { laborPct: 0.3, splh: 50 });
    expect(c.status).toBe("closed");
    const w = weekBudget([
      dayBudget({ label: "a", sales: 6000, rate: 21, scheduled: 70 }, { laborPct: 0.28, splh: 60 }),
      dayBudget({ label: "b", sales: 6000, rate: 14, scheduled: 100 }, { laborPct: 0.28, splh: 60 }),
      c,
    ]);
    expect(w).toMatchObject({ suggested: 180, scheduled: 170, pctBoundDays: 1, splhBoundDays: 1, status: "under" });
  });
  it("helpers", () => {
    expect(blendedRate([{ hours: 10, rate: 20 }, { hours: 30, rate: 16 }])).toBe(17);
    expect(blendedRate([])).toBe(18);
    expect(compareHours(100, 102)).toBe("ok");
    expect(compareHours(100, 110)).toBe("over");
    expect(defaultSplhTarget(100000, 1500)).toBe(65);
    expect(defaultSplhTarget(0, 0, 60)).toBe(60);
  });
});

describe("budgetFromSchedule", () => {
  const days = [
    { date: "2026-12-11", closed: false, sales: 10000, laborHours: 120, byDepartment: { MGMT: { hours: 20, cost: 800 }, FOH: { hours: 60, cost: 1200 }, BOH: { hours: 40, cost: 1000 } } },
    { date: "2026-12-14", closed: true, sales: 0, laborHours: 0, byDepartment: { MGMT: { hours: 0, cost: 0 } } },
  ];
  const shifts = [
    { department: "MGMT", paidHours: 20, hourlyRate: 40 },
    { department: "FOH", paidHours: 60, hourlyRate: 20 },
    { department: "BOH", paidHours: 40, hourlyRate: 25 },
  ];
  it("counts everyone by default", () => {
    const b = budgetFromSchedule(days, shifts, { laborPct: 0.3, splh: 60 });
    expect(b.rate).toBe(25);
    expect(b.days[0]).toMatchObject({ byPct: 120, bySplh: 166.7, suggested: 120, scheduled: 120, status: "ok" });
    expect(b.week).toMatchObject({ suggested: 120, scheduled: 120 });
  });
  it("salaried managers: fixed $, hourly-only rate and hours", () => {
    const b = budgetFromSchedule(days, shifts, { laborPct: 0.3, splh: 60, salariedManagers: true });
    expect(b.rate).toBe(22);
    expect(b.days[0]).toMatchObject({ byPct: 100, scheduled: 100, suggested: 100 });
  });
});
