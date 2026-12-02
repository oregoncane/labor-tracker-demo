/**
 * Parsers for uploaded schedule exports (one row per shift). Pure (no I/O), so they run in the API
 * routes, in unit tests, and unchanged in the browser-only public demo.
 *
 * Same approach as lib/history-import.ts: find the header row, map columns by name (aliases plus an
 * optional explicit mapping from the user), validate every row, and report problems per row instead of
 * failing the file. Email, phone, address and similar columns are ignored and never read.
 *
 * FORMAT CONFIDENCE (also in the README):
 *  - Generic CSV (our template)       certain.
 *  - When I Work                      medium. The Shifts report's column names are documented (Assignee Name as
 *                                     "Last, First", Start Time with date, End Date, End Time, Unpaid Break Length,
 *                                     Shift Position Name, Assignee Base/Position Hourly Rate). The Scheduler's
 *                                     "Export Schedule" spreadsheet is not documented column by column.
 *  - HotSchedules (Fourth)            medium-low. The documented "Employee Hours Worked Export" has Department name,
 *                                     Employee first/last name, Personnel number, Shift start/end time (ISO), Shift date,
 *                                     break columns. The Weekly Roster CSV's columns are not documented.
 *  - 7shifts                          low. Only the API's shift fields are documented (user, role, department, start,
 *                                     end, hourly_wage, station, breaks); there is no published dashboard export layout.
 *  - Homebase                         low. Timesheet exports document First Name, Last Name, Role, Wage Rate, Scheduled
 *                                     Hours; a schedule export's layout is not documented, and a timesheet carries no
 *                                     shift start/end, so you may need the mapping step.
 *  - Square Team / Shifts             low. Dashboard exports are timecards (actual clock in/out), not the schedule;
 *                                     scheduled shifts exist only in the Labor API (start_at, end_at, team_member_id).
 * When a format is only "medium" or below, the mapping step and the preview exist so a real file can be checked
 * before anything is saved.
 */
import { parseCsvTable, toCsv } from "./csv";
import { addDays, daysBetween } from "./forecast";
import {
  detectDateOrder,
  normalizeHeader,
  parseDateTimeCell,
  parseMoney,
  parseTimeCell,
  resolveMapping,
  type FieldSpec,
  type RowError,
} from "./history-import";
import { endsNextDay, inferDepartment, normalizeDepartment, paidHours, toMinutes, weekStartOf, type Department } from "./schedule";

export type ScheduleFormat = "generic" | "wheniwork" | "hotschedules" | "sevenshifts" | "homebase" | "square";
export type Confidence = "certain" | "high" | "medium" | "medium-low" | "low";

export const SCHEDULE_FORMATS: Record<ScheduleFormat, { label: string; confidence: Confidence; note: string }> = {
  generic: { label: "Generic schedule CSV", confidence: "certain", note: "Our template: one row per shift." },
  wheniwork: { label: "When I Work", confidence: "medium", note: "Shifts report columns are documented; the Scheduler export layout is not." },
  hotschedules: { label: "HotSchedules", confidence: "medium-low", note: "Based on the documented Employee Hours Worked Export; the Weekly Roster CSV columns are not documented." },
  sevenshifts: { label: "7shifts", confidence: "low", note: "No published dashboard export layout; matched on API field names." },
  homebase: { label: "Homebase", confidence: "low", note: "No documented schedule export; timesheet exports lack shift start and end." },
  square: { label: "Square Team / Shifts", confidence: "low", note: "Dashboard exports are timecards (actual hours); scheduled shifts are API-only." },
};

/* ------------------------------------------------------------------ fields */

export const SCHEDULE_FIELDS: FieldSpec[] = [
  { key: "employee", label: "Employee name", aliases: ["employee", "employeename", "name", "teammember", "teammembername", "assigneename", "staff", "staffname", "associate", "worker", "workername", "fullname", "person", "user", "username", "empname"] },
  { key: "firstName", label: "First name", aliases: ["firstname", "employeefirstname", "first", "givenname", "teammemberfirstname"] },
  { key: "lastName", label: "Last name", aliases: ["lastname", "employeelastname", "last", "surname", "familyname", "teammemberlastname"] },
  { key: "externalId", label: "Employee id (optional)", aliases: ["employeeid", "assigneeemployeeid", "employeepersonnelnumber", "personnelnumber", "payrollid", "workerid", "employeenumber", "empid", "teammemberid", "assigneeuserid", "userid", "staffid", "badge", "badgeid"] },
  { key: "role", label: "Role / position", aliases: ["role", "position", "shiftpositionname", "positionname", "job", "jobtitle", "jobname", "title", "rolename", "shiftposition", "wagetitle", "roleposition", "assigneerole", "labourposition", "laborposition"] },
  { key: "department", label: "Department (FOH / BOH / Mgmt)", aliases: ["department", "departmentname", "dept", "area", "section", "foh/boh", "fohboh", "division"] },
  { key: "station", label: "Station (optional)", aliases: ["station", "stationname"] },
  { key: "date", label: "Shift date", aliases: ["date", "shiftdate", "workdate", "scheduledate", "scheduleddate", "businessdate", "startdate", "dateofshift"] },
  { key: "start", label: "Start (time or date-time)", aliases: ["starttime", "start", "shiftstart", "shiftstarttime", "startat", "shiftstartdatetime", "startdatetime", "in", "timein", "from", "begin", "scheduledstart", "scheduledin", "starts"] },
  { key: "end", label: "End (time or date-time)", aliases: ["endtime", "end", "shiftend", "shiftendtime", "endat", "shiftenddatetime", "enddatetime", "out", "timeout", "to", "finish", "scheduledend", "scheduledout", "ends"] },
  { key: "endDate", label: "End date (if separate)", aliases: ["enddate", "shiftenddate", "dateend", "finishdate"] },
  { key: "hours", label: "Hours (if no end time)", aliases: ["scheduledhours", "length", "shiftlength", "hours", "duration", "totalhours", "paidhours", "hrs"] },
  { key: "breakMinutes", label: "Unpaid break", aliases: ["unpaidbreaklength", "breakminutes", "unpaidbreakminutes", "unpaidbreak", "breakunpaidtotal", "unpaidbreakhours", "unpaidbreaks", "break", "breaks", "break1durationminutes", "breaklength", "mealbreak", "meal", "mealminutes"] },
  { key: "hourlyRate", label: "Hourly rate (optional)", aliases: ["assigneepositionrate", "hourlyrate", "hourlywage", "wagerate", "wage", "rate", "payrate", "wagehourlyrateamount", "hourlypay"] },
  { key: "baseRate", label: "Base hourly rate (fallback)", aliases: ["assigneebasehourlyrate", "basehourlyrate", "baserate"] },
  { key: "openFlag", label: "Open / unassigned flag", aliases: ["openshiftstatus", "open", "unassigned", "openshift", "isopen"] },
];

/** Columns that identify people beyond what scheduling needs. They are never read and never stored. */
const PII_HEADERS = /email|e-mail|phone|mobile|cell|address|street|city|zip|postal|birth|dob|ssn|social|tax|emergency|notes?\b|comment|tips?/i;

/* ------------------------------------------------------------------ format detection */

export function detectScheduleFormat(headers: string[]): ScheduleFormat {
  const h = new Set(headers.map(normalizeHeader));
  const has = (...k: string[]) => k.every((x) => h.has(x));
  const any = (...k: string[]) => k.some((x) => h.has(x));
  if (any("assigneename", "shiftpositionname", "assigneebasehourlyrate", "unpaidbreaklength", "assigneepositionrate")) return "wheniwork";
  if (any("employeepersonnelnumber", "breakunpaidtotal") || (has("shiftstarttime") && any("departmentname", "employeefirstname"))) return "hotschedules";
  if (any("roleid", "stationid", "stationname") || (has("userid") && any("start", "end")) || (any("hourlywage") && any("station"))) return "sevenshifts";
  if (has("scheduledhours") || (any("wagerate") && any("firstname", "role"))) return "homebase";
  if (any("teammemberid", "wagetitle", "startat") && !any("shiftstarttime")) return "square";
  if (has("teammember") && any("jobtitle", "clockin", "clockout")) return "square";
  return "generic";
}

/* ------------------------------------------------------------------ result types */

export type ScheduleRow = {
  /** 1-based line in the file. */
  line: number;
  employeeName: string;
  externalId: string | null;
  role: string;
  department: Department;
  /** The department was guessed from the role because the file had none (or an unknown one). */
  departmentInferred: boolean;
  station: string | null;
  date: string;
  start: string;
  end: string;
  endsNextDay: boolean;
  breakMinutes: number;
  /** The wage in the file, or null (fill from the employee, then the role default). */
  hourlyRate: number | null;
};

export type ParsedEmployee = {
  key: string;
  name: string;
  externalId: string | null;
  role: string;
  department: Department;
  hourlyRate: number | null;
  shifts: number;
  hours: number;
};

export type ScheduleParseOptions = {
  /** field key -> header text chosen in the mapping step (null = ignore the field). */
  mapping?: Record<string, string | null>;
  format?: ScheduleFormat;
  /** Used to convert timestamps that carry a zone (e.g. "...Z") to local time. */
  timeZone?: string;
  /** Read zoned timestamps as the wall-clock time shown, without converting. */
  timesAreLocal?: boolean;
  /** Week start for `weeks`: 1 = Monday (default). */
  weekStartsOn?: number;
  dateOrder?: "mdy" | "dmy" | "auto";
};

export type ScheduleParse = {
  format: ScheduleFormat;
  formatLabel: string;
  confidence: Confidence;
  rows: ScheduleRow[];
  employees: ParsedEmployee[];
  errors: RowError[];
  warnings: string[];
  headers: string[];
  mapping: Record<string, string | null>;
  missingRequired: string[];
  needsMapping: boolean;
  totalRows: number;
  /** Rows with no employee that were skipped as open/unassigned shifts. */
  openShiftsSkipped: number;
  ignoredColumns: string[];
  dateRange: { from: string; to: string } | null;
  /** Start date of every week the file covers (what an import replaces). */
  weeks: string[];
};

/* ------------------------------------------------------------------ cell helpers */

const stripZone = (s: string) => s.replace(/\s*(Z|[+-]\d{2}:?\d{2})$/i, "");

type Moment = { date: string | null; time: string | null };

function readMoment(raw: string, order: "mdy" | "dmy", tz: string, local: boolean): Moment | null {
  const s = raw.trim();
  if (!s) return null;
  const dt = parseDateTimeCell(local ? stripZone(s) : s, order, tz);
  if (dt) return { date: dt.date, time: dt.time };
  const t = parseTimeCell(s, tz);
  return t ? { date: null, time: t } : null;
}

/** "Last, First" -> "First Last"; collapses whitespace. */
export function cleanName(raw: string): string {
  const s = raw.replace(/\s+/g, " ").trim();
  const m = /^([^,]+),\s*([^,]+)$/.exec(s);
  return m ? `${m[2].trim()} ${m[1].trim()}` : s;
}

function readBreak(raw: string, unit: "minutes" | "hours"): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return 0;
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const num = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)?$/.exec(s);
  if (!num) return null;
  const v = Number(num[1]);
  const u = num[2];
  if (u) return Math.round(/^h/.test(u) ? v * 60 : v);
  return Math.round(unit === "hours" ? v * 60 : v);
}

/** Decide whether an unlabeled break column is hours or minutes from its header and values. */
function breakUnit(header: string, values: string[]): "minutes" | "hours" {
  const n = normalizeHeader(header);
  if (/minute|mins?$/.test(n) || n === "breakminutes") return "minutes";
  if (/hour|hrs?$/.test(n) || n === "breakunpaidtotal" || n === "unpaidbreaks") return "hours";
  const nums = values.map((v) => Number(v.trim())).filter((x) => Number.isFinite(x) && x > 0);
  if (nums.length === 0) return "minutes";
  return Math.max(...nums) <= 3 ? "hours" : "minutes";
}

const modeOf = <T,>(xs: T[]): T | undefined => {
  const c = new Map<T, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return Array.from(c.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
};

/* ------------------------------------------------------------------ the parser */

export function parseScheduleCsv(text: string, options: ScheduleParseOptions = {}): ScheduleParse {
  const tz = options.timeZone ?? "America/Los_Angeles";
  const local = options.timesAreLocal ?? false;
  const table = parseCsvTable(text);
  const format = options.format ?? detectScheduleFormat(table.headers);
  const resolved = resolveMapping(table.headers, SCHEDULE_FIELDS, options.mapping);
  const ix = resolved.indexes;
  const warnings: string[] = [];
  const errors: RowError[] = [];
  const ignoredColumns = table.headers.filter((h, i) => PII_HEADERS.test(h) && !Object.values(ix).includes(i));
  const cell = (r: string[], key: string) => (ix[key] === null || ix[key] === undefined ? "" : (r[ix[key]!] ?? ""));

  const base = {
    format,
    formatLabel: SCHEDULE_FORMATS[format].label,
    confidence: SCHEDULE_FORMATS[format].confidence,
    headers: table.headers,
    mapping: resolved.mapping,
    totalRows: table.rows.length,
    ignoredColumns,
  };
  const empty = (extra: Partial<ScheduleParse>): ScheduleParse => ({
    ...base,
    rows: [],
    employees: [],
    errors: [],
    warnings,
    missingRequired: [],
    needsMapping: false,
    openShiftsSkipped: 0,
    dateRange: null,
    weeks: [],
    ...extra,
    // A file whose columns we could not recognise is not a "certain" match for any layout.
    ...(extra.needsMapping ? { confidence: "low" as Confidence } : {}),
  });
  if (table.headers.length === 0) return empty({ errors: [{ row: 1, message: "The file is empty." }] });

  // What is required depends on the layout: a name (one column or first+last), a start that carries a date or a
  // separate date column, and an end or an hours column.
  const dateOrderOpt = options.dateOrder && options.dateOrder !== "auto" ? options.dateOrder : null;
  const order: "mdy" | "dmy" = dateOrderOpt ?? detectDateOrder([...table.rows.map((r) => cell(r, "date")), ...table.rows.map((r) => cell(r, "start"))]);
  if (!dateOrderOpt && order === "dmy") warnings.push("Dates look like day/month/year; reading them that way.");
  const firstStart = table.rows.map((r) => cell(r, "start")).find((v) => v.trim() !== "");
  const startHasDate = firstStart ? readMoment(firstStart, order, tz, local)?.date != null : false;

  const missing: string[] = [];
  if (ix.employee === null && ix.firstName === null && ix.lastName === null) missing.push("employee");
  if (ix.start === null) missing.push("start");
  if (ix.end === null && ix.hours === null) missing.push("end");
  if (ix.date === null && !(ix.start !== null && startHasDate)) missing.push("date");
  if (missing.length > 0) {
    warnings.push(`Could not find a column for: ${missing.join(", ")}. Choose them in the mapping step.`);
    return empty({ missingRequired: missing, needsMapping: true });
  }

  if (ix.role === null) warnings.push("No role column found: every shift is 'Staff', and wages come from employee or role defaults.");
  if (ix.department === null) warnings.push("No department column: FOH / BOH / Management is guessed from each role title.");
  if (ix.breakMinutes === null) warnings.push("No unpaid break column: shifts are treated as fully paid.");
  if (ix.hourlyRate === null && ix.baseRate === null) warnings.push("No wage column: wages come from the employee roster, then your role defaults.");
  const brk = ix.breakMinutes !== null ? breakUnit(table.headers[ix.breakMinutes], table.rows.map((r) => cell(r, "breakMinutes"))) : "minutes";
  if (ix.breakMinutes !== null && !/minute|hour/i.test(table.headers[ix.breakMinutes])) warnings.push(`Reading the "${table.headers[ix.breakMinutes]}" column as ${brk}.`);

  const rows: ScheduleRow[] = [];
  const seen = new Set<string>();
  let dupes = 0;
  let open = 0;
  let converted = 0;
  let inferredDept = 0;
  let longShifts = 0;
  let salaryRates = 0;

  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i];
    const line = table.lines[i];
    const err = (field: string, message: string, value?: string) => errors.push({ row: line, field, message, value: value === undefined || value === "" ? undefined : value });

    // Name
    let name = cell(r, "employee").trim();
    if (!name) name = `${cell(r, "firstName").trim()} ${cell(r, "lastName").trim()}`.trim();
    if (ix.employee !== null && !name && ix.firstName !== null) name = `${cell(r, "firstName").trim()} ${cell(r, "lastName").trim()}`.trim();
    if (!name) {
      // No employee: an open / unassigned shift. Not an error, but it is not staff.
      const nothing = r.every((c) => !c.trim());
      if (!nothing) open++;
      continue;
    }
    const openFlag = cell(r, "openFlag").trim().toLowerCase();
    if (ix.openFlag !== null && /^(open|true|yes|y|1|unassigned|open ?shift)$/.test(openFlag)) {
      open++;
      continue;
    }
    name = cleanName(name);

    // Start / date
    const startRaw = cell(r, "start");
    const start = readMoment(startRaw, order, tz, local);
    if (!start || !start.time) {
      err("start", startRaw.trim() ? "Not a recognizable start time." : "Start time is missing.", startRaw);
      continue;
    }
    let date = start.date;
    if (!date) {
      const dateRaw = cell(r, "date");
      const d = dateRaw.trim() ? parseDateTimeCell(local ? stripZone(dateRaw) : dateRaw, order, tz) : null;
      if (!d) {
        err("date", dateRaw.trim() ? "Not a recognizable date." : "Shift date is missing.", dateRaw);
        continue;
      }
      date = d.date;
    }
    if (/(Z|[+-]\d{2}:?\d{2})$/i.test(startRaw.trim()) && !local) converted++;

    // End
    let endTime: string | null = null;
    let endDate: string | null = null;
    const endRaw = cell(r, "end");
    if (endRaw.trim()) {
      const e = readMoment(endRaw, order, tz, local);
      if (!e || !e.time) {
        err("end", "Not a recognizable end time.", endRaw);
        continue;
      }
      endTime = e.time;
      endDate = e.date;
      const endDateRaw = cell(r, "endDate");
      if (!endDate && endDateRaw.trim()) {
        const d = parseDateTimeCell(local ? stripZone(endDateRaw) : endDateRaw, order, tz);
        if (!d) {
          err("endDate", "Not a recognizable end date.", endDateRaw);
          continue;
        }
        endDate = d.date;
      }
    } else if (ix.hours !== null) {
      const h = parseMoney(cell(r, "hours"));
      if (h === null || h <= 0 || h > 24) {
        err("hours", "Hours must be a number between 0 and 24.", cell(r, "hours"));
        continue;
      }
      const startMin = toMinutes(start.time);
      const total = startMin + Math.round(h * 60);
      endTime = `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
      endDate = total >= 1440 ? addDays(date, 1) : date;
    } else {
      err("end", "End time is missing.");
      continue;
    }

    let crosses: boolean;
    if (endDate) {
      const diff = daysBetween(date, endDate);
      if (diff < 0 || diff > 1) {
        err("end", "The end date is more than a day after the start.", `${date} -> ${endDate}`);
        continue;
      }
      crosses = diff === 1;
      if (!crosses && toMinutes(endTime) <= toMinutes(start.time)) {
        err("end", "The end is not after the start.", `${start.time} -> ${endTime}`);
        continue;
      }
      if (crosses && toMinutes(endTime) > toMinutes(start.time)) {
        err("end", "A shift can't run longer than 24 hours.", `${date} ${start.time} -> ${endDate} ${endTime}`);
        continue;
      }
    } else {
      if (toMinutes(endTime) === toMinutes(start.time)) {
        err("end", "Start and end are the same time.", endTime);
        continue;
      }
      crosses = endsNextDay(start.time, endTime);
    }

    // Break
    let breakMinutes = 0;
    if (ix.breakMinutes !== null) {
      const b = readBreak(cell(r, "breakMinutes"), brk);
      if (b === null || b < 0 || b > 480) {
        err("breakMinutes", "Break must be minutes (or h:mm) between 0 and 480.", cell(r, "breakMinutes"));
        continue;
      }
      breakMinutes = b;
    }

    // Rate
    let hourlyRate: number | null = null;
    const rateRaw = cell(r, "hourlyRate").trim() || cell(r, "baseRate");
    if (rateRaw.trim()) {
      let v = parseMoney(rateRaw);
      if (v === null || v < 0) {
        err("hourlyRate", "Hourly rate is not a number.", rateRaw);
        continue;
      }
      if (v >= 1000) {
        v = Math.round((v / 2080) * 100) / 100; // an annual salary: convert to hourly
        salaryRates++;
      } else if (v > 300) {
        err("hourlyRate", "That hourly rate looks too high to be real.", rateRaw);
        continue;
      }
      hourlyRate = v;
    }

    // Role and department
    const role = cell(r, "role").trim() || "Staff";
    const deptRaw = cell(r, "department").trim();
    let department = deptRaw ? normalizeDepartment(deptRaw) : null;
    let inferred = false;
    if (!department) {
      department = inferDepartment(role) ?? "FOH";
      inferred = true;
      inferredDept++;
    }

    const shift: ScheduleRow = {
      line,
      employeeName: name,
      externalId: cell(r, "externalId").trim() || null,
      role,
      department,
      departmentInferred: inferred,
      station: cell(r, "station").trim() || null,
      date,
      start: start.time,
      end: endTime,
      endsNextDay: crosses,
      breakMinutes,
      hourlyRate,
    };
    const dupKey = `${shift.externalId ?? shift.employeeName.toLowerCase()}|${date}|${shift.start}|${shift.end}|${role.toLowerCase()}`;
    if (seen.has(dupKey)) {
      dupes++;
      continue;
    }
    seen.add(dupKey);

    const hrs = paidHours({ start: shift.start, end: shift.end, breakMinutes });
    if (hrs <= 0) {
      err("breakMinutes", "The unpaid break is as long as the whole shift.", String(breakMinutes));
      continue;
    }
    if (hrs > 16) longShifts++;
    rows.push(shift);
  }

  if (open > 0) warnings.push(`${open} open or unassigned shift${open === 1 ? "" : "s"} (no employee) skipped.`);
  if (dupes > 0) warnings.push(`${dupes} duplicate row${dupes === 1 ? "" : "s"} (same person, day and times) skipped.`);
  if (converted > 0 && !local) warnings.push(`${converted} times carried a time zone and were converted to ${tz}. If the times look off by hours, choose "Times are already local".`);
  if (inferredDept > 0 && ix.department !== null) warnings.push(`${inferredDept} shifts had an unknown department; guessed from the role.`);
  if (longShifts > 0) warnings.push(`${longShifts} shift${longShifts === 1 ? " is" : "s are"} longer than 16 paid hours. Check the times.`);
  if (salaryRates > 0) warnings.push(`${salaryRates} wage value${salaryRates === 1 ? " was" : "s were"} over $1,000 and read as ${salaryRates === 1 ? "an annual salary" : "annual salaries"} and converted to hourly (salary / 2,080).`);
  if (ix.hours !== null && ix.end === null) warnings.push("No end time column: end times were calculated from start time plus hours.");

  // Overlaps for the same person are almost always a mistake worth surfacing.
  const byPerson = new Map<string, ScheduleRow[]>();
  for (const r of rows) {
    const k = r.externalId ?? r.employeeName.toLowerCase();
    byPerson.set(k, [...(byPerson.get(k) ?? []), r]);
  }
  let overlaps = 0;
  for (const list of byPerson.values()) {
    const spans = list.map((s) => {
      const a = daysBetween("2000-01-01", s.date) * 1440 + toMinutes(s.start);
      return { a, b: a + (toMinutes(s.end) <= toMinutes(s.start) ? toMinutes(s.end) + 1440 - toMinutes(s.start) : toMinutes(s.end) - toMinutes(s.start)) };
    });
    spans.sort((x, y) => x.a - y.a);
    for (let i = 1; i < spans.length; i++) if (spans[i].a < spans[i - 1].b) overlaps++;
  }
  if (overlaps > 0) warnings.push(`${overlaps} shift${overlaps === 1 ? " overlaps" : "s overlap"} another shift for the same person.`);

  const employees: ParsedEmployee[] = Array.from(byPerson.entries()).map(([key, list]) => ({
    key,
    name: list[0].employeeName,
    externalId: list.find((s) => s.externalId)?.externalId ?? null,
    role: modeOf(list.map((s) => s.role)) ?? "Staff",
    department: modeOf(list.map((s) => s.department)) ?? "FOH",
    hourlyRate: modeOf(list.map((s) => s.hourlyRate).filter((x): x is number => x !== null)) ?? null,
    shifts: list.length,
    hours: Math.round(list.reduce((s, x) => s + paidHours({ start: x.start, end: x.end, breakMinutes: x.breakMinutes }), 0) * 100) / 100,
  }));

  const dates = rows.map((r) => r.date).sort();
  const wso = options.weekStartsOn ?? 1;
  return {
    ...base,
    rows,
    employees: employees.sort((a, b) => a.name.localeCompare(b.name)),
    errors,
    warnings,
    missingRequired: [],
    needsMapping: false,
    openShiftsSkipped: open,
    dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    weeks: Array.from(new Set(dates.map((d) => weekStartOf(d, wso)))).sort(),
  };
}

/* ------------------------------------------------------------------ templates */

export const SCHEDULE_TEMPLATE_CSV = toCsv([
  ["employee", "employee_id", "role", "department", "date", "start_time", "end_time", "break_minutes", "hourly_rate"],
  ["Alex Rivera", "E-101", "Server", "FOH", "2026-12-07", "16:00", "22:00", 0, 22],
  ["Sam Okafor", "E-102", "Line Cook", "BOH", "2026-12-07", "15:00", "23:30", 30, 34],
  ["Jordan Lee", "E-103", "Bartender", "FOH", "2026-12-07", "17:00", "01:00", 30, ""],
  ["Casey Morgan", "", "Manager", "Mgmt", "2026-12-08", "10:00", "18:00", 30, 42],
]);

export const SCHEDULE_FORMAT_LIST = (Object.keys(SCHEDULE_FORMATS) as ScheduleFormat[]).map((k) => ({ key: k, ...SCHEDULE_FORMATS[k] }));
