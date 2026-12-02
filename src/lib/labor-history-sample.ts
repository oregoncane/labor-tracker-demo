/**
 * SAMPLE labor history for the made-up bistro: hourly labor hours and $ by position for the last 8 weeks,
 * derived from the sample sales (lib/forecast-sample.ts). Staffing follows fixed "true" ratios, with some
 * deliberately over-staffed days (an extra server and cook through the dinner rush) so the Schedule Builder
 * has well-run and not-so-well-run days to tell apart. Deterministic. Nothing here is real data.
 */
import { toCsv } from "./csv";
import { addDays, daypartOf, type SalesRowLike } from "./forecast";
import { mulberry32 } from "./forecast-sample";
import type { LaborHistoryRow } from "./labor-history-import";
import type { Department } from "./schedule";

type SamplePos = { position: string; department: Department; rate: number; driver: "guests" | "sales" | "fixed"; ratio: number; min: number; pre: number; post: number; window?: [number, number] };

/** The ratios the sample was staffed with (what the builder should roughly learn back). */
export const SAMPLE_TRUE_RATIOS: SamplePos[] = [
  { position: "Manager", department: "MGMT", rate: 31, driver: "fixed", ratio: 0, min: 1, pre: 1, post: 1 },
  { position: "Server", department: "FOH", rate: 17, driver: "guests", ratio: 13, min: 2, pre: 1, post: 1 },
  { position: "Bartender", department: "FOH", rate: 19, driver: "sales", ratio: 650, min: 1, pre: 1, post: 1 },
  { position: "Host", department: "FOH", rate: 18, driver: "guests", ratio: 50, min: 1, pre: 0, post: 0 },
  { position: "Food Runner", department: "FOH", rate: 16, driver: "guests", ratio: 40, min: 0, pre: 0, post: 0 },
  { position: "Line Cook", department: "BOH", rate: 24, driver: "guests", ratio: 20, min: 2, pre: 2, post: 1 },
  { position: "Prep Cook", department: "BOH", rate: 20, driver: "fixed", ratio: 0, min: 1, pre: 0, post: 0, window: [8, 14] },
  { position: "Dishwasher", department: "BOH", rate: 18, driver: "guests", ratio: 55, min: 1, pre: 0, post: 1 },
];

/** Labor rows for the `weeks` weeks of hourly sales before `today`. */
export function generateSampleLaborHistory(salesRows: SalesRowLike[], today: string, opts: { weeks?: number; seed?: number; avgCheck?: number } = {}): LaborHistoryRow[] {
  const weeks = opts.weeks ?? 8;
  const rnd = mulberry32(opts.seed ?? 4242);
  const check = opts.avgCheck ?? 36;
  const from = addDays(today, -7 * weeks);
  const hourly = new Map<string, Record<number, number>>();
  for (const r of salesRows) {
    if (r.hour < 0 || r.date < from || r.date >= today) continue;
    const m = hourly.get(r.date) ?? {};
    m[r.hour] = (m[r.hour] ?? 0) + r.netSales;
    hourly.set(r.date, m);
  }
  const rows: LaborHistoryRow[] = [];
  for (const [date, hs] of [...hourly.entries()].sort()) {
    const hours = Object.keys(hs).map(Number).sort((a, b) => a - b);
    if (!hours.length) continue;
    const open = hours[0];
    const close = hours[hours.length - 1] + 1;
    // About a third of days run heavy: one extra server and one extra cook from 4pm to close, and a long manager overlap.
    const heavy = rnd() < 0.35;
    for (const p of SAMPLE_TRUE_RATIOS) {
      const push = (hour: number, n: number) => {
        if (n <= 0) return;
        rows.push({ date, hour, position: p.position, department: p.department, hours: n, laborCost: Math.round(n * p.rate * 100) / 100 });
      };
      if (p.window) {
        for (let h = p.window[0]; h < p.window[1]; h++) push(h, p.min);
        continue;
      }
      if (p.pre) push(open - 1, p.pre);
      for (const h of hours) {
        const sales = hs[h] ?? 0;
        const guests = sales / (check * (daypartOf(h) === "Dinner" ? 1.05 : 0.92));
        let n = p.driver === "fixed" ? p.min : Math.max(p.min, Math.ceil((p.driver === "sales" ? sales : guests) / p.ratio - 0.2));
        if (heavy && h >= 16 && (p.position === "Server" || p.position === "Line Cook")) n += 1;
        if (heavy && p.position === "Manager" && h >= 15 && h < 19) n += 1;
        push(h, n);
      }
      if (p.post) push(close, p.post * 0.5);
    }
  }
  return rows;
}

export function sampleLaborCsv(rows: LaborHistoryRow[]): string {
  return toCsv([["date", "hour", "position", "department", "hours", "labor_cost"], ...rows.map((r) => [r.date, r.hour, r.position, r.department === "MGMT" ? "Mgmt" : r.department, r.hours, r.laborCost ?? ""])]);
}
