/**
 * One-page shift summary: labor vs schedule, sales (and guests) vs forecast, what the alerts flagged,
 * what the manager did about it, and the outcome. Pure (no React, no DOM, no I/O) and identical in
 * labor-tracker-demo, churrasco-labor-tracker-demo and the private app (lib/shift-summary.ts).
 *
 * Input is a ShiftSnapshot: the hourly forecast and actuals, the shifts AS SCHEDULED, and the ordered
 * send-home / call-in actions. Actual labor is the schedule with the actions replayed on it, so the
 * "without actions" number is simply the schedule. The snapshot is what gets compressed into a share
 * link (encodeSnapshot / decodeSnapshot), so a link reproduces the page on any static host.
 */
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";

export type Tone = "success" | "warning" | "danger";

export type SnapshotHour = {
  label: string;
  forecastSales: number;
  /** Null for hours that have not closed yet. */
  actualSales: number | null;
  forecastGuests?: number;
  actualGuests?: number | null;
};

export type SnapshotShift = {
  id: string;
  /** Person or position label, e.g. "Gaucho 2". */
  name: string;
  role: string;
  /** Department id (one of snapshot.departments). */
  dept: string;
  /** Loaded hourly rate. */
  wage: number;
  /** Scheduled start hour index (inclusive) and end (exclusive). On-call shifts have start === end. */
  start: number;
  end: number;
  onCall?: boolean;
  mgmt?: boolean;
  training?: boolean;
  /**
   * State overtime (lib/overtime.ts): time-and-a-half from this many hours into the shift and double time
   * from `dtAt` (99 = never). Absent on older links: then `otAfterHours` applies, as before.
   */
  otAt?: number;
  dtAt?: number;
};

export type ActionKind = "send-home" | "call-in";
export type SnapshotAction = { hour: number; kind: ActionKind; shiftId: string };
export type SnapshotFlag = { hour: number; title: string; detail: string; tone: Tone };

/** Labor split the way the weekly and monthly breakdowns show it. Management and training are always included here. */
export type PeriodLines = { hourly: number; manager: number; training: number };
/** Totals for a run of days. `sales`/`guests` are actuals for past days; for days still ahead they equal the forecast. */
export type PeriodBlock = { days: number; sales: number; forecastSales: number; guests?: number; forecastGuests?: number; labor: PeriodLines };
/**
 * Week-to-date or month-to-date context around the shift's day. `prior` = the days of the period
 * before the shift date (actual sales and labor); `rest` = the days after it (forecast sales and
 * scheduled labor). The shift's own day comes from the snapshot itself.
 */
export type SnapshotPeriod = { id: "wtd" | "mtd"; label: string; prior: PeriodBlock; rest: PeriodBlock };
/** Labor budget: a % of sales, or dollars for the whole week and month (prorated by forecast sales to date). */
export type LaborBudget = { mode: "pct"; pct: number } | { mode: "dollars"; week: number; month: number };

export type ShiftSnapshot = {
  v: 1;
  kind: "restaurant" | "churrasco";
  restaurant: string;
  /** YYYY-MM-DD */
  date: string;
  /** e.g. "Friday" or "Friday dinner". */
  dayLabel?: string;
  /** Current hour index; hours.length means the day is closed. */
  now: number;
  hours: SnapshotHour[];
  /** Label for the hour after the last one, e.g. "10pm". */
  closeLabel: string;
  departments: { id: string; label: string }[];
  shifts: SnapshotShift[];
  actions: SnapshotAction[];
  flags: SnapshotFlag[];
  /** Target labor cost as a fraction, e.g. 0.3. */
  targetPct: number;
  otAfterHours?: number;
  /** Which state overtime rule applied, in one line (shifts then carry otAt / dtAt). */
  otRule?: string;
  /** Churrasco: show day labor excluding management and training next to the all-in number. */
  dayExcludesMgmtTraining?: boolean;
  scenario?: string;
  notes?: string;
  /** Week-to-date and month-to-date context (optional). */
  periods?: SnapshotPeriod[];
  /** Defaults to { mode: "pct", pct: targetPct }. Editable on the summary page and kept in the link. */
  laborBudget?: LaborBudget;
};

export type DeptRow = {
  id: string;
  label: string;
  schedHours: number;
  actualHours: number;
  schedCost: number;
  actualCost: number;
  otHours: number;
  otCost: number;
};

export type ActionRow = {
  hour: number;
  at: string;
  kind: ActionKind;
  who: string;
  role: string;
  /** Signed change to the day's labor: negative = saved. */
  hours: number;
  dollars: number;
};

export type TimelineItem =
  | { type: "flag"; hour: number; at: string; title: string; detail: string; tone: Tone }
  | ({ type: "action" } & ActionRow);

export type HourRow = SnapshotHour & {
  closed: boolean;
  schedLabor: number;
  actualLabor: number;
  schedHours: number;
  actualHours: number;
};

export type ShiftSummary = {
  snapshot: ShiftSnapshot;
  closed: boolean;
  asOf: string;
  hours: HourRow[];
  sales: { actualToDate: number; forecastToDate: number; forecastTotal: number; projectedTotal: number; variancePct: number };
  guests: { actualToDate: number; forecastToDate: number; forecastTotal: number; projectedTotal: number; variancePct: number } | null;
  labor: {
    schedCost: number;
    actualCost: number;
    schedHours: number;
    actualHours: number;
    otHours: number;
    otCost: number;
    /** Labor % = actual (or projected) labor / actual (or re-forecast) sales. */
    actualPct: number;
    /** Scheduled labor / forecast sales. */
    schedPct: number;
    targetPct: number;
    splh: number;
    schedSplh: number;
  };
  /** Day labor without management and training (only when dayExcludesMgmtTraining). */
  dayView: { cost: number; hours: number; pct: number; excludedCost: number; excludedHours: number } | null;
  departments: DeptRow[];
  actions: ActionRow[];
  timeline: TimelineItem[];
  outcome: { withoutCost: number; withoutPct: number; actualCost: number; actualPct: number; savedCost: number; savedHours: number };
  /** Week to date and month to date, including this shift's day. */
  periods: PeriodSummary[];
  narrative: string;
};

export type PeriodSummary = {
  id: "wtd" | "mtd";
  label: string;
  daysElapsed: number;
  daysTotal: number;
  /** True when today's figures are a projection (the shift is still open). */
  todayProjected: boolean;
  sales: { toDate: number; forecastToDate: number; varAmt: number; varPct: number; projected: number; forecastTotal: number };
  guests: { toDate: number; forecastToDate: number; varAmt: number; varPct: number; projected: number; forecastTotal: number } | null;
  labor: {
    hourly: number;
    manager: number;
    training: number;
    total: number;
    /** Total labor / sales to date. */
    pct: number;
    budget: number;
    budgetPct: number;
    /** Total - budget (positive = over budget). */
    varAmt: number;
    /** Labor to date + scheduled labor for the rest of the period. */
    projected: number;
    projectedPct: number;
    projectedBudget: number;
  };
};

/* ------------------------------------------------------------- labor core */

export type Span = { start: number; end: number };

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export const worksAt = (s: Span, h: number) => h >= s.start && h < s.end;

/** Cost of one hour of a shift: time-and-a-half once the shift already has `otAfter` hours in the day. */
/** Per-shift overtime marks (hours into the shift); see SnapshotShift.otAt. */
export type OtMarks = { otAt?: number | null; dtAt?: number | null };

/** Cost of one hour of a shift: double time from `dtAt`, time-and-a-half from `otAt` (else `otAfter`) hours in. */
export function hourCost(s: Span & { wage: number } & OtMarks, h: number, otAfter = 8): number {
  if (!worksAt(s, h)) return 0;
  const k = h - s.start;
  if (s.dtAt !== undefined && s.dtAt !== null && k >= s.dtAt) return s.wage * 2;
  return k >= (s.otAt ?? otAfter) ? s.wage * 1.5 : s.wage;
}

export const isOtHour = (s: Span & OtMarks, h: number, otAfter = 8) => worksAt(s, h) && h - s.start >= (s.otAt ?? otAfter);

export function shiftCost(s: Span & { wage: number } & OtMarks, otAfter = 8, from = 0, to = Infinity): number {
  let c = 0;
  for (let h = Math.max(s.start, from); h < Math.min(s.end, to); h++) c += hourCost(s, h, otAfter);
  return c;
}

export const shiftHours = (s: Span, from = 0, to = Infinity) => Math.max(0, Math.min(s.end, to) - Math.max(s.start, from));

/**
 * Replay send-home / call-in on the schedule. Send home at h: the shift ends at h. Call in at h: the
 * shift runs from h to close. Returns the adjusted span for every shift id.
 */
export function replayActions(shifts: SnapshotShift[], actions: SnapshotAction[], close: number): Record<string, Span> {
  const spans: Record<string, Span> = Object.fromEntries(shifts.map((s) => [s.id, { start: s.start, end: s.end }]));
  for (const a of actions) {
    const cur = spans[a.shiftId];
    if (!cur) continue;
    if (a.kind === "send-home") spans[a.shiftId] = { start: cur.start, end: Math.max(Math.min(cur.end, a.hour), Math.min(cur.start, a.hour)) };
    else spans[a.shiftId] = { start: a.hour, end: close };
  }
  return spans;
}

/* ---------------------------------------------------------------- summary */

const pctOf = (a: number, b: number) => (b > 0 ? a / b : 0);
const money0 = (n: number) => (n < 0 ? "-" : "") + "$" + Math.round(Math.abs(n)).toLocaleString("en-US");
const pct1 = (f: number) => (f * 100).toFixed(1) + "%";
const hrs = (n: number) => {
  const r = Math.round(Math.abs(n) * 10) / 10;
  return (Number.isInteger(r) ? String(r) : r.toFixed(1)) + (r === 1 ? " hr" : " hrs");
};

export const hourLabel = (snap: ShiftSnapshot, h: number) => (h >= snap.hours.length ? snap.closeLabel : snap.hours[h]?.label ?? snap.closeLabel);

export function buildShiftSummary(snap: ShiftSnapshot): ShiftSummary {
  const n = snap.hours.length;
  const now = Math.max(0, Math.min(n, Math.round(snap.now)));
  const closed = now >= n;
  const ot = snap.otAfterHours ?? 8;
  const spans = replayActions(snap.shifts, snap.actions, n);
  const marks = (s: SnapshotShift): OtMarks => ({ ...(s.otAt !== undefined ? { otAt: s.otAt } : {}), ...(s.dtAt !== undefined ? { dtAt: s.dtAt } : {}) });
  const sched = (s: SnapshotShift): Span & { wage: number } & OtMarks => ({ start: s.start, end: s.end, wage: s.wage, ...marks(s) });
  const actual = (s: SnapshotShift): Span & { wage: number } & OtMarks => ({ ...spans[s.id], wage: s.wage, ...marks(s) });

  const hours: HourRow[] = snap.hours.map((h, i) => ({
    ...h,
    closed: i < now,
    actualSales: i < now ? h.actualSales ?? 0 : null,
    actualGuests: h.forecastGuests === undefined ? undefined : i < now ? h.actualGuests ?? 0 : null,
    schedLabor: sum(snap.shifts.map((s) => hourCost(sched(s), i, ot))),
    actualLabor: sum(snap.shifts.map((s) => hourCost(actual(s), i, ot))),
    schedHours: snap.shifts.filter((s) => worksAt(sched(s), i)).length,
    actualHours: snap.shifts.filter((s) => worksAt(actual(s), i)).length,
  }));

  const actualToDate = sum(hours.slice(0, now).map((h) => h.actualSales ?? 0));
  const forecastToDate = sum(hours.slice(0, now).map((h) => h.forecastSales));
  const forecastTotal = sum(hours.map((h) => h.forecastSales));
  const ratio = forecastToDate > 0 ? actualToDate / forecastToDate : 1;
  const projectedTotal = actualToDate + sum(hours.slice(now).map((h) => h.forecastSales)) * ratio;
  const sales = { actualToDate, forecastToDate, forecastTotal, projectedTotal, variancePct: forecastToDate > 0 ? actualToDate / forecastToDate - 1 : 0 };

  const hasGuests = snap.hours.some((h) => h.forecastGuests !== undefined);
  let guests: ShiftSummary["guests"] = null;
  if (hasGuests) {
    const gA = sum(hours.slice(0, now).map((h) => h.actualGuests ?? 0));
    const gF = sum(hours.slice(0, now).map((h) => h.forecastGuests ?? 0));
    const gT = sum(hours.map((h) => h.forecastGuests ?? 0));
    const gr = gF > 0 ? gA / gF : 1;
    guests = { actualToDate: gA, forecastToDate: gF, forecastTotal: gT, projectedTotal: Math.round(gA + sum(hours.slice(now).map((h) => h.forecastGuests ?? 0)) * gr), variancePct: gF > 0 ? gA / gF - 1 : 0 };
  }

  const departments: DeptRow[] = snap.departments.map((d) => {
    const list = snap.shifts.filter((s) => s.dept === d.id);
    let otHours = 0;
    let otCost = 0;
    for (const s of list) {
      const a = actual(s);
      for (let h = a.start; h < a.end; h++) {
        if (isOtHour(a, h, ot)) {
          otHours += 1;
          otCost += s.wage * 0.5;
        }
      }
    }
    return {
      id: d.id,
      label: d.label,
      schedHours: sum(list.map((s) => shiftHours(sched(s)))),
      actualHours: sum(list.map((s) => shiftHours(actual(s)))),
      schedCost: round2(sum(list.map((s) => shiftCost(sched(s), ot)))),
      actualCost: round2(sum(list.map((s) => shiftCost(actual(s), ot)))),
      otHours,
      otCost: round2(otCost),
    };
  });

  const schedCost = sum(departments.map((d) => d.schedCost));
  const actualCost = sum(departments.map((d) => d.actualCost));
  const schedHours = sum(departments.map((d) => d.schedHours));
  const actualHours = sum(departments.map((d) => d.actualHours));
  const labor = {
    schedCost: round2(schedCost),
    actualCost: round2(actualCost),
    schedHours,
    actualHours,
    otHours: sum(departments.map((d) => d.otHours)),
    otCost: round2(sum(departments.map((d) => d.otCost))),
    actualPct: pctOf(actualCost, projectedTotal),
    schedPct: pctOf(schedCost, forecastTotal),
    targetPct: snap.targetPct,
    splh: pctOf(projectedTotal, actualHours),
    schedSplh: pctOf(forecastTotal, schedHours),
  };

  let dayView: ShiftSummary["dayView"] = null;
  if (snap.dayExcludesMgmtTraining) {
    const ex = snap.shifts.filter((s) => s.mgmt || s.training);
    const excludedCost = sum(ex.map((s) => shiftCost(actual(s), ot)));
    const excludedHours = sum(ex.map((s) => shiftHours(actual(s))));
    dayView = { cost: round2(actualCost - excludedCost), hours: actualHours - excludedHours, pct: pctOf(actualCost - excludedCost, projectedTotal), excludedCost: round2(excludedCost), excludedHours };
  }

  // Each action's effect = labor after it minus labor before it, replaying in order.
  const actions: ActionRow[] = [];
  for (let i = 0; i < snap.actions.length; i++) {
    const a = snap.actions[i];
    const s = snap.shifts.find((x) => x.id === a.shiftId);
    if (!s) continue;
    const before = replayActions(snap.shifts, snap.actions.slice(0, i), n)[s.id];
    const after = replayActions(snap.shifts, snap.actions.slice(0, i + 1), n)[s.id];
    actions.push({
      hour: a.hour,
      at: hourLabel(snap, a.hour),
      kind: a.kind,
      who: s.name,
      role: s.role,
      hours: shiftHours(after) - shiftHours(before),
      dollars: round2(shiftCost({ ...after, wage: s.wage, ...marks(s) }, ot) - shiftCost({ ...before, wage: s.wage, ...marks(s) }, ot)),
    });
  }

  const timeline: TimelineItem[] = [
    ...snap.flags.map((f) => ({ type: "flag" as const, hour: f.hour, at: hourLabel(snap, f.hour), title: f.title, detail: f.detail, tone: f.tone })),
    ...actions.map((a) => ({ type: "action" as const, ...a })),
  ].sort((x, y) => x.hour - y.hour || (x.type === y.type ? 0 : x.type === "flag" ? -1 : 1));

  const outcome = {
    withoutCost: labor.schedCost,
    withoutPct: pctOf(schedCost, projectedTotal),
    actualCost: labor.actualCost,
    actualPct: labor.actualPct,
    savedCost: round2(schedCost - actualCost),
    savedHours: schedHours - actualHours,
  };

  const asOf = closed ? `Closed (${snap.closeLabel})` : `As of ${hourLabel(snap, now)}`;
  // Today's labor by line, for the week-to-date and month-to-date sections (training wins over mgmt).
  const todayLines: PeriodLines = { hourly: 0, manager: 0, training: 0 };
  for (const sh of snap.shifts) {
    const c = shiftCost(actual(sh), ot);
    if (sh.training) todayLines.training += c;
    else if (sh.mgmt) todayLines.manager += c;
    else todayLines.hourly += c;
  }
  const periods = (snap.periods ?? []).map((p) =>
    summarizePeriod(p, {
      sales: projectedTotal,
      forecastSales: forecastTotal,
      ...(guests ? { guests: closed ? guests.actualToDate : guests.projectedTotal, forecastGuests: guests.forecastTotal } : {}),
      labor: todayLines,
    }, snap.laborBudget ?? { mode: "pct", pct: snap.targetPct }, !closed),
  );
  const summary: ShiftSummary = { snapshot: snap, closed, asOf, hours, sales, guests, labor, dayView, departments, actions, timeline, outcome, periods, narrative: "" };
  summary.narrative = narrative(summary);
  return summary;
}

const linesTotal = (l: PeriodLines) => l.hourly + l.manager + l.training;

/** Week/month to date = prior days + today; pace projection = to date + the rest of the period's forecast at today's pace. */
export function summarizePeriod(
  p: SnapshotPeriod,
  today: { sales: number; forecastSales: number; guests?: number; forecastGuests?: number; labor: PeriodLines },
  budget: LaborBudget,
  todayProjected = false,
): PeriodSummary {
  const salesTo = p.prior.sales + today.sales;
  const fcstTo = p.prior.forecastSales + today.forecastSales;
  const pace = fcstTo > 0 ? salesTo / fcstTo : 1;
  const projected = salesTo + p.rest.forecastSales * pace;
  const forecastTotal = fcstTo + p.rest.forecastSales;
  const hasGuests = today.guests !== undefined && p.prior.guests !== undefined;
  let guestsOut: PeriodSummary["guests"] = null;
  if (hasGuests) {
    const gTo = (p.prior.guests ?? 0) + (today.guests ?? 0);
    const gF = (p.prior.forecastGuests ?? 0) + (today.forecastGuests ?? 0);
    const gPace = gF > 0 ? gTo / gF : 1;
    guestsOut = { toDate: gTo, forecastToDate: gF, varAmt: gTo - gF, varPct: gF > 0 ? gTo / gF - 1 : 0, projected: Math.round(gTo + (p.rest.forecastGuests ?? 0) * gPace), forecastTotal: gF + (p.rest.forecastGuests ?? 0) };
  }
  const lines: PeriodLines = {
    hourly: round2(p.prior.labor.hourly + today.labor.hourly),
    manager: round2(p.prior.labor.manager + today.labor.manager),
    training: round2(p.prior.labor.training + today.labor.training),
  };
  const total = round2(linesTotal(lines));
  const projectedLabor = round2(total + linesTotal(p.rest.labor));
  let budgetTo: number;
  let projectedBudget: number;
  if (budget.mode === "pct") {
    budgetTo = budget.pct * salesTo;
    projectedBudget = budget.pct * projected;
  } else {
    const whole = p.id === "wtd" ? budget.week : budget.month;
    budgetTo = forecastTotal > 0 ? (whole * fcstTo) / forecastTotal : whole * ((p.prior.days + 1) / (p.prior.days + 1 + p.rest.days));
    projectedBudget = whole;
  }
  return {
    id: p.id,
    label: p.label,
    daysElapsed: p.prior.days + 1,
    daysTotal: p.prior.days + 1 + p.rest.days,
    todayProjected,
    sales: { toDate: round2(salesTo), forecastToDate: round2(fcstTo), varAmt: round2(salesTo - fcstTo), varPct: fcstTo > 0 ? salesTo / fcstTo - 1 : 0, projected: round2(projected), forecastTotal: round2(forecastTotal) },
    guests: guestsOut,
    labor: {
      ...lines,
      total,
      pct: salesTo > 0 ? total / salesTo : 0,
      budget: round2(budgetTo),
      budgetPct: salesTo > 0 ? budgetTo / salesTo : 0,
      varAmt: round2(total - budgetTo),
      projected: projectedLabor,
      projectedPct: projected > 0 ? projectedLabor / projected : 0,
      projectedBudget: round2(projectedBudget),
    },
  };
}

/** What a demo knows about one calendar day, used to build the week/month context. */
export type DayFigures = { forecastSales: number; actualSales: number; forecastGuests?: number; actualGuests?: number; labor: PeriodLines; schedLabor: PeriodLines };

const isoDate = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/**
 * Build the week-to-date (Monday start) and month-to-date periods around `date` from per-day figures.
 * Days before `date` use actuals; days after it use forecast sales and scheduled labor.
 */
export function buildPeriods(date: string, dayFigures: (iso: string, weekdayMon0: number) => DayFigures): SnapshotPeriod[] {
  const [y, m, d] = date.split("-").map(Number);
  const t0 = Date.UTC(y, m - 1, d);
  const dayMs = 86400000;
  const at = (t: number) => {
    const dt = new Date(t);
    return { iso: isoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()), wd: (dt.getUTCDay() + 6) % 7 };
  };
  const block = (ts: number[], past: boolean): PeriodBlock => {
    const b: PeriodBlock = { days: 0, sales: 0, forecastSales: 0, labor: { hourly: 0, manager: 0, training: 0 } };
    for (const t of ts) {
      const { iso, wd } = at(t);
      const f = dayFigures(iso, wd);
      const l = past ? f.labor : f.schedLabor;
      b.days += 1;
      b.forecastSales += f.forecastSales;
      b.sales += past ? f.actualSales : f.forecastSales;
      if (f.forecastGuests !== undefined) {
        b.forecastGuests = (b.forecastGuests ?? 0) + f.forecastGuests;
        b.guests = (b.guests ?? 0) + (past ? f.actualGuests ?? f.forecastGuests : f.forecastGuests);
      }
      b.labor.hourly += l.hourly;
      b.labor.manager += l.manager;
      b.labor.training += l.training;
    }
    // Keep the link short: cents only.
    b.sales = round2(b.sales);
    b.forecastSales = round2(b.forecastSales);
    b.labor = { hourly: round2(b.labor.hourly), manager: round2(b.labor.manager), training: round2(b.labor.training) };
    return b;
  };
  const range = (from: number, to: number) => {
    const out: number[] = [];
    for (let t = from; t <= to; t += dayMs) out.push(t);
    return out;
  };
  const wd = at(t0).wd;
  const monday = t0 - wd * dayMs;
  const sunday = monday + 6 * dayMs;
  const first = Date.UTC(y, m - 1, 1);
  const last = Date.UTC(y, m, 0);
  const short = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return [
    { id: "wtd", label: `Week of ${short(monday)}`, prior: block(range(monday, t0 - dayMs), true), rest: block(range(t0 + dayMs, sunday), false) },
    { id: "mtd", label: new Date(first).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }), prior: block(range(first, t0 - dayMs), true), rest: block(range(t0 + dayMs, last), false) },
  ];
}

/** A short, plain-English paragraph about the shift. */
export function narrative(s: ShiftSummary): string {
  const snap = s.snapshot;
  const day = snap.dayLabel ? `${snap.dayLabel} at ${snap.restaurant}` : snap.restaurant;
  const parts: string[] = [];
  const v = s.sales.variancePct;
  const dir = Math.abs(v) < 0.005 ? "right on" : v > 0 ? `${pct1(v)} over` : `${pct1(-v)} under`;
  if (s.sales.forecastToDate <= 0) {
    parts.push(`${day}: the shift has not started, so there are no actual sales yet. The forecast is ${money0(s.sales.forecastTotal)}.`);
  } else if (s.closed) {
    parts.push(`${day} finished at ${money0(s.sales.actualToDate)} in sales, ${dir} the ${money0(s.sales.forecastTotal)} forecast${s.guests ? ` (${s.guests.actualToDate.toLocaleString("en-US")} guests vs ${s.guests.forecastTotal.toLocaleString("en-US")} forecast)` : ""}.`);
  } else {
    parts.push(`${s.asOf}, ${day} is at ${money0(s.sales.actualToDate)} in sales, ${dir} forecast for the hours so far${s.guests ? ` (${s.guests.actualToDate} guests vs ${s.guests.forecastToDate})` : ""}, and is re-forecast to close at ${money0(s.sales.projectedTotal)}.`);
  }
  const lab = s.closed ? "Labor came in at" : "Labor is projected at";
  const vsTarget = s.labor.actualPct <= s.labor.targetPct ? "at or under" : "over";
  parts.push(`${lab} ${money0(s.labor.actualCost)} (${pct1(s.labor.actualPct)}), ${vsTarget} the ${pct1(s.labor.targetPct)} target, against ${money0(s.labor.schedCost)} scheduled.`);
  if (s.dayView) parts.push(`Without management and training, day labor is ${pct1(s.dayView.pct)}; those ${money0(s.dayView.excludedCost)} still count in the weekly and monthly totals.`);
  const sends = s.actions.filter((a) => a.kind === "send-home");
  const calls = s.actions.filter((a) => a.kind === "call-in");
  if (s.actions.length === 0) {
    parts.push(s.snapshot.flags.length ? `The alerts flagged ${s.snapshot.flags.length === 1 ? "one issue" : `${s.snapshot.flags.length} issues`}, but no one was sent home or called in.` : "No one was sent home or called in.");
  } else {
    const bits: string[] = [];
    if (sends.length) bits.push(`sent home ${sends.map((a) => `${a.who} at ${a.at}`).join(", ")}`);
    if (calls.length) bits.push(`called in ${calls.map((a) => `${a.who} at ${a.at}`).join(", ")}`);
    const net = s.outcome.savedCost;
    const effect = net > 0 ? `saving ${hrs(s.outcome.savedHours)} and ${money0(net)}` : net < 0 ? `adding ${hrs(-s.outcome.savedHours)} and ${money0(-net)} to cover the extra business` : "with no net change in labor";
    parts.push(`The team ${bits.join(" and ")}, ${effect}; without those moves labor would have been ${pct1(s.outcome.withoutPct)} instead of ${pct1(s.outcome.actualPct)}.`);
  }
  if (s.labor.otHours > 0) parts.push(`Overtime: ${hrs(s.labor.otHours)} (${money0(s.labor.otCost)} premium).`);
  const worst = [...s.departments].sort((a, b) => b.actualHours - b.schedHours - (a.actualHours - a.schedHours))[0];
  if (worst && worst.actualHours - worst.schedHours > 0) parts.push(`${worst.label} ran ${hrs(worst.actualHours - worst.schedHours)} over schedule.`);
  const per = s.periods.map((p) => {
    const name = p.id === "wtd" ? "week to date" : "month to date";
    return `${name} ${pct1(p.labor.pct)} vs ${pct1(p.labor.budgetPct)} budget (${money0(Math.abs(p.labor.varAmt))} ${p.labor.varAmt > 0 ? "over" : "under"}) on sales ${p.sales.varPct >= 0 ? `${pct1(p.sales.varPct)} ahead of` : `${pct1(-p.sales.varPct)} behind`} forecast`;
  });
  if (per.length) parts.push(`All-in labor is ${per.join("; ")}.`);
  return parts.join(" ");
}

/* ---------------------------------------------------------------- sharing */

export const SUMMARY_ROUTE = "#/summary/";

export function encodeSnapshot(snap: ShiftSnapshot): string {
  return compressToEncodedURIComponent(JSON.stringify(snap));
}

export function decodeSnapshot(encoded: string): ShiftSnapshot | null {
  try {
    const json = decompressFromEncodedURIComponent(encoded);
    if (!json) return null;
    return sanitizeSnapshot(JSON.parse(json));
  } catch {
    return null;
  }
}

/** The share URL for a snapshot: `${base}#/summary/<lz-string>`. */
export const summaryUrl = (base: string, snap: ShiftSnapshot) => `${base.replace(/#.*$/, "")}${SUMMARY_ROUTE}${encodeSnapshot(snap)}`;

/** Pull the encoded part out of a location hash, or null if this is not a summary route. */
export function summaryFromHash(hash: string): string | null {
  return hash.startsWith(SUMMARY_ROUTE) ? hash.slice(SUMMARY_ROUTE.length) : null;
}

const MAX_HOURS = 48;
const MAX_SHIFTS = 200;
const MAX_ITEMS = 100;
const str = (x: unknown, max = 120) => (typeof x === "string" ? x.slice(0, max) : "");
const numb = (x: unknown, lo = -1e9, hi = 1e9) => (typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null);
const TONES = new Set(["success", "warning", "danger"]);

/** Validate a decoded snapshot. Anything malformed returns null; strings and lists are capped. Links are untrusted input. */
export function sanitizeSnapshot(raw: unknown): ShiftSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || (o.kind !== "restaurant" && o.kind !== "churrasco")) return null;
  if (!Array.isArray(o.hours) || o.hours.length === 0 || o.hours.length > MAX_HOURS) return null;
  const hours: SnapshotHour[] = [];
  for (const h of o.hours) {
    if (!h || typeof h !== "object") return null;
    const r = h as Record<string, unknown>;
    const f = numb(r.forecastSales, 0);
    if (f === null) return null;
    const row: SnapshotHour = { label: str(r.label, 12), forecastSales: f, actualSales: r.actualSales === null ? null : numb(r.actualSales, 0) };
    if (r.forecastGuests !== undefined) {
      row.forecastGuests = numb(r.forecastGuests, 0) ?? 0;
      row.actualGuests = r.actualGuests === null ? null : numb(r.actualGuests, 0);
    }
    hours.push(row);
  }
  const n = hours.length;
  const departments = (Array.isArray(o.departments) ? o.departments : []).slice(0, 20).flatMap((d) => {
    const r = d as Record<string, unknown>;
    const id = str(r?.id, 30);
    return id ? [{ id, label: str(r.label, 40) || id }] : [];
  });
  if (!departments.length) return null;
  const deptIds = new Set(departments.map((d) => d.id));
  const shifts: SnapshotShift[] = [];
  for (const s of (Array.isArray(o.shifts) ? o.shifts : []).slice(0, MAX_SHIFTS)) {
    const r = s as Record<string, unknown>;
    const id = str(r?.id, 40);
    const wage = numb(r?.wage, 0, 1000);
    const start = numb(r?.start, 0, n);
    const end = numb(r?.end, 0, n);
    if (!id || wage === null || start === null || end === null || !deptIds.has(str(r.dept, 30))) continue;
    shifts.push({
      id,
      name: str(r.name, 60) || id,
      role: str(r.role, 60),
      dept: str(r.dept, 30),
      wage,
      start: Math.round(start),
      end: Math.max(Math.round(start), Math.round(end)),
      ...(r.onCall === true ? { onCall: true } : {}),
      ...(r.mgmt === true ? { mgmt: true } : {}),
      ...(r.training === true ? { training: true } : {}),
      ...(typeof r.otAt === "number" && Number.isFinite(r.otAt) && r.otAt >= 0 && r.otAt <= 99 ? { otAt: r.otAt } : {}),
      ...(typeof r.dtAt === "number" && Number.isFinite(r.dtAt) && r.dtAt >= 0 && r.dtAt <= 99 ? { dtAt: r.dtAt } : {}),
    });
  }
  const ids = new Set(shifts.map((s) => s.id));
  const actions: SnapshotAction[] = (Array.isArray(o.actions) ? o.actions : []).slice(0, MAX_ITEMS).flatMap((a) => {
    const r = a as Record<string, unknown>;
    const hour = numb(r?.hour, 0, n);
    const kind = r?.kind === "send-home" || r?.kind === "call-in" ? r.kind : null;
    const shiftId = str(r?.shiftId, 40);
    return hour !== null && kind && ids.has(shiftId) ? [{ hour: Math.round(hour), kind, shiftId }] : [];
  });
  const flags: SnapshotFlag[] = (Array.isArray(o.flags) ? o.flags : []).slice(0, MAX_ITEMS).flatMap((f) => {
    const r = f as Record<string, unknown>;
    const hour = numb(r?.hour, 0, n);
    const title = str(r?.title, 140);
    return hour !== null && title ? [{ hour: Math.round(hour), title, detail: str(r.detail, 400), tone: (TONES.has(r.tone as string) ? r.tone : "warning") as Tone }] : [];
  });
  const date = typeof o.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : "";
  return {
    v: 1,
    kind: o.kind,
    restaurant: str(o.restaurant, 80) || "Restaurant",
    date,
    ...(o.dayLabel ? { dayLabel: str(o.dayLabel, 40) } : {}),
    now: Math.round(numb(o.now, 0, n) ?? n),
    hours,
    closeLabel: str(o.closeLabel, 12) || "Close",
    departments,
    shifts,
    actions,
    flags,
    targetPct: numb(o.targetPct, 0, 1) ?? 0.3,
    ...(numb(o.otAfterHours, 1, 24) !== null ? { otAfterHours: numb(o.otAfterHours, 1, 24)! } : {}),
    ...(typeof o.otRule === "string" && o.otRule ? { otRule: o.otRule.slice(0, 300) } : {}),
    ...(o.dayExcludesMgmtTraining === true ? { dayExcludesMgmtTraining: true } : {}),
    ...(o.scenario ? { scenario: str(o.scenario, 40) } : {}),
    ...(typeof o.notes === "string" && o.notes ? { notes: o.notes.slice(0, 2000) } : {}),
    ...(Array.isArray(o.periods) ? { periods: sanitizePeriods(o.periods) } : {}),
    ...(sanitizeBudget(o.laborBudget) ? { laborBudget: sanitizeBudget(o.laborBudget)! } : {}),
  };
}

function sanitizeBlock(raw: unknown): PeriodBlock | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const l = (r.labor ?? {}) as Record<string, unknown>;
  const days = numb(r.days, 0, 31);
  const sales = numb(r.sales, 0);
  const forecastSales = numb(r.forecastSales, 0);
  const hourly = numb(l.hourly, 0);
  const manager = numb(l.manager, 0);
  const training = numb(l.training, 0);
  if (days === null || sales === null || forecastSales === null || hourly === null || manager === null || training === null) return null;
  const b: PeriodBlock = { days: Math.round(days), sales, forecastSales, labor: { hourly, manager, training } };
  if (r.guests !== undefined) {
    b.guests = numb(r.guests, 0) ?? 0;
    b.forecastGuests = numb(r.forecastGuests, 0) ?? 0;
  }
  return b;
}

function sanitizePeriods(list: unknown[]): SnapshotPeriod[] {
  return list.slice(0, 2).flatMap((p) => {
    const r = (p ?? {}) as Record<string, unknown>;
    const id = r.id === "wtd" || r.id === "mtd" ? r.id : null;
    const prior = sanitizeBlock(r.prior);
    const rest = sanitizeBlock(r.rest);
    return id && prior && rest ? [{ id, label: str(r.label, 40) || (id === "wtd" ? "Week" : "Month"), prior, rest }] : [];
  });
}

function sanitizeBudget(raw: unknown): LaborBudget | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.mode === "pct") {
    const v = numb(r.pct, 0.001, 1);
    return v === null ? null : { mode: "pct", pct: v };
  }
  if (r.mode === "dollars") {
    const w = numb(r.week, 0, 1e8);
    const mo = numb(r.month, 0, 1e8);
    return w === null || mo === null ? null : { mode: "dollars", week: w, month: mo };
  }
  return null;
}
