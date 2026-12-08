"use client";

/**
 * Interactive labor tracker demo. Sample data only; runs entirely in the browser.
 * Self-contained (no imports beyond React) so it can ship as a standalone static site.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import NotificationCard from "./NotificationCard";
import type { DemoAlert } from "./notifications";
import { buildPeriods, shiftCost, summaryUrl, type ShiftSnapshot, type SnapshotAction, type SnapshotFlag } from "./lib/shift-summary";
import { addDays } from "./lib/forecast";
import { clockLabel as clockOf, DEFAULT_HOURS, describeDay, isClosedDay, openFraction, serviceOn, serviceSpan, WEEKDAY_LONG, type DayService } from "./lib/hours-of-service";
import { multiplierAt, otStartsAt, ruleNote, stateRule, type OtPolicy } from "./lib/overtime";
import type { LocationSettings } from "./location-settings";

type Scenario = "normal" | "slow" | "rush";
type ChartView = "hourly" | "cumulative";
type LaborUnit = "dollars" | "hours";
export type RoleGroupId = "foh" | "boh" | "mgmt";
type Tone = "success" | "warning" | "danger";
type Hour = { label: string; forecast: number; actual: number };
export type Staff = { id: string; role: string; wage: number; start: number; end: number; onCall?: boolean; group?: RoleGroupId; /** Paid hours already worked earlier this workweek (for weekly overtime). */ weekHours?: number };
type AdjMap = Record<string, number>;
type GroupTotals = { toDate: number; schedToDate: number; eod: number; schedEod: number };
type Alert = { title: string; detail: string; meta: string; tone: Tone };
type Cell = string | { text: string; tone?: Tone } | ReactNode;

const BASE_HOURS: Hour[] = [
  { label: "11am", forecast: 420, actual: 390 },
  { label: "12pm", forecast: 890, actual: 820 },
  { label: "1pm", forecast: 760, actual: 710 },
  { label: "2pm", forecast: 380, actual: 310 },
  { label: "3pm", forecast: 220, actual: 180 },
  { label: "4pm", forecast: 280, actual: 210 },
  { label: "5pm", forecast: 640, actual: 580 },
  { label: "6pm", forecast: 1180, actual: 1080 },
  { label: "7pm", forecast: 1420, actual: 1290 },
  { label: "8pm", forecast: 1150, actual: 1100 },
  { label: "9pm", forecast: 560, actual: 540 },
];

/** The sample night by clock hour (11am-9pm above), extended so other hours of service still have a shape. */
const BASE_CLOCK: Record<number, { forecast: number; actual: number }> = {
  6: { forecast: 40, actual: 36 }, 7: { forecast: 70, actual: 64 }, 8: { forecast: 120, actual: 110 }, 9: { forecast: 180, actual: 165 }, 10: { forecast: 260, actual: 240 },
  ...Object.fromEntries(BASE_HOURS.map((h, i) => [11 + i, { forecast: h.forecast, actual: h.actual }])),
  22: { forecast: 330, actual: 310 }, 23: { forecast: 190, actual: 180 }, 24: { forecast: 100, actual: 92 }, 25: { forecast: 55, actual: 50 }, 26: { forecast: 30, actual: 27 }, 27: { forecast: 20, actual: 18 }, 28: { forecast: 15, actual: 13 }, 29: { forecast: 10, actual: 9 },
};
const hourLabelOf = (clockHour: number) => clockOf((clockHour % 24) * 60);

const finite99 = (n: number) => (Number.isFinite(n) ? n : 99);
const localDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const BASE_TOTAL = BASE_HOURS.reduce((t, h) => t + h.forecast, 0);

/** What the sales forecast asks the demo to use: a multiplier on the sample night and the hourly shape (11 shares). */
export type ForecastDrive = {
  ratio: number;
  shares: number[];
  /** Forecast sales by clock hour (any hours, not just 11am-9pm). Wins over `shares` when present. */
  byClock?: Record<number, number>;
  /** The date the forecast is for (sets which day's hours of service the night runs). */
  date?: string;
  note: string;
  /** When set, the night's total sales are this many dollars (ratio is ignored): used when a schedule sets the night. */
  absoluteTotal?: number;
};

/** An uploaded or sample schedule's staff for one night, plus the forecast sales for that night. */
export type StaffDrive = { staff: Staff[]; key: string; note: string; /** The schedule's date. */ date?: string };

/**
 * The night, one row per clock hour from opening to close (hours of service). Hours between split
 * services are kept (no sales) so the clock runs straight through. Sales follow the forecast when one
 * drives the night, else the sample night's shape.
 */
function buildNight(drive: ForecastDrive | null | undefined, svc: DayService): Hour[] {
  const span = serviceSpan(svc) ?? { open: 11, close: 22 };
  const clocks = Array.from({ length: Math.max(1, span.close - span.open) }, (_, i) => span.open + i);
  const base = (h: number) => BASE_CLOCK[h] ?? { forecast: 12, actual: 11 };
  let fc: (h: number) => number = (h) => base(h).forecast;
  if (drive?.byClock && Object.values(drive.byClock).some((v) => v > 0)) {
    const by = drive.byClock;
    const inNight = clocks.reduce((a, h) => a + (by[h % 24] ?? 0) * openFraction(svc, h), 0);
    const k = drive.absoluteTotal && inNight > 0 ? drive.absoluteTotal / inNight : 1;
    fc = (h) => (by[h % 24] ?? 0) * k;
  } else if (drive) {
    const total = drive.shares.reduce((a, b) => a + b, 0) || 1;
    const nightTotal = drive.absoluteTotal ?? BASE_TOTAL * drive.ratio;
    fc = (h) => (h >= 11 && h <= 21 ? (nightTotal * drive.shares[h - 11]) / total : base(h).forecast * drive.ratio);
  }
  return clocks.map((h) => {
    const forecast = Math.round(fc(h) * openFraction(svc, h));
    const b = base(h);
    return { label: hourLabelOf(h), forecast, actual: Math.round((b.actual / b.forecast) * forecast) };
  });
}

/** Sample hours worked per earlier day this week (Mon-first), so weekly overtime shows up late in the week. */
const SAMPLE_DAILY: Record<string, number> = { mgr: 9, host: 7, s1: 6, s2: 5, s3: 6, s4: 5, lc1: 8.5, lc2: 8, lc3: 5, dw: 8, s5: 6, lc4: 8 };

const DEFAULT_STAFF: Staff[] = [
  { id: "mgr", role: "Manager", wage: 42, start: 0, end: 11 },
  { id: "host", role: "Host", wage: 25, start: 0, end: 11 },
  { id: "s1", role: "Server 1", wage: 22, start: 0, end: 6 },
  { id: "s2", role: "Server 2", wage: 22, start: 0, end: 5 },
  { id: "s3", role: "Server 3", wage: 22, start: 5, end: 11 },
  { id: "s4", role: "Server 4", wage: 22, start: 6, end: 11 },
  { id: "lc1", role: "Line Cook 1", wage: 34, start: 0, end: 9 },
  { id: "lc2", role: "Line Cook 2", wage: 34, start: 3, end: 11 },
  { id: "lc3", role: "Line Cook 3", wage: 34, start: 6, end: 11 },
  { id: "dw", role: "Dishwasher", wage: 25, start: 0, end: 11 },
  { id: "s5", role: "Server 5", wage: 22, start: 11, end: 11, onCall: true },
  { id: "lc4", role: "Line Cook 4", wage: 34, start: 11, end: 11, onCall: true },
];

const SCALES: Record<Scenario, number> = { normal: 1, slow: 0.75, rush: 1.3 };
const FOH = new Set(["host", "s1", "s2", "s3", "s4", "s5"]);
const ROLE_GROUPS: { id: RoleGroupId; label: string }[] = [
  { id: "foh", label: "Front of house" },
  { id: "boh", label: "Back of house" },
  { id: "mgmt", label: "Management" },
];

const money = (n: number) => {
  const sign = n < 0 ? "-" : "";
  return sign + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const signedMoney = (n: number) => (n > 0 ? "+" : "") + money(n);
const pct = (n: number) => (n * 100).toFixed(1) + "%";
const signedPct = (n: number) => (n > 0 ? "+" : n < 0 ? "-" : "") + (Math.abs(n) * 100).toFixed(1) + "%";
const hoursLabel = (n: number) => {
  const rounded = Math.round(n * 10) / 10;
  const abs = Math.abs(rounded);
  const num = Number.isInteger(abs) ? abs.toLocaleString("en-US") : abs.toFixed(1);
  return (rounded < 0 ? "-" : "") + num + (abs === 1 ? " hr" : " hrs");
};
const signedHours = (n: number) => (n > 0 ? "+" : "") + hoursLabel(n);
/** A round axis maximum at or above `value` (and at least `min`), in steps of 1, 2, 2.5 or 5 times a power of ten. */
const niceCeiling = (value: number, min: number) => {
  if (value <= min) return min;
  const mag = 10 ** Math.floor(Math.log10(value));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * mag >= value) return m * mag;
  return 10 * mag;
};
const groupOf = (s: Staff): RoleGroupId => s.group ?? (s.id === "mgr" ? "mgmt" : FOH.has(s.id) ? "foh" : "boh");
const emptyGroups = (): Record<RoleGroupId, GroupTotals> => ({
  foh: { toDate: 0, schedToDate: 0, eod: 0, schedEod: 0 },
  boh: { toDate: 0, schedToDate: 0, eod: 0, schedEod: 0 },
  mgmt: { toDate: 0, schedToDate: 0, eod: 0, schedEod: 0 },
});

/* ---------- styling ---------- */
export const card = "rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-5 dark:border-zinc-800 dark:bg-zinc-900";
export const btn =
  "inline-flex items-center justify-center rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 transition hover:bg-zinc-50 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700";
export const btnSm = "inline-flex items-center justify-center rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-800 transition hover:bg-zinc-50 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-emerald-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700";
export const btnPrimary =
  "inline-flex items-center justify-center rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";
export const field =
  "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus-visible:outline-2 focus-visible:outline-emerald-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100";
export const toneBadge: Record<Tone, string> = {
  success: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  warning: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  danger: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
};
export const toneText: Record<Tone, string> = {
  success: "text-emerald-600 dark:text-emerald-400",
  warning: "text-amber-600 dark:text-amber-400",
  danger: "text-red-600 dark:text-red-400",
};

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800">
      {options.map((o) => (
        <button
          key={o.value}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            value === o.value
              ? "bg-white text-emerald-700 shadow-sm dark:bg-zinc-950 dark:text-emerald-400"
              : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Metric({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: Tone }) {
  return (
    <div className={card}>
      <div className="text-sm text-zinc-500 dark:text-zinc-400">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums sm:text-3xl ${tone ? toneText[tone] : ""}`}>{value}</div>
      {detail && <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{detail}</div>}
    </div>
  );
}

export function DataTable({ columns, align, rows, minWidth }: { columns: string[]; align?: ("start" | "end")[]; rows: Cell[][]; minWidth: string }) {
  const a = (i: number) => (align?.[i] === "end" || (!align && i > 0) ? "text-right" : "text-left");
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full text-sm" style={{ minWidth }}>
        <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          <tr>
            {columns.map((c, i) => (
              <th key={c} className={`py-2 pr-3 font-medium ${a(i)}`}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((c, ci) => {
                const isTone = typeof c === "object" && c !== null && "text" in (c as object) && !("props" in (c as object));
                return (
                  <td key={ci} className={`py-2 pr-3 tabular-nums ${a(ci)} ${ci === 0 ? "font-medium" : ""}`}>
                    {isTone ? (
                      <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${(c as { tone?: Tone }).tone ? toneBadge[(c as { tone: Tone }).tone] : ""}`}>
                        {(c as { text: string }).text}
                      </span>
                    ) : (
                      (c as ReactNode)
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <svg width="18" height="8" aria-hidden>
            <line x1="0" y1="4" x2="18" y2="4" stroke={i.color} strokeWidth="3" strokeDasharray={i.dashed ? "4 3" : undefined} />
          </svg>
          {i.label}
        </li>
      ))}
    </ul>
  );
}

const W = 600;
const H = 260;
const PAD = { l: 52, r: 12, t: 16, b: 28 };
const innerW = W - PAD.l - PAD.r;
const innerH = H - PAD.t - PAD.b;

function Axes({ ceiling, format, labels, xAt }: { ceiling: number; format: (v: number) => string; labels: string[]; xAt: (i: number) => number }) {
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <g className="text-zinc-500 dark:text-zinc-400" fontSize="11">
      {ticks.map((t) => {
        const y = PAD.t + innerH * (1 - t);
        return (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} stroke="currentColor" strokeOpacity="0.18" />
            <text x={PAD.l - 6} y={y + 4} textAnchor="end" fill="currentColor">
              {format(ceiling * t).replace(/\.00$/, "")}
            </text>
          </g>
        );
      })}
      {labels.map((l, i) =>
        l ? (
          <text key={i} x={xAt(i)} y={H - 8} textAnchor="middle" fill="currentColor">
            {l}
          </text>
        ) : null,
      )}
    </g>
  );
}

function path(values: number[], xAt: (i: number) => number, yAt: (v: number) => number) {
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (Number.isNaN(v)) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)} `;
    pen = true;
  });
  return d;
}

function LineChartSvg({
  forecast,
  labels,
  actual,
  reforecast,
  ceiling,
  format,
  nowIndex,
  nowLabel,
  tipLabels,
}: {
  tipLabels: string[];
  forecast: number[];
  labels: string[];
  actual: number[];
  reforecast: number[];
  ceiling: number;
  format: (v: number) => string;
  nowIndex: number;
  nowLabel: string;
}) {
  const xAt = (i: number) => PAD.l + (innerW * i) / (forecast.length - 1);
  const yAt = (v: number) => PAD.t + innerH * (1 - Math.min(v, ceiling) / ceiling);
  const nx = xAt(nowIndex);
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full" role="img" aria-label="Sales versus forecast chart">
        <Axes ceiling={ceiling} format={format} labels={labels} xAt={xAt} />
        <line x1={nx} x2={nx} y1={PAD.t} y2={PAD.t + innerH} className="stroke-zinc-400 dark:stroke-zinc-500" strokeDasharray="2 3" />
        <text x={Math.min(nx + 4, W - 70)} y={PAD.t + 10} fontSize="11" className="fill-zinc-600 dark:fill-zinc-300" fontWeight="600">
          {nowLabel}
        </text>
        <path d={path(forecast, xAt, yAt)} fill="none" className="stroke-zinc-400 dark:stroke-zinc-500" strokeWidth="2" />
        <path d={path(reforecast, xAt, yAt)} fill="none" stroke="#f59e0b" strokeWidth="2.5" strokeDasharray="6 4" />
        <path d={path(actual, xAt, yAt)} fill="none" stroke="#059669" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        {actual.map((v, i) =>
          Number.isNaN(v) ? null : (
            <circle key={i} cx={xAt(i)} cy={yAt(v)} r="3.5" fill="#059669">
              <title>{`${tipLabels[i]} actual: ${format(v)}`}</title>
            </circle>
          ),
        )}
        {forecast.map((v, i) => (
          <circle key={`f${i}`} cx={xAt(i)} cy={yAt(v)} r="6" fill="transparent">
            <title>{`${tipLabels[i]} forecast: ${format(v)}`}</title>
          </circle>
        ))}
      </svg>
      <Legend
        items={[
          { label: "Forecast", color: "#a1a1aa" },
          { label: "Actual", color: "#059669" },
          { label: "Re-forecast", color: "#f59e0b", dashed: true },
        ]}
      />
    </>
  );
}

function ColumnChartSvg({
  labels,
  sched,
  actual,
  ceiling,
  format,
}: {
  labels: string[];
  sched: number[];
  actual: number[];
  ceiling: number;
  format: (v: number) => string;
}) {
  const slot = innerW / labels.length;
  const bw = Math.min(14, slot * 0.36);
  const cx = (i: number) => PAD.l + slot * (i + 0.5);
  const yAt = (v: number) => PAD.t + innerH * (1 - Math.min(v, ceiling) / ceiling);
  const bar = (x: number, v: number, cls: string, tip: string) => (
    <rect x={x} y={yAt(v)} width={bw} height={PAD.t + innerH - yAt(v)} rx="2" className={cls}>
      <title>{tip}</title>
    </rect>
  );
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full" role="img" aria-label="Labor by hour chart">
        <Axes ceiling={ceiling} format={format} labels={labels} xAt={cx} />
        {labels.map((l, i) => (
          <g key={l}>
            {bar(cx(i) - bw - 1, sched[i], "fill-zinc-300 dark:fill-zinc-600", `${l} scheduled: ${format(sched[i])}`)}
            {bar(cx(i) + 1, actual[i], "fill-emerald-600", `${l} actual: ${format(actual[i])}`)}
          </g>
        ))}
      </svg>
      <Legend
        items={[
          { label: "Scheduled", color: "#a1a1aa" },
          { label: "Actual", color: "#059669" },
        ]}
      />
    </>
  );
}

export default function LaborDemo({ drive, staffDrive, location }: { drive?: ForecastDrive | null; staffDrive?: StaffDrive | null; location?: LocationSettings | null }) {
  // Tonight follows the hours of service for its weekday; if that day is closed, the next open day runs.
  const policy: OtPolicy = useMemo(() => ({ state: location?.state ?? "", minWage: location?.minWage ?? null }), [location?.state, location?.minWage]);
  const hoursSetting = location?.hours ?? DEFAULT_HOURS;
  const askedDate = staffDrive?.date ?? drive?.date ?? localDate();
  const night = useMemo(() => {
    for (let i = 0; i < 7; i++) {
      const date = addDays(askedDate, i);
      const svc = serviceOn(hoursSetting, date);
      if (!isClosedDay(svc)) return { date, svc, moved: i > 0 };
    }
    return { date: askedDate, svc: DEFAULT_HOURS[0], moved: false };
  }, [askedDate, hoursSetting]);
  const span = serviceSpan(night.svc) ?? { open: 11, close: 22 };
  const HOURS = useMemo(() => buildNight(drive, night.svc), [drive, night.svc]);
  const CLOSE = HOURS.length;
  const closeLabel = hourLabelOf(span.close);
  const hourName = (i: number) => (i >= CLOSE ? closeLabel : HOURS[i].label);
  const shiftLabel = (s: Staff) => (s.onCall ? "On call" : hourName(s.start) + "\u2013" + hourName(s.end));
  // Start the clock at 6pm when the night is open then (after lunch is in the books), else 60% through.
  const START_NOW = span.open <= 18 && span.close > 18 ? 18 - span.open : Math.floor(CLOSE * 0.6);
  const nightWd = (new Date(`${night.date}T12:00:00`).getDay() + 6) % 7; // Monday = 0
  const STAFF = useMemo(() => {
    if (staffDrive?.staff) return staffDrive.staff;
    // The sample crew stretches or shrinks to tonight's hours (it was written for 11am-10pm, 11 hours).
    const n = CLOSE;
    const map = (x: number) => Math.max(0, Math.min(n, Math.round((x * n) / 11)));
    return DEFAULT_STAFF.map((st) => ({ ...st, start: map(st.start), end: map(st.end), weekHours: Math.min(38, (SAMPLE_DAILY[st.id] ?? 6) * Math.min(5, nightWd)) }));
  }, [staffDrive, CLOSE, nightWd]);
  const [weekHrs, setWeekHrs] = useState<AdjMap>({});
  const weekHoursOf = (s: Staff) => (weekHrs[s.id] !== undefined ? weekHrs[s.id] : (s.weekHours ?? 0));
  /** Where time-and-a-half (and double time) start for this person tonight, in hours into their night. */
  const marks = (s: Staff) => otStartsAt(policy, s.wage, { weekRegularBefore: weekHoursOf(s) });
  const rule = stateRule(policy.state);
  const [nowRaw, setNow] = useState(START_NOW);
  const now = Math.min(nowRaw, CLOSE);
  const [scenario, setScenario] = useState<Scenario>("normal");
  const [target, setTarget] = useState("30");
  const [chartView, setChartView] = useState<ChartView>("hourly");
  const [laborUnit, setLaborUnit] = useState<LaborUnit>("dollars");
  const [starts, setStarts] = useState<AdjMap>({});
  const [ends, setEnds] = useState<AdjMap>({});
  // What the manager did and what the alerts said, for the shift summary.
  const [actions, setActions] = useState<SnapshotAction[]>([]);
  const [flags, setFlags] = useState<SnapshotFlag[]>([]);

  const targetPct = Number(target) / 100;
  const scale = SCALES[scenario];
  const byDollars = laborUnit === "dollars";

  const startOf = (s: Staff) => (starts[s.id] !== undefined ? starts[s.id] : s.start);
  const endOf = (s: Staff) => (ends[s.id] !== undefined ? ends[s.id] : s.end);
  const works = (s: Staff, h: number) => h >= startOf(s) && h < endOf(s);
  const scheduled = (s: Staff, h: number) => h >= s.start && h < s.end;

  const hoursBefore = (s: Staff, h: number, kind: "actual" | "sched") => {
    let n = 0;
    for (let i = 0; i < h; i++) {
      if (kind === "sched" ? scheduled(s, i) : works(s, i)) n += 1;
    }
    return n;
  };
  const wageAt = (s: Staff, h: number, kind: "actual" | "sched") => s.wage * multiplierAt(hoursBefore(s, h, kind), marks(s));

  const laborAt = (h: number, kind: "actual" | "sched") =>
    STAFF.reduce((sum, s) => {
      const on = kind === "sched" ? scheduled(s, h) : works(s, h);
      return on ? sum + wageAt(s, h, kind) : sum;
    }, 0);

  const staffHoursAt = (h: number, kind: "actual" | "sched") =>
    STAFF.reduce((sum, s) => {
      const on = kind === "sched" ? scheduled(s, h) : works(s, h);
      return on ? sum + 1 : sum;
    }, 0);

  const actualSales = (h: number) => Math.round(HOURS[h].actual * scale);

  let salesToDate = 0;
  let forecastToDate = 0;
  let laborToDate = 0;
  let schedLaborToDate = 0;
  let hoursToDate = 0;
  let schedHoursToDate = 0;
  for (let h = 0; h < now; h++) {
    salesToDate += actualSales(h);
    forecastToDate += HOURS[h].forecast;
    laborToDate += laborAt(h, "actual");
    schedLaborToDate += laborAt(h, "sched");
    hoursToDate += staffHoursAt(h, "actual");
    schedHoursToDate += staffHoursAt(h, "sched");
  }

  let remainForecast = 0;
  let remainLabor = 0;
  let remainHours = 0;
  let remainSchedHours = 0;
  let remainSchedLabor = 0;
  for (let h = now; h < CLOSE; h++) {
    remainForecast += HOURS[h].forecast;
    remainLabor += laborAt(h, "actual");
    remainHours += staffHoursAt(h, "actual");
    remainSchedHours += staffHoursAt(h, "sched");
    remainSchedLabor += laborAt(h, "sched");
  }

  const varianceAmt = salesToDate - forecastToDate;
  const varianceRatio = forecastToDate > 0 ? salesToDate / forecastToDate : 1;
  const variancePct = forecastToDate > 0 ? varianceAmt / forecastToDate : 0;
  const projectedRemainSales = remainForecast * varianceRatio;
  const projectedEodSales = salesToDate + projectedRemainSales;
  const projectedEodLabor = laborToDate + remainLabor;
  const scheduledEodLabor = schedLaborToDate + remainSchedLabor;
  void scheduledEodLabor;
  const projectedEodHours = hoursToDate + remainHours;
  const scheduledEodHours = schedHoursToDate + remainSchedHours;
  const hoursVarianceEod = projectedEodHours - scheduledEodHours;
  const actualLc = salesToDate > 0 ? laborToDate / salesToDate : 0;
  const schedLcToDate = forecastToDate > 0 ? schedLaborToDate / forecastToDate : 0;
  const projectedLc = projectedEodSales > 0 ? projectedEodLabor / projectedEodSales : 0;
  const splh = hoursToDate > 0 ? salesToDate / hoursToDate : 0;
  const schedSplh = schedHoursToDate > 0 ? forecastToDate / schedHoursToDate : 0;

  const projectedSalesAt = (h: number) => Math.round(HOURS[h].forecast * varianceRatio);

  const forecastSeries = HOURS.map((h, i) =>
    chartView === "hourly" ? h.forecast : HOURS.slice(0, i + 1).reduce((s, x) => s + x.forecast, 0),
  );
  const axisLabels = HOURS.map((h, i) => (i % 2 === 0 ? h.label : ""));

  const actualLine: number[] = HOURS.map((_, i) => {
    if (i >= now) return NaN;
    if (chartView === "hourly") return actualSales(i);
    let cum = 0;
    for (let j = 0; j <= i; j++) cum += actualSales(j);
    return cum;
  });

  const reforecastLine: number[] = HOURS.map((_, i) => {
    if (i < now - 1) return NaN;
    if (i === now - 1) return actualLine[i];
    if (chartView === "hourly") return projectedSalesAt(i);
    let cum = salesToDate;
    for (let j = now; j <= i; j++) cum += projectedSalesAt(j);
    return cum;
  });

  const salesCeiling = niceCeiling(
    chartView === "hourly" ? Math.max(...HOURS.map((h) => h.forecast), ...HOURS.map((_, i) => actualSales(i))) * 1.02 : HOURS.reduce((t, h, i) => t + Math.max(h.forecast, actualSales(i)), 0) * 1.02,
    chartView === "hourly" ? 2000 : 12000,
  );
  const laborValuesSched = HOURS.map((_, i) => (byDollars ? laborAt(i, "sched") : staffHoursAt(i, "sched")));
  const laborValuesActual = HOURS.map((_, i) => (byDollars ? laborAt(i, "actual") : staffHoursAt(i, "actual")));
  const laborCeiling = niceCeiling(Math.max(...laborValuesSched, ...laborValuesActual) * 1.1, byDollars ? 400 : 12);

  const dollarGroups = emptyGroups();
  const hourGroups = emptyGroups();
  for (let h = 0; h < CLOSE; h++) {
    STAFF.forEach((s) => {
      const g = groupOf(s);
      const amtA = works(s, h) ? wageAt(s, h, "actual") : 0;
      const amtS = scheduled(s, h) ? wageAt(s, h, "sched") : 0;
      const hrA = works(s, h) ? 1 : 0;
      const hrS = scheduled(s, h) ? 1 : 0;
      if (h < now) {
        dollarGroups[g].toDate += amtA;
        dollarGroups[g].schedToDate += amtS;
        hourGroups[g].toDate += hrA;
        hourGroups[g].schedToDate += hrS;
      }
      dollarGroups[g].eod += amtA;
      dollarGroups[g].schedEod += amtS;
      hourGroups[g].eod += hrA;
      hourGroups[g].schedEod += hrS;
    });
  }
  const roleGroups = byDollars ? dollarGroups : hourGroups;
  const unitFmt = (n: number) => (byDollars ? money(n) : hoursLabel(n));
  const signedUnit = (n: number) => (byDollars ? signedMoney(n) : signedHours(n));
  const savePhrase = (hrs: number, dollars: number) => hoursLabel(hrs) + " / " + money(dollars);

  const sendHome = (id: string) => {
    setEnds((p) => ({ ...p, [id]: now }));
    setActions((a) => [...a, { hour: now, kind: "send-home", shiftId: id }]);
  };
  const callIn = (id: string) => {
    setStarts((p) => ({ ...p, [id]: now }));
    setEnds((p) => ({ ...p, [id]: CLOSE }));
    setActions((a) => [...a, { hour: now, kind: "call-in", shiftId: id }]);
  };
  const changeScenario = (v: Scenario) => {
    setScenario(v);
    setFlags([]); // a new scenario rewrites the night's actuals, so earlier alerts no longer apply
  };
  const resetAll = () => {
    setNow(START_NOW);
    setWeekHrs({});
    setScenario("normal");
    setStarts({});
    setEnds({});
    setActions([]);
    setFlags([]);
    setTarget("30");
    setChartView("hourly");
  };

  const remainingCost = (s: Staff) => {
    let sum = 0;
    for (let h = now; h < endOf(s); h++) {
      if (works(s, h)) sum += wageAt(s, h, "actual");
    }
    return sum;
  };
  const remainingHoursOf = (s: Staff) => {
    let n = 0;
    for (let h = now; h < endOf(s); h++) {
      if (works(s, h)) n += 1;
    }
    return n;
  };

  const alerts: Alert[] = [];

  if (now > 0 && variancePct <= -0.08) {
    let best: { role: string; savings: number; hours: number; newPct: number; rank: number } | undefined;
    const sendRank = (m: Staff) => (/host/i.test(m.role) ? 1 : groupOf(m) === "foh" ? 0 : 2);
    STAFF.forEach((s) => {
      if (groupOf(s) === "mgmt" || endOf(s) <= now) return;
      const savings = remainingCost(s);
      const hours = remainingHoursOf(s);
      if (savings <= 0 && hours <= 0) return;
      const newPct = projectedEodSales > 0 ? (projectedEodLabor - savings) / projectedEodSales : 0;
      const rank = sendRank(s);
      if (!best || rank < best.rank || (rank === best.rank && Math.abs(newPct - targetPct) < Math.abs(best.newPct - targetPct))) {
        best = { role: s.role, savings, hours, newPct, rank };
      }
    });
    const drop = signedPct(variancePct);
    if (best) {
      alerts.push({
        title: "Sales " + pct(Math.abs(variancePct)) + " under forecast",
        detail: "Sending home " + best.role + " at " + hourName(now) + " saves " + savePhrase(best.hours, best.savings) + " and brings projected labor to " + pct(best.newPct) + ".",
        meta: drop,
        tone: variancePct <= -0.2 ? "danger" : "warning",
      });
    } else {
      alerts.push({
        title: "Sales " + pct(Math.abs(variancePct)) + " under forecast",
        detail: "Projected end-of-day labor is " + pct(projectedLc) + " against a " + target + "% target. No one is left to send home from this hour.",
        meta: drop,
        tone: variancePct <= -0.2 ? "danger" : "warning",
      });
    }
  }

  if (now > 0 && variancePct >= 0.1) {
    const candidate = STAFF.find((s) => s.onCall && endOf(s) <= now);
    if (candidate) {
      let cost = 0;
      let hrs = 0;
      for (let h = now; h < CLOSE; h++) {
        const before = h - now;
        cost += candidate.wage * multiplierAt(before, marks(candidate));
        hrs += 1;
      }
      const newPct = projectedEodSales > 0 ? (projectedEodLabor + cost) / projectedEodSales : 0;
      alerts.push({
        title: "Under-staffed for rush",
        detail: "Sales are running " + signedPct(variancePct) + " vs forecast. Calling in " + candidate.role + " from " + hourName(now) + " to close costs " + savePhrase(hrs, cost) + " and brings projected labor to " + pct(newPct) + ".",
        meta: signedPct(variancePct),
        tone: "warning",
      });
    } else {
      alerts.push({
        title: "Under-staffed for rush",
        detail: "Sales are running " + signedPct(variancePct) + " vs forecast. " + (staffDrive ? "No one is marked on call in this schedule, so there is no one to call in. " : "On-call staff are already on the floor. ") + "Projected labor is " + pct(projectedLc) + ".",
        meta: signedPct(variancePct),
        tone: "warning",
      });
    }
  }

  let bestOt: { alert: Alert; cost: number } | undefined;
  STAFF.forEach((s) => {
    if (endOf(s) <= now) return;
    const done = hoursBefore(s, now, "actual");
    let otHours = 0;
    let otCost = 0;
    let firstOt = -1;
    for (let h = startOf(s); h < endOf(s); h++) {
      if (!works(s, h)) continue;
      const mult = multiplierAt(hoursBefore(s, h, "actual"), marks(s));
      if (mult > 1) {
        if (firstOt < 0) firstOt = h;
        if (h >= now) {
          otHours += 1;
          otCost += s.wage * (mult - 1);
        }
      }
    }
    if (otHours <= 0 || firstOt < 0) return;
    const approaching = firstOt >= now;
    const alert: Alert = {
      title: approaching ? s.role + " approaches overtime" : s.role + " is in overtime",
      detail: approaching
        ? s.role + " hits overtime at " + hourName(firstOt) + (marks(s).reason === "weekly" ? " (" + hoursLabel(weekHoursOf(s)) + " already this week)" : "") + ". Sending them home then avoids " + savePhrase(otHours, otCost) + " of overtime premium."
        : String(done) + " hours already worked, with " + savePhrase(otHours, otCost) + " of overtime left through close if they stay.",
      meta: approaching ? "At " + hourName(firstOt) : savePhrase(otHours, otCost),
      tone: "warning",
    };
    if (!bestOt || otCost > bestOt.cost) bestOt = { alert, cost: otCost };
  });
  if (bestOt) alerts.push((bestOt as { alert: Alert }).alert);

  if (alerts.length === 0) {
    const over = projectedLc > targetPct;
    alerts.push({
      title: over ? "Projected labor is over target" : "Labor is tracking on target",
      detail: "Projected end-of-day labor is " + pct(projectedLc) + " against a " + target + "% target, on " + money(projectedEodSales) + " of re-forecasted sales and " + hoursLabel(projectedEodHours) + " of labor (" + hoursLabel(scheduledEodHours) + " scheduled).",
      meta: byDollars ? pct(projectedLc) : hoursLabel(projectedEodHours),
      tone: over ? "warning" : "success",
    });
  }

  // Log what the alerts flagged at each hour the manager looked at (deduped), for the shift summary.
  const flagKey = alerts.filter((a) => a.tone !== "success").map((a) => a.title).join("|");
  useEffect(() => {
    if (now <= 0 || now > CLOSE) return;
    const fresh = alerts.filter((a) => a.tone !== "success").map((a) => ({ hour: now, title: a.title, detail: a.detail, tone: a.tone }));
    if (!fresh.length) return;
    setFlags((prev) => {
      const add = fresh.filter((f) => !prev.some((p) => p.hour === f.hour && p.title === f.title));
      return add.length ? [...prev, ...add] : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, scenario, flagKey]);

  const SCENARIO_LABEL: Record<Scenario, string> = { normal: "Normal night", slow: "Slow night (-25%)", rush: "Rush (+30%)" };
  const openSummary = () => {
    const d = new Date(`${night.date}T12:00:00`);
    const date = night.date;
    const snap: ShiftSnapshot = {
      v: 1,
      kind: "restaurant",
      restaurant: "Sample Bistro",
      date,
      dayLabel: d.toLocaleDateString("en-US", { weekday: "long" }),
      now,
      hours: HOURS.map((h, i) => ({ label: h.label, forecastSales: h.forecast, actualSales: i < now ? actualSales(i) : null })),
      closeLabel,
      otRule: ruleNote(policy),
      departments: ROLE_GROUPS.map((g) => ({ id: g.id, label: g.label })),
      shifts: STAFF.map((st) => ({
        id: st.id,
        name: st.role,
        role: st.role.replace(/\s*\d+$/, ""),
        dept: groupOf(st),
        wage: st.wage,
        start: st.start,
        end: st.end,
        otAt: finite99(marks(st).otAt),
        dtAt: finite99(marks(st).dtAt),
        ...(st.onCall ? { onCall: true } : {}),
        ...(groupOf(st) === "mgmt" ? { mgmt: true } : {}),
      })),
      actions,
      flags,
      targetPct,
      scenario: SCENARIO_LABEL[scenario],
    };
    // Week and month to date: other days are sample history built from tonight's forecast and schedule,
    // scaled by a typical weekday pattern (Mon..Sun), with a small sample actual-vs-forecast swing.
    const DOW = [0.7, 0.75, 0.8, 0.9, 1.2, 1.3, 1.05];
    const todayWd = (d.getDay() + 6) % 7;
    const nightForecast = HOURS.reduce((a, h) => a + h.forecast, 0);
    const working = STAFF.filter((st) => !st.onCall);
    const costOf = (st: Staff) => shiftCost({ ...st, otAt: finite99(marks(st).otAt), dtAt: finite99(marks(st).dtAt) });
    const mgrCost = working.filter((st) => groupOf(st) === "mgmt").reduce((a, st) => a + costOf(st), 0);
    const hourlyCost = working.filter((st) => groupOf(st) !== "mgmt").reduce((a, st) => a + costOf(st), 0);
    snap.periods = buildPeriods(date, (iso, wd) => {
      const k = DOW[wd] / DOW[todayWd];
      const swing = 0.9 + ((Number(iso.slice(8, 10)) * 37) % 17) / 100;
      const hourly = hourlyCost * (0.6 + 0.4 * k);
      const training = wd === 1 ? 6 * 18 : 0; // a trainee server shadows on Tuesdays
      return {
        forecastSales: nightForecast * k,
        actualSales: nightForecast * k * swing,
        labor: { hourly: hourly * (1 + (swing - 1) * 0.3), manager: mgrCost, training },
        schedLabor: { hourly, manager: mgrCost, training },
      };
    });
    snap.laborBudget = { mode: "pct", pct: targetPct };
    window.open(summaryUrl(window.location.href, snap), "_blank", "noopener");
  };

  // The alert the full product would push right now. Only offered when a non-default scenario
  // pushes projected labor over target during service (the card fires it once per scenario).
  const autoAlert: DemoAlert | null =
    scenario !== "normal" && now > 0 && now < CLOSE && projectedLc > targetPct
      ? {
          title: "Labor projected at " + pct(projectedLc) + " vs " + target + "% target",
          body: alerts[0].detail,
          tag: "demo-" + scenario,
        }
      : null;

  const clockLabel = now >= CLOSE ? closeLabel + ", closed" : hourName(now);
  const salesDetail = now === 0 ? "Advance the clock to reveal actuals" : "vs " + money(forecastToDate) + " forecast (" + signedPct(variancePct) + ")";
  const lcTone: Tone | undefined = salesToDate > 0 ? (actualLc > targetPct ? "warning" : "success") : undefined;
  const projTone: Tone | undefined = projectedEodSales > 0 ? (projectedLc > targetPct ? "warning" : "success") : undefined;
  const hoursVarTone: Tone | undefined = hoursVarianceEod > 0 ? "warning" : hoursVarianceEod < 0 ? "success" : undefined;
  const salesTone: Tone | undefined = now === 0 ? undefined : variancePct < 0 ? "warning" : "success";

  const nowIndex = now === 0 ? 0 : now >= CLOSE ? CLOSE - 1 : now;
  const nowLabel = now === 0 ? "Open" : now >= CLOSE ? "Closed" : "Now " + hourName(now);

  const dollarMetrics = [
    { value: money(salesToDate), label: "Sales to date", detail: salesDetail, tone: salesTone },
    { value: money(laborToDate), label: "Labor to date", detail: "Scheduled " + money(schedLaborToDate) },
    { value: salesToDate > 0 ? pct(actualLc) : "\u2014", label: "Labor cost", detail: "Scheduled " + pct(schedLcToDate) + " \u00b7 Target " + target + "%", tone: lcTone },
    { value: hoursToDate > 0 ? money(splh) : "\u2014", label: "Sales per labor hour", detail: "Scheduled " + money(schedSplh) },
    { value: pct(projectedLc), label: "Projected labor cost", detail: money(projectedEodLabor) + " on " + money(projectedEodSales) + " re-forecast", tone: projTone },
  ];
  const hourMetrics = [
    { value: money(salesToDate), label: "Sales to date", detail: salesDetail, tone: salesTone },
    { value: hoursLabel(hoursToDate), label: "Hours to date", detail: "Scheduled " + hoursLabel(schedHoursToDate) },
    { value: hoursLabel(schedHoursToDate), label: "Scheduled hours", detail: "To date, through " + (now === 0 ? "open" : hourName(Math.max(0, now - 1))) },
    { value: signedHours(hoursVarianceEod), label: "Hours variance", detail: "Projected EOD vs " + hoursLabel(scheduledEodHours) + " scheduled", tone: hoursVarTone },
    { value: hoursLabel(projectedEodHours), label: "Projected hours", detail: hoursLabel(remainHours) + " remaining \u00b7 Scheduled EOD " + hoursLabel(scheduledEodHours), tone: hoursVarTone },
  ];

  const unitToggle = <Segmented<LaborUnit> label="Labor unit" options={[{ value: "dollars", label: "Labor $" }, { value: "hours", label: "Labor hours" }]} value={laborUnit} onChange={setLaborUnit} />;

  const roleBars = ROLE_GROUPS.map((g) => ({
    label: g.label,
    value: roleGroups[g.id].eod,
    display: unitFmt(roleGroups[g.id].eod),
    meta: "Scheduled " + unitFmt(roleGroups[g.id].schedEod),
  })).sort((a, b) => b.value - a.value);
  const roleMax = Math.max(1, ...roleBars.map((b) => b.value));
  const sum = (f: (t: GroupTotals) => number) => ROLE_GROUPS.reduce((s, g) => s + f(roleGroups[g.id]), 0);

  const toc = [
    ["Simulate the shift", "clock"],
    ["Alerts on your phone", "notifications"],
    ["Shift snapshot", "snapshot"],
    ["Sales versus forecast", "sales"],
    [byDollars ? "Labor cost by hour" : "Labor hours by hour", "labor"],
    ["Labor by role", "role"],
    ["Tonight's schedule", "schedule"],
    ["Hourly breakdown", "hourly"],
    ["Alerts", "alerts"],
    ["What the full product adds", "product"],
  ];

  const fieldLabel = "mb-1 block text-sm text-zinc-600 dark:text-zinc-400";
  const hint = "mt-1 text-sm text-zinc-600 dark:text-zinc-400";

  return (
    <div className="space-y-6 pb-20 sm:space-y-8">
      {staffDrive && (
        <div role="status" className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          <strong className="font-semibold">Staff and sales are coming from the schedule.</strong> {staffDrive.note}{" "}
          <a href="#schedule" className="font-medium underline">Change it</a>
        </div>
      )}
      {drive && !staffDrive && (
        <div role="status" className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          <strong className="font-semibold">Projected sales are coming from the sales forecast.</strong> {drive.note}{" "}
          <a href="#sales-forecast" className="font-medium underline">Change it</a>
        </div>
      )}
      <div role="status" className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
        <strong className="font-semibold">{night.moved ? `Closed ${WEEKDAY_LONG[new Date(`${askedDate}T12:00:00`).getDay()]}, so this runs ${WEEKDAY_LONG[new Date(`${night.date}T12:00:00`).getDay()]}` : `Tonight (${WEEKDAY_LONG[new Date(`${night.date}T12:00:00`).getDay()]})`}:</strong> {describeDay(night.svc)} from your{" "}
        <a href="#restaurant-settings" className="font-medium text-emerald-700 underline dark:text-emerald-400">hours of service</a>. Overtime: {rule.otAfter ? `${rule.name} daily and weekly rules` : `${policy.state ? rule.name + ", " : ""}weekly over 40`}.
      </div>
      <nav aria-label="On this page" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {toc.map(([l, id]) => (
          <a key={id} href={`#${id}`} className="text-emerald-700 hover:underline dark:text-emerald-400">
            {l}
          </a>
        ))}
      </nav>

      <section id="clock" className={`${card} scroll-mt-4`} aria-labelledby="clock-h">
        <h2 id="clock-h" className="text-lg font-semibold">Simulate the shift</h2>
        <p className={hint}>
          The clock starts at {hourName(START_NOW)} at Sample Bistro, part way through service, so you can make a mid-service staffing call. Advance the hour to reveal actual sales from the sample night. Wages are loaded rates, including payroll tax.
        </p>
        <div className="mt-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,12rem)_auto_auto_auto]">
          <label className="text-sm">
            <span className={fieldLabel}>Current time</span>
            <select className={field} value={String(now)} onChange={(e) => setNow(Number(e.target.value))}>
              {HOURS.map((h, i) => (
                <option key={h.label} value={i}>{h.label}</option>
              ))}
              <option value={String(CLOSE)}>{closeLabel} close</option>
            </select>
          </label>
          <button className={btnPrimary} disabled={now >= CLOSE} onClick={() => setNow((n) => Math.min(CLOSE, n + 1))}>Advance 1 hour</button>
          <button className={btn} disabled={now >= CLOSE} onClick={() => setNow(CLOSE)}>Jump to close</button>
          <button className={btn} onClick={resetAll}>Reset demo</button>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl bg-emerald-50 p-3 dark:bg-emerald-950/40">
          <button className={btnPrimary} onClick={openSummary}>Shift summary</button>
          <span className="text-sm text-emerald-900 dark:text-emerald-200">
            One page on labor vs schedule, sales vs forecast and how you reacted ({actions.length} {actions.length === 1 ? "action" : "actions"} so far). Opens in a new tab with a link you can share.
          </span>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_12rem] sm:items-end">
          <Segmented<Scenario>
            label="Sales scenario"
            options={[
              { value: "normal", label: "Normal night" },
              { value: "slow", label: "Slow night -25%" },
              { value: "rush", label: "Rush +30%" },
            ]}
            value={scenario}
            onChange={changeScenario}
          />
          <label className="text-sm">
            <span className={fieldLabel}>Target labor cost</span>
            <select className={field} value={target} onChange={(e) => setTarget(e.target.value)}>
              {["25", "28", "30", "32"].map((t) => (
                <option key={t} value={t}>{t}%</option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <NotificationCard autoAlert={autoAlert} autoKey={scenario} card={card} btn={btn} btnPrimary={btnPrimary} />

      <section id="snapshot" className="scroll-mt-4" aria-labelledby="snap-h">
        <h2 id="snap-h" className="text-lg font-semibold">Shift snapshot</h2>
        <p className={`${hint} mb-3`} aria-live="polite">
          It is {clockLabel} at Sample Bistro. Switch Labor $ and Labor hours to change the metrics, labor chart, role breakdown, hourly table, and alert wording. The end-of-day projection applies today&apos;s sales variance ratio to the remaining forecast hours, on the labor plan after any send-home or call-in actions.
        </p>
        {unitToggle}
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
          {(byDollars ? dollarMetrics : hourMetrics).map((m) => (
            <div key={m.label} className="last:col-span-2 lg:last:col-span-1">
              <Metric {...m} />
            </div>
          ))}
        </div>
      </section>

      <div className="grid gap-6 sm:gap-8 lg:grid-cols-2">
        <section id="sales" className={`${card} scroll-mt-4`} aria-labelledby="sales-h">
          <h2 id="sales-h" className="mb-3 text-lg font-semibold">Sales versus forecast</h2>
          <Segmented<ChartView> label="Chart view" options={[{ value: "hourly", label: "Hourly" }, { value: "cumulative", label: "Cumulative" }]} value={chartView} onChange={setChartView} />
          <LineChartSvg
            forecast={forecastSeries}
            labels={axisLabels}
            actual={actualLine}
            reforecast={reforecastLine}
            ceiling={salesCeiling}
            format={(v) => money(v)}
            nowIndex={nowIndex}
            nowLabel={nowLabel}
            tipLabels={HOURS.map((h) => h.label)}
          />
          <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
            The actual line stops at the last closed hour. The dashed re-forecast applies the to-date sales variance to remaining hours.
          </p>
        </section>

        <section id="labor" className={`${card} scroll-mt-4`} aria-labelledby="labor-h">
          <h2 id="labor-h" className="mb-3 text-lg font-semibold">{byDollars ? "Labor cost by hour" : "Labor hours by hour"}</h2>
          {unitToggle}
          <ColumnChartSvg
            labels={HOURS.map((h) => h.label)}
            sched={laborValuesSched}
            actual={laborValuesActual}
            ceiling={laborCeiling}
            format={(v) => (byDollars ? money(v) : hoursLabel(v))}
          />
          <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
            {byDollars
              ? "Actual labor follows send-home and call-in actions for the rest of the night. A step up in an hour with the same people is overtime (" + (rule.otAfter ? "daily and weekly rules" : "weekly 40") + ")."
              : "Actual hours follow send-home and call-in actions for the rest of the night. Overtime does not add hours; it only increases the dollar view."}
          </p>
        </section>
      </div>

      <section id="role" className={`${card} scroll-mt-4`} aria-labelledby="role-h">
        <h2 id="role-h" className="text-lg font-semibold">Labor by role</h2>
        <p className={hint}>
          End-of-day totals in the selected unit, including hours already worked and the plan from this hour forward. Front of house is the host and servers; back of house is the line cooks and dishwasher.
        </p>
        <div className="mt-2 grid items-start gap-6 lg:grid-cols-2">
          <DataTable
            minWidth="26rem"
            columns={["Group", "To date", "Projected EOD", "Scheduled", "Variance"]}
            align={["start", "end", "end", "end", "end"]}
            rows={[
              ...ROLE_GROUPS.map((g) => {
                const t = roleGroups[g.id];
                const v = t.eod - t.schedEod;
                return [
                  g.label,
                  unitFmt(t.toDate),
                  unitFmt(t.eod),
                  unitFmt(t.schedEod),
                  v === 0 ? signedUnit(0) : { text: signedUnit(v), tone: v > 0 ? ("warning" as const) : ("success" as const) },
                ];
              }),
              [
                <strong key="t">Total</strong>,
                unitFmt(sum((t) => t.toDate)),
                unitFmt(sum((t) => t.eod)),
                unitFmt(sum((t) => t.schedEod)),
                signedUnit(sum((t) => t.eod - t.schedEod)),
              ],
            ]}
          />
          <ul className="mt-3 space-y-3">
            {roleBars.map((b) => (
              <li key={b.label}>
                <div className="mb-1 flex justify-between gap-2 text-sm">
                  <span>{b.label}</span>
                  <span className="font-medium tabular-nums">{b.display}</span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                  <div className="h-full rounded-full bg-emerald-500 transition-all duration-300" style={{ width: `${(b.value / roleMax) * 100}%` }} />
                </div>
                <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{b.meta}</div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="schedule" className={`${card} scroll-mt-4`} aria-labelledby="sched-h">
        <h2 id="sched-h" className="text-lg font-semibold">Tonight&apos;s schedule</h2>
        <p className={hint}>
          Send someone home or call in on-call staff. Actual labor from this hour forward updates immediately, in both dollars and hours. Overtime: {ruleNote(policy)} &quot;This week&quot; is hours already worked earlier in the workweek; change it to see weekly overtime kick in.
        </p>
        <DataTable
          minWidth="38rem"
          columns={["Role", "Wage", "Shift", "This week", "Status", "Actions"]}
          align={["start", "end", "start", "end", "start", "start"]}
          rows={STAFF.map((s) => {
            const onNow = now < CLOSE && works(s, now);
            const canSend = now < CLOSE && endOf(s) > now;
            const coveringThroughClose = startOf(s) <= now && endOf(s) === CLOSE;
            const canCall = now < CLOSE && !coveringThroughClose;
            let status: Cell = "Shift ended";
            const wasSentHome = ends[s.id] !== undefined && ends[s.id] < (s.onCall ? CLOSE : s.end);
            if (now >= CLOSE) {
              status = wasSentHome ? { text: "Sent home", tone: "warning" as const } : startOf(s) < endOf(s) ? "Shift complete" : s.onCall ? "Not called" : "Did not work";
            } else if (onNow) {
              status = multiplierAt(hoursBefore(s, now, "actual"), marks(s)) > 1 ? { text: "On, overtime", tone: "warning" as const } : "On the floor";
            } else if (s.onCall && startOf(s) >= endOf(s)) {
              status = "On call";
            } else if (wasSentHome && endOf(s) <= now) {
              status = { text: "Sent home", tone: "warning" as const };
            } else if (endOf(s) <= now && startOf(s) < endOf(s)) {
              status = "Shift ended";
            } else if (startOf(s) > now) {
              status = s.onCall || starts[s.id] !== undefined ? "Called in" : "Starts later";
            } else if (s.onCall) {
              status = "On call";
            }
            const actions =
              canSend || canCall ? (
                <div className="flex gap-2">
                  {canSend ? <button className={btnSm} onClick={() => sendHome(s.id)}>Send home</button> : null}
                  {canCall ? <button className={btnSm} onClick={() => callIn(s.id)}>Call in</button> : null}
                </div>
              ) : (
                "\u2014"
              );
            const wk = (
              <input
                type="number"
                min="0"
                max="80"
                step="0.5"
                aria-label={`${s.role} hours already this week`}
                className="w-16 rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 text-right text-sm dark:border-zinc-700 dark:bg-zinc-950"
                value={weekHoursOf(s)}
                onChange={(e) => setWeekHrs((p) => ({ ...p, [s.id]: Math.max(0, Math.min(80, Number(e.target.value) || 0)) }))}
              />
            );
            return [s.role, money(s.wage) + "/hr", shiftLabel(s), wk, status, actions];
          })}
        />
      </section>

      <section id="hourly" className={`${card} scroll-mt-4`} aria-labelledby="hourly-h">
        <h2 id="hourly-h" className="text-lg font-semibold">Hourly breakdown</h2>
        {byDollars ? (
          <DataTable
            minWidth="36rem"
            columns={["Hour", "Forecast", "Actual", "Variance", "Labor", "Labor %", "SPLH"]}
            rows={HOURS.map((h, i) => {
              const closed = i < now;
              const labor = laborAt(i, "actual");
              const hours = staffHoursAt(i, "actual");
              const sales = actualSales(i);
              const varN = sales - h.forecast;
              const lc = sales > 0 ? labor / sales : 0;
              const splhH = hours > 0 ? sales / hours : 0;
              return [
                h.label,
                money(h.forecast),
                closed ? money(sales) : "\u2014",
                closed ? money(varN) : "\u2014",
                money(labor),
                closed ? { text: pct(lc), tone: lc > targetPct ? ("warning" as const) : ("success" as const) } : "\u2014",
                closed ? money(splhH) : "\u2014",
              ];
            })}
          />
        ) : (
          <DataTable
            minWidth="36rem"
            columns={["Hour", "Forecast", "Actual", "Sched. hrs", "Actual hrs", "Hrs var", "SPLH"]}
            rows={HOURS.map((h, i) => {
              const closed = i < now;
              const schedH = staffHoursAt(i, "sched");
              const actualH = staffHoursAt(i, "actual");
              const varH = actualH - schedH;
              const sales = actualSales(i);
              const splhH = actualH > 0 ? sales / actualH : 0;
              return [
                h.label,
                money(h.forecast),
                closed ? money(sales) : "\u2014",
                hoursLabel(schedH),
                hoursLabel(actualH),
                varH === 0 ? signedHours(0) : { text: signedHours(varH), tone: varH > 0 ? ("warning" as const) : ("success" as const) },
                closed ? money(splhH) : "\u2014",
              ];
            })}
          />
        )}
      </section>

      <section id="alerts" className={`${card} scroll-mt-4`} aria-labelledby="alerts-h">
        <h2 id="alerts-h" className="text-lg font-semibold">Alerts</h2>
        <ul className="mt-3 divide-y divide-zinc-100 dark:divide-zinc-800" aria-live="polite">
          {alerts.map((a) => (
            <li key={a.title + a.meta} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <div>
                <div className="font-medium">{a.title}</div>
                <div className="text-sm text-zinc-600 dark:text-zinc-400">{a.detail}</div>
              </div>
              <span className={`shrink-0 self-start rounded-full px-2.5 py-0.5 text-xs font-medium ${toneBadge[a.tone]}`}>{a.meta}</span>
            </li>
          ))}
        </ul>
      </section>

      <section id="product" className={`${card} scroll-mt-4`} aria-labelledby="more-h">
        <h2 id="more-h" className="text-lg font-semibold">What the full product adds</h2>
        <ol className="mt-4 grid gap-4 sm:grid-cols-2">
          {[
            ["POS live sales feed", "Square or Toast tickets stream in as they close, so the sales-versus-forecast view updates without anyone advancing a clock."],
            ["Time-clock integration", "Punches replace the scheduled start and end times, so actual labor reflects who is really on the floor, including late arrivals and early cuts."],
            ["Forecasting from history", "The hourly forecast is built from sales history, then adjusted for weather and local events instead of a static sample curve."],
            ["Schedule builder", "Build and publish the week's schedule against the forecast, with labor cost % and sales per labor hour visible before anyone is booked."],
            ["Overtime alerts by text", "Managers get a text when someone is approaching overtime or when a rush or slowdown suggests a call-in or a send-home."],
            ["Prime cost with Food Cost Tracker", "Food cost and labor cost combine into one prime-cost view, the number independent restaurant owners watch most closely."],
          ].map(([t, d], i) => (
            <li key={t} className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-sm font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">{i + 1}</span>
              <div>
                <div className="font-medium">{t}</div>
                <div className="text-sm text-zinc-600 dark:text-zinc-400">{d}</div>
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-5 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
          <strong>The idea:</strong> most independent restaurants find out labor ran over after the week closes. This shows it in time to send someone home.
        </p>
      </section>

      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-20 flex justify-center px-3">
        <div className="pointer-events-auto rounded-2xl border border-zinc-200 bg-white/95 p-1.5 shadow-lg backdrop-blur dark:border-zinc-700 dark:bg-zinc-900/95">
          {unitToggle}
        </div>
      </div>
    </div>
  );
}
