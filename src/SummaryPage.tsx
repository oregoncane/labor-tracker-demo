/**
 * The shareable one-page shift summary. Everything it shows comes from the snapshot in the URL hash
 * (#/summary/<lz-string>), so the page works on any static host and a copied link reproduces it.
 * Shared verbatim by labor-tracker-demo and churrasco-labor-tracker-demo.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { buildShiftSummary, encodeSnapshot, SUMMARY_ROUTE, type LaborBudget, type PeriodSummary, type ShiftSnapshot, type ShiftSummary, type Tone } from "./lib/shift-summary";

const money = (n: number) => (n < 0 ? "-" : "") + "$" + Math.round(Math.abs(n)).toLocaleString("en-US");
const signedMoney = (n: number) => (n > 0 ? "+" : n < 0 ? "-" : "±") + "$" + Math.round(Math.abs(n)).toLocaleString("en-US");
const pct = (f: number) => (f * 100).toFixed(1) + "%";
const signedPct = (f: number) => (f > 0 ? "+" : f < 0 ? "-" : "") + (Math.abs(f) * 100).toFixed(1) + "%";
const hrs = (n: number) => {
  const r = Math.round(Math.abs(n) * 10) / 10;
  return (n < 0 ? "-" : "") + (Number.isInteger(r) ? r : r.toFixed(1)) + (r === 1 ? " hr" : " hrs");
};
const signedHrs = (n: number) => (n > 0 ? "+" : n === 0 ? "±" : "") + hrs(n);

const card = "rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-5 dark:border-zinc-800 dark:bg-zinc-900 print:break-inside-avoid print:rounded-none print:border-zinc-300 print:p-3 print:shadow-none";
const btn = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 transition hover:bg-zinc-50 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700";
const btnPrimary = "inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";
const toneText: Record<Tone, string> = {
  success: "text-emerald-700 dark:text-emerald-400 print:text-emerald-800",
  warning: "text-amber-700 dark:text-amber-400 print:text-amber-800",
  danger: "text-red-700 dark:text-red-400 print:text-red-800",
};
const toneDot: Record<Tone, string> = { success: "bg-emerald-500", warning: "bg-amber-500", danger: "bg-red-500" };

function Kpi({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: Tone }) {
  return (
    <div className={card}>
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${tone ? toneText[tone] : ""}`}>{value}</div>
      {detail && <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{detail}</div>}
    </div>
  );
}

/** Forecast vs actual bars by hour. Future hours show the forecast only. */
function MiniChart({ title, labels, forecast, actual, format }: { title: string; labels: string[]; forecast: number[]; actual: (number | null)[]; format: (n: number) => string }) {
  const W = 560;
  const H = 150;
  const pad = { l: 8, r: 8, t: 10, b: 22 };
  const max = Math.max(1, ...forecast, ...actual.map((a) => a ?? 0));
  const slot = (W - pad.l - pad.r) / labels.length;
  const bw = Math.max(3, Math.min(14, slot * 0.34));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const alt = `${title}: ` + labels.map((l, i) => `${l} forecast ${format(forecast[i])}${actual[i] === null ? "" : `, actual ${format(actual[i]!)}`}`).join("; ");
  return (
    <figure>
      <figcaption className="text-sm font-semibold">{title}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 w-full" role="img" aria-label={alt}>
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="stroke-zinc-300 dark:stroke-zinc-700" />
        {labels.map((l, i) => {
          const cx = pad.l + slot * (i + 0.5);
          const a = actual[i];
          const over = a !== null && a >= forecast[i];
          return (
            <g key={i}>
              <rect x={cx - bw - 1} y={y(forecast[i])} width={bw} height={H - pad.b - y(forecast[i])} rx="2" className="fill-zinc-300 dark:fill-zinc-600">
                <title>{`${l} forecast ${format(forecast[i])}`}</title>
              </rect>
              {a !== null && (
                <rect x={cx + 1} y={y(a)} width={bw} height={H - pad.b - y(a)} rx="2" className={over ? "fill-emerald-600" : "fill-amber-500"}>
                  <title>{`${l} actual ${format(a)}`}</title>
                </rect>
              )}
              {(labels.length <= 8 || i % 2 === 0) && (
                <text x={cx} y={H - 6} textAnchor="middle" className="fill-zinc-500 text-[11px]">{l}</text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
        <span><span className="mr-1 inline-block h-2 w-3 rounded-sm bg-zinc-300 align-middle dark:bg-zinc-600" />Forecast</span>
        <span><span className="mr-1 inline-block h-2 w-3 rounded-sm bg-emerald-600 align-middle" />Actual at/over</span>
        <span><span className="mr-1 inline-block h-2 w-3 rounded-sm bg-amber-500 align-middle" />Actual under</span>
      </div>
    </figure>
  );
}

function Table({ head, rows, foot, min = "34rem" }: { head: string[]; rows: (string | number)[][]; foot?: (string | number)[]; min?: string }) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full text-sm print:text-xs" style={{ minWidth: min }}>
        <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          <tr>{head.map((h, i) => <th key={h} className={`py-1.5 pr-3 font-medium ${i === 0 ? "text-left" : "text-right"}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {rows.map((r, ri) => (
            <tr key={ri}>{r.map((c, ci) => <td key={ci} className={`py-1.5 pr-3 tabular-nums ${ci === 0 ? "text-left font-medium" : "text-right"}`}>{c}</td>)}</tr>
          ))}
        </tbody>
        {foot && (
          <tfoot className="border-t border-zinc-300 font-semibold dark:border-zinc-700">
            <tr>{foot.map((c, ci) => <td key={ci} className={`py-1.5 pr-3 tabular-nums ${ci === 0 ? "text-left" : "text-right"}`}>{c}</td>)}</tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

const field = "w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm tabular-nums dark:border-zinc-700 dark:bg-zinc-800";

function PeriodCard({ p }: { p: PeriodSummary }) {
  const name = p.id === "wtd" ? "Week to date" : "Month to date";
  const sTone: Tone = p.sales.varPct >= 0 ? "success" : p.sales.varPct > -0.08 ? "warning" : "danger";
  const lTone: Tone = p.labor.varAmt <= 0 ? "success" : p.labor.varAmt <= p.labor.budget * 0.05 ? "warning" : "danger";
  const pTone: Tone = p.labor.projected <= p.labor.projectedBudget ? "success" : "warning";
  const of = (n: number) => (p.sales.toDate > 0 ? pct(n / p.sales.toDate) : "—");
  const row = "flex items-baseline justify-between gap-3 py-1";
  return (
    <div className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold">{name}</h3>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">{p.label} · day {p.daysElapsed} of {p.daysTotal}{p.todayProjected ? " · today at projected close" : ""}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <div>
          <div className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">Sales</div>
          <div className="text-lg font-semibold tabular-nums">{money(p.sales.toDate)}</div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Forecast {money(p.sales.forecastToDate)}</div>
          <div className={`text-xs font-medium tabular-nums ${toneText[sTone]}`}>{signedMoney(p.sales.varAmt)} · {signedPct(p.sales.varPct)}</div>
        </div>
        {p.guests ? (
          <div>
            <div className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">Guests</div>
            <div className="text-lg font-semibold tabular-nums">{p.guests.toDate.toLocaleString("en-US")}</div>
            <div className="text-xs text-zinc-500 dark:text-zinc-400">Forecast {p.guests.forecastToDate.toLocaleString("en-US")}</div>
            <div className={`text-xs font-medium tabular-nums ${toneText[p.guests.varPct >= 0 ? "success" : p.guests.varPct > -0.08 ? "warning" : "danger"]}`}>{(p.guests.varAmt > 0 ? "+" : "") + p.guests.varAmt.toLocaleString("en-US")} · {signedPct(p.guests.varPct)}</div>
          </div>
        ) : (
          <div>
            <div className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">Labor %</div>
            <div className={`text-lg font-semibold tabular-nums ${toneText[lTone]}`}>{pct(p.labor.pct)}</div>
            <div className="text-xs text-zinc-500 dark:text-zinc-400">Budget {pct(p.labor.budgetPct)}</div>
          </div>
        )}
      </div>
      <div className="mt-3 divide-y divide-zinc-100 text-sm tabular-nums dark:divide-zinc-800">
        <div className={row}><span>Hourly</span><span>{money(p.labor.hourly)} <span className="text-zinc-500">· {of(p.labor.hourly)}</span></span></div>
        <div className={row}><span>Manager</span><span>{money(p.labor.manager)} <span className="text-zinc-500">· {of(p.labor.manager)}</span></span></div>
        <div className={row}><span>Training</span><span>{money(p.labor.training)} <span className="text-zinc-500">· {of(p.labor.training)}</span></span></div>
        <div className={`${row} font-semibold`}><span>All-in labor</span><span className={toneText[lTone]}>{money(p.labor.total)} · {pct(p.labor.pct)}</span></div>
        <div className={row}><span>Budget to date</span><span>{money(p.labor.budget)} · {pct(p.labor.budgetPct)}</span></div>
        <div className={row}><span>Variance</span><span className={`font-medium ${toneText[lTone]}`}>{signedMoney(p.labor.varAmt)} {p.labor.varAmt > 0 ? "over" : "under"}</span></div>
      </div>
      <p className="mt-3 rounded-lg bg-zinc-50 p-2.5 text-xs text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300 print:bg-white print:p-0">
        <strong>At this pace:</strong> {money(p.sales.projected)} sales (forecast {money(p.sales.forecastTotal)}){p.guests ? `, ${p.guests.projected.toLocaleString("en-US")} guests` : ""}; labor {money(p.labor.projected)} ({pct(p.labor.projectedPct)}) vs <span className={toneText[pTone]}>{money(p.labor.projectedBudget)} budget</span>.
      </p>
    </div>
  );
}

function dateLabel(iso: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export default function SummaryPage({ snapshot, backHref, backLabel }: { snapshot: ShiftSnapshot | null; backHref: string; backLabel: string }) {
  const [notes, setNotes] = useState(snapshot?.notes ?? "");
  const [budget, setBudget] = useState<LaborBudget>(snapshot?.laborBudget ?? { mode: "pct", pct: snapshot?.targetPct ?? 0.3 });
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const s: ShiftSummary | null = useMemo(() => (snapshot ? buildShiftSummary({ ...snapshot, laborBudget: budget }) : null), [snapshot, budget]);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  // Keep the notes in the link, so Copy link / Share include them.
  const withNotes = (): ShiftSnapshot | null => (snapshot ? { ...snapshot, laborBudget: budget, ...(notes.trim() ? { notes: notes.trim() } : { notes: undefined }) } : null);
  const currentUrl = () => {
    const snap = withNotes();
    return snap ? `${location.href.replace(/#.*$/, "")}${SUMMARY_ROUTE}${encodeSnapshot(snap)}` : location.href;
  };
  useEffect(() => {
    if (!snapshot) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => history.replaceState(null, "", currentUrl()), 400);
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, budget]);

  useEffect(() => {
    if (s) document.title = `Shift summary · ${s.snapshot.restaurant} · ${s.snapshot.dayLabel ?? s.snapshot.date}`;
  }, [s]);

  const copy = async () => {
    const url = currentUrl();
    try {
      await navigator.clipboard.writeText(url);
      setCopied("Link copied");
    } catch {
      window.prompt("Copy this link:", url);
      setCopied(null);
    }
    window.setTimeout(() => setCopied(null), 2500);
  };
  const share = async () => {
    const url = currentUrl();
    try {
      await navigator.share({ title: document.title, text: s?.narrative.slice(0, 180), url });
    } catch {
      /* cancelled */
    }
  };

  if (!s) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-2xl font-bold">This summary link is incomplete</h1>
        <p className="mt-3 text-zinc-600 dark:text-zinc-400">The link may have been cut off when it was copied. Ask for it again, or make a new one from the demo.</p>
        <a href={backHref} className={`${btnPrimary} mt-6`}>{backLabel}</a>
      </main>
    );
  }

  const snap = s.snapshot;
  const isChurrasco = snap.kind === "churrasco";
  const labels = s.hours.map((h) => h.label);
  const salesVarTone: Tone = s.sales.variancePct >= 0 ? "success" : s.sales.variancePct > -0.08 ? "warning" : "danger";
  const laborTone: Tone = s.labor.actualPct <= s.labor.targetPct ? "success" : s.labor.actualPct <= s.labor.targetPct + 0.02 ? "warning" : "danger";
  const deptRows = s.departments.filter((d) => d.schedHours || d.actualHours);
  const tot = (f: (d: (typeof deptRows)[number]) => number) => deptRows.reduce((a, d) => a + f(d), 0);

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 print:bg-white print:text-black">
      <style>{`@media print { @page { size: letter; margin: 0.45in; } html, body { background: #fff !important; } }`}</style>
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 print:hidden">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-3">
          <a href={backHref} className="text-sm font-medium text-emerald-700 hover:underline dark:text-emerald-400">&larr; {backLabel}</a>
          <div className="flex flex-wrap gap-2">
            <button className={btnPrimary} onClick={copy}>{copied ?? "Copy link"}</button>
            {canShare && <button className={btn} onClick={share}>Share</button>}
            <button className={btn} onClick={() => window.print()}>Print / Save as PDF</button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-4 px-4 py-6 sm:space-y-5 sm:py-8 print:max-w-none print:space-y-2 print:p-0">
        <section>
          <div className="text-xs font-semibold uppercase tracking-widest text-emerald-700 dark:text-emerald-400 print:text-emerald-800">Shift summary</div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight sm:text-3xl print:text-2xl">{snap.restaurant}</h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400 print:text-zinc-700">
            {[snap.dayLabel && !dateLabel(snap.date).includes(snap.dayLabel) ? snap.dayLabel : null, dateLabel(snap.date)].filter(Boolean).join(" · ")} · {s.asOf}
            {snap.scenario ? ` · ${snap.scenario}` : ""}
          </p>
        </section>

        <section className={`${card} border-emerald-200 bg-emerald-50/60 dark:border-emerald-900 dark:bg-emerald-950/30 print:bg-white`} aria-label="Summary">
          <p className="text-sm leading-relaxed sm:text-base print:text-sm">{s.narrative}</p>
        </section>

        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4 print:grid-cols-4 print:gap-2" aria-label="Key numbers">
          <Kpi label={s.closed ? "Sales" : "Sales to date"} value={money(s.sales.actualToDate)} detail={`Forecast ${money(s.closed ? s.sales.forecastTotal : s.sales.forecastToDate)} · ${signedPct(s.sales.variancePct)}`} tone={salesVarTone} />
          {s.guests ? (
            <Kpi label={s.closed ? "Guests" : "Guests to date"} value={s.guests.actualToDate.toLocaleString("en-US")} detail={`Forecast ${(s.closed ? s.guests.forecastTotal : s.guests.forecastToDate).toLocaleString("en-US")} · ${signedPct(s.guests.variancePct)}`} tone={s.guests.variancePct >= 0 ? "success" : "warning"} />
          ) : (
            <Kpi label="Labor $" value={money(s.labor.actualCost)} detail={`Scheduled ${money(s.labor.schedCost)}`} />
          )}
          <Kpi label={isChurrasco && s.dayView ? "Labor % (all-in)" : "Labor %"} value={pct(s.labor.actualPct)} detail={`Target ${pct(s.labor.targetPct)} · Scheduled ${pct(s.labor.schedPct)}`} tone={laborTone} />
          <Kpi label="Sales per labor hour" value={money(s.labor.splh)} detail={`Scheduled ${money(s.labor.schedSplh)} · ${hrs(s.labor.actualHours)} worked`} />
        </section>

        {s.dayView && (
          <section className={`${card} flex flex-wrap items-baseline gap-x-4 gap-y-1`} aria-label="Day labor versus all-in">
            <span className="text-sm">
              <span className="text-zinc-500 dark:text-zinc-400">Day labor (excl. mgmt &amp; training)</span> <strong className="tabular-nums">{pct(s.dayView.pct)}</strong>
            </span>
            <span className="text-zinc-300 dark:text-zinc-600" aria-hidden>|</span>
            <span className="text-sm">
              <span className="text-zinc-500 dark:text-zinc-400">All-in</span> <strong className="tabular-nums">{pct(s.labor.actualPct)}</strong>
            </span>
            <span className="w-full text-xs text-zinc-500 dark:text-zinc-400">
              Management and training ({money(s.dayView.excludedCost)}, {hrs(s.dayView.excludedHours)}) are left out of the day view but always counted in the weekly and monthly labor cost.
            </span>
          </section>
        )}

        <section className={`${card} grid gap-5 ${s.guests ? "md:grid-cols-2 print:grid-cols-2" : ""}`} aria-label="Hourly">
          <MiniChart title="Sales vs forecast by hour" labels={labels} forecast={s.hours.map((h) => h.forecastSales)} actual={s.hours.map((h) => h.actualSales)} format={money} />
          {s.guests && (
            <MiniChart title="Guests vs forecast by hour" labels={labels} forecast={s.hours.map((h) => h.forecastGuests ?? 0)} actual={s.hours.map((h) => (h.actualGuests === undefined ? null : h.actualGuests))} format={(n) => String(Math.round(n))} />
          )}
        </section>

        <section className={card} aria-labelledby="sum-labor">
          <h2 id="sum-labor" className="text-base font-semibold">Labor vs schedule</h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {s.closed ? "Actual = the schedule after send-home and call-in actions." : `Actual = hours worked so far plus the plan through ${snap.closeLabel}, after actions.`} {snap.otRule ? `Overtime: ${snap.otRule}` : `Time-and-a-half after ${snap.otAfterHours ?? 8} hours.`}
          </p>
          <Table
            head={["Department", "Sched hrs", "Actual hrs", "Var", "Sched $", "Actual $", "Var", "OT"]}
            rows={deptRows.map((d) => [d.label, hrs(d.schedHours), hrs(d.actualHours), signedHrs(d.actualHours - d.schedHours), money(d.schedCost), money(d.actualCost), signedMoney(d.actualCost - d.schedCost), d.otHours ? `${hrs(d.otHours)} · ${money(d.otCost)}` : "—"])}
            foot={["Total", hrs(tot((d) => d.schedHours)), hrs(tot((d) => d.actualHours)), signedHrs(tot((d) => d.actualHours - d.schedHours)), money(tot((d) => d.schedCost)), money(tot((d) => d.actualCost)), signedMoney(tot((d) => d.actualCost - d.schedCost)), s.labor.otHours ? `${hrs(s.labor.otHours)} · ${money(s.labor.otCost)}` : "—"]}
          />
        </section>

        <section className={`${card} print:break-inside-auto`} aria-labelledby="sum-react">
          <h2 id="sum-react" className="text-base font-semibold">How we reacted</h2>
          {s.timeline.length === 0 ? (
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">No alerts fired and no one was sent home or called in.</p>
          ) : (
            <ol className="mt-3 space-y-3 border-l-2 border-zinc-200 pl-4 dark:border-zinc-700">
              {s.timeline.map((t, i) => (
                <li key={i} className="relative">
                  <span className={`absolute -left-[1.4rem] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-zinc-900 ${t.type === "flag" ? toneDot[t.tone] : t.dollars < 0 ? "bg-emerald-600" : "bg-sky-600"}`} aria-hidden />
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{t.at} · {t.type === "flag" ? "Alert" : t.kind === "send-home" ? "Sent home" : "Called in"}</div>
                  {t.type === "flag" ? (
                    <>
                      <div className={`font-medium ${toneText[t.tone]}`}>{t.title}</div>
                      {t.detail && <div className="text-sm text-zinc-600 dark:text-zinc-400">{t.detail}</div>}
                    </>
                  ) : (
                    <div className="text-sm">
                      <strong>{t.who}</strong>{t.role && t.role !== t.who ? ` (${t.role})` : ""} {t.kind === "send-home" ? "sent home" : "called in"} at {t.at}:{" "}
                      <span className={t.dollars < 0 ? toneText.success : toneText.warning}>{signedHrs(t.hours)} · {signedMoney(t.dollars)}</span>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          <div className="mt-4 grid gap-2 rounded-xl bg-zinc-50 p-3 text-sm sm:grid-cols-3 dark:bg-zinc-800/60 print:bg-white print:ring-1 print:ring-zinc-300">
            <div><div className="text-xs text-zinc-500 dark:text-zinc-400">Without these actions</div><div className="font-semibold tabular-nums">{pct(s.outcome.withoutPct)} · {money(s.outcome.withoutCost)}</div></div>
            <div><div className="text-xs text-zinc-500 dark:text-zinc-400">{s.closed ? "Actual" : "Projected"}</div><div className="font-semibold tabular-nums">{pct(s.outcome.actualPct)} · {money(s.outcome.actualCost)}</div></div>
            <div><div className="text-xs text-zinc-500 dark:text-zinc-400">{s.outcome.savedCost >= 0 ? "Saved" : "Added"}</div><div className={`font-semibold tabular-nums ${s.outcome.savedCost > 0 ? toneText.success : s.outcome.savedCost < 0 ? toneText.warning : ""}`}>{money(Math.abs(s.outcome.savedCost))} · {hrs(Math.abs(s.outcome.savedHours))}</div></div>
          </div>
        </section>

        {s.periods.length > 0 && (
          <section aria-labelledby="sum-periods" className="space-y-3 print:break-inside-avoid">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="sum-periods" className="text-base font-semibold">Week to date &amp; month to date</h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">Labor against budget with manager and training always included; sales{isChurrasco ? " and guests" : ""} against forecast; pace projection to the end of the week and month.</p>
              </div>
              <div className="flex flex-wrap items-end gap-2 text-sm print:hidden" role="group" aria-label="Labor budget">
                <label>
                  <span className="mb-0.5 block text-xs text-zinc-500 dark:text-zinc-400">Labor budget</span>
                  <select
                    className={field}
                    value={budget.mode}
                    onChange={(e) => {
                      if (e.target.value === budget.mode) return;
                      if (e.target.value === "dollars") {
                        const w = s.periods.find((p) => p.id === "wtd")?.labor.projectedBudget ?? 0;
                        const m = s.periods.find((p) => p.id === "mtd")?.labor.projectedBudget ?? 0;
                        setBudget({ mode: "dollars", week: Math.round(w / 100) * 100, month: Math.round(m / 100) * 100 });
                      } else setBudget({ mode: "pct", pct: snap.targetPct });
                    }}
                  >
                    <option value="pct">% of sales</option>
                    <option value="dollars">$ per week / month</option>
                  </select>
                </label>
                {budget.mode === "pct" ? (
                  <label className="w-24">
                    <span className="mb-0.5 block text-xs text-zinc-500 dark:text-zinc-400">% of sales</span>
                    <input type="number" step="0.5" min="1" max="100" className={field} value={Math.round(budget.pct * 1000) / 10} onChange={(e) => { const v = Number(e.target.value); if (v > 0 && v <= 100) setBudget({ mode: "pct", pct: v / 100 }); }} />
                  </label>
                ) : (
                  <>
                    <label className="w-28">
                      <span className="mb-0.5 block text-xs text-zinc-500 dark:text-zinc-400">Week $</span>
                      <input type="number" step="100" min="0" className={field} value={budget.week} onChange={(e) => { const v = Number(e.target.value); if (v >= 0) setBudget({ ...budget, week: v }); }} />
                    </label>
                    <label className="w-28">
                      <span className="mb-0.5 block text-xs text-zinc-500 dark:text-zinc-400">Month $</span>
                      <input type="number" step="500" min="0" className={field} value={budget.month} onChange={(e) => { const v = Number(e.target.value); if (v >= 0) setBudget({ ...budget, month: v }); }} />
                    </label>
                  </>
                )}
              </div>
              <p className="hidden text-xs print:block">Labor budget: {budget.mode === "pct" ? `${pct(budget.pct)} of sales` : `${money(budget.week)} a week, ${money(budget.month)} a month (prorated by forecast sales)`}</p>
            </div>
            <div className="grid gap-3 md:grid-cols-2 print:grid-cols-2">
              {s.periods.map((p) => <PeriodCard key={p.id} p={p} />)}
            </div>
          </section>
        )}

        <section className={`${card} ${notes.trim() ? "" : "print:hidden"}`} aria-labelledby="sum-notes">
          <h2 id="sum-notes" className="text-base font-semibold">Manager notes</h2>
          <textarea
            id="manager-notes"
            aria-labelledby="sum-notes"
            className="mt-2 min-h-24 w-full rounded-lg border border-zinc-300 bg-white p-3 text-sm dark:border-zinc-700 dark:bg-zinc-800 print:hidden"
            placeholder="What happened tonight? 86'd items, call-outs, a big party, weather..."
            value={notes}
            maxLength={2000}
            onChange={(e) => setNotes(e.target.value)}
          />
          <p className="hidden whitespace-pre-wrap text-sm print:block">{notes.trim() || "—"}</p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 print:hidden">Notes are saved into the link, so copy or share it after you type.</p>
        </section>

        <footer className="pb-6 text-center text-xs text-zinc-500 dark:text-zinc-400 print:pb-0">
          Sample data from an interactive demo. This page was built from the link itself; nothing is stored on a server.
        </footer>
      </main>
    </div>
  );
}
