import { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

// The browser fires this once, early. Capture it at start-up (see main.tsx).
let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function captureInstallPrompt() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    notify();
  });
}

export const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as unknown as { standalone?: boolean }).standalone === true;

const ua = () => navigator.userAgent;
export const isIos = () => /iphone|ipad|ipod/i.test(ua()) || (/Macintosh/.test(ua()) && navigator.maxTouchPoints > 1);
export const isAndroid = () => /android/i.test(ua());
export const isMobile = () => isIos() || isAndroid();
const isMacSafari = () => /Macintosh/.test(ua()) && /Safari/.test(ua()) && !/Chrome|Chromium|Edg|Firefox/.test(ua()) && !isIos();
const isFirefox = () => /Firefox/.test(ua());

export type InstallMode =
  | "installed"   // already running as the app
  | "prompt"      // the browser can show its install dialog (Chrome, Edge, Android)
  | "ios"         // Share → Add to Home Screen
  | "mac-safari"  // File → Add to Dock
  | "firefox"     // can't install: use Chrome or Edge
  | "manual";     // browser menu → Install

export function useInstall() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  const mode: InstallMode = isStandalone() ? "installed"
    : deferred ? "prompt"
    : isIos() ? "ios"
    : isMacSafari() ? "mac-safari"
    : isFirefox() ? "firefox"
    : "manual";
  const install = async () => {
    if (!deferred) return false;
    await deferred.prompt();
    const { outcome } = await deferred.userChoice;
    if (outcome === "accepted") deferred = null;
    notify();
    return outcome === "accepted";
  };
  return { mode, install };
}

/** Short instructions for browsers without an install dialog. */
export const INSTALL_HELP: Record<Exclude<InstallMode, "installed" | "prompt">, string> = {
  ios: "In Safari, tap the Share button (square with an arrow), then Add to Home Screen.",
  "mac-safari": "In Safari's menu bar, choose File → Add to Dock.",
  firefox: "Firefox can't install apps. Open team.ddsmarine.com in Chrome or Edge to install it.",
  manual: "Open the browser menu (⋮ or …) and choose Install DDS Team, or Apps → Install this site as an app.",
};
