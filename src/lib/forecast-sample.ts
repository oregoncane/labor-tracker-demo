/**
 * Deterministic synthetic data for a ~$5M/year casual dining restaurant: 2-3 years of daily sales with
 * weekday, seasonal, holiday and growth structure plus noise, hourly curves, covers, and reservations
 * with realistic booking lead times. Used by the forecast unit tests and the public demo.
 * It is SAMPLE DATA: nothing here comes from a real restaurant.
 */
import {
  addDays,
  daysBetween,
  fromDayNumber,
  holidayOn,
  toDayNumber,
  weekdayOf,
  type CalendarEvent,
  type DailyActual,
  type ReservationLike,
  type SalesRowLike,
} from "./forecast";

/** Small seeded PRNG so every run (and every browser) produces identical data. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const gauss = (rnd: () => number) => {
  const u = Math.max(1e-9, rnd());
  const v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

// Sun..Sat, normalised to average 1.
const WEEKDAY_RAW = [1.05, 0.72, 0.78, 0.86, 0.97, 1.3, 1.45];
const WEEKDAY = WEEKDAY_RAW.map((w) => w / (WEEKDAY_RAW.reduce((a, b) => a + b, 0) / 7));

/** Smooth seasonal curve by day of year (peaks late spring and December, dips in Jan and Aug). */
function seasonal(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const doy = (Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86_400_000;
  return 1 + 0.06 * Math.sin((2 * Math.PI * (doy - 100)) / 365) + 0.05 * Math.exp(-(((doy - 350) % 365) ** 2) / 300) - 0.03 * Math.exp(-((doy - 15) ** 2) / 200);
}

const HOLIDAY_EFFECT: Record<string, number> = {
  new_years_day: 0.7, new_years_eve: 1.5, christmas: 0, christmas_eve: 0.6, thanksgiving: 0.0, thanksgiving_eve: 1.15,
  black_friday: 0.9, easter: 0.8, good_friday: 1.0, mothers_day: 1.9, fathers_day: 1.15, valentines_day: 1.6,
  memorial_day: 0.95, independence_day: 0.75, labor_day: 0.9, halloween: 0.9, mlk_day: 1.0, presidents_day: 1.0,
  st_patricks_day: 1.1, cinco_de_mayo: 1.1,
};

const SHAPES: Record<"weekday" | "friday" | "saturday" | "sunday", Record<number, number>> = {
  weekday: { 11: 0.05, 12: 0.1, 13: 0.075, 14: 0.035, 15: 0.025, 16: 0.04, 17: 0.095, 18: 0.15, 19: 0.17, 20: 0.15, 21: 0.11 },
  friday: { 11: 0.04, 12: 0.08, 13: 0.065, 14: 0.03, 15: 0.025, 16: 0.04, 17: 0.1, 18: 0.16, 19: 0.18, 20: 0.15, 21: 0.13 },
  saturday: { 11: 0.035, 12: 0.075, 13: 0.075, 14: 0.045, 15: 0.03, 16: 0.04, 17: 0.1, 18: 0.15, 19: 0.17, 20: 0.15, 21: 0.13 },
  sunday: { 11: 0.07, 12: 0.12, 13: 0.11, 14: 0.07, 15: 0.04, 16: 0.04, 17: 0.1, 18: 0.13, 19: 0.12, 20: 0.09, 21: 0.05 },
};

function shapeFor(weekday: number) {
  return weekday === 5 ? SHAPES.friday : weekday === 6 ? SHAPES.saturday : weekday === 0 ? SHAPES.sunday : SHAPES.weekday;
}

export type SampleOptions = {
  /** The "current" day. History ends the day before; reservations run through `futureDays` ahead. */
  today: string;
  years?: number;
  annualSales?: number;
  /** Year-over-year growth, 0.04 = 4%. */
  growth?: number;
  seed?: number;
  /** Day-to-day noise (log-normal sigma). */
  noise?: number;
  /** How many past days of reservations to create (the demo's "OpenTable export"). */
  reservationDaysBack?: number;
  futureDays?: number;
};

export type SampleData = {
  history: DailyActual[];
  reservations: ReservationLike[];
  events: CalendarEvent[];
  /** The same data as flat rows (daily rows with hourly detail for the last 120 days). */
  salesRows: SalesRowLike[];
};

const PARTY_SIZES: [number, number][] = [[2, 0.45], [4, 0.3], [3, 0.1], [6, 0.08], [5, 0.04], [8, 0.03]];
const RESERVED_SHARE = [0.45, 0.33, 0.35, 0.38, 0.45, 0.58, 0.6];

export function generateSampleData(opts: SampleOptions): SampleData {
  const years = opts.years ?? 3;
  const annual = opts.annualSales ?? 5_000_000;
  const growth = opts.growth ?? 0.04;
  const noise = opts.noise ?? 0.065;
  const futureDays = opts.futureDays ?? 14;
  const resBack = opts.reservationDaysBack ?? 84;
  const rnd = mulberry32(opts.seed ?? 20261202);

  const lastDay = addDays(opts.today, -1);
  const startDay = addDays(lastDay, -(Math.round(years * 365) - 1));
  const base = annual / 365;
  const t0 = toDayNumber(startDay);
  // Calibrate so the final year really sums to ~annual: scale by (1+g)^(years) at the end.
  const trendAt = (day: string) => (1 + growth) ** ((toDayNumber(day) - toDayNumber(lastDay)) / 365);

  const history: DailyActual[] = [];
  const salesRows: SalesRowLike[] = [];
  const resFrom = addDays(opts.today, -resBack);
  const hourlyFrom = addDays(opts.today, -120);
  const events: CalendarEvent[] = [];

  // A few remembered events with real impact, so the "events" table has something to show.
  for (let y = Number(startDay.slice(0, 4)); y <= Number(opts.today.slice(0, 4)); y++) {
    events.push({ date: `${y}-09-12`, name: "Home football opener (parking lot full)", kind: "event", impactPct: 0.12 });
  }

  type Day = { date: string; sales: number; covers: number };
  const days: Day[] = [];
  let weather = 0;
  for (let n = t0; n <= toDayNumber(lastDay); n++) {
    const date = fromDayNumber(n);
    const wd = weekdayOf(date);
    const hol = holidayOn(date);
    weather = 0.55 * weather + gauss(rnd) * 0.5; // autocorrelated "weather" shock
    const eventLift = events.find((e) => e.date === date)?.impactPct ?? 0;
    let v = base * WEEKDAY[wd] * seasonal(date) * trendAt(date) * (1 + eventLift);
    if (hol) v *= HOLIDAY_EFFECT[hol.id] ?? 1;
    v *= Math.exp(noise * gauss(rnd) + 0.025 * weather);
    const sales = v <= 0 ? 0 : Math.round(v * 100) / 100;
    const check = (35 + (wd >= 5 ? 3 : 0) + (wd === 0 ? 1.5 : 0)) * (1 + 0.025 * (toDayNumber(date) - toDayNumber(lastDay)) / 365) * Math.exp(0.03 * gauss(rnd));
    const covers = sales > 0 ? Math.max(1, Math.round(sales / check)) : 0;
    days.push({ date, sales, covers });

    const shape = shapeFor(wd);
    let hourly: Record<number, number> | null = null;
    if (sales > 0 && date >= hourlyFrom) {
      hourly = {};
      let raw = 0;
      const jit: Record<number, number> = {};
      for (const h of Object.keys(shape).map(Number)) {
        jit[h] = shape[h] * Math.exp(0.08 * gauss(rnd));
        raw += jit[h];
      }
      let assigned = 0;
      const hrs = Object.keys(shape).map(Number);
      hrs.forEach((h, i) => {
        const val = i === hrs.length - 1 ? Math.round((sales - assigned) * 100) / 100 : Math.round((sales * jit[h] / raw) * 100) / 100;
        hourly![h] = val;
        assigned += val;
      });
    }
    history.push({ date, netSales: sales, covers: covers || null, checks: covers ? Math.round(covers / (2.3 + 0.2 * rnd())) : null, hourly });
    salesRows.push({ date, hour: -1, daypart: "", netSales: sales, covers: covers || null, checks: history[history.length - 1].checks });
    if (hourly) {
      for (const [h, val] of Object.entries(hourly)) salesRows.push({ date, hour: Number(h), daypart: "", netSales: val, covers: null, checks: null });
    }
  }

  // Reservations: last `resBack` days with final statuses, plus bookings on the books for the next days.
  const reservations: ReservationLike[] = [];
  const dayMap = new Map(days.map((d) => [d.date, d]));
  const partySize = () => {
    let r = rnd();
    for (const [size, p] of PARTY_SIZES) {
      if (r < p) return size;
      r -= p;
    }
    return 2;
  };
  const hourPick = (wd: number) => {
    const shape = shapeFor(wd);
    let r = rnd();
    let total = 0;
    for (const v of Object.values(shape)) total += v;
    r *= total;
    for (const [h, v] of Object.entries(shape)) {
      if (r < v) return Number(h);
      r -= v;
    }
    return 19;
  };

  for (let date = resFrom; daysBetween(date, opts.today) + futureDays >= 0 && daysBetween(date, addDays(opts.today, futureDays)) >= 0; date = addDays(date, 1)) {
    const wd = weekdayOf(date);
    const hol = holidayOn(date);
    let coversTarget: number;
    const actual = dayMap.get(date);
    if (actual) coversTarget = actual.covers * RESERVED_SHARE[wd] * Math.exp(0.1 * gauss(rnd));
    else {
      // Future day: the "true" demand is unknown, so simulate it with the same generative model.
      const v = base * WEEKDAY[wd] * seasonal(date) * trendAt(date) * (hol ? (HOLIDAY_EFFECT[hol.id] ?? 1) : 1) * Math.exp(noise * gauss(rnd));
      coversTarget = (v / 36) * RESERVED_SHARE[wd] * Math.exp(0.1 * gauss(rnd));
    }
    if (hol && (HOLIDAY_EFFECT[hol.id] ?? 1) === 0) continue;
    let covers = 0;
    while (covers < coversTarget) {
      const size = partySize();
      const lead = Math.min(35, Math.floor(-Math.log(Math.max(1e-6, rnd())) * (wd >= 5 ? 6 : 3.5)));
      const bookedDay = addDays(date, -lead);
      covers += size;
      const hour = hourPick(wd);
      const minute = [0, 15, 30, 45][Math.floor(rnd() * 4)];
      const hh = String(hour).padStart(2, "0");
      const mm = String(minute).padStart(2, "0");
      const bookedAt = `${bookedDay}T${String(8 + Math.floor(rnd() * 14)).padStart(2, "0")}:${String(Math.floor(rnd() * 60)).padStart(2, "0")}`;
      const past = date < opts.today;
      if (!past && bookedDay > opts.today) continue; // not booked yet
      const r = rnd();
      let status: ReservationLike["status"];
      if (past) status = r < 0.09 ? "cancelled" : r < 0.13 ? "no_show" : "seated";
      else status = r < 0.04 ? "cancelled" : "booked";
      reservations.push({ date, time: `${hh}:${mm}`, partySize: size, status, bookedAt, channel: rnd() < 0.7 ? "Web" : "Phone" });
    }
  }
  return { history, reservations, events, salesRows };
}
