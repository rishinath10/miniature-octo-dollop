import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { errorMessage, supabase } from "./supabase";
import { setTimezone } from "./time";
import type { Person, Profile, Settings } from "./types";

interface AuthState {
  session: Session | null;
  profile: Profile | null;
  settings: Settings | null;
  people: Person[];
  loading: boolean;
  /** Set when the profile couldn't be loaded (e.g. no connection). */
  loadError: string | null;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  refresh: () => Promise<void>;
  personName: (id: string | null | undefined) => string;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Several loads can overlap (sign-in event, manual refresh, reconnect). Only the newest
  // one may write, otherwise an older reply could overwrite fresher data.
  const loadSeq = useRef(0);
  const load = useCallback(async (s: Session | null) => {
    const mine = ++loadSeq.current;
    if (!s) {
      setProfile(null);
      setSettings(null);
      setPeople([]);
      setLoading(false);
      return;
    }
    try {
      const [p, st, ppl] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", s.user.id).maybeSingle(),
        supabase.from("settings").select("*").maybeSingle(),
        supabase.rpc("people"),
      ]);
      if (p.error) throw p.error;
      if (mine !== loadSeq.current) return;
      setProfile((p.data as Profile) ?? null);
      if (st.data) {
        setSettings(st.data as Settings);
        setTimezone((st.data as Settings).timezone);
      }
      if (ppl.data) setPeople(ppl.data as Person[]);
      setLoadError(null);
    } catch (e) {
      // Keep whatever we already had; the app shows a retry screen only if there is nothing.
      if (mine === loadSeq.current) setLoadError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      load(data.session);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") {
        // Defer: calling Supabase inside this callback can deadlock the auth lock.
        setTimeout(() => load(s), 0);
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [load]);

  // React immediately when an admin changes this person's role, name or active status.
  const uid = session?.user.id;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  useEffect(() => {
    if (!uid) return;
    const reload = () => load(sessionRef.current);
    const ch = supabase
      .channel(`me-${uid}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${uid}` }, (payload) => {
        const next = payload.new as Profile;
        setProfile((prev) => {
          // Ignore the frequent last-activity touches.
          if (prev && prev.role === next.role && prev.is_active === next.is_active && prev.full_name === next.full_name
              && prev.work_mode === next.work_mode && prev.must_change_password === next.must_change_password) return prev;
          return { ...prev, ...next };
        });
      })
      .subscribe();
    window.addEventListener("online", reload);
    return () => {
      window.removeEventListener("online", reload);
      supabase.removeChannel(ch);
    };
  }, [uid, load]);

  const role = profile?.is_active ? profile.role : null;
  const value: AuthState = {
    session,
    profile,
    settings,
    people,
    loading,
    loadError,
    isAdmin: role === "admin" || role === "super_admin",
    isSuperAdmin: role === "super_admin",
    refresh: () => load(session),
    personName: (id) => (id ? people.find((p) => p.id === id)?.full_name ?? "Unknown" : "Unassigned"),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
