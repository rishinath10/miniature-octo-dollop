import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { disablePush, enablePush, pushEnabledHere, pushSupport } from "../lib/push";
import { useToast } from "./ui";

const KEY = "dds-reminders-dismissed";

/** Offers to turn on phone reminders for hourly check-ins. `compact` = settings row. */
export function RemindersCard({ compact = false }: { compact?: boolean }) {
  const { profile } = useAuth();
  const toast = useToast();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(() => {
    try { return !compact && localStorage.getItem(KEY) === "1"; } catch { return false; }
  });
  useEffect(() => { pushEnabledHere().then(setOn).catch(() => setOn(false)); }, []);
  if (on === null || (!compact && (on || hidden))) return null;
  const support = pushSupport();

  const turnOn = async () => {
    setBusy(true);
    const err = await enablePush(profile!.id);
    setBusy(false);
    if (err) return toast(err, "error");
    setOn(true);
    toast("Reminders are on for this device");
  };
  const turnOff = async () => {
    await disablePush();
    setOn(false);
    toast("Reminders turned off for this device");
  };

  if (compact) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm">
          <div className="font-semibold">Check-in reminders on this device</div>
          <div className="text-navy/60">{on ? "On. You'll get a notification when a check-in is due." : support === "ios-install" ? "On iPhone, add the app to your Home Screen first." : "Off."}</div>
        </div>
        {on ? <button className="btn-ghost ring-1 ring-cream-200" onClick={turnOff}>Turn off</button>
          : <button className="btn-primary" disabled={busy || support !== "ok"} onClick={turnOn}>{busy ? "Turning on…" : "Turn on"}</button>}
      </div>
    );
  }
  return (
    <div className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-navy/5">
      <span className="text-2xl" aria-hidden>🔔</span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-semibold">Get a reminder when your check-in is due</div>
        <div className="text-navy/60">{support === "ios-install" ? "On iPhone: add DDS Team to your Home Screen (Share → Add to Home Screen), open it from there, then turn this on." : "A notification each hour, even when the app is closed."}</div>
      </div>
      {support !== "ios-install" && <button className="btn-primary" disabled={busy || support !== "ok"} onClick={turnOn}>{busy ? "Turning on…" : "Turn on"}</button>}
      <button className="text-xs text-navy/50 hover:underline" onClick={() => { try { localStorage.setItem(KEY, "1"); } catch { /* ignore */ } setHidden(true); }}>Not now</button>
    </div>
  );
}
