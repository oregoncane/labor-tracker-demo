/**
 * Manual adjustments to a forecast: per day and per daypart (AM = lunch, PM = dinner), as a new amount
 * or a % bump, each with a label such as "Holiday" or "Private party". Unit-agnostic: the regular
 * tracker adjusts sales $, the churrascaria tracker adjusts guests. Pure, shared with the demos.
 *
 * Order: daypart overrides first, then a day override (an amount sets the day total and keeps the
 * AM/PM split; a % scales both parts).
 */

export type Part = "AM" | "PM";
export type OverrideTarget = "day" | Part;
export type SalesOverride = {
  date: string;
  part: OverrideTarget;
  mode: "amount" | "pct";
  /** Amount (sales $ or guests) or percent change (+15 = 15% more, -20 = 20% less). */
  value: number;
  /** Short reason shown on the cell. */
  label?: string;
};

export const OVERRIDE_LABELS = ["Holiday", "Private party", "Banquet/event", "Local event", "Promotion", "Weather", "Other"] as const;

/** 4pm: hours before are AM / lunch, from 4pm on PM / dinner (matches the forecast's lunch/dinner split). */
export const DEFAULT_SPLIT_HOUR = 16;

export type BaseDay = { date: string; am: number; pm: number; closed?: boolean };
export type AdjustedDay = {
  date: string;
  closed: boolean;
  base: { am: number; pm: number; total: number };
  am: number;
  pm: number;
  total: number;
  adjusted: { day: boolean; AM: boolean; PM: boolean };
  labels: string[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Split a day's total by its hourly shares (clock hour -> share; 0-3 = after midnight, counted as PM). */
export function splitByDaypart(shares: Record<number, number>, total: number, splitHour = DEFAULT_SPLIT_HOUR): { am: number; pm: number } {
  let am = 0;
  let all = 0;
  for (const [h, v] of Object.entries(shares)) {
    const hour = Number(h);
    const x = Math.max(0, v);
    all += x;
    if (hour >= 4 && hour < splitHour) am += x;
  }
  if (all <= 0) return { am: 0, pm: r2(total) };
  const a = r2((total * am) / all);
  return { am: a, pm: r2(total - a) };
}

const apply = (base: number, o: SalesOverride) => Math.max(0, o.mode === "amount" ? o.value : base * (1 + o.value / 100));

/** Clean overrides from storage / a request. */
export function sanitizeOverrides(raw: unknown): SalesOverride[] {
  if (!Array.isArray(raw)) return [];
  const out: SalesOverride[] = [];
  for (const x of raw.slice(0, 500)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Partial<SalesOverride>;
    if (typeof o.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) continue;
    const part: OverrideTarget = o.part === "AM" || o.part === "PM" ? o.part : "day";
    const mode = o.mode === "pct" ? "pct" : "amount";
    const value = typeof o.value === "number" && Number.isFinite(o.value) ? o.value : NaN;
    if (!Number.isFinite(value)) continue;
    if (mode === "amount" && value < 0) continue;
    if (mode === "pct" && (value < -100 || value > 1000)) continue;
    const label = typeof o.label === "string" && o.label.trim() ? o.label.trim().slice(0, 40) : undefined;
    // One override per cell: the last one wins.
    const i = out.findIndex((y) => y.date === o.date && y.part === part);
    const item: SalesOverride = { date: o.date, part, mode, value, ...(label ? { label } : {}) };
    if (i >= 0) out[i] = item;
    else out.push(item);
  }
  return out;
}

export function applyOverrides(base: BaseDay[], overrides: SalesOverride[]): AdjustedDay[] {
  return base.map((b) => {
    const mine = overrides.filter((o) => o.date === b.date);
    const am0 = Math.max(0, b.am);
    const pm0 = Math.max(0, b.pm);
    const oAm = mine.find((o) => o.part === "AM");
    const oPm = mine.find((o) => o.part === "PM");
    const oDay = mine.find((o) => o.part === "day");
    let am = oAm ? apply(am0, oAm) : am0;
    let pm = oPm ? apply(pm0, oPm) : pm0;
    if (oDay) {
      const cur = am + pm;
      if (oDay.mode === "pct") {
        am = apply(am, oDay);
        pm = apply(pm, oDay);
      } else if (cur > 0) {
        am = (oDay.value * am) / cur;
        pm = oDay.value - am;
      } else {
        // Nothing forecast (e.g. usually closed): put a day amount on dinner.
        am = 0;
        pm = Math.max(0, oDay.value);
      }
    }
    const labels = [...new Set(mine.map((o) => o.label).filter((x): x is string => !!x))];
    return {
      date: b.date,
      closed: !!b.closed,
      base: { am: r2(am0), pm: r2(pm0), total: r2(am0 + pm0) },
      am: r2(am),
      pm: r2(pm),
      total: r2(am + pm),
      adjusted: { day: !!oDay, AM: !!oAm, PM: !!oPm },
      labels,
    };
  });
}

export const setOverride = (list: SalesOverride[], o: SalesOverride): SalesOverride[] => [...list.filter((x) => !(x.date === o.date && x.part === o.part)), o];
export const clearOverride = (list: SalesOverride[], date: string, part: OverrideTarget): SalesOverride[] => list.filter((x) => !(x.date === date && x.part === part));

/** Week totals of an adjusted forecast. */
export function adjustedTotals(days: AdjustedDay[]) {
  const t = { base: 0, total: 0, am: 0, pm: 0, adjustedCells: 0 };
  for (const d of days) {
    t.base += d.base.total;
    t.total += d.total;
    t.am += d.am;
    t.pm += d.pm;
    t.adjustedCells += Number(d.adjusted.day) + Number(d.adjusted.AM) + Number(d.adjusted.PM);
  }
  return { base: r2(t.base), total: r2(t.total), am: r2(t.am), pm: r2(t.pm), adjustedCells: t.adjustedCells };
}

/**
 * Reshape a day's hourly shares so AM and PM carry the adjusted amounts (a private lunch party lifts
 * the lunch hours, not dinner). Returns new shares summing to 1.
 */
export function reshapeShares(shares: Record<number, number>, am: number, pm: number, splitHour = DEFAULT_SPLIT_HOUR): Record<number, number> {
  const total = am + pm;
  if (total <= 0) return { ...shares };
  let amS = 0;
  let pmS = 0;
  for (const [h, v] of Object.entries(shares)) {
    const hour = Number(h);
    if (hour >= 4 && hour < splitHour) amS += Math.max(0, v);
    else pmS += Math.max(0, v);
  }
  const out: Record<number, number> = {};
  for (const [h, v] of Object.entries(shares)) {
    const hour = Number(h);
    const isAm = hour >= 4 && hour < splitHour;
    const part = isAm ? amS : pmS;
    const target = isAm ? am : pm;
    out[hour] = part > 0 ? (Math.max(0, v) / part) * (target / total) : 0;
  }
  // A part with no hours in the curve (e.g. a lunch party on a dinner-only curve) keeps its amount on the other part.
  const sum = Object.values(out).reduce((a, b) => a + b, 0);
  if (sum <= 0) return { ...shares };
  for (const h of Object.keys(out)) out[Number(h)] /= sum;
  return out;
}
