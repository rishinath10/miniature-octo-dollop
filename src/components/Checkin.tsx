import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useRealtime, useTick } from "../lib/hooks";
import { errorMessage, supabase } from "../lib/supabase";
import { fmtTime } from "../lib/time";
import type { CheckinKind, CheckinState, Project, Task } from "../lib/types";
import { Field, Modal, useToast } from "./ui";

// ---- Shared state ---------------------------------------------------------
interface Ctx {
  state: CheckinState | null;
  /** due now (or overdue) */
  due: boolean;
  overdue: boolean;
  open: (mode?: "hourly" | "final") => void;
  reload: () => Promise<void>;
}
const CheckinCtx = createContext<Ctx>({ state: null, due: false, overdue: false, open: () => {}, reload: async () => {} });
export const useCheckin = () => useContext(CheckinCtx);

export function CheckinProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const [state, setState] = useState<CheckinState | null>(null);
  const [mode, setMode] = useState<"hourly" | "final" | null>(null);
  const [params, setParams] = useSearchParams();
  useTick(20000);

  const reload = useCallback(async () => {
    if (!profile || profile.role !== "staff") return;
    const { data, error } = await supabase.rpc("my_checkin_state");
    if (!error && data?.[0]) setState(data[0] as CheckinState);
  }, [profile]);

  useEffect(() => {
    reload();
    const id = setInterval(reload, 60000);
    return () => clearInterval(id);
  }, [reload]);
  useRealtime(["checkins", "attendance"], reload, "checkin-state");

  const active = !!state?.enabled && !!state.attendance_id && !state.on_lunch;
  const dueMs = state?.due_at ? new Date(state.due_at).getTime() : Infinity;
  const due = active && Date.now() >= dueMs;
  const overdue = active && (state?.status === "missed" || Date.now() > dueMs + (state?.grace_min ?? 10) * 60000);

  // Tab title + one vibration when it becomes due.
  const buzzed = useRef<string | null>(null);
  useEffect(() => {
    const base = "DDS Team";
    document.title = due ? "⏰ Check-in due · " + base : base;
    if (due && state?.checkin_id && buzzed.current !== state.checkin_id) {
      buzzed.current = state.checkin_id;
      try { navigator.vibrate?.([200, 100, 200]); } catch { /* not supported */ }
    }
  }, [due, state?.checkin_id]);

  // Opened from a notification: /my-day?checkin=1
  useEffect(() => {
    if (params.get("checkin") && active) {
      setMode("hourly");
      const p = new URLSearchParams(params);
      p.delete("checkin");
      setParams(p, { replace: true });
    }
  }, [params, active, setParams]);

  const value = useMemo<Ctx>(() => ({ state, due, overdue, open: (m = "hourly") => setMode(m), reload }), [state, due, overdue, reload]);
  return (
    <CheckinCtx.Provider value={value}>
      {children}
      {mode && state && <CheckinModal mode={mode} state={state} onClose={() => setMode(null)} onDone={reload} />}
    </CheckinCtx.Provider>
  );
}

// ---- Banner shown on every page when a check-in is due ---------------------
export function CheckinBanner() {
  const { state, due, overdue, open } = useCheckin();
  if (!state || !due) return null;
  const mins = Math.max(0, Math.round((new Date(state.due_at!).getTime() + state.grace_min * 60000 - Date.now()) / 60000));
  return (
    <div role="alert" className={`mb-4 flex flex-wrap items-center gap-3 rounded-2xl p-4 shadow-md ring-1 ${overdue ? "bg-red-50 ring-red-200" : "bg-gold-50 ring-gold/40"}`}>
      <span className="text-2xl" aria-hidden>⏰</span>
      <div className="min-w-0 flex-1">
        <div className="font-bold">{overdue ? "Your hourly check-in is overdue" : "Time for your hourly check-in"}</div>
        <div className="text-sm text-navy/70">
          {overdue ? "Please update now. Late check-ins are still recorded." : `Takes a few seconds. ${mins} min left.`}
        </div>
      </div>
      <button className={overdue ? "btn-danger" : "btn-primary"} onClick={() => open("hourly")}>Check in now</button>
    </div>
  );
}

// ---- The dialog -------------------------------------------------------------
const CHOICES: { kind: CheckinKind; label: string; hint: string }[] = [
  { kind: "still", label: "Still on this task", hint: "Same task as before" },
  { kind: "finished", label: "Finished it", hint: "Mark done, pick what's next" },
  { kind: "switched", label: "Switched task", hint: "Now working on another task" },
  { kind: "blocked", label: "Waiting / blocked", hint: "Waiting on client or someone else" },
];

function CheckinModal({ mode, state, onClose, onDone }: { mode: "hourly" | "final"; state: CheckinState; onClose: () => void; onDone: () => void }) {
  const { profile } = useAuth();
  const toast = useToast();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [projects, setProjects] = useState<Record<string, Project>>({});
  const [task, setTask] = useState("");
  const [kind, setKind] = useState<CheckinKind | null>(mode === "final" ? "final" : null);
  const [next, setNext] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const [t, p] = await Promise.all([
        supabase.from("tasks").select("*").eq("assignee_id", profile!.id).neq("status", "done").order("last_update_at", { ascending: false }),
        supabase.from("projects").select("*"),
      ]);
      const list = (t.data as Task[]) ?? [];
      setTasks(list);
      setProjects(Object.fromEntries(((p.data as Project[]) ?? []).map((x) => [x.id, x])));
      const preferred = list.find((x) => x.id === state.last_task_id) ?? list.find((x) => x.status === "in_progress") ?? list[0];
      if (preferred) setTask(preferred.id);
      else if (mode === "hourly") setKind("other");
    })();
  }, [profile, state.last_task_id, mode]);

  const label = (t: Task) => `${t.title}${projects[t.project_id] ? ` · ${projects[t.project_id].name}` : ""}`;
  const others = (tasks ?? []).filter((t) => t.id !== task);
  const noteRequired = kind === "blocked" || kind === "other" || kind === "final" || (kind === "still" && state.note_required);
  const needsNext = kind === "switched";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!kind) return setErr("Choose what you're doing.");
    if (needsNext && !next) return setErr("Choose the task you switched to.");
    if (noteRequired && !note.trim()) return setErr(kind === "final" ? "Write a short summary of your day." : "Please add a short note.");
    setBusy(true);
    const { error } = await supabase.rpc("submit_checkin", {
      p_kind: kind,
      p_task: kind === "other" ? null : task || null,
      p_next_task: kind === "finished" || kind === "switched" ? next || null : null,
      p_note: note.trim() || null,
    });
    setBusy(false);
    if (error) return setErr(errorMessage(error));
    toast(kind === "final" ? "Clocked out. Thanks, see you next time!" : "Check-in saved. Next one in an hour.");
    onDone();
    onClose();
  };

  return (
    <Modal open onClose={onClose} title={mode === "final" ? "End-of-day check-in" : "Hourly check-in"}>
      {!tasks ? <p className="text-sm text-navy/60">Loading your tasks…</p> : (
        <form onSubmit={submit} className="space-y-4">
          {mode === "final" && <p className="text-sm text-navy/70">Before you clock out: what did you get done today, and what's still pending?</p>}

          {tasks.length > 0 && (
            <Field label={mode === "final" ? "Task you worked on last (optional)" : "Your current task"}>
              <select className="input" value={task} onChange={(e) => setTask(e.target.value)}>
                {mode === "final" && <option value="">None</option>}
                {tasks.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}
              </select>
            </Field>
          )}

          {mode === "hourly" && (
            <div>
              <span className="label">What's happening?</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup">
                {(tasks.length ? CHOICES : []).map((c) => (
                  <button type="button" key={c.kind} role="radio" aria-checked={kind === c.kind} onClick={() => setKind(c.kind)}
                    className={`rounded-xl px-3 py-2.5 text-left ring-1 transition ${kind === c.kind ? "bg-navy text-cream ring-navy" : "bg-white ring-cream-200 hover:ring-navy/30"}`}>
                    <div className="font-semibold">{c.label}</div>
                    <div className={`text-xs ${kind === c.kind ? "text-cream/70" : "text-navy/50"}`}>{c.hint}</div>
                  </button>
                ))}
                <button type="button" role="radio" aria-checked={kind === "other"} onClick={() => setKind("other")}
                  className={`rounded-xl px-3 py-2.5 text-left ring-1 transition sm:col-span-2 ${kind === "other" ? "bg-navy text-cream ring-navy" : "bg-white ring-cream-200 hover:ring-navy/30"}`}>
                  <div className="font-semibold">Something not on my task list</div>
                  <div className={`text-xs ${kind === "other" ? "text-cream/70" : "text-navy/50"}`}>Describe it in the note</div>
                </button>
              </div>
            </div>
          )}

          {(kind === "finished" || kind === "switched") && (
            <Field label={kind === "finished" ? "Next task (optional)" : "Task you're on now"}>
              <select className="input" value={next} onChange={(e) => setNext(e.target.value)}>
                <option value="">{kind === "finished" ? "Not starting another yet" : "Choose…"}</option>
                {others.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}
              </select>
            </Field>
          )}

          <Field label={noteRequired ? "Note (required)" : "Note or link (optional)"}
            hint="Progress, remarks or a Google Drive link. Make sure Drive files are shared with the MD.">
            <textarea className="input min-h-20" value={note} onChange={(e) => setNote(e.target.value)}
              placeholder={kind === "final" ? "Done today: … / Still pending: …" : kind === "blocked" ? "Waiting for…" : "e.g. Sent quotation to client, link: https://drive.google.com/…"} />
          </Field>

          {err && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={busy}>{busy ? "Saving…" : mode === "final" ? "Submit and clock out" : "Submit check-in"}</button>
          </div>
          {mode === "hourly" && state.due_at && <p className="text-center text-xs text-navy/50">This check-in was due at {fmtTime(state.due_at)}.</p>}
        </form>
      )}
    </Modal>
  );
}
