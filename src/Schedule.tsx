/**
 * Schedule section. Runs entirely in the browser: the sample schedule is generated here and uploaded CSVs are
 * parsed locally and never leave the page. The same schedule math and parsers as the private app
 * (src/lib/schedule*.ts are copied from food-cost-tracker/lib).
 */
import { DEFAULT_HOURS, describeDay, serviceOn, serviceSpan } from "./lib/hours-of-service";
import { ruleNote } from "./lib/overtime";
import { policyOf, type LocationSettings } from "./location-settings";
import { useEffect, useMemo, useRef, useState } from "react";
import { btn, btnPrimary, btnSm, card, DataTable, field, Metric, Segmented, type ForecastDrive, type RoleGroupId, type Staff, type StaffDrive } from "./LaborDemo";
import { weekdayOf, type Forecast, type HourlyPoint } from "./lib/forecast";
import { parseScheduleCsv, SCHEDULE_FIELDS, SCHEDULE_FORMAT_LIST, SCHEDULE_FORMATS, SCHEDULE_TEMPLATE_CSV, type ScheduleFormat, type ScheduleParse } from "./lib/schedule-import";
import { planScheduleImport, plannedToShifts } from "./lib/schedule-plan";
import { generateSampleSchedule, sampleScheduleCsv, sampleWhenIWorkCsv } from "./lib/schedule-sample";
import {
  DEPARTMENTS,
  DEPARTMENT_LABEL,
  dailySummary,
  hourLabel,
  paidHours,
  scheduleVsForecast,
  shiftSpan,
  weekDates,
  weekStartOf,
  weeklyOvertime,
  type DayComparison,
  type Department,
  type ScheduleShift,
} from "./lib/schedule";

/* ---------- helpers ---------- */

const pad = (n: number) => String(n).padStart(2, "0");
const localIso = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const noon = (iso: string) => new Date(`${iso}T12:00:00`);
const dayShort = (iso: string) => noon(iso).toLocaleDateString("en-US", { weekday: "short" });
const dayLong = (iso: string) => noon(iso).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
const monthDay = (iso: string) => noon(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const money0 = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
const moneyK = (n: number) => (n >= 1000 ? "$" + (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : "$" + Math.round(n));
const pct0 = (n: number) => (n * 100).toFixed(0) + "%";
const pct1 = (n: number) => (n * 100).toFixed(1) + "%";
const hrs1 = (n: number) => (Math.round(n * 10) / 10).toLocaleString("en-US") + "h";
const daysApart = (a: string, b: string) => Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000));
const MAX_BYTES = 15 * 1024 * 1024;
const DEPT_COLOR: Record<Department, string> = { FOH: "#059669", BOH: "#2563eb", MGMT: "#7c3aed" };
const DEPT_TINT: Record<Department, string> = {
  FOH: "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200",
  BOH: "bg-blue-50 text-blue-900 dark:bg-blue-950/60 dark:text-blue-200",
  MGMT: "bg-violet-50 text-violet-900 dark:bg-violet-950/60 dark:text-violet-200",
};

/** 4p, 4:30p, 12a. */
const clock = (hhmm: string) => {
  const h = Number(hhmm.slice(0, 2));
  const m = hhmm.slice(3, 5);
  return `${h % 12 === 0 ? 12 : h % 12}${m === "00" ? "" : ":" + m}${h < 12 ? "a" : "p"}`;
};
const range = (s: ScheduleShift) => `${clock(s.start)}\u2013${clock(s.end)}`;
const shortName = (n: string) => {
  const parts = n.trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : n;
};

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

/** The forecast to compare a day against: that day's, or the nearest same weekday when no forecast covers it. */
function forecastFor(forecasts: Forecast[] | null, date: string): { points: HourlyPoint[]; from: string; exact: boolean; total: number } | null {
  if (!forecasts?.length) return null;
  const usable = (f: Forecast) => !f.closed && f.hourly.length > 0 && f.value > 0;
  const exact = forecasts.find((f) => f.date === date);
  if (exact) return usable(exact) ? { points: exact.hourly, from: date, exact: true, total: exact.value } : null;
  const wd = weekdayOf(date);
  const near = forecasts.filter((f) => f.weekday === wd && usable(f)).sort((a, b) => daysApart(a.date, date) - daysApart(b.date, date))[0];
  return near ? { points: near.hourly, from: near.date, exact: false, total: near.value } : null;
}

/**
 * One person per row for the labor demo's night: shifts on `date` clipped to the night's window (hours of
 * service: `openHour` to `openHour + length`; default the demo's 11am to 10pm), with the paid hours each
 * person already has earlier in the same workweek (for weekly overtime).
 */
export function scheduleToStaff(shifts: ScheduleShift[], date: string, openHour = 11, length = 11): Staff[] {
  const wk = weekStartOf(date, 1);
  const before = new Map<string, number>();
  for (const s of shifts) if (s.date >= wk && s.date < date) before.set(s.employeeKey, (before.get(s.employeeKey) ?? 0) + paidHours(s));
  const by = new Map<string, ScheduleShift[]>();
  for (const s of shifts) if (s.date === date) by.set(s.employeeKey, [...(by.get(s.employeeKey) ?? []), s]);
  const group = (d: Department): RoleGroupId => (d === "FOH" ? "foh" : d === "BOH" ? "boh" : "mgmt");
  const out: (Staff & { order: number })[] = [];
  for (const [key, list] of by) {
    const spans = list.map(shiftSpan);
    const startMin = Math.min(...spans.map((x) => x.startMin));
    const endMin = Math.max(...spans.map((x) => x.endMin));
    const start = Math.min(length, Math.max(0, Math.floor(startMin / 60) - openHour));
    const end = Math.min(length, Math.max(0, Math.ceil(endMin / 60) - openHour));
    if (end <= start) continue;
    const rate = list.reduce((a, s) => a + s.hourlyRate * paidHours(s), 0) / (list.reduce((a, s) => a + paidHours(s), 0) || 1);
    out.push({ id: key, role: `${shortName(list[0].employeeName)} (${list[0].role})`, wage: Math.round(rate * 100) / 100, start, end, group: group(list[0].department), weekHours: Math.round((before.get(key) ?? 0) * 100) / 100, order: DEPARTMENTS.indexOf(list[0].department) * 100 + start });
  }
  return out.sort((a, b) => a.order - b.order || a.role.localeCompare(b.role)).map(({ order, ...s }) => (void order, s));
}

/* ---------- data ---------- */

type Loaded = { shifts: ScheduleShift[]; source: "sample" | "upload"; fileName: string | null; format: ScheduleFormat | null; wages: { missing: number; estimated: number } | null; people: number };

type Pending = { fileName: string; text: string; mapping: Record<string, string | null>; format: ScheduleFormat | "auto"; timesAreLocal: boolean; parse: ScheduleParse };

const TZ = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Los_Angeles" : "America/Los_Angeles";

function parsePending(text: string, mapping: Record<string, string | null>, format: ScheduleFormat | "auto", timesAreLocal: boolean) {
  return parseScheduleCsv(text, { mapping, format: format === "auto" ? undefined : format, timesAreLocal, timeZone: TZ });
}

function toLoaded(p: ScheduleParse, fileName: string): Loaded {
  const plan = planScheduleImport(p.rows, p.employees, [], [], "create");
  return { shifts: plannedToShifts(plan), source: "upload", fileName, format: p.format, wages: { missing: plan.missingWage, estimated: plan.estimatedWage }, people: p.employees.length };
}

/* ---------- charts ---------- */

function niceMax(v: number) {
  const mag = 10 ** Math.floor(Math.log10(Math.max(v, 1)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= v) return m * mag;
  return 10 * mag;
}

function StaffingChart({ cmp, byDept }: { cmp: DayComparison; byDept: { hour: number; FOH: number; BOH: number; MGMT: number }[] }) {
  const hours = byDept;
  const W = 720;
  const H = 280;
  const P = { l: 40, r: 10, t: 24, b: 28 };
  const iw = W - P.l - P.r;
  const ih = H - P.t - P.b;
  const need = new Map(cmp.hours.map((h) => [h.hour, h]));
  const maxV = niceMax(Math.max(1, ...hours.map((h) => h.FOH + h.BOH + h.MGMT), ...cmp.hours.map((h) => h.neededHours)) * 1.12);
  const bw = iw / Math.max(1, hours.length);
  const y = (v: number) => P.t + ih * (1 - v / maxV);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(maxV * t));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full" role="img" aria-label="People scheduled in each hour, stacked by department, against the number the forecast calls for. Over-staffed hours are tinted amber and under-staffed hours red.">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="stroke-zinc-200 dark:stroke-zinc-800" />
          <text x={P.l - 6} y={y(t) + 4} textAnchor="end" fontSize="11" className="fill-zinc-500 dark:fill-zinc-400">{t}</text>
        </g>
      ))}
      {hours.map((h, i) => {
        const x = P.l + i * bw;
        const c = need.get(h.hour);
        const tint = c?.status === "over" ? "#f59e0b" : c?.status === "under" ? "#ef4444" : null;
        let acc = 0;
        const bars = DEPARTMENTS.map((d) => {
          const v = h[d];
          const top = y(acc + v);
          const bottom = y(acc);
          acc += v;
          return v > 0 ? <rect key={d} x={x + bw * 0.16} y={top} width={bw * 0.68} height={Math.max(0, bottom - top)} fill={DEPT_COLOR[d]} fillOpacity="0.88"><title>{`${hourLabel(h.hour)} ${DEPARTMENT_LABEL[d]}: ${v}`}</title></rect> : null;
        });
        return (
          <g key={h.hour}>
            {tint && <rect x={x + 1} y={P.t} width={bw - 2} height={ih} fill={tint} fillOpacity="0.14" />}
            {bars}
            {c && c.neededHours > 0 && (
              <line x1={x + bw * 0.06} x2={x + bw * 0.94} y1={y(c.neededHours)} y2={y(c.neededHours)} className="stroke-zinc-900 dark:stroke-zinc-100" strokeWidth="2.5" strokeLinecap="round">
                <title>{`${hourLabel(h.hour)}: ${c.neededHours.toFixed(1)} labor hours needed for ${money0(c.forecastSales)} at ${money0(cmp.targets.targetSplh)} per labor hour`}</title>
              </line>
            )}
            {c && (c.status === "over" || c.status === "under") && (
              <text x={x + bw / 2} y={P.t - 7} textAnchor="middle" fontSize="11" fontWeight="700" fill={c.status === "over" ? "#b45309" : "#b91c1c"}>
                {c.status === "over" ? `\u2212${c.change}` : `+${c.change}`}
              </text>
            )}
            <text x={x + bw / 2} y={H - 8} textAnchor="middle" fontSize="11" className="fill-zinc-500 dark:fill-zinc-400">{hourLabel(h.hour).replace("am", "a").replace("pm", "p")}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Swatch({ color, label, line }: { color: string; label: string; line?: boolean }) {
  return (
    <li className="flex items-center gap-1.5">
      <svg width="14" height="10" aria-hidden>
        {line ? <line x1="0" x2="14" y1="5" y2="5" stroke={color} strokeWidth="3" strokeLinecap="round" /> : <rect width="14" height="10" rx="2" fill={color} />}
      </svg>
      {label}
    </li>
  );
}

/** Horizontal bars, one row per person, grouped by department. */
function DayGantt({ shifts }: { shifts: ScheduleShift[] }) {
  if (shifts.length === 0) return <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">Nobody is scheduled this day.</p>;
  const spans = shifts.map((s) => ({ s, ...shiftSpan(s) }));
  const lo = Math.floor(Math.min(...spans.map((x) => x.startMin)) / 60);
  const hi = Math.max(lo + 4, Math.ceil(Math.max(...spans.map((x) => x.endMin)) / 60));
  const total = (hi - lo) * 60;
  const rows = new Map<string, typeof spans>();
  for (const x of spans) rows.set(x.s.employeeKey, [...(rows.get(x.s.employeeKey) ?? []), x]);
  const people = Array.from(rows.values()).sort((a, b) => DEPARTMENTS.indexOf(a[0].s.department) - DEPARTMENTS.indexOf(b[0].s.department) || a[0].startMin - b[0].startMin || a[0].s.employeeName.localeCompare(b[0].s.employeeName));
  const marks: number[] = [];
  for (let h = lo; h <= hi; h++) if ((h - lo) % 2 === 0) marks.push(h);
  let lastDept: Department | null = null;
  return (
    <div className="mt-3 max-h-[26rem] overflow-auto rounded-xl border border-zinc-200 dark:border-zinc-800" role="img" aria-label="Who is working when, grouped by department">
      <div style={{ minWidth: "36rem" }}>
        <div className="sticky top-0 z-10 flex border-b border-zinc-200 bg-white text-[11px] text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          <div className="w-36 shrink-0 px-2 py-1.5 sm:w-44" />
          <div className="relative h-6 flex-1">
            {marks.map((h) => (
              <span key={h} className="absolute top-1.5 -translate-x-1/2" style={{ left: `${(((h - lo) * 60) / total) * 100}%` }}>
                {hourLabel(h).replace("am", "a").replace("pm", "p")}
              </span>
            ))}
          </div>
        </div>
        {people.map((list) => {
          const first = list[0];
          const dept = first.s.department;
          const header = dept !== lastDept;
          lastDept = dept;
          return (
            <div key={first.s.employeeKey}>
              {header && <div className="bg-zinc-50 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-600 dark:bg-zinc-800/70 dark:text-zinc-300">{DEPARTMENT_LABEL[dept]}</div>}
              <div className="flex items-center border-b border-zinc-100 text-xs dark:border-zinc-800/70">
                <div className="w-36 shrink-0 truncate px-2 py-1 sm:w-44" title={`${first.s.employeeName}, ${first.s.role}`}>
                  <span className="font-medium">{shortName(first.s.employeeName)}</span> <span className="text-zinc-500 dark:text-zinc-400">{first.s.role}</span>
                </div>
                <div className="relative h-6 flex-1">
                  {marks.map((h) => (
                    <span key={h} className="absolute top-0 h-full border-l border-zinc-100 dark:border-zinc-800" style={{ left: `${(((h - lo) * 60) / total) * 100}%` }} />
                  ))}
                  {list.map((x, i) => (
                    <span
                      key={i}
                      className="absolute top-1 flex h-4 items-center overflow-hidden rounded px-1 text-[10px] font-medium leading-none text-white"
                      style={{ left: `${((x.startMin - lo * 60) / total) * 100}%`, width: `${((x.endMin - x.startMin) / total) * 100}%`, background: DEPT_COLOR[dept] }}
                      title={`${first.s.employeeName}: ${range(x.s)}${x.s.breakMinutes ? ` (${x.s.breakMinutes} min unpaid break)` : ""}`}
                    >
                      {range(x.s)}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- upload ---------- */

function ConfidenceBadge({ format }: { format: ScheduleFormat }) {
  const c = SCHEDULE_FORMATS[format].confidence;
  const tone = c === "certain" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : c === "medium" ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" : "bg-zinc-200 text-zinc-800 dark:bg-zinc-700 dark:text-zinc-200";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{c} confidence</span>;
}

function UploadPanel({ pending, setPending, onApply, message, onSample }: { pending: Pending | null; setPending: (p: Pending | null) => void; onApply: () => void; message: string | null; onSample: (kind: "template" | "wheniwork") => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (file.size > MAX_BYTES) return setError("That file is over 15 MB.");
    const text = await file.text();
    if (!text.trim()) return setError("That file is empty.");
    setPending({ fileName: file.name, text, mapping: {}, format: "auto", timesAreLocal: false, parse: parsePending(text, {}, "auto", false) });
  }
  const reparse = (patch: Partial<Pick<Pending, "mapping" | "format" | "timesAreLocal">>) => {
    if (!pending) return;
    const next = { ...pending, ...patch };
    setPending({ ...next, parse: parsePending(next.text, next.mapping, next.format, next.timesAreLocal) });
  };

  const p = pending?.parse;
  const ready = !!p && !p.needsMapping && p.rows.length > 0;
  const plan = useMemo(() => (p && ready ? planScheduleImport(p.rows, p.employees, [], []) : null), [p, ready]);
  const shifts = useMemo(() => (plan ? plannedToShifts(plan) : []), [plan]);
  const totalHours = shifts.reduce((a, s) => a + paidHours(s), 0);
  const totalCost = shifts.reduce((a, s) => a + paidHours(s) * s.hourlyRate, 0);

  return (
    <div className="mt-4 space-y-4">
      <div className="rounded-xl border border-dashed border-zinc-300 p-4 dark:border-zinc-700">
        <h4 className="font-semibold">Your weekly schedule</h4>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          A CSV with one row per shift. Export it from 7shifts, HotSchedules, Homebase, When I Work or Square, or fill in our template. Wages are optional (we use role defaults when they are missing), and email, phone and address columns are ignored.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className={btnPrimary} onClick={() => input.current?.click()}>Choose schedule CSV</button>
          <button className={btnSm} onClick={() => download("schedule-template.csv", SCHEDULE_TEMPLATE_CSV)}>Template</button>
        </div>
        <input ref={input} type="file" accept=".csv,text/csv,text/plain" className="sr-only" aria-label="Upload a schedule CSV" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
      </div>

      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
      {message && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{message}</p>}

      {pending && p && (
        <div className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold">{pending.fileName}</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
                {p.needsMapping ? <span>Layout not recognised</span> : (<><span>Detected: {p.formatLabel}</span><ConfidenceBadge format={p.format} /></>)}
                <span>&middot; {p.rows.length.toLocaleString()} of {p.totalRows.toLocaleString()} rows valid</span>
              </div>
              {!p.needsMapping && <div className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-400">{SCHEDULE_FORMATS[p.format].note}</div>}
            </div>
            <div className="flex gap-2">
              <button className={btnPrimary} disabled={!ready} onClick={onApply}>Use this schedule</button>
              <button className={btn} onClick={() => setPending(null)}>Cancel</button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <span className="text-zinc-600 dark:text-zinc-400">Format</span>
              <select className={`${field} max-w-52`} value={pending.format} onChange={(e) => reparse({ format: e.target.value as ScheduleFormat | "auto" })}>
                <option value="auto">Auto-detect</option>
                {SCHEDULE_FORMAT_LIST.map((f) => (
                  <option key={f.key} value={f.key}>{f.label}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-emerald-600" checked={pending.timesAreLocal} onChange={(e) => reparse({ timesAreLocal: e.target.checked })} />
              <span>Times are already local (don&apos;t convert from UTC)</span>
            </label>
          </div>

          {p.needsMapping && (
            <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
              I couldn&apos;t find a column for: {p.missingRequired.join(", ")}. Pick them below.
            </p>
          )}
          {p.warnings.map((w) => (
            <p key={w} className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{w}</p>
          ))}

          {ready && plan && (
            <div className="mt-3 rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-800/60">
              <div className="font-medium">
                {p.employees.length} people &middot; {shifts.length} shifts &middot; {hrs1(totalHours)} &middot; {money0(totalCost)} of labor
                {p.dateRange ? ` \u00b7 ${monthDay(p.dateRange.from)} to ${monthDay(p.dateRange.to)}` : ""}
              </div>
              <div className="mt-1 text-zinc-600 dark:text-zinc-400">
                {plan.missingWage > 0
                  ? `${plan.missingWage} shift${plan.missingWage === 1 ? " has" : "s have"} no wage anywhere and count as $0. `
                  : ""}
                {plan.estimatedWage > 0
                  ? `${plan.estimatedWage} shift${plan.estimatedWage === 1 ? " has" : "s have"} no wage in the file, so a typical rate for the role is used (the full app lets you set role defaults). `
                  : ""}
                {plan.missingWage === 0 && plan.estimatedWage === 0 ? "Every shift has a wage from the file." : ""}
              </div>
            </div>
          )}

          {p.errors.length > 0 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer font-medium text-amber-800 dark:text-amber-300">{p.errors.length} row problem{p.errors.length === 1 ? "" : "s"} (those rows are skipped)</summary>
              <ul className="mt-2 space-y-1 text-zinc-700 dark:text-zinc-300">
                {p.errors.slice(0, 8).map((e, i) => (
                  <li key={i}>Row {e.row}{e.field ? `, ${e.field}` : ""}: {e.message}{e.value ? ` ("${e.value}")` : ""}</li>
                ))}
                {p.errors.length > 8 && <li>and {p.errors.length - 8} more.</li>}
              </ul>
            </details>
          )}

          <details className="mt-3 text-sm" open={p.needsMapping}>
            <summary className="cursor-pointer font-medium">Column mapping</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {SCHEDULE_FIELDS.map((f) => (
                <label key={f.key} className="flex items-center justify-between gap-2">
                  <span>{f.label}{f.required ? " *" : ""}</span>
                  <select className={`${field} max-w-52`} value={p.mapping[f.key] ?? ""} onChange={(e) => reparse({ mapping: { ...pending.mapping, [f.key]: e.target.value === "" ? null : e.target.value } })}>
                    <option value="">&mdash; none &mdash;</option>
                    {p.headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </details>
        </div>
      )}

      <div className="rounded-xl bg-zinc-50 p-4 text-sm dark:bg-zinc-800/60">
        <div className="font-medium">No export handy? Try the sample files.</div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button className={btn} onClick={() => onSample("template")}>Sample schedule (our template)</button>
          <button className={btn} onClick={() => onSample("wheniwork")}>Sample schedule (When I Work layout)</button>
        </div>
        <p className="mt-2 text-zinc-600 dark:text-zinc-400">
          Both are generated, use invented names, and are labeled sample data. Download one, then upload it above to watch the format detection, column mapping and preview work. The second file is laid out like a When I Work shifts report, with &ldquo;Last, First&rdquo; names and AM/PM times.
        </p>
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer font-medium">What formats are supported, and how sure are we?</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-zinc-700 dark:text-zinc-300">
          <li><strong>Our template:</strong> certain.</li>
          <li><strong>When I Work:</strong> medium. The shifts report&apos;s columns are documented; the scheduler&apos;s own export is not.</li>
          <li><strong>HotSchedules:</strong> medium-low. Based on a documented hours export; the weekly roster export is not documented, and times ending in &ldquo;Z&rdquo; are converted from UTC unless you tick &ldquo;already local&rdquo;.</li>
          <li><strong>7shifts:</strong> low. There is no published export layout, so columns are matched on common names.</li>
          <li><strong>Homebase:</strong> low. A schedule export is not documented, and its timesheets have no shift start and end.</li>
          <li><strong>Square Team:</strong> low. Square&apos;s exports are timecards (what people worked), not the schedule.</li>
        </ul>
        <p className="mt-2 text-zinc-600 dark:text-zinc-400">Where we&apos;re unsure, the preview and column mapping let you check a real file before using it. A real export from any of these would let us tighten the match.</p>
      </details>
    </div>
  );
}

/* ---------- section ---------- */

export type ScheduleDrive = { staffDrive: StaffDrive | null; drive: ForecastDrive | null };

/** A schedule handed over by the Schedule Builder, as the CSV it would download (so it goes through the same import). */
export type IncomingSchedule = { key: string; csv: string; label: string };

export default function Schedule({ forecasts, onDrive, incoming, location }: { forecasts: Forecast[] | null; onDrive: (d: ScheduleDrive | null) => void; incoming?: IncomingSchedule | null; location?: LocationSettings | null }) {
  const policy = useMemo(() => (location ? policyOf(location) : { state: "" }), [location]);
  const today = useMemo(() => localIso(), []);
  const [sampleForecasts, setSampleForecasts] = useState<Forecast[] | null>(null);
  useEffect(() => {
    if (!sampleForecasts && forecasts && forecasts.length > 0) setSampleForecasts(forecasts);
  }, [forecasts, sampleForecasts]);
  const sample = useMemo<Loaded | null>(() => {
    if (!sampleForecasts) return null;
    const s = generateSampleSchedule(today, sampleForecasts);
    return { shifts: s.shifts, source: "sample", fileName: null, format: null, wages: null, people: new Set(s.shifts.map((x) => x.employeeKey)).size };
  }, [sampleForecasts, today]);

  const [uploaded, setUploaded] = useState<Loaded | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [weekPick, setWeekPick] = useState<string | null>(null);
  const [dayPick, setDayPick] = useState<string | null>(null);
  const [target, setTarget] = useState("30");
  const [useInDemo, setUseInDemo] = useState(false);

  // "Send to schedule" from the builder: parse its CSV exactly like an uploaded file.
  const [banner, setBanner] = useState<string | null>(null);
  useEffect(() => {
    if (!incoming) return;
    const parse = parsePending(incoming.csv, {}, "auto", true);
    if (parse.needsMapping || parse.rows.length === 0) {
      setBanner("The builder's schedule could not be read.");
      return;
    }
    const l = toLoaded(parse, incoming.label);
    setUploaded(l);
    setPending(null);
    setWeekPick(parse.weeks[0] ?? null);
    setDayPick(null);
    setMessage(null);
    setBanner(`Loaded ${l.shifts.length} shifts for ${l.people} people from ${incoming.label}. It went through the same CSV import as an uploaded file.`);
  }, [incoming]);

  const loaded = uploaded ?? sample;
  const shifts = useMemo(() => loaded?.shifts ?? [], [loaded]);
  const isSample = !uploaded;
  const targetPct = Math.min(0.9, Math.max(0.05, (Number(target) || 30) / 100));

  const weeks = useMemo(() => Array.from(new Set(shifts.map((s) => weekStartOf(s.date, 1)))).sort(), [shifts]);
  const thisWeek = weekStartOf(today, 1);
  const weekStart = weekPick && weeks.includes(weekPick) ? weekPick : (weeks.find((w) => w >= thisWeek) ?? weeks[weeks.length - 1] ?? thisWeek);
  const dates = useMemo(() => weekDates(weekStart), [weekStart]);
  const weekShifts = useMemo(() => shifts.filter((s) => s.date >= dates[0] && s.date <= dates[6]), [shifts, dates]);
  const summary = useMemo(() => dailySummary(weekShifts, dates), [weekShifts, dates]);
  const overtime = useMemo(() => weeklyOvertime(weekShifts, { weekOf: weekStart, policy }), [weekShifts, weekStart, policy]);

  const compare = useMemo(
    () =>
      dates.map((date) => {
        const fc = forecastFor(forecasts, date);
        const dayShifts = weekShifts.filter((s) => s.date === date);
        return { date, fc, cmp: fc && dayShifts.length > 0 ? scheduleVsForecast(weekShifts, date, fc.points, { targetLaborPct: targetPct }) : null };
      }),
    [dates, forecasts, weekShifts, targetPct],
  );

  const scheduledDays = summary.filter((d) => d.shifts > 0).map((d) => d.date);
  const day = dayPick && dates.includes(dayPick) && scheduledDays.includes(dayPick) ? dayPick : (scheduledDays.includes(today) ? today : (scheduledDays.find((d) => d > today) ?? scheduledDays[0] ?? dates[0]));
  const dayShifts = useMemo(() => weekShifts.filter((s) => s.date === day), [weekShifts, day]);
  const sel = compare.find((c) => c.date === day);

  // Week totals against the forecast (days that have a forecast to compare with).
  const compared = compare.filter((c) => c.cmp);
  const wkCost = compared.reduce((a, c) => a + c.cmp!.scheduledCost, 0);
  const wkSales = compared.reduce((a, c) => a + c.cmp!.forecastSales, 0);
  const wkPct = wkSales > 0 ? wkCost / wkSales : null;
  const overHours = compared.reduce((a, c) => a + c.cmp!.overHours, 0);
  const underHours = compared.reduce((a, c) => a + c.cmp!.underHours, 0);
  const wkHours = summary.reduce((a, d) => a + d.laborHours, 0);
  const wkLabor = summary.reduce((a, d) => a + d.cost, 0);
  const otRows = overtime.filter((o) => o.status === "over" || o.status === "near");
  const otOver = overtime.filter((o) => o.status === "over");
  const otPremium = overtime.reduce((a, o) => a + o.premiumCost, 0);

  // People per hour by department for the chart.
  const chartHours = useMemo(() => {
    if (!sel?.cmp) return [];
    const lo = Math.min(...sel.cmp.hours.map((h) => h.hour));
    const hi = Math.max(...sel.cmp.hours.map((h) => h.hour));
    const cov = new Map<number, { FOH: number; BOH: number; MGMT: number }>();
    for (const s of dayShifts) {
      const { startMin, endMin } = shiftSpan(s);
      for (let h = Math.floor(startMin / 60); h < Math.ceil(endMin / 60); h++) {
        const overlap = Math.min(endMin, (h + 1) * 60) - Math.max(startMin, h * 60);
        if (overlap <= 0) continue;
        const c = cov.get(h) ?? { FOH: 0, BOH: 0, MGMT: 0 };
        c[s.department] += overlap / 60;
        cov.set(h, c);
      }
    }
    return Array.from({ length: hi - lo + 1 }, (_, i) => {
      const c = cov.get(lo + i) ?? { FOH: 0, BOH: 0, MGMT: 0 };
      const r = (n: number) => Math.round(n * 100) / 100;
      return { hour: lo + i, FOH: r(c.FOH), BOH: r(c.BOH), MGMT: r(c.MGMT) };
    });
  }, [sel, dayShifts]);

  // Push (or clear) the schedule that drives the labor demo.
  useEffect(() => {
    if (!useInDemo || dayShifts.length === 0) {
      onDrive(null);
      return;
    }
    const span = serviceSpan(serviceOn(location?.hours ?? DEFAULT_HOURS, day)) ?? { open: 11, close: 22 };
    const staff = scheduleToStaff(shifts, day, span.open, span.close - span.open);
    if (staff.length === 0) {
      onDrive(null);
      return;
    }
    const fc = forecastFor(forecasts, day);
    const byHour = new Map((fc?.points ?? []).map((h) => [h.hour, h.sales]));
    const shares = Array.from({ length: 11 }, (_, i) => byHour.get(11 + i) ?? 0);
    const label = isSample ? "the sample schedule" : (loaded?.fileName ?? "your schedule");
    onDrive({
      staffDrive: { staff, date: day, key: `${isSample ? "sample" : loaded?.fileName}|${day}|${span.open}-${span.close}`, note: `${dayLong(day)} from ${label}: ${staff.length} people, ${hrs1(dayShifts.reduce((a, s) => a + paidHours(s), 0))}. Hours are rounded to the hour and clipped to that day's hours of service (${describeDay(serviceOn(location?.hours ?? DEFAULT_HOURS, day))}).${fc ? ` Sales follow the forecast for ${dayLong(fc.from)} (${money0(fc.total)}).` : " No forecast covers this day, so the sample night's sales are used."}` },
      drive: fc ? { ratio: 1, shares, byClock: Object.fromEntries(fc.points.map((h) => [h.hour, h.sales])), date: day, absoluteTotal: fc.total, note: "" } : null,
    });
  }, [useInDemo, day, shifts, forecasts, dayShifts, isSample, loaded, onDrive, location]);

  function applyUpload() {
    if (!pending || pending.parse.needsMapping || pending.parse.rows.length === 0) return;
    const l = toLoaded(pending.parse, pending.fileName);
    setUploaded(l);
    setWeekPick(null);
    setDayPick(null);
    setBanner(null);
    setMessage(`Using ${pending.fileName}: ${l.shifts.length} shifts for ${l.people} people. Your file stayed in this browser.`);
    setPending(null);
  }
  function reset() {
    setBanner(null);
    setUploaded(null);
    setPending(null);
    setWeekPick(null);
    setDayPick(null);
    setMessage(null);
  }
  function sampleFile(kind: "template" | "wheniwork") {
    const base = sample?.shifts.filter((s) => s.date >= weekStartOf(today, 1) && s.date <= weekDates(weekStartOf(today, 1))[6]) ?? [];
    if (kind === "template") download("sample-schedule.csv", sampleScheduleCsv(base));
    else download("sample-schedule-wheniwork-layout.csv", sampleWhenIWorkCsv(base));
  }

  // People for the week grid.
  const people = useMemo(() => {
    const m = new Map<string, { key: string; name: string; role: string; dept: Department; hours: number; byDate: Map<string, ScheduleShift[]> }>();
    for (const s of weekShifts) {
      const p = m.get(s.employeeKey) ?? { key: s.employeeKey, name: s.employeeName, role: s.role, dept: s.department, hours: 0, byDate: new Map() };
      p.hours += paidHours(s);
      p.byDate.set(s.date, [...(p.byDate.get(s.date) ?? []), s]);
      m.set(s.employeeKey, p);
    }
    return Array.from(m.values()).sort((a, b) => DEPARTMENTS.indexOf(a.dept) - DEPARTMENTS.indexOf(b.dept) || a.role.localeCompare(b.role) || a.name.localeCompare(b.name));
  }, [weekShifts]);
  const otByKey = new Map(overtime.map((o) => [o.employeeKey, o]));

  return (
    <section id="schedule" className="mb-10 scroll-mt-4 space-y-6" aria-labelledby="sch-h">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="sch-h" className="text-2xl font-bold tracking-tight sm:text-3xl">Weekly schedule</h2>
          {isSample ? (
            <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-950 dark:text-amber-300">Sample schedule</span>
          ) : (
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">Your schedule</span>
          )}
        </div>
        <p className="mt-2 max-w-3xl text-zinc-600 dark:text-zinc-400">
          Upload your schedule and the tracker prices it before the week starts: labor dollars and hours by day, who is heading into overtime, and, hour by hour, whether you are staffed above or below what the sales forecast calls for. Re-uploading a week replaces it.
        </p>
        <p className="mt-2 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
          {isSample ? (
            <>The schedule below is <strong>made up</strong>: invented names and wages, sized to the sample forecast above, with a few problems left in on purpose (a double-covered Tuesday afternoon, a Saturday rush that is short, a server scheduled into overtime). </>
          ) : (
            <>Using <strong>{loaded?.fileName}</strong>{loaded?.format ? ` (${SCHEDULE_FORMATS[loaded.format].label})` : ""}. </>
          )}
          Everything runs in your browser; files you pick are not uploaded anywhere.
        </p>
      </div>

      {banner && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
          <span>{banner}</span>
          <button className={btnSm} onClick={reset}>Back to the sample schedule</button>
        </div>
      )}

      {!loaded || weekShifts.length === 0 ? (
        <div className={card}>{loaded ? "No shifts in this week." : "Loading the sample schedule..."}</div>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              {weeks.length > 1 && (
                <Segmented
                  label="Week"
                  value={weekStart}
                  onChange={(v) => { setWeekPick(v); setDayPick(null); }}
                  options={weeks.slice(0, 8).map((w) => ({ value: w, label: w === thisWeek ? `This week (${monthDay(w)})` : `Week of ${monthDay(w)}` }))}
                />
              )}
              <label className="text-sm">
                <span className="mb-1 block text-zinc-600 dark:text-zinc-400">Labor target (% of sales)</span>
                <input className={`${field} w-28`} inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value.replace(/[^0-9.]/g, "").slice(0, 4))} aria-label="Labor target percent" />
              </label>
            </div>
            {!isSample && <button className={btnSm} onClick={reset}>Back to the sample schedule</button>}
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric label="Scheduled labor, week" value={money0(wkLabor)} detail={`${hrs1(wkHours)} for ${people.length} people`} />
            <Metric
              label="Labor % of forecast sales"
              value={wkPct === null ? "\u2014" : pct1(wkPct)}
              detail={wkPct === null ? "No forecast covers these days" : `${money0(wkCost)} on ${money0(wkSales)} forecast, vs a ${pct0(targetPct)} target`}
              tone={wkPct === null ? undefined : wkPct <= targetPct + 0.02 ? "success" : wkPct <= targetPct + 0.06 ? "warning" : "danger"}
            />
            <Metric label="Hours to fix" value={compared.length ? String(overHours + underHours) : "\u2014"} detail={compared.length ? `${overHours} over-staffed, ${underHours} under-staffed, across ${compared.length} day${compared.length === 1 ? "" : "s"}` : "Needs a forecast"} tone={underHours > 0 ? "danger" : overHours > 0 ? "warning" : compared.length ? "success" : undefined} />
            <Metric label="Overtime watch" value={otOver.length === 0 ? "None projected" : `${otOver.length} in overtime`} detail={otPremium > 0 ? `${money0(otPremium)} of overtime premium` : `${otRows.length} close to overtime`} tone={otOver.length > 0 ? "danger" : otRows.length > 0 ? "warning" : "success"} />
          </div>

          <div className={card}>
            <h3 className="text-lg font-semibold">Week at a glance</h3>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">Shifts by person, grouped by front of house, back of house and management. Tap a day to look at it below.</p>
            <div className="mt-3 max-h-[30rem] overflow-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
              <table className="w-full border-separate border-spacing-0 text-xs" style={{ minWidth: "46rem" }}>
                <thead className="sticky top-0 z-10 bg-white dark:bg-zinc-900">
                  <tr>
                    <th className="w-44 border-b border-zinc-200 px-2 py-2 text-left font-medium text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">Person</th>
                    {dates.map((d, i) => {
                      const s = summary[i];
                      const active = d === day;
                      return (
                        <th key={d} className={`border-b border-zinc-200 p-0 text-center font-medium dark:border-zinc-800 ${active ? "bg-emerald-50 dark:bg-emerald-950/50" : ""}`}>
                          <button className="w-full px-1 py-1.5 hover:bg-zinc-50 disabled:opacity-50 dark:hover:bg-zinc-800" disabled={s.shifts === 0} aria-pressed={active} onClick={() => setDayPick(d)} aria-label={`Show ${dayLong(d)}`}>
                            <div className={active ? "text-emerald-800 dark:text-emerald-300" : ""}>{dayShort(d)} {Number(d.slice(8))}</div>
                            <div className="font-normal text-zinc-500 dark:text-zinc-400">{s.shifts ? `${money0(s.cost)}` : "none"}</div>
                          </button>
                        </th>
                      );
                    })}
                    <th className="border-b border-zinc-200 px-2 py-2 text-right font-medium text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">Hours</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((p, i) => {
                    const header = i === 0 || people[i - 1].dept !== p.dept;
                    const ot = otByKey.get(p.key);
                    return [
                      header ? (
                        <tr key={`h-${p.dept}`}>
                          <td colSpan={9} className="bg-zinc-50 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-600 dark:bg-zinc-800/70 dark:text-zinc-300">{DEPARTMENT_LABEL[p.dept]}</td>
                        </tr>
                      ) : null,
                      <tr key={p.key}>
                        <td className="border-b border-zinc-100 px-2 py-1 dark:border-zinc-800/70">
                          <span className="font-medium">{shortName(p.name)}</span> <span className="text-zinc-500 dark:text-zinc-400">{p.role}</span>
                        </td>
                        {dates.map((d) => {
                          const list = p.byDate.get(d);
                          return (
                            <td key={d} className={`border-b border-zinc-100 px-0.5 py-0.5 text-center dark:border-zinc-800/70 ${d === day ? "bg-emerald-50/50 dark:bg-emerald-950/20" : ""}`}>
                              {list ? <div className={`rounded px-1 py-0.5 leading-tight ${DEPT_TINT[p.dept]}`}>{list.map(range).join(", ")}</div> : null}
                            </td>
                          );
                        })}
                        <td className={`border-b border-zinc-100 px-2 py-1 text-right tabular-nums dark:border-zinc-800/70 ${ot?.status === "over" ? "font-semibold text-red-600 dark:text-red-400" : ot?.status === "near" ? "font-semibold text-amber-600 dark:text-amber-400" : ""}`}>{hrs1(p.hours)}</td>
                      </tr>,
                    ];
                  })}
                </tbody>
                <tfoot className="sticky bottom-0 bg-white dark:bg-zinc-900">
                  <tr>
                    <td className="border-t border-zinc-200 px-2 py-1.5 font-semibold dark:border-zinc-800">Labor hours</td>
                    {summary.map((s) => (
                      <td key={s.date} className="border-t border-zinc-200 px-1 py-1.5 text-center tabular-nums dark:border-zinc-800">{s.shifts ? hrs1(s.laborHours) : "\u2014"}</td>
                    ))}
                    <td className="border-t border-zinc-200 px-2 py-1.5 text-right font-semibold tabular-nums dark:border-zinc-800">{hrs1(wkHours)}</td>
                  </tr>
                  <tr>
                    <td className="px-2 py-1.5 font-semibold">Labor % of forecast</td>
                    {compare.map((c) => (
                      <td key={c.date} className={`px-1 py-1.5 text-center tabular-nums ${c.cmp?.laborPct != null && c.cmp.laborPct > targetPct + 0.04 ? "font-semibold text-amber-600 dark:text-amber-400" : ""}`}>{c.cmp?.laborPct != null ? pct0(c.cmp.laborPct) : "\u2014"}</td>
                    ))}
                    <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{wkPct !== null ? pct0(wkPct) : "\u2014"}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              {DEPARTMENTS.map((d) => (
                <Swatch key={d} color={DEPT_COLOR[d]} label={DEPARTMENT_LABEL[d]} />
              ))}
              <li>Times past midnight show as 12a. Hours are paid hours, after unpaid breaks.</li>
            </ul>
          </div>

          <div className={card}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-lg font-semibold">{dayLong(day)}</h3>
              <span className="text-sm text-zinc-600 dark:text-zinc-400">
                {dayShifts.length} shifts &middot; {hrs1(dayShifts.reduce((a, s) => a + paidHours(s), 0))} &middot; {money0(dayShifts.reduce((a, s) => a + paidHours(s) * s.hourlyRate, 0))}
              </span>
            </div>
            <div className="mt-2" role="group" aria-label="Choose a day">
              <div className="flex flex-wrap gap-1.5">
                {compare.map((c, i) => {
                  const s = summary[i];
                  if (s.shifts === 0) return null;
                  const flag = c.cmp ? (c.cmp.underHours > 0 ? "danger" : c.cmp.overHours > 0 ? "warning" : "ok") : "none";
                  return (
                    <button key={c.date} aria-pressed={c.date === day} onClick={() => setDayPick(c.date)} className={`rounded-lg border px-3 py-1.5 text-sm transition ${c.date === day ? "border-emerald-600 bg-emerald-50 font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "border-zinc-300 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800"}`}>
                      {dayShort(c.date)} {Number(c.date.slice(8))}
                      {flag !== "none" && <span aria-hidden className={`ml-1.5 inline-block h-2 w-2 rounded-full ${flag === "danger" ? "bg-red-500" : flag === "warning" ? "bg-amber-500" : "bg-emerald-500"}`} />}
                      <span className="sr-only">{flag === "danger" ? ", under-staffed hours" : flag === "warning" ? ", over-staffed hours" : flag === "ok" ? ", on target" : ""}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <h4 className="mt-5 font-semibold">Who is working</h4>
            <DayGantt shifts={dayShifts} />

            <h4 className="mt-6 font-semibold">Scheduled labor vs the forecast, by hour</h4>
            {!sel?.cmp || !sel.fc ? (
              <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                No sales forecast is available for {dayLong(day)}, so there is nothing to compare this day against. Upload sales history in the Sales forecast section above and the forecast will cover the next two weeks.
              </p>
            ) : (
              <>
                {!sel.fc.exact && (
                  <p className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                    The forecast covers the next two weeks and does not reach {dayLong(day)}, so this is compared against the forecast for {dayLong(sel.fc.from)}, the same weekday.
                  </p>
                )}
                <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <div>
                    <div className="text-sm text-zinc-500 dark:text-zinc-400">Forecast sales</div>
                    <div className="text-xl font-semibold tabular-nums">{money0(sel.cmp.forecastSales)}</div>
                  </div>
                  <div>
                    <div className="text-sm text-zinc-500 dark:text-zinc-400">Scheduled labor</div>
                    <div className="text-xl font-semibold tabular-nums">{money0(sel.cmp.scheduledCost)} <span className="text-sm font-normal text-zinc-500 dark:text-zinc-400">{hrs1(sel.cmp.scheduledHours)}</span></div>
                  </div>
                  <div>
                    <div className="text-sm text-zinc-500 dark:text-zinc-400">Labor %</div>
                    <div className={`text-xl font-semibold tabular-nums ${sel.cmp.laborPct != null && sel.cmp.laborPct > targetPct + 0.02 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>{sel.cmp.laborPct != null ? pct1(sel.cmp.laborPct) : "\u2014"}</div>
                  </div>
                  <div>
                    <div className="text-sm text-zinc-500 dark:text-zinc-400">{sel.cmp.varianceDollars > 0 ? "Over target by" : "Under target by"}</div>
                    <div className="text-xl font-semibold tabular-nums">{money0(Math.abs(sel.cmp.varianceDollars))}</div>
                  </div>
                </div>
                <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                  At a {pct0(targetPct)} labor target and your average wage, each labor hour should bring in about <strong>{money0(sel.cmp.targets.targetSplh)}</strong> of sales. The black marks show how many people that calls for in each hour.
                </p>
                <StaffingChart cmp={sel.cmp} byDept={chartHours} />
                <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
                  {DEPARTMENTS.map((d) => (
                    <Swatch key={d} color={DEPT_COLOR[d]} label={DEPARTMENT_LABEL[d]} />
                  ))}
                  <Swatch color="#18181b" label="People the forecast calls for" line />
                  <Swatch color="#f59e0b" label="Over-staffed (cut)" />
                  <Swatch color="#ef4444" label="Under-staffed (add)" />
                </ul>

                <h4 className="mt-5 font-semibold">What to change</h4>
                {sel.cmp.suggestions.length === 0 ? (
                  <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">This day is staffed within 20% of the forecast in every hour. Nothing to change.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {sel.cmp.suggestions.map((s) => (
                      <li key={`${s.kind}-${s.fromHour}`} className={`flex items-start gap-3 rounded-xl border px-3 py-2 text-sm ${s.kind === "cut" ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200" : "border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200"}`}>
                        <span className="mt-0.5 rounded-full bg-white/70 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide dark:bg-black/30">{s.kind === "cut" ? "Over" : "Under"}</span>
                        <span>{s.text}.</span>
                      </li>
                    ))}
                  </ul>
                )}

                <DataTable
                  minWidth="34rem"
                  align={["start", "end", "end", "end", "end", "end", "end"]}
                  columns={["Hour", "Forecast sales", "On floor", "Needed", "Labor $", "Labor %", "Flag"]}
                  rows={sel.cmp.hours
                    .filter((h) => h.forecastSales > 0 || h.people > 0)
                    .map((h) => [
                      hourLabel(h.hour),
                      h.forecastSales > 0 ? money0(h.forecastSales) : "\u2014",
                      hrs1(h.laborHours),
                      h.neededHours > 0 ? hrs1(h.neededHours) : "\u2014",
                      money0(h.laborCost),
                      h.laborPct !== null ? pct0(h.laborPct) : "\u2014",
                      h.status === "over" ? { text: `Cut ${h.change}`, tone: "warning" as const } : h.status === "under" ? { text: `Add ${h.change}`, tone: "danger" as const } : h.status === "prep" ? "Prep / close" : { text: "OK", tone: "success" as const },
                    ])}
                />
              </>
            )}
          </div>

          <div className={card}>
            <h3 className="text-lg font-semibold">Overtime watch</h3>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Paid hours for the week of {monthDay(weekStart)}, priced by your state&apos;s overtime rules. Overtime costs time-and-a-half (double time where it applies), so a few hours trimmed here is real money.
            </p>
            {otRows.length === 0 ? (
              <p className="mt-3 text-sm text-zinc-700 dark:text-zinc-300">No one is within two hours of overtime this week.</p>
            ) : (
              <DataTable
                minWidth="30rem"
                align={["start", "start", "end", "end", "end", "end"]}
                columns={["Person", "Role", "Scheduled", "OT hours", "Extra cost", "Status"]}
                rows={otRows.slice(0, 12).map((o) => [
                  shortName(o.name),
                  o.role,
                  hrs1(o.projectedHours),
                  o.overtimeHours > 0 ? hrs1(o.overtimeHours) : "\u2014",
                  o.premiumCost > 0 ? money0(o.premiumCost) : "\u2014",
                  o.status === "over" ? { text: "Over", tone: "danger" as const } : { text: "Close", tone: "warning" as const },
                ])}
              />
            )}
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{ruleNote(policy)} Change the state in <a href="#restaurant-settings" className="underline">Restaurant settings</a>. Salaried and exempt staff are not counted. Wages are treated as loaded hourly costs.</p>
          </div>

          <div className={card}>
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-emerald-600" checked={useInDemo} onChange={(e) => setUseInDemo(e.target.checked)} />
              <span>
                <span className="font-semibold">Use {dayLong(day)} in the labor demo below</span>
                <span className="mt-0.5 block text-sm text-zinc-600 dark:text-zinc-400">
                  The live demo night is staffed from this day&apos;s shifts and its sales follow the forecast for the day, so you can step through the night, send people home and see projected labor against the schedule you just uploaded.
                </span>
              </span>
            </label>
          </div>
        </>
      )}

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-semibold">Upload your own schedule</h3>
          {!isSample ? <button className={btnSm} onClick={reset}>Back to the sample schedule</button> : null}
        </div>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Currently using: <strong>{isSample ? "the sample schedule" : loaded?.fileName}</strong>.
        </p>
        <UploadPanel pending={pending} setPending={setPending} onApply={applyUpload} message={message} onSample={sampleFile} />
      </div>
    </section>
  );
}
