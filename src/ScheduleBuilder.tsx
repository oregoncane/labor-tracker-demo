/**
 * Schedule Builder section. Runs entirely in the browser with the same builder as the private app
 * (src/lib/schedule-builder.ts, labor-history-import.ts and labor-history-sample.ts are copied from
 * food-cost-tracker/lib). History is SAMPLE data unless the visitor picks their own CSVs, which never leave the page.
 */
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { budgetFromSchedule, dayBudget, defaultSplhTarget, type DayBudget } from "./lib/labor-budget";
import { adjustedTotals, applyOverrides as applySalesOverrides, clearOverride, OVERRIDE_LABELS, sanitizeOverrides, setOverride as putOverride, splitByDaypart, type AdjustedDay, type OverrideTarget, type SalesOverride } from "./lib/sales-overrides";
import type { LocationSettings } from "./location-settings";
import { RequiredShiftsEditor } from "./RequiredShiftsEditor";
import { btn, btnPrimary, btnSm, card, DataTable, field, Metric, Segmented } from "./LaborDemo";
import { addDays, weekdayOf, type SalesRowLike } from "./lib/forecast";
import { generateSampleData } from "./lib/forecast-sample";
import { parseSalesCsv, SALES_HOURLY_TEMPLATE_CSV, type SalesParse } from "./lib/history-import";
import { LABOR_HISTORY_FIELDS, LABOR_HISTORY_TEMPLATE_CSV, LABOR_PUNCHES_TEMPLATE_CSV, parseLaborHistoryCsv, type LaborHistoryParse, type LaborHistoryRow } from "./lib/labor-history-import";
import { generateSampleLaborHistory, sampleLaborCsv } from "./lib/labor-history-sample";
import { buildSchedule, builderCsv, DEFAULT_SETTINGS, learnRules, spreadProjection, type BuiltShift, type DayResult, type PositionRule, type RuleOverride } from "./lib/schedule-builder";
import { SALES_FIELDS } from "./lib/history-import";
import type { Department } from "./lib/schedule";

/* ---------- helpers ---------- */

const pad = (n: number) => String(n).padStart(2, "0");
const localIso = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const noon = (iso: string) => new Date(`${iso}T12:00:00`);
const dayShort = (iso: string) => noon(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const dayName = (iso: string) => noon(iso).toLocaleDateString("en-US", { weekday: "short" });
const monthDay = (iso: string) => noon(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const money0 = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
const pct1 = (n: number | null) => (n === null ? "n/a" : (n * 100).toFixed(1) + "%");
const hrs = (n: number) => (Math.round(n * 10) / 10).toLocaleString("en-US") + "h";
const hourShort = (h: number) => {
  const x = h % 24;
  return `${x % 12 === 0 ? 12 : x % 12}${x < 12 ? "a" : "p"}`;
};
const clock = (min: number) => {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${h % 12 === 0 ? 12 : h % 12}${m ? ":" + pad(m) : ""}${h < 12 ? "a" : "p"}`;
};
const MAX_BYTES = 15 * 1024 * 1024;
const DEPT_COLOR: Record<Department, string> = { FOH: "5,150,105", BOH: "37,99,235", MGMT: "124,58,237" };
const DEPT_ORDER: Department[] = ["MGMT", "FOH", "BOH"];

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const nextMonday = (today: string) => addDays(today, ((8 - weekdayOf(today)) % 7) || 7);
const firstOfNextMonth = (today: string) => {
  const [y, m] = today.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`;
};
const daysInMonthFrom = (start: string) => {
  const [y, m, d] = start.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate() - d + 1;
};
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/* ---------- data sources ---------- */

type SalesSource = { rows: SalesRowLike[]; label: string; sample: boolean; hourlyDays: number };
type LaborSource = { rows: LaborHistoryRow[]; label: string; sample: boolean };
type PendingFile =
  | { kind: "sales"; fileName: string; text: string; mapping: Record<string, string | null>; parse: SalesParse }
  | { kind: "labor"; fileName: string; text: string; mapping: Record<string, string | null>; parse: LaborHistoryParse };

const hourlyDayCount = (rows: SalesRowLike[]) => new Set(rows.filter((r) => r.hour >= 0).map((r) => r.date)).size;

/* ---------- small pieces ---------- */

function Heatmap({ day, rules }: { day: DayResult; rules: PositionRule[] }) {
  const positions = rules.map((r) => r.position).filter((p) => day.headcount[p] && Object.keys(day.headcount[p]).length);
  const allHours = positions.flatMap((p) => Object.keys(day.headcount[p]).map((h) => (Number(h) < 4 ? Number(h) + 24 : Number(h))));
  if (!allHours.length) return <p className="text-sm text-zinc-500">Closed: nothing to staff.</p>;
  const lo = Math.min(...allHours);
  const hi = Math.max(...allHours);
  const hours = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  const guests = new Map(day.hourly.map((h) => [h.hour < 4 ? h.hour + 24 : h.hour, h]));
  const maxBy = new Map(positions.map((p) => [p, Math.max(1, ...Object.values(day.headcount[p]))]));
  const deptOf = new Map(rules.map((r) => [r.position, r.department]));
  const totals = hours.map((h) => positions.reduce((a, p) => a + (day.headcount[p][h % 24] ?? 0), 0));
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full border-separate border-spacing-0.5 text-xs" style={{ minWidth: `${140 + hours.length * 38}px` }}>
        <thead>
          <tr>
            <th className="sticky left-0 bg-white py-1 pr-2 text-left font-medium text-zinc-500 dark:bg-zinc-900">Hour</th>
            {hours.map((h) => (
              <th key={h} className="py-1 text-center font-medium text-zinc-500">{hourShort(h)}</th>
            ))}
          </tr>
          <tr>
            <th className="sticky left-0 bg-white py-1 pr-2 text-left font-normal text-zinc-500 dark:bg-zinc-900">Guests</th>
            {hours.map((h) => (
              <td key={h} className="py-1 text-center tabular-nums text-zinc-500">{guests.get(h) ? Math.round(guests.get(h)!.guests) : ""}</td>
            ))}
          </tr>
        </thead>
        <tbody>
          {positions.map((p) => {
            const rgb = DEPT_COLOR[deptOf.get(p) ?? "FOH"];
            return (
              <tr key={p}>
                <th scope="row" className="sticky left-0 whitespace-nowrap bg-white py-1 pr-2 text-left font-medium dark:bg-zinc-900">{p}</th>
                {hours.map((h) => {
                  const n = day.headcount[p][h % 24] ?? 0;
                  const a = n ? 0.15 + 0.75 * (n / maxBy.get(p)!) : 0;
                  return (
                    <td key={h} title={`${p}, ${hourShort(h)}: ${n}`} className="h-7 rounded text-center font-semibold tabular-nums" style={{ backgroundColor: n ? `rgba(${rgb},${a})` : "transparent", color: a > 0.55 ? "white" : undefined }}>
                      {n || ""}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          <tr>
            <th scope="row" className="sticky left-0 bg-white py-1 pr-2 text-left font-semibold dark:bg-zinc-900">Total</th>
            {totals.map((t, i) => (
              <td key={i} className="text-center font-semibold tabular-nums">{t}</td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Gantt({ shifts, rules }: { shifts: BuiltShift[]; rules: PositionRule[] }) {
  if (!shifts.length) return <p className="text-sm text-zinc-500">No shifts on this day.</p>;
  const lo = Math.floor(Math.min(...shifts.map((s) => s.startMin)) / 60) * 60;
  const hi = Math.ceil(Math.max(...shifts.map((s) => s.endMin)) / 60) * 60;
  const span = hi - lo;
  const ticks = Array.from({ length: span / 60 + 1 }, (_, i) => lo + i * 60);
  const order = new Map(rules.map((r, i) => [r.position, i]));
  const groups = new Map<string, BuiltShift[]>();
  for (const s of [...shifts].sort((a, b) => (order.get(a.position) ?? 99) - (order.get(b.position) ?? 99) || a.startMin - b.startMin || a.endMin - b.endMin)) groups.set(s.position, [...(groups.get(s.position) ?? []), s]);
  return (
    <div className="mt-3 overflow-x-auto">
      <div style={{ minWidth: "720px" }}>
        <div className="relative ml-36 h-5 text-[11px] text-zinc-500">
          {ticks.map((t) => (
            <span key={t} className="absolute -translate-x-1/2" style={{ left: `${((t - lo) / span) * 100}%` }}>{hourShort(t / 60)}</span>
          ))}
        </div>
        {[...groups.entries()].map(([pos, list]) => (
          <div key={pos} className="border-t border-zinc-100 py-1 dark:border-zinc-800">
            {list.map((s, i) => (
              <div key={i} className="flex h-6 items-center">
                <div className="w-36 shrink-0 truncate pr-2 text-xs">{i === 0 ? <span className="font-semibold">{pos}</span> : null}</div>
                <div className="relative h-5 flex-1">
                  {ticks.map((t) => (
                    <span key={t} className="absolute top-0 h-full border-l border-zinc-100 dark:border-zinc-800" style={{ left: `${((t - lo) / span) * 100}%` }} />
                  ))}
                  <div
                    className="absolute top-0 flex h-5 items-center overflow-hidden whitespace-nowrap rounded px-1.5 text-[11px] font-medium text-white"
                    style={{ left: `${((s.startMin - lo) / span) * 100}%`, width: `${((s.endMin - s.startMin) / span) * 100}%`, backgroundColor: `rgb(${DEPT_COLOR[s.department]})`, opacity: s.placeholder ? 0.85 : 1 }}
                    title={`${s.employeeName}: ${clock(s.startMin)}-${clock(s.endMin)}, ${s.paidHours}h paid${s.breakMinutes ? `, ${s.breakMinutes}m break` : ""}, $${Math.round(s.cost)}`}
                  >
                    {clock(s.startMin)}&ndash;{clock(s.endMin)} &middot; {s.employeeName}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function MappingStep({ pending, onMap }: { pending: PendingFile; onMap: (field: string, header: string | null) => void }) {
  const specs = pending.kind === "sales" ? SALES_FIELDS : LABOR_HISTORY_FIELDS;
  const want = pending.parse.missingRequired;
  if (!want.length) return null;
  return (
    <div className="mt-2 space-y-2 text-sm">
      <p className="text-amber-700 dark:text-amber-400">Some columns weren't recognised. Pick them:</p>
      {want.map((k) => {
        const spec = specs.find((s) => s.key === k);
        return (
          <label key={k} className="flex flex-wrap items-center gap-2">
            <span className="w-48">{spec?.label ?? k}</span>
            <select className={`${field} max-w-60`} value={pending.mapping[k] ?? ""} onChange={(e) => onMap(k, e.target.value || null)}>
              <option value="">Choose a column</option>
              {pending.parse.headers.map((h) => (
                <option key={h} value={h}>{h}</option>
              ))}
            </select>
          </label>
        );
      })}
    </div>
  );
}

/* ---------- the section ---------- */

type Editable = "ratio" | "minOpen" | "minShiftHours" | "maxShiftHours" | "hourlyRate";

const ADJ_KEY = "labor-demo:builder-adjustments:v1";
const loadAdj = (): SalesOverride[] => {
  try {
    return sanitizeOverrides(JSON.parse(localStorage.getItem(ADJ_KEY) ?? "[]"));
  } catch {
    return [];
  }
};

/** One editable amount: commits on blur or Enter; amber when adjusted, with the forecast it replaced. */
function AmountCell({ label, value, base, adjusted, onCommit, onReset }: { label: string; value: number; base: number; adjusted: boolean; onCommit: (v: number | null) => void; onReset: () => void }) {
  return (
    <div className="flex flex-col items-end">
      <div className="flex items-center gap-1">
        {adjusted && (
          <button type="button" className="text-xs text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200" onClick={onReset} aria-label={`Reset ${label}`} title="Back to the forecast">
            &times;
          </button>
        )}
        <input
          key={`${label}-${Math.round(value)}-${adjusted}`}
          inputMode="decimal"
          aria-label={label}
          defaultValue={String(Math.round(value))}
          className={`w-24 rounded-md border px-2 py-1 text-right text-sm tabular-nums dark:bg-zinc-950 ${adjusted ? "border-amber-400 bg-amber-50 font-semibold text-amber-900 dark:border-amber-600 dark:bg-amber-950/40 dark:text-amber-200" : "border-zinc-300 bg-white dark:border-zinc-700"}`}
          onBlur={(e) => {
            const t = e.target.value.replace(/[$,\s]/g, "");
            if (t === "") return onCommit(null);
            const n = Number(t);
            if (Number.isFinite(n) && n >= 0 && Math.round(n) !== Math.round(value)) onCommit(n);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      </div>
      {adjusted && <span className="mt-0.5 text-[11px] text-zinc-500">forecast {money0(base)}</span>}
    </div>
  );
}

export default function ScheduleBuilder({ onSend, location, onLocationChange }: { onSend: (csv: string, label: string) => void; location?: LocationSettings | null; onLocationChange?: (s: LocationSettings) => void }) {
  const today = useMemo(() => localIso(), []);
  // Same seed and size as the Sales forecast section's sample, so the two sections tell one story.
  const sample = useMemo(() => {
    const s = generateSampleData({ today, annualSales: 4_200_000 });
    return { sales: s.salesRows, events: s.events, labor: generateSampleLaborHistory(s.salesRows, today) };
  }, [today]);

  const [salesSrc, setSalesSrc] = useState<SalesSource | null>(null);
  const [laborSrc, setLaborSrc] = useState<LaborSource | null>(null);
  const sales: SalesSource = salesSrc ?? { rows: sample.sales, label: "sample sales (3 years, hourly for the last 120 days)", sample: true, hourlyDays: hourlyDayCount(sample.sales) };
  const labor: LaborSource = laborSrc ?? { rows: sample.labor, label: "sample labor (8 weeks, by position and hour)", sample: true };
  const [pending, setPending] = useState<PendingFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const salesInput = useRef<HTMLInputElement>(null);
  const laborInput = useRef<HTMLInputElement>(null);

  const [period, setPeriod] = useState<"week" | "month">("week");
  const [start, setStart] = useState(() => nextMonday(today));
  const [totalText, setTotalText] = useState<string | null>(null);
  // Manual adjustments by day and lunch/dinner (holidays, private parties, banquets). Saved in this browser.
  const [adj, setAdj] = useState<SalesOverride[]>(loadAdj);
  useEffect(() => {
    try {
      localStorage.setItem(ADJ_KEY, JSON.stringify(adj));
    } catch {
      /* not persisted */
    }
  }, [adj]);
  const [targetText, setTargetText] = useState("27");
  const [overrides, setOverrides] = useState<Record<string, Partial<Record<Editable, string>>>>({});
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const days = period === "week" ? 7 : daysInMonthFrom(start);
  const dates = useMemo(() => Array.from({ length: days }, (_, i) => addDays(start, i)), [start, days]);
  const target = Math.min(0.6, Math.max(0.1, (Number(targetText) || 27) / 100));

  // A sensible default projection: the last 4 weeks' average daily sales times the period length.
  const typical = useMemo(() => {
    const totals = new Map<string, number>();
    for (const r of sales.rows) if (r.hour === -1 && r.daypart === "") totals.set(r.date, r.netSales);
    if (!totals.size) for (const r of sales.rows) totals.set(r.date, (totals.get(r.date) ?? 0) + r.netSales);
    const last = [...totals.keys()].sort().slice(-28);
    const avg = last.length ? last.reduce((a, d) => a + totals.get(d)!, 0) / last.length : 10000;
    return Math.round((avg * days) / 1000) * 1000;
  }, [sales.rows, days]);
  const total = totalText === null ? typical : Math.max(0, Number(totalText.replace(/[$,\s]/g, "")) || 0);

  const history = useMemo(() => ({ salesRows: sales.rows, laborRows: labor.rows, events: sales.sample ? sample.events : [] }), [sales.rows, labor.rows, sales.sample, sample.events]);
  const learned = useMemo(() => learnRules(history, { ...DEFAULT_SETTINGS, targetLaborPct: target }), [history, target]);

  const ruleOverrides: RuleOverride[] = useMemo(
    () =>
      Object.entries(overrides).flatMap(([position, o]) => {
        const out: RuleOverride = { position };
        for (const [k, v] of Object.entries(o)) {
          const n = Number(v);
          if (v !== undefined && v !== "" && Number.isFinite(n) && n >= 0) (out as Record<string, unknown>)[k] = n;
        }
        return Object.keys(out).length > 1 ? [out] : [];
      }),
    [overrides],
  );

  const hoursOfService = location?.hours ?? null;
  const otState = location?.state ?? "";
  const stateMinWage = location?.minWage ?? null;

  // The forecast for the period: the week (or month) total spread by weekday, season, holidays and your hours of service.
  const baseDays: AdjustedDay[] = useMemo(() => {
    if (!ISO.test(start)) return [];
    const sp = spreadProjection(history, { start, days, total }, hoursOfService);
    return applySalesOverrides(
      sp.days.map((d) => ({ date: d.date, closed: d.closed, ...splitByDaypart(d.shares, d.sales) })),
      [],
    );
  }, [history, start, days, total, hoursOfService]);
  const holidayOf = useMemo(() => {
    const sp = ISO.test(start) ? spreadProjection(history, { start, days, total: 1 }, hoursOfService) : null;
    return new Map((sp?.days ?? []).map((d) => [d.date, d.holiday]));
  }, [history, start, days, hoursOfService]);
  const adjDays = useMemo(() => applySalesOverrides(baseDays.map((d) => ({ date: d.date, am: d.base.am, pm: d.base.pm, closed: d.closed })), adj), [baseDays, adj]);
  const adjTotals = adjustedTotals(adjDays);
  const commit = (date: string, part: OverrideTarget, mode: "amount" | "pct", v: number | null) =>
    setAdj((list) => {
      const label = list.find((o) => o.date === date)?.label;
      return v === null ? clearOverride(list, date, part) : putOverride(list, { date, part, mode, value: v, ...(label ? { label } : {}) });
    });
  const setLabel = (date: string, label: string) =>
    setAdj((list) => {
      const mine = list.filter((o) => o.date === date);
      if (!mine.length) return label ? putOverride(list, { date, part: "day", mode: "pct", value: 0, label }) : list;
      return list.map((o) => (o.date === date ? { ...o, ...(label ? { label } : { label: undefined }) } : o)).map((o) => (o.label ? o : (({ label: _l, ...rest }) => (void _l, rest))(o)));
    });

  const dayparts = useMemo(() => Object.fromEntries(adjDays.map((d) => [d.date, { am: d.am, pm: d.pm }])), [adjDays]);
  const requiredShifts = location?.requiredShifts;
  const inputs = useDeferredValue({ history, start, days, total, dayparts, target, ruleOverrides, hoursOfService, otState, stateMinWage, requiredShifts });
  const result = useMemo(() => {
    if (!ISO.test(inputs.start)) return null;
    const projection = { start: inputs.start, days: inputs.days, total: inputs.total, dayparts: inputs.dayparts };
    return buildSchedule({ history: inputs.history, projection, settings: { targetLaborPct: inputs.target, hoursOfService: inputs.hoursOfService, otState: inputs.otState, stateMinWage: inputs.stateMinWage, requiredShifts: inputs.requiredShifts }, overrides: inputs.ruleOverrides });
  }, [inputs]);

  // Sales per labor hour target: yours if set, else what the last 4 weeks of history ran (rounded to $5).
  const historySplh = useMemo(() => {
    const laborBy = new Map<string, number>();
    for (const r of labor.rows) laborBy.set(r.date, (laborBy.get(r.date) ?? 0) + r.hours);
    const salesBy = new Map<string, number>();
    for (const r of sales.rows) if (r.hour === -1 && r.daypart === "") salesBy.set(r.date, r.netSales);
    if (!salesBy.size) for (const r of sales.rows) salesBy.set(r.date, (salesBy.get(r.date) ?? 0) + r.netSales);
    const both = [...laborBy.keys()].filter((d) => salesBy.has(d)).sort().slice(-28);
    return defaultSplhTarget(both.reduce((a, d) => a + salesBy.get(d)!, 0), both.reduce((a, d) => a + laborBy.get(d)!, 0), 60);
  }, [labor.rows, sales.rows]);
  const splhTarget = location?.splhTarget ?? historySplh;
  const salaried = location?.salariedManagers ?? false;
  const productivity = location?.productivity ?? "splh";
  const hpgTarget = location?.hoursPerGuestTarget ?? 0.6;
  const budget = useMemo(() => (result ? budgetFromSchedule(result.days, result.shifts, { laborPct: target, splh: splhTarget, hoursPerGuest: hpgTarget, productivity, salariedManagers: salaried, label: dayShort }) : null), [result, target, splhTarget, salaried, hpgTarget, productivity]);
  // Lunch / dinner split of the budget: sales by daypart, scheduled hours by when they fall (before / after 4pm).
  const partBudgets = useMemo(() => {
    if (!result || !budget) return new Map<string, { am: DayBudget; pm: DayBudget }>();
    const out = new Map<string, { am: DayBudget; pm: DayBudget }>();
    for (const d of result.days) {
      if (d.closed) continue;
      const amSales = d.hourly.filter((h) => h.hour >= 4 && h.hour < 16).reduce((a, h) => a + h.sales, 0);
      const pmSales = d.sales - amSales;
      const amGuests = d.hourly.filter((h) => h.hour >= 4 && h.hour < 16).reduce((a, h) => a + h.guests, 0);
      const pmGuests = Math.max(0, d.guests - amGuests);
      let amH = 0;
      let pmH = 0;
      let amMg = 0;
      let pmMg = 0;
      for (const sh of result.shifts) {
        if (sh.date !== d.date) continue;
        const span = sh.endMin - sh.startMin;
        if (span <= 0) continue;
        const amPart = Math.max(0, Math.min(sh.endMin, 960) - sh.startMin) / span;
        const isMg = sh.department === "MGMT";
        if (salaried && isMg) {
          amMg += sh.cost * amPart;
          pmMg += sh.cost * (1 - amPart);
          continue;
        }
        amH += sh.paidHours * amPart;
        pmH += sh.paidHours * (1 - amPart);
      }
      const t = { laborPct: target, splh: splhTarget, hoursPerGuest: hpgTarget, productivity };
      out.set(d.date, {
        am: dayBudget({ label: "Lunch", sales: amSales, guests: amGuests, rate: budget.rate, fixedCost: amMg, scheduled: amH, closed: amSales <= 0 }, t),
        pm: dayBudget({ label: "Dinner", sales: pmSales, guests: pmGuests, rate: budget.rate, fixedCost: pmMg, scheduled: pmH, closed: pmSales <= 0 }, t),
      });
    }
    return out;
  }, [result, budget, target, splhTarget, salaried, hpgTarget, productivity]);

  const openDays = result?.days.filter((d) => !d.closed) ?? [];
  const day = result?.days.find((d) => d.date === pickedDay) ?? openDays.find((d) => d.weekday === 6) ?? openDays[0] ?? result?.days[0] ?? null;
  const dayShifts = useMemo(() => (result && day ? result.shifts.filter((s) => s.date === day.date) : []), [result, day]);

  function setPeriodTo(p: "week" | "month") {
    setPeriod(p);
    setStart(p === "week" ? nextMonday(today) : firstOfNextMonth(today));
    setTotalText(null);
    setPickedDay(null);
  }
  const setOverride = (position: string, key: Editable, value: string) => setOverrides((o) => ({ ...o, [position]: { ...(o[position] ?? {}), [key]: value } }));

  async function pick(kind: "sales" | "labor", file: File | undefined) {
    setFileError(null);
    if (!file) return;
    if (file.size > MAX_BYTES) return setFileError("That file is over 15 MB.");
    const text = await file.text();
    if (!text.trim()) return setFileError("That file is empty.");
    if (kind === "sales") setPending({ kind, fileName: file.name, text, mapping: {}, parse: parseSalesCsv(text) });
    else setPending({ kind, fileName: file.name, text, mapping: {}, parse: parseLaborHistoryCsv(text) });
  }
  function remap(fieldKey: string, header: string | null) {
    if (!pending) return;
    const mapping = { ...pending.mapping, [fieldKey]: header };
    if (pending.kind === "sales") setPending({ ...pending, mapping, parse: parseSalesCsv(pending.text, { mapping }) });
    else setPending({ ...pending, mapping, parse: parseLaborHistoryCsv(pending.text, { mapping }) });
  }
  function applyPending() {
    if (!pending || pending.parse.needsMapping || !pending.parse.rows.length) return;
    if (pending.kind === "sales") {
      const rows = pending.parse.rows;
      setSalesSrc({ rows, label: pending.fileName, sample: false, hourlyDays: hourlyDayCount(rows) });
    } else setLaborSrc({ rows: pending.parse.rows, label: pending.fileName, sample: false });
    setOverrides({});
    setTotalText(null);
    setPending(null);
  }
  const pendingReady = !!pending && !pending.parse.needsMapping && pending.parse.rows.length > 0;

  function send() {
    if (!result) return;
    const label = `the Schedule Builder (${period === "week" ? `week of ${monthDay(start)}` : `${days} days from ${monthDay(start)}`})`;
    onSend(builderCsv(result.shifts), label);
    setSent(`Sent ${result.shifts.length} shifts to the Weekly schedule below.`);
    setTimeout(() => document.getElementById("schedule")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }

  const learnedBy = new Map(learned.rules.map((r) => [r.position, r]));
  const t = result?.totals;
  const weekRows = result && period === "month" ? result.weeks : [];

  return (
    <section id="schedule-builder" className="mb-10 scroll-mt-4 space-y-6" aria-labelledby="sb-h">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="sb-h" className="text-2xl font-bold tracking-tight sm:text-3xl">Schedule builder</h2>
          {sales.sample || labor.sample ? (
            <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-950 dark:text-amber-300">Sample history</span>
          ) : (
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">Your history</span>
          )}
        </div>
        <p className="mt-2 max-w-3xl text-zinc-600 dark:text-zinc-400">
          Enter projected sales for a week or a month and get a recommended schedule: how many of each position, hour by hour, and the shifts to cover it. Staffing ratios are learned from your history on the days you hit your labor target. Servers come in ahead of the rush and cuts are staggered after it. Every ratio can be changed.
        </p>
        <p className="mt-2 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
          {labor.sample ? <>The labor history is <strong>made up</strong>: 8 weeks of hours by position for the sample bistro, with about a third of days deliberately over-staffed so the builder has bad days to ignore. </> : null}
          Everything runs in your browser. Files you pick are not uploaded anywhere.
        </p>
      </div>

      {/* history */}
      <div className={card}>
        <h3 className="text-lg font-semibold">History it learns from</h3>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="text-sm font-semibold">Sales and guests by hour</div>
            <div className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              {sales.sample ? "Sample: " : "Using "}<strong>{sales.label}</strong>. {sales.hourlyDays} days with hourly sales. Average check {money0(learned.learned.avgCheck.Dinner)} ({learned.learned.avgCheck.source === "hourly_covers" ? "hourly covers" : learned.learned.avgCheck.source === "daily_covers" ? "daily covers" : "assumed"}).
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <button className={btnSm} onClick={() => salesInput.current?.click()}>Use my sales CSV</button>
              <button className={btnSm} onClick={() => download("sales-hourly-template.csv", SALES_HOURLY_TEMPLATE_CSV)}>Template</button>
              {!sales.sample && <button className={btnSm} onClick={() => setSalesSrc(null)}>Back to sample</button>}
            </div>
            <input ref={salesInput} type="file" accept=".csv,text/csv,text/plain" className="sr-only" aria-label="Upload sales history CSV" onChange={(e) => { void pick("sales", e.target.files?.[0]); e.target.value = ""; }} />
          </div>
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="text-sm font-semibold">Labor hours by position and hour</div>
            <div className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              {labor.sample ? "Sample: " : "Using "}<strong>{labor.label}</strong>. {learned.learned.laborDays} days, {learned.learned.wellRunDays} {learned.learned.wellRunBasis === "best_third" ? "best (none hit the target)" : "well-run"} at {pct1(target)}{learned.learned.historicalLaborPct !== null ? `; history ran ${pct1(learned.learned.historicalLaborPct)} overall` : ""}.
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <button className={btnSm} onClick={() => laborInput.current?.click()}>Use my labor CSV</button>
              <button className={btnSm} onClick={() => download("labor-history-template.csv", LABOR_HISTORY_TEMPLATE_CSV)}>Hourly template</button>
              <button className={btnSm} onClick={() => download("labor-punches-template.csv", LABOR_PUNCHES_TEMPLATE_CSV)}>Clock-in/out template</button>
              <button className={btnSm} onClick={() => download("sample-labor-history.csv", sampleLaborCsv(sample.labor))}>Sample file</button>
              {!labor.sample && <button className={btnSm} onClick={() => setLaborSrc(null)}>Back to sample</button>}
            </div>
            <input ref={laborInput} type="file" accept=".csv,text/csv,text/plain" className="sr-only" aria-label="Upload labor history CSV" onChange={(e) => { void pick("labor", e.target.files?.[0]); e.target.value = ""; }} />
          </div>
        </div>
        {fileError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{fileError}</p>}
        {pending && (
          <div className="mt-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm">
                <strong>{pending.fileName}</strong>: {pending.parse.rows.length.toLocaleString()} {pending.kind === "labor" ? "hour-position rows" : "rows"} read from {pending.parse.totalRows.toLocaleString()} lines
                {pending.kind === "labor" && pending.parse.layout !== "unknown" ? ` (${pending.parse.layout === "punches" ? "clock in / out" : "hourly totals"} layout, positions: ${pending.parse.positions.join(", ")})` : ""}
                {pending.parse.errors.length ? `, ${pending.parse.errors.length} skipped` : ""}.
              </div>
              <div className="flex gap-2">
                <button className={btnPrimary} disabled={!pendingReady} onClick={applyPending}>Use this file</button>
                <button className={btn} onClick={() => setPending(null)}>Cancel</button>
              </div>
            </div>
            <MappingStep pending={pending} onMap={remap} />
            {[...pending.parse.warnings, ...pending.parse.errors.slice(0, 3).map((e) => `Line ${e.row}: ${e.message}`)].map((w, i) => (
              <p key={i} className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{w}</p>
            ))}
            {pending.kind === "sales" && pendingReady && hourlyDayCount(pending.parse.rows) < 14 && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">Few or no hourly rows: the default hourly curve will be used.</p>}
          </div>
        )}
      </div>

      {/* inputs */}
      <div className={card}>
        <h3 className="text-lg font-semibold">Projection and target</h3>
        <div className="mt-3 grid gap-4 lg:grid-cols-4">
          <div>
            <div className="mb-1 text-sm text-zinc-600 dark:text-zinc-400">Period</div>
            <Segmented label="Period" value={period} onChange={setPeriodTo} options={[{ value: "week", label: "Week" }, { value: "month", label: "Month" }]} />
          </div>
          <label className="block">
            <span className="mb-1 block text-sm text-zinc-600 dark:text-zinc-400">Starts</span>
            <input type="date" className={field} value={start} onChange={(e) => { if (ISO.test(e.target.value)) { setStart(e.target.value); setPickedDay(null); } }} />
          </label>
          <label className="block">
            <span className="mb-1 block text-sm text-zinc-600 dark:text-zinc-400">Forecast {period === "week" ? "weekly" : `${days}-day`} sales</span>
            <input inputMode="decimal" className={field} value={totalText ?? String(typical)} onChange={(e) => setTotalText(e.target.value)} aria-label="Projected sales total" />
          </label>
          <label className="block">
            <span className="mb-1 block text-sm text-zinc-600 dark:text-zinc-400">Labor % target</span>
            <input inputMode="decimal" className={field} value={targetText} onChange={(e) => setTargetText(e.target.value)} aria-label="Labor percent target" />
          </label>
        </div>
        <p className="mt-2 text-xs text-zinc-500">
          Prefilled with the last 4 weeks&apos; pace from your history; type your own. It is spread across days by the forecast (weekday pattern, season, holidays) and your <a href="#restaurant-settings" className="underline">hours of service</a>, and across lunch and dinner by your hourly curve. Adjust any day or shift below.
        </p>

        <div className="mt-5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h4 className="text-base font-semibold">Forecast &amp; manual adjustments</h4>
              <p className="text-sm text-zinc-600 dark:text-zinc-400">
                Override lunch (before 4pm), dinner or the whole day with an amount, or bump the day by a %, and say why. Adjusted cells turn amber; staffing and the hours budget follow them. Saved in this browser.
              </p>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <span className="text-zinc-600 dark:text-zinc-400">
                Forecast {money0(adjTotals.base)}{adjTotals.adjustedCells ? <> &rarr; <strong className="text-amber-700 dark:text-amber-300">{money0(adjTotals.total)}</strong> ({adjTotals.adjustedCells} adjusted)</> : null}
              </span>
              <button className={btnSm} disabled={!adj.length} onClick={() => setAdj([])}>Reset all</button>
            </div>
          </div>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[46rem] text-sm" aria-label="Forecast adjustments">
              <thead>
                <tr className="text-left text-xs text-zinc-500">
                  <th className="py-1 pr-2 font-medium">Day</th>
                  <th className="py-1 pr-2 text-right font-medium">Lunch (AM)</th>
                  <th className="py-1 pr-2 text-right font-medium">Dinner (PM)</th>
                  <th className="py-1 pr-2 text-right font-medium">Day total</th>
                  <th className="py-1 pr-2 text-right font-medium">Bump %</th>
                  <th className="py-1 font-medium">Note</th>
                </tr>
              </thead>
              <tbody>
                {adjDays.map((d) => {
                  const dayO = adj.find((o) => o.date === d.date && o.part === "day");
                  const pctVal = dayO?.mode === "pct" ? dayO.value : null;
                  const hol = holidayOf.get(d.date);
                  const usualClosed = d.closed && !d.adjusted.day && !d.adjusted.AM && !d.adjusted.PM;
                  return (
                    <tr key={d.date} className={`border-t border-zinc-100 dark:border-zinc-800 ${d.labels.length ? "bg-amber-50/40 dark:bg-amber-950/10" : ""}`}>
                      <td className="py-1.5 pr-2">
                        <div className="font-medium">{dayShort(d.date)}</div>
                        <div className="text-[11px] text-zinc-500">{usualClosed ? "Closed" : hol ?? ""}</div>
                      </td>
                      <td className="py-1.5 pr-2">
                        <AmountCell label={`Lunch sales ${d.date}`} value={d.am} base={d.base.am} adjusted={d.adjusted.AM} onCommit={(v) => commit(d.date, "AM", "amount", v)} onReset={() => commit(d.date, "AM", "amount", null)} />
                      </td>
                      <td className="py-1.5 pr-2">
                        <AmountCell label={`Dinner sales ${d.date}`} value={d.pm} base={d.base.pm} adjusted={d.adjusted.PM} onCommit={(v) => commit(d.date, "PM", "amount", v)} onReset={() => commit(d.date, "PM", "amount", null)} />
                      </td>
                      <td className="py-1.5 pr-2">
                        <AmountCell label={`Day sales ${d.date}`} value={d.total} base={d.base.total} adjusted={d.adjusted.day && dayO?.mode === "amount"} onCommit={(v) => commit(d.date, "day", "amount", v)} onReset={() => commit(d.date, "day", "amount", null)} />
                      </td>
                      <td className="py-1.5 pr-2 text-right">
                        <input
                          key={`pct-${d.date}-${pctVal}`}
                          inputMode="decimal"
                          aria-label={`Bump percent ${d.date}`}
                          placeholder="0"
                          defaultValue={pctVal ? String(pctVal) : ""}
                          className={`w-16 rounded-md border px-2 py-1 text-right text-sm dark:bg-zinc-950 ${pctVal ? "border-amber-400 bg-amber-50 font-semibold text-amber-900 dark:border-amber-600 dark:bg-amber-950/40 dark:text-amber-200" : "border-zinc-300 bg-white dark:border-zinc-700"}`}
                          onBlur={(e) => {
                            const t = e.target.value.replace(/[%\s+]/g, "");
                            if (t === "" || Number(t) === 0) return commit(d.date, "day", "pct", dayO?.label ? 0 : null);
                            const n = Number(t);
                            if (Number.isFinite(n) && n >= -100 && n <= 1000) commit(d.date, "day", "pct", n);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                          }}
                        />
                      </td>
                      <td className="py-1.5">
                        <select className={`${field} w-40 px-2 py-1`} aria-label={`Note ${d.date}`} value={d.labels[0] ?? ""} onChange={(e) => setLabel(d.date, e.target.value)}>
                          <option value="">{d.adjusted.day || d.adjusted.AM || d.adjusted.PM ? "Adjusted (no note)" : "\u2014"}</option>
                          {OVERRIDE_LABELS.map((l) => (
                            <option key={l} value={l}>{l}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <details className="mt-5">
          <summary className="cursor-pointer text-sm font-semibold">Staffing ratios and minimums (editable)</summary>
          <DataTable
            minWidth="860px"
            columns={["Position", "Scales with", "Ratio", "Learned", "Min on", "Min shift", "Max shift", "Wage"]}
            align={["start", "start", "end", "end", "end", "end", "end", "end"]}
            rows={(result?.rules ?? learned.rules).map((r) => {
              const l = learnedBy.get(r.position);
              const o = overrides[r.position] ?? {};
              const input = (key: Editable, value: number, step = "1", disabled = false) => (
                <input
                  type="number"
                  step={step}
                  min="0"
                  disabled={disabled}
                  className={`${field} w-20 px-2 py-1 text-right disabled:opacity-40`}
                  value={o[key] ?? String(value)}
                  onChange={(e) => setOverride(r.position, key, e.target.value)}
                  aria-label={`${r.position} ${key}`}
                />
              );
              return [
                r.position,
                <span className="text-xs text-zinc-600 dark:text-zinc-400">{r.driver === "fixed" ? (r.window ? `fixed, ${hourShort(r.window.start)}-${hourShort(r.window.end)}` : "fixed headcount") : r.ratioLabel}</span>,
                input("ratio", r.ratio, r.driver === "sales" ? "25" : "0.5", r.driver === "fixed"),
                <span className="text-xs text-zinc-500">{l && l.driver !== "fixed" ? `${l.ratio.toLocaleString()} (${l.ratioSource === "history" ? `${l.samples} busy hrs` : "default"})` : "-"}</span>,
                input("minOpen", r.minOpen),
                input("minShiftHours", r.minShiftHours, "0.5"),
                input("maxShiftHours", r.maxShiftHours, "0.5"),
                input("hourlyRate", r.hourlyRate, "0.5"),
              ];
            })}
          />
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
            <button className={btnSm} onClick={() => setOverrides({})}>Reset to learned</button>
            <span>Ratios are per person per hour. Higher = fewer people. &quot;Min on&quot; applies every open hour (for fixed positions it is the headcount). Ramp-up: servers 60 min, bar/host/cooks/runners 30 min before the curve rises; at most one cut per half hour.</span>
          </div>
        </details>
      </div>

      {/* outputs */}
      {!result ? (
        <div className={card}>Enter a projection to build a schedule.</div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Metric label="Projected sales" value={money0(t!.sales)} detail={`${t!.guests.toLocaleString()} guests`} />
            <Metric label="Labor $" value={money0(t!.laborCost)} detail={`${result.shifts.length} shifts`} />
            <Metric label="Labor %" value={pct1(t!.laborPct)} detail={`target ${pct1(target)}`} tone={t!.laborPct !== null && t!.laborPct > target + 0.005 ? "danger" : "success"} />
            <Metric label="Labor hours" value={hrs(t!.laborHours)} />
            <Metric label="SPLH" value={t!.splh ? money0(t!.splh) : "n/a"} detail="sales per labor hour" />
          </div>

          {result.warnings.length > 0 && (
            <div className={`${card} border-amber-200 dark:border-amber-900`}>
              <h3 className="text-sm font-semibold text-amber-800 dark:text-amber-300">Heads up</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-zinc-700 dark:text-zinc-300">
                {result.warnings.slice(0, 8).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
                {result.warnings.length > 8 && <li>{result.warnings.length - 8} more.</li>}
              </ul>
            </div>
          )}

          <div className={card}>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h3 className="text-lg font-semibold">Recommended headcount by hour</h3>
              {period === "week" ? (
                <Segmented label="Day" value={day?.date ?? ""} onChange={setPickedDay} options={result.days.map((d) => ({ value: d.date, label: dayName(d.date) }))} />
              ) : (
                <select className={`${field} max-w-56`} value={day?.date ?? ""} onChange={(e) => setPickedDay(e.target.value)} aria-label="Day">
                  {result.days.map((d) => (
                    <option key={d.date} value={d.date}>{dayShort(d.date)}{d.closed ? " (closed)" : ""}</option>
                  ))}
                </select>
              )}
            </div>
            {day && (
              <>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  {dayShort(day.date)}{day.holiday ? ` (${day.holiday})` : ""}: {money0(day.sales)} projected, {day.guests} guests{day.closed ? ", closed" : `, ${hrs(day.laborHours)} and ${money0(day.laborCost)} of labor (${pct1(day.laborPct)})`}. Darker = more people for that position.
                </p>
                {!day.closed && <Heatmap day={day} rules={result.rules} />}
              </>
            )}
          </div>

          {day && !day.closed && (
            <div className={card}>
              <h3 className="text-lg font-semibold">Suggested shifts, {dayShort(day.date)}</h3>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                Staggered starts and cuts, shifts between each position&apos;s minimum and maximum length, nobody into overtime or closing then opening. Overtime rule: {result.overtimeRule} &quot;TBD&quot; slots are for you to fill (the demo has no roster); in the app they are filled from your roster by role.
              </p>
              <div className="mt-2 flex flex-wrap gap-3 text-xs text-zinc-600 dark:text-zinc-400">
                {DEPT_ORDER.map((d) => (
                  <span key={d} className="inline-flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded" style={{ backgroundColor: `rgb(${DEPT_COLOR[d]})` }} />{d === "MGMT" ? "Management" : d === "FOH" ? "Front of house" : "Back of house"}</span>
                ))}
              </div>
              <Gantt shifts={dayShifts} rules={result.rules} />
            </div>
          )}

          {location && onLocationChange ? (
            <div className={card}>
              <h3 className="text-lg font-semibold">Required shifts</h3>
              <div className="mt-1">
                <RequiredShiftsEditor rows={location.requiredShifts} positions={result.rules.map((r) => r.position)} onChange={(requiredShifts) => onLocationChange({ ...location, requiredShifts })} />
              </div>
            </div>
          ) : null}

          {budget && (
            <div className={card} id="hours-budget">
              <h3 className="text-lg font-semibold">Suggested labor hours</h3>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                The hours each day can carry and still meet <strong>both</strong> your {pct1(target)} labor target and your sales-per-labor-hour target: hours at labor % = sales &times; {pct1(target)} &divide; {money0(budget.rate)}/hr average rate; hours at SPLH = sales &divide; SPLH target. The lower one is the budget (&quot;binds&quot;). Then it is compared with the hours the built schedule uses.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <label className="block text-sm">
                  <span className="mb-1 block text-zinc-600 dark:text-zinc-400">SPLH target (sales per labor hour)</span>
                  <input
                    type="number"
                    min="5"
                    step="5"
                    className={field}
                    aria-label="SPLH target"
                    value={splhTarget}
                    onChange={(e) => location && onLocationChange?.({ ...location, splhTarget: Number(e.target.value) > 0 ? Number(e.target.value) : null })}
                  />
                  <span className="mt-1 block text-xs text-zinc-500">{location?.splhTarget ? <>Yours. <button className="underline" onClick={() => location && onLocationChange?.({ ...location, splhTarget: null })}>Use history ({money0(historySplh)})</button></> : <>From the last 4 weeks of history ({money0(historySplh)}).</>}</span>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-zinc-600 dark:text-zinc-400">Productivity target</span>
                  <select aria-label="Productivity target" className={field} value={productivity} onChange={(e) => location && onLocationChange?.({ ...location, productivity: e.target.value as "splh" | "hpg" | "both" })}>
                    <option value="splh">Sales per labor hour (SPLH)</option>
                    <option value="hpg">Labor hours per guest</option>
                    <option value="both">Both</option>
                  </select>
                </label>
                {productivity !== "splh" ? (
                  <label className="block text-sm">
                    <span className="mb-1 block text-zinc-600 dark:text-zinc-400">Labor hours per guest target</span>
                    <input type="number" min="0.05" step="0.05" className={field} aria-label="Labor hours per guest target" value={hpgTarget} onChange={(e) => location && onLocationChange?.({ ...location, hoursPerGuestTarget: Number(e.target.value) > 0 ? Number(e.target.value) : null })} />
                    <span className="mt-1 block text-xs text-zinc-500">Hours = forecast guests (covers) &times; {hpgTarget}.{budget && budget.week.guests > 0 ? <> At this period&rsquo;s average check of {money0(budget.week.sales / budget.week.guests)}, about {money0(budget.week.sales / budget.week.guests / hpgTarget)} SPLH.</> : null}</span>
                  </label>
                ) : null}
                <label className="flex items-start gap-2 text-sm sm:col-span-2">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-emerald-600" aria-label="Managers are salaried" checked={salaried} onChange={(e) => location && onLocationChange?.({ ...location, salariedManagers: e.target.checked })} />
                  <span>
                    <strong>Managers are salaried</strong>
                    <span className="block text-xs text-zinc-500">
                      Off (default): managers are scheduled and counted like everyone else, at their hourly rate. On: manager hours are left out of the hours budget, the average rate and SPLH; their cost still counts toward labor % and comes off the labor dollars first, so the hourly team gets what is left.
                    </span>
                  </span>
                </label>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Metric label={`Suggested hours (${period})`} value={hrs(budget.week.suggested)} detail={`labor % binds ${budget.week.pctBoundDays} days, SPLH ${budget.week.splhBoundDays}`} />
                <Metric label="Scheduled hours" value={hrs(budget.week.scheduled ?? 0)} detail={salaried ? "hourly staff only" : "everyone, managers included"} />
                <Metric label="Over / under" value={`${(budget.week.variance ?? 0) > 0 ? "+" : ""}${hrs(budget.week.variance ?? 0)}`} detail={budget.week.status === "over" ? "more hours than the budget" : budget.week.status === "under" ? "room to add hours" : "on budget"} tone={budget.week.status === "over" ? "danger" : budget.week.status === "under" ? "warning" : "success"} />
                <Metric label="Labor $ allowed" value={money0(budget.week.laborDollars)} detail={salaried ? "after manager salaries" : `${pct1(target)} of sales`} />
              </div>
              <DataTable
                minWidth="900px"
                columns={["Day", "Sales", "Hrs at labor %", ...(productivity !== "hpg" ? ["Hrs at SPLH"] : []), ...(productivity !== "splh" ? ["Hrs at hrs/guest"] : []), "Suggested", "Binds", "Scheduled", "Over / under"]}
                align={["start", "end", "end", "end", "end", "end", "start", "end", "end"].slice(0, 6 + (productivity === "both" ? 1 : 0)) as ("start" | "end")[]}
                rows={[
                  ...budget.days.map((b, i) => {
                    const d = result.days[i];
                    const parts = partBudgets.get(d.date);
                    const tone = b.status === "over" ? ("danger" as const) : b.status === "under" ? ("warning" as const) : ("success" as const);
                    return [
                      <div>
                        <div className="font-medium">{b.label}</div>
                        {parts && (parts.am.sales > 0 || parts.pm.sales > 0) && (
                          <div className="text-[11px] text-zinc-500">
                            Lunch {hrs(parts.am.suggested)} (sched {hrs(parts.am.scheduled ?? 0)}) &middot; Dinner {hrs(parts.pm.suggested)} (sched {hrs(parts.pm.scheduled ?? 0)})
                          </div>
                        )}
                      </div>,
                      d.closed ? "-" : money0(b.sales),
                      d.closed ? "-" : hrs(b.byPct),
                      ...(productivity !== "hpg" ? [d.closed ? "-" : hrs(b.bySplh)] : []),
                      ...(productivity !== "splh" ? [d.closed || b.byHpg === null ? "-" : hrs(b.byHpg)] : []),
                      d.closed ? "-" : <strong>{hrs(b.suggested)}</strong>,
                      d.closed ? "Closed" : b.binding,
                      d.closed ? "-" : hrs(b.scheduled ?? 0),
                      b.status === "closed" ? "-" : { text: `${(b.variance ?? 0) > 0 ? "+" : ""}${hrs(b.variance ?? 0)} ${b.status === "ok" ? "on budget" : b.status}`, tone },
                    ];
                  }),
                  [<strong>{period === "week" ? "Week" : "Period"}</strong>, money0(budget.week.sales), hrs(budget.week.byPct), ...(productivity !== "hpg" ? [hrs(budget.week.bySplh)] : []), ...(productivity !== "splh" ? [budget.week.byHpg === null ? "-" : hrs(budget.week.byHpg)] : []), <strong>{hrs(budget.week.suggested)}</strong>, budget.week.binding, hrs(budget.week.scheduled ?? 0), { text: `${(budget.week.variance ?? 0) > 0 ? "+" : ""}${hrs(budget.week.variance ?? 0)}`, tone: budget.week.status === "over" ? ("danger" as const) : budget.week.status === "under" ? ("warning" as const) : ("success" as const) }],
                ]}
              />
              <p className="mt-2 text-xs text-zinc-500">
                Over = the schedule uses more hours than both targets allow (trim or cut earlier); under = there is room in the budget (on a busy day, worth adding coverage). Within 3% (or half an hour) counts as on budget. The week is the sum of the days, so meeting each day meets the week. Lunch and dinner split the same way at 4pm.
              </p>
            </div>
          )}

          <div className={card}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-lg font-semibold">Labor by day vs target</h3>
              <div className="flex flex-wrap gap-2">
                <button className={btn} onClick={() => download(`recommended-schedule-${start}.csv`, builderCsv(result.shifts))}>Download CSV</button>
                <button className={btnPrimary} onClick={send}>Send to schedule</button>
              </div>
            </div>
            {sent && <p role="status" className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">{sent}</p>}
            <DataTable
              minWidth="760px"
              columns={["Day", "Sales", "Guests", "Hours", "Labor $", "Labor %", "SPLH", ""]}
              rows={[
                ...result.days.map((d) => [
                  <button className="text-left font-medium hover:underline" onClick={() => setPickedDay(d.date)}>{dayShort(d.date)}{d.holiday ? ` \u00b7 ${d.holiday}` : ""}</button>,
                  money0(d.sales),
                  d.guests.toLocaleString(),
                  d.closed ? "-" : hrs(d.laborHours),
                  d.closed ? "-" : money0(d.laborCost),
                  d.closed ? "-" : pct1(d.laborPct),
                  d.splh ? money0(d.splh) : "-",
                  d.status === "closed" ? { text: "Closed" } : d.status === "over" ? { text: `Over (floor ${pct1(d.floorPct)})`, tone: "warning" as const } : { text: "On target", tone: "success" as const },
                ]),
                ...weekRows.map((w) => [<span className="text-zinc-500">Week of {monthDay(w.weekStart)}</span>, money0(w.sales), "", hrs(w.laborHours), money0(w.laborCost), pct1(w.laborPct), w.laborHours ? money0(w.sales / w.laborHours) : "-", ""]),
                [<strong>Total</strong>, <strong>{money0(t!.sales)}</strong>, t!.guests.toLocaleString(), hrs(t!.laborHours), <strong>{money0(t!.laborCost)}</strong>, <strong>{pct1(t!.laborPct)}</strong>, t!.splh ? money0(t!.splh) : "-", ""],
              ]}
            />
            <p className="mt-2 text-xs text-zinc-500">
              &quot;Floor&quot; is the labor % of the minimum crew alone (managers, opening and closing crews, minimums): when it is above target, no ratio change gets that day there. The CSV is the same template the schedule upload reads, so it round-trips. &quot;Send to schedule&quot; loads it into the Weekly schedule section below.
            </p>
          </div>
        </>
      )}
    </section>
  );
}


