import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { unwrap, useLoad, useRealtime } from "../lib/hooks";
import { leaveDates, openMc, uploadMc } from "../lib/leave";
import { errorMessage, supabase } from "../lib/supabase";
import { addDaysYmd, fmtDate, fmtDateTime, todayLocal } from "../lib/time";
import { LEAVE_TYPES, leaveLabel, type HalfDay, type LeaveRecord, type LeaveType } from "../lib/types";
import { IconPlus } from "../components/icons";
import { Avatar, Empty, Field, LoadError, Modal, PageHeader, Spinner, useConfirm, useToast } from "../components/ui";

const TYPE_STYLE: Record<string, string> = {
  annual: "bg-sky-100 text-sky-800",
  sick: "bg-rose-100 text-rose-800",
  hospitalisation: "bg-rose-100 text-rose-800",
  emergency: "bg-amber-100 text-amber-800",
  compassionate: "bg-slate-200 text-slate-700",
  maternity: "bg-violet-100 text-violet-800",
  paternity: "bg-violet-100 text-violet-800",
  unpaid: "bg-slate-100 text-slate-600",
  other: "bg-slate-100 text-slate-600",
};

export default function Leave() {
  const { isAdmin, profile, people, personName } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const staff = isAdmin ? params.get("staff") ?? "" : profile?.id ?? "";
  const [range, setRange] = useState<"upcoming" | "past">("upcoming");
  const [adding, setAdding] = useState(false);
  const [attachTo, setAttachTo] = useState<LeaveRecord | null>(null);
  const today = todayLocal();

  const { data: rows, error, reload } = useLoad(async () => {
    let q = supabase.from("leave_records").select("*");
    if (staff) q = q.eq("staff_id", staff);
    q = range === "upcoming"
      ? q.gte("end_date", today).order("start_date")
      : q.lt("end_date", today).gte("end_date", addDaysYmd(today, -400)).order("start_date", { ascending: false });
    return unwrap(await q) as LeaveRecord[];
  }, [staff, range, today]);
  useRealtime(["leave_records"], reload, "leave");

  const onLeaveToday = (rows ?? []).filter((l) => l.status === "active" && l.start_date <= today && l.end_date >= today);

  const cancel = async (l: LeaveRecord) => {
    const ok = await confirm({
      title: "Cancel this leave?",
      body: <>{leaveLabel(l.type)}, {leaveDates(l).range}. It stays in the history as cancelled.</>,
      confirmLabel: "Cancel leave",
      danger: true,
    });
    if (!ok) return;
    const { error: e } = await supabase.rpc("cancel_leave", { p_leave: l.id });
    if (e) return toast(errorMessage(e), "error");
    toast("Leave cancelled");
    reload();
  };

  const view = async (l: LeaveRecord) => {
    try { await openMc(l.attachment_path!); } catch (e) { toast(errorMessage(e), "error"); }
  };

  const exportCsv = () => {
    if (!rows?.length) return;
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const lines = [
      ["Name", "Type", "From", "To", "Days", "Half day", "Reason", "MC attached", "Status", "Recorded"],
      ...rows.map((l) => [
        personName(l.staff_id), leaveLabel(l.type), l.start_date, l.end_date, String(leaveDates(l).days),
        l.half_day === "none" ? "" : l.half_day === "am" ? "Morning" : "Afternoon", l.reason, l.attachment_path ? "Yes" : "No",
        l.status === "cancelled" ? "Cancelled" : "Active", fmtDateTime(l.created_at),
      ]),
    ];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + lines.map((r) => r.map((c) => esc(String(c))).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    a.download = `dds-leave_${range}_${today}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <div>
      <PageHeader
        title="Leave"
        subtitle={isAdmin ? "Everyone's leave and medical certificates." : "Record your leave and upload your MC. It counts straight away."}
        actions={<>
          {isAdmin && <button className="btn-ghost ring-1 ring-cream-200" onClick={exportCsv} disabled={!rows?.length}>Export CSV</button>}
          <button className="btn-primary" onClick={() => setAdding(true)}><IconPlus className="h-4 w-4" />{isAdmin ? "Record leave" : "Apply for leave"}</button>
        </>}
      />

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <div className="flex rounded-xl bg-white p-0.5 ring-1 ring-black/5">
          {(["upcoming", "past"] as const).map((r) => (
            <button key={r} onClick={() => setRange(r)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${range === r ? "bg-navy text-cream" : "text-navy/70"}`}>
              {r === "upcoming" ? "Current & upcoming" : "Past"}
            </button>
          ))}
        </div>
        {isAdmin && (
          <select className="input w-auto" value={staff} aria-label="Staff" onChange={(e) => {
            const p = new URLSearchParams(params);
            if (e.target.value) p.set("staff", e.target.value); else p.delete("staff");
            setParams(p, { replace: true });
          }}>
            <option value="">All staff</option>
            {people.filter((p) => p.role === "staff").map((p) => <option key={p.id} value={p.id}>{p.full_name}{p.deleted ? " (deleted)" : !p.is_active ? " (inactive)" : ""}</option>)}
          </select>
        )}
      </div>

      {range === "upcoming" && onLeaveToday.length > 0 && (
        <div className="mb-4 rounded-2xl bg-violet-50 p-4 text-sm text-violet-900 ring-1 ring-violet-200">
          <b>On leave today:</b> {onLeaveToday.map((l) => `${isAdmin ? personName(l.staff_id) + " – " : ""}${leaveLabel(l.type)}${l.half_day !== "none" ? ` (${l.half_day === "am" ? "morning" : "afternoon"})` : ""}`).join(", ")}
        </div>
      )}

      {error && rows && <LoadError compact message={error} onRetry={reload} />}
      {!rows ? (error ? <LoadError message={error} onRetry={reload} /> : <Spinner />) : rows.length === 0 ? (
        <Empty>{range === "upcoming" ? "No current or upcoming leave." : "No leave in the past year."}</Empty>
      ) : (
        <ul className="space-y-2">
          {rows.map((l) => {
            const d = leaveDates(l);
            const cancelled = l.status === "cancelled";
            const canCancel = !cancelled && (isAdmin || l.end_date >= today);
            const needsMc = !cancelled && (l.type === "sick" || l.type === "hospitalisation") && !l.attachment_path;
            return (
              <li key={l.id} className={`card flex flex-wrap items-center gap-3 p-4 ${cancelled ? "opacity-60" : ""}`}>
                {isAdmin && <Avatar name={personName(l.staff_id)} size={36} />}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {isAdmin && <span className="font-semibold">{personName(l.staff_id)}</span>}
                    <span className={`chip ${TYPE_STYLE[l.type]}`}>{leaveLabel(l.type)}</span>
                    {cancelled && <span className="chip bg-slate-200 text-slate-600">Cancelled</span>}
                    {needsMc && <span className="chip bg-amber-100 text-amber-800">MC not uploaded</span>}
                  </div>
                  <div className={`mt-1 text-sm ${cancelled ? "line-through" : ""}`}><b>{d.range}</b> · {d.len}</div>
                  {l.reason && <div className="mt-0.5 text-sm text-navy/70">{l.reason}</div>}
                  {l.created_by && l.created_by !== l.staff_id && <div className="mt-0.5 text-xs text-navy/50">Recorded by {personName(l.created_by)}</div>}
                </div>
                <div className="flex flex-wrap gap-1">
                  {l.attachment_path && <button className="btn-ghost min-h-9 px-3 py-1 text-blue-700" onClick={() => view(l)}>📎 View MC</button>}
                  {!cancelled && (l.staff_id === profile?.id || isAdmin) && (
                    <button className="btn-ghost min-h-9 px-3 py-1 text-gold-600" onClick={() => setAttachTo(l)}>{l.attachment_path ? "Replace MC" : "Upload MC"}</button>
                  )}
                  {canCancel && <button className="btn-ghost min-h-9 px-3 py-1 text-red-600 hover:bg-red-50" onClick={() => cancel(l)}>Cancel</button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <RecordLeaveModal open={adding} onClose={() => setAdding(false)} onSaved={reload} defaultStaff={staff} />
      <AttachModal leave={attachTo} onClose={() => setAttachTo(null)} onSaved={reload} />
    </div>
  );
}

function FilePick({ file, setFile, required }: { file: File | null; setFile: (f: File | null) => void; required?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div>
      <span className="label">Medical certificate {required ? "" : "(optional)"}</span>
      <input ref={ref} type="file" accept="image/*,application/pdf,.heic,.heif" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost ring-1 ring-cream-200" onClick={() => ref.current?.click()}>📎 {file ? "Change file" : "Choose photo or PDF"}</button>
        {file && <span className="min-w-0 truncate text-sm text-navy/70">{file.name} ({Math.round(file.size / 1024)} KB)</span>}
        {file && <button type="button" className="text-sm text-red-600 hover:underline" onClick={() => { setFile(null); if (ref.current) ref.current.value = ""; }}>Remove</button>}
      </div>
      <p className="mt-1 text-xs text-navy/50">Take a clear photo of the MC or attach the PDF (max 10 MB). Only you, the MD and the super admin can open it.</p>
    </div>
  );
}

function RecordLeaveModal({ open, onClose, onSaved, defaultStaff }: { open: boolean; onClose: () => void; onSaved: () => void; defaultStaff: string }) {
  const { isAdmin, profile, people } = useAuth();
  const toast = useToast();
  const [f, setF] = useState({ staff: "", type: "annual" as LeaveType, start: "", end: "", half: "none" as HalfDay, reason: "" });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const t = todayLocal();
    setF({ staff: isAdmin ? defaultStaff : profile!.id, type: "annual", start: t, end: t, half: "none", reason: "" });
    setFile(null);
    setErr(null);
  }, [open, isAdmin, defaultStaff, profile]);
  if (!open) return null;

  const single = f.start && f.start === f.end;
  const sick = f.type === "sick" || f.type === "hospitalisation";

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!f.staff) return setErr("Choose the staff member.");
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("record_leave", {
        p_type: f.type, p_start: f.start, p_end: f.end, p_half_day: single ? f.half : "none",
        p_reason: f.reason, p_attachment: null, p_attachment_name: null, p_staff: f.staff,
      });
      if (error) throw error;
      if (file) {
        try {
          const path = await uploadMc(f.staff, file);
          const { error: e2 } = await supabase.rpc("attach_leave_document", { p_leave: (data as LeaveRecord).id, p_attachment: path, p_attachment_name: file.name });
          if (e2) throw e2;
        } catch (upErr) {
          toast(`Leave saved, but the MC didn't upload: ${errorMessage(upErr)} Use "Upload MC" to try again.`, "error");
          onSaved();
          onClose();
          return;
        }
      }
      toast("Leave recorded");
      onSaved();
      onClose();
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={isAdmin ? "Record leave" : "Apply for leave"}>
      <form onSubmit={save} className="space-y-3">
        {isAdmin && (
          <Field label="Staff member">
            <select className="input" required value={f.staff} onChange={(e) => setF({ ...f, staff: e.target.value })}>
              <option value="">Choose…</option>
              {people.filter((p) => p.role === "staff" && p.is_active).map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Type of leave">
          <select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as LeaveType })}>
            {LEAVE_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="First day"><input type="date" className="input" required value={f.start} onChange={(e) => setF({ ...f, start: e.target.value, end: f.end < e.target.value ? e.target.value : f.end })} /></Field>
          <Field label="Last day"><input type="date" className="input" required min={f.start} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
        </div>
        {single && (
          <Field label="How long">
            <select className="input" value={f.half} onChange={(e) => setF({ ...f, half: e.target.value as HalfDay })}>
              <option value="none">Full day</option>
              <option value="am">Morning only (half day)</option>
              <option value="pm">Afternoon only (half day)</option>
            </select>
          </Field>
        )}
        <Field label="Reason (optional)"><input className="input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder={sick ? "e.g. Fever, clinic visit" : "e.g. Family trip"} /></Field>
        <FilePick file={file} setFile={setFile} />
        {sick && !file && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">For sick leave, please attach your MC. If you get it later, use "Upload MC" on the Leave page.</p>}
        {err && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={busy}>{busy ? (file ? "Uploading…" : "Saving…") : "Save leave"}</button>
        </div>
        <p className="text-center text-xs text-navy/50">Recorded {fmtDate(todayLocal(), "d MMM yyyy")}. It's visible to the MD and super admin straight away.</p>
      </form>
    </Modal>
  );
}

function AttachModal({ leave, onClose, onSaved }: { leave: LeaveRecord | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setFile(null); }, [leave]);
  if (!leave) return null;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    try {
      const path = await uploadMc(leave.staff_id, file);
      const { error } = await supabase.rpc("attach_leave_document", { p_leave: leave.id, p_attachment: path, p_attachment_name: file.name });
      if (error) throw error;
      toast("MC uploaded");
      onSaved();
      onClose();
    } catch (e2) {
      toast(errorMessage(e2), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Upload MC">
      <form onSubmit={save} className="space-y-3">
        <p className="text-sm">{leaveLabel(leave.type)} · <b>{leaveDates(leave).range}</b></p>
        <FilePick file={file} setFile={setFile} required />
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={busy || !file}>{busy ? "Uploading…" : "Upload"}</button>
        </div>
      </form>
    </Modal>
  );
}
