/** Restaurant settings: hours of service and the state for overtime rules. Feeds every section below. */
import { card, field } from "./LaborDemo";
import { HoursEditor } from "./HoursEditor";
import { DEFAULT_HOURS, describeDay, WEEKDAY_SHORT } from "./lib/hours-of-service";
import { ruleNote, stateRule, US_STATES } from "./lib/overtime";
import { policyOf, type LocationSettings } from "./location-settings";

const split = { closed: false, windows: [{ open: 11 * 60, close: 14 * 60 + 30 }, { open: 17 * 60, close: 22 * 60 }] };
const PRESETS = [
  { label: "11am–10pm daily", hours: DEFAULT_HOURS },
  { label: "Lunch & dinner (split)", hours: DEFAULT_HOURS.map(() => split) },
  { label: "Closed Mondays", hours: DEFAULT_HOURS.map((d, i) => (i === 1 ? { ...d, closed: true } : d)) },
  { label: "Dinner only, late weekends", hours: DEFAULT_HOURS.map((_, i) => ({ closed: false, windows: [{ open: 16 * 60, close: i === 5 || i === 6 ? 24 * 60 : 22 * 60 }] })) },
];

export default function LocationSettingsCard({ settings, onChange }: { settings: LocationSettings; onChange: (s: LocationSettings) => void }) {
  const rule = stateRule(settings.state);
  return (
    <section id="restaurant-settings" className={`${card} mb-10 scroll-mt-4`} aria-labelledby="rs-h">
      <h2 id="rs-h" className="text-2xl font-bold tracking-tight sm:text-3xl">Restaurant settings</h2>
      <p className="mt-2 max-w-3xl text-zinc-600 dark:text-zinc-400">
        Your hours of service and state. The sales forecast, schedule builder, weekly schedule and live shift below all follow them: closed days get no sales or shifts, hours outside service get no sales, and overtime is priced by your state&apos;s rules. Saved in this browser only.
      </p>
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div>
          <h3 className="text-sm font-semibold">Hours of service</h3>
          <HoursEditor hours={settings.hours} onChange={(hours) => onChange({ ...settings, hours })} presets={PRESETS} windowLabels={["Open (or lunch)", "Dinner (split days)"]} />
        </div>
        <div>
          <h3 className="text-sm font-semibold">Overtime rules</h3>
          <label className="mt-2 block text-sm">
            <span className="mb-1 block text-zinc-600 dark:text-zinc-400">Location state</span>
            <select className={field} aria-label="Location state" value={settings.state} onChange={(e) => onChange({ ...settings, state: e.target.value })}>
              <option value="">Federal rule only (40 hrs/week)</option>
              {US_STATES.map((s) => (
                <option key={s.code} value={s.code}>{s.name}</option>
              ))}
            </select>
          </label>
          {rule.underMinWageMultiple ? (
            <label className="mt-3 block text-sm">
              <span className="mb-1 block text-zinc-600 dark:text-zinc-400">Nevada minimum wage</span>
              <input type="number" step="0.25" min="0" className={field} aria-label="State minimum wage" value={settings.minWage} onChange={(e) => onChange({ ...settings, minWage: Number(e.target.value) || 0 })} />
            </label>
          ) : null}
          <p role="note" className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
            <strong>Rule in use:</strong> {ruleNote(policyOf(settings))}
          </p>
          <p className="mt-2 text-xs text-zinc-500">
            Weekly overtime over 40 always applies. Daily rules apply automatically in California, Alaska, Nevada and Colorado. Daily and weekly overtime are never counted twice (the higher applies). Salaried, overtime-exempt staff are paid straight time. Not legal advice.
          </p>
          <ul className="mt-3 space-y-0.5 text-xs text-zinc-600 dark:text-zinc-400">
            {[1, 2, 3, 4, 5, 6, 0].map((i) => (
              <li key={i}><span className="inline-block w-9 font-medium">{WEEKDAY_SHORT[i]}</span>{describeDay(settings.hours[i])}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
