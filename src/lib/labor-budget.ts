/**
 * Suggested labor hours: the hours a day (or week) can carry and still meet BOTH the labor % target and
 * the sales-per-labor-hour (SPLH) target. Pure, shared with the demos.
 *
 *   hours allowed by labor %  = (sales x target % - fixed labor $) / average hourly rate
 *   hours allowed by SPLH     = sales / SPLH target
 *   suggested                 = the lower of the two (the binding constraint is reported)
 *
 * Salaried managers: when they are left out of the hour budget, their cost is "fixed labor $" (it still
 * counts toward labor %), the average rate is hourly staff only, and SPLH counts hourly hours only.
 */

export type BudgetTargets = { laborPct: number; splh: number };
export type Binding = "labor %" | "SPLH" | "closed";
export type DayBudget = {
  label: string;
  sales: number;
  laborDollars: number;
  byPct: number;
  bySplh: number;
  suggested: number;
  binding: Binding;
  scheduled: number | null;
  variance: number | null;
  status: "over" | "under" | "ok" | "closed" | "none";
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Hours-weighted average hourly rate. */
export function blendedRate(items: { hours: number; rate: number }[], fallback = 18): number {
  const h = items.reduce((a, x) => a + Math.max(0, x.hours), 0);
  if (h <= 0) return fallback;
  return r2(items.reduce((a, x) => a + Math.max(0, x.hours) * x.rate, 0) / h);
}

/** Over/under when the schedule is more than max(0.5 hr, 3%) from the suggestion. */
export function compareHours(suggested: number, scheduled: number): "over" | "under" | "ok" {
  const tol = Math.max(0.5, suggested * 0.03);
  const d = scheduled - suggested;
  return d > tol ? "over" : d < -tol ? "under" : "ok";
}

export function dayBudget(
  input: { label: string; sales: number; rate: number; fixedCost?: number; scheduled?: number | null; closed?: boolean },
  t: BudgetTargets,
): DayBudget {
  const sales = Math.max(0, input.sales);
  const closed = !!input.closed || sales <= 0;
  if (closed) {
    const sch = input.scheduled ?? null;
    return { label: input.label, sales, laborDollars: 0, byPct: 0, bySplh: 0, suggested: 0, binding: "closed", scheduled: sch, variance: sch, status: sch && sch > 0.5 ? "over" : "closed" };
  }
  const laborDollars = Math.max(0, sales * t.laborPct - (input.fixedCost ?? 0));
  const byPct = input.rate > 0 ? laborDollars / input.rate : 0;
  const bySplh = t.splh > 0 ? sales / t.splh : Number.POSITIVE_INFINITY;
  const suggested = Math.min(byPct, bySplh);
  const binding: Binding = byPct <= bySplh ? "labor %" : "SPLH";
  const sch = input.scheduled ?? null;
  return {
    label: input.label,
    sales: r2(sales),
    laborDollars: r2(laborDollars),
    byPct: r1(byPct),
    bySplh: r1(bySplh),
    suggested: r1(suggested),
    binding,
    scheduled: sch === null ? null : r1(sch),
    variance: sch === null ? null : r1(sch - suggested),
    status: sch === null ? "none" : compareHours(suggested, sch),
  };
}

/** A week: the sum of each day's suggestion (each day meets both targets, so the week does too). */
export function weekBudget(days: DayBudget[]): DayBudget & { pctBoundDays: number; splhBoundDays: number } {
  const open = days.filter((d) => d.binding !== "closed");
  const sum = (f: (d: DayBudget) => number) => days.reduce((a, d) => a + f(d), 0);
  const suggested = r1(sum((d) => d.suggested));
  const hasSched = days.some((d) => d.scheduled !== null);
  const scheduled = hasSched ? r1(sum((d) => d.scheduled ?? 0)) : null;
  const byPct = r1(sum((d) => d.byPct));
  const bySplh = r1(sum((d) => d.bySplh));
  const pctBoundDays = open.filter((d) => d.binding === "labor %").length;
  return {
    label: "Week",
    sales: r2(sum((d) => d.sales)),
    laborDollars: r2(sum((d) => d.laborDollars)),
    byPct,
    bySplh,
    suggested,
    binding: open.length === 0 ? "closed" : pctBoundDays >= open.length - pctBoundDays ? "labor %" : "SPLH",
    scheduled,
    variance: scheduled === null ? null : r1(scheduled - suggested),
    status: scheduled === null ? "none" : compareHours(suggested, scheduled),
    pctBoundDays,
    splhBoundDays: open.length - pctBoundDays,
  };
}

/** A default SPLH target: history's sales / hours when there is enough, else `fallback`. Rounded to $5. */
export function defaultSplhTarget(historySales: number, historyHours: number, fallback = 60): number {
  if (!(historySales > 0 && historyHours > 20)) return fallback;
  return Math.max(5, Math.round(historySales / historyHours / 5) * 5);
}

/* ------------------------------------------------- from a built schedule */

type BuiltDayLike = { date: string; closed: boolean; sales: number; laborHours: number; byDepartment: Partial<Record<string, { hours: number; cost: number }>> };
type BuiltShiftLike = { department: string; paidHours: number; hourlyRate: number };

/**
 * Hours budget per day and for the week from a Schedule Builder result (or anything shaped like it).
 * With `salariedManagers`, MGMT hours are left out of the hour budget, the average rate and SPLH, and
 * MGMT cost is fixed labor $ that comes off the labor % dollars first.
 */
export function budgetFromSchedule(
  days: BuiltDayLike[],
  shifts: BuiltShiftLike[],
  t: BudgetTargets & { salariedManagers?: boolean; label?: (date: string) => string },
): { days: DayBudget[]; week: ReturnType<typeof weekBudget>; rate: number } {
  const counted = t.salariedManagers ? shifts.filter((s) => s.department !== "MGMT") : shifts;
  const rate = blendedRate(counted.map((s) => ({ hours: s.paidHours, rate: s.hourlyRate })));
  const out = days.map((d) => {
    const mg = d.byDepartment.MGMT ?? { hours: 0, cost: 0 };
    return dayBudget(
      { label: t.label ? t.label(d.date) : d.date, sales: d.sales, rate, fixedCost: t.salariedManagers ? mg.cost : 0, scheduled: t.salariedManagers ? d.laborHours - mg.hours : d.laborHours, closed: d.closed },
      t,
    );
  });
  return { days: out, week: weekBudget(out), rate };
}
