import { Component, createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <div className={`flex justify-center py-10 ${className}`}>
      <div className="h-7 w-7 animate-spin rounded-full border-2 border-navy/20 border-t-gold" />
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-navy/60">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-navy/15 p-6 text-center text-sm text-navy/50">{children}</div>;
}

export function Modal({
  open, onClose, title, children, wide = false,
}: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-navy/40 sm:items-center sm:p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label={title}
        className={`pb-safe max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-cream sm:rounded-2xl ${wide ? "sm:max-w-2xl" : "sm:max-w-md"}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-cream-200 bg-cream px-5 py-3">
          <h2 className="text-lg font-bold">{title}</h2>
          <button className="btn-ghost -mr-2 px-2" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-navy/50">{hint}</span>}
    </label>
  );
}

// ---- Toasts ---------------------------------------------------------------
type Toast = { id: number; text: string; kind: "ok" | "error" };
const ToastCtx = createContext<(text: string, kind?: Toast["kind"]) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast["kind"] = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 3000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-4 md:bottom-6">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto max-w-md rounded-lg px-4 py-2.5 text-sm font-medium shadow-lg ${
              t.kind === "error" ? "bg-red-600 text-white" : "bg-navy text-cream"
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---- Confirm dialog -------------------------------------------------------
interface ConfirmOptions { title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean }
const ConfirmCtx = createContext<(o: ConfirmOptions) => Promise<boolean>>(async () => false);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<(v: boolean) => void>();
  const ask = useCallback((o: ConfirmOptions) => {
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);
  const answer = (v: boolean) => {
    resolver.current?.(v);
    setOpts(null);
  };
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      {opts && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-navy/50 p-4 sm:items-center" onMouseDown={() => answer(false)}>
          <div role="alertdialog" aria-label={opts.title} className="pb-safe w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-bold">{opts.title}</h2>
            {opts.body && <div className="mt-2 text-sm text-navy/70">{opts.body}</div>}
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button className="btn-ghost ring-1 ring-cream-200" onClick={() => answer(false)}>Cancel</button>
              <button autoFocus className={opts.danger ? "btn-danger" : "btn-primary"} onClick={() => answer(true)}>
                {opts.confirmLabel ?? "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmCtx.Provider>
  );
}
export const useConfirm = () => useContext(ConfirmCtx);

// ---- Errors ---------------------------------------------------------------
/** Shown when a page could not load (or refresh) its data. */
export function LoadError({ message, onRetry, compact }: { message: string; onRetry: () => void; compact?: boolean }) {
  return (
    <div role="alert" className={`flex items-center gap-3 rounded-xl bg-red-50 text-sm text-red-800 ring-1 ring-red-200 ${compact ? "mb-3 px-3 py-2" : "p-4"}`}>
      <span className="flex-1">{compact ? `Couldn't refresh: ${message}` : message}</span>
      <button className="btn bg-white px-3 py-1.5 text-red-800 ring-1 ring-red-200" onClick={onRetry}>Try again</button>
    </div>
  );
}

/** Catches rendering crashes so people never see a blank screen. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error(error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <img src="/icons/logo-256.png" alt="" className="h-16 w-16" />
        <h1 className="text-xl font-bold">Something went wrong</h1>
        <p className="max-w-xs text-sm text-navy/70">Your data is safe. Reload the app to carry on. If it keeps happening, tell your administrator.</p>
        <button className="btn-primary" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}

// ---- Avatar ---------------------------------------------------------------
const AVATAR_COLORS = ["#0E2240", "#a97c2c", "#2563EB", "#059669", "#7C3AED", "#DB2777", "#0891B2", "#EA580C"];
export function Avatar({ name, size = 40, dot }: { name: string; size?: number; dot?: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span
        className="flex h-full w-full items-center justify-center rounded-full font-bold text-white"
        style={{ background: AVATAR_COLORS[h % AVATAR_COLORS.length], fontSize: size * 0.38 }}
        aria-hidden
      >
        {initials}
      </span>
      {dot && <span className={`absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full ring-2 ring-white ${dot}`} />}
    </span>
  );
}
