/**
 * Overtime by state. Pure functions (no I/O, no clock reads), shared unchanged with the public demos.
 *
 * Everywhere: time-and-a-half after 40 hours in the workweek (federal FLSA).
 * Daily rules on top of that, applied automatically by the location's state:
 *   - California: 1.5x over 8 hours in a workday, 2x over 12; on the 7th consecutive workday of the
 *     workweek, 1.5x for the first 8 hours and 2x beyond 8.
 *   - Alaska: 1.5x over 8 hours in a day.
 *   - Nevada: 1.5x over 8 hours in a 24-hour period, only for employees paid under 1.5x the state
 *     minimum wage (worked per business day here; the minimum wage is editable).
 *   - Colorado: 1.5x over 12 hours in a workday or 12 consecutive hours (a single shift = one day here).
 * Daily and weekly overtime are never double counted: hours already paid as daily overtime do not count
 * toward the 40, and only regular hours past 40 become weekly overtime (the employee gets the greater).
 * Overtime-exempt (salaried) people are always straight time.
 */

export type DailyRule = {
  /** 1.5x after this many hours in a day (null = no daily rule). */
  otAfter: number | null;
  /** 2x after this many hours in a day (null = none). */
  dtAfter: number | null;
  /** California 7th consecutive workday rule. */
  seventhDay: boolean;
  /** Nevada: daily rule only when the hourly rate is under this multiple of the state minimum wage. */
  underMinWageMultiple: number | null;
};

export type StateRule = DailyRule & { code: string; name: string; weeklyAfter: number; note: string };

export type OtPolicy = {
  /** Two-letter state code (or "" / unknown = federal only). */
  state: string;
  /** State minimum wage, used by Nevada's daily rule. */
  minWage?: number | null;
};

export const WEEKLY_OT_HOURS = 40;
/** Nevada's minimum wage (one rate since July 2024). Editable in the settings. */
export const NV_DEFAULT_MIN_WAGE = 12;

export const US_STATES: { code: string; name: string }[] = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"], ["CO", "Colorado"], ["CT", "Connecticut"],
  ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
  ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"],
  ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"],
  ["NV", "Nevada"], ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"], ["NC", "North Carolina"],
  ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"], ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina"],
  ["SD", "South Dakota"], ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"], ["WA", "Washington"],
  ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
].map(([code, name]) => ({ code, name }));

const NONE: DailyRule = { otAfter: null, dtAfter: null, seventhDay: false, underMinWageMultiple: null };
const DAILY: Record<string, DailyRule & { note: string }> = {
  CA: { otAfter: 8, dtAfter: 12, seventhDay: true, underMinWageMultiple: null, note: "California: 1.5x over 8 hrs/day, 2x over 12 hrs/day, 7th straight workday 1.5x first 8 hrs and 2x after, plus 1.5x over 40 hrs/week." },
  AK: { otAfter: 8, dtAfter: null, seventhDay: false, underMinWageMultiple: null, note: "Alaska: 1.5x over 8 hrs/day, plus 1.5x over 40 hrs/week." },
  NV: { otAfter: 8, dtAfter: null, seventhDay: false, underMinWageMultiple: 1.5, note: "Nevada: 1.5x over 8 hrs in a 24-hr period for employees paid under 1.5x the state minimum wage, plus 1.5x over 40 hrs/week." },
  CO: { otAfter: 12, dtAfter: null, seventhDay: false, underMinWageMultiple: null, note: "Colorado: 1.5x over 12 hrs/day or 12 consecutive hrs, plus 1.5x over 40 hrs/week." },
};

export const normalizeState = (s: string | null | undefined): string => {
  const t = String(s ?? "").trim().toUpperCase();
  if (US_STATES.some((x) => x.code === t)) return t;
  const byName = US_STATES.find((x) => x.name.toUpperCase() === t);
  return byName ? byName.code : "";
};

/** The rule for a state. Unknown / blank = federal weekly-40 only. */
export function stateRule(state: string | null | undefined): StateRule {
  const code = normalizeState(state);
  const name = US_STATES.find((x) => x.code === code)?.name ?? "Federal";
  const d = DAILY[code];
  if (d) return { ...d, code, name, weeklyAfter: WEEKLY_OT_HOURS };
  return { ...NONE, code, name, weeklyAfter: WEEKLY_OT_HOURS, note: `${code ? name + ": " : ""}1.5x over 40 hrs/week (federal rule; no daily overtime).` };
}

/** One-line note for the UI, e.g. "Nevada: ... (applies under $18.00/hr)". */
export function ruleNote(p: OtPolicy): string {
  const r = stateRule(p.state);
  if (r.underMinWageMultiple) {
    const mw = p.minWage ?? NV_DEFAULT_MIN_WAGE;
    return `${r.note} Daily rule applies under $${(mw * r.underMinWageMultiple).toFixed(2)}/hr (1.5 x $${mw.toFixed(2)} minimum wage).`;
  }
  return r.note;
}

/** The daily thresholds that apply to someone at `rate` (Nevada depends on the rate). */
export function dailyRuleFor(p: OtPolicy, rate: number): DailyRule {
  const r = stateRule(p.state);
  if (r.underMinWageMultiple) {
    const mw = p.minWage ?? NV_DEFAULT_MIN_WAGE;
    if (!(rate < mw * r.underMinWageMultiple)) return NONE;
  }
  return { otAfter: r.otAfter, dtAfter: r.dtAfter, seventhDay: r.seventhDay, underMinWageMultiple: r.underMinWageMultiple };
}

/** Most paid hours one shift can have without daily overtime for someone at `rate` (Infinity = no daily cap). */
export function dailyCap(p: OtPolicy, rate: number): number {
  const d = dailyRuleFor(p, rate);
  return d.otAfter ?? Number.POSITIVE_INFINITY;
}

export type DayHours = { date: string; hours: number };
export type DayPay = { date: string; hours: number; regular: number; overtime: number; double: number; seventhDay: boolean };
export type WeekPay = {
  regular: number;
  overtime: number;
  double: number;
  hours: number;
  /** Straight-time cost of all hours. */
  baseCost: number;
  /** Extra cost: 0.5x rate per overtime hour, 1x per double-time hour. */
  premium: number;
  cost: number;
  days: DayPay[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const dayNum = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

export type WeekPayOptions = {
  exempt?: boolean;
  /** Regular hours already worked earlier in the same workweek (not in `days`). */
  priorRegularHours?: number;
  /** Consecutive workdays immediately before the first day in `days`, in the same workweek. */
  priorConsecutiveDays?: number;
  /** Length of the workweek for the 7th-day rule (always 7). */
};

/**
 * Pay one person's workweek. `days` are the person's days in ONE workweek (several shifts on a date are
 * summed). Daily rules first, then weekly: only regular hours count toward the 40.
 */
export function weekPay(days: DayHours[], rate: number, p: OtPolicy, opts: WeekPayOptions = {}): WeekPay {
  const byDate = new Map<string, number>();
  for (const d of days) if (d.hours > 0) byDate.set(d.date, (byDate.get(d.date) ?? 0) + d.hours);
  const dates = [...byDate.keys()].sort();
  const out: DayPay[] = [];
  const hoursAll = dates.reduce((a, d) => a + byDate.get(d)!, 0);
  if (opts.exempt) {
    for (const d of dates) out.push({ date: d, hours: r4(byDate.get(d)!), regular: r4(byDate.get(d)!), overtime: 0, double: 0, seventhDay: false });
    return { regular: r4(hoursAll), overtime: 0, double: 0, hours: r4(hoursAll), baseCost: r2(hoursAll * rate), premium: 0, cost: r2(hoursAll * rate), days: out };
  }
  const rule = dailyRuleFor(p, rate);
  let cumRegular = opts.priorRegularHours ?? 0;
  let streak = opts.priorConsecutiveDays ?? 0;
  let prev: number | null = null;
  for (const d of dates) {
    const h = byDate.get(d)!;
    const n = dayNum(d);
    streak = prev !== null && n === prev + 1 ? streak + 1 : prev === null ? streak + 1 : 1;
    prev = n;
    let reg = h;
    let ot = 0;
    let dt = 0;
    const seventh = rule.seventhDay && streak >= 7;
    if (seventh) {
      reg = 0;
      ot = Math.min(h, 8);
      dt = Math.max(0, h - 8);
    } else if (rule.otAfter !== null) {
      reg = Math.min(h, rule.otAfter);
      dt = rule.dtAfter !== null ? Math.max(0, h - rule.dtAfter) : 0;
      ot = h - reg - dt;
    }
    // Weekly: regular hours past 40 become overtime (never counted twice).
    if (cumRegular + reg > WEEKLY_OT_HOURS) {
      const over = Math.min(reg, cumRegular + reg - WEEKLY_OT_HOURS);
      reg -= over;
      ot += over;
    }
    cumRegular += reg;
    out.push({ date: d, hours: r4(h), regular: r4(reg), overtime: r4(ot), double: r4(dt), seventhDay: seventh });
  }
  const regular = out.reduce((a, x) => a + x.regular, 0);
  const overtime = out.reduce((a, x) => a + x.overtime, 0);
  const double = out.reduce((a, x) => a + x.double, 0);
  const baseCost = hoursAll * rate;
  const premium = overtime * rate * 0.5 + double * rate;
  return { regular: r4(regular), overtime: r4(overtime), double: r4(double), hours: r4(hoursAll), baseCost: r2(baseCost), premium: r2(premium), cost: r2(baseCost + premium), days: out };
}

/** True when adding `hours` on `date` to this person's week would create any overtime or double time. */
export function wouldCauseOvertime(existing: DayHours[], add: DayHours, rate: number, p: OtPolicy, opts: WeekPayOptions = {}): boolean {
  if (opts.exempt) return false;
  const before = weekPay(existing, rate, p, opts);
  const after = weekPay([...existing, add], rate, p, opts);
  return after.overtime + after.double > before.overtime + before.double + 1e-9;
}

/**
 * Where overtime starts within today's work, for hour-by-hour live views: 1.5x from `otAt` hours into
 * the day, 2x from `dtAt` (Infinity = never). Inputs are what the person already worked this workweek.
 */
export function otStartsAt(p: OtPolicy, rate: number, ctx: { weekRegularBefore?: number; consecutiveDaysBefore?: number; exempt?: boolean } = {}): { otAt: number; dtAt: number; reason: "none" | "daily" | "weekly" | "seventh" } {
  const INF = Number.POSITIVE_INFINITY;
  if (ctx.exempt) return { otAt: INF, dtAt: INF, reason: "none" };
  const rule = dailyRuleFor(p, rate);
  if (rule.seventhDay && (ctx.consecutiveDaysBefore ?? 0) >= 6) return { otAt: 0, dtAt: 8, reason: "seventh" };
  const daily = rule.otAfter ?? INF;
  const weekly = Math.max(0, WEEKLY_OT_HOURS - (ctx.weekRegularBefore ?? 0));
  const otAt = Math.min(daily, weekly);
  return { otAt, dtAt: rule.dtAfter ?? INF, reason: otAt === INF ? "none" : weekly < daily ? "weekly" : "daily" };
}

/** Pay multiplier for the hour that starts `k` hours into the day's work. */
export const multiplierAt = (k: number, t: { otAt: number; dtAt: number }) => (k >= t.dtAt ? 2 : k >= t.otAt ? 1.5 : 1);
