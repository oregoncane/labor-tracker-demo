/**
 * Schedule Builder: projected sales in, a recommended schedule out. Pure functions (no I/O, no clock reads),
 * shared unchanged with the browser-only public demo.
 *
 * PIPELINE
 *   1. Spread the projection. A week/month total (or per-day amounts) is spread across days with the sales
 *      forecast (lib/forecast.ts: weekday level, seasonality, holidays aligned by holiday, closed days) and
 *      across hours with the historical hourly curve for that weekday. Per-day amounts are used as given.
 *   2. Guests per hour = hourly sales / average check for that daypart (from history: hourly covers when the
 *      file had them, else each day's check).
 *   3. Staffing ratios per position are learned from history on WELL-RUN days only (days whose labor % met
 *      the target): e.g. guests per server per hour, covers per line cook per hour, sales per bartender per
 *      hour, guest arrivals per host, covers per dishwasher. Busy hours only, so minimum-staffed quiet hours
 *      do not drag the ratio down. Every ratio can be overridden.
 *   4. Hourly headcount = driver / ratio (rounded up past a small slack), floored by minimums (open/close
 *      crew, at least one manager), capped by a maximum. Worked in 30-minute slots: people come in
 *      `rampMinutes` before the curve rises and cuts are staggered (at most N per half hour) after a rush.
 *   5. Headcount becomes shifts per position (min/max length, staggered starts), then shifts are given to
 *      roster employees by role (fewest hours first, never past 40h/week, no clopen: at least `minRestHours`
 *      between a close and the next open) or to "TBD <Position> n" placeholders under the same rules.
 *   6. Labor $, hours, labor % vs target and SPLH per day and in total, with warnings where the target
 *      cannot be met (e.g. the minimum crew alone is over target on a slow day).
 *   7. Exported as the generic schedule CSV, so it round-trips through the schedule upload.
 */
import { toCsv } from "./csv";
import {
  addDays,
  buildDailyActuals,
  DEFAULT_HOURLY_SHAPE,
  daypartOf,
  forecastRange,
  holidayOn,
  prepareContext,
  weekdayOf,
  type CalendarEvent,
  type SalesRowLike,
} from "./forecast";
import type { LaborHistoryRow } from "./labor-history-import";
import { isClosedDay, maskShares, serviceOn, serviceSpan, type DayService, type HoursOfService } from "./hours-of-service";
import { dailyCap, ruleNote, weekPay, wouldCauseOvertime, type DayHours, type OtPolicy } from "./overtime";
import { reshapeShares, DEFAULT_SPLIT_HOUR } from "./sales-overrides";
import {
  defaultRateForRole,
  fromMinutes,
  inferDepartment,
  nameKey,
  resolveRate,
  weekStartOf,
  type Department,
  type RoleDefault,
  type RosterEmployee,
  type ScheduleShift,
} from "./schedule";

/* ------------------------------------------------------------------ types */

export type Driver = "guests" | "sales" | "fixed";

export type PositionRule = {
  position: string;
  department: Department;
  /** What the position scales with: guests per hour, sales $ per hour, or a fixed headcount. */
  driver: Driver;
  /** Guests (or $) one person handles per hour. Ignored for "fixed". */
  ratio: number;
  /** Human wording of the ratio, e.g. "guests per server per hour". */
  ratioLabel: string;
  /** Headcount during every open hour (for "fixed", the headcount). */
  minOpen: number;
  max: number;
  /** People in before opening, and how early. */
  openingCrew: number;
  openLeadMinutes: number;
  /** People who stay after close, and how long. */
  closingCrew: number;
  closeTailMinutes: number;
  /** Come in this many minutes before the need rises (0, 30 or 60 in practice). */
  rampMinutes: number;
  /** At most this many people cut per half hour when the need falls (staggered cuts). */
  cutsPerHalfHour: number;
  minShiftHours: number;
  maxShiftHours: number;
  /** Optional window (hours, may exceed 24) the position works in, e.g. prep 8-14. Default: opening to close. */
  window?: { start: number; end: number } | null;
  hourlyRate: number;
  ratioSource: "history" | "default" | "override";
  /** Busy well-run hours the ratio was learned from. */
  samples: number;
};

export type RuleOverride = Partial<Omit<PositionRule, "position" | "ratioSource" | "samples">> & { position: string; remove?: boolean };

export type Projection = {
  /** First day of the period (YYYY-MM-DD). */
  start: string;
  /** Number of days (7 for a week, 28-31 for a month). */
  days: number;
  /** Total projected net sales for the whole period, spread by the forecast curve. */
  total?: number | null;
  /** Per-day amounts; they win over the spread total for those days (the rest of the total is spread). */
  daily?: Record<string, number> | null;
  /**
   * Per-day AM (lunch, before `splitHour`) / PM (dinner) amounts, e.g. after manual adjustments. The day's
   * total becomes am + pm and its hourly curve is reshaped so each part carries its amount.
   */
  dayparts?: Record<string, { am: number; pm: number }> | null;
  splitHour?: number;
};

export type BuilderSettings = {
  targetLaborPct: number;
  /** Ratio rounding slack: 2.15 people needed rounds to 2 with 0.2 slack. */
  roundingSlack: number;
  breakAfterHours: number;
  breakMinutes: number;
  minRestHours: number;
  overtimeHours: number;
  weekStartsOn: number;
  /** Used when the history has no covers at all. */
  defaultAvgCheck: number;
  /** Minimum well-run hour samples before a learned ratio replaces the default. */
  minSamples: number;
  /** Open/close per weekday (closed days, split lunch/dinner). null = follow the history's hourly curve. */
  hoursOfService?: HoursOfService | null;
  /** Location state for overtime rules (weekly 40 everywhere; daily rules in CA, AK, NV, CO). "" = federal. */
  otState?: string;
  /** State minimum wage (Nevada's daily overtime only applies under 1.5x of it). */
  stateMinWage?: number | null;
  /** Fixed shifts always added to the built schedule (weekdays Sunday first). */
  requiredShifts?: RequiredShift[];
};

export type RequiredShift = { id: string; position: string; days: boolean[]; /** minutes after midnight */ start: number; end: number };

export const DEFAULT_SETTINGS: BuilderSettings = {
  targetLaborPct: 0.28,
  roundingSlack: 0.2,
  breakAfterHours: 6,
  breakMinutes: 30,
  minRestHours: 10,
  overtimeHours: 40,
  weekStartsOn: 1,
  defaultAvgCheck: 36,
  minSamples: 12,
  hoursOfService: null,
  otState: "",
  stateMinWage: null,
};

export const otPolicyOf = (s: Pick<BuilderSettings, "otState" | "stateMinWage">): OtPolicy => ({ state: s.otState ?? "", minWage: s.stateMinWage ?? null });

export type HistoryInput = {
  salesRows: SalesRowLike[];
  laborRows?: LaborHistoryRow[];
  events?: CalendarEvent[];
};

export type BuildInput = {
  history: HistoryInput;
  projection: Projection;
  settings?: Partial<BuilderSettings>;
  overrides?: RuleOverride[];
  roster?: RosterEmployee[];
  roleDefaults?: RoleDefault[];
};

export type HourPlan = { hour: number; sales: number; guests: number };

export type BuiltShift = {
  date: string;
  position: string;
  department: Department;
  /** Minutes after midnight of `date`; end may exceed 1440 (past midnight). */
  startMin: number;
  endMin: number;
  start: string;
  end: string;
  breakMinutes: number;
  paidHours: number;
  hourlyRate: number;
  cost: number;
  employeeName: string;
  employeeId: string | null;
  placeholder: boolean;
  /** A required (fixed) shift from the location settings. */
  required?: boolean;
};

export type DayResult = {
  date: string;
  weekday: number;
  closed: boolean;
  holiday: string | null;
  sales: number;
  guests: number;
  hourly: HourPlan[];
  open: number | null;
  close: number | null;
  /** Recommended headcount per position per clock hour (max over the hour's half-hour slots). */
  headcount: Record<string, Record<number, number>>;
  /** What the built shifts actually cover (min shift lengths can add a little). */
  scheduled: Record<string, Record<number, number>>;
  laborHours: number;
  laborCost: number;
  laborPct: number | null;
  splh: number | null;
  targetPct: number;
  /** Labor % of the minimum crew alone (open/close crews and minimums): the floor no ratio change can beat. */
  floorPct: number | null;
  byDepartment: Record<Department, { hours: number; cost: number }>;
  status: "ok" | "over" | "closed";
};

export type LearnedHistory = {
  days: number;
  laborDays: number;
  wellRunDays: number;
  wellRunBasis: "target" | "best_third" | "none";
  avgCheck: { Lunch: number; Afternoon: number; Dinner: number; source: "hourly_covers" | "daily_covers" | "default" };
  historicalLaborPct: number | null;
};

export type BuildResult = {
  settings: BuilderSettings;
  rules: PositionRule[];
  days: DayResult[];
  shifts: BuiltShift[];
  totals: { sales: number; guests: number; laborHours: number; laborCost: number; laborPct: number | null; splh: number | null; targetPct: number };
  weeks: { weekStart: string; sales: number; laborHours: number; laborCost: number; laborPct: number | null }[];
  learned: LearnedHistory;
  curveSource: "history" | "default";
  warnings: string[];
  /** Which overtime rule applied (state), in one line. */
  overtimeRule: string;
  /** Overtime premium included in labor $ (0 when the builder could avoid all overtime). */
  overtimePremium: number;
};

/* ------------------------------------------------------------------ helpers */

const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const SLOT = 30;
const DAYPARTS = ["Lunch", "Afternoon", "Dinner"] as const;
const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const posKey = (p: string) => nameKey(p);

/** Casual-dining defaults, used until history (or the manager) says otherwise. */
export const DEFAULT_RULES: Omit<PositionRule, "hourlyRate" | "ratioSource" | "samples">[] = [
  { position: "Manager", department: "MGMT", driver: "fixed", ratio: 0, ratioLabel: "fixed headcount", minOpen: 1, max: 2, openingCrew: 1, openLeadMinutes: 60, closingCrew: 1, closeTailMinutes: 30, rampMinutes: 0, cutsPerHalfHour: 1, minShiftHours: 6, maxShiftHours: 10, window: null },
  { position: "Server", department: "FOH", driver: "guests", ratio: 14, ratioLabel: "guests per server per hour", minOpen: 1, max: 14, openingCrew: 1, openLeadMinutes: 30, closingCrew: 1, closeTailMinutes: 30, rampMinutes: 60, cutsPerHalfHour: 1, minShiftHours: 4, maxShiftHours: 8, window: null },
  { position: "Bartender", department: "FOH", driver: "sales", ratio: 700, ratioLabel: "sales $ per bartender per hour", minOpen: 1, max: 3, openingCrew: 1, openLeadMinutes: 30, closingCrew: 1, closeTailMinutes: 30, rampMinutes: 30, cutsPerHalfHour: 1, minShiftHours: 4, maxShiftHours: 9, window: null },
  { position: "Host", department: "FOH", driver: "guests", ratio: 55, ratioLabel: "guest arrivals per host per hour", minOpen: 0, max: 3, openingCrew: 0, openLeadMinutes: 0, closingCrew: 0, closeTailMinutes: 0, rampMinutes: 30, cutsPerHalfHour: 1, minShiftHours: 4, maxShiftHours: 8, window: null },
  { position: "Food Runner", department: "FOH", driver: "guests", ratio: 45, ratioLabel: "guests per runner per hour", minOpen: 0, max: 4, openingCrew: 0, openLeadMinutes: 0, closingCrew: 0, closeTailMinutes: 0, rampMinutes: 30, cutsPerHalfHour: 1, minShiftHours: 4, maxShiftHours: 7, window: null },
  { position: "Line Cook", department: "BOH", driver: "guests", ratio: 22, ratioLabel: "covers per line cook per hour", minOpen: 2, max: 8, openingCrew: 2, openLeadMinutes: 90, closingCrew: 1, closeTailMinutes: 45, rampMinutes: 30, cutsPerHalfHour: 1, minShiftHours: 5, maxShiftHours: 9, window: null },
  { position: "Prep Cook", department: "BOH", driver: "fixed", ratio: 0, ratioLabel: "fixed headcount", minOpen: 1, max: 3, openingCrew: 0, openLeadMinutes: 0, closingCrew: 0, closeTailMinutes: 0, rampMinutes: 0, cutsPerHalfHour: 1, minShiftHours: 5, maxShiftHours: 8, window: { start: 8, end: 15 } },
  { position: "Dishwasher", department: "BOH", driver: "guests", ratio: 60, ratioLabel: "covers per dishwasher per hour", minOpen: 1, max: 3, openingCrew: 1, openLeadMinutes: 30, closingCrew: 1, closeTailMinutes: 60, rampMinutes: 30, cutsPerHalfHour: 1, minShiftHours: 4, maxShiftHours: 9, window: null },
];

function defaultRuleFor(position: string): Omit<PositionRule, "hourlyRate" | "ratioSource" | "samples"> {
  const k = posKey(position);
  const known = DEFAULT_RULES.find((r) => posKey(r.position) === k);
  if (known) return { ...known, position };
  const p = position.toLowerCase();
  const like = (name: string) => ({ ...DEFAULT_RULES.find((r) => r.position === name)!, position });
  if (/manager|mgr|supervisor|lead|gm\b/.test(p)) return like("Manager");
  if (/bartender|bar\b/.test(p)) return like("Bartender");
  if (/host|greeter/.test(p)) return like("Host");
  if (/runner|expo|busser|bus\b|barback/.test(p)) return like("Food Runner");
  if (/prep|baker|pastry/.test(p)) return like("Prep Cook");
  if (/dish|steward|porter/.test(p)) return like("Dishwasher");
  if (/cook|chef|grill|fry|saute|line|pantry/.test(p)) return like("Line Cook");
  if (/server|waiter|waitress/.test(p)) return like("Server");
  const dept = inferDepartment(position) ?? "FOH";
  return { position, department: dept, driver: "guests", ratio: 30, ratioLabel: `guests per ${position.toLowerCase()} per hour`, minOpen: 0, max: 6, openingCrew: 0, openLeadMinutes: 0, closingCrew: 0, closeTailMinutes: 0, rampMinutes: 30, cutsPerHalfHour: 1, minShiftHours: 4, maxShiftHours: 8, window: null };
}

function quantile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/* ------------------------------------------------------------------ history */

type HistoryIndex = {
  dailySales: Map<string, number>;
  dailyCovers: Map<string, number | null>;
  hourlySales: Map<string, Record<number, number>>;
  hourlyCovers: Map<string, Record<number, number>>;
};

function indexHistory(rows: SalesRowLike[]): HistoryIndex {
  const daily = buildDailyActuals(rows);
  const dailySales = new Map(daily.map((d) => [d.date, d.netSales]));
  const dailyCovers = new Map(daily.map((d) => [d.date, d.covers]));
  const hourlySales = new Map<string, Record<number, number>>();
  const hourlyCovers = new Map<string, Record<number, number>>();
  for (const d of daily) if (d.hourly) hourlySales.set(d.date, d.hourly);
  for (const r of rows) {
    if (r.hour < 0 || r.covers === null) continue;
    const m = hourlyCovers.get(r.date) ?? {};
    m[r.hour] = (m[r.hour] ?? 0) + r.covers;
    hourlyCovers.set(r.date, m);
  }
  return { dailySales, dailyCovers, hourlySales, hourlyCovers };
}

/** Average check per daypart, from hourly covers when present, else each day's check. */
export function averageCheck(rows: SalesRowLike[], fallback = DEFAULT_SETTINGS.defaultAvgCheck, recentDays = 90): LearnedHistory["avgCheck"] {
  const idx = indexHistory(rows);
  const dates = [...idx.dailySales.keys()].sort().slice(-recentDays);
  const sales: Record<string, number> = { Lunch: 0, Afternoon: 0, Dinner: 0 };
  const covers: Record<string, number> = { Lunch: 0, Afternoon: 0, Dinner: 0 };
  let hourlyDays = 0;
  for (const d of dates) {
    const hs = idx.hourlySales.get(d);
    const hc = idx.hourlyCovers.get(d);
    if (!hs || !hc) continue;
    hourlyDays++;
    for (const [h, v] of Object.entries(hs)) {
      const c = hc[Number(h)];
      if (!c) continue;
      sales[daypartOf(Number(h))] += v;
      covers[daypartOf(Number(h))] += c;
    }
  }
  if (hourlyDays >= 7 && sum(Object.values(covers)) > 0) {
    const all = sum(Object.values(sales)) / sum(Object.values(covers));
    const pick = (p: string) => round2(covers[p] >= 20 ? sales[p] / covers[p] : all);
    return { Lunch: pick("Lunch"), Afternoon: pick("Afternoon"), Dinner: pick("Dinner"), source: "hourly_covers" };
  }
  let s = 0;
  let c = 0;
  for (const d of dates) {
    const cv = idx.dailyCovers.get(d);
    if (cv && cv > 0) {
      s += idx.dailySales.get(d)!;
      c += cv;
    }
  }
  if (c > 0) {
    const v = round2(s / c);
    return { Lunch: v, Afternoon: v, Dinner: v, source: "daily_covers" };
  }
  return { Lunch: fallback, Afternoon: fallback, Dinner: fallback, source: "default" };
}

const guestsFor = (sales: number, hour: number, check: LearnedHistory["avgCheck"]) => {
  const c = check[daypartOf(hour)];
  return c > 0 ? sales / c : 0;
};

export type LearnResult = { rules: PositionRule[]; learned: LearnedHistory; warnings: string[] };

/**
 * Learn staffing ratios and wages per position from history. Ratios come from well-run days (labor % at or
 * under target), busy hours only (driver at or above that day's median), as total driver / total person-hours.
 */
export function learnRules(history: HistoryInput, settings: BuilderSettings, roleDefaults: RoleDefault[] = []): LearnResult {
  const warnings: string[] = [];
  const idx = indexHistory(history.salesRows);
  const check = averageCheck(history.salesRows, settings.defaultAvgCheck);
  const labor = history.laborRows ?? [];
  const rateOf = (position: string) => defaultRateForRole(position, roleDefaults)?.rate ?? 18;

  // Wage per position: file labor $ / hours when present, else role defaults.
  const wage = new Map<string, { cost: number; hours: number; name: string }>();
  for (const r of labor) {
    if (r.laborCost === null) continue;
    const k = posKey(r.position);
    const w = wage.get(k) ?? { cost: 0, hours: 0, name: r.position };
    w.cost += r.laborCost;
    w.hours += r.hours;
    wage.set(k, w);
  }
  const rateFor = (position: string) => {
    const own = roleDefaults.find((d) => posKey(d.role) === posKey(position));
    if (own) return own.hourlyRate;
    const w = wage.get(posKey(position));
    return w && w.hours > 0 ? round2(w.cost / w.hours) : rateOf(position);
  };

  // Per-day labor cost and labor %.
  const dayCost = new Map<string, number>();
  for (const r of labor) dayCost.set(r.date, (dayCost.get(r.date) ?? 0) + (r.laborCost ?? r.hours * rateFor(r.position)));
  const pctByDay = new Map<string, number>();
  for (const [d, cost] of dayCost) {
    const s = idx.dailySales.get(d);
    if (s && s > 0) pctByDay.set(d, cost / s);
  }
  let wellRun = [...pctByDay.entries()].filter(([, p]) => p <= settings.targetLaborPct).map(([d]) => d);
  let basis: LearnedHistory["wellRunBasis"] = pctByDay.size ? "target" : "none";
  if (pctByDay.size && wellRun.length < 5) {
    const sorted = [...pctByDay.entries()].sort((a, b) => a[1] - b[1]);
    wellRun = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 3))).map(([d]) => d);
    basis = "best_third";
    warnings.push(`Only ${[...pctByDay.values()].filter((p) => p <= settings.targetLaborPct).length} day(s) in the history met the ${(settings.targetLaborPct * 100).toFixed(1)}% target, so ratios were learned from the best third of days instead.`);
  }
  const historicalLaborPct = pctByDay.size ? sum([...dayCost.entries()].filter(([d]) => pctByDay.has(d)).map(([, c]) => c)) / sum([...pctByDay.keys()].map((d) => idx.dailySales.get(d)!)) : null;

  // Person-hours per (date, hour, position).
  const hc = new Map<string, Map<string, { hours: number; position: string; department: Department }>>();
  for (const r of labor) {
    const key = `${r.date}|${r.hour}`;
    const m = hc.get(key) ?? new Map();
    const k = posKey(r.position);
    const cur = m.get(k) ?? { hours: 0, position: r.position, department: r.department };
    cur.hours += r.hours;
    m.set(k, cur);
    hc.set(key, m);
  }

  // Which positions exist: from labor history when there is any, else the defaults.
  const positions = new Map<string, { position: string; department: Department }>();
  for (const r of labor) if (!positions.has(posKey(r.position))) positions.set(posKey(r.position), { position: r.position, department: r.department });
  if (!positions.size) for (const r of DEFAULT_RULES) positions.set(posKey(r.position), { position: r.position, department: r.department });

  const wellSet = new Set(wellRun);
  const rules: PositionRule[] = [];
  for (const [k, p] of positions) {
    const base = defaultRuleFor(p.position);
    const rule: PositionRule = { ...base, department: labor.length ? p.department : base.department, hourlyRate: rateFor(p.position), ratioSource: "default", samples: 0 };
    if (rule.driver !== "fixed" && labor.length) {
      let drv = 0;
      let ppl = 0;
      let n = 0;
      const per: number[] = [];
      for (const d of wellSet) {
        const hs = idx.hourlySales.get(d);
        if (!hs) continue;
        const hcov = idx.hourlyCovers.get(d);
        const drivers = Object.entries(hs).map(([h, v]) => ({ h: Number(h), v: rule.driver === "sales" ? v : (hcov?.[Number(h)] ?? guestsFor(v, Number(h), check)) }));
        const median = quantile(drivers.map((x) => x.v).filter((v) => v > 0), 0.5);
        for (const { h, v } of drivers) {
          if (v <= 0 || v < median) continue;
          const who = hc.get(`${d}|${h}`)?.get(k);
          if (!who || who.hours < 0.5) continue;
          drv += v;
          ppl += who.hours;
          per.push(v / who.hours);
          n++;
        }
      }
      if (n >= settings.minSamples && ppl > 0) {
        // The median pace one person handled in a busy well-run hour. (Total driver / total hours runs low:
        // whole people are scheduled, so most hours carry a fraction of a person of slack.)
        const pace = Math.max(drv / ppl, quantile(per, 0.5));
        rule.ratio = rule.driver === "sales" ? Math.round(pace) : round1(pace);
        rule.ratioSource = "history";
        rule.samples = n;
      } else if (n > 0) {
        warnings.push(`${p.position}: only ${n} busy well-run hour(s) in the history, so the default ratio (${base.ratio} ${base.ratioLabel}) is used.`);
      }
    }
    // A position seen in history but never in the busiest hours (e.g. prep) is better as a fixed headcount.
    rules.push(rule);
  }
  if (!labor.length) warnings.push("No labor history: ratios are casual-dining defaults. Upload labor by position and hour to learn your own.");
  if (check.source === "default") warnings.push(`No guest counts in the sales history: guests are estimated with a $${settings.defaultAvgCheck} average check.`);
  rules.sort((a, b) => ["MGMT", "FOH", "BOH"].indexOf(a.department) - ["MGMT", "FOH", "BOH"].indexOf(b.department) || a.position.localeCompare(b.position));
  if (!rules.some((r) => r.department === "MGMT")) {
    rules.unshift({ ...defaultRuleFor("Manager"), hourlyRate: rateFor("Manager"), ratioSource: "default", samples: 0 });
    warnings.push("No manager in the labor history: added one manager on every open hour (minimum).");
  }
  return {
    rules,
    learned: { days: idx.dailySales.size, laborDays: dayCost.size, wellRunDays: wellRun.length, wellRunBasis: basis, avgCheck: check, historicalLaborPct: historicalLaborPct === null ? null : Math.round(historicalLaborPct * 10000) / 10000 },
    warnings,
  };
}

/** Apply manager overrides (ratio, minimums, wage...) and removals. Unknown positions are added. */
export function applyOverrides(rules: PositionRule[], overrides: RuleOverride[] = []): PositionRule[] {
  let out = rules.map((r) => ({ ...r }));
  for (const o of overrides) {
    const k = posKey(o.position);
    if (o.remove) {
      out = out.filter((r) => posKey(r.position) !== k);
      continue;
    }
    let r = out.find((x) => posKey(x.position) === k);
    if (!r) {
      r = { ...defaultRuleFor(o.position), hourlyRate: defaultRateForRole(o.position)?.rate ?? 18, ratioSource: "default", samples: 0 };
      out.push(r);
    }
    const { position: _p, remove: _r, ...fields } = o;
    void _p;
    void _r;
    for (const [key, v] of Object.entries(fields)) {
      if (v === undefined || v === null && key !== "window") continue;
      (r as Record<string, unknown>)[key] = v;
    }
    if (o.ratio !== undefined && o.ratio !== null) r.ratioSource = "override";
    r.ratio = Math.max(0, r.ratio);
    r.minOpen = Math.max(0, Math.round(r.minOpen));
    r.max = Math.max(r.minOpen, Math.round(r.max));
    r.minShiftHours = Math.max(1, r.minShiftHours);
    r.maxShiftHours = Math.max(r.minShiftHours, r.maxShiftHours);
  }
  return out;
}

/* ------------------------------------------------------------------ projection */

export type SpreadResult = { days: { date: string; weekday: number; closed: boolean; holiday: string | null; sales: number; shares: Record<number, number> }[]; curveSource: "history" | "default"; warnings: string[] };

const DEFAULT_WEEKDAY = [1.05, 0.72, 0.78, 0.86, 0.97, 1.3, 1.45];

/** Spread a projection across days (forecast curve, holidays) and give each day its hourly shares. */
export function spreadProjection(history: HistoryInput, projection: Projection, hoursOfService?: HoursOfService | null): SpreadResult {
  const warnings: string[] = [];
  const n = Math.max(1, Math.min(62, Math.round(projection.days)));
  const dates = Array.from({ length: n }, (_, i) => addDays(projection.start, i));
  const ctx = prepareContext({ history: buildDailyActuals(history.salesRows), events: history.events });
  const enough = ctx.days.size >= 28;
  let weights: number[];
  let shares: Record<number, number>[];
  let closed: boolean[];
  let curveSource: "history" | "default" = "default";
  if (enough) {
    const asOf = ctx.lastDate && ctx.lastDate < projection.start ? addDays(ctx.lastDate, 1) : projection.start;
    const f = forecastRange(ctx, projection.start, n, { asOf });
    weights = f.map((x) => (x.closed ? 0 : Math.max(0, x.value)));
    closed = f.map((x) => x.closed);
    shares = f.map((x) => Object.fromEntries(x.hourly.map((p) => [p.hour, p.share])));
    curveSource = f.some((x) => x.curveSource === "history") ? "history" : "default";
  } else {
    warnings.push("Less than 4 weeks of sales history: days are weighted with a typical casual-dining week and the default hourly curve.");
    const total = sum(Object.values(DEFAULT_HOURLY_SHAPE));
    const def = Object.fromEntries(Object.entries(DEFAULT_HOURLY_SHAPE).map(([h, v]) => [Number(h), v / total]));
    weights = dates.map((d) => DEFAULT_WEEKDAY[weekdayOf(d)]);
    closed = dates.map(() => false);
    shares = dates.map(() => def);
  }
  // Hours of service: closed days carry nothing; the hourly curve is clipped to the open windows.
  const svc: (DayService | null)[] = dates.map((d) => (hoursOfService ? serviceOn(hoursOfService, d) : null));
  if (hoursOfService) {
    const totalDef = sum(Object.values(DEFAULT_HOURLY_SHAPE));
    const def = Object.fromEntries(Object.entries(DEFAULT_HOURLY_SHAPE).map(([h, v]) => [Number(h), v / totalDef]));
    dates.forEach((d, i) => {
      const ds = svc[i]!;
      if (isClosedDay(ds)) {
        weights[i] = 0;
        closed[i] = true;
        shares[i] = {};
        return;
      }
      if (closed[i] || weights[i] <= 0) {
        // Open now but closed in the history: weight like the same weekday in a typical week.
        weights[i] = (sum(weights) / Math.max(1, weights.filter((w) => w > 0).length)) * (DEFAULT_WEEKDAY[weekdayOf(d)] / (sum(DEFAULT_WEEKDAY) / 7));
        closed[i] = false;
      }
      shares[i] = maskShares(shares[i], ds, def);
    });
  }
  const daily: Record<string, number> = { ...(projection.daily ?? {}) };
  const parts = projection.dayparts ?? {};
  for (const [d, p] of Object.entries(parts)) if (p && Number.isFinite(p.am) && Number.isFinite(p.pm)) daily[d] = Math.max(0, p.am) + Math.max(0, p.pm);
  dates.forEach((d, i) => {
    if (svc[i] && isClosedDay(svc[i]!) && daily[d] !== undefined) {
      if (daily[d] > 0) warnings.push(`${d} is closed in your hours of service, so its $${Math.round(daily[d]).toLocaleString("en-US")} was not scheduled. Open that day in Hours of service to staff it.`);
      delete daily[d];
    }
  });
  const fixed = new Map<string, number>();
  for (const [d, v] of Object.entries(daily)) if (dates.includes(d) && Number.isFinite(v) && v >= 0) fixed.set(d, v);
  const sales = dates.map(() => 0);
  const total = projection.total ?? null;
  const fixedSum = sum([...fixed.values()]);
  if (total !== null && total < fixedSum - 0.005) warnings.push(`Per-day amounts ($${Math.round(fixedSum).toLocaleString("en-US")}) exceed the period total; the per-day amounts are used.`);
  const remainder = total === null ? 0 : Math.max(0, total - fixedSum);
  const freeIdx = dates.map((d, i) => (fixed.has(d) ? -1 : i)).filter((i) => i >= 0);
  const freeWeight = sum(freeIdx.map((i) => weights[i]));
  dates.forEach((d, i) => {
    if (fixed.has(d)) sales[i] = fixed.get(d)!;
  });
  if (remainder > 0) {
    if (freeWeight > 0) for (const i of freeIdx) sales[i] = (remainder * weights[i]) / freeWeight;
    else if (freeIdx.length) warnings.push("Every remaining day looks closed in the history; the leftover total was not spread.");
  }
  // Round to cents, keeping the total exact on the largest day.
  const rounded = sales.map(round2);
  if (total !== null && remainder > 0 && freeWeight > 0) {
    const diff = round2(Math.max(total, fixedSum) - sum(rounded));
    let big = -1;
    for (const i of freeIdx) if (big < 0 || rounded[i] > rounded[big]) big = i;
    if (big >= 0) rounded[big] = round2(rounded[big] + diff);
  }
  return {
    days: dates.map((date, i) => {
      const closedBySvc = !!svc[i] && isClosedDay(svc[i]!);
      const isClosed = closedBySvc || (rounded[i] <= 0 && (closed[i] || !fixed.has(date)));
      if (!closedBySvc && closed[i] && fixed.has(date) && fixed.get(date)! > 0) warnings.push(`${date} is usually closed; using your amount with the typical hourly curve.`);
      let sh = shares[i];
      const p = parts[date];
      if (p && !isClosed && Object.keys(sh).length) sh = reshapeShares(sh, Math.max(0, p.am), Math.max(0, p.pm), projection.splitHour ?? DEFAULT_SPLIT_HOUR);
      if (!isClosed && !Object.keys(sh).length) {
        const totalDef = sum(Object.values(DEFAULT_HOURLY_SHAPE));
        sh = Object.fromEntries(Object.entries(DEFAULT_HOURLY_SHAPE).map(([h, v]) => [Number(h), v / totalDef]));
      }
      return { date, weekday: weekdayOf(date), closed: isClosed, holiday: holidayOn(date)?.name ?? null, sales: closedBySvc ? 0 : rounded[i], shares: sh };
    }),
    curveSource,
    warnings,
  };
}

/* ------------------------------------------------------------------ headcount */

/** Open and close hour (close = last selling hour + 1) from the day's hourly shares. */
export function operatingHours(shares: Record<number, number>): { open: number; close: number } | null {
  const hours = Object.entries(shares).filter(([, v]) => v > 0.004).map(([h]) => Number(h)).sort((a, b) => a - b);
  if (!hours.length) return null;
  // Hours after midnight (0-3) belong to the night before.
  const adj = hours.map((h) => (h < 4 ? h + 24 : h)).sort((a, b) => a - b);
  return { open: adj[0], close: adj[adj.length - 1] + 1 };
}

const ceilSlack = (x: number, slack: number) => (x <= 0 ? 0 : Math.max(0, Math.ceil(x - slack)));

/**
 * Need per 30-minute slot for one position on one day. Slot i covers minutes [i*30, i*30+30) after midnight.
 * Applies minimums, opening/closing crews, the window, ramp-up before rises and staggered cuts.
 */
export function slotNeed(rule: PositionRule, hourly: HourPlan[], open: number, close: number, slack: number, service?: DayService | null): number[] {
  const svcWins = service && !isClosedDay(service) ? service.windows : null;
  /** Fraction of slot i (minutes [i*SLOT, (i+1)*SLOT)) that is open for service. */
  const slotOpen = (i: number) => {
    const a = i * SLOT;
    const b = a + SLOT;
    if (!svcWins) return Math.floor(a / 60) >= open && Math.floor(a / 60) < close ? 1 : 0;
    let m = 0;
    for (const w of svcWins) m += Math.max(0, Math.min(b, w.close) - Math.max(a, w.open));
    return Math.min(1, m / SLOT);
  };
  const endMin = Math.max(close * 60, ...(svcWins ?? []).map((w) => w.close), 0);
  const slots = new Array(Math.ceil((endMin + Math.max(rule.closeTailMinutes, 0) + 120) / SLOT)).fill(0);
  const byHour = new Map(hourly.map((h) => [h.hour < 4 ? h.hour + 24 : h.hour, h]));
  const winStart = rule.window ? rule.window.start : open;
  const winEnd = rule.window ? rule.window.end : close;
  const base = slots.map((_, i) => {
    const hour = Math.floor((i * SLOT) / 60);
    if (hour < winStart || hour >= winEnd) return 0;
    if (rule.driver === "fixed") return rule.minOpen;
    const hp = byHour.get(hour);
    const drv = hp ? (rule.driver === "sales" ? hp.sales : hp.guests) : 0;
    const need = rule.ratio > 0 ? ceilSlack(drv / rule.ratio, slack) : 0;
    const inOpen = slotOpen(i) > 0;
    if (!inOpen && !rule.window) return 0; // the slot is closed for service (opening/closing crews are added below)
    return Math.min(rule.max, Math.max(inOpen ? rule.minOpen : 0, need));
  });
  // Ramp: be there `rampMinutes` before the need rises.
  const ramp = Math.round(rule.rampMinutes / SLOT);
  const firstSlot = (winStart * 60) / SLOT;
  const lastSlot = (winEnd * 60) / SLOT; // exclusive
  const ramped = base.map((v, i) => {
    if (i < firstSlot) return v; // before opening the opening crew rule applies, not the ramp
    let m = v;
    for (let j = 1; j <= ramp && i + j < base.length; j++) m = Math.max(m, base[i + j]);
    return m;
  });
  // Opening crew before open, closing crew after close (positions without a fixed window).
  if (!rule.window) {
    // One opening and closing crew per service window (a split lunch/dinner day gets both).
    // Exact open/close minutes: an 11:30 open with a 30-minute lead gets its opening crew from 11:00.
    const wins = svcWins ? svcWins.map((w) => ({ open: w.open, close: w.close })) : [{ open: open * 60, close: close * 60 }];
    for (const w of wins) {
      const openSlot = Math.ceil(w.open / SLOT); // slots fully before the open
      const closeSlot = Math.floor(w.close / SLOT); // slots fully after the close
      const preFrom = Math.floor((w.open - rule.openLeadMinutes) / SLOT);
      for (let i = Math.max(0, preFrom); i < openSlot; i++) ramped[i] = Math.max(ramped[i], rule.openingCrew);
      const postTo = Math.ceil((w.close + rule.closeTailMinutes) / SLOT);
      for (let i = closeSlot; i < Math.min(ramped.length, postTo); i++) ramped[i] = Math.max(ramped[i], rule.closingCrew);
    }
  }
  // Staggered cuts: never drop more than `cutsPerHalfHour` per slot.
  const cut = Math.max(1, Math.round(rule.cutsPerHalfHour));
  // Inside the working window only: at close everyone but the closing crew is done.
  for (let i = Math.max(1, firstSlot + 1); i < Math.min(ramped.length, lastSlot); i++) ramped[i] = Math.max(ramped[i], ramped[i - 1] - cut);
  return ramped;
}

/* ------------------------------------------------------------------ shifts */

type RawShift = { startSlot: number; endSlot: number };

/**
 * Stack a slot-need curve into shifts. People start when the need rises; when it falls the longest-on-shift
 * person who has reached the minimum length leaves first. A shift that reaches the maximum length ends and,
 * if still needed, a fresh person starts (a staggered relief). Short shifts are lengthened (earlier start).
 */
export function stackShifts(need: number[], minShiftHours: number, maxShiftHours: number): RawShift[] {
  const minSlots = Math.round((minShiftHours * 60) / SLOT);
  const maxSlots = Math.max(minSlots, Math.round((maxShiftHours * 60) / SLOT));
  const out: RawShift[] = [];
  let active: number[] = [];
  // Highest need from each slot to the end of the day.
  const futureMax = new Array(need.length + 1).fill(0);
  for (let i = need.length - 1; i >= 0; i--) futureMax[i] = Math.max(need[i], futureMax[i + 1]);
  for (let s = 0; s <= need.length; s++) {
    const target = s < need.length ? need[s] : 0;
    // Max length first: these people must go regardless.
    const keep: number[] = [];
    for (const st of active) {
      if (s - st >= maxSlots) out.push({ startSlot: st, endSlot: s });
      else keep.push(st);
    }
    active = keep;
    while (active.length < target) active.push(s);
    if (active.length > target) {
      active.sort((a, b) => a - b);
      const remain: number[] = [];
      let excess = active.length - target;
      // Someone short of the minimum may still go when they will not be needed again today (their shift is
      // lengthened by starting earlier instead of idling to the end of the night).
      let forced = Math.max(0, active.length - futureMax[s]);
      for (const st of active) {
        if (excess > 0 && s - st >= minSlots) {
          out.push({ startSlot: st, endSlot: s });
          excess--;
          forced = Math.max(0, forced - 1);
        } else remain.push(st);
      }
      active = [];
      for (const st of remain) {
        if (forced > 0 && excess > 0) {
          out.push({ startSlot: st, endSlot: s });
          forced--;
          excess--;
        } else active.push(st);
      }
    }
  }
  // Lengthen short shifts by starting earlier (never before slot 0).
  return out
    .map((r) => (r.endSlot - r.startSlot >= minSlots ? r : { startSlot: Math.max(0, r.endSlot - minSlots), endSlot: Math.max(r.endSlot, Math.min(need.length, minSlots)) }))
    .sort((a, b) => a.startSlot - b.startSlot || a.endSlot - b.endSlot);
}

/* ------------------------------------------------------------------ assignment */

type Assignee = { key: string; name: string; id: string | null; placeholder: boolean; rate: number; exempt: boolean };

/**
 * Assign shifts to people. Roster employees with the same role first (fewest hours so far this week), never
 * past the overtime threshold (unless overtime-exempt), at most one shift per day, and at least `minRestHours`
 * between one shift's end and the next start (no clopen). Otherwise "TBD <Position> n" placeholders, which
 * follow the same rules so every placeholder is also a workable person.
 */
export function assignShifts(shifts: BuiltShift[], rules: PositionRule[], settings: BuilderSettings, roster: RosterEmployee[] = [], roleDefaults: RoleDefault[] = []): { shifts: BuiltShift[]; warnings: string[] } {
  const warnings: string[] = [];
  const dayIndex = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
  const hoursWeek = new Map<string, number>();
  const lastEnd = new Map<string, number>(); // absolute minutes
  const workedDay = new Set<string>();
  const placeholders = new Map<string, Assignee[]>();
  const policy = otPolicyOf(settings);
  const daysWeek = new Map<string, DayHours[]>();
  const sorted = [...shifts].sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin || a.position.localeCompare(b.position));
  const out: BuiltShift[] = [];
  const fits = (a: Assignee, s: BuiltShift, wk: string) => {
    if (workedDay.has(`${a.key}|${s.date}`)) return false;
    const abs = dayIndex(s.date) * 1440 + s.startMin;
    const prev = lastEnd.get(a.key);
    if (prev !== undefined && abs - prev < settings.minRestHours * 60) return false;
    if (!a.exempt && (hoursWeek.get(`${a.key}|${wk}`) ?? 0) + s.paidHours > settings.overtimeHours + 1e-9) return false;
    // State rules: no daily overtime, double time or California 7th-day premium either.
    const rate = a.placeholder ? s.hourlyRate : a.rate;
    if (!a.exempt && wouldCauseOvertime(daysWeek.get(`${a.key}|${wk}`) ?? [], { date: s.date, hours: s.paidHours }, rate, policy)) return false;
    return true;
  };
  const take = (a: Assignee, s: BuiltShift, wk: string) => {
    workedDay.add(`${a.key}|${s.date}`);
    lastEnd.set(a.key, Math.max(lastEnd.get(a.key) ?? -Infinity, dayIndex(s.date) * 1440 + s.endMin));
    hoursWeek.set(`${a.key}|${wk}`, (hoursWeek.get(`${a.key}|${wk}`) ?? 0) + s.paidHours);
    daysWeek.set(`${a.key}|${wk}`, [...(daysWeek.get(`${a.key}|${wk}`) ?? []), { date: s.date, hours: s.paidHours }]);
    const rate = a.placeholder ? s.hourlyRate : a.rate;
    out.push({ ...s, employeeName: a.name, employeeId: a.id, placeholder: a.placeholder, hourlyRate: rate, cost: round2(rate * s.paidHours) });
  };
  let unassignedRoster = 0;
  for (const s of sorted) {
    const wk = weekStartOf(s.date, settings.weekStartsOn);
    const pool: Assignee[] = roster
      .filter((e) => posKey(e.role) === posKey(s.position))
      .map((e) => ({ key: `e:${e.id}`, name: e.name, id: e.id, placeholder: false, rate: resolveRate({ fileRate: null, employee: e, role: e.role, roleDefaults }).rate || s.hourlyRate, exempt: e.overtimeExempt }));
    const candidates = pool.filter((a) => fits(a, s, wk)).sort((a, b) => (hoursWeek.get(`${a.key}|${wk}`) ?? 0) - (hoursWeek.get(`${b.key}|${wk}`) ?? 0) || a.name.localeCompare(b.name));
    if (candidates.length) {
      take(candidates[0], s, wk);
      continue;
    }
    if (pool.length) unassignedRoster++;
    const list = placeholders.get(posKey(s.position)) ?? [];
    let ph = list.find((a) => fits(a, s, wk));
    if (!ph) {
      ph = { key: `p:${posKey(s.position)}:${list.length + 1}`, name: `TBD ${s.position} ${list.length + 1}`, id: null, placeholder: true, rate: s.hourlyRate, exempt: false };
      list.push(ph);
      placeholders.set(posKey(s.position), list);
    }
    take(ph, s, wk);
  }
  if (roster.length && unassignedRoster) warnings.push(`${unassignedRoster} shift(s) could not go to anyone on the roster without overtime, a double or a clopen: left as TBD.`);
  void rules;
  return { shifts: out, warnings };
}

/* ------------------------------------------------------------------ build */

function breakFor(paidSpanHours: number, s: BuilderSettings) {
  return paidSpanHours >= s.breakAfterHours ? s.breakMinutes : 0;
}

const emptyDept = (): Record<Department, { hours: number; cost: number }> => ({ FOH: { hours: 0, cost: 0 }, BOH: { hours: 0, cost: 0 }, MGMT: { hours: 0, cost: 0 } });

/** Build the recommended schedule. */
export function buildSchedule(input: BuildInput): BuildResult {
  const settings: BuilderSettings = { ...DEFAULT_SETTINGS, ...(input.settings ?? {}) };
  const warnings: string[] = [];
  const learnedR = learnRules(input.history, settings, input.roleDefaults);
  warnings.push(...learnedR.warnings);
  const policy = otPolicyOf(settings);
  const svcHours = settings.hoursOfService ?? null;
  // Daily overtime states: cap shift length so a shift never runs into daily overtime (paid hours <= cap).
  const rules = applyOverrides(learnedR.rules, input.overrides).map((r) => {
    const cap = dailyCap(policy, r.hourlyRate);
    if (!Number.isFinite(cap)) return r;
    const span = cap + (cap >= settings.breakAfterHours ? settings.breakMinutes / 60 : 0);
    if (r.maxShiftHours <= span) return r;
    warnings.push(`Shifts capped at ${span}h (${cap}h paid) so no one hits daily overtime in ${policy.state}.`);
    return { ...r, maxShiftHours: span, minShiftHours: Math.min(r.minShiftHours, span) };
  });
  const spread = spreadProjection(input.history, input.projection, svcHours);
  warnings.push(...spread.warnings);
  const check = learnedR.learned.avgCheck;

  const rawShifts: BuiltShift[] = [];
  const dayMeta: Omit<DayResult, "scheduled" | "laborHours" | "laborCost" | "laborPct" | "splh" | "byDepartment" | "status">[] = [];
  for (const d of spread.days) {
    const service = svcHours ? serviceOn(svcHours, d.date) : null;
    const hours = service ? (isClosedDay(service) ? null : serviceSpan(service)) : operatingHours(d.shares);
    const hourly: HourPlan[] = Object.entries(d.shares)
      .map(([h, sh]) => ({ hour: Number(h), sales: round2(d.sales * sh), guests: round1(guestsFor(d.sales * sh, Number(h), check)) }))
      .sort((a, b) => (a.hour < 4 ? a.hour + 24 : a.hour) - (b.hour < 4 ? b.hour + 24 : b.hour));
    const meta = { date: d.date, weekday: d.weekday, closed: d.closed || !hours || d.sales <= 0, holiday: d.holiday, sales: d.sales, guests: Math.round(sum(hourly.map((h) => h.guests))), hourly, open: hours?.open ?? null, close: hours?.close ?? null, headcount: {} as Record<string, Record<number, number>>, targetPct: settings.targetLaborPct, floorPct: null as number | null };
    dayMeta.push(meta);
    if (meta.closed || !hours) continue;
    let floorCost = 0;
    for (const rule of rules) {
      const need = slotNeed(rule, hourly, hours.open, hours.close, settings.roundingSlack, service);
      const hcByHour: Record<number, number> = {};
      need.forEach((v, i) => {
        const h = Math.floor((i * SLOT) / 60);
        if (v > 0) hcByHour[h % 24] = Math.max(hcByHour[h % 24] ?? 0, v);
      });
      meta.headcount[rule.position] = hcByHour;
      // Floor: the same position with no demand (minimums, crews and window only).
      const floorNeed = slotNeed({ ...rule, ratio: rule.driver === "fixed" ? rule.ratio : Number.POSITIVE_INFINITY }, hourly.map((h) => ({ ...h, sales: 0, guests: 0 })), hours.open, hours.close, settings.roundingSlack, service);
      floorCost += (sum(floorNeed) * SLOT * rule.hourlyRate) / 60;
      for (const r of stackShifts(need, rule.minShiftHours, rule.maxShiftHours)) {
        const startMin = r.startSlot * SLOT;
        const endMin = r.endSlot * SLOT;
        const span = (endMin - startMin) / 60;
        const br = breakFor(span, settings);
        const paid = round2(span - br / 60);
        rawShifts.push({ date: d.date, position: rule.position, department: rule.department, startMin, endMin, start: fromMinutes(startMin), end: fromMinutes(endMin % 1440), breakMinutes: br, paidHours: paid, hourlyRate: rule.hourlyRate, cost: round2(paid * rule.hourlyRate), employeeName: "", employeeId: null, placeholder: true });
      }
    }
    meta.floorPct = d.sales > 0 ? Math.round((floorCost / d.sales) * 10000) / 10000 : null;
  }
  // Required (fixed) shifts: always scheduled, even on a day the forecast closes (prep still happens).
  for (const d of spread.days) {
    const wd = weekdayOf(d.date);
    for (const r of settings.requiredShifts ?? []) {
      if (!r.days[wd]) continue;
      const rule = rules.find((x) => x.position.toLowerCase() === r.position.toLowerCase());
      const span = (r.end - r.start) / 60;
      const br = breakFor(span, settings);
      const paid = round2(span - br / 60);
      const rate = rule?.hourlyRate ?? 0;
      rawShifts.push({ date: d.date, position: rule?.position ?? r.position, department: rule?.department ?? "BOH", startMin: r.start, endMin: r.end, start: fromMinutes(r.start), end: fromMinutes(r.end % 1440), breakMinutes: br, paidHours: paid, hourlyRate: rate, cost: round2(paid * rate), employeeName: "", employeeId: null, placeholder: true, required: true });
    }
  }

  const assigned = assignShifts(rawShifts, rules, settings, input.roster ?? [], input.roleDefaults ?? []);
  warnings.push(...assigned.warnings);
  const shifts = assigned.shifts.sort((a, b) => a.date.localeCompare(b.date) || a.department.localeCompare(b.department) || a.position.localeCompare(b.position) || a.startMin - b.startMin);
  // Price any overtime the assignment could not avoid (overtime-exempt people never get a premium).
  const exemptIds = new Set((input.roster ?? []).filter((e) => e.overtimeExempt).map((e) => e.id));
  const byPersonWeek = new Map<string, BuiltShift[]>();
  for (const s of shifts) {
    const k = `${s.employeeId ?? s.employeeName}|${weekStartOf(s.date, settings.weekStartsOn)}`;
    byPersonWeek.set(k, [...(byPersonWeek.get(k) ?? []), s]);
  }
  let overtimePremium = 0;
  for (const list of byPersonWeek.values()) {
    if (list[0].employeeId && exemptIds.has(list[0].employeeId)) continue;
    const pay = weekPay(list.map((s) => ({ date: s.date, hours: s.paidHours })), list[0].hourlyRate, policy);
    if (pay.premium <= 0) continue;
    for (const d of pay.days) {
      const prem = round2((d.overtime * 0.5 + d.double) * list[0].hourlyRate);
      const sh = list.find((s) => s.date === d.date);
      if (sh && prem > 0) {
        sh.cost = round2(sh.cost + prem);
        overtimePremium += prem;
      }
    }
  }
  if (overtimePremium > 0) warnings.push(`$${Math.round(overtimePremium).toLocaleString("en-US")} of overtime premium is included (${ruleNote(policy)}).`);

  const days: DayResult[] = dayMeta.map((m) => {
    const own = shifts.filter((s) => s.date === m.date);
    const byDepartment = emptyDept();
    const scheduled: Record<string, Record<number, number>> = {};
    for (const s of own) {
      byDepartment[s.department].hours += s.paidHours;
      byDepartment[s.department].cost += s.cost;
      const cov = (scheduled[s.position] ??= {});
      const touched = new Set<number>();
      for (let t = s.startMin; t < s.endMin; t += SLOT) touched.add(Math.floor(t / 60) % 24);
      for (const h of touched) cov[h] = (cov[h] ?? 0) + 1;
    }
    for (const k of Object.keys(byDepartment) as Department[]) byDepartment[k] = { hours: round2(byDepartment[k].hours), cost: round2(byDepartment[k].cost) };
    const laborHours = round2(sum(own.map((s) => s.paidHours)));
    const laborCost = round2(sum(own.map((s) => s.cost)));
    const laborPct = m.sales > 0 ? Math.round((laborCost / m.sales) * 10000) / 10000 : null;
    const status: DayResult["status"] = m.closed ? "closed" : laborPct !== null && laborPct > settings.targetLaborPct + 0.005 ? "over" : "ok";
    return { ...m, scheduled, laborHours, laborCost, laborPct, splh: laborHours > 0 ? round2(m.sales / laborHours) : null, byDepartment, status };
  });

  for (const d of days) {
    if (d.status !== "over") continue;
    const label = `${WEEKDAY_NAMES[d.weekday]} ${d.date}`;
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
    if (d.floorPct !== null && d.floorPct > settings.targetLaborPct) {
      warnings.push(`${label}: the minimum crew alone is ${pct(d.floorPct)} of $${Math.round(d.sales).toLocaleString("en-US")} projected, so the ${pct(settings.targetLaborPct)} target can't be met. Schedule ${pct(d.laborPct!)} or trim minimums / opening and closing crews.`);
    } else {
      warnings.push(`${label}: ${pct(d.laborPct!)} vs ${pct(settings.targetLaborPct)} target. Minimum shift lengths and ramp-up add hours on a light day; raise ratios or shorten minimum shifts to close the gap.`);
    }
  }

  const open = days.filter((d) => !d.closed);
  const tSales = round2(sum(open.map((d) => d.sales)));
  const tHours = round2(sum(days.map((d) => d.laborHours)));
  const tCost = round2(sum(days.map((d) => d.laborCost)));
  const weeksMap = new Map<string, { sales: number; laborHours: number; laborCost: number }>();
  for (const d of days) {
    const wk = weekStartOf(d.date, settings.weekStartsOn);
    const w = weeksMap.get(wk) ?? { sales: 0, laborHours: 0, laborCost: 0 };
    w.sales += d.sales;
    w.laborHours += d.laborHours;
    w.laborCost += d.laborCost;
    weeksMap.set(wk, w);
  }
  const totalPct = tSales > 0 ? Math.round((tCost / tSales) * 10000) / 10000 : null;
  if (totalPct !== null && totalPct > settings.targetLaborPct + 0.005 && !days.some((d) => d.status === "over")) warnings.push(`The period runs ${(totalPct * 100).toFixed(1)}% vs the ${(settings.targetLaborPct * 100).toFixed(1)}% target.`);
  return {
    settings,
    rules,
    days,
    shifts,
    totals: { sales: tSales, guests: sum(open.map((d) => d.guests)), laborHours: tHours, laborCost: tCost, laborPct: totalPct, splh: tHours > 0 ? round2(tSales / tHours) : null, targetPct: settings.targetLaborPct },
    weeks: [...weeksMap.entries()].sort().map(([weekStart, w]) => ({ weekStart, sales: round2(w.sales), laborHours: round2(w.laborHours), laborCost: round2(w.laborCost), laborPct: w.sales > 0 ? Math.round((w.laborCost / w.sales) * 10000) / 10000 : null })),
    learned: learnedR.learned,
    curveSource: spread.curveSource,
    warnings: Array.from(new Set(warnings)),
    overtimeRule: ruleNote(policy),
    overtimePremium: round2(overtimePremium),
  };
}

/* ------------------------------------------------------------------ export */

const deptCsv = (d: Department) => (d === "MGMT" ? "Mgmt" : d);

/** The generic schedule template (lib/schedule-import.ts), so the result uploads straight back in. */
export function builderCsv(shifts: BuiltShift[]): string {
  return toCsv([
    ["employee", "employee_id", "role", "department", "date", "start_time", "end_time", "break_minutes", "hourly_rate"],
    ...shifts.map((s) => [s.employeeName, s.employeeId ?? "", s.position, deptCsv(s.department), s.date, s.start, s.end, s.breakMinutes, s.hourlyRate]),
  ]);
}

/** As ScheduleShift rows for the schedule views (and the demo's "Send to schedule"). */
export function builtToScheduleShifts(shifts: BuiltShift[]): ScheduleShift[] {
  return shifts.map((s) => ({
    employeeKey: s.employeeId ?? nameKey(s.employeeName),
    employeeName: s.employeeName,
    role: s.position,
    department: s.department,
    date: s.date,
    start: s.start,
    end: s.end,
    breakMinutes: s.breakMinutes,
    hourlyRate: s.hourlyRate,
  }));
}

/** Labor history rows from stored/uploaded shifts or timecards (so past schedules can train the builder). */
export function shiftsToLaborHistory(shifts: ScheduleShift[]): LaborHistoryRow[] {
  const acc = new Map<string, LaborHistoryRow>();
  for (const s of shifts) {
    const startMin = Number(s.start.slice(0, 2)) * 60 + Number(s.start.slice(3, 5));
    let endMin = Number(s.end.slice(0, 2)) * 60 + Number(s.end.slice(3, 5));
    if (endMin <= startMin) endMin += 1440;
    const span = (endMin - startMin) / 60;
    const scale = span > 0 ? Math.max(0, span - (s.breakMinutes || 0) / 60) / span : 0;
    for (let t = startMin; t < endMin; ) {
      const next = Math.min(endMin, Math.floor(t / 60) * 60 + 60);
      const hour = Math.floor(t / 60) % 24;
      const h = ((next - t) / 60) * scale;
      const key = `${s.date}|${hour}|${posKey(s.role)}`;
      const cur = acc.get(key) ?? { date: s.date, hour, position: s.role, department: s.department, hours: 0, laborCost: 0 };
      cur.hours += h;
      cur.laborCost = (cur.laborCost ?? 0) + h * s.hourlyRate;
      acc.set(key, cur);
      t = next;
    }
  }
  return [...acc.values()].map((r) => ({ ...r, hours: Math.round(r.hours * 10000) / 10000, laborCost: r.laborCost === null ? null : round2(r.laborCost) }));
}

export { DAYPARTS };
