import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { unwrap, useLoad, useRealtime } from "../lib/hooks";
import { errorMessage, supabase } from "../lib/supabase";
import { addDaysYmd, fmtDate, fmtDateTime, fmtDuration, fmtTime, localToIso, toHHmm, todayLocal, workedMinutes } from "../lib/time";
import type { Attendance as Row, AttendanceEdit } from "../lib/types";
import { LateBadge } from "../components/badges";
import { IconPlus } from "../components/icons";
import { Empty, Field, LoadError, Modal, PageHeader, Spinner, useToast } from "../components/ui";
import { CheckinLog } from "../components/CheckinLog";

export default function Attendance() {
  const { isAdmin, people, personName } = useAuth();
  const [params, setParams] = useSearchParams();
  const staff = isAdmin ? params.get("staff") ?? "" : "";
  const setStaff = (v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set("staff", v);
    else p.delete("staff");
    setParams(p, { replace: true });
  };
  const [from, setFrom] = useState(() => addDaysYmd(todayLocal(), -29));
  const [to, setTo] = useState(todayLocal);
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const [log, setLog] = useState<{ attendanceId: string; staffId: string; date: string } | null>(null);

  const { data: rows, error, reload } = useLoad(async () => {
    let q = supabase.from("attendance").select("*").gte("work_date", from).lte("work_date", to);
    if (staff) q = q.eq("staff_id", staff);
    const list = unwrap(await q.order("work_date", { ascending: false }).order("clock_in_at")) as Row[];
    const counts: Record<string, { on: number; total: number; missed: number }> = {};
    if (list.length) {
      const { data: c } = await supabase.from("checkins").select("attendance_id, status").in("attendance_id", list.map((r) => r.id)).neq("status", "pending");
      for (const x of (c ?? []) as { attendance_id: string; status: string }[]) {
        const k = (counts[x.attendance_id] ??= { on: 0, total: 0, missed: 0 });
        k.total++;
        if (x.status === "on_time") k.on++;
        if (x.status === "missed") k.missed++;
      }
    }
    return list.map((r) => ({ ...r, ck: counts[r.id] ?? { on: 0, total: 0, missed: 0 } }));
  }, [staff, from, to]);
  useRealtime(["attendance"], reload, "attendance");

  const totalMins = rows?.reduce((s, r) => s + workedMinutes(r), 0) ?? 0;
  const late = rows?.filter((r) => r.is_late).length ?? 0;
  const flagged = rows?.filter((r) => r.auto_closed).length ?? 0;
  const preset = (days: number) => { setTo(todayLocal()); setFrom(addDaysYmd(todayLocal(), -days + 1)); };

  const exportCsv = () => {
    if (!rows?.length) return;
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const t = (d: string | null) => (d ? toHHmm(d) : "");
    const lines = [
      ["Date", "Name", "Clock in", "Lunch start", "Lunch end", "Clock out", "Hours worked", "Late", "Check-ins on time", "Check-ins missed", "Notes"],
      ...rows.map((r) => [
        r.work_date, personName(r.staff_id), t(r.clock_in_at), t(r.lunch_start_at), t(r.lunch_end_at), t(r.clock_out_at),
        (workedMinutes(r) / 60).toFixed(2), r.is_late ? "Yes" : "No", `${r.ck.on}/${r.ck.total}`, String(r.ck.missed),
        [r.auto_closed && "Forgot to clock out (closed automatically)", r.edited_at && "Corrected by admin", !r.clock_out_at && "Still open"].filter(Boolean).join("; "),
      ]),
    ];
    const csv = "﻿" + lines.map((l) => l.map((c) => esc(String(c))).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `dds-attendance_${from}_to_${to}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <div>
      <PageHeader
        title="Attendance"
        subtitle={isAdmin ? "All staff. Times are Malaysia time." : "Your attendance history"}
        actions={<>
          <button className="btn-ghost ring-1 ring-cream-200" onClick={exportCsv} disabled={!rows?.length}>Export CSV</button>
          {isAdmin && <button className="btn-primary" onClick={() => setEditing("new")}><IconPlus className="h-4 w-4" />Add record</button>}
        </>}
      />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        {isAdmin && (
          <label>
            <span className="label">Staff</span>
            <select className="input w-auto" value={staff} onChange={(e) => setStaff(e.target.value)}>
              <option value="">Everyone</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.full_name}{p.deleted ? " (deleted)" : !p.is_active ? " (inactive)" : ""}</option>)}
            </select>
          </label>
        )}
        <label><span className="label">From</span><input type="date" className="input w-auto" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label><span className="label">To</span><input type="date" className="input w-auto" value={to} min={from} max={todayLocal()} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        <button className="btn-ghost" onClick={() => preset(7)}>Last 7 days</button>
        <button className="btn-ghost" onClick={() => preset(30)}>Last 30 days</button>
      </div>
      {error && rows && <LoadError compact message={error} onRetry={reload} />}

      {!rows ? (error ? <LoadError message={error} onRetry={reload} /> : <Spinner />) : rows.length === 0 ? <Empty>No attendance in this period.</Empty> : (
        <>
          <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-navy/70">
            <span><b className="text-navy">{rows.length}</b> days</span>
            <span><b className="text-navy">{fmtDuration(totalMins)}</b> worked</span>
            <span className={late ? "text-red-700" : ""}><b>{late}</b> late</span>
            {flagged > 0 && <span className="text-amber-700"><b>{flagged}</b> forgot to clock out{isAdmin && " (please review)"}</span>}
          </div>
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-cream-200 text-left text-xs uppercase tracking-wide text-navy/50">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Date</th>
                  {isAdmin && <th className="px-4 py-2.5 font-semibold">Name</th>}
                  <th className="px-4 py-2.5 font-semibold">In</th><th className="px-4 py-2.5 font-semibold">Lunch</th>
                  <th className="px-4 py-2.5 font-semibold">Out</th><th className="px-4 py-2.5 font-semibold">Worked</th><th className="px-4 py-2.5 font-semibold">Check-ins</th>
                  {isAdmin && <th className="px-4 py-2.5" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                {rows.map((r) => (
                  <tr key={r.id} className={r.auto_closed ? "bg-amber-50/60" : ""}>
                    <td className="whitespace-nowrap px-4 py-2.5">{fmtDate(r.work_date, "EEE d MMM")}</td>
                    {isAdmin && <td className="px-4 py-2.5 font-medium">{personName(r.staff_id)}</td>}
                    <td className="whitespace-nowrap px-4 py-2.5">{fmtTime(r.clock_in_at)} {r.is_late && <LateBadge />}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">{r.lunch_start_at ? `${fmtTime(r.lunch_start_at)} – ${r.lunch_end_at ? fmtTime(r.lunch_end_at) : "…"}` : "—"}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      {r.clock_out_at ? fmtTime(r.clock_out_at) : <span className="text-navy/40">Still open</span>}{" "}
                      {r.auto_closed && <span className="chip bg-amber-100 text-amber-800" title="Closed automatically because they didn't clock out">Forgot</span>}
                      {r.edited_at && <span className="chip bg-navy-50 text-navy" title={`Corrected by ${personName(r.edited_by)}`}>Corrected</span>}
                    </td>
                    <td className="px-4 py-2.5 tabular-nums">{fmtDuration(workedMinutes(r))}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      {r.ck.total ? (
                        <button className="hover:underline" onClick={() => setLog({ attendanceId: r.id, staffId: r.staff_id, date: r.work_date })}>
                          {r.ck.on}/{r.ck.total} on time{r.ck.missed > 0 && <span className="font-semibold text-red-600"> · {r.ck.missed} missed</span>}
                        </button>
                      ) : <span className="text-navy/40">—</span>}
                    </td>
                    {isAdmin && (
                      <td className="px-2 py-1 text-right">
                        <button className="btn-ghost min-h-9 px-3 py-1 text-gold-600" onClick={() => setEditing(r)}>{r.auto_closed ? "Review" : "Edit"}</button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <CheckinLog target={log} onClose={() => setLog(null)} />
      {isAdmin && <EditModal target={editing} defaultStaff={staff} onClose={() => setEditing(null)} onSaved={reload} />}
    </div>
  );
}

function EditModal({ target, defaultStaff, onClose, onSaved }: { target: Row | "new" | null; defaultStaff: string; onClose: () => void; onSaved: () => void }) {
  const { people, personName } = useAuth();
  const toast = useToast();
  const isNew = target === "new";
  const row = target && target !== "new" ? target : null;
  const [f, setF] = useState({ staff: "", date: "", cin: "", ls: "", le: "", cout: "", reason: "" });
  const [history, setHistory] = useState<AttendanceEdit[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setErr(null);
    setHistory([]);
    if (target === "new") {
      setF({ staff: defaultStaff, date: todayLocal(), cin: "09:00", ls: "", le: "", cout: "17:00", reason: "" });
    } else {
      setF({ staff: target.staff_id, date: target.work_date, cin: toHHmm(target.clock_in_at), ls: toHHmm(target.lunch_start_at), le: toHHmm(target.lunch_end_at), cout: toHHmm(target.clock_out_at), reason: "" });
      supabase.from("attendance_edits").select("id, attendance_id, edited_by, reason, created_at").eq("attendance_id", target.id)
        .order("created_at", { ascending: false }).then(({ data }) => setHistory((data as AttendanceEdit[]) ?? []));
    }
  }, [target, defaultStaff]);
  if (!target) return null;

  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const iso = (hhmm: string) => (hhmm ? localToIso(f.date, hhmm) : null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (isNew && !f.staff) return setErr("Choose a person.");
    setBusy(true);
    const { error } = await supabase.rpc("admin_save_attendance", {
      p_id: row?.id ?? null,
      p_staff: isNew ? f.staff : null,
      p_clock_in: iso(f.cin),
      p_clock_out: iso(f.cout),
      p_lunch_start: iso(f.ls),
      p_lunch_end: iso(f.le),
      p_reason: f.reason,
    });
    setBusy(false);
    if (error) return setErr(errorMessage(error));
    toast(isNew ? "Record added" : "Record corrected");
    onSaved();
    onClose();
  };

  return (
    <Modal open onClose={onClose} title={isNew ? "Add attendance record" : `Correct ${personName(row!.staff_id)}'s record`}>
      <form onSubmit={save} className="space-y-3">
        {row?.auto_closed && (
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
            They didn't clock out, so this was closed automatically at {fmtTime(row.clock_out_at)}. Confirm the real times with them, then save.
          </p>
        )}
        {isNew && (
          <Field label="Person">
            <select className="input" required value={f.staff} onChange={(e) => set("staff", e.target.value)}>
              <option value="">Choose…</option>
              {people.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Date">
          <input type="date" className="input" required max={todayLocal()} value={f.date} onChange={(e) => set("date", e.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Clock in"><input type="time" className="input" required value={f.cin} onChange={(e) => set("cin", e.target.value)} /></Field>
          <Field label="Clock out" hint="Leave empty if still working"><input type="time" className="input" value={f.cout} onChange={(e) => set("cout", e.target.value)} /></Field>
          <Field label="Lunch start"><input type="time" className="input" value={f.ls} onChange={(e) => set("ls", e.target.value)} /></Field>
          <Field label="Lunch end"><input type="time" className="input" value={f.le} onChange={(e) => set("le", e.target.value)} /></Field>
        </div>
        <Field label="Reason for the change" hint="Kept permanently with the record. The staff member can see their record was corrected.">
          <input className="input" required placeholder="e.g. Forgot to clock out, confirmed by phone" value={f.reason} onChange={(e) => set("reason", e.target.value)} />
        </Field>
        {err && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
        {history.length > 0 && (
          <div className="border-t border-cream-200 pt-3">
            <div className="label">Earlier corrections</div>
            <ul className="space-y-1.5 text-sm">
              {history.map((h) => (
                <li key={h.id}><b>{personName(h.edited_by)}</b> · {fmtDateTime(h.created_at)}<br /><span className="text-navy/70">{h.reason}</span></li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  );
}
