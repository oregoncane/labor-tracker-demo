/**
 * Sales forecast section. Runs entirely in the browser: the sample data is generated here (nothing is
 * fetched) and uploaded CSVs are parsed locally and never leave the page.
 */
import { applyHoursToForecast } from "./lib/forecast-hours";
import type { HoursOfService } from "./lib/hours-of-service";
import { useEffect, useMemo, useRef, useState } from "react";
import { btn, btnPrimary, btnSm, card, field, Metric, Segmented, type ForecastDrive } from "./LaborDemo";
import { toCsv } from "./lib/csv";
import {
  addDays,
  buildDailyActuals,
  forecastRange,
  holdoutBacktest,
  prepareContext,
  weekdayOf,
  type CalendarEvent,
  type DailyActual,
  type Forecast,
  type ReservationLike,
} from "./lib/forecast";
import { generateSampleData } from "./lib/forecast-sample";
import {
  parseReservationsCsv,
  parseSalesCsv,
  RESERVATION_FIELDS,
  RESERVATIONS_TEMPLATE_CSV,
  SALES_FIELDS,
  SALES_HOURLY_TEMPLATE_CSV,
  SALES_TEMPLATE_CSV,
  type FieldSpec,
  type ReservationParse,
  type ReservationSource,
  type SalesParse,
} from "./lib/history-import";

/* ---------- helpers ---------- */

const pad = (n: number) => String(n).padStart(2, "0");
const localIso = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const noon = (iso: string) => new Date(`${iso}T12:00:00`);
const dayLabel = (iso: string) => noon(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const shortDay = (iso: string) => noon(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const money0 = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
const moneyK = (n: number) => (n >= 1000 ? "$" + (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : "$" + Math.round(n));
const pct1 = (n: number) => (n * 100).toFixed(1) + "%";
const signedPct0 = (n: number) => (Math.round(Math.abs(n) * 100) === 0 ? "0%" : (n > 0 ? "+" : "-") + Math.abs(n * 100).toFixed(0) + "%");
const hourShort = (h: number) => (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`);
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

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

/* ---------- data model ---------- */

type Dataset = {
  history: DailyActual[];
  reservations: ReservationLike[];
  events: CalendarEvent[];
  salesSource: string; // "sample" or a file name
  reservationSource: string; // "sample", "none" or a file name
};

const DAYS_BACK = 21;
const DAYS_AHEAD = 14;

function compute(data: Dataset, today: string) {
  const ctx = prepareContext(data);
  const last = data.history.length ? data.history[data.history.length - 1].date : null;
  if (!last) return null;
  // Forecast from the day after the last day we have, but never from the future.
  const asOf = last >= today ? today : addDays(last, 1);
  const accuracy = holdoutBacktest(ctx, 90, 1);
  const forecasts = forecastRange(ctx, asOf, DAYS_AHEAD, { asOf, calibratedMape: accuracy?.mape ?? null });
  const dates: string[] = [];
  for (let i = -DAYS_BACK; i < DAYS_AHEAD; i++) dates.push(addDays(asOf, i));
  const past = dates.slice(0, DAYS_BACK).map((date) => ({ date, v: ctx.days.get(date)?.netSales ?? null }));
  const lastYear = dates.map((date) => ctx.days.get(addDays(date, -364))?.netSales ?? null);
  const yearTotal = data.history.slice(-365).reduce((s, d) => s + d.netSales, 0);
  return { asOf, stale: last < addDays(today, -1) ? last : null, accuracy, forecasts, past, lastYear, yearTotal, days: data.history.length, first: data.history[0].date, last };
}

/* ---------- charts ---------- */

const CW = 720;
const CH = 280;
const PAD = { l: 52, r: 14, t: 14, b: 30 };
const innerW = CW - PAD.l - PAD.r;
const innerH = CH - PAD.t - PAD.b;

/** Axis with round tick steps: roughly `divisions` steps, 0 to a ceiling that covers `max`. */
function niceAxis(max: number, divisions = 4) {
  const raw = Math.max(max, 1) / divisions;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  const count = Math.max(1, Math.ceil(max / step - 1e-9));
  return { ceiling: step * count, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) };
}

function lineD(vals: (number | null)[], xAt: (i: number) => number, yAt: (v: number) => number, from = 0, to = vals.length - 1) {
  let d = "";
  let pen = false;
  for (let i = from; i <= to; i++) {
    const v = vals[i];
    if (v === null || v === undefined) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`;
    pen = true;
  }
  return d;
}

function HistoryChart({ past, future, lastYear, selected, onSelect }: { past: { date: string; v: number | null }[]; future: Forecast[]; lastYear: (number | null)[]; selected: string; onSelect: (d: string) => void }) {
  const n = past.length + future.length;
  const actual: (number | null)[] = [...past.map((p) => p.v), ...future.map(() => null)];
  const fc: (number | null)[] = [...past.map(() => null), ...future.map((f) => f.value)];
  const dates = [...past.map((p) => p.date), ...future.map((f) => f.date)];
  const maxV = Math.max(1, ...actual.map((v) => v ?? 0), ...future.map((f) => f.high), ...lastYear.map((v) => v ?? 0));
  const { ceiling, ticks } = niceAxis(maxV * 1.03);
  const xAt = (i: number) => PAD.l + (innerW * i) / (n - 1);
  const yAt = (v: number) => PAD.t + innerH * (1 - Math.min(v, ceiling) / ceiling);
  const fi0 = past.length;
  const band =
    future.map((f, i) => `${i === 0 ? "M" : "L"}${xAt(fi0 + i).toFixed(1)} ${yAt(f.high).toFixed(1)}`).join("") +
    [...future].reverse().map((f, i) => `L${xAt(n - 1 - i).toFixed(1)} ${yAt(f.low).toFixed(1)}`).join("") +
    "Z";
  const divider = (xAt(fi0 - 1) + xAt(fi0)) / 2;
  return (
    <svg viewBox={`0 0 ${CW} ${CH}`} className="mt-3 w-full" role="img" aria-label="Daily sales for the last three weeks and the forecast for the next two weeks, with a range around the forecast">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={CW - PAD.r} y1={yAt(t)} y2={yAt(t)} className="stroke-zinc-200 dark:stroke-zinc-800" />
          <text x={PAD.l - 6} y={yAt(t) + 4} textAnchor="end" fontSize="11" className="fill-zinc-500 dark:fill-zinc-400">{moneyK(t)}</text>
        </g>
      ))}
      {dates.map((d, i) =>
        i % 7 === 0 || i === n - 1 ? (
          <text key={d} x={xAt(i)} y={CH - 8} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} fontSize="11" className="fill-zinc-500 dark:fill-zinc-400">{shortDay(d)}</text>
        ) : null,
      )}
      <line x1={divider} x2={divider} y1={PAD.t} y2={PAD.t + innerH} className="stroke-zinc-400 dark:stroke-zinc-500" strokeDasharray="2 3" />
      <text x={divider + 5} y={PAD.t + 10} fontSize="11" fontWeight="600" className="fill-zinc-600 dark:fill-zinc-300">Forecast &rarr;</text>
      <text x={divider - 5} y={PAD.t + 10} textAnchor="end" fontSize="11" fontWeight="600" className="fill-zinc-600 dark:fill-zinc-300">&larr; Actual</text>
      <path d={lineD(lastYear, xAt, yAt)} fill="none" className="stroke-zinc-300 dark:stroke-zinc-600" strokeWidth="2" />
      <path d={band} fill="#f59e0b" fillOpacity="0.16" />
      <path d={lineD(actual, xAt, yAt)} fill="none" stroke="#059669" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      <path d={lineD(fc, xAt, yAt, fi0)} fill="none" stroke="#d97706" strokeWidth="3" strokeDasharray="7 4" strokeLinejoin="round" strokeLinecap="round" />
      {future.map((f, i) => {
        const x = xAt(fi0 + i);
        const sel = f.date === selected;
        return (
          <g key={f.date} role="button" tabIndex={0} aria-label={`${dayLabel(f.date)} forecast ${money0(f.value)}. Show the factors.`} className="cursor-pointer focus-visible:outline-none" onClick={() => onSelect(f.date)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onSelect(f.date))}>
            <circle cx={x} cy={yAt(f.value)} r="14" fill="transparent" />
            <circle cx={x} cy={yAt(f.value)} r={sel ? 6.5 : 4} fill={sel ? "#d97706" : "#fff"} stroke="#d97706" strokeWidth="2.5" />
            <title>{`${dayLabel(f.date)}: ${money0(f.value)} (${money0(f.low)} to ${money0(f.high)})`}</title>
          </g>
        );
      })}
      {past.map((p, i) =>
        p.v === null ? null : (
          <circle key={p.date} cx={xAt(i)} cy={yAt(p.v)} r="3" fill="#059669">
            <title>{`${dayLabel(p.date)}: ${money0(p.v)}`}</title>
          </circle>
        ),
      )}
    </svg>
  );
}

function HourlyChart({ f }: { f: Forecast }) {
  const hours = f.hourly;
  if (hours.length === 0 || f.value <= 0) return <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">{f.closed ? "Closed this day." : "No forecast for this day yet."}</p>;
  const W = 520;
  const H = 230;
  const P = { l: 44, r: 8, t: 22, b: 26 };
  const iw = W - P.l - P.r;
  const ih = H - P.t - P.b;
  const axis = niceAxis(Math.max(...hours.map((h) => h.sales)) * 1.12, 3);
  const max = axis.ceiling;
  const bw = iw / hours.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full" role="img" aria-label={`Forecast sales by hour for ${dayLabel(f.date)}`}>
      {axis.ticks.map((t) => (
        <g key={t}>
          <line x1={P.l} x2={W - P.r} y1={P.t + ih * (1 - t / max)} y2={P.t + ih * (1 - t / max)} className="stroke-zinc-200 dark:stroke-zinc-800" />
          <text x={P.l - 6} y={P.t + ih * (1 - t / max) + 4} textAnchor="end" fontSize="11" className="fill-zinc-500 dark:fill-zinc-400">{moneyK(t)}</text>
        </g>
      ))}
      {hours.map((h, i) => {
        const bh = (h.sales / max) * ih;
        const x = P.l + i * bw + bw * 0.14;
        return (
          <g key={h.hour}>
            <rect x={x} y={P.t + ih - bh} width={bw * 0.72} height={bh} rx="3" fill="#d97706" fillOpacity="0.85">
              <title>{`${hourShort(h.hour)}: ${money0(h.sales)} (${pct1(h.share)} of the day)`}</title>
            </rect>
            <text x={x + bw * 0.36} y={P.t + ih - bh - 5} textAnchor="middle" fontSize="10.5" className="fill-zinc-700 dark:fill-zinc-300">{moneyK(h.sales)}</text>
            <text x={x + bw * 0.36} y={H - 8} textAnchor="middle" fontSize="11" className="fill-zinc-500 dark:fill-zinc-400">{hourShort(h.hour)}</text>
          </g>
        );
      })}
    </svg>
  );
}

/* ---------- factors ---------- */

function FactorRow({ label, value, detail, tone }: { label: string; value: string; detail: string; tone?: "up" | "down" | "flat" }) {
  const color = tone === "up" ? "text-emerald-700 dark:text-emerald-400" : tone === "down" ? "text-amber-700 dark:text-amber-400" : "text-zinc-900 dark:text-zinc-100";
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-3">
      <span className="font-medium">{label}</span>
      <span className={`text-right font-semibold tabular-nums ${color}`}>{value}</span>
      <span className="col-span-2 text-sm text-zinc-600 dark:text-zinc-400">{detail}</span>
    </li>
  );
}

const toneOf = (x: number): "up" | "down" | "flat" => (x > 1.02 ? "up" : x < 0.98 ? "down" : "flat");

function Factors({ f }: { f: Forecast }) {
  const x = f.factors;
  const rows: React.ReactNode[] = [];
  if (f.closed) {
    return <p className="mt-3 text-sm text-zinc-700 dark:text-zinc-300">{f.notes.join(" ") || "Closed."}</p>;
  }
  if (x.baseline) {
    rows.push(<FactorRow key="b" label={`Recent ${WEEKDAYS[f.weekday]}s`} value={money0(x.baseline.value)} detail={`Weighted average of the last ${x.baseline.weeks} comparable ${WEEKDAYS[f.weekday]}s, newest counting most. Holidays and event days are left out.`} />);
  }
  if (x.holiday) {
    rows.push(
      <FactorRow key="h" label={x.holiday.name} value={x.holiday.ratio === null ? "no history" : `\u00d7${x.holiday.ratio.toFixed(2)}`} tone={x.holiday.ratio === null ? "flat" : toneOf(x.holiday.ratio)}
        detail={x.holiday.ratio === null ? "No earlier year of this holiday on file, so the range is wider." : `Lined up by holiday, not by date: in ${x.holiday.years} prior year${x.holiday.years === 1 ? "" : "s"} it ran ${x.holiday.ratio.toFixed(2)}\u00d7 a normal ${WEEKDAYS[f.weekday]}.`} />,
    );
  } else if (x.seasonality) {
    rows.push(<FactorRow key="s" label="Seasonality" value={`\u00d7${x.seasonality.factor.toFixed(2)}`} tone={toneOf(x.seasonality.factor)} detail={`How this time of year compares with the last month, averaged over ${x.seasonality.years} prior year${x.seasonality.years === 1 ? "" : "s"} (pulled partway toward 1.0 so one odd year can't dominate).`} />);
  }
  if (x.yoy) {
    rows.push(<FactorRow key="y" label="Year-over-year trend" value={signedPct0(x.yoy.factor - 1)} tone={toneOf(x.yoy.factor)} detail={`The last ${x.yoy.days} days versus the same days a year ago. Applied to last year's comparable day (same weekday, 52 weeks back).`} />);
  } else {
    rows.push(<FactorRow key="y" label="Year-over-year trend" value="n/a" tone="flat" detail="Needs a full year of history plus the last few weeks." />);
  }
  if (x.event) rows.push(<FactorRow key="e" label={x.event.names.join(", ")} value={`\u00d7${x.event.factor.toFixed(2)}`} tone={toneOf(x.event.factor)} detail="Impact you entered for this day." />);
  const r = x.reservations;
  if (r) {
    rows.push(
      <FactorRow key="r" label="Reservations booked" value={r.used ? `${Math.round(r.weight * 100)}% weight` : "not used"} tone={r.used && r.paceIndex ? toneOf(r.paceIndex) : "flat"}
        detail={
          r.used && r.expectedFinalCovers !== null && r.typicalFinalCovers !== null
            ? `${r.bookedCovers} covers booked ${r.leadDays === 0 ? "so far today" : `with ${r.leadDays} day${r.leadDays === 1 ? "" : "s"} to go`}; that usually grows to ${Math.round(r.typicalFinalCovers)}, so about ${Math.round(r.expectedFinalCovers)} expected${r.paceIndex ? ` (${signedPct0(r.paceIndex - 1)} vs normal)` : ""}${r.avgCheck ? ` \u00d7 ${money0(r.avgCheck)} average check` : ""} = ${r.estimate !== null ? money0(r.estimate) : "n/a"}. Weighted by how well bookings predicted sales in the past.`
            : (r.reason ?? "Not enough booking history to use.")
        } />,
    );
  } else {
    rows.push(<FactorRow key="r" label="Reservations booked" value="none" tone="flat" detail="No reservations on file for this day. Upload an OpenTable or ProHost export to add the pace signal." />);
  }
  return (
    <>
      <ul className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800">{rows}</ul>
      <div className="mt-2 rounded-xl bg-zinc-50 p-3 text-sm dark:bg-zinc-800/60">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-semibold">Forecast</span>
          <span className="text-lg font-semibold tabular-nums">{money0(f.value)} <span className="text-sm font-normal text-zinc-600 dark:text-zinc-400">({money0(f.low)} to {money0(f.high)}, 80% range)</span></span>
        </div>
        {x.estimates.A !== null && x.estimates.B !== null && (
          <p className="mt-1 text-zinc-600 dark:text-zinc-400">
            Blend: recent level with seasonality {money0(x.estimates.A)} (60%) and last year&apos;s day with the trend {money0(x.estimates.B)} (40%){r?.used ? ", then adjusted by reservation pace" : ""}.
          </p>
        )}
        {f.notes.length > 0 && <p className="mt-1 text-zinc-600 dark:text-zinc-400">{f.notes.join(" ")}</p>}
      </div>
    </>
  );
}

/* ---------- upload ---------- */

type Kind = "sales" | "reservations";
type Pending =
  | { kind: "sales"; fileName: string; text: string; mapping: Record<string, string | null>; parse: SalesParse }
  | { kind: "reservations"; fileName: string; text: string; mapping: Record<string, string | null>; source: ReservationSource | "auto"; parse: ReservationParse };

const MAX_BYTES = 15 * 1024 * 1024;

function parsePending(kind: Kind, text: string, mapping: Record<string, string | null>, source: ReservationSource | "auto"): { sales?: SalesParse; reservations?: ReservationParse } {
  return kind === "sales"
    ? { sales: parseSalesCsv(text, { mapping, today: new Date() }) }
    : { reservations: parseReservationsCsv(text, { mapping, source: source === "auto" ? undefined : source }) };
}

function UploadPanel({ pending, setPending, onApply, busy, message }: { pending: Pending | null; setPending: (p: Pending | null) => void; onApply: () => void; busy: boolean; message: string | null }) {
  const salesInput = useRef<HTMLInputElement>(null);
  const resInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  async function pick(kind: Kind, file: File | undefined) {
    setError(null);
    if (!file) return;
    if (file.size > MAX_BYTES) return setError("That file is over 15 MB.");
    const text = await file.text();
    if (!text.trim()) return setError("That file is empty.");
    const parsed = parsePending(kind, text, {}, "auto");
    if (kind === "sales") setPending({ kind, fileName: file.name, text, mapping: {}, parse: parsed.sales! });
    else setPending({ kind, fileName: file.name, text, mapping: {}, source: "auto", parse: parsed.reservations! });
  }

  function remap(key: string, header: string) {
    if (!pending) return;
    const mapping = { ...pending.mapping, [key]: header === "" ? null : header };
    const source = pending.kind === "reservations" ? pending.source : "auto";
    const parsed = parsePending(pending.kind, pending.text, mapping, source);
    if (pending.kind === "sales") setPending({ ...pending, mapping, parse: parsed.sales! });
    else setPending({ ...pending, mapping, parse: parsed.reservations! });
  }

  function setSource(source: ReservationSource | "auto") {
    if (!pending || pending.kind !== "reservations") return;
    const parsed = parsePending("reservations", pending.text, pending.mapping, source);
    setPending({ ...pending, source, parse: parsed.reservations! });
  }

  const specs: FieldSpec[] = pending?.kind === "sales" ? SALES_FIELDS : RESERVATION_FIELDS;
  const p = pending?.parse;
  const ready = !!p && !p.needsMapping && p.rows.length > 0;

  return (
    <div className="mt-4 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-dashed border-zinc-300 p-4 dark:border-zinc-700">
          <h4 className="font-semibold">Past sales</h4>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">Daily (or hourly) net sales, years back. Square sales summary or item export, Toast-style daily export, or our template.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className={btnPrimary} onClick={() => salesInput.current?.click()}>Choose sales CSV</button>
            <button className={btnSm} onClick={() => download("sales-history-template.csv", SALES_TEMPLATE_CSV)}>Template</button>
            <button className={btnSm} onClick={() => download("sales-hourly-template.csv", SALES_HOURLY_TEMPLATE_CSV)}>Hourly template</button>
          </div>
          <input ref={salesInput} type="file" accept=".csv,text/csv,text/plain" className="sr-only" aria-label="Upload a sales history CSV" onChange={(e) => { void pick("sales", e.target.files?.[0]); e.target.value = ""; }} />
        </div>
        <div className="rounded-xl border border-dashed border-zinc-300 p-4 dark:border-zinc-700">
          <h4 className="font-semibold">OpenTable or ProHost reservations</h4>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">A reservation export with date, time, party size and status (and the created date, if it has one). Guest names, phones and emails are ignored.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className={btnPrimary} onClick={() => resInput.current?.click()}>Choose reservations CSV</button>
            <button className={btnSm} onClick={() => download("reservations-template.csv", RESERVATIONS_TEMPLATE_CSV)}>Template</button>
          </div>
          <input ref={resInput} type="file" accept=".csv,text/csv,text/plain" className="sr-only" aria-label="Upload a reservations CSV" onChange={(e) => { void pick("reservations", e.target.files?.[0]); e.target.value = ""; }} />
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
      {message && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{message}</p>}

      {pending && p && (
        <div className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold">{pending.fileName}</div>
              <div className="text-sm text-zinc-600 dark:text-zinc-400">
                Detected: {"formatLabel" in p ? p.formatLabel : p.sourceLabel} &middot; {p.rows.length.toLocaleString()} of {p.totalRows.toLocaleString()} rows valid
                {p.dateRange ? ` \u00b7 ${shortDay(p.dateRange.from)} ${p.dateRange.from.slice(0, 4)} to ${shortDay(p.dateRange.to)} ${p.dateRange.to.slice(0, 4)}` : ""}
              </div>
            </div>
            <div className="flex gap-2">
              <button className={btnPrimary} disabled={!ready || busy} onClick={onApply}>Use this data</button>
              <button className={btn} onClick={() => setPending(null)}>Cancel</button>
            </div>
          </div>

          {pending.kind === "reservations" && (
            <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-zinc-600 dark:text-zinc-400">Source</span>
              <select className={`${field} max-w-48`} value={pending.source} onChange={(e) => setSource(e.target.value as ReservationSource | "auto")}>
                <option value="auto">Auto-detect</option>
                <option value="opentable">OpenTable</option>
                <option value="prohost">ProHost</option>
                <option value="generic">Generic CSV</option>
              </select>
            </label>
          )}

          {p.needsMapping && (
            <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
              I couldn&apos;t find a column for: {p.missingRequired.join(", ")}. Pick them below.
            </p>
          )}
          {p.warnings.map((w) => (
            <p key={w} className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{w}</p>
          ))}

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
              {specs.map((s) => (
                <label key={s.key} className="flex items-center justify-between gap-2">
                  <span>{s.label}{s.required ? " *" : ""}</span>
                  <select className={`${field} max-w-52`} value={p.mapping[s.key] ?? ""} onChange={(e) => remap(s.key, e.target.value)}>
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
    </div>
  );
}

/* ---------- section ---------- */

export default function SalesForecast({ onDrive, onForecasts, hours }: { onDrive: (d: ForecastDrive | null) => void; onForecasts?: (f: Forecast[] | null) => void; hours?: HoursOfService | null }) {
  const today = useMemo(() => localIso(), []);
  const sample = useMemo(() => generateSampleData({ today, annualSales: 4_200_000 }), [today]);
  const [data, setData] = useState<Dataset>(() => ({ history: sample.history, reservations: sample.reservations, events: sample.events, salesSource: "sample", reservationSource: "sample" }));
  const rawResult = useMemo(() => compute(data, today), [data, today]);
  // Hours of service: closed days forecast nothing and the hourly curve is clipped to open hours.
  const result = useMemo(() => (rawResult && hours ? { ...rawResult, forecasts: rawResult.forecasts.map((f) => applyHoursToForecast(f, hours)) } : rawResult), [rawResult, hours]);
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [drive, setDrive] = useState(false);
  const [tab, setTab] = useState<"factors" | "accuracy">("factors");

  const isSample = data.salesSource === "sample";
  const sel = result ? (result.forecasts.find((f) => f.date === selected) ?? result.forecasts[0]) : null;
  const tonight = result?.forecasts[0] ?? null;

  // Share the forecasts (sample or from the uploaded history) with the schedule section.
  const forecastList = result?.forecasts ?? null;
  useEffect(() => {
    onForecasts?.(forecastList);
  }, [forecastList, onForecasts]);

  // Push (or clear) the forecast that drives the labor demo.
  useEffect(() => {
    if (!drive || !tonight || tonight.closed || tonight.value <= 0) {
      onDrive(null);
      return;
    }
    const byHour = new Map(tonight.hourly.map((h) => [h.hour, h.sales]));
    const shares = Array.from({ length: 11 }, (_, i) => byHour.get(11 + i) ?? 0);
    const base = tonight.factors.baseline?.value;
    const ratio = base && base > 0 ? tonight.value / base : 1;
    onDrive({
      ratio,
      shares,
      byClock: Object.fromEntries(tonight.hourly.map((h) => [h.hour, h.sales])),
      date: tonight.date,
      note: `${dayLabel(tonight.date)} is forecast at ${money0(tonight.value)}, ${Math.round(Math.abs(ratio - 1) * 100) === 0 ? "in line with" : signedPct0(ratio - 1) + " versus"} a normal ${WEEKDAYS[tonight.weekday]}. The sample night is scaled by that much and follows the forecast's hourly shape.`,
    });
  }, [drive, tonight, onDrive]);

  function apply() {
    if (!pending) return;
    if (pending.kind === "sales") {
      const history = buildDailyActuals(pending.parse.rows);
      setData({ history, reservations: [], events: [], salesSource: pending.fileName, reservationSource: "none" });
      setMessage(`Using ${pending.fileName}: ${history.length.toLocaleString()} days of sales. The sample reservations and events were removed because they no longer match your sales.`);
    } else {
      const reservations: ReservationLike[] = pending.parse.rows.map((r) => ({ date: r.date, time: r.time, partySize: r.partySize, status: r.status, bookedAt: r.bookedAt, channel: r.channel }));
      setData((d) => ({ ...d, reservations, reservationSource: pending.fileName }));
      setMessage(`Using ${pending.fileName}: ${reservations.length.toLocaleString()} reservations.`);
    }
    setPending(null);
    setSelected(null);
  }

  function reset() {
    setData({ history: sample.history, reservations: sample.reservations, events: sample.events, salesSource: "sample", reservationSource: "sample" });
    setPending(null);
    setSelected(null);
    setMessage("Back to the sample data.");
  }

  const sampleSalesCsv = useMemo(() => toCsv([["date", "net_sales", "covers", "checks"], ...sample.history.map((d) => [d.date, d.netSales, d.covers ?? "", d.checks ?? ""])]), [sample]);
  const sampleOpenTableCsv = useMemo(() => {
    const status = { seated: "Done", booked: "Confirmed", cancelled: "Cancelled", no_show: "No Show" } as const;
    const rows = sample.reservations.map((r, i) => [
      `OT${String(100000 + i)}`,
      r.date,
      r.time,
      r.partySize,
      status[r.status],
      (r.bookedAt ?? "").replace("T", " "),
      r.channel ?? "",
    ]);
    return toCsv([["Confirmation Number", "Reservation Date", "Scheduled Time", "Party Size", "Status", "Created Date", "Origin"], ...rows]);
  }, [sample]);

  return (
    <section id="sales-forecast" className="mb-10 scroll-mt-4 space-y-6" aria-labelledby="sf-h">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="sf-h" className="text-2xl font-bold tracking-tight sm:text-3xl">Sales forecast</h2>
          {isSample && <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-950 dark:text-amber-300">Sample data</span>}
        </div>
        <p className="mt-2 max-w-3xl text-zinc-600 dark:text-zinc-400">
          Upload past sales and your OpenTable or ProHost reservations, and the tracker predicts each day&apos;s sales (and each hour of tonight) from your own history: recent weeks, this time of year in past years, holidays matched by holiday, and how full the book is right now. That forecast is what labor is measured against.
        </p>
        <p className="mt-2 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
          {isSample ? (
            <>The numbers below are <strong>made up</strong>: three years of generated daily sales for a casual-dining restaurant doing about ${((result?.yearTotal ?? 5_000_000) / 1_000_000).toFixed(1)}M a year, plus generated reservations. Nothing is real, and accuracy on sample data says nothing about your restaurant. </>
          ) : (
            <>Using <strong>your sales file</strong> ({data.salesSource}). </>
          )}
          Everything runs in your browser; files you pick are not uploaded anywhere.
        </p>
      </div>

      {!result || !sel || !tonight ? (
        <div className={card}>No sales history loaded.</div>
      ) : (
        <>
          {result.stale && (
            <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
              Your sales data ends {dayLabel(result.stale)}, so the forecast starts the next day ({dayLabel(result.asOf)}) rather than today.
            </p>
          )}

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric label={`${result.asOf === today ? "Tonight" : dayLabel(result.asOf)} forecast`} value={tonight.closed ? "Closed" : money0(tonight.value)} detail={tonight.closed ? tonight.notes[0] : `${money0(tonight.low)} to ${money0(tonight.high)} \u00b7 ${tonight.confidence} confidence`} />
            <Metric label="Covers and check" value={tonight.covers ? `${Math.round(tonight.covers)} covers` : "\u2014"} detail={tonight.avgCheck ? `${money0(tonight.avgCheck)} average check` : "Add covers to your sales file to see this"} />
            <Metric label="Reservation pace" value={tonight.factors.reservations?.used && tonight.factors.reservations.paceIndex ? signedPct0(tonight.factors.reservations.paceIndex - 1) : "\u2014"} detail={tonight.factors.reservations ? `${tonight.factors.reservations.bookedCovers} covers booked${tonight.factors.reservations.used ? " vs a normal night" : ""}` : "No reservations on file"} tone={tonight.factors.reservations?.used && tonight.factors.reservations.paceIndex ? (tonight.factors.reservations.paceIndex >= 1 ? "success" : "warning") : undefined} />
            <Metric label="Back-test error (MAPE)" value={result.accuracy?.mape != null ? pct1(result.accuracy.mape) : "\u2014"} detail={result.accuracy?.lift != null ? `${Math.round(result.accuracy.lift * 100)}% better than \u201csame day last week\u201d` : "Needs more history"} tone={result.accuracy?.mape != null ? (result.accuracy.mape < 0.1 ? "success" : "warning") : undefined} />
          </div>

          <div className={card}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-lg font-semibold">History and the next two weeks</h3>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">Click a forecast dot to see why</span>
            </div>
            <HistoryChart past={result.past} future={result.forecasts} lastYear={result.lastYear} selected={sel.date} onSelect={setSelected} />
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              <li className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-5 bg-emerald-600" />Actual</li>
              <li className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-amber-600" />Forecast</li>
              <li className="flex items-center gap-1.5"><span className="inline-block h-3 w-5 rounded-sm bg-amber-500/20" />80% range</li>
              <li className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-5 bg-zinc-300 dark:bg-zinc-600" />Same days last year</li>
            </ul>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm" style={{ minWidth: "34rem" }}>
                <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  <tr><th className="py-2 pr-3 text-left font-medium">Day</th><th className="py-2 pr-3 text-right font-medium">Forecast</th><th className="py-2 pr-3 text-right font-medium">Range</th><th className="py-2 pr-3 text-right font-medium">Bookings</th><th className="py-2 text-left font-medium">Why</th></tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {result.forecasts.map((f) => (
                    <tr key={f.date} className={f.date === sel.date ? "bg-amber-50 dark:bg-amber-950/30" : ""}>
                      <td className="py-1.5 pr-3 font-medium"><button className="text-left hover:underline focus-visible:outline-2 focus-visible:outline-emerald-600" onClick={() => setSelected(f.date)}>{dayLabel(f.date)}</button></td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{f.closed ? "Closed" : money0(f.value)}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums text-zinc-500 dark:text-zinc-400">{f.closed ? "" : `${moneyK(f.low)}\u2013${moneyK(f.high)}`}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{f.factors.reservations ? `${f.factors.reservations.bookedCovers}` : "\u2014"}</td>
                      <td className="py-1.5 text-zinc-600 dark:text-zinc-400">{f.factors.holiday?.name ?? f.factors.event?.names[0] ?? (weekdayOf(f.date) >= 5 ? "Weekend" : "")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className={card}>
              <h3 className="text-lg font-semibold">{sel.date === tonight.date && result.asOf === today ? "Tonight" : dayLabel(sel.date)} by the hour</h3>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                {sel.curveSource === "history" ? "Shaped by your own hourly sales on recent comparable days." : "Using a typical casual-dining shape. Upload hourly sales to learn yours."}
              </p>
              <HourlyChart f={sel} />
              {sel.dayparts.length > 0 && sel.value > 0 && (
                <ul className="mt-3 flex flex-wrap gap-2 text-sm">
                  {sel.dayparts.map((d) => (
                    <li key={d.name} className="rounded-full bg-zinc-100 px-3 py-1 tabular-nums dark:bg-zinc-800">{d.name} {money0(d.sales)} <span className="text-zinc-500 dark:text-zinc-400">({Math.round(d.share * 100)}%)</span></li>
                  ))}
                </ul>
              )}
            </div>

            <div className={card}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold">{tab === "factors" ? `Why ${dayLabel(sel.date)}` : "How accurate is it?"}</h3>
                <Segmented<"factors" | "accuracy"> label="Detail" options={[{ value: "factors", label: "Factors" }, { value: "accuracy", label: "Accuracy" }]} value={tab} onChange={setTab} />
              </div>
              {tab === "factors" ? (
                <Factors f={sel} />
              ) : result.accuracy ? (
                <div>
                  <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                    Back-test: each of the last {result.accuracy.n} open days was forecast the day before using only what was known then, and scored against what happened.
                  </p>
                  <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                    {[
                      ["Average error (MAPE)", result.accuracy.mape != null ? pct1(result.accuracy.mape) : "\u2014"],
                      ["\u201cSame day last week\u201d error", result.accuracy.naiveMape != null ? pct1(result.accuracy.naiveMape) : "\u2014"],
                      ["Better than that by", result.accuracy.lift != null ? `${Math.round(result.accuracy.lift * 100)}%` : "\u2014"],
                      ["Inside the 80% range", result.accuracy.coverage != null ? `${Math.round(result.accuracy.coverage * 100)}% of days` : "\u2014"],
                      ["Bias", result.accuracy.bias != null ? `${result.accuracy.bias >= 0 ? "+" : ""}${(result.accuracy.bias * 100).toFixed(1)}%` : "\u2014"],
                      ["Error without holidays", result.accuracy.mapeExcludingHolidays != null ? pct1(result.accuracy.mapeExcludingHolidays) : "\u2014"],
                    ].map(([k, v]) => (
                      <div key={k} className="rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/60"><dt className="text-xs text-zinc-500 dark:text-zinc-400">{k}</dt><dd className="mt-0.5 text-lg font-semibold tabular-nums">{v}</dd></div>
                    ))}
                  </dl>
                  <h4 className="mt-4 text-sm font-semibold">Error by weekday</h4>
                  <ul className="mt-2 space-y-1.5">
                    {[...result.accuracy.byWeekday].sort((a, b) => a.weekday - b.weekday).map((w) => (
                      <li key={w.weekday} className="grid grid-cols-[2.5rem_minmax(0,1fr)_3.5rem] items-center gap-2 text-sm">
                        <span>{WEEKDAYS[w.weekday]}</span>
                        <span className="h-2 rounded-full bg-zinc-100 dark:bg-zinc-800"><span className="block h-2 rounded-full bg-amber-500" style={{ width: `${Math.min(100, ((w.mape ?? 0) / 0.15) * 100)}%` }} /></span>
                        <span className="text-right tabular-nums">{w.mape != null ? pct1(w.mape) : "\u2014"}</span>
                      </li>
                    ))}
                  </ul>
                  {isSample && <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">These figures are from generated sample data. Your own accuracy depends on how regular your business is. Upload your history to measure it.</p>}
                </div>
              ) : (
                <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">Not enough history to back-test yet. It needs a few months of sales.</p>
              )}
            </div>
          </div>

          <div className={card}>
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-emerald-600" checked={drive} onChange={(e) => setDrive(e.target.checked)} />
              <span>
                <span className="font-semibold">Use this forecast in the labor demo below</span>
                <span className="mt-0.5 block text-sm text-zinc-600 dark:text-zinc-400">
                  Sample Bistro&apos;s night is scaled by how {tonight.closed ? "this day compares" : `${dayLabel(tonight.date)} compares`} with a normal {WEEKDAYS[tonight.weekday]} and follows the forecast&apos;s hourly shape, so a forecast-busy night shows up as projected sales (and understaffing) there.
                </span>
              </span>
            </label>
          </div>
        </>
      )}

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-semibold">Upload your own history</h3>
          {!isSample || data.reservationSource !== "sample" ? <button className={btnSm} onClick={reset}>Reset to sample data</button> : null}
        </div>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Currently using: sales <strong>{isSample ? "sample data" : data.salesSource}</strong>
          {result ? ` (${result.days.toLocaleString()} days, ${result.first.slice(0, 4)}\u2013${result.last.slice(0, 4)})` : ""}, reservations <strong>{data.reservationSource === "sample" ? "sample data" : data.reservationSource === "none" ? "none" : data.reservationSource}</strong>.
        </p>
        <UploadPanel pending={pending} setPending={setPending} onApply={apply} busy={false} message={message} />
        <div className="mt-4 rounded-xl bg-zinc-50 p-4 text-sm dark:bg-zinc-800/60">
          <div className="font-medium">No export handy? Try the sample files.</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className={btn} onClick={() => download("sample-opentable-reservations.csv", sampleOpenTableCsv)}>Sample OpenTable reservations</button>
            <button className={btn} onClick={() => download("sample-sales-history.csv", sampleSalesCsv)}>Sample 3-year sales history</button>
          </div>
          <p className="mt-2 text-zinc-600 dark:text-zinc-400">
            Both are generated, contain no guest names or contact details, and are labeled sample data. Download one, then upload it above to watch the import and column mapping work.
          </p>
        </div>
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer font-medium">What formats are supported, and how sure are we?</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-zinc-700 dark:text-zinc-300">
            <li><strong>Our templates:</strong> certain.</li>
            <li><strong>Square</strong> sales summary and item exports: high confidence (published column names).</li>
            <li><strong>OpenTable</strong>: medium. OpenTable doesn&apos;t publish its report columns, so columns are matched by common names (Reservation Date, Party Size, Status, Created Date, Origin) and the mapping step covers the rest.</li>
            <li><strong>ProHost</strong>: low. There is no public export documentation, so it is read as a generic reservation CSV through the same column mapping. A real export would let us tighten this.</li>
            <li><strong>Toast</strong> daily exports: medium-low.</li>
          </ul>
        </details>
      </div>
    </section>
  );
}
