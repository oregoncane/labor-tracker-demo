/**
 * Hours of service: when the restaurant is open, per weekday, with up to two service windows (e.g. lunch
 * and dinner) and closed days. Pure functions, shared unchanged with the public demos.
 *
 * Times are minutes after midnight; a window may close after midnight (close > 1440, e.g. 1:00am = 1500).
 * Weekdays are JavaScript's: 0 = Sunday ... 6 = Saturday.
 */

export type ServiceWindow = { open: number; close: number; label?: string };
export type DayService = { closed: boolean; windows: ServiceWindow[] };
/** Seven days, Sunday first. */
export type HoursOfService = DayService[];

export const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** 11am to 10pm every day: what the demos ran on before hours were editable. */
export const DEFAULT_HOURS: HoursOfService = Array.from({ length: 7 }, () => ({ closed: false, windows: [{ open: 11 * 60, close: 22 * 60 }] }));

const MAX_CLOSE = 30 * 60; // 6am next day

const clampMin = (n: unknown, lo: number, hi: number, fb: number) => {
  const v = typeof n === "number" && Number.isFinite(n) ? Math.round(n) : fb;
  return Math.max(lo, Math.min(hi, v));
};

/** Clean up anything read from storage or a request. Bad input falls back to the default. */
export function sanitizeHours(raw: unknown, fallback: HoursOfService = DEFAULT_HOURS): HoursOfService {
  if (!Array.isArray(raw) || raw.length !== 7) return fallback.map((d) => ({ closed: d.closed, windows: d.windows.map((w) => ({ ...w })) }));
  return raw.map((d, i) => {
    const fb = fallback[i];
    if (!d || typeof d !== "object") return { closed: fb.closed, windows: fb.windows.map((w) => ({ ...w })) };
    const o = d as Partial<DayService>;
    const wins = (Array.isArray(o.windows) ? o.windows : [])
      .slice(0, 3)
      .map((w) => {
        const open = clampMin((w as ServiceWindow)?.open, 0, 24 * 60 - 30, 11 * 60);
        let close = clampMin((w as ServiceWindow)?.close, 0, MAX_CLOSE, 22 * 60);
        if (close <= open) close = Math.min(MAX_CLOSE, close + 24 * 60 > open ? close + 24 * 60 : open + 60);
        const label = typeof (w as ServiceWindow)?.label === "string" ? (w as ServiceWindow).label!.slice(0, 20) : undefined;
        return label ? { open, close, label } : { open, close };
      })
      .sort((a, b) => a.open - b.open);
    // Merge overlaps.
    const merged: ServiceWindow[] = [];
    for (const w of wins) {
      const last = merged[merged.length - 1];
      if (last && w.open < last.close) last.close = Math.max(last.close, w.close);
      else merged.push({ ...w });
    }
    const closed = o.closed === true || merged.length === 0;
    return { closed, windows: merged.length ? merged : fb.windows.map((w) => ({ ...w })) };
  });
}

export const weekdayOfIso = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

export const dayService = (h: HoursOfService | null | undefined, weekday: number): DayService => (h ?? DEFAULT_HOURS)[((weekday % 7) + 7) % 7];
export const serviceOn = (h: HoursOfService | null | undefined, iso: string): DayService => dayService(h, weekdayOfIso(iso));
export const isClosedDay = (d: DayService) => d.closed || d.windows.length === 0;

/** Minutes of clock hour `hour` (0-47; 24+ = after midnight) inside the day's windows, as a fraction of the hour. */
export function openFraction(d: DayService, hour: number): number {
  if (isClosedDay(d)) return 0;
  const a = hour * 60;
  const b = a + 60;
  let m = 0;
  for (const w of d.windows) m += Math.max(0, Math.min(b, w.close) - Math.max(a, w.open));
  return Math.min(1, m / 60);
}

export const isOpenAt = (d: DayService, minute: number) => !isClosedDay(d) && d.windows.some((w) => minute >= w.open && minute < w.close);

/** First open hour and the hour after the last (close rounded up), or null when closed. */
export function serviceSpan(d: DayService): { open: number; close: number } | null {
  if (isClosedDay(d)) return null;
  const open = Math.min(...d.windows.map((w) => w.open));
  const close = Math.max(...d.windows.map((w) => w.close));
  return { open: Math.floor(open / 60), close: Math.ceil(close / 60) };
}

/** Clock hours (may be 24+) that have any open minutes. */
export const openHours = (d: DayService): number[] => {
  const s = serviceSpan(d);
  if (!s) return [];
  const out: number[] = [];
  for (let h = s.open; h < s.close; h++) if (openFraction(d, h) > 0) out.push(h);
  return out;
};

export const openHoursPerDay = (d: DayService) => d.windows.reduce((a, w) => (isClosedDay(d) ? 0 : a + (w.close - w.open) / 60), 0);

/**
 * Restrict an hourly sales curve (clock hour -> share; 0-3 = after midnight) to the open hours and
 * renormalize to 1. Hours with no history inside the window get `fallback`'s shape (scaled to the
 * neighbouring hours) so a longer day still gets sales; returns {} when closed.
 */
export function maskShares(shares: Record<number, number>, d: DayService, fallback?: Record<number, number>): Record<number, number> {
  if (isClosedDay(d)) return {};
  const norm = (h: number) => (h < 4 ? h + 24 : h);
  const byHour = new Map<number, number>();
  for (const [h, v] of Object.entries(shares)) byHour.set(norm(Number(h)), (byHour.get(norm(Number(h))) ?? 0) + Math.max(0, v));
  const hours = openHours(d);
  const fb = new Map<number, number>();
  if (fallback) for (const [h, v] of Object.entries(fallback)) fb.set(norm(Number(h)), Math.max(0, v));
  const fbTotal = [...fb.values()].reduce((a, b) => a + b, 0) || 1;
  const out: Record<number, number> = {};
  let total = 0;
  const known = hours.filter((h) => (byHour.get(h) ?? 0) > 0);
  const knownShare = known.reduce((a, h) => a + byHour.get(h)!, 0);
  const knownFb = known.reduce((a, h) => a + (fb.get(h) ?? 0), 0);
  // Scale the fallback so it sits at the same level as the history where both exist.
  const k = knownFb > 0 ? knownShare / knownFb : 1 / fbTotal;
  for (const h of hours) {
    let v = byHour.get(h) ?? 0;
    if (v <= 0 && fallback) v = (fb.get(h) ?? 0) * k;
    v *= openFraction(d, h);
    if (v > 0) {
      out[h % 24] = (out[h % 24] ?? 0) + v;
      total += v;
    }
  }
  if (total <= 0) {
    // No curve at all inside the window: flat across open hours.
    for (const h of hours) out[h % 24] = openFraction(d, h);
    total = hours.reduce((a, h) => a + openFraction(d, h), 0);
  }
  for (const h of Object.keys(out)) out[Number(h)] = out[Number(h)] / total;
  return out;
}

export const minutesToHHMM = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** "14:30" -> 870. "00:30" as a close after an open later in the day is handled by sanitizeHours. */
export const hhmmToMinutes = (s: string) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(s.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
export const clockLabel = (min: number) => {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${h % 12 === 0 ? 12 : h % 12}${m ? ":" + String(m).padStart(2, "0") : ""}${h < 12 ? "am" : "pm"}`;
};
export const describeDay = (d: DayService) => (isClosedDay(d) ? "Closed" : d.windows.map((w) => `${w.label ? w.label + " " : ""}${clockLabel(w.open)}–${clockLabel(w.close)}`).join(", "));
