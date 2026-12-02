/**
 * Generated sample schedule for the made-up bistro. Deterministic (no randomness), so every visitor sees
 * the same week relative to today. Staffing follows the sample sales forecast for each weekday, with a few
 * deliberate problems so the demo has something to flag: a quiet Tuesday afternoon that is double-covered,
 * a Saturday dinner rush that is short a couple of servers, and a server scheduled into overtime.
 *
 * Every name is invented. Nothing here is real data.
 */
import { addDays, weekdayOf, type Forecast } from "./forecast";
import { toCsv } from "./csv";
import { weekStartOf, type Department, type ScheduleShift } from "./schedule";

const FIRST = ["Alex", "Blair", "Casey", "Dana", "Eden", "Finn", "Gray", "Harper", "Indy", "Jules", "Kai", "Lane", "Morgan", "Nico", "Oak", "Parker", "Quinn", "Reese", "Sage", "Tate", "Uma", "Vale", "Wren", "Xan", "Yael", "Zion", "Ari", "Bay", "Cleo", "Dev", "Ellis", "Faye"];
const LAST = ["Alder", "Birch", "Cedar", "Dunn", "Elm", "Fir", "Grove", "Hazel", "Ivy", "Juniper", "Kestrel", "Laurel", "Maple", "Nettle", "Olive", "Pine", "Quill", "Rowan", "Spruce", "Thorn", "Umber", "Vine", "Willow", "Yarrow", "Aspen", "Briar", "Clover", "Dell", "Fern", "Gale", "Heath", "Lark"];

type RoleDef = { role: string; dept: Department; rate: number };
const R = {
  host: { role: "Host", dept: "FOH", rate: 18 },
  server: { role: "Server", dept: "FOH", rate: 17 },
  bar: { role: "Bartender", dept: "FOH", rate: 19 },
  runner: { role: "Food Runner", dept: "FOH", rate: 16 },
  cook: { role: "Line Cook", dept: "BOH", rate: 24 },
  prep: { role: "Prep Cook", dept: "BOH", rate: 20 },
  dish: { role: "Dishwasher", dept: "BOH", rate: 18 },
  mgr: { role: "Manager", dept: "MGMT", rate: 31 },
  gm: { role: "General Manager", dept: "MGMT", rate: 38 },
} satisfies Record<string, RoleDef>;

/** Sales per labor hour the sample schedule is built around (about 28% labor at a $20 average wage). */
const BUILD_SPLH = 73;
const OPEN = 11;
const CLOSE = 22;
const OVERTIME_SERVER_CAP = 47;
const NORMAL_CAP = 38;

type Slot = { def: RoleDef; start: number; end: number; day: number };

/** Stack a headcount-per-hour curve into shifts: people start when the need rises and leave (earliest first) when it falls. */
function stack(curve: Record<number, number>, minLen: number, maxLen: number): [number, number][] {
  const shifts: [number, number][] = [];
  const open: number[] = [];
  for (let h = OPEN; h <= CLOSE; h++) {
    const need = h >= CLOSE ? 0 : (curve[h] ?? 0);
    while (open.length < need) open.push(h);
    while (open.length > need) {
      open.sort((a, b) => a - b);
      shifts.push([open.shift()!, h]);
    }
  }
  const out: [number, number][] = [];
  for (let [s, e] of shifts) {
    if (e - s < minLen) e = Math.min(CLOSE + 1, s + minLen);
    if (e - s < minLen) s = e - minLen;
    while (e - s > maxLen) {
      const mid = s + Math.ceil((e - s) / 2);
      out.push([s, mid]);
      s = mid;
    }
    out.push([s, e]);
  }
  return out;
}

export type SampleSchedule = { shifts: ScheduleShift[]; weekStarts: string[] };

/** Unique invented names: the pair (first, last) never repeats for the first 1,000 people. */
const personName = (i: number) => `${FIRST[i % FIRST.length]} ${LAST[((i % FIRST.length) * 7 + 3 + 11 * Math.floor(i / FIRST.length)) % LAST.length]}`;

/** Two weeks of shifts (the week containing `today` and the next), sized to the forecast. */
export function generateSampleSchedule(today: string, forecasts: Forecast[]): SampleSchedule {
  const week1 = weekStartOf(today, 1);
  const weekStarts = [week1, addDays(week1, 7)];

  // The hourly sales shape for each weekday, from the first forecast on that weekday.
  const salesByWeekday = new Map<number, Record<number, number>>();
  for (const f of forecasts) {
    if (salesByWeekday.has(f.weekday) || f.closed) continue;
    salesByWeekday.set(f.weekday, Object.fromEntries(f.hourly.map((p) => [p.hour, p.sales])));
  }
  const fallback = Object.fromEntries([11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21].map((h, i) => [h, [300, 600, 450, 200, 150, 250, 600, 900, 1000, 800, 500][i]]));

  // Planned shifts per day (before people are assigned).
  const slotsByDate = new Map<string, Slot[]>();
  for (const ws of weekStarts) {
    for (let d = 0; d < 7; d++) {
      const date = addDays(ws, d);
      const wd = weekdayOf(date);
      const sales = salesByWeekday.get(wd) ?? fallback;
      const slots: Slot[] = [];
      const mult = (h: number) => (wd === 2 && h >= 13 && h < 17 ? 1.7 : wd === 6 && h >= 18 && h < 21 ? 0.62 : 1); // Tue afternoon heavy, Sat rush light
      const foh: Record<string, Record<number, number>> = { host: {}, bar: {}, runner: {}, server: {} };
      const boh: Record<string, Record<number, number>> = { cook: {}, dish: {} };
      for (let h = OPEN; h < CLOSE; h++) {
        const need = (sales[h] ?? 0) / BUILD_SPLH;
        const fohN = Math.max(3, Math.round(need * 0.5));
        const bohN = Math.max(2, Math.round(need * 0.36));
        const host = fohN >= 4 ? 1 : 0;
        const bar = Math.max(1, Math.round(fohN * 0.14));
        const runner = Math.round(fohN * 0.16);
        foh.host[h] = host;
        foh.bar[h] = bar;
        foh.runner[h] = runner;
        foh.server[h] = Math.max(1, fohN - host - bar - runner);
        boh.dish[h] = Math.max(1, Math.round(bohN * 0.22));
        boh.cook[h] = Math.max(1, bohN - boh.dish[h]);
      }
      const add = (def: RoleDef, curve: Record<number, number>, minLen: number, maxLen: number, closers = 0) => {
        const shifts = stack(curve, minLen, maxLen);
        // Closers stay an hour past close to clean down.
        shifts.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
        shifts.forEach(([s, e], i) => slots.push({ def, start: s, end: e >= CLOSE && i < closers ? CLOSE + 1 : e, day: d }));
      };
      add(R.host, foh.host, 4, 6);
      add(R.server, foh.server, 4, 7, 1);
      add(R.bar, foh.bar, 4, 8, 1);
      add(R.runner, foh.runner, 4, 6);
      add(R.cook, boh.cook, 4, 8, 1);
      add(R.dish, boh.dish, 4, 8, 1);
      // Prep before service, a manager to close, and the GM on weekdays.
      const preps = wd === 0 || wd >= 5 ? 2 : 1;
      for (let i = 0; i < preps; i++) slots.push({ def: R.prep, start: 8, end: 12, day: d });
      slots.push({ def: R.mgr, start: 15, end: 23, day: d });
      if (wd === 0 || wd === 6) slots.push({ def: R.mgr, start: 10, end: 18, day: d });
      if (wd >= 1 && wd <= 5) slots.push({ def: R.gm, start: 9, end: 17, day: d });
      // Planted problems: a quiet Tuesday afternoon that is double-covered, and a Saturday rush that is short staffed.
      if (wd === 2) for (let i = 0; i < 3; i++) slots.push({ def: R.server, start: 13, end: 17, day: d });
      if (wd === 6) {
        const late = slots.filter((x) => (x.def === R.server || x.def === R.runner) && x.start >= 16).sort((a, b) => b.start - a.start);
        for (const x of late.slice(0, 4)) slots.splice(slots.indexOf(x), 1);
      }
      slotsByDate.set(date, slots);
    }
  }

  // Assign people. Prefer someone already near a full week (so the roster stays small); one designated server
  // gets first pick of shifts and ends up in overtime.
  type Person = { key: string; name: string; def: RoleDef; rate: number; hours: Map<string, number>; days: Set<string> };
  const people: Person[] = [];
  let counter = 0;
  const shifts: ScheduleShift[] = [];
  const len = (s: Slot) => s.end - s.start;
  const paid = (s: Slot) => len(s) - (len(s) >= 7 ? 0.5 : 0);
  const newPerson = (def: RoleDef): Person => {
    const i = counter++;
    const p: Person = { key: `sample-${i + 1}`, name: personName(i), def, rate: Math.round((def.rate + (((i * 37) % 7) - 3) * 0.5) * 100) / 100, hours: new Map(), days: new Set() };
    people.push(p);
    return p;
  };
  const overtimePerson = newPerson(R.server);
  overtimePerson.name = "Sofia Diaz";

  for (const ws of weekStarts) {
    for (let d = 0; d < 7; d++) {
      const date = addDays(ws, d);
      const slots = (slotsByDate.get(date) ?? []).slice().sort((a, b) => (a.def.role === b.def.role ? len(b) - len(a) || a.start - b.start : a.def.role.localeCompare(b.def.role)));
      for (const slot of slots) {
        const pool = people.filter((p) => p.def.role === slot.def.role && !p.days.has(date));
        const wk = (p: Person) => p.hours.get(ws) ?? 0;
        const cap = (p: Person) => (p === overtimePerson ? OVERTIME_SERVER_CAP : NORMAL_CAP);
        let pick: Person | undefined;
        const daysThisWeek = (p: Person) => Array.from(p.days).filter((x) => x >= ws && x < addDays(ws, 7)).length;
        if (slot.def === R.server && pool.includes(overtimePerson) && daysThisWeek(overtimePerson) < 6 && wk(overtimePerson) < 44) {
          pick = overtimePerson;
          // Make it a long shift: 8 hours, starting earlier if the evening is already full.
          if (len(slot) < 8) {
            slot.end = Math.min(CLOSE + 1, slot.end + 1);
            slot.start = Math.max(10, slot.end - 8);
          }
        }
        if (!pick) {
          const fit = pool.filter((p) => p !== overtimePerson && wk(p) + paid(slot) <= cap(p));
          pick = fit.sort((a, b) => wk(b) - wk(a) || a.key.localeCompare(b.key))[0];
        }
        if (!pick) pick = newPerson(slot.def);
        pick.days.add(date);
        pick.hours.set(ws, (pick.hours.get(ws) ?? 0) + paid(slot));
        const hh = (n: number) => `${String(n % 24).padStart(2, "0")}:00`;
        shifts.push({
          employeeKey: pick.key,
          employeeName: pick.name,
          role: pick.def.role,
          department: pick.def.dept,
          date,
          start: hh(slot.start),
          end: hh(slot.end),
          breakMinutes: len(slot) >= 7 ? 30 : 0,
          hourlyRate: pick.rate,
          overtimeExempt: pick.def === R.gm,
        });
      }
    }
  }
  shifts.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.employeeName.localeCompare(b.employeeName));
  return { shifts, weekStarts };
}

/* ---------- downloadable sample files (generated, invented names) ---------- */

const mdy = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}/${iso.slice(0, 4)}`;
const ampm = (hhmm: string) => {
  const h = Number(hhmm.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${hhmm.slice(3, 5)} ${h < 12 ? "AM" : "PM"}`;
};

/** The sample schedule in our own template layout. */
export function sampleScheduleCsv(shifts: ScheduleShift[]): string {
  const rows = shifts.map((s) => [s.employeeName, s.employeeKey, s.role, s.department, s.date, s.start, s.end, s.breakMinutes, s.hourlyRate]);
  return toCsv([["employee", "employee_id", "role", "department", "date", "start_time", "end_time", "break_minutes", "hourly_rate"], ...rows]);
}

/** The sample schedule laid out like a When I Work shifts report ("Last, First" names, dates and times with AM/PM). */
export function sampleWhenIWorkCsv(shifts: ScheduleShift[]): string {
  const rows = shifts.map((s) => {
    const [first, last] = s.employeeName.split(" ");
    const crosses = s.end <= s.start;
    const endDate = crosses ? addDays(s.date, 1) : s.date;
    return [`${last}, ${first}`, s.role, `${mdy(s.date)} ${ampm(s.start)}`, mdy(endDate), ampm(s.end), s.breakMinutes / 60, s.hourlyRate];
  });
  return toCsv([["Assignee Name", "Shift Position Name", "Start Time", "End Date", "End Time", "Unpaid Break Length", "Assignee Base Hourly Rate"], ...rows]);
}
