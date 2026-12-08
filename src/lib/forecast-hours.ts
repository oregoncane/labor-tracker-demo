/**
 * Apply hours of service to a sales forecast: closed days forecast nothing; the hourly curve is clipped
 * to the open windows; when hours are cut (e.g. no lunch on Tuesdays) the sales those hours used to bring
 * in are removed from the day. Added hours get a share of the day from the default curve (the day's
 * total is not raised: there is no history for them). Pure, shared with the demo.
 */
import { daypartOf, DEFAULT_HOURLY_SHAPE, type Forecast } from "./forecast";
import { isClosedDay, maskShares, openFraction, serviceOn, type HoursOfService } from "./hours-of-service";

const r2 = (n: number) => Math.round(n * 100) / 100;

export function applyHoursToForecast(f: Forecast, hours: HoursOfService | null | undefined): Forecast {
  if (!hours) return f;
  const d = serviceOn(hours, f.date);
  if (isClosedDay(d)) {
    return { ...f, closed: true, value: 0, low: 0, high: 0, covers: f.covers === null ? null : 0, hourly: [], dayparts: f.dayparts.map((p) => ({ ...p, sales: 0, share: 0 })), notes: ["Closed in your hours of service.", ...f.notes] };
  }
  if (f.closed || f.value <= 0 || !f.hourly.length) return f;
  const norm = (h: number) => (h < 4 ? h + 24 : h);
  const shares: Record<number, number> = Object.fromEntries(f.hourly.map((h) => [h.hour, h.share]));
  const total = Object.values(shares).reduce((a, b) => a + Math.max(0, b), 0) || 1;
  const kept = f.hourly.reduce((a, h) => a + (Math.max(0, h.share) / total) * openFraction(d, norm(h.hour)), 0);
  if (kept >= 0.999 && f.hourly.every((h) => openFraction(d, norm(h.hour)) > 0 || h.share <= 0)) {
    // Every forecast hour is open: only hours that were added could change, and they get no sales history.
    const masked = maskShares(shares, d);
    if (Object.keys(masked).length === Object.keys(shares).filter((h) => shares[Number(h)] > 0).length) return f;
  }
  const scale = Math.min(1, kept);
  const defTotal = Object.values(DEFAULT_HOURLY_SHAPE).reduce((a, b) => a + b, 0);
  const masked = maskShares(shares, d, Object.fromEntries(Object.entries(DEFAULT_HOURLY_SHAPE).map(([h, v]) => [Number(h), v / defTotal])));
  const value = r2(f.value * (kept > 0 ? scale : 1));
  const hourly = Object.entries(masked)
    .map(([h, share]) => ({ hour: Number(h), share: Math.round(share * 10000) / 10000, sales: r2(value * share) }))
    .sort((a, b) => norm(a.hour) - norm(b.hour));
  const parts = new Map<string, number>();
  for (const h of hourly) parts.set(daypartOf(h.hour), (parts.get(daypartOf(h.hour)) ?? 0) + h.sales);
  const k = f.value > 0 ? value / f.value : 1;
  return {
    ...f,
    value,
    low: r2(f.low * k),
    high: r2(f.high * k),
    covers: f.covers === null ? null : Math.round(f.covers * k),
    hourly,
    dayparts: f.dayparts.map((p) => ({ ...p, sales: r2(parts.get(p.name) ?? 0), share: value > 0 ? Math.round(((parts.get(p.name) ?? 0) / value) * 10000) / 10000 : 0 })),
    notes: k < 0.999 ? [`Hours of service drop ${Math.round((1 - k) * 100)}% of this day's usual sales.`, ...f.notes] : f.notes,
  };
}
