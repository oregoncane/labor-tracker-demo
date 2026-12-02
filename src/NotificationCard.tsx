import { useEffect, useRef, useState } from "react";
import {
  TEST_ALERT,
  getNotifyState,
  isStandalone,
  showDemoNotification,
  type DemoAlert,
  type NotifyState,
} from "./notifications";

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

/**
 * "Send test notification" + install hints. `autoAlert` is the alert the demo would push right now
 * (or null). Once notifications are granted it fires automatically, at most once per `autoKey`
 * (the scenario), so prospects see it happen when they push labor over target.
 */
export default function NotificationCard({
  autoAlert,
  autoKey,
  card,
  btn,
  btnPrimary,
}: {
  autoAlert: DemoAlert | null;
  autoKey: string;
  card: string;
  btn: string;
  btnPrimary: string;
}) {
  const [state, setState] = useState<NotifyState>("checking");
  const [message, setMessage] = useState<string | null>(null);
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const fired = useRef<Set<string>>(new Set());

  useEffect(() => {
    setState(getNotifyState());
    setInstalled(isStandalone());
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallEvent(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  // Automatic demo alert: only after permission is granted, once per scenario.
  const autoTitle = autoAlert?.title;
  useEffect(() => {
    if (state !== "granted" || !autoAlert || fired.current.has(autoKey)) return;
    fired.current.add(autoKey);
    void showDemoNotification({ ...autoAlert, tag: "demo-" + autoKey }).then((ok) => {
      if (ok) setMessage("Alert sent: labor went over target in this scenario.");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, autoKey, autoTitle]);

  async function sendTest() {
    setMessage(null);
    let current = state;
    if (current === "default") {
      const result = await Notification.requestPermission();
      current = result as NotifyState;
      setState(current);
    }
    if (current === "denied") return;
    if (current !== "granted") {
      setMessage("Notifications were not enabled.");
      return;
    }
    const ok = await showDemoNotification(TEST_ALERT);
    setMessage(ok ? "Sent. Check your notifications." : "Could not show the notification in this browser.");
  }

  async function install() {
    if (!installEvent) return;
    await installEvent.prompt();
    setInstallEvent(null);
  }

  const canSend = state === "default" || state === "granted";

  return (
    <section id="notifications" className={`${card} scroll-mt-4`} aria-labelledby="notif-h">
      <h2 id="notif-h" className="text-lg font-semibold">Alerts on your phone</h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        The full product pushes an alert the moment labor runs over target, sales swing from forecast, or someone nears overtime. Try one here. It is generated in your browser, nothing is sent to a server.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button className={btnPrimary} disabled={!canSend} onClick={sendTest}>
          Send test notification
        </button>
        {installEvent && !installed && (
          <button className={btn} onClick={install}>
            Install app
          </button>
        )}
        {installed && <span className="text-sm text-emerald-700 dark:text-emerald-400">Running as an installed app</span>}
      </div>

      {state === "granted" && (
        <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
          Notifications are on. Pick the <strong>Slow night</strong> scenario above and labor will go over target, which sends a live alert (once per scenario).
        </p>
      )}
      {state === "ios-needs-install" && (
        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          On iPhone or iPad: tap Share, then <strong>Add to Home Screen</strong> first (iOS 16.4+). Open the demo from your Home Screen and this button will work.
        </p>
      )}
      {state === "unsupported" && (
        <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
          This browser can&apos;t show notifications from a web page, so the alert preview is unavailable here. The alerts section below shows what would be sent. Try Chrome, Edge, Firefox or Safari 16+.
        </p>
      )}
      {state === "denied" && (
        <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
          Notifications are blocked for this site. Allow them in your browser or phone settings, then reload.
        </p>
      )}
      {state !== "ios-needs-install" && state !== "unsupported" && !installed && (
        <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
          Install it like an app: Chrome and Edge show an Install button, Safari on iPhone uses Share, Add to Home Screen.
        </p>
      )}
      {message && (
        <p role="status" className="mt-3 text-sm text-zinc-800 dark:text-zinc-200">
          {message}
        </p>
      )}
    </section>
  );
}
