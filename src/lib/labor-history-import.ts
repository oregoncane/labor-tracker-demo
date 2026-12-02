/**
 * Historical labor import for the Schedule Builder: labor hours by position and hour.
 *
 * Accepts two layouts (auto-detected by column, both through the same mapping step as the other imports):
 *   1. Hourly totals: date, hour, position, hours [, labor_cost]  (hours = person-hours worked in that hour,
 *      so 3 servers for the full hour = 3).
 *   2. Punches / shifts: date, clock_in, clock_out, position [, paid hours] [, labor_cost | hourly_rate]
 *      (a timecard or schedule export). Each span is split across the clock hours it covers; if a paid-hours
 *      column is present, the span is scaled to it (unpaid breaks), and labor $ is apportioned by time.
 * Spans that run past midnight stay on the date they started (business day, 4am rollover); explicit
 * date + hour rows are taken as given.
 *
 * PRIVACY: employee names, ids, emails and phones are never read. Only position, department, hours and $.
 * Pure: no I/O, runs unchanged in the browser demo.
 */
import { parseCsvTable, toCsv } from "./csv";
import {
  detectDateOrder,
  parseDateTimeCell,
  parseMoney,
  parseTimeCell,
  resolveMapping,
  type DateOrder,
  type FieldSpec,
  type RowError,
} from "./history-import";
import { inferDepartment, normalizeDepartment, type Department } from "./schedule";

export type LaborHistoryRow = {
  date: string;
  hour: number;
  position: string;
  department: Department;
  /** Person-hours worked in this clock hour. */
  hours: number;
  /** Labor $ for those hours when the file had it (or an hourly rate); null otherwise. */
  laborCost: number | null;
};

export const LABOR_HISTORY_FIELDS: FieldSpec[] = [
  { key: "date", label: "Date", required: true, aliases: ["date", "businessdate", "workdate", "shiftdate", "day", "punchdate", "clockindate"] },
  { key: "hour", label: "Hour (hourly layout)", aliases: ["hour", "hourofday", "timeslot", "hourstart", "interval", "intervalstart"] },
  { key: "clockIn", label: "Clock in / start (punch layout)", aliases: ["clockin", "clockintime", "timein", "in", "punchin", "starttime", "start", "shiftstart", "clockedin", "inpunch", "inat"] },
  { key: "clockOut", label: "Clock out / end (punch layout)", aliases: ["clockout", "clockouttime", "timeout", "out", "punchout", "endtime", "end", "shiftend", "clockedout", "outpunch", "outat"] },
  { key: "position", label: "Position / role", required: true, aliases: ["position", "role", "job", "jobtitle", "jobname", "positionname", "shiftposition", "rolename", "laborposition", "labourposition", "jobcode"] },
  { key: "department", label: "Department (optional)", aliases: ["department", "dept", "departmentname", "area", "fohboh"] },
  { key: "hours", label: "Hours", aliases: ["hours", "laborhours", "labourhours", "paidhours", "totalhours", "hoursworked", "workedhours", "regularhours", "hrs", "duration"] },
  { key: "laborCost", label: "Labor $ (optional)", aliases: ["laborcost", "labourcost", "labor", "labour", "wages", "laborpay", "totalpay", "pay", "cost", "laborcostamount", "totalwages", "grosspay"] },
  { key: "hourlyRate", label: "Hourly rate (optional)", aliases: ["hourlyrate", "rate", "payrate", "wage", "wagerate", "hourlywage"] },
];

export type LaborHistoryParseOptions = {
  mapping?: Record<string, string | null>;
  timeZone?: string;
  dateOrder?: DateOrder;
  rolloverHour?: number;
};

export type LaborHistoryParse = {
  layout: "hourly" | "punches" | "unknown";
  rows: LaborHistoryRow[];
  errors: RowError[];
  warnings: string[];
  headers: string[];
  mapping: Record<string, string | null>;
  missingRequired: string[];
  needsMapping: boolean;
  totalRows: number;
  dateRange: { from: string; to: string } | null;
  positions: string[];
  ignoredColumns: string[];
};

const PII = /name|email|e-mail|phone|mobile|address|ssn|social|birth|employee ?id|empid|badge|payroll/i;
const round4 = (n: number) => Math.round(n * 10000) / 10000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const addDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function parseHour(raw: string, tz: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{1,2}$/.test(s)) {
    const n = Number(s);
    return n >= 0 && n <= 23 ? n : null;
  }
  // "17:00-18:00" style intervals: take the start.
  const first = s.split(/\s*[-–]\s*/)[0];
  const t = parseTimeCell(first, tz);
  return t ? Number(t.slice(0, 2)) : null;
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Split a span [startMin, endMin) (minutes from the date's midnight; end may exceed 1440) into clock hours. */
export function splitSpanByHour(startMin: number, endMin: number): { dayOffset: number; hour: number; minutes: number }[] {
  const out: { dayOffset: number; hour: number; minutes: number }[] = [];
  for (let t = startMin; t < endMin; ) {
    const hourStart = Math.floor(t / 60) * 60;
    const next = Math.min(endMin, hourStart + 60);
    const abs = Math.floor(t / 60);
    out.push({ dayOffset: Math.floor(abs / 24), hour: abs % 24, minutes: next - t });
    t = next;
  }
  return out;
}

export function parseLaborHistoryCsv(text: string, options: LaborHistoryParseOptions = {}): LaborHistoryParse {
  const tz = options.timeZone ?? "America/Los_Angeles";
  const rollover = options.rolloverHour ?? 4;
  const table = parseCsvTable(text);
  const resolved = resolveMapping(table.headers, LABOR_HISTORY_FIELDS, options.mapping);
  const idx = resolved.indexes;
  const warnings: string[] = [];
  const errors: RowError[] = [];
  const hasHourly = idx.hour !== null && idx.hours !== null;
  const hasPunch = idx.clockIn !== null && idx.clockOut !== null;
  const layout: LaborHistoryParse["layout"] = hasPunch ? "punches" : hasHourly ? "hourly" : "unknown";
  const missing = [...resolved.missingRequired];
  if (layout === "unknown") {
    if (idx.hour === null && idx.clockIn === null) missing.push("hour");
    if (idx.hour !== null && idx.hours === null) missing.push("hours");
    if (idx.clockIn !== null && idx.clockOut === null) missing.push("clockOut");
  }
  const used = new Set(Object.values(idx).filter((v): v is number => v !== null));
  const ignoredColumns = table.headers.filter((h, i) => !used.has(i) && h.trim() !== "");
  if (ignoredColumns.some((h) => PII.test(h))) warnings.push("Employee names / ids / contact columns were ignored: only position, hours and labor $ are used.");
  const base = { layout, headers: table.headers, mapping: resolved.mapping, missingRequired: missing, needsMapping: missing.length > 0, totalRows: table.rows.length, ignoredColumns };
  if (table.headers.length === 0) return { ...base, rows: [], errors: [{ row: 1, message: "The file is empty." }], warnings, dateRange: null, positions: [], needsMapping: false };
  if (base.needsMapping) return { ...base, rows: [], errors, warnings, dateRange: null, positions: [] };

  const cell = (r: string[], k: string) => (idx[k] === null || idx[k] === undefined ? "" : (r[idx[k]!] ?? "").trim());
  const order = options.dateOrder && options.dateOrder !== "auto" ? options.dateOrder : detectDateOrder(table.rows.map((r) => cell(r, "date")));
  const acc = new Map<string, LaborHistoryRow & { costKnown: boolean }>();
  const add = (date: string, hour: number, position: string, department: Department, hours: number, cost: number | null) => {
    const key = `${date}|${hour}|${position.toLowerCase()}`;
    const cur = acc.get(key);
    if (cur) {
      cur.hours += hours;
      if (cost === null) cur.costKnown = false;
      else cur.laborCost = (cur.laborCost ?? 0) + cost;
    } else acc.set(key, { date, hour, position, department, hours, laborCost: cost, costKnown: cost !== null });
  };
  const deptFor = (position: string, raw: string): Department => normalizeDepartment(raw) ?? inferDepartment(position) ?? "FOH";
  let guessedDept = 0;

  table.rows.forEach((r, i) => {
    const rowNo = i + 2;
    if (r.every((c) => !c.trim())) return;
    const d = parseDateTimeCell(cell(r, "date"), order, tz);
    if (!d) return void errors.push({ row: rowNo, field: "date", message: "Unrecognized date.", value: cell(r, "date") });
    const position = cell(r, "position").replace(/\s+/g, " ");
    if (!position) return void errors.push({ row: rowNo, field: "position", message: "Missing position." });
    const deptRaw = cell(r, "department");
    if (!deptRaw && !inferDepartment(position)) guessedDept++;
    const dept = deptFor(position, deptRaw);
    const costRaw = cell(r, "laborCost");
    const cost = costRaw ? parseMoney(costRaw) : null;
    if (costRaw && (cost === null || cost < 0)) return void errors.push({ row: rowNo, field: "laborCost", message: "Labor $ must be a non-negative amount.", value: costRaw });
    const rateRaw = cell(r, "hourlyRate");
    const rate = rateRaw ? parseMoney(rateRaw) : null;

    if (layout === "hourly") {
      const hour = parseHour(cell(r, "hour"), tz);
      if (hour === null) return void errors.push({ row: rowNo, field: "hour", message: "Hour must be 0-23 or a time like 5 PM.", value: cell(r, "hour") });
      const hours = Number(cell(r, "hours").replace(/,/g, ""));
      if (!Number.isFinite(hours) || hours < 0 || hours > 200) return void errors.push({ row: rowNo, field: "hours", message: "Hours must be a number between 0 and 200.", value: cell(r, "hours") });
      if (hours === 0) return;
      add(d.date, hour, position, dept, hours, cost ?? (rate !== null ? round2(rate * hours) : null));
      return;
    }

    const inCell = cell(r, "clockIn");
    const outCell = cell(r, "clockOut");
    const inDt = parseDateTimeCell(inCell, order, tz);
    const outDt = parseDateTimeCell(outCell, order, tz);
    const inT = inDt?.time ?? parseTimeCell(inCell, tz);
    const outT = outDt?.time ?? parseTimeCell(outCell, tz);
    if (!inT) return void errors.push({ row: rowNo, field: "clockIn", message: "Unrecognized clock-in time.", value: inCell });
    if (!outT) {
      if (!outCell) return void errors.push({ row: rowNo, field: "clockOut", message: "No clock-out (still open?): skipped." });
      return void errors.push({ row: rowNo, field: "clockOut", message: "Unrecognized clock-out time.", value: outCell });
    }
    // Business day = the date column. Full date-time cells are placed relative to it; a clock-in before the
    // rollover hour belongs to the previous business day (a 1am clock-in is last night's shift).
    let date = d.date;
    const dayDiff = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
    let startMin = toMin(inT) + (inDt?.date ? 1440 * dayDiff(inDt.date) : 0);
    let endMin = toMin(outT) + (outDt?.date ? 1440 * dayDiff(outDt.date) : 0);
    if (startMin < rollover * 60) {
      // With a full date-time the calendar date moves back a day; a time-only cell is already on the business date.
      if (inDt?.date) date = addDay(date, -1);
      startMin += 1440;
      endMin += 1440;
    }
    while (endMin <= startMin) endMin += 1440;
    if (endMin - startMin > 18 * 60) return void errors.push({ row: rowNo, field: "clockOut", message: "Shift longer than 18 hours: check the clock-out." });
    const spanHours = (endMin - startMin) / 60;
    const paidRaw = cell(r, "hours");
    const paid = paidRaw ? Number(paidRaw.replace(/,/g, "")) : spanHours;
    if (!Number.isFinite(paid) || paid < 0 || paid > spanHours + 0.01) return void errors.push({ row: rowNo, field: "hours", message: "Paid hours must be between 0 and the clocked span.", value: paidRaw });
    if (paid === 0) return;
    const scale = paid / spanHours;
    const totalCost = cost ?? (rate !== null ? rate * paid : null);
    for (const part of splitSpanByHour(startMin, endMin)) {
      const h = (part.minutes / 60) * scale;
      // Hours past midnight stay on the business day (keyed by clock hour).
      add(date, part.hour, position, dept, h, totalCost === null ? null : (totalCost * h) / paid);
    }
  });

  if (guessedDept > 0) warnings.push(`${guessedDept} row(s) had no department and a position we could not classify: counted as FOH.`);
  const rows = Array.from(acc.values())
    .map(({ costKnown, ...r }) => ({ ...r, hours: round4(r.hours), laborCost: costKnown && r.laborCost !== null ? round2(r.laborCost) : null }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour || a.position.localeCompare(b.position));
  const dates = rows.map((r) => r.date).sort();
  if (rows.length && rows.every((r) => r.laborCost === null)) warnings.push("No labor $ or hourly rate column: labor cost will be estimated from role wages.");
  return {
    ...base,
    rows,
    errors,
    warnings,
    dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    positions: Array.from(new Set(rows.map((r) => r.position))).sort(),
  };
}

export const LABOR_HISTORY_TEMPLATE_CSV = toCsv([
  ["date", "hour", "position", "department", "hours", "labor_cost"],
  ["2026-11-06", 17, "Server", "FOH", 4, 68],
  ["2026-11-06", 17, "Line Cook", "BOH", 3, 72],
  ["2026-11-06", 17, "Manager", "Mgmt", 1, 31],
]);

export const LABOR_PUNCHES_TEMPLATE_CSV = toCsv([
  ["date", "clock_in", "clock_out", "position", "paid_hours", "hourly_rate"],
  ["2026-11-06", "16:00", "22:30", "Server", 6, 17],
  ["2026-11-06", "15:00", "23:30", "Line Cook", 8, 24],
  ["2026-11-06", "17:00", "01:30", "Bartender", 8, 19],
]);
