import { useState } from "react";
import LaborDemo, { type ForecastDrive } from "./LaborDemo";
import Schedule, { type IncomingSchedule, type ScheduleDrive } from "./Schedule";
import ScheduleBuilder from "./ScheduleBuilder";
import SalesForecast from "./SalesForecast";
import Integrations from "./Integrations";
import type { Forecast } from "./lib/forecast";
import LocationSettingsCard from "./LocationSettingsCard";
import { useLocationSettings } from "./location-settings";

export default function App() {
  const [drive, setDrive] = useState<ForecastDrive | null>(null);
  const [forecasts, setForecasts] = useState<Forecast[] | null>(null);
  const [scheduleDrive, setScheduleDrive] = useState<ScheduleDrive | null>(null);
  const [incoming, setIncoming] = useState<IncomingSchedule | null>(null);
  const [location, setLocation] = useLocationSettings();
  // A schedule that drives the night also sets its sales (the forecast for that day), so it wins over the plain forecast toggle.
  const effectiveDrive = scheduleDrive?.staffDrive ? (scheduleDrive.drive ?? null) : drive;
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="h-7 w-7" />
            <span className="text-lg font-semibold tracking-tight">Labor Tracker</span>
          </div>
          <div className="flex items-center gap-3">
            <a
              href="https://oregoncane.github.io/food-cost-demo/"
              className="hidden text-sm font-medium text-emerald-700 hover:underline sm:inline dark:text-emerald-400"
            >
              Food Cost Tracker demo &rarr;
            </a>
            <a
              href="https://oregoncane.github.io/churrasco-meat-cost-demo/"
              className="hidden text-sm font-medium text-emerald-700 hover:underline sm:inline dark:text-emerald-400"
            >
              Churrasco Meat Cost demo &rarr;
            </a>
            <a
              href="https://oregoncane.github.io/churrasco-labor-tracker-demo/"
              className="hidden text-sm font-medium text-emerald-700 hover:underline lg:inline dark:text-emerald-400"
            >
              Churrasco Labor demo &rarr;
            </a>
            <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              Live demo
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
        <section className="mb-8 sm:mb-10">
          <h1 className="max-w-3xl text-3xl font-bold tracking-tight sm:text-5xl">
            Know if labor is on track while there&apos;s still time to act.
          </h1>
          <p className="mt-4 max-w-2xl text-base text-zinc-600 sm:text-lg dark:text-zinc-400">
            Real-time sales versus projected labor for independent restaurants. Step through a dinner service, send a server home or call someone in, and watch labor cost, hours and overtime update. Everything below is interactive and uses sample data from a made-up bistro. A sales forecast built from your past sales and OpenTable or ProHost reservations feeds the projection, the schedule builder turns projected sales into recommended shifts by position, and your weekly schedule is priced against it before the week starts.
          </p>
          <p className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-sm font-medium">
            <a href="#restaurant-settings" className="text-emerald-700 hover:underline dark:text-emerald-400">Hours &amp; overtime &darr;</a>
            <a href="#sales-forecast" className="text-emerald-700 hover:underline dark:text-emerald-400">Sales forecast &darr;</a>
            <a href="#schedule-builder" className="text-emerald-700 hover:underline dark:text-emerald-400">Schedule builder &darr;</a>
            <a href="#schedule" className="text-emerald-700 hover:underline dark:text-emerald-400">Weekly schedule &darr;</a>
            <a href="#labor-demo" className="text-emerald-700 hover:underline dark:text-emerald-400">Labor demo &darr;</a>
            <a href="#integrations" className="text-emerald-700 hover:underline dark:text-emerald-400">POS integrations &darr;</a>
          </p>
        </section>
        <LocationSettingsCard settings={location} onChange={setLocation} />
        <SalesForecast onDrive={setDrive} onForecasts={setForecasts} hours={location.hours} />
        <ScheduleBuilder onSend={(csv, label) => setIncoming({ key: String(Date.now()), csv, label })} location={location} onLocationChange={setLocation} />
        <Schedule forecasts={forecasts} onDrive={setScheduleDrive} incoming={incoming} location={location} />
        <div id="labor-demo" className="scroll-mt-4">
          <LaborDemo key={scheduleDrive?.staffDrive?.key ?? "default"} drive={effectiveDrive} staffDrive={scheduleDrive?.staffDrive ?? null} location={location} />
        </div>
        <Integrations />
      </main>

      <footer className="border-t border-zinc-200 py-5 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
        <p>Demo with sample data. Nothing here is saved or sent anywhere.</p>
        <p className="mt-1">
          Also try the{" "}
          <a href="https://oregoncane.github.io/food-cost-demo/" className="font-medium text-emerald-700 hover:underline dark:text-emerald-400">
            Food Cost Tracker demo
          </a>
          ,{" "}
          <a href="https://oregoncane.github.io/churrasco-meat-cost-demo/" className="font-medium text-emerald-700 hover:underline dark:text-emerald-400">
            Churrasco Meat Cost demo
          </a>
          ,{" "}
          <a href="https://oregoncane.github.io/churrasco-labor-tracker-demo/" className="font-medium text-emerald-700 hover:underline dark:text-emerald-400">
            Churrasco Labor Tracker demo
          </a>
          .
        </p>
      </footer>
    </div>
  );
}
