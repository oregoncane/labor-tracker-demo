/**
 * Suggested labor hours: the hours a day (or week) can carry and still meet the labor % target AND a
 * productivity target, either sales per labor hour (SPLH) or labor hours per guest (or both). Pure,
 * shared with the demos.
 *
 *   hours allowed by labor %        = (sales x target % - fixed labor $) / average hourly rate
 *   hours allowed by SPLH           = sales / SPLH target
 *   hours allowed by labor hrs/guest = guests x labor-hours-per-guest target
 *   suggested                       = the lowest of the ones in use (the binding constraint is reported)
 *
 * Salaried managers: when they are left out of the hour budget, their cost is "fixed labor $" (it still
 * counts toward labor %), the average rate is hourly staff only, and SPLH counts hourly hours only.
 */

/** Which productivity target(s) sit next to labor %: SPLH, labor hours per guest, or both. */
export type ProductivityTarget = "splh" | "hpg" | "both";
export type BudgetTargets = { laborPct: number; splh: number; hoursPerGuest?: number | null; productivity?: ProductivityTarget };
export type Binding = "labor %" | "SPLH" | "hrs/guest" | "closed";

export const usesSplh = (t: Pick<BudgetTargets, "productivity">) => (t.productivity ?? "splh") !== "hpg";
export const usesHpg = (t: Pick<BudgetTargets, "productivity" | "hoursPerGuest">) => (t.productivity ?? "splh") !== "splh" && (t.hoursPerGuest ?? 0) > 0;
/** The SPLH a labor-hours-per-guest target works out to at this average check (sales / guests). */
export const splhEquivalent = (sales: number, guests: number, hoursPerGuest: number) => (guests > 0 && hoursPerGuest > 0 ? sales / guests / hoursPerGuest : null);
export type DayBudget = {
  label: string;
  sales: number;
  laborDollars: number;
  byPct: number;
  bySplh: number;
  /** Guests (forecast covers) and the hours guests x labor-hours-per-guest allows (null when not used). */
  guests: number;
  byHpg: number | null;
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
  input: { label: string; sales: number; rate: number; fixedCost?: number; scheduled?: number | null; closed?: boolean; guests?: number },
  t: BudgetTargets,
): DayBudget {
  const sales = Math.max(0, input.sales);
  const closed = !!input.closed || sales <= 0;
  if (closed) {
    const sch = input.scheduled ?? null;
    return { label: input.label, sales, laborDollars: 0, byPct: 0, bySplh: 0, guests: input.guests ?? 0, byHpg: null, suggested: 0, binding: "closed", scheduled: sch, variance: sch, status: sch && sch > 0.5 ? "over" : "closed" };
  }
  const laborDollars = Math.max(0, sales * t.laborPct - (input.fixedCost ?? 0));
  const byPct = input.rate > 0 ? laborDollars / input.rate : 0;
  const bySplh = usesSplh(t) && t.splh > 0 ? sales / t.splh : Number.POSITIVE_INFINITY;
  const guests = Math.max(0, input.guests ?? 0);
  const byHpg = usesHpg(t) ? guests * (t.hoursPerGuest ?? 0) : null;
  const options: { binding: Binding; hours: number }[] = [{ binding: "labor %", hours: byPct }, { binding: "SPLH", hours: bySplh }];
  if (byHpg !== null) options.push({ binding: "hrs/guest", hours: byHpg });
  // Ties go to labor %, then SPLH.
  const best = options.reduce((a, o) => (o.hours < a.hours - 1e-9 ? o : a));
  const suggested = best.hours;
  const binding: Binding = best.binding;
  const sch = input.scheduled ?? null;
  return {
    label: input.label,
    sales: r2(sales),
    laborDollars: r2(laborDollars),
    byPct: r1(byPct),
    bySplh: r1(Number.isFinite(bySplh) ? bySplh : 0),
    guests: r1(guests),
    byHpg: byHpg === null ? null : r1(byHpg),
    suggested: r1(suggested),
    binding,
    scheduled: sch === null ? null : r1(sch),
    variance: sch === null ? null : r1(sch - suggested),
    status: sch === null ? "none" : compareHours(suggested, sch),
  };
}

/** A week: the sum of each day's suggestion (each day meets both targets, so the week does too). */
export function weekBudget(days: DayBudget[]): DayBudget & { pctBoundDays: number; splhBoundDays: number; hpgBoundDays: number } {
  const open = days.filter((d) => d.binding !== "closed");
  const sum = (f: (d: DayBudget) => number) => days.reduce((a, d) => a + f(d), 0);
  const suggested = r1(sum((d) => d.suggested));
  const hasSched = days.some((d) => d.scheduled !== null);
  const scheduled = hasSched ? r1(sum((d) => d.scheduled ?? 0)) : null;
  const byPct = r1(sum((d) => d.byPct));
  const bySplh = r1(sum((d) => d.bySplh));
  const pctBoundDays = open.filter((d) => d.binding === "labor %").length;
  const hpgBoundDays = open.filter((d) => d.binding === "hrs/guest").length;
  const splhBoundDays = open.length - pctBoundDays - hpgBoundDays;
  const counts: [Binding, number][] = [["labor %", pctBoundDays], ["SPLH", splhBoundDays], ["hrs/guest", hpgBoundDays]];
  const weekBinding = counts.reduce((a, c) => (c[1] > a[1] ? c : a))[0];
  return {
    label: "Week",
    sales: r2(sum((d) => d.sales)),
    laborDollars: r2(sum((d) => d.laborDollars)),
    byPct,
    bySplh,
    suggested,
    binding: open.length === 0 ? "closed" : weekBinding,
    scheduled,
    variance: scheduled === null ? null : r1(scheduled - suggested),
    status: scheduled === null ? "none" : compareHours(suggested, scheduled),
    guests: r1(sum((d) => d.guests)),
    byHpg: days.some((d) => d.byHpg !== null) ? r1(sum((d) => d.byHpg ?? 0)) : null,
    pctBoundDays,
    splhBoundDays,
    hpgBoundDays,
  };
}

/** A default SPLH target: history's sales / hours when there is enough, else `fallback`. Rounded to $5. */
export function defaultSplhTarget(historySales: number, historyHours: number, fallback = 60): number {
  if (!(historySales > 0 && historyHours > 20)) return fallback;
  return Math.max(5, Math.round(historySales / historyHours / 5) * 5);
}

/* ------------------------------------------------- from a built schedule */

type BuiltDayLike = { date: string; closed: boolean; sales: number; guests?: number; laborHours: number; byDepartment: Partial<Record<string, { hours: number; cost: number }>> };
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
      { label: t.label ? t.label(d.date) : d.date, sales: d.sales, guests: d.guests, rate, fixedCost: t.salariedManagers ? mg.cost : 0, scheduled: t.salariedManagers ? d.laborHours - mg.hours : d.laborHours, closed: d.closed },
      t,
    );
  });
  return { days: out, week: weekBudget(out), rate };
}
