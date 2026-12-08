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
};

export const DEFAULT_LOCATION: LocationSettings = { hours: DEFAULT_HOURS, state: "", minWage: NV_DEFAULT_MIN_WAGE, splhTarget: null, salariedManagers: false };
const KEY = "labor-demo:location-settings:v1";

export function sanitizeLocation(raw: unknown): LocationSettings {
  if (!raw || typeof raw !== "object") return DEFAULT_LOCATION;
  const r = raw as Partial<LocationSettings>;
  const mw = typeof r.minWage === "number" && Number.isFinite(r.minWage) && r.minWage > 0 && r.minWage < 100 ? r.minWage : NV_DEFAULT_MIN_WAGE;
  const splh = typeof r.splhTarget === "number" && Number.isFinite(r.splhTarget) && r.splhTarget > 0 && r.splhTarget < 10000 ? r.splhTarget : null;
  return { hours: sanitizeHours(r.hours), state: normalizeState(r.state), minWage: mw, splhTarget: splh, salariedManagers: r.salariedManagers === true };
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
