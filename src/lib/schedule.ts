/**
 * Schedule math. Pure functions only (no I/O, no clock reads), so every rule is unit tested and the same
 * file runs unchanged in the public demo.
 *
 *  - Expand shifts into scheduled hours, people on the floor and labor $ per hour, by department.
 *  - Project weekly overtime per employee (scheduled hours, or worked-so-far plus what is still scheduled).
 *  - Compare the scheduled labor against the hourly sales forecast (lib/forecast.ts): labor % and sales
 *    per labor hour (SPLH) for every hour, over/under-staffed flags, and cut/add suggestions.
 *  - Role defaults and name matching used when a schedule file has no wage or an unknown employee.
 *
 * Conventions: dates are "YYYY-MM-DD", times are "HH:MM". A shift belongs to the business date it STARTS on;
 * if its end time is at or before its start time it runs past midnight, so hours 24..47 of that business
 * date are the hours after midnight.
 */
import { dailyCap, weekPay, type OtPolicy } from "./overtime";
import { addDays, weekdayOf, type HourlyPoint } from "./forecast";

export type Department = "FOH" | "BOH" | "MGMT";
export const DEPARTMENTS: Department[] = ["FOH", "BOH", "MGMT"];
export const DEPARTMENT_LABEL: Record<Department, string> = { FOH: "Front of house", BOH: "Back of house", MGMT: "Management" };

export type ScheduleShift = {
  /** Groups shifts by person: employee id, external id, or a normalized name. */
  employeeKey: string;
  employeeName: string;
  role: string;
  department: Department;
  date: string;
  start: string;
  end: string;
  breakMinutes: number;
  /** The rate used for costing, already resolved (see resolveWages). */
  hourlyRate: number;
  /** Salaried managers do not accrue overtime. */
  overtimeExempt?: boolean;
};

/* ------------------------------------------------------------------ time helpers */

export const toMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
};
export const fromMinutes = (min: number): string => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** True when the shift runs past midnight. */
export const endsNextDay = (start: string, end: string): boolean => toMinutes(end) <= toMinutes(start);

/** Start and end in minutes after midnight of the shift's business date (end may exceed 1440). */
export function shiftSpan(s: Pick<ScheduleShift, "start" | "end">): { startMin: number; endMin: number } {
  const startMin = toMinutes(s.start);
  const e = toMinutes(s.end);
  return { startMin, endMin: e <= startMin ? e + 1440 : e };
}

/** Paid hours: the span minus unpaid break minutes. */
export function paidHours(s: Pick<ScheduleShift, "start" | "end" | "breakMinutes">): number {
  const { startMin, endMin } = shiftSpan(s);
  return Math.max(0, (endMin - startMin - (s.breakMinutes || 0)) / 60);
}

export const shiftCost = (s: ScheduleShift): number => round2(paidHours(s) * s.hourlyRate);

/** Monday-based (default) start of the week containing `date`. */
export function weekStartOf(date: string, weekStartsOn = 1): string {
  const back = (weekdayOf(date) - weekStartsOn + 7) % 7;
  return addDays(date, -back);
}
export const weekDates = (start: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(start, i));

/**
 * The business day a wall-clock moment belongs to. Before `rolloverHour` (default 4am) it is still
 * yesterday's service, and minutes continue past 1440, so a 1am close is "25:00" of the day before.
 */
export function businessDay(localDate: string, localMinutes: number, rolloverHour = 4): { date: string; minutes: number } {
  return localMinutes < rolloverHour * 60 ? { date: addDays(localDate, -1), minutes: localMinutes + 1440 } : { date: localDate, minutes: localMinutes };
}

/** Paid hours of a shift that have elapsed by `nowMin` minutes after midnight of `nowDate`. */
export function elapsedPaidHours(s: ScheduleShift, nowDate: string, nowMin: number): number {
  if (s.date > nowDate) return 0;
  if (s.date < nowDate) {
    const dayShift = (Math.round((new Date(`${nowDate}T00:00:00Z`).getTime() - new Date(`${s.date}T00:00:00Z`).getTime()) / 86400000)) * 1440;
    nowMin += dayShift;
  }
  const { startMin, endMin } = shiftSpan(s);
  const frac = Math.min(1, Math.max(0, (nowMin - startMin) / (endMin - startMin)));
  return paidHours(s) * frac;
}

/* ------------------------------------------------------------------ roles, departments, wages */

const DEPT_PATTERNS: [Department, RegExp][] = [
  ["MGMT", /\b(manager|mgr|gm|agm|general manager|assistant manager|supervisor|director|owner|chef de cuisine|kitchen manager|shift lead|lead)\b/i],
  ["BOH", /\b(cook|chef|prep|dish|dishwasher|kitchen|line|expo|expeditor|fry|grill|saute|sauté|pantry|baker|pastry|butcher|steward|boh|back of house)\b/i],
  ["FOH", /\b(server|waiter|waitress|host|hostess|bartender|bar|barback|busser|bus|runner|food runner|cashier|barista|sommelier|foh|front of house|floor|service|takeout|to go|togo|counter)\b/i],
];

/** Guess FOH/BOH/MGMT from a role title. Null when nothing matches. */
export function inferDepartment(role: string): Department | null {
  for (const [dept, re] of DEPT_PATTERNS) if (re.test(role)) return dept;
  return null;
}

/** "FOH", "Front of House", "kitchen", "management" -> a Department, or null. */
export function normalizeDepartment(raw: string): Department | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^(foh|front|front of house|front-of-house|floor|service|dining( room)?|bar|server|servers)$/.test(s)) return "FOH";
  if (/^(boh|back|back of house|back-of-house|kitchen|cook|cooks|culinary|prep|dish)$/.test(s)) return "BOH";
  if (/^(mgmt|management|manager|managers|admin|administration|office|salaried|leadership)$/.test(s)) return "MGMT";
  return inferDepartment(s);
}

/** Loaded hourly rates used only when neither the file, the employee nor an org-defined role default has one. */
export const BUILTIN_ROLE_RATES: { pattern: RegExp; rate: number }[] = [
  { pattern: /\b(general manager|gm)\b/i, rate: 48 },
  { pattern: /\b(manager|mgr|supervisor|director|lead)\b/i, rate: 38 },
  { pattern: /\b(sous|chef)\b/i, rate: 36 },
  { pattern: /\b(line cook|cook|grill|fry|saute|sauté)\b/i, rate: 28 },
  { pattern: /\b(prep)\b/i, rate: 22 },
  { pattern: /\b(dish|steward)\b/i, rate: 20 },
  { pattern: /\b(bartender)\b/i, rate: 24 },
  { pattern: /\b(server|waiter|waitress)\b/i, rate: 20 },
  { pattern: /\b(host|hostess|cashier|barista|counter)\b/i, rate: 19 },
  { pattern: /\b(busser|bus|runner|barback)\b/i, rate: 18 },
];

export type RoleDefault = { role: string; hourlyRate: number };

/** The org's own role default (exact, case-insensitive) first, then the built-in estimate. */
export function defaultRateForRole(role: string, defaults: RoleDefault[] = []): { rate: number; source: "role_default" | "builtin_default" } | null {
  const want = role.trim().toLowerCase();
  const own = defaults.find((d) => d.role.trim().toLowerCase() === want);
  if (own) return { rate: own.hourlyRate, source: "role_default" };
  const b = BUILTIN_ROLE_RATES.find((r) => r.pattern.test(role));
  return b ? { rate: b.rate, source: "builtin_default" } : null;
}

export type RosterEmployee = {
  id: string;
  name: string;
  role: string;
  department: Department;
  payType: "hourly" | "salary";
  hourlyRate: number | null;
  annualSalary: number | null;
  overtimeExempt: boolean;
  externalIds: Record<string, string>;
};

/** Case, punctuation and word-order insensitive: "Smith, Pat" and "pat smith" match. */
export const nameKey = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");

export type EmployeeMatch = { kind: "match"; employee: RosterEmployee } | { kind: "ambiguous"; candidates: RosterEmployee[] } | { kind: "none" };

/** External id first (any system), then name. */
export function matchEmployee(roster: RosterEmployee[], name: string, externalId?: string | null): EmployeeMatch {
  if (externalId) {
    const byId = roster.filter((e) => Object.values(e.externalIds).some((v) => String(v).trim().toLowerCase() === externalId.trim().toLowerCase()));
    if (byId.length === 1) return { kind: "match", employee: byId[0] };
  }
  const key = nameKey(name);
  const byName = roster.filter((e) => nameKey(e.name) === key);
  if (byName.length === 1) return { kind: "match", employee: byName[0] };
  if (byName.length > 1) return { kind: "ambiguous", candidates: byName };
  return { kind: "none" };
}

/** Hourly equivalent of a salary (2,080 paid hours a year). */
export const salaryToHourly = (annual: number): number => round2(annual / 2080);

export type WageSource = "file" | "employee" | "role_default" | "builtin_default" | "missing";

/** The rate for one shift: the file's rate, else the employee's, else the role default, else a built-in estimate. */
export function resolveRate(args: { fileRate: number | null; employee?: RosterEmployee | null; role: string; roleDefaults?: RoleDefault[] }): { rate: number; source: WageSource } {
  if (args.fileRate !== null && args.fileRate >= 0) return { rate: args.fileRate, source: "file" };
  const e = args.employee;
  if (e) {
    if (e.payType === "salary" && e.annualSalary !== null) return { rate: salaryToHourly(e.annualSalary), source: "employee" };
    if (e.hourlyRate !== null) return { rate: e.hourlyRate, source: "employee" };
  }
  const d = defaultRateForRole(args.role, args.roleDefaults);
  if (d) return { rate: d.rate, source: d.source };
  return { rate: 0, source: "missing" };
}

/* ------------------------------------------------------------------ hourly coverage */

export type DeptSlot = { people: number; laborHours: number; cost: number };
export type HourSlot = {
  /** Hour of the business date, 0-47 (24+ is after midnight). */
  hour: number;
  /** Distinct people on the floor for any part of this hour. */
  people: number;
  /** Paid labor hours in this hour (a 20-minute overlap counts 0.33; unpaid breaks are spread across the shift). */
  laborHours: number;
  cost: number;
  byDept: Record<Department, DeptSlot>;
};

const emptyDept = (): Record<Department, DeptSlot> => ({
  FOH: { people: 0, laborHours: 0, cost: 0 },
  BOH: { people: 0, laborHours: 0, cost: 0 },
  MGMT: { people: 0, laborHours: 0, cost: 0 },
});

/** Hour-by-hour coverage for one business date. Only hours with someone working are returned. */
export function hourlyCoverage(shifts: ScheduleShift[], date: string): HourSlot[] {
  const slots = new Map<number, { hour: number; keys: Set<string>; hours: number; cost: number; byDept: Record<Department, { keys: Set<string>; hours: number; cost: number }> }>();
  for (const s of shifts) {
    if (s.date !== date) continue;
    const { startMin, endMin } = shiftSpan(s);
    const span = endMin - startMin;
    const scale = span > 0 ? paidHours(s) / (span / 60) : 0; // < 1 when there is an unpaid break
    for (let h = Math.floor(startMin / 60); h < Math.ceil(endMin / 60); h++) {
      const overlap = Math.min(endMin, (h + 1) * 60) - Math.max(startMin, h * 60);
      if (overlap <= 0) continue;
      const labor = (overlap / 60) * scale;
      let slot = slots.get(h);
      if (!slot) {
        slot = { hour: h, keys: new Set(), hours: 0, cost: 0, byDept: { FOH: { keys: new Set(), hours: 0, cost: 0 }, BOH: { keys: new Set(), hours: 0, cost: 0 }, MGMT: { keys: new Set(), hours: 0, cost: 0 } } };
        slots.set(h, slot);
      }
      slot.keys.add(s.employeeKey);
      slot.hours += labor;
      slot.cost += labor * s.hourlyRate;
      const d = slot.byDept[s.department];
      d.keys.add(s.employeeKey);
      d.hours += labor;
      d.cost += labor * s.hourlyRate;
    }
  }
  return Array.from(slots.values())
    .sort((a, b) => a.hour - b.hour)
    .map((s) => {
      const byDept = emptyDept();
      for (const dep of DEPARTMENTS) byDept[dep] = { people: s.byDept[dep].keys.size, laborHours: round2(s.byDept[dep].hours), cost: round2(s.byDept[dep].cost) };
      return { hour: s.hour, people: s.keys.size, laborHours: round2(s.hours), cost: round2(s.cost), byDept };
    });
}

/* ------------------------------------------------------------------ daily and weekly summaries */

export type DaySummary = {
  date: string;
  shifts: number;
  people: number;
  laborHours: number;
  cost: number;
  byDept: Record<Department, { shifts: number; laborHours: number; cost: number }>;
};

export function dailySummary(shifts: ScheduleShift[], dates: string[]): DaySummary[] {
  return dates.map((date) => {
    const day = shifts.filter((s) => s.date === date);
    const byDept = { FOH: { shifts: 0, laborHours: 0, cost: 0 }, BOH: { shifts: 0, laborHours: 0, cost: 0 }, MGMT: { shifts: 0, laborHours: 0, cost: 0 } };
    for (const s of day) {
      const d = byDept[s.department];
      d.shifts++;
      d.laborHours += paidHours(s);
      d.cost += paidHours(s) * s.hourlyRate;
    }
    for (const dep of DEPARTMENTS) {
      byDept[dep].laborHours = round2(byDept[dep].laborHours);
      byDept[dep].cost = round2(byDept[dep].cost);
    }
    return {
      date,
      shifts: day.length,
      people: new Set(day.map((s) => s.employeeKey)).size,
      laborHours: round2(sum(day.map(paidHours))),
      cost: round2(sum(day.map((s) => paidHours(s) * s.hourlyRate))),
      byDept,
    };
  });
}

/* ------------------------------------------------------------------ overtime */

export type OvertimeOptions = {
  /** Paid hours in the week at which overtime starts. Default 40. */
  threshold?: number;
  /** "Near" means within this many hours below the threshold. Default 2. */
  warningHours?: number;
  weekStartsOn?: number;
  /** Any date in the week to evaluate. */
  weekOf: string;
  /**
   * Hours actually worked so far this week by employeeKey (from time clock data). With `now`, projected
   * hours = worked + scheduled hours still ahead. Without it, the schedule is assumed to be followed.
   */
  worked?: Record<string, number>;
  now?: { date: string; minutes: number };
  /**
   * Location state rules (lib/overtime.ts): daily overtime, double time and the 7th-day rule on top of
   * weekly 40. Without it, weekly overtime over `threshold` only (the old behavior).
   */
  policy?: OtPolicy | null;
};

export type OvertimeRow = {
  employeeKey: string;
  name: string;
  role: string;
  department: Department;
  scheduledHours: number;
  workedHours: number | null;
  projectedHours: number;
  overtimeHours: number;
  /** Extra cost of the overtime (the 0.5x premium on the hours over the line). */
  premiumCost: number;
  status: "over" | "near" | "ok" | "exempt";
  /** Double-time hours (California), when a state policy is given. Included in overtimeHours. */
  doubleTimeHours?: number;
};

/** Per-employee weekly hours and projected overtime, worst first. */
export function weeklyOvertime(shifts: ScheduleShift[], opts: OvertimeOptions): OvertimeRow[] {
  const threshold = opts.threshold ?? 40;
  const warn = opts.warningHours ?? 2;
  const start = weekStartOf(opts.weekOf, opts.weekStartsOn ?? 1);
  const end = addDays(start, 6);
  const by = new Map<string, ScheduleShift[]>();
  for (const s of shifts) {
    if (s.date < start || s.date > end) continue;
    const arr = by.get(s.employeeKey) ?? [];
    arr.push(s);
    by.set(s.employeeKey, arr);
  }
  const rows: OvertimeRow[] = [];
  for (const [key, list] of by) {
    const scheduled = sum(list.map(paidHours));
    let projected = scheduled;
    let worked: number | null = null;
    if (opts.worked && opts.worked[key] !== undefined && opts.now) {
      worked = opts.worked[key];
      const ahead = sum(list.map((s) => paidHours(s) - elapsedPaidHours(s, opts.now!.date, opts.now!.minutes)));
      projected = worked + Math.max(0, ahead);
    }
    const exempt = list.every((s) => s.overtimeExempt);
    const wsum = sum(list.map(paidHours)) || 1;
    const avgRate = sum(list.map((s) => paidHours(s) * s.hourlyRate)) / wsum;
    if (opts.policy && worked === null) {
      const pay = weekPay(list.map((s) => ({ date: s.date, hours: paidHours(s) })), avgRate, opts.policy, { exempt });
      const otH = pay.overtime + pay.double;
      const nearDaily = !exempt && list.some((s) => { const c = dailyCap(opts.policy!, avgRate); return Number.isFinite(c) && paidHours(s) >= c - 0.5 && paidHours(s) <= c; });
      rows.push({
        employeeKey: key,
        name: list[0].employeeName,
        role: mostCommon(list.map((s) => s.role)),
        department: list[0].department,
        scheduledHours: round2(scheduled),
        workedHours: null,
        projectedHours: round2(projected),
        overtimeHours: round2(otH),
        premiumCost: round2(pay.premium),
        status: exempt ? "exempt" : otH > 0 ? "over" : projected >= threshold - warn || nearDaily ? "near" : "ok",
        doubleTimeHours: round2(pay.double),
      });
      continue;
    }
    const ot = exempt ? 0 : Math.max(0, projected - threshold);
    rows.push({
      employeeKey: key,
      name: list[0].employeeName,
      role: mostCommon(list.map((s) => s.role)),
      department: list[0].department,
      scheduledHours: round2(scheduled),
      workedHours: worked === null ? null : round2(worked),
      projectedHours: round2(projected),
      overtimeHours: round2(ot),
      premiumCost: round2(ot * avgRate * 0.5),
      status: exempt ? "exempt" : projected > threshold ? "over" : projected >= threshold - warn ? "near" : "ok",
    });
  }
  return rows.sort((a, b) => b.projectedHours - a.projectedHours || a.name.localeCompare(b.name));
}

function mostCommon(xs: string[]): string {
  const c = new Map<string, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return Array.from(c.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "";
}

/* ------------------------------------------------------------------ schedule vs forecast */

export type StaffingTargets = {
  /** Fraction: 0.27 = 27% labor. */
  targetLaborPct: number;
  /** Sales per labor hour to staff to. Default: the day's average scheduled rate / targetLaborPct. */
  targetSplh?: number;
  /** How far from the target an hour may drift before it is flagged. Default 0.2 (20%). */
  tolerance?: number;
  /** Never suggest cutting below this many people. Default 2. */
  minPeople?: number;
};

export type HourStatus = "over" | "under" | "ok" | "prep";

export type HourComparison = {
  hour: number;
  forecastSales: number;
  people: number;
  laborHours: number;
  laborCost: number;
  /** laborCost / forecastSales; null when no sales are forecast for the hour. */
  laborPct: number | null;
  splh: number | null;
  /** Labor hours the forecast calls for at the target SPLH. */
  neededHours: number;
  status: HourStatus;
  /** People to cut (over) or add (under); 0 when ok. */
  change: number;
  /** Rough dollars saved by the cut / spent by the add. */
  dollars: number;
  /** The department with the most people on that hour, which is where a cut would come from. */
  department: Department | null;
};

export type StaffingSuggestion = { kind: "cut" | "add"; fromHour: number; toHour: number; people: number; dollars: number; department: Department | null; text: string };

export type DayComparison = {
  date: string;
  targets: { targetLaborPct: number; targetSplh: number; tolerance: number; minPeople: number };
  hours: HourComparison[];
  forecastSales: number;
  scheduledCost: number;
  scheduledHours: number;
  /** Scheduled cost over forecast sales for the whole day. */
  laborPct: number | null;
  /** The day's forecast sales over scheduled labor hours. */
  splh: number | null;
  /** Dollars of labor above/below what the target % allows on that sales forecast (positive = over). */
  varianceDollars: number;
  overHours: number;
  underHours: number;
  suggestions: StaffingSuggestion[];
};

export const hourLabel = (h: number): string => {
  const x = h % 24;
  return x === 0 ? "12am" : x < 12 ? `${x}am` : x === 12 ? "12pm" : `${x - 12}pm`;
};

/** Compare one day's scheduled labor with its hourly sales forecast. */
export function scheduleVsForecast(shifts: ScheduleShift[], date: string, forecast: HourlyPoint[], targets: StaffingTargets): DayComparison {
  const coverage = hourlyCoverage(shifts, date);
  const dayShifts = shifts.filter((s) => s.date === date);
  const totalHours = sum(coverage.map((c) => c.laborHours));
  const avgRate = totalHours > 0 ? sum(coverage.map((c) => c.cost)) / totalHours : 0;
  const targetSplh = targets.targetSplh ?? (targets.targetLaborPct > 0 && avgRate > 0 ? avgRate / targets.targetLaborPct : 0);
  const tol = targets.tolerance ?? 0.2;
  const minPeople = targets.minPeople ?? 2;
  const sales = new Map(forecast.map((f) => [f.hour, f.sales]));
  const hoursSet = new Set<number>([...coverage.map((c) => c.hour), ...forecast.filter((f) => f.sales > 0).map((f) => f.hour)]);
  const cov = new Map(coverage.map((c) => [c.hour, c]));

  const hours: HourComparison[] = Array.from(hoursSet)
    .sort((a, b) => a - b)
    .map((hour) => {
      const c = cov.get(hour);
      const s = sales.get(hour) ?? 0;
      const people = c?.people ?? 0;
      const lh = c?.laborHours ?? 0;
      const cost = c?.cost ?? 0;
      const needed = targetSplh > 0 ? s / targetSplh : 0;
      const rate = lh > 0 ? cost / lh : avgRate;
      const dominant = c ? (DEPARTMENTS.slice().sort((a, b) => c.byDept[b].people - c.byDept[a].people)[0]) : null;
      let status: HourStatus = "ok";
      let change = 0;
      if (s <= 0) status = lh > 0 ? "prep" : "ok";
      else if (targetSplh > 0) {
        const surplus = lh - needed;
        const deficit = needed - lh;
        if (surplus >= 1 && lh > needed * (1 + tol)) {
          change = Math.min(Math.floor(surplus), Math.max(0, people - minPeople));
          if (change >= 1) status = "over";
        } else if (deficit >= 1 && lh < needed * (1 - tol)) {
          change = Math.floor(deficit);
          status = "under";
        }
      }
      return {
        hour,
        forecastSales: round2(s),
        people,
        laborHours: round2(lh),
        laborCost: round2(cost),
        laborPct: s > 0 ? round2((cost / s) * 10000) / 10000 : null,
        splh: lh > 0 && s > 0 ? round2(s / lh) : null,
        neededHours: round2(needed),
        status,
        change: status === "ok" || status === "prep" ? 0 : change,
        dollars: status === "ok" || status === "prep" ? 0 : round2(change * rate),
        // A cut comes from the busiest department; which department to add to depends on the restaurant, so leave it open.
        department: status === "over" ? dominant : null,
      };
    });

  const forecastSales = sum(forecast.map((f) => f.sales));
  const scheduledCost = sum(dayShifts.map((s) => paidHours(s) * s.hourlyRate));
  const scheduledHours = sum(dayShifts.map(paidHours));
  return {
    date,
    targets: { targetLaborPct: targets.targetLaborPct, targetSplh: round2(targetSplh), tolerance: tol, minPeople },
    hours,
    forecastSales: round2(forecastSales),
    scheduledCost: round2(scheduledCost),
    scheduledHours: round2(scheduledHours),
    laborPct: forecastSales > 0 ? scheduledCost / forecastSales : null,
    splh: scheduledHours > 0 && forecastSales > 0 ? round2(forecastSales / scheduledHours) : null,
    varianceDollars: round2(scheduledCost - forecastSales * targets.targetLaborPct),
    overHours: hours.filter((h) => h.status === "over").length,
    underHours: hours.filter((h) => h.status === "under").length,
    suggestions: mergeSuggestions(hours),
  };
}

const money0 = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

/** Collapse runs of consecutive over/under hours into one suggestion each ("Cut 1 from 2pm to 5pm"). */
export function mergeSuggestions(hours: HourComparison[]): StaffingSuggestion[] {
  const out: StaffingSuggestion[] = [];
  let run: HourComparison[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const kind = run[0].status === "over" ? "cut" : "add";
    const people = Math.min(...run.map((r) => r.change));
    const dollars = round2(sum(run.map((r) => (r.dollars / Math.max(1, r.change)) * people)));
    const fromHour = run[0].hour;
    const toHour = run[run.length - 1].hour + 1;
    const dept = run.find((r) => r.department)?.department ?? null;
    const who = dept ? ` ${dept}` : kind === "add" ? (people === 1 ? " person" : " people") : "";
    // The suggestion is the number that holds for the whole run; say so when one hour needs more.
    const peak = run.reduce((a, r) => (r.change > a.change ? r : a), run[0]);
    const more = peak.change > people ? ` (${peak.change} at ${hourLabel(peak.hour)})` : "";
    out.push({
      kind,
      fromHour,
      toHour,
      people,
      dollars,
      department: dept,
      text:
        kind === "cut"
          ? `Cut ${people}${who} from ${hourLabel(fromHour)} to ${hourLabel(toHour)}${more}, saving about ${money0(dollars)}`
          : `Add ${people}${who} from ${hourLabel(fromHour)} to ${hourLabel(toHour)}${more}, about ${money0(dollars)} more labor`,
    });
    run = [];
  };
  for (const h of hours) {
    const flagged = h.status === "over" || h.status === "under";
    if (!flagged) {
      flush();
      continue;
    }
    if (run.length > 0 && (run[0].status !== h.status || h.hour !== run[run.length - 1].hour + 1)) flush();
    run.push(h);
  }
  flush();
  return out;
}
