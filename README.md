# Labor Tracker — Live Demo

Interactive demo of a real-time restaurant labor tracker. Step through a dinner
service, send staff home or call someone in, switch between labor dollars and
labor hours, and watch sales versus projected labor update.

**Live demo:** https://oregoncane.github.io/labor-tracker-demo/

Companion demos: [Food Cost Tracker](https://oregoncane.github.io/food-cost-demo/), [Churrasco Meat Cost](https://oregoncane.github.io/churrasco-meat-cost-demo/), [Churrasco Labor Tracker](https://oregoncane.github.io/churrasco-labor-tracker-demo/).

**Shift summary:** the "Shift summary" button opens a one-page synopsis in a new tab: labor vs schedule by department, sales vs forecast, labor % and SPLH, how the team reacted (send-homes, call-ins, alerts) with the outcome, week-to-date and month-to-date labor against an editable budget (hourly, manager and training lines) with sales vs forecast and pace projections, plus manager notes. Everything is compressed into the link (`#/summary/...`), so it can be copied, shared or printed to PDF from a static host.

All data is sample data for a made-up bistro. Everything runs in your browser; nothing is saved or sent anywhere.

## Run locally

```bash
npm install
npm run dev
```

Built with Vite, React, TypeScript, and Tailwind CSS. Deploy with `./scripts/deploy.sh`, which builds and publishes `dist/` to the `gh-pages` branch that GitHub Pages serves. (`scripts/deploy.yml.example` is an optional GitHub Actions equivalent.)

## Install it and try an alert

The demo is an installable PWA (`public/manifest.webmanifest`, `public/sw.js`, icons in `public/icons/`). Chrome and Edge offer an Install button, and on iPhone use **Share, Add to Home Screen** (iOS 16.4+ is required for notifications, and only from the Home Screen app).

The **Send test notification** button asks for permission and shows a realistic labor alert through the service worker (`registration.showNotification`). Once permission is granted, choosing the **Slow night** scenario sends one automatic alert per scenario. This is all local to the browser; there is no push server. The full product's server-sent push is in the private food-cost-tracker repo.

## Restaurant settings: hours of service and overtime by state

`src/LocationSettingsCard.tsx` (with `HoursEditor.tsx`, saved in localStorage by `src/location-settings.ts`) sets:

- **Hours of service** per weekday: closed days, any open/close (a close earlier than the open means after midnight), and split lunch/dinner service. The default is 11am–10pm daily, which matches the earlier demo. The sales forecast puts no sales on closed days or hours (`lib/forecast-hours.ts`), and the builder schedules nobody when you're closed, with opening and closing crews for each service window. The live shift simulation runs tonight's hours (or the next open day's).
- **Location state** for overtime (`lib/overtime.ts`). Federal: 1.5x over 40 hrs/week is the default. California: 1.5x over 8 hrs/day, 2x over 12, and on the 7th straight workday 1.5x for the first 8 and 2x after. Alaska: 1.5x over 8 hrs/day. Nevada: 1.5x over 8 hrs/day only for people paid under 1.5x the state minimum wage (editable). Colorado: 1.5x over 12 hrs/day. Weekly overtime counts only regular hours, so no hour is counted twice. The rule drives cost, warnings and the builder (which never assigns overtime and caps shift length in daily-overtime states), and the rule in use is shown on screen and in the shift summary.

## Forecast adjustments and suggested labor hours (schedule builder)

After the builder learns shift trends from history, **Forecast weekly sales** is prefilled from the typical week, and the **Forecast & manual adjustments** table splits it by day and lunch/dinner (split at 4pm). Type an amount in a lunch, dinner or day cell, or a % bump for the day, and tag it (Holiday, Private party, Banquet/event and more). Adjusted cells turn amber and show the original forecast, with a × to reset each one, plus Reset all. Adjustments are saved in this browser (`lib/sales-overrides.ts`).

**Suggested labor hours** (`lib/labor-budget.ts`) shows the hours for each day and the week: hours at labor % = sales × target ÷ average hourly rate, and hours at SPLH = sales ÷ SPLH target (editable; defaults to the last 4 weeks of history). The lower of the two is suggested, with which target binds. It's compared to the hours the built schedule uses, flagged over or under (within 3% or half an hour counts as on budget). Managers are counted like hourly staff by default; turn on **Managers are salaried** to leave their hours out of the hours budget and take their cost off the labor dollars first.

## Sales forecast section

`src/SalesForecast.tsx` runs the same forecast engine as the private app (`src/lib/forecast.ts`, copied from `food-cost-tracker/lib`) entirely in the browser: generated sample data (3 years, about $4.2M/yr casual dining, clearly labeled), a 14-day history-vs-forecast chart, tonight's hourly forecast, the factors behind each day, a back-test, and client-side CSV upload (sales: generic/Square/Toast-style; reservations: OpenTable/ProHost/generic) with a column-mapping step and downloadable templates. Files are parsed locally and never uploaded. The "Use this forecast in the labor demo" toggle scales the sample night and its hourly shape from the forecast.

## Weekly schedule section

`src/Schedule.tsx` runs the private app's schedule code (`src/lib/schedule.ts`, `schedule-import.ts`, `schedule-plan.ts`, copied from `food-cost-tracker/lib`) in the browser. It starts with a clearly labeled **sample schedule** for this week and next (invented names, staffing shaped from the sample forecast, a planted double-cover afternoon, a short Saturday rush and one person at 45 hours). You can upload your own CSV instead (nothing leaves the browser). It shows:

- a week grid by person, grouped FOH / BOH / Management, with hours and labor $ per day;
- scheduled labor vs forecast sales (labor %, against a target you can change);
- an hour-by-hour staffing chart for any day, with over- and under-staffed hours flagged and plain-language suggestions;
- an overtime watch list.

"Use this day in the labor demo" feeds that day's schedule and forecast sales into the shift simulation above (`staffDrive` in `LaborDemo.tsx`). Otherwise the demo's built-in staff are used.

Because the sample schedule has to fit the sample forecast, `SalesForecast` now generates sample data at **about $4.2M/yr** (it was $5M).

### Upload formats and how sure we are

Column layouts for these were taken from vendor documentation and help pages, **not verified against real exports**. Every upload shows a preview and a column-mapping step, so a layout we got wrong is fixable by hand.

| Format | Confidence |
| --- | --- |
| Generic template (download it from the page) | certain |
| When I Work (Shifts report) | medium |
| HotSchedules | medium-low (timestamps with "Z" may be UTC or local; there is a toggle) |
| 7shifts | low |
| Homebase | low |
| Square Team / Shifts | low (Square exports timecards, not schedules) |
