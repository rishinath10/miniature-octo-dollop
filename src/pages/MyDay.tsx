import { useState } from "react";
import { useAuth } from "../lib/auth";
import { unwrap, useLoad, useOnline, useRealtime, useTick } from "../lib/hooks";
import { errorMessage, isNetworkError, supabase } from "../lib/supabase";
import { addDaysYmd, fmtClock, fmtDate, fmtDuration, fmtTime, todayIsoDow, todayLocal, workedMinutes } from "../lib/time";
import { leaveLabel, type Attendance, type LeaveRecord, type Project, type Task } from "../lib/types";
import { Link } from "react-router-dom";
import { LateBadge, PriorityBadge, StatusBadge } from "../components/badges";
import { useOpenTask } from "../components/TaskDrawer";
import { IconRepeat } from "../components/icons";
import { Empty, LoadError, PageHeader, Spinner, useConfirm, useToast } from "../components/ui";
import { useCheckin } from "../components/Checkin";
import { RemindersCard } from "../components/Reminders";

type Action = "clock_in" | "start_lunch" | "end_lunch" | "clock_out";

const DONE_TEXT: Record<Action, string> = {
  clock_in: "Clocked in. Have a good day!",
  start_lunch: "Enjoy your lunch",
  end_lunch: "Welcome back",
  clock_out: "Clocked out. See you next time!",
};

/** Did the action take effect? Used when the reply was lost on a bad connection. */
function achieved(action: Action, a: Attendance | null) {
  if (!a) return false;
  if (action === "clock_in") return a.work_date === todayLocal();
  if (action === "start_lunch") return !!a.lunch_start_at;
  if (action === "end_lunch") return !!a.lunch_end_at;
  return !!a.clock_out_at;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function MyDay() {
  const { profile, settings } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const openTask = useOpenTask();
  const online = useOnline();
  const checkin = useCheckin();
  const [busy, setBusy] = useState<Action | null>(null);
  useTick(30000);

  const { data, error, reload } = useLoad(async () => {
    const today = todayLocal();
    const [a, t, p] = await Promise.all([
      supabase.from("attendance").select("*").eq("staff_id", profile!.id)
        .gte("work_date", addDaysYmd(today, -14)).order("work_date", { ascending: false }),
      supabase.from("tasks").select("*").eq("assignee_id", profile!.id).neq("status", "done")
        .order("due_date", { ascending: true, nullsFirst: false }),
      supabase.from("projects").select("*"),
    ]);
    const lv = await supabase.from("leave_records").select("*").eq("staff_id", profile!.id).eq("status", "active")
      .lte("start_date", today).gte("end_date", today).maybeSingle();
    const rows = unwrap(a) as Attendance[];
    // Today's record, or an earlier one still running (work past midnight).
    const staleBefore = Date.now() - 16 * 3600 * 1000;
    const att = rows.find((r) => r.work_date === today)
      ?? rows.find((r) => !r.clock_out_at && new Date(r.clock_in_at).getTime() > staleBefore)
      ?? null;
    // The most recent earlier day, if it was closed automatically and not yet corrected.
    const prev = rows.find((r) => r.id !== att?.id);
    return {
      att,
      forgot: prev?.auto_closed ? prev : null,
      leave: (lv.data as LeaveRecord | null) ?? null,
      tasks: unwrap(t) as Task[],
      projects: Object.fromEntries((unwrap(p) as Project[]).map((x) => [x.id, x])) as Record<string, Project>,
    };
  }, [profile?.id]);
  useRealtime(["attendance", "tasks", "leave_records"], reload, "myday");

  const act = async (action: Action) => {
    if (action === "clock_out" && checkin.state?.enabled) return checkin.open("final");
    if (action === "clock_out" && !(await confirm({ title: "Clock out for today?", body: "You can't clock in again today after this.", confirmLabel: "Clock out" }))) return;
    setBusy(action);
    let { error: err } = await supabase.rpc(action);
    if (err && isNetworkError(err)) {
      // One automatic retry on a dropped connection. Safe: the server refuses duplicates.
      await sleep(1500);
      ({ error: err } = await supabase.rpc(action));
    }
    const fresh = await reload();
    checkin.reload();
    setBusy(null);
    if (!err || achieved(action, fresh?.att ?? null)) toast(DONE_TEXT[action]);
    else toast(errorMessage(err), "error");
  };

  const startTask = async (id: string) => {
    const { error: err } = await supabase.from("tasks").update({ status: "in_progress" }).eq("id", id);
    if (err) toast(errorMessage(err), "error");
    else toast("Started. Your admin can see what you're working on.");
    reload();
  };

  if (!data) return error ? <LoadError message={error} onRetry={reload} /> : <Spinner />;
  const { att, forgot, tasks, projects, leave } = data;
  const fullLeave = !!leave && leave.half_day === "none" && !att;

  const onLunch = !!att?.lunch_start_at && !att.lunch_end_at;
  const out = !!att?.clock_out_at;
  const today = todayLocal();
  const overdue = tasks.filter((t) => t.due_date && t.due_date < today);
  const dueToday = tasks.filter((t) => t.due_date === today);
  const inProgress = tasks.filter((t) => t.status === "in_progress" && !(t.due_date && t.due_date <= today));
  const isWorkDay = settings ? settings.work_days.includes(todayIsoDow()) : true;

  const state = fullLeave ? { label: "On leave", dot: "bg-violet-400" }
    : !att ? { label: "Not clocked in", dot: "bg-slate-400" }
    : out ? { label: "Clocked out", dot: "bg-slate-400" }
    : onLunch ? { label: "On lunch", dot: "bg-sky-400" }
    : { label: "Working", dot: "bg-emerald-400" };

  const headline = fullLeave ? "You're on leave today"
    : !att ? (isWorkDay ? "Ready to start?" : "Not a work day")
    : out ? "Done for today"
    : onLunch ? "Enjoy your lunch"
    : "You're clocked in";

  const sub = fullLeave ? <>{leaveLabel(leave!.type)}{leave!.end_date > today ? ` until ${fmtDate(leave!.end_date, "EEE d MMM")}` : ""}. {leave!.type === "sick" || leave!.type === "hospitalisation" ? "Get well soon." : "Enjoy your time off."} Clock-in is off for today.</>
    : !att
    ? (isWorkDay ? <>Work hours are {fmtClock(settings?.start_time)} – {fmtClock(settings?.end_time)}.</> : <>You can still clock in if you're working today.</>)
    : out ? <>You worked <b>{fmtDuration(workedMinutes(att))}</b>.</>
    : onLunch ? <>Lunch started at {fmtTime(att.lunch_start_at)}. Tap below when you're back.</>
    : <>Worked so far: <b className="tabular-nums">{fmtDuration(workedMinutes(att))}</b></>;

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title={`Hi, ${profile?.full_name.split(" ")[0] ?? ""}`} subtitle={fmtDate(today, "EEEE, d MMMM")} />
      {error && <LoadError compact message={error} onRetry={reload} />}

      {forgot && (
        <div className="mb-4 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
          <b>You didn't clock out on {fmtDate(forgot.work_date, "EEEE d MMM")}.</b> It was closed automatically at {fmtTime(forgot.clock_out_at)}.
          If that time is wrong, tell your admin so they can correct it.
        </div>
      )}

      <section className="mb-6 overflow-hidden rounded-3xl bg-navy text-cream shadow-lg">
        <div className="p-5 sm:p-6">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold">
            <span className={`h-2 w-2 rounded-full ${state.dot}`} />
            {state.label}
            {att?.is_late && <LateBadge />}
          </div>
          <h2 className="text-2xl font-bold sm:text-3xl">{headline}</h2>
          <p className="mt-1 text-cream/75">{sub}</p>

          <div className="mt-5 grid gap-3" style={{ gridTemplateColumns: !att || onLunch || out || att.lunch_start_at ? "1fr" : "1fr 1fr" }}>
            {fullLeave && <Link to="/leave" className="flex h-16 items-center justify-center rounded-2xl bg-cream text-lg font-bold text-navy">View my leave</Link>}
            {!att && !fullLeave && <ActionButton tone="gold" label="Clock in" busy={busy === "clock_in"} disabled={!!busy || !online} onClick={() => act("clock_in")} />}
            {att && !out && !onLunch && !att.lunch_start_at && (
              <ActionButton tone="light" label="Start lunch" busy={busy === "start_lunch"} disabled={!!busy || !online} onClick={() => act("start_lunch")} />
            )}
            {onLunch && <ActionButton tone="gold" label="End lunch" busy={busy === "end_lunch"} disabled={!!busy || !online} onClick={() => act("end_lunch")} />}
            {att && !out && !onLunch && (
              <ActionButton tone={att.lunch_start_at ? "gold" : "outline"} label="Clock out" busy={busy === "clock_out"} disabled={!!busy || !online} onClick={() => act("clock_out")} />
            )}
          </div>
          {leave && leave.half_day !== "none" && (
            <p className="mt-3 text-sm text-violet-200">Half day leave this {leave.half_day === "am" ? "morning" : "afternoon"} ({leaveLabel(leave.type)}).</p>
          )}
          {!online && !out && <p className="mt-3 text-sm text-amber-200">You're offline. Reconnect to clock in or out.</p>}
          {att && !out && !onLunch && checkin.state?.enabled && checkin.state.due_at && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-white/10 px-4 py-3 text-sm">
              <span>
                {checkin.due ? <b className="text-gold">Hourly check-in due now</b> : <>Next check-in at <b>{fmtTime(checkin.state.due_at)}</b></>}
                {checkin.state.missed_today > 0 && <span className="text-cream/60"> · {checkin.state.missed_today} missed today</span>}
              </span>
              <button className="rounded-xl bg-cream px-3 py-1.5 font-semibold text-navy hover:bg-white" onClick={() => checkin.open("hourly")}>
                {checkin.due ? "Check in now" : "Update now"}
              </button>
            </div>
          )}
        </div>

        <ol className="grid grid-cols-4 border-t border-white/10 bg-black/15 text-center text-xs">
          <Step label="Clock in" time={att?.clock_in_at} />
          <Step label="Lunch" time={att?.lunch_start_at} />
          <Step label="Back" time={att?.lunch_end_at} />
          <Step label="Clock out" time={att?.clock_out_at} />
        </ol>
      </section>

      {att && !out && checkin.state?.enabled && <RemindersCard />}

      <TaskSection title="Overdue" tone="red" tasks={overdue} projects={projects} onOpen={openTask} onStart={startTask} />
      <TaskSection title="Due today" tasks={dueToday} projects={projects} onOpen={openTask} onStart={startTask} />
      <TaskSection title="In progress" tasks={inProgress} projects={projects} onOpen={openTask} />
      {overdue.length + dueToday.length + inProgress.length === 0 && (
        <Empty>Nothing due today. Check the Board for your other tasks.</Empty>
      )}
    </div>
  );
}

function ActionButton({ label, onClick, disabled, busy, tone }: { label: string; onClick: () => void; disabled: boolean; busy: boolean; tone: "gold" | "light" | "outline" }) {
  const cls = tone === "gold" ? "bg-gold text-navy hover:brightness-105"
    : tone === "light" ? "bg-cream text-navy hover:bg-white"
    : "bg-transparent text-cream ring-2 ring-inset ring-cream/60 hover:bg-white/10";
  return (
    <button disabled={disabled} onClick={onClick}
      className={`h-16 rounded-2xl text-lg font-bold shadow-sm transition active:scale-[0.98] disabled:opacity-50 ${cls}`}>
      {busy ? "Saving…" : label}
    </button>
  );
}

function Step({ label, time }: { label: string; time?: string | null }) {
  return (
    <li className="px-1 py-3">
      <div className={`font-semibold tabular-nums ${time ? "text-cream" : "text-cream/35"}`}>{time ? fmtTime(time) : "–"}</div>
      <div className="mt-0.5 text-cream/60">{label}</div>
    </li>
  );
}

export function TaskSection({
  title, tasks, projects, onOpen, onStart, tone,
}: {
  title: string; tasks: Task[]; projects: Record<string, Project>; onOpen: (id: string) => void;
  onStart?: (id: string) => void; tone?: "red";
}) {
  if (!tasks.length) return null;
  return (
    <section className="mb-6">
      <h2 className={`section-title ${tone === "red" ? "text-red-700" : ""}`}>{title} · {tasks.length}</h2>
      <ul className="space-y-2">
        {tasks.map((t) => (
          <li key={t.id} className="card flex items-stretch overflow-hidden transition hover:ring-gold/60">
            <button onClick={() => onOpen(t.id)} className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left">
              <span className="h-9 w-1 shrink-0 rounded-full" style={{ background: projects[t.project_id]?.color ?? "#ccc" }} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-semibold">
                  <span className="truncate">{t.title}</span>
                  {t.recurrence !== "none" && <IconRepeat className="h-3.5 w-3.5 shrink-0 text-gold-600" />}
                </div>
                <div className="truncate text-xs text-navy/60">
                  {projects[t.project_id]?.name}
                  {t.due_date && <span className={tone === "red" ? "font-semibold text-red-600" : ""}> · due {fmtDate(t.due_date, "d MMM")}</span>}
                </div>
              </div>
              <span className="hidden sm:inline-flex"><PriorityBadge p={t.priority} /></span>
              {!(onStart && t.status === "todo") && <StatusBadge s={t.status} />}
            </button>
            {onStart && t.status === "todo" && (
              <button onClick={() => onStart(t.id)} className="shrink-0 border-l border-cream-200 px-4 text-sm font-bold text-gold-600 hover:bg-gold-50">
                Start
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
