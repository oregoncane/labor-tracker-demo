/** Browser notification helpers for the demo. Everything runs locally: no push server involved. */

const BASE = import.meta.env.BASE_URL; // "/labor-tracker-demo/"

export type NotifyState =
  | "checking"
  | "unsupported" // no service workers / Notification API in this browser
  | "ios-needs-install" // iPhone/iPad Safari tab: must Add to Home Screen first (iOS 16.4+)
  | "denied"
  | "default" // can ask
  | "granted";

export function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function getNotifyState(): NotifyState {
  // iOS only exposes Notification to Home Screen web apps, so a Safari tab looks "unsupported".
  if (isIos() && !isStandalone()) return "ios-needs-install";
  if (!("serviceWorker" in navigator) || !("Notification" in window)) return "unsupported";
  return Notification.permission as NotifyState;
}

/** Register the service worker (scope = the demo's base path). Resolves null if it cannot. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE });
  } catch {
    return null;
  }
}

export type DemoAlert = { title: string; body: string; tag: string };

/** The alert used by the "Send test notification" button. Mirrors what the full product sends. */
export const TEST_ALERT: DemoAlert = {
  title: "Labor 32.4% vs 30% target",
  body: "Sales are 18% under forecast. Consider sending 1 server home (Server 4, saves about $88) to finish the night near 29.6%.",
  tag: "labor-over-target",
};

/** Show a notification through the service worker, the way a real push would appear. */
export async function showDemoNotification(alert: DemoAlert): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("Notification" in window) || Notification.permission !== "granted") return false;
  try {
    const reg = (await navigator.serviceWorker.getRegistration(BASE)) ?? (await registerServiceWorker());
    if (!reg) return false;
    // showNotification needs an ACTIVE worker; `ready` waits for the first install to finish.
    const active = reg.active ? reg : await navigator.serviceWorker.ready;
    await active.showNotification(alert.title, {
      body: alert.body,
      icon: `${BASE}icons/icon-192.png`,
      badge: `${BASE}icons/badge-96.png`,
      tag: alert.tag,
      data: { url: BASE },
    });
    return true;
  } catch {
    return false;
  }
}
