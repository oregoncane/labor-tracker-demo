/** Hours of service editor: open/close per weekday, an optional second (split) service, closed days. */
import { clockLabel, DEFAULT_HOURS, describeDay, hhmmToMinutes, minutesToHHMM, sanitizeHours, WEEKDAY_LONG, type DayService, type HoursOfService } from "./lib/hours-of-service";

const inputCls =
  "rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100";
const smallBtn =
  "inline-flex items-center justify-center rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700";

/** Order the rows Monday first (restaurant weeks), but keep the data Sunday first. */
const ORDER = [1, 2, 3, 4, 5, 6, 0];

export type Preset = { label: string; hours: HoursOfService };

export function HoursEditor({ hours, onChange, presets, windowLabels = ["Open", "Second service"] }: { hours: HoursOfService; onChange: (h: HoursOfService) => void; presets: Preset[]; windowLabels?: [string, string] }) {
  const setDay = (i: number, d: DayService) => onChange(sanitizeHours(hours.map((x, j) => (j === i ? d : x))));
  const time = (v: number) => minutesToHHMM(v);
  const setTime = (i: number, w: number, k: "open" | "close", val: string) => {
    let m = hhmmToMinutes(val);
    if (!Number.isFinite(m)) return;
    const d = hours[i];
    if (k === "close" && m <= d.windows[w].open) m += 24 * 60; // closes after midnight
    setDay(i, { ...d, windows: d.windows.map((x, j) => (j === w ? { ...x, [k]: m } : x)) });
  };
  const copyToAll = (i: number) => onChange(sanitizeHours(hours.map(() => ({ closed: hours[i].closed, windows: hours[i].windows.map((w) => ({ ...w })) }))));
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {presets.map((p) => (
          <button key={p.label} type="button" className={smallBtn} onClick={() => onChange(sanitizeHours(p.hours))}>
            {p.label}
          </button>
        ))}
        <button type="button" className={smallBtn} onClick={() => onChange(DEFAULT_HOURS)}>Reset</button>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[36rem] text-sm" aria-label="Hours of service">
          <thead>
            <tr className="text-left text-xs text-zinc-500">
              <th className="py-1 pr-2 font-medium">Day</th>
              <th className="py-1 pr-2 font-medium">Closed</th>
              <th className="py-1 pr-2 font-medium">{windowLabels[0]}</th>
              <th className="py-1 pr-2 font-medium">{windowLabels[1]}</th>
              <th className="py-1 font-medium" />
            </tr>
          </thead>
          <tbody>
            {ORDER.map((i) => {
              const d = hours[i];
              const closed = d.closed;
              const w2 = d.windows[1];
              return (
                <tr key={i} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="py-1.5 pr-2 font-medium">{WEEKDAY_LONG[i]}</td>
                  <td className="py-1.5 pr-2">
                    <input type="checkbox" className="h-4 w-4 accent-emerald-600" aria-label={`${WEEKDAY_LONG[i]} closed`} checked={closed} onChange={(e) => setDay(i, { ...d, closed: e.target.checked })} />
                  </td>
                  <td className="py-1.5 pr-2">
                    <span className="flex items-center gap-1">
                      <input type="time" step={1800} className={inputCls} aria-label={`${WEEKDAY_LONG[i]} opens`} disabled={closed} value={time(d.windows[0].open)} onChange={(e) => setTime(i, 0, "open", e.target.value)} />
                      <span className="text-zinc-400">to</span>
                      <input type="time" step={1800} className={inputCls} aria-label={`${WEEKDAY_LONG[i]} closes`} disabled={closed} value={time(d.windows[0].close)} onChange={(e) => setTime(i, 0, "close", e.target.value)} />
                    </span>
                  </td>
                  <td className="py-1.5 pr-2">
                    {w2 ? (
                      <span className="flex items-center gap-1">
                        <input type="time" step={1800} className={inputCls} aria-label={`${WEEKDAY_LONG[i]} second service opens`} disabled={closed} value={time(w2.open)} onChange={(e) => setTime(i, 1, "open", e.target.value)} />
                        <span className="text-zinc-400">to</span>
                        <input type="time" step={1800} className={inputCls} aria-label={`${WEEKDAY_LONG[i]} second service closes`} disabled={closed} value={time(w2.close)} onChange={(e) => setTime(i, 1, "close", e.target.value)} />
                        <button type="button" className="ml-1 text-xs text-zinc-500 hover:underline" disabled={closed} onClick={() => setDay(i, { ...d, windows: [d.windows[0]] })} aria-label={`Remove ${WEEKDAY_LONG[i]} second service`}>remove</button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="text-xs font-medium text-emerald-700 hover:underline disabled:opacity-40 dark:text-emerald-400"
                        disabled={closed}
                        onClick={() => {
                          const first = d.windows[0];
                          // Split the day: first service ends at 2:30pm (or earlier), second starts at 5pm.
                          const end1 = Math.min(first.close, Math.max(first.open + 120, 14 * 60 + 30));
                          const start2 = Math.max(end1 + 60, 17 * 60);
                          setDay(i, { ...d, windows: [{ ...first, close: end1 }, { open: start2, close: Math.max(first.close, start2 + 180) }] });
                        }}
                      >
                        + split service
                      </button>
                    )}
                  </td>
                  <td className="py-1.5 text-right">
                    <button type="button" className="text-xs text-zinc-500 hover:underline" onClick={() => copyToAll(i)} title={`Use ${describeDay(d)} every day`}>copy to all</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-xs text-zinc-500">A close earlier than the open means after midnight (e.g. 5pm to 1am). Example: {clockLabel(11 * 60)}–{clockLabel(14 * 60 + 30)} and {clockLabel(17 * 60)}–{clockLabel(22 * 60)} is a split lunch/dinner day.</p>
    </div>
  );
}
