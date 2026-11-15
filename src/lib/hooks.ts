import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";
import { errorMessage, supabase } from "./supabase";

/**
 * Calls `onChange` (debounced) whenever any of the given tables change, and also whenever
 * data may have been missed: the tab becomes visible, the network comes back, or the
 * realtime connection re-joins. RLS applies, so people only get events for rows they can see.
 */
export function useRealtime(tables: string[], onChange: () => void, key = "") {
  const cb = useRef(onChange);
  cb.current = onChange;
  const tablesKey = tables.join(",");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let joinedOnce = false;
    const fire = () => {
      clearTimeout(timer);
      timer = setTimeout(() => cb.current(), 250);
    };
    const ch = supabase.channel(`rt-${tablesKey}-${key}-${Math.random().toString(36).slice(2)}`);
    for (const t of tablesKey.split(",")) {
      ch.on("postgres_changes", { event: "*", schema: "public", table: t }, fire);
    }
    ch.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        if (joinedOnce) fire(); // re-joined after a drop: catch up
        joinedOnce = true;
      }
    });
    const onVisible = () => document.visibilityState === "visible" && fire();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", fire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", fire);
      supabase.removeChannel(ch);
    };
  }, [tablesKey, key]);
}

/** Re-renders every `ms` milliseconds (for "x minutes ago" labels and idle status). */
export function useTick(ms = 30000) {
  const [, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

/** True while the browser reports a network connection. */
export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

/** Throws if a Supabase call failed, otherwise returns its data. */
export function unwrap<T>(res: { data: T | null; error: unknown }): T {
  if (res.error) throw res.error;
  return res.data as T;
}

/**
 * Loads data and keeps the last good copy on screen while refreshing. A failed refresh
 * never blanks the page: `error` is set and `data` stays as it was.
 */
export function useLoad<T>(fn: () => Promise<T>, deps: DependencyList) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  const reload = useCallback(async (): Promise<T | undefined> => {
    const mine = ++seq.current;
    try {
      const d = await run();
      if (mine === seq.current) {
        setData(d);
        setError(null);
      }
      return d;
    } catch (e) {
      if (mine === seq.current) setError(errorMessage(e));
      return undefined;
    }
  }, [run]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, error, reload, setData };
}
