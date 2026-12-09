import { describe, expect, it } from "vitest";
import { slotNeed, buildSchedule, DEFAULT_SETTINGS } from "./schedule-builder";
import { dayBudget } from "./labor-budget";
import { sanitizeLocation } from "../location-settings";

const rule = (o: Record<string, unknown> = {}) => ({ position: "Server", department: "FOH" as const, driver: "guests" as const, ratio: 10, ratioLabel: "", minOpen: 1, max: 10, openingCrew: 1, openLeadMinutes: 30, closingCrew: 1, closeTailMinutes: 0, rampMinutes: 0, cutsPerHalfHour: 1, minShiftHours: 4, maxShiftHours: 8, window: null, ...o });
const hourly = Array.from({ length: 13 }, (_, i) => ({ hour: 9 + i, sales: 100, guests: 10 }));
const at = (need: number[], hhmm: string) => need[(Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) / 30];

describe("half-hour hours of service (regular builder)", () => {
  it("an 11:30 open: no service staffing 11:00-11:30, opening crew from 11:00 with a 30-min lead", () => {
    const svc = { closed: false, windows: [{ open: 11 * 60 + 30, close: 21 * 60 + 30 }] };
    const need = slotNeed(rule() as never, hourly, 11, 22, 0.2, svc);
    expect(at(need, "10:30")).toBe(0);
    expect(at(need, "11:00")).toBe(1); // opening crew, 30 min before 11:30
    expect(at(need, "11:30")).toBe(1);
    expect(at(need, "21:00")).toBe(1);
    expect(at(need, "21:30")).toBe(0); // closed at 9:30pm
  });
  it("hours editor accepts 15-minute times", () => {
    const loc = sanitizeLocation({ hours: Array.from({ length: 7 }, () => ({ closed: false, windows: [{ open: 11 * 60 + 15, close: 21 * 60 + 45 }] })) });
    expect(loc.hours[0].windows[0]).toEqual({ open: 675, close: 1305 });
  });
});

describe("labor hours per guest target", () => {
  it("suggested = min(labor %, guests x target) when productivity is hrs/guest", () => {
    const b = dayBudget({ label: "Mon", sales: 2000, guests: 30, rate: 20 }, { laborPct: 0.3, splh: 150, hoursPerGuest: 0.6, productivity: "hpg" });
    expect(b.byPct).toBe(30);
    expect(b.byHpg).toBe(18);
    expect(b.suggested).toBe(18);
    expect(b.binding).toBe("hrs/guest");
    const s = dayBudget({ label: "Mon", sales: 2000, guests: 30, rate: 20 }, { laborPct: 0.3, splh: 150 });
    expect(s.binding).toBe("SPLH"); // default unchanged: 2000/150 = 13.3 < 30
  });
});

describe("required shifts (regular builder)", () => {
  it("adds fixed shifts on the chosen weekdays and counts them in labor", () => {
    const base = buildSchedule({ history: { salesRows: [], laborRows: [] }, projection: { start: "2026-12-07", days: 7, total: 20000 }, settings: { ...DEFAULT_SETTINGS } });
    const withReq = buildSchedule({
      history: { salesRows: [], laborRows: [] },
      projection: { start: "2026-12-07", days: 7, total: 20000 },
      settings: { ...DEFAULT_SETTINGS, requiredShifts: [{ id: "p", position: "Prep Cook", days: [false, true, true, true, true, false, false], start: 8 * 60, end: 14 * 60 }] },
    });
    const req = withReq.shifts.filter((s) => s.required);
    expect(req).toHaveLength(4);
    expect(withReq.totals.laborHours - base.totals.laborHours).toBeGreaterThan(0);
  });
});
