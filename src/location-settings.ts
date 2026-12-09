/** Restaurant settings shared by every section: hours of service, overtime state, labor-hour budget. Saved in this browser. */
import { useEffect, useState } from "react";
import { DEFAULT_HOURS, sanitizeHours, type HoursOfService } from "./lib/hours-of-service";
import { NV_DEFAULT_MIN_WAGE, normalizeState, type OtPolicy } from "./lib/overtime";

export type LocationSettings = {
  hours: HoursOfService;
  /** "" = federal weekly 40 only. */
  state: string;
  minWage: number;
  /** null = derived from history. */
  splhTarget: number | null;
  salariedManagers: boolean;
  /** Labor hours per guest target (used when the productivity target is "hpg" or "both"). */
  hoursPerGuestTarget: number | null;
  /** Which productivity target sits next to labor % in the hours budget. */
  productivity: ProductivityTarget;
  /** Fixed shifts the builder always includes (e.g. a prep cook 8am-2pm). Weekdays Sunday first, like hours. */
  requiredShifts: RequiredShift[];
};

/** Which productivity target(s) sit next to labor %: SPLH, labor hours per guest, or both. */
export type ProductivityTarget = "splh" | "hpg" | "both";
export type RequiredShift = { id: string; position: string; days: boolean[]; /** minutes after midnight */ start: number; end: number };

export const DEFAULT_LOCATION: LocationSettings = { hours: DEFAULT_HOURS, state: "", minWage: NV_DEFAULT_MIN_WAGE, splhTarget: null, salariedManagers: false, hoursPerGuestTarget: null, productivity: "splh", requiredShifts: [] };
const KEY = "labor-demo:location-settings:v1";

export function sanitizeLocation(raw: unknown): LocationSettings {
  if (!raw || typeof raw !== "object") return DEFAULT_LOCATION;
  const r = raw as Partial<LocationSettings>;
  const mw = typeof r.minWage === "number" && Number.isFinite(r.minWage) && r.minWage > 0 && r.minWage < 100 ? r.minWage : NV_DEFAULT_MIN_WAGE;
  const splh = typeof r.splhTarget === "number" && Number.isFinite(r.splhTarget) && r.splhTarget > 0 && r.splhTarget < 10000 ? r.splhTarget : null;
  const hpg = typeof r.hoursPerGuestTarget === "number" && Number.isFinite(r.hoursPerGuestTarget) && r.hoursPerGuestTarget > 0 && r.hoursPerGuestTarget < 20 ? r.hoursPerGuestTarget : null;
  const productivity: ProductivityTarget = r.productivity === "hpg" || r.productivity === "both" ? r.productivity : "splh";
  return { hours: sanitizeHours(r.hours), state: normalizeState(r.state), minWage: mw, splhTarget: splh, salariedManagers: r.salariedManagers === true, hoursPerGuestTarget: hpg, productivity, requiredShifts: sanitizeRequiredShifts(r.requiredShifts) };
}

export const policyOf = (s: LocationSettings): OtPolicy => ({ state: s.state, minWage: s.minWage });

export function useLocationSettings(): [LocationSettings, (s: LocationSettings) => void] {
  const [s, setS] = useState<LocationSettings>(() => {
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
      return raw ? sanitizeLocation(JSON.parse(raw)) : DEFAULT_LOCATION;
    } catch {
      return DEFAULT_LOCATION;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* private mode: settings just won't persist */
    }
  }, [s]);
  return [s, (n) => setS(sanitizeLocation(n))];
}

export function sanitizeRequiredShifts(raw: unknown): RequiredShift[] {
  if (!Array.isArray(raw)) return [];
  const out: RequiredShift[] = [];
  raw.slice(0, 60).forEach((x, i) => {
    if (!x || typeof x !== "object") return;
    const r = x as Partial<RequiredShift>;
    const start = Math.round(Number(r.start) / 15) * 15;
    const end = Math.round(Number(r.end) / 15) * 15;
    if (typeof r.position !== "string" || !r.position.trim() || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    out.push({ id: typeof r.id === "string" && r.id ? r.id : `req${i + 1}`, position: r.position.trim().slice(0, 40), days: Array.from({ length: 7 }, (_, d) => (Array.isArray(r.days) ? r.days[d] === true : false)), start: Math.max(0, start), end: Math.min(30 * 60, end) });
  });
  return out;
}
