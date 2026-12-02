import { useState } from "react";
import { INSTALL_HELP, isMobile, useInstall } from "../lib/install";

const DISMISS_KEY = "dds-install-dismissed";

function dismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

/** Suggests installing the app, on phones and computers. Dismissable. */
export function InstallBanner() {
  const { mode, install } = useInstall();
  const [hidden, setHidden] = useState(dismissed);
  // Only nag where installing is possible in a click or two.
  if (hidden || mode === "installed" || mode === "firefox" || mode === "manual") return null;
  const close = () => {
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
    setHidden(true);
  };
  const device = isMobile() ? "phone" : "computer";

  return (
    <div className="mb-4 flex items-start gap-3 rounded-xl bg-gold-50 p-3 text-sm ring-1 ring-gold/30">
      <div className="flex-1">
        <div className="font-semibold">Install DDS Team on your {device}</div>
        <div className="text-navy/70">
          {mode === "prompt"
            ? device === "computer" ? "Opens in its own window with an icon on your taskbar or dock." : "Add it to your home screen for one-tap access and reminders."
            : <>{INSTALL_HELP[mode]}{mode === "ios" && " (Needs iOS 16.4 or later for notifications.)"}</>}
        </div>
      </div>
      {mode === "prompt" && <button className="btn-primary px-3 py-1.5" onClick={() => install().then((ok) => ok && close())}>Install</button>}
      <button className="text-navy/50" onClick={close} aria-label="Dismiss">✕</button>
    </div>
  );
}

/** Compact "Install app" control for the sidebar and Account page. */
export function InstallButton({ variant = "sidebar" }: { variant?: "sidebar" | "card" }) {
  const { mode, install } = useInstall();
  const [help, setHelp] = useState(false);
  if (mode === "installed") {
    return variant === "card" ? <p className="text-sm text-navy/70">✓ You're using the installed app.</p> : null;
  }
  const onClick = () => (mode === "prompt" ? install() : setHelp((h) => !h));
  if (variant === "sidebar") {
    return (
      <div className="px-3 pb-2">
        <button onClick={onClick} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-gold hover:bg-white/5">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4M12 7v5m-2.5-2.5L12 12l2.5-2.5" />
          </svg>
          Install app
        </button>
        {help && mode !== "prompt" && <p className="px-3 pb-1 text-xs text-cream/70">{INSTALL_HELP[mode]}</p>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-navy/70">{mode === "prompt" ? "Install DDS Team so it opens in its own window, with an icon on your taskbar, dock or home screen." : INSTALL_HELP[mode]}</p>
      {mode === "prompt" && <button className="btn-primary" onClick={() => install()}>Install app</button>}
    </div>
  );
}
