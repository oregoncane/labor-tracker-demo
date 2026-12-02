/**
 * Turns parsed schedule rows into an import plan: which employees already exist, which must be created (or
 * flagged), and what rate each shift is costed at. Pure, so it is unit tested without a database.
 */
import type { ParsedEmployee, ScheduleRow } from "./schedule-import";
import {
  matchEmployee,
  nameKey,
  resolveRate,
  type Department,
  type RoleDefault,
  type RosterEmployee,
  type ScheduleShift,
  type WageSource,
} from "./schedule";

export type UnknownEmployeeMode = "create" | "flag";

export type PlannedShift = {
  row: ScheduleRow;
  /** Existing employee id, or null (to be created, or unmatched). */
  employeeId: string | null;
  /** Key of the employee to create (create mode); null otherwise. */
  newEmployeeKey: string | null;
  employeeKey: string;
  rate: number;
  wageSource: WageSource;
  unmatched: boolean;
};

export type PlannedEmployee = {
  key: string;
  name: string;
  externalId: string | null;
  role: string;
  department: Department;
  hourlyRate: number | null;
};

export type ImportPlan = {
  shifts: PlannedShift[];
  newEmployees: PlannedEmployee[];
  /** Names that matched more than one employee: imported as unmatched shifts for review. */
  ambiguous: string[];
  /** Names with no employee record when the mode is "flag". */
  unmatched: string[];
  /** Shifts costed at $0 because no wage was found anywhere. */
  missingWage: number;
  /** Shifts costed from a built-in estimate because no wage or org default was found. */
  estimatedWage: number;
  matchedEmployees: number;
};

const keyOf = (r: ScheduleRow) => r.externalId ?? nameKey(r.employeeName);

export function planScheduleImport(
  rows: ScheduleRow[],
  employees: ParsedEmployee[],
  roster: RosterEmployee[],
  roleDefaults: RoleDefault[],
  mode: UnknownEmployeeMode = "create",
): ImportPlan {
  const parsedByKey = new Map(employees.map((e) => [e.key, e]));
  const decided = new Map<string, { kind: "match"; employee: RosterEmployee } | { kind: "new" } | { kind: "unmatched"; ambiguous: boolean }>();
  const newEmployees = new Map<string, PlannedEmployee>();
  const ambiguous = new Set<string>();
  const unmatched = new Set<string>();
  let matched = 0;

  const decide = (r: ScheduleRow) => {
    const k = keyOf(r);
    const have = decided.get(k);
    if (have) return { k, d: have };
    const m = matchEmployee(roster, r.employeeName, r.externalId);
    let d: NonNullable<ReturnType<typeof decided.get>>;
    if (m.kind === "match") {
      d = { kind: "match", employee: m.employee };
      matched++;
    } else if (m.kind === "ambiguous") {
      d = { kind: "unmatched", ambiguous: true };
      ambiguous.add(r.employeeName);
    } else if (mode === "create") {
      d = { kind: "new" };
      const p = parsedByKey.get(r.externalId ?? r.employeeName.toLowerCase()) ?? null;
      newEmployees.set(k, {
        key: k,
        name: r.employeeName,
        externalId: r.externalId,
        role: p?.role ?? r.role,
        department: p?.department ?? r.department,
        hourlyRate: p?.hourlyRate ?? null,
      });
    } else {
      d = { kind: "unmatched", ambiguous: false };
      unmatched.add(r.employeeName);
    }
    decided.set(k, d);
    return { k, d };
  };

  let missingWage = 0;
  let estimatedWage = 0;
  const shifts: PlannedShift[] = rows.map((row) => {
    const { k, d } = decide(row);
    const employee = d.kind === "match" ? d.employee : null;
    // A brand-new employee has no stored rate yet; a rate in the file is the best we have for all their shifts.
    const fileRate = row.hourlyRate ?? (d.kind === "new" ? (newEmployees.get(k)?.hourlyRate ?? null) : null);
    const { rate, source } = resolveRate({ fileRate, employee, role: row.role, roleDefaults });
    if (source === "missing") missingWage++;
    if (source === "builtin_default") estimatedWage++;
    return {
      row,
      employeeId: employee?.id ?? null,
      newEmployeeKey: d.kind === "new" ? k : null,
      employeeKey: employee ? employee.id : d.kind === "new" ? `new:${k}` : `unmatched:${nameKey(row.employeeName)}`,
      rate,
      wageSource: source,
      unmatched: d.kind === "unmatched",
    };
  });

  return {
    shifts,
    newEmployees: Array.from(newEmployees.values()),
    ambiguous: Array.from(ambiguous).sort(),
    unmatched: Array.from(unmatched).sort(),
    missingWage,
    estimatedWage,
    matchedEmployees: matched,
  };
}

/* ------------------------------------------------------------------ stored shifts -> schedule math */

export type StoredShift = {
  id: string;
  employeeId: string | null;
  employeeName: string;
  role: string;
  department: Department;
  station: string | null;
  date: string;
  start: string;
  end: string;
  endsNextDay: boolean;
  breakMinutes: number;
  wageOverride: number | null;
  wageSource: WageSource;
  unmatched: boolean;
};

/** Resolve stored shifts into costed ScheduleShifts using today's roster and role defaults. */
export function costStoredShifts(stored: StoredShift[], roster: RosterEmployee[], roleDefaults: RoleDefault[]): ScheduleShift[] {
  const byId = new Map(roster.map((e) => [e.id, e]));
  return stored.map((s) => {
    const employee = s.employeeId ? (byId.get(s.employeeId) ?? null) : null;
    const { rate } = resolveRate({ fileRate: s.wageOverride, employee, role: s.role, roleDefaults });
    return {
      employeeKey: s.employeeId ?? `unmatched:${nameKey(s.employeeName)}`,
      employeeName: employee?.name ?? s.employeeName,
      role: s.role,
      department: s.department,
      date: s.date,
      start: s.start.slice(0, 5),
      end: s.end.slice(0, 5),
      breakMinutes: s.breakMinutes,
      hourlyRate: rate,
      overtimeExempt: employee?.overtimeExempt ?? false,
    };
  });
}

/** Planned shifts as costed ScheduleShifts (what the schedule math and the preview totals work on). */
export function plannedToShifts(plan: ImportPlan): ScheduleShift[] {
  return plan.shifts.map((s) => ({
    employeeKey: s.employeeKey,
    employeeName: s.row.employeeName,
    role: s.row.role,
    department: s.row.department,
    date: s.row.date,
    start: s.row.start,
    end: s.row.end,
    breakMinutes: s.row.breakMinutes,
    hourlyRate: s.rate,
  }));
}
