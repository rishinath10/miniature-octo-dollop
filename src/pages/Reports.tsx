import { useState } from "react";
import { useAuth } from "../lib/auth";
import { unwrap, useLoad } from "../lib/hooks";
import { errorMessage, supabase } from "../lib/supabase";
import { addDaysYmd, fmtDate, todayLocal } from "../lib/time";
import { buildReport, downloadExcel, printReport, SUMMARY_COLS, summaryValues, workDayNames, type Holiday, type Report } from "../lib/report";
import { Empty, LoadError, PageHeader, Spinner, useConfirm, useToast } from "../components/ui";

const monthStart = (ym: string) => `${ym}-01`;
const monthEnd = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
// Early in a month, the useful default is the month that just ended.
const defaultMonth = () => {
  const t = todayLocal();
  return Number(t.slice(8, 10)) <= 7 ? addDaysYmd(`${t.slice(0, 7)}-01`, -1).slice(0, 7) : t.slice(0, 7);
};

export default function Reports() {
  const { settings, people } = useAuth();
  const toast = useToast();
  const [month, setMonth] = useState(defaultMonth);
  const [staff, setStaff] = useState("");
  const [busy, setBusy] = useState<"" | "excel" | "pdf">("");
  const from = monthStart(month), to = monthEnd(month);

  const { data: report, error, reload } = useLoad<Report | null>(
    async () => (settings ? buildReport(from, to, settings, staff) : null),
    [from, to, staff, settings],
  );

  const run = async (kind: "excel" | "pdf") => {
    if (!report) return;
    setBusy(kind);
    try {
      if (kind === "excel") await downloadExcel(report);
      else printReport(report);
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy("");
    }
  };

  const staffPeople = people.filter((p) => p.role === "staff");
  const monthTitle = fmtDate(from, "MMMM yyyy");
  const partial = report && report.to < to;

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle="Monthly attendance & leave report for HR and payroll"
        actions={<>
          <button className="btn-ghost ring-1 ring-cream-200" onClick={() => run("pdf")} disabled={!report?.staff.length || !!busy}>
            {busy === "pdf" ? "Preparing…" : "Print / Save PDF"}
          </button>
          <button className="btn-primary" onClick={() => run("excel")} disabled={!report?.staff.length || !!busy}>
            {busy === "excel" ? "Preparing…" : "Download Excel"}
          </button>
        </>}
      />

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <label>
          <span className="label">Month</span>
          <input type="month" className="input w-auto" value={month} max={todayLocal().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        <label>
          <span className="label">Staff</span>
          <select className="input w-auto" value={staff} onChange={(e) => setStaff(e.target.value)}>
            <option value="">All staff</option>
            {staffPeople.map((p) => <option key={p.id} value={p.id}>{p.full_name}{p.deleted ? " (deleted)" : ""}</option>)}
          </select>
        </label>
      </div>

      {error && report && <LoadError compact message={error} onRetry={reload} />}
      {!report ? (error ? <LoadError message={error} onRetry={reload} /> : <Spinner />) : (
        <>
          <p className="mb-3 text-sm text-navy/60">
            {monthTitle}{partial ? ` · up to ${fmtDate(report.to, "d MMM")} (today isn't finished yet)` : ""} · Work days {workDayNames(report.workDays)},{" "}
            {report.startTime}–{report.endTime}. The Excel file opens in Excel or Google Sheets (File → Import).
          </p>
          {report.staff.length === 0 ? <Empty>No staff attendance or leave in {monthTitle}.</Empty> : (
            <>
              <div className="card mb-4 overflow-x-auto">
                <table className="w-full min-w-[900px] text-sm">
                  <thead className="border-b border-cream-200 text-left text-xs uppercase tracking-wide text-navy/50">
                    <tr>{SUMMARY_COLS.filter((c) => c !== "Work mode").map((c) => <th key={c} className="px-3 py-2.5 font-semibold">{c}</th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-cream-200">
                    {report.staff.map((s) => {
                      const v = summaryValues(s);
                      v.splice(1, 1);
                      return (
                        <tr key={s.id}>
                          {v.map((x, i) => (
                            <td key={i} className={`whitespace-nowrap px-3 py-2.5 ${i === 0 ? "font-medium" : "tabular-nums"} ${i === 5 && Number(x) > 0 ? "font-semibold text-red-700" : ""}`}>{x}</td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Flags report={report} />
            </>
          )}
          <Holidays key={from} from={from} to={to} onChange={reload} />
        </>
      )}
    </div>
  );
}

/** Things to check before the report goes out. */
function Flags({ report }: { report: Report }) {
  const items: string[] = [];
  for (const s of report.staff) {
    const absent = s.days.filter((d) => d.kind === "absent").map((d) => fmtDate(d.date, "EEE d MMM"));
    if (absent.length) items.push(`${s.name}: absent with no leave recorded on ${absent.join(", ")}. If they were on leave, record it on the Leave page and refresh.`);
    if (s.sum.forgotClockOut) items.push(`${s.name}: forgot to clock out on ${s.sum.forgotClockOut} day${s.sum.forgotClockOut > 1 ? "s" : ""}, so those hours are estimates. Correct them on the Attendance page if you know the real times.`);
    const noMc = s.days.filter((d) => d.kind === "leave" && d.notes.includes("No MC uploaded")).map((d) => fmtDate(d.date, "d MMM"));
    if (noMc.length) items.push(`${s.name}: sick leave without an MC on ${noMc.join(", ")}.`);
  }
  if (!items.length) return null;
  return (
    <div className="card mb-4 p-4">
      <h2 className="mb-2 font-semibold">Check before sending</h2>
      <ul className="list-disc space-y-1 pl-5 text-sm text-navy/80">{items.map((t) => <li key={t}>{t}</li>)}</ul>
    </div>
  );
}

function Holidays({ from, to, onChange }: { from: string; to: string; onChange: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [date, setDate] = useState(from);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const { data, error, reload } = useLoad(async () =>
    unwrap(await supabase.from("public_holidays").select("holiday_date, name").gte("holiday_date", from).lte("holiday_date", to).order("holiday_date")) as Holiday[], [from, to]);

  const add = async () => {
    if (!date || !name.trim()) return;
    setSaving(true);
    const { error: e } = await supabase.from("public_holidays").upsert({ holiday_date: date, name: name.trim() });
    setSaving(false);
    if (e) return toast(errorMessage(e), "error");
    setName("");
    reload(); onChange();
  };
  const remove = async (h: Holiday) => {
    if (!(await confirm({ title: "Remove public holiday?", body: `${fmtDate(h.holiday_date, "EEE d MMM yyyy")} — ${h.name} will count as a normal working day.`, confirmLabel: "Remove", danger: true }))) return;
    const { error: e } = await supabase.from("public_holidays").delete().eq("holiday_date", h.holiday_date);
    if (e) return toast(errorMessage(e), "error");
    reload(); onChange();
  };

  return (
    <div className="card p-4">
      <h2 className="font-semibold">Public holidays this month</h2>
      <p className="mb-3 text-sm text-navy/60">Nobody is counted absent on a public holiday.</p>
      {error ? <LoadError compact message={error} onRetry={reload} /> : !data ? <Spinner className="py-3" /> : data.length === 0 ? (
        <p className="mb-3 text-sm text-navy/50">None set.</p>
      ) : (
        <ul className="mb-3 divide-y divide-cream-200 text-sm">
          {data.map((h) => (
            <li key={h.holiday_date} className="flex items-center gap-3 py-2">
              <span className="w-28 shrink-0 tabular-nums">{fmtDate(h.holiday_date, "EEE d MMM")}</span>
              <span className="min-w-0 flex-1 truncate">{h.name}</span>
              <button className="btn-ghost min-h-9 px-3 py-1 text-red-700" onClick={() => remove(h)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label><span className="label">Date</span><input type="date" className="input w-auto" value={date} min={from} max={to} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="min-w-0 flex-1"><span className="label">Name</span><input className="input" placeholder="e.g. Chinese New Year" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} /></label>
        <button className="btn-primary" onClick={add} disabled={saving || !name.trim() || !date}>{saving ? "Adding…" : "Add holiday"}</button>
      </div>
    </div>
  );
}
