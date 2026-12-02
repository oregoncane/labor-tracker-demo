type Row = { name: string; what: string; status: "ready" | "partner"; note: string };

const ROWS: Row[] = [
  { name: "Square", what: "Sales, refunds and voids by webhook · Labor timecards", status: "ready", note: "Connect with Square sign-in" },
  { name: "Clover", what: "Orders and payments by webhook", status: "ready", note: "Connect with Clover sign-in" },
  { name: "Toast", what: "Orders and time entries", status: "partner", note: "Real-time needs Toast partner approval" },
  { name: "Aloha (NCR Voyix)", what: "Checks and time clock", status: "partner", note: "Needs NCR partner certification" },
  { name: "OpenTable", what: "Live covers and reservation changes (no guest details)", status: "partner", note: "Needs OpenTable API partner approval" },
];

export default function Integrations() {
  return (
    <section id="integrations" className="mt-12 scroll-mt-4 sm:mt-16">
      <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Real sales, not guesses</h2>
      <p className="mt-2 max-w-2xl text-sm text-zinc-600 sm:text-base dark:text-zinc-400">
        In the full app, sales to date and who is on the clock come straight from the POS as checks close, so labor %, the send-home suggestions and overtime warnings run on what is actually happening. This demo uses sample data and connects to nothing.
      </p>
      <div className="mt-5 overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {ROWS.map((r) => (
            <li key={r.name} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div>
                <p className="font-semibold">{r.name}</p>
                <p className="text-sm text-zinc-600 dark:text-zinc-400">{r.what}</p>
              </div>
              <div className="flex flex-col items-start gap-1 sm:items-end">
                <span
                  className={
                    r.status === "ready"
                      ? "rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                      : "rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                  }
                >
                  {r.status === "ready" ? "Built" : "Coming"}
                </span>
                <span className="text-xs text-zinc-500 dark:text-zinc-400">{r.note}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
