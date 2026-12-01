import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";
import { fmtDate, fmtTime } from "../lib/time";
import { Linkify } from "../lib/links";
import type { Checkin, Task } from "../lib/types";
import { useOpenTask } from "./TaskDrawer";
import { Modal } from "./ui";

const KIND: Record<string, string> = {
  still: "Still on task", finished: "Finished", switched: "Switched task", blocked: "Waiting / blocked", other: "Other work", final: "End of day",
};
const STATUS: Record<string, string> = {
  on_time: "bg-emerald-100 text-emerald-800", late: "bg-amber-100 text-amber-800", missed: "bg-red-100 text-red-700", pending: "bg-slate-100 text-slate-600",
};
const STATUS_LABEL: Record<string, string> = { on_time: "On time", late: "Late", missed: "Missed", pending: "Due" };

/** One person's check-ins for one attendance day. */
export function CheckinLog({ target, onClose }: { target: { attendanceId: string; staffId: string; date: string } | null; onClose: () => void }) {
  const { personName } = useAuth();
  const openTask = useOpenTask();
  const [rows, setRows] = useState<Checkin[] | null>(null);
  const [tasks, setTasks] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!target) return;
    setRows(null);
    supabase.from("checkins").select("*").eq("attendance_id", target.attendanceId).order("due_at").then(async ({ data }) => {
      const list = (data as Checkin[]) ?? [];
      setRows(list);
      const ids = [...new Set(list.flatMap((c) => [c.task_id, c.next_task_id]).filter(Boolean))] as string[];
      if (ids.length) {
        const { data: t } = await supabase.from("tasks").select("id, title").in("id", ids);
        setTasks(Object.fromEntries(((t as Pick<Task, "id" | "title">[]) ?? []).map((x) => [x.id, x.title])));
      }
    });
  }, [target]);
  if (!target) return null;
  const answered = rows?.filter((r) => r.answered_at) ?? [];
  return (
    <Modal open wide onClose={onClose} title={`Check-ins · ${personName(target.staffId)} · ${fmtDate(target.date, "EEE d MMM")}`}>
      {!rows ? <p className="text-sm text-navy/60">Loading…</p> : rows.length === 0 ? <p className="text-sm text-navy/60">No check-ins recorded for this day.</p> : (
        <>
          <p className="mb-3 text-sm text-navy/70">
            {answered.length} answered · {rows.filter((r) => r.status === "on_time").length} on time ·{" "}
            <span className={rows.some((r) => r.status === "missed") ? "font-semibold text-red-700" : ""}>{rows.filter((r) => r.status === "missed").length} missed</span>
          </p>
          <ol className="space-y-2">
            {rows.map((r) => (
              <li key={r.id} className="rounded-xl bg-white p-3 text-sm ring-1 ring-black/5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold tabular-nums">Due {fmtTime(r.due_at)}</span>
                  <span className={`chip ${STATUS[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                  {r.answered_at && <span className="text-navy/60">answered {fmtTime(r.answered_at)} · {KIND[r.kind!]}</span>}
                </div>
                {(r.task_id || r.next_task_id) && (
                  <div className="mt-1 flex flex-wrap gap-x-3 text-navy/70">
                    {r.task_id && <button className="underline decoration-gold decoration-2 underline-offset-2" onClick={() => openTask(r.task_id!)}>{tasks[r.task_id] ?? "Task"}</button>}
                    {r.next_task_id && <span>→ <button className="underline decoration-gold decoration-2 underline-offset-2" onClick={() => openTask(r.next_task_id!)}>{tasks[r.next_task_id] ?? "Task"}</button></span>}
                  </div>
                )}
                {r.note && <div className="mt-1.5 whitespace-pre-wrap break-words text-navy/80"><Linkify text={r.note} /></div>}
              </li>
            ))}
          </ol>
        </>
      )}
    </Modal>
  );
}
