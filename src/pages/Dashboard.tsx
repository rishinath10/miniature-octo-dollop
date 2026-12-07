import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { unwrap, useLoad, useRealtime, useTick } from "../lib/hooks";
import { supabase } from "../lib/supabase";
import { addMinutesHHmm, ago, fmtClock, fmtDate, fmtDuration, fmtTime, nowLocalHHmm, todayIsoDow, todayLocal, workedMinutes } from "../lib/time";
import type { LiveState, LiveStatus } from "../lib/types";
import { LateBadge, LiveBadge } from "../components/badges";
import { useOpenTask } from "../components/TaskDrawer";
import { Avatar, Empty, LoadError, PageHeader, Spinner } from "../components/ui";
import { CheckinLog } from "../components/CheckinLog";
import { Linkify } from "../lib/links";
import { leaveLabel, type Activity } from "../lib/types";

const DOT: Record<LiveState, string> = {
  online: "bg-emerald-500", idle: "bg-amber-500", on_break: "bg-sky-500", on_leave: "bg-violet-500", offline: "bg-slate-400",
};

interface Issue { text: string; to?: string; tone: "red" | "amber" }

export default function Dashboard() {
  const { settings } = useAuth();
  const openTask = useOpenTask();
  const { personName } = useAuth();
  const [log, setLog] = useState<{ attendanceId: string; staffId: string; date: string } | null>(null);
  useTick(30000);
  const { data: updates, reload: reloadUpdates } = useLoad(async () => {
    const { data } = await supabase.from("task_activity").select("*, tasks(title)").eq("type", "note")
      .order("created_at", { ascending: false }).limit(12);
    return (data ?? []) as (Activity & { tasks: { title: string } | null })[];
  }, []);
  useRealtime(["task_activity"], reloadUpdates, "dash-updates");

  const { data: rows, error, reload } = useLoad(async () => unwrap(await supabase.rpc("live_status")) as LiveStatus[], []);
  useEffect(() => {
    // Idle and "not clocked in yet" depend on the clock, so re-check every minute.
    const id = setInterval(reload, 60000);
    return () => clearInterval(id);
  }, [reload]);
  useRealtime(["profiles", "attendance", "tasks", "task_activity"], reload, "dashboard");

  if (!rows) return error ? <LoadError message={error} onRetry={reload} /> : <Spinner />;

  // Is someone who should be working by now still not clocked in?
  const now = nowLocalHHmm();
  const isWorkDay = settings ? settings.work_days.includes(todayIsoDow()) : false;
  const lateAfter = settings ? addMinutesHHmm(settings.start_time, settings.late_grace_min) : "99:99";
  const shouldBeIn = isWorkDay && now > lateAfter;
  const dayOver = settings ? now >= settings.end_time.slice(0, 5) : false;

  const issuesFor = (r: LiveStatus): Issue[] => {
    const out: Issue[] = [];
    if (r.checkin_overdue && !r.clock_out_at) out.push({ text: "Check-in overdue", tone: "red" });
    if (r.checkins_missed > 0) out.push({ text: `Missed ${r.checkins_missed} check-in${r.checkins_missed > 1 ? "s" : ""} today`, tone: "amber" });
    if (r.quiet_hours >= 4) out.push({ text: `Same task, no notes for ${r.quiet_hours} check-ins`, tone: "amber" });
    if (shouldBeIn && !r.clock_in_at && !r.on_leave) out.push({ text: dayOver ? "Did not clock in today" : `Not clocked in yet (start ${fmtClock(settings?.start_time)})`, tone: "red" });
    if (r.status === "idle") out.push({ text: `No activity for ${ago(r.last_activity_at).replace(" ago", "")}`, tone: "amber" });
    if (r.is_late && r.clock_in_at) out.push({ text: `Clocked in late at ${fmtTime(r.clock_in_at)}`, tone: "amber" });
    if (r.forgot_clock_out) out.push({ text: "Forgot to clock out last time", to: `/attendance?staff=${r.staff_id}`, tone: "amber" });
    if (r.tasks_overdue > 0) out.push({ text: `${r.tasks_overdue} overdue task${r.tasks_overdue > 1 ? "s" : ""}`, to: `/board?assignee=${r.staff_id}`, tone: "red" });
    return out;
  };

  const withIssues = rows.map((r) => ({ r, issues: issuesFor(r) }));
  const attention = withIssues.filter((x) => x.issues.length);
  const counts = rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
  const present = rows.filter((r) => r.clock_in_at);

  return (
    <div>
      <PageHeader title="Live status" subtitle={<>{fmtDate(todayLocal(), "EEEE, d MMMM")} · updates automatically</>} />
      {error && <LoadError compact message={error} onRetry={reload} />}

      <div className="mb-5 grid grid-cols-3 gap-2 sm:grid-cols-5 sm:gap-3">
        {(["online", "idle", "on_break", "on_leave", "offline"] as const).map((s) => (
          <div key={s} className="card flex flex-col items-center gap-1 px-1 py-3">
            <div className="text-2xl font-bold tabular-nums sm:text-3xl">{counts[s] ?? 0}</div>
            <LiveBadge state={s} />
          </div>
        ))}
      </div>

      {rows.length > 0 && (
        <section className="mb-6">
          <h2 className="section-title">Needs attention</h2>
          {attention.length === 0 ? (
            <div className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800 ring-1 ring-emerald-200">
              All good. Nobody needs chasing right now.
            </div>
          ) : (
            <ul className="card divide-y divide-cream-200">
              {attention.map(({ r, issues }) => (
                <li key={r.staff_id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <span className="font-semibold">{r.full_name}</span>
                  {issues.map((i) => <IssueChip key={i.text} issue={i} />)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <h2 className="section-title">Team</h2>
      {rows.length === 0 ? (
        <Empty>No staff yet. The super admin can add staff from the Staff page.</Empty>
      ) : (
        <div className="mb-8 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {withIssues.map(({ r }) => (
            <article key={r.staff_id} className="card p-4">
              <div className="mb-4 flex items-center gap-3">
                <Avatar name={r.full_name} size={44} dot={DOT[r.status]} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-bold leading-tight">{r.full_name}</div>
                  <div className="text-xs text-navy/50">
                    {r.work_mode === "wfh" ? "Working from home" : "Office"}
                    {r.on_leave && <span className="font-semibold text-violet-700"> · {leaveLabel(r.on_leave)}{r.leave_half_day ? ` (${r.leave_half_day === "am" ? "morning" : "afternoon"})` : ""}</span>}
                  </div>
                </div>
                <LiveBadge state={r.status} />
              </div>
              <dl className="space-y-2 text-sm">
                <Row label="Clock in">
                  {r.clock_in_at ? <span className="flex items-center gap-1.5">{fmtTime(r.clock_in_at)}{r.is_late && <LateBadge />}</span> : <span className="text-navy/40">Not yet</span>}
                </Row>
                <Row label="Working on">
                  {r.current_task_id ? (
                    <button className="max-w-full truncate text-left font-medium underline decoration-gold decoration-2 underline-offset-2" onClick={() => openTask(r.current_task_id!)}>
                      {r.current_task_title}
                    </button>
                  ) : <span className="text-navy/40">No task in progress</span>}
                </Row>
                {r.attendance_id && (
                  <Row label="Check-ins">
                    <button className="hover:underline" onClick={() => setLog({ attendanceId: r.attendance_id!, staffId: r.staff_id, date: todayLocal() })}>
                      {r.checkins_on_time}/{r.checkins_answered + r.checkins_missed} on time
                      {r.checkins_missed > 0 && <span className="font-semibold text-red-600"> · {r.checkins_missed} missed</span>}
                      {r.next_checkin_at && !r.clock_out_at && r.status !== "on_break" && (
                        <span className={r.checkin_overdue ? "font-semibold text-red-600" : "text-navy/50"}> · {r.checkin_overdue ? "overdue" : `next ${fmtTime(r.next_checkin_at)}`}</span>
                      )}
                    </button>
                  </Row>
                )}
                <Row label="Last active">
                  {r.last_activity_at ? <>{ago(r.last_activity_at)} <span className="text-navy/50">· {r.last_activity_source === "telegram" ? "Telegram" : "App"}</span></> : <span className="text-navy/40">Never</span>}
                </Row>
                <Row label="Tasks" wrap>
                  <Link to={`/board?assignee=${r.staff_id}`} className="hover:underline">
                    <b>{r.tasks_done_today}</b> done today · <b>{r.tasks_open}</b> open
                    {r.tasks_overdue > 0 && <span className="font-semibold text-red-600"> · {r.tasks_overdue} overdue</span>}
                  </Link>
                </Row>
              </dl>
            </article>
          ))}
        </div>
      )}

      <h2 className="section-title">Recent updates from staff</h2>
      {!updates?.length ? <div className="mb-8"><Empty>No updates yet. Notes, remarks and links posted on tasks appear here.</Empty></div> : (
        <ul className="card mb-8 divide-y divide-cream-200">
          {updates.map((u) => (
            <li key={u.id} className="px-4 py-3 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <b>{personName(u.actor_id)}</b>
                <button className="truncate font-medium text-navy/70 underline decoration-gold decoration-2 underline-offset-2" onClick={() => openTask(u.task_id)}>
                  {u.tasks?.title ?? "Task"}
                </button>
                <span className="ml-auto text-xs text-navy/50">{ago(u.created_at)}</span>
              </div>
              <div className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-navy/80"><Linkify text={u.note ?? ""} /></div>
            </li>
          ))}
        </ul>
      )}

      <h2 className="section-title">Today's attendance</h2>
      {present.length === 0 ? (
        <Empty>Nobody has clocked in yet today.</Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="border-b border-cream-200 text-left text-xs uppercase tracking-wide text-navy/50">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Name</th><th className="px-4 py-2.5 font-semibold">In</th><th className="px-4 py-2.5 font-semibold">Lunch</th>
                <th className="px-4 py-2.5 font-semibold">Out</th><th className="px-4 py-2.5 font-semibold">Worked</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cream-200">
              {present.map((r) => (
                <tr key={r.staff_id}>
                  <td className="px-4 py-2.5 font-medium">{r.full_name}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{fmtTime(r.clock_in_at)} {r.is_late && <LateBadge />}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{r.lunch_start_at ? `${fmtTime(r.lunch_start_at)} – ${r.lunch_end_at ? fmtTime(r.lunch_end_at) : "now"}` : "—"}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{fmtTime(r.clock_out_at)}</td>
                  <td className="px-4 py-2.5 tabular-nums">
                    {fmtDuration(workedMinutes({ clock_in_at: r.clock_in_at!, clock_out_at: r.clock_out_at, lunch_start_at: r.lunch_start_at, lunch_end_at: r.lunch_end_at }))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <CheckinLog target={log} onClose={() => setLog(null)} />
    </div>
  );
}

function IssueChip({ issue }: { issue: Issue }) {
  const cls = `chip ${issue.tone === "red" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}`;
  return issue.to ? <Link to={issue.to} className={`${cls} hover:underline`}>{issue.text} ›</Link> : <span className={cls}>{issue.text}</span>;
}

function Row({ label, children, wrap }: { label: string; children: React.ReactNode; wrap?: boolean }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="w-24 shrink-0 text-xs text-navy/50">{label}</dt>
      <dd className={`min-w-0 flex-1 ${wrap ? "" : "truncate"}`}>{children}</dd>
    </div>
  );
}
