/** Required (fixed) shifts editor for the Schedule Builder: position, weekdays, start and end (15-minute steps). */
import { clockLabel, minutesToHHMM, hhmmToMinutes, WEEKDAY_SHORT } from "./lib/hours-of-service";
import type { RequiredShift } from "./location-settings";

const inputCls =
  "rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm text-zinc-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100";
const ORDER = [1, 2, 3, 4, 5, 6, 0];

export function RequiredShiftsEditor({ rows, positions, onChange }: { rows: RequiredShift[]; positions: string[]; onChange: (r: RequiredShift[]) => void }) {
  const update = (id: string, patch: Partial<RequiredShift>) => onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const setTime = (r: RequiredShift, k: "start" | "end", val: string) => {
    let m = hhmmToMinutes(val);
    if (!Number.isFinite(m)) return;
    if (k === "end" && m <= r.start) m += 24 * 60;
    update(r.id, { [k]: m });
  };
  const opts = Array.from(new Set([...positions, ...rows.map((r) => r.position)]));
  return (
    <div id="required-shifts">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">Fixed shifts the builder always adds (prep, opening crews), on the days you tick. They count in labor hours, labor % and the hours budget.</p>
      {rows.length ? (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm" aria-label="Required shifts">
            <thead>
              <tr className="text-left text-xs text-zinc-500">
                <th className="py-1 pr-2 font-medium">Position</th>
                <th className="py-1 pr-2 font-medium">Start</th>
                <th className="py-1 pr-2 font-medium">End</th>
                {ORDER.map((i) => <th key={i} className="px-1 py-1 text-center font-medium">{WEEKDAY_SHORT[i]}</th>)}
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="py-1.5 pr-2">
                    <select aria-label="Required shift position" className={inputCls} value={r.position} onChange={(e) => update(r.id, { position: e.target.value })}>
                      {opts.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </td>
                  <td className="py-1.5 pr-2"><input type="time" step={900} aria-label="Required shift start" className={inputCls} value={minutesToHHMM(r.start)} onChange={(e) => setTime(r, "start", e.target.value)} /></td>
                  <td className="py-1.5 pr-2"><input type="time" step={900} aria-label="Required shift end" className={inputCls} value={minutesToHHMM(r.end)} onChange={(e) => setTime(r, "end", e.target.value)} />{r.end >= 1440 ? <span className="ml-1 text-xs text-zinc-500">{clockLabel(r.end)} next day</span> : null}</td>
                  {ORDER.map((i) => (
                    <td key={i} className="px-1 py-1.5 text-center">
                      <input type="checkbox" className="h-4 w-4 accent-emerald-600" aria-label={`Required shift ${WEEKDAY_SHORT[i]}`} checked={r.days[i]} onChange={(e) => update(r.id, { days: r.days.map((x, j) => (j === i ? e.target.checked : x)) })} />
                    </td>
                  ))}
                  <td className="py-1.5 text-right"><button type="button" className="text-xs text-zinc-500 hover:underline" onClick={() => onChange(rows.filter((x) => x.id !== r.id))}>remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <button type="button" className="mt-2 inline-flex items-center rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100" onClick={() => onChange([...rows, { id: `req-${Date.now().toString(36)}`, position: opts[0] ?? "Prep Cook", days: Array.from({ length: 7 }, () => true), start: 8 * 60, end: 14 * 60 }])}>
        + Add required shift
      </button>
    </div>
  );
}
