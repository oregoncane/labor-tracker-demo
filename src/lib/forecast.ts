/**
 * Restaurant sales forecast. Pure functions (no I/O, no clock reads) so every piece is unit tested
 * and the same file runs unchanged in the browser-only public demo.
 *
 * HOW A DAY'S FORECAST IS BUILT
 *   1. Baseline: weighted average of the same weekday over the last N normal weeks (recent weeks count
 *      more). "Normal" skips holidays, closed days and days with a manual event impact.
 *   2. Seasonality: in each prior year (aligned by 364 days so weekdays match) how did the level around
 *      the target date compare with the level around the baseline weeks? Averaged over years, shrunk
 *      toward 1. Captures "late June is always 8% above May".
 *   3. Year-over-year trend: this year's trailing 28 days vs the same 28 days last year (aligned).
 *   4. Two estimates are blended: A = baseline x seasonality, and B = last year's comparable day x YoY.
 *      (A and B overlap by design, so YoY is NOT also multiplied onto A: that would double count.)
 *   5. Holidays are aligned by holiday, not date: Thanksgiving is compared with prior Thanksgivings,
 *      expressed as a ratio to that year's normal same-weekday level, then applied to today's baseline.
 *   6. Manual events (impact %) multiply the statistical estimate.
 *   7. Reservation pace: covers booked so far versus what is usually booked at this lead time, turned
 *      into expected covers x average check, then blended in by how predictive reservations have been.
 *   8. An hourly curve (from hourly history when there is any) splits the day into hours and dayparts.
 *   9. A confidence range comes from recent dispersion (or from a back-test MAPE when supplied).
 * `backtest` replays history day by day using only what was known at the time and reports MAPE.
 */

/* ------------------------------------------------------------------ types */

export type DailyActual = {
  date: string; // YYYY-MM-DD
  netSales: number;
  covers: number | null;
  checks: number | null;
  /** hour (0-23) -> net sales, when hourly rows exist. */
  hourly: Record<number, number> | null;
};

export type SalesRowLike = {
  date: string;
  hour: number; // -1 = whole day / daypart row
  daypart: string;
  netSales: number;
  covers: number | null;
  checks: number | null;
};

export type ReservationLike = {
  date: string;
  time: string;
  partySize: number;
  status: "booked" | "seated" | "cancelled" | "no_show";
  /** Local "YYYY-MM-DDTHH:MM" when the booking was made, or null when unknown. */
  bookedAt: string | null;
  channel?: string | null;
};

export type CalendarEvent = {
  date: string;
  endDate?: string | null;
  name: string;
  kind?: string;
  /** Fraction: 0.2 = +20%, -0.3 = -30%. Null/undefined = informational only. */
  impactPct?: number | null;
};

export type ForecastInput = {
  history: DailyActual[];
  reservations?: ReservationLike[];
  events?: CalendarEvent[];
};

export type HourlyPoint = { hour: number; sales: number; share: number };
export type DaypartPoint = { name: string; sales: number; share: number };

export type ForecastFactors = {
  baseline: { value: number; weeks: number; cv: number } | null;
  seasonality: { factor: number; years: number } | null;
  yoy: { factor: number; days: number } | null;
  holiday: { id: string; name: string; ratio: number | null; years: number } | null;
  reservations: {
    used: boolean;
    reason?: string;
    leadDays: number;
    bookedCovers: number;
    expectedFinalCovers: number | null;
    typicalFinalCovers: number | null;
    /** expected final booked covers / typical (1.12 = booking 12% ahead of normal). */
    paceIndex: number | null;
    expectedCovers: number | null;
    avgCheck: number | null;
    estimate: number | null;
    weight: number;
    samples: number;
  } | null;
  event: { names: string[]; factor: number } | null;
  estimates: { A: number | null; B: number | null; statistical: number; final: number };
};

export type Forecast = {
  date: string;
  weekday: number;
  closed: boolean;
  value: number;
  low: number;
  high: number;
  confidence: "high" | "medium" | "low";
  covers: number | null;
  avgCheck: number | null;
  hourly: HourlyPoint[];
  dayparts: DaypartPoint[];
  curveSource: "history" | "default";
  factors: ForecastFactors;
  notes: string[];
};

export type ForecastOptions = {
  /** "Now": history before this date and bookings made on or before it are known. */
  asOf: string;
  weeks?: number;
  decay?: number;
  /** When supplied (from `backtest`), sizes the confidence range. */
  calibratedMape?: number | null;
};

/* ------------------------------------------------------------------ dates */

const DAY_MS = 86_400_000;
export const toDayNumber = (iso: string): number => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};
export const fromDayNumber = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number): string => fromDayNumber(toDayNumber(iso) + n);
export const daysBetween = (a: string, b: string): number => toDayNumber(b) - toDayNumber(a);
/** 0 = Sunday ... 6 = Saturday. */
export const weekdayOf = (iso: string): number => (((toDayNumber(iso) + 4) % 7) + 7) % 7;
export const isoDate = (y: number, m: number, d: number): string => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/* ------------------------------------------------------------------ holidays (US) */

/** Nth (1-based) given weekday of a month. */
function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  const first = weekdayOf(isoDate(year, month, 1));
  return isoDate(year, month, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
}

function lastWeekday(year: number, month: number, weekday: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = weekdayOf(isoDate(year, month, lastDay));
  return isoDate(year, month, lastDay - ((last - weekday + 7) % 7));
}

/** Western Easter Sunday (anonymous Gregorian computus). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return isoDate(year, month, day);
}

export type HolidayDef = { id: string; name: string; date: (year: number) => string };

/** Order matters when two fall on one date: the first wins. */
export const HOLIDAYS: HolidayDef[] = [
  { id: "new_years_day", name: "New Year's Day", date: (y) => isoDate(y, 1, 1) },
  { id: "new_years_eve", name: "New Year's Eve", date: (y) => isoDate(y, 12, 31) },
  { id: "christmas", name: "Christmas Day", date: (y) => isoDate(y, 12, 25) },
  { id: "christmas_eve", name: "Christmas Eve", date: (y) => isoDate(y, 12, 24) },
  { id: "thanksgiving", name: "Thanksgiving", date: (y) => nthWeekday(y, 11, 4, 4) },
  { id: "thanksgiving_eve", name: "Day before Thanksgiving", date: (y) => addDays(nthWeekday(y, 11, 4, 4), -1) },
  { id: "black_friday", name: "Black Friday", date: (y) => addDays(nthWeekday(y, 11, 4, 4), 1) },
  { id: "easter", name: "Easter Sunday", date: (y) => easterSunday(y) },
  { id: "good_friday", name: "Good Friday", date: (y) => addDays(easterSunday(y), -2) },
  { id: "mothers_day", name: "Mother's Day", date: (y) => nthWeekday(y, 5, 0, 2) },
  { id: "fathers_day", name: "Father's Day", date: (y) => nthWeekday(y, 6, 0, 3) },
  { id: "valentines_day", name: "Valentine's Day", date: (y) => isoDate(y, 2, 14) },
  { id: "memorial_day", name: "Memorial Day", date: (y) => lastWeekday(y, 5, 1) },
  { id: "independence_day", name: "Independence Day", date: (y) => isoDate(y, 7, 4) },
  { id: "labor_day", name: "Labor Day", date: (y) => nthWeekday(y, 9, 1, 1) },
  { id: "halloween", name: "Halloween", date: (y) => isoDate(y, 10, 31) },
  { id: "mlk_day", name: "Martin Luther King Jr. Day", date: (y) => nthWeekday(y, 1, 1, 3) },
  { id: "presidents_day", name: "Presidents' Day", date: (y) => nthWeekday(y, 2, 1, 3) },
  { id: "st_patricks_day", name: "St. Patrick's Day", date: (y) => isoDate(y, 3, 17) },
  { id: "cinco_de_mayo", name: "Cinco de Mayo", date: (y) => isoDate(y, 5, 5) },
];

const holidayYearCache = new Map<number, Map<string, HolidayDef>>();

function holidaysForYear(year: number): Map<string, HolidayDef> {
  let m = holidayYearCache.get(year);
  if (!m) {
    m = new Map();
    for (const h of HOLIDAYS) {
      const d = h.date(year);
      if (!m.has(d)) m.set(d, h);
    }
    holidayYearCache.set(year, m);
  }
  return m;
}

export function holidayOn(date: string): { id: string; name: string } | null {
  const h = holidaysForYear(Number(date.slice(0, 4))).get(date);
  return h ? { id: h.id, name: h.name } : null;
}

/** The date a holiday falls on in `year`, or null for an unknown id. */
export function holidayDate(id: string, year: number): string | null {
  const h = HOLIDAYS.find((x) => x.id === id);
  return h ? h.date(year) : null;
}

/* ------------------------------------------------------------------ history indexing */

/** Roll raw sales rows (daily, daypart or hourly) up to one record per date. */
export function buildDailyActuals(rows: SalesRowLike[]): DailyActual[] {
  const byDate = new Map<string, SalesRowLike[]>();
  for (const r of rows) {
    const list = byDate.get(r.date);
    if (list) list.push(r);
    else byDate.set(r.date, [r]);
  }
  const out: DailyActual[] = [];
  for (const [date, list] of byDate) {
    const total = list.find((r) => r.hour === -1 && r.daypart === "");
    const hourRows = list.filter((r) => r.hour >= 0);
    const hourly: Record<number, number> = {};
    for (const r of hourRows) hourly[r.hour] = (hourly[r.hour] ?? 0) + r.netSales;
    const sum = (f: (r: SalesRowLike) => number | null) => {
      let any = false;
      let s = 0;
      for (const r of list) {
        const v = f(r);
        if (v !== null) {
          any = true;
          s += v;
        }
      }
      return any ? s : null;
    };
    if (total) {
      out.push({ date, netSales: total.netSales, covers: total.covers, checks: total.checks, hourly: hourRows.length ? hourly : null });
    } else {
      out.push({
        date,
        netSales: list.reduce((s, r) => s + r.netSales, 0),
        covers: sum((r) => r.covers),
        checks: sum((r) => r.checks),
        hourly: hourRows.length ? hourly : null,
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export type ForecastContext = {
  days: Map<string, DailyActual>;
  firstDate: string | null;
  lastDate: string | null;
  reservationsByDate: Map<string, ReservationLike[]>;
  events: CalendarEvent[];
  /** date -> product of event factors, and names. */
  eventImpact: Map<string, { factor: number; names: string[]; closure: boolean }>;
};

export function prepareContext(input: ForecastInput): ForecastContext {
  const days = new Map<string, DailyActual>();
  for (const d of input.history) days.set(d.date, d);
  const sorted = [...days.keys()].sort();
  const reservationsByDate = new Map<string, ReservationLike[]>();
  for (const r of input.reservations ?? []) {
    const list = reservationsByDate.get(r.date);
    if (list) list.push(r);
    else reservationsByDate.set(r.date, [r]);
  }
  const events = input.events ?? [];
  const eventImpact = new Map<string, { factor: number; names: string[]; closure: boolean }>();
  for (const e of events) {
    const end = e.endDate && e.endDate >= e.date ? e.endDate : e.date;
    const closure = e.kind === "closure";
    if (e.impactPct === null || e.impactPct === undefined) {
      if (!closure) continue;
    }
    const span = Math.min(366, daysBetween(e.date, end));
    for (let i = 0; i <= span; i++) {
      const date = addDays(e.date, i);
      const cur = eventImpact.get(date) ?? { factor: 1, names: [], closure: false };
      cur.factor *= 1 + (e.impactPct ?? 0);
      cur.names.push(e.name);
      cur.closure = cur.closure || closure;
      eventImpact.set(date, cur);
    }
  }
  return {
    days,
    firstDate: sorted[0] ?? null,
    lastDate: sorted[sorted.length - 1] ?? null,
    reservationsByDate,
    events,
    eventImpact,
  };
}

/** A day that says something about "a normal day": has sales, is not a holiday, closure or adjusted event day. */
export function isNormalDay(ctx: ForecastContext, date: string): boolean {
  const d = ctx.days.get(date);
  if (!d || d.netSales <= 0) return false;
  if (holidayOn(date)) return false;
  return !ctx.eventImpact.has(date);
}

/* ------------------------------------------------------------------ stats helpers */

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const shrink = (x: number, k: number) => 1 + (x - 1) * k;
const round2 = (n: number) => Math.round(n * 100) / 100;

function weightedStats(values: number[], weights: number[]): { mean: number; sd: number; cv: number } {
  const wsum = weights.reduce((a, b) => a + b, 0);
  const mean = values.reduce((s, v, i) => s + v * weights[i], 0) / wsum;
  const variance = values.reduce((s, v, i) => s + weights[i] * (v - mean) ** 2, 0) / wsum;
  const sd = Math.sqrt(variance);
  return { mean, sd, cv: mean > 0 ? sd / mean : 0 };
}

/* ------------------------------------------------------------------ baseline */

export type BaselineSample = { date: string; sales: number; weight: number };
export type Baseline = {
  value: number;
  cv: number;
  samples: BaselineSample[];
  /** Same-weekday records present in the lookback vs those that were zero (closed). */
  closedShare: number;
  present: number;
};

/** Same-weekday weighted average over the last `weeks` normal days known by `lastKnown`. */
export function baselineFor(ctx: ForecastContext, date: string, lastKnown: string, weeks = 8, decay = 0.85, maxLookbackWeeks = 20): Baseline | null {
  const samples: BaselineSample[] = [];
  let present = 0;
  let closed = 0;
  let d = addDays(date, -7);
  while (daysBetween(d, lastKnown) < 0) d = addDays(d, -7); // skip same-weekday dates that are not known yet
  for (let k = 0; k < maxLookbackWeeks && samples.length < weeks; k++, d = addDays(d, -7)) {
    const rec = ctx.days.get(d);
    if (!rec) continue;
    if (!holidayOn(d) && !ctx.eventImpact.has(d)) {
      present++;
      if (rec.netSales <= 0) closed++;
    }
    if (isNormalDay(ctx, d)) samples.push({ date: d, sales: rec.netSales, weight: decay ** samples.length });
  }
  if (samples.length === 0) return present > 0 && closed === present ? { value: 0, cv: 0, samples: [], closedShare: 1, present } : null;
  const st = weightedStats(samples.map((s) => s.sales), samples.map((s) => s.weight));
  return { value: st.mean, cv: st.cv, samples, closedShare: present > 0 ? closed / present : 0, present };
}

/* ------------------------------------------------------------------ yoy + seasonality */

/** Trailing-window growth vs the same window a year earlier (364-day aligned, normal days present in both). */
export function yoyFactor(ctx: ForecastContext, lastKnown: string, windowDays = 28): { factor: number; days: number } | null {
  let recent = 0;
  let prior = 0;
  let n = 0;
  for (let j = 0; j < windowDays; j++) {
    const d = addDays(lastKnown, -j);
    const ly = addDays(d, -364);
    if (!isNormalDay(ctx, d) || !isNormalDay(ctx, ly)) continue;
    recent += ctx.days.get(d)!.netSales;
    prior += ctx.days.get(ly)!.netSales;
    n++;
  }
  if (n < Math.min(12, Math.floor(windowDays / 2)) || prior <= 0) return null;
  return { factor: clamp(recent / prior, 0.5, 2), days: n };
}

/**
 * Mean daily sales over a window of normal days, balanced by weekday (the mean of the per-weekday means) so
 * that excluding a holiday or closed day does not tilt the window toward busier or quieter weekdays.
 */
function windowMean(ctx: ForecastContext, centerOrEnd: string, before: number, after: number): { mean: number; n: number } {
  const sums = new Array<number>(7).fill(0);
  const counts = new Array<number>(7).fill(0);
  let n = 0;
  for (let j = -before; j <= after; j++) {
    const d = addDays(centerOrEnd, j);
    if (!isNormalDay(ctx, d)) continue;
    const w = weekdayOf(d);
    sums[w] += ctx.days.get(d)!.netSales;
    counts[w]++;
    n++;
  }
  const means = sums.map((s, w) => (counts[w] > 0 ? s / counts[w] : null)).filter((m): m is number => m !== null);
  return { mean: means.length ? means.reduce((a, b) => a + b, 0) / means.length : 0, n };
}

const YEAR_WEIGHTS = [1, 0.6, 0.4];

/**
 * How much the level usually moves between the baseline period (the 28 days before `lastKnown`) and the
 * 21 days around the target date, across prior years. 1 = no seasonal move.
 */
export function seasonalityFactor(ctx: ForecastContext, date: string, lastKnown: string): { factor: number; years: number } | null {
  let num = 0;
  let den = 0;
  let years = 0;
  for (let k = 1; k <= 3; k++) {
    const shift = 364 * k;
    const target = windowMean(ctx, addDays(date, -shift), 10, 10);
    const base = windowMean(ctx, addDays(lastKnown, -shift), 27, 0);
    if (target.n < 10 || base.n < 14 || base.mean <= 0) continue;
    const ratio = target.mean / base.mean;
    num += YEAR_WEIGHTS[k - 1] * ratio;
    den += YEAR_WEIGHTS[k - 1];
    years++;
  }
  if (years === 0) return null;
  return { factor: clamp(shrink(num / den, 0.8), 0.6, 1.6), years };
}

/* ------------------------------------------------------------------ holiday alignment */

/**
 * For a holiday date, how that holiday ran versus a normal same-weekday level in prior years
 * (e.g. Thanksgiving = 0.55 of a normal Thursday). Compares like with like: the same holiday.
 */
export function holidayRatio(ctx: ForecastContext, holidayId: string, date: string): { ratio: number; years: number; lastYearSales: number | null; allClosed: boolean; sawYears: number } | null {
  const year = Number(date.slice(0, 4));
  let num = 0;
  let den = 0;
  let years = 0;
  let lastYearSales: number | null = null;
  let closedYears = 0;
  let sawYears = 0;
  for (let k = 1; k <= 3; k++) {
    const hd = holidayDate(holidayId, year - k);
    if (!hd) continue;
    const rec = ctx.days.get(hd);
    if (!rec) continue;
    sawYears++;
    if (rec.netSales <= 0) {
      closedYears++;
      continue;
    }
    const base = baselineFor(ctx, hd, addDays(hd, -1));
    if (!base || base.value <= 0) continue;
    num += YEAR_WEIGHTS[k - 1] * (rec.netSales / base.value);
    den += YEAR_WEIGHTS[k - 1];
    years++;
    if (k === 1) lastYearSales = rec.netSales;
  }
  if (years === 0) return sawYears > 0 && closedYears === sawYears ? { ratio: 0, years: 0, lastYearSales: null, allClosed: true, sawYears } : null;
  return { ratio: clamp(num / den, 0.1, 4), years, lastYearSales, allClosed: false, sawYears };
}

/* ------------------------------------------------------------------ reservation pace */

const countsAsBooked = (r: ReservationLike) => r.status !== "cancelled" && !/walk/i.test(r.channel ?? "");

function bookedDateOf(r: ReservationLike): string | null {
  return r.bookedAt ? r.bookedAt.slice(0, 10) : null;
}

/** Covers on the books for `date` that were known by the end of `knownBy` (null bookedAt counts as known). */
export function bookedCoversAt(ctx: ForecastContext, date: string, knownBy: string): number {
  let n = 0;
  for (const r of ctx.reservationsByDate.get(date) ?? []) {
    if (!countsAsBooked(r)) continue;
    const b = bookedDateOf(r);
    if (b !== null && b > knownBy) continue;
    n += r.partySize;
  }
  return n;
}

type PaceResult = NonNullable<ForecastFactors["reservations"]>;

export function reservationPace(
  ctx: ForecastContext,
  date: string,
  asOf: string,
  lastKnown: string,
  baseline: Baseline | null,
  opts: { weeks?: number } = {},
): PaceResult | null {
  const rows = ctx.reservationsByDate.get(date);
  if (!rows || rows.length === 0) return null;
  const leadDays = Math.max(0, daysBetween(asOf, date));
  const bookedCovers = bookedCoversAt(ctx, date, asOf);
  const none = (reason: string, samples = 0): PaceResult => ({
    used: false, reason, leadDays, bookedCovers, expectedFinalCovers: null, typicalFinalCovers: null,
    paceIndex: null, expectedCovers: null, avgCheck: null, estimate: null, weight: 0, samples,
  });
  if (bookedCovers <= 0) return none("No active reservations on file for this date.");

  // Comparable days: same weekday, normal, with reservation data, up to 12 of them.
  const maxSamples = Math.max(opts.weeks ?? 8, 12);
  type Comp = { date: string; sales: number; covers: number | null; finalBooked: number; atLead: number | null; weight: number };
  const comps: Comp[] = [];
  let d = addDays(date, -7);
  while (daysBetween(d, lastKnown) < 0) d = addDays(d, -7);
  for (let k = 0; k < 26 && comps.length < maxSamples; k++, d = addDays(d, -7)) {
    if (!isNormalDay(ctx, d)) continue;
    const hist = ctx.reservationsByDate.get(d);
    if (!hist || hist.length === 0) continue;
    const finalBooked = hist.filter(countsAsBooked).reduce((s, r) => s + r.partySize, 0);
    if (finalBooked <= 0) continue;
    const allKnown = hist.every((r) => r.bookedAt !== null);
    const atLead = allKnown ? bookedCoversAt(ctx, d, addDays(d, -leadDays)) : null;
    const rec = ctx.days.get(d)!;
    comps.push({ date: d, sales: rec.netSales, covers: rec.covers, finalBooked, atLead, weight: 0.9 ** comps.length });
  }
  if (comps.length < 4) return none("Not enough past days with reservation data to compare (need 4+).", comps.length);

  // Fraction of the final booked covers that is normally on the books at this lead time.
  let fraction = 1;
  if (leadDays > 0) {
    const f = comps.filter((c) => c.atLead !== null).map((c) => ({ v: Math.min(1, c.atLead! / c.finalBooked), w: c.weight }));
    if (f.length < 4) return none("History has no booking dates ('created' column), so covers booked at this lead time cannot be compared.", f.length);
    fraction = f.reduce((s, x) => s + x.v * x.w, 0) / f.reduce((s, x) => s + x.w, 0);
    if (fraction < 0.05) return none("Too little is usually booked this far out to be useful.", f.length);
  }

  const wsum = comps.reduce((s, c) => s + c.weight, 0);
  const typical = comps.reduce((s, c) => s + c.finalBooked * c.weight, 0) / wsum;
  const expectedFinal = bookedCovers / fraction;
  const paceIndex = clamp(expectedFinal / typical, 0.4, 2.2);

  // Sales per booked cover: covers x average check when covers are known, otherwise straight sales/booked.
  const withCovers = comps.filter((c) => c.covers !== null && c.covers > 0);
  let estimate: number;
  let expectedCovers: number | null = null;
  let avgCheck: number | null = null;
  if (withCovers.length >= 4) {
    const w2 = withCovers.reduce((s, c) => s + c.weight, 0);
    const coverRatio = withCovers.reduce((s, c) => s + (c.covers! / c.finalBooked) * c.weight, 0) / w2;
    avgCheck = withCovers.reduce((s, c) => s + (c.sales / c.covers!) * c.weight, 0) / w2;
    expectedCovers = expectedFinal * coverRatio;
    estimate = expectedCovers * avgCheck;
  } else {
    estimate = (expectedFinal * comps.reduce((s, c) => s + (c.sales / c.finalBooked) * c.weight, 0)) / wsum;
  }
  if (baseline && baseline.value > 0) estimate = clamp(estimate, baseline.value * 0.4, baseline.value * 2.5);

  // How much to trust it, measured rather than guessed: replay the pace method on each comparable day
  // (leave one out) and compare its error with the error of the plain statistical estimate (the
  // spread of those same days). Inverse-variance weighting then favours whichever has been tighter.
  const usable = comps.filter((c) => (leadDays === 0 ? true : c.atLead !== null));
  let sigmaPace = 0.25;
  if (usable.length >= 4) {
    const errs: number[] = [];
    for (const c of usable) {
      const others = usable.filter((o) => o !== c);
      const fr = leadDays === 0 ? 1 : others.reduce((s, o) => s + Math.min(1, o.atLead! / o.finalBooked) * o.weight, 0) / others.reduce((s, o) => s + o.weight, 0);
      const ratio = others.reduce((s, o) => s + o.sales * o.weight, 0) / others.reduce((s, o) => s + o.finalBooked * o.weight, 0);
      const known = leadDays === 0 ? c.finalBooked : c.atLead!;
      if (fr <= 0.02) continue;
      errs.push(((known / fr) * ratio) / c.sales - 1);
    }
    if (errs.length >= 4) sigmaPace = Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length);
  }
  const sigmaStat = Math.max(0.03, baseline?.cv ?? 0.12);
  const weight = clamp(sigmaStat ** 2 / (sigmaStat ** 2 + Math.max(0.02, sigmaPace) ** 2), 0, 0.7);

  return {
    used: weight > 0.03,
    leadDays,
    bookedCovers,
    expectedFinalCovers: round2(expectedFinal),
    typicalFinalCovers: round2(typical),
    paceIndex: round2(paceIndex),
    expectedCovers: expectedCovers === null ? null : round2(expectedCovers),
    avgCheck: avgCheck === null ? null : round2(avgCheck),
    estimate: round2(estimate),
    weight: round2(weight),
    samples: comps.length,
  };
}

/* ------------------------------------------------------------------ hourly curve */

/** Casual-dining shape (11am-10pm, dinner heavy) used until the restaurant has hourly history. */
export const DEFAULT_HOURLY_SHAPE: Record<number, number> = {
  11: 0.05, 12: 0.09, 13: 0.07, 14: 0.035, 15: 0.02, 16: 0.03, 17: 0.085, 18: 0.15, 19: 0.165, 20: 0.14, 21: 0.09, 22: 0.04,
};

export function daypartOf(hour: number): "Lunch" | "Afternoon" | "Dinner" {
  return hour < 15 ? "Lunch" : hour < 17 ? "Afternoon" : "Dinner";
}

export function hourlyShares(ctx: ForecastContext, date: string, lastKnown: string, weeks = 8): { shares: Record<number, number>; source: "history" | "default"; days: number } {
  const acc: Record<number, number> = {};
  let wsum = 0;
  let used = 0;
  let d = addDays(date, -7);
  while (daysBetween(d, lastKnown) < 0) d = addDays(d, -7);
  for (let k = 0; k < 20 && used < weeks; k++, d = addDays(d, -7)) {
    if (!isNormalDay(ctx, d)) continue;
    const h = ctx.days.get(d)!.hourly;
    if (!h) continue;
    const total = Object.values(h).reduce((a, b) => a + b, 0);
    if (total <= 0) continue;
    const w = 0.85 ** used;
    for (const [hour, v] of Object.entries(h)) acc[Number(hour)] = (acc[Number(hour)] ?? 0) + (v / total) * w;
    wsum += w;
    used++;
  }
  if (used >= 2) {
    const shares: Record<number, number> = {};
    for (const [h, v] of Object.entries(acc)) shares[Number(h)] = v / wsum;
    return { shares, source: "history", days: used };
  }
  const total = Object.values(DEFAULT_HOURLY_SHAPE).reduce((a, b) => a + b, 0);
  const shares: Record<number, number> = {};
  for (const [h, v] of Object.entries(DEFAULT_HOURLY_SHAPE)) shares[Number(h)] = v / total;
  return { shares, source: "default", days: 0 };
}

export function splitHourly(total: number, shares: Record<number, number>): { hourly: HourlyPoint[]; dayparts: DaypartPoint[] } {
  const hours = Object.keys(shares).map(Number).sort((a, b) => a - b);
  const norm = hours.reduce((s, h) => s + shares[h], 0) || 1;
  const hourly = hours.map((hour) => ({ hour, sales: round2((total * shares[hour]) / norm), share: shares[hour] / norm }));
  const dp = new Map<string, number>();
  for (const p of hourly) dp.set(daypartOf(p.hour), (dp.get(daypartOf(p.hour)) ?? 0) + p.sales);
  const dayparts = ["Lunch", "Afternoon", "Dinner"]
    .filter((n) => dp.has(n))
    .map((name) => ({ name, sales: round2(dp.get(name)!), share: total > 0 ? dp.get(name)! / total : 0 }));
  return { hourly, dayparts };
}

/* ------------------------------------------------------------------ the forecast */

const Z80 = 1.28;

/** Forecast one day using only what was known at the start of `opts.asOf`. */
export function forecastDay(ctx: ForecastContext, date: string, opts: ForecastOptions): Forecast {
  const asOf = opts.asOf;
  const lastKnown = addDays(asOf, -1);
  const weeks = opts.weeks ?? 8;
  const decay = opts.decay ?? 0.85;
  const notes: string[] = [];
  const weekday = weekdayOf(date);

  const empty = (closed: boolean, note: string): Forecast => {
    const shares = hourlyShares(ctx, date, lastKnown, weeks);
    const split = splitHourly(0, shares.shares);
    return {
      date, weekday, closed, value: 0, low: 0, high: 0, confidence: closed ? "medium" : "low", covers: null, avgCheck: null,
      hourly: split.hourly, dayparts: split.dayparts, curveSource: shares.source,
      factors: { baseline: null, seasonality: null, yoy: null, holiday: null, reservations: null, event: null, estimates: { A: null, B: null, statistical: 0, final: 0 } },
      notes: [note],
    };
  };

  const impact = ctx.eventImpact.get(date);
  if (impact?.closure) return empty(true, `Closed (${impact.names.join(", ")}).`);

  const baseline = baselineFor(ctx, date, lastKnown, weeks, decay);
  const hol = holidayOn(date);
  const holInfo = hol ? holidayRatio(ctx, hol.id, date) : null;

  if (baseline && baseline.value === 0 && baseline.samples.length === 0) return empty(true, "Usually closed on this weekday.");
  if (baseline && baseline.present >= 3 && baseline.closedShare >= 0.6) return empty(true, "Usually closed on this weekday.");
  if (holInfo?.allClosed) return empty(true, `${hol!.name}: closed in every prior year on record.`);

  const yoy = yoyFactor(ctx, lastKnown);
  const seasonal = hol ? null : seasonalityFactor(ctx, date, lastKnown);

  if (!baseline) {
    return {
      ...empty(false, "Not enough history for this weekday: add at least a few weeks of sales."),
      confidence: "low",
    };
  }

  // Estimate A: recent same-weekday level, moved for season (or aligned to the holiday).
  let A = baseline.value * (seasonal?.factor ?? 1);
  let B: number | null = null;
  const holidayFactor = holInfo && !holInfo.allClosed ? holInfo.ratio : null;
  if (hol && holidayFactor !== null) {
    A = baseline.value * holidayFactor;
    if (holInfo!.lastYearSales !== null) B = holInfo!.lastYearSales * (yoy?.factor ?? 1);
  } else if (!hol) {
    // Estimate B: last year's comparable day, trended by YoY. Neighbouring weeks smooth one-off noise.
    let num = 0;
    let den = 0;
    for (const [off, w] of [[364, 2], [371, 1], [357, 1]] as const) {
      const ly = addDays(date, -off);
      if (isNormalDay(ctx, ly)) {
        num += ctx.days.get(ly)!.netSales * w;
        den += w;
      }
    }
    if (den > 0 && yoy) B = (num / den) * yoy.factor;
  }
  if (hol && holidayFactor === null) notes.push(`No prior ${hol.name} in the history: using a normal ${["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"][weekday]} level, with a wide range.`);

  let statistical = B !== null ? 0.6 * A + 0.4 * B : A;

  let eventInfo: ForecastFactors["event"] = null;
  if (impact && !impact.closure) {
    const factor = clamp(impact.factor, 0.05, 6);
    statistical *= factor;
    eventInfo = { names: impact.names, factor: round2(factor) };
  }

  // Reservation pace.
  const pace = reservationPace(ctx, date, asOf, lastKnown, baseline, { weeks });
  let value = statistical;
  let covers: number | null = null;
  let avgCheck: number | null = null;
  if (pace?.used && pace.estimate !== null) {
    value = (1 - pace.weight) * statistical + pace.weight * pace.estimate;
    covers = pace.expectedCovers;
    avgCheck = pace.avgCheck;
  }
  if (covers === null) {
    const cs = baseline.samples.map((s) => ctx.days.get(s.date)!).filter((r) => r.covers && r.covers > 0);
    if (cs.length >= 3) {
      const w = cs.map((_, i) => decay ** i);
      avgCheck = cs.reduce((s, r, i) => s + (r.netSales / r.covers!) * w[i], 0) / w.reduce((a, b) => a + b, 0);
      covers = value / avgCheck;
    }
  }

  // Confidence range.
  let sigma = baseline.samples.length >= 3 ? Math.max(baseline.cv, 0.06) : 0.18;
  if (hol) sigma *= holInfo && holidayFactor !== null ? 1.3 : 1.8;
  if (!yoy && !seasonal && !hol) sigma *= 1.1;
  const leadDays = Math.max(0, daysBetween(asOf, date));
  if (leadDays > 7) sigma *= 1 + 0.02 * Math.min(23, leadDays - 7);
  if (pace?.used) sigma *= 1 - 0.25 * pace.weight;
  if (opts.calibratedMape !== null && opts.calibratedMape !== undefined) sigma = Math.max(0.04, 1.25 * opts.calibratedMape) * (hol ? 1.3 : 1);
  const confidence: Forecast["confidence"] = sigma < 0.09 && baseline.samples.length >= 6 ? "high" : sigma < 0.16 && baseline.samples.length >= 3 ? "medium" : "low";

  const shares = hourlyShares(ctx, date, lastKnown, weeks);
  const split = splitHourly(value, shares.shares);

  return {
    date,
    weekday,
    closed: false,
    value: round2(value),
    low: round2(Math.max(0, value * (1 - Z80 * sigma))),
    high: round2(value * (1 + Z80 * sigma)),
    confidence,
    covers: covers === null ? null : Math.round(covers),
    avgCheck: avgCheck === null ? null : round2(avgCheck),
    hourly: split.hourly,
    dayparts: split.dayparts,
    curveSource: shares.source,
    factors: {
      baseline: { value: round2(baseline.value), weeks: baseline.samples.length, cv: round2(baseline.cv * 1000) / 1000 },
      seasonality: seasonal ? { factor: round2(seasonal.factor * 1000) / 1000, years: seasonal.years } : null,
      yoy: yoy ? { factor: round2(yoy.factor * 1000) / 1000, days: yoy.days } : null,
      holiday: hol ? { id: hol.id, name: hol.name, ratio: holidayFactor === null ? null : round2(holidayFactor * 1000) / 1000, years: holInfo?.years ?? 0 } : null,
      reservations: pace,
      event: eventInfo,
      estimates: { A: round2(A), B: B === null ? null : round2(B), statistical: round2(statistical), final: round2(value) },
    },
    notes,
  };
}

/** Forecast `days` consecutive days starting at `from`. */
export function forecastRange(ctx: ForecastContext, from: string, days: number, opts: ForecastOptions): Forecast[] {
  const out: Forecast[] = [];
  for (let i = 0; i < days; i++) out.push(forecastDay(ctx, addDays(from, i), opts));
  return out;
}

/* ------------------------------------------------------------------ back-test */

export type BacktestPoint = {
  date: string;
  weekday: number;
  actual: number;
  predicted: number;
  low: number;
  high: number;
  /** |predicted - actual| / actual */
  ape: number;
  holiday: string | null;
  naive: number | null;
};

export type BacktestResult = {
  from: string;
  to: string;
  horizonDays: number;
  n: number;
  /** Mean absolute percentage error, 0.08 = 8%. Null if nothing could be scored. */
  mape: number | null;
  /** Weighted: sum |error| / sum actual. Less distorted by slow days. */
  wape: number | null;
  /** Mean signed error / actual: positive = forecast runs high. */
  bias: number | null;
  /** Share of actuals that fell inside [low, high]. */
  coverage: number | null;
  mapeExcludingHolidays: number | null;
  /** Same metric for the naive method "same weekday last week". */
  naiveMape: number | null;
  /** 1 - mape/naiveMape: how much better than naive (negative = worse). */
  lift: number | null;
  byWeekday: { weekday: number; n: number; mape: number | null }[];
  points: BacktestPoint[];
};

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * Replay history: for each day in [from, to] with sales, forecast it as of `horizonDays` earlier using
 * only data known then, and score against what happened. Closed days (no sales) are skipped.
 */
export function backtest(ctx: ForecastContext, opts: { from: string; to: string; horizonDays?: number; weeks?: number }): BacktestResult {
  const horizon = opts.horizonDays ?? 1;
  const points: BacktestPoint[] = [];
  for (let date = opts.from; date <= opts.to; date = addDays(date, 1)) {
    const rec = ctx.days.get(date);
    if (!rec || rec.netSales <= 0) continue;
    const asOf = addDays(date, -horizon);
    const f = forecastDay(ctx, date, { asOf, weeks: opts.weeks });
    if (f.closed || f.value <= 0) continue;
    // Naive: the same weekday one week earlier, if it was known then.
    const prev = addDays(date, -7);
    const naiveRec = daysBetween(prev, addDays(asOf, -1)) >= 0 ? ctx.days.get(prev) : undefined;
    points.push({
      date,
      weekday: f.weekday,
      actual: rec.netSales,
      predicted: f.value,
      low: f.low,
      high: f.high,
      ape: Math.abs(f.value - rec.netSales) / rec.netSales,
      holiday: holidayOn(date)?.name ?? null,
      naive: naiveRec && naiveRec.netSales > 0 ? naiveRec.netSales : null,
    });
  }
  const mape = mean(points.map((p) => p.ape));
  const sumActual = points.reduce((s, p) => s + p.actual, 0);
  const naivePts = points.filter((p) => p.naive !== null);
  const naiveMape = mean(naivePts.map((p) => Math.abs(p.naive! - p.actual) / p.actual));
  // Fair comparison: score the model on the same days the naive method could be scored on.
  const modelOnNaiveDays = mean(naivePts.map((p) => p.ape));
  const byWeekday = [0, 1, 2, 3, 4, 5, 6].map((weekday) => {
    const ps = points.filter((p) => p.weekday === weekday);
    return { weekday, n: ps.length, mape: mean(ps.map((p) => p.ape)) };
  });
  return {
    from: opts.from,
    to: opts.to,
    horizonDays: horizon,
    n: points.length,
    mape,
    wape: sumActual > 0 ? points.reduce((s, p) => s + Math.abs(p.predicted - p.actual), 0) / sumActual : null,
    bias: mean(points.map((p) => (p.predicted - p.actual) / p.actual)),
    coverage: points.length ? points.filter((p) => p.actual >= p.low && p.actual <= p.high).length / points.length : null,
    mapeExcludingHolidays: mean(points.filter((p) => !p.holiday).map((p) => p.ape)),
    naiveMape,
    lift: naiveMape !== null && modelOnNaiveDays !== null && naiveMape > 0 ? 1 - modelOnNaiveDays / naiveMape : null,
    byWeekday,
    points,
  };
}

/** Hold out the most recent `holdoutDays` days of history and back-test them. */
export function holdoutBacktest(ctx: ForecastContext, holdoutDays = 90, horizonDays = 1): BacktestResult | null {
  if (!ctx.lastDate) return null;
  return backtest(ctx, { from: addDays(ctx.lastDate, -(holdoutDays - 1)), to: ctx.lastDate, horizonDays });
}
