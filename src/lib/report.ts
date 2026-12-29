// Monthly HR report: attendance, leave and check-ins per staff member for a date range.
// Built in the browser from the same tables the app uses (admins can read them all), then
// downloaded as Excel or printed / saved as PDF.
import { formatInTimeZone } from "date-fns-tz";
import { supabase } from "./supabase";
import { unwrap } from "./hooks";
import { addDaysYmd, fmtDate, fmtDuration, timezone, toHHmm, todayLocal, workedMinutes } from "./time";
import { leaveLabel, type Attendance, type LeaveRecord, type Settings, type WorkMode } from "./types";

export interface Holiday { holiday_date: string; name: string }

interface StaffRow { id: string; full_name: string; work_mode: WorkMode; deleted_at: string | null; created_at: string }
interface CheckinRow { attendance_id: string; staff_id: string; due_at: string; answered_at: string | null; status: string; kind: string | null; note: string | null }

export interface DayRow {
  date: string;
  status: string;
  kind: "worked" | "leave" | "holiday" | "absent" | "off";
  clockIn: string; lunchStart: string; lunchEnd: string; clockOut: string;
  minutes: number | null;
  late: boolean;
  ckOn: number; ckTotal: number; ckMissed: number;
  notes: string;
}

export interface StaffReport {
  id: string;
  name: string;
  workMode: string;
  from: string; // first day counted for this person
  to: string;
  days: DayRow[];
  sum: {
    workingDays: number; worked: number; leaveDays: number; absent: number; holidays: number; late: number;
    minutes: number; minutesEstimated: number; forgotClockOut: number;
    ckOn: number; ckLate: number; ckMissed: number; ckTotal: number;
    leaveByType: Record<string, number>;
  };
}

export interface LeaveLine {
  name: string; type: string; from: string; to: string; days: number; halfDay: string; reason: string;
  mc: boolean; cancelled: boolean; recordedAt: string; recordedBy: string;
}

export interface CheckinLine { name: string; date: string; due: string; answered: string; result: string; answer: string; note: string }

export interface Report {
  from: string; to: string; generatedAt: string;
  workDays: number[]; startTime: string; endTime: string; lateGrace: number;
  staff: StaffReport[];
  leave: LeaveLine[];
  checkins: CheckinLine[];
  holidays: Holiday[];
  excludedCheckins: number;
}

const KIND: Record<string, string> = {
  still: "Still on task", finished: "Finished task", switched: "Switched task",
  blocked: "Waiting / blocked", other: "Other work", final: "End of day",
};
const RESULT: Record<string, string> = { on_time: "On time", late: "Late", missed: "Missed" };
const DOW = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const isoDow = (ymd: string) => { const d = new Date(`${ymd}T00:00:00Z`).getUTCDay(); return d === 0 ? 7 : d; };
const localYmd = (iso: string) => formatInTimeZone(new Date(iso), timezone(), "yyyy-MM-dd");
const localHHmm = (iso: string) => formatInTimeZone(new Date(iso), timezone(), "HH:mm");
export const workDayNames = (days: number[]) => {
  const s = [...days].sort();
  const run = s.length > 1 && s.every((d, i) => i === 0 || d === s[i - 1] + 1);
  return run ? `${DOW[s[0]]}–${DOW[s[s.length - 1]]}` : s.map((d) => DOW[d]).join(", ");
};

/** Working days a leave record covers, skipping non-working days and holidays. */
export function leaveDayCount(l: Pick<LeaveRecord, "start_date" | "end_date" | "half_day">, workDays: number[], holidays: Set<string>) {
  if (l.half_day !== "none") return 0.5;
  let n = 0;
  for (let d = l.start_date; d <= l.end_date; d = addDaysYmd(d, 1)) if (workDays.includes(isoDow(d)) && !holidays.has(d)) n++;
  return n;
}

export async function buildReport(from: string, toRequested: string, settings: Settings, staffFilter = ""): Promise<Report> {
  // Today isn't finished yet, so the report stops at yesterday.
  const to = toRequested >= todayLocal() ? addDaysYmd(todayLocal(), -1) : toRequested;

  let pq = supabase.from("profiles").select("id, full_name, work_mode, deleted_at, created_at").eq("role", "staff");
  if (staffFilter) pq = pq.eq("id", staffFilter);
  const profiles = unwrap(await pq.order("full_name")) as StaffRow[];
  const ids = profiles.map((p) => p.id);
  const empty = { from, to, generatedAt: new Date().toISOString(), workDays: settings.work_days, startTime: settings.start_time.slice(0, 5),
    endTime: settings.end_time.slice(0, 5), lateGrace: settings.late_grace_min, staff: [], leave: [], checkins: [], holidays: [], excludedCheckins: 0 };
  if (!ids.length || to < from) return empty;

  const [att, firsts, leave, edits, hol] = await Promise.all([
    supabase.from("attendance").select("*").in("staff_id", ids).gte("work_date", from).lte("work_date", to).order("work_date").limit(10000),
    supabase.from("attendance").select("staff_id, work_date").in("staff_id", ids).lte("work_date", to).order("work_date").limit(20000),
    supabase.from("leave_records").select("*").in("staff_id", ids).lte("start_date", to).gte("end_date", from).order("start_date").limit(5000),
    supabase.from("attendance_edits").select("attendance_id").limit(20000),
    supabase.from("public_holidays").select("holiday_date, name").gte("holiday_date", from).lte("holiday_date", to).order("holiday_date"),
  ]);
  const attendance = unwrap(att) as Attendance[];
  const leaves = unwrap(leave) as LeaveRecord[];
  const holidays = unwrap(hol) as Holiday[];
  const edited = new Set((unwrap(edits) as { attendance_id: string }[]).map((e) => e.attendance_id));
  const holidayName = new Map(holidays.map((h) => [h.holiday_date, h.name]));
  const holidaySet = new Set(holidayName.keys());

  // A person's first day on the system: their first clock-in or first leave, whichever is earlier.
  const firstDay = new Map<string, string>();
  for (const r of unwrap(firsts) as { staff_id: string; work_date: string }[]) if (!firstDay.has(r.staff_id)) firstDay.set(r.staff_id, r.work_date);
  for (const l of leaves) if (l.status === "active" && (!firstDay.has(l.staff_id) || l.start_date < firstDay.get(l.staff_id)!)) firstDay.set(l.staff_id, l.start_date);

  let checkins: CheckinRow[] = [];
  if (attendance.length) {
    const chunks: string[][] = [];
    for (let i = 0; i < attendance.length; i += 150) chunks.push(attendance.slice(i, i + 150).map((a) => a.id));
    for (const c of chunks) {
      const res = await supabase.from("checkins").select("attendance_id, staff_id, due_at, answered_at, status, kind, note").in("attendance_id", c).neq("status", "pending").order("due_at").limit(10000);
      checkins = checkins.concat(unwrap(res) as CheckinRow[]);
    }
  }
  // Only check-ins due during working hours count. Before 29 Dec 2026 the app kept scheduling
  // check-ins into the evening when someone forgot to clock out; those are left out.
  const start = settings.start_time.slice(0, 5), end = settings.end_time.slice(0, 5);
  const inHours = (c: CheckinRow) => c.status === "on_time" || c.status === "late" || (localHHmm(c.due_at) >= start && localHHmm(c.due_at) <= end);
  const excludedCheckins = checkins.filter((c) => !inHours(c)).length;
  checkins = checkins.filter(inHours);

  const ckByAtt = new Map<string, CheckinRow[]>();
  for (const c of checkins) (ckByAtt.get(c.attendance_id) ?? ckByAtt.set(c.attendance_id, []).get(c.attendance_id)!).push(c);
  const name = new Map(profiles.map((p) => [p.id, p.full_name]));

  const staff: StaffReport[] = [];
  for (const p of profiles) {
    const first = firstDay.get(p.id);
    if (!first) continue; // never used the system
    const pFrom = first > from ? first : from;
    const pTo = p.deleted_at && localYmd(p.deleted_at) < to ? localYmd(p.deleted_at) : to;
    if (pTo < pFrom) continue;
    const byDay = new Map(attendance.filter((a) => a.staff_id === p.id).map((a) => [a.work_date, a]));
    const myLeave = leaves.filter((l) => l.staff_id === p.id && l.status === "active");
    const sum: StaffReport["sum"] = { workingDays: 0, worked: 0, leaveDays: 0, absent: 0, holidays: 0, late: 0, minutes: 0, minutesEstimated: 0,
      forgotClockOut: 0, ckOn: 0, ckLate: 0, ckMissed: 0, ckTotal: 0, leaveByType: {} };
    const days: DayRow[] = [];

    for (let d = pFrom; d <= pTo; d = addDaysYmd(d, 1)) {
      const workday = settings.work_days.includes(isoDow(d));
      const hol = holidayName.get(d);
      const a = byDay.get(d);
      const l = myLeave.find((x) => x.start_date <= d && d <= x.end_date);
      if (!workday && !a) continue;
      const ck = a ? ckByAtt.get(a.id) ?? [] : [];
      const row: DayRow = { date: d, status: "", kind: "off", clockIn: "", lunchStart: "", lunchEnd: "", clockOut: "", minutes: null, late: false,
        ckOn: ck.filter((c) => c.status === "on_time").length, ckTotal: ck.length, ckMissed: ck.filter((c) => c.status === "missed").length, notes: "" };
      const notes: string[] = [];

      if (a) {
        row.kind = "worked"; row.status = "Worked";
        row.clockIn = toHHmm(a.clock_in_at); row.lunchStart = toHHmm(a.lunch_start_at); row.lunchEnd = toHHmm(a.lunch_end_at); row.clockOut = toHHmm(a.clock_out_at);
        row.late = a.is_late;
        row.minutes = a.clock_out_at ? workedMinutes(a) : null;
        sum.worked++; sum.minutes += row.minutes ?? 0;
        if (a.is_late) sum.late++;
        if (a.auto_closed) { sum.forgotClockOut++; sum.minutesEstimated += row.minutes ?? 0; notes.push(`Forgot to clock out: closed automatically at ${row.clockOut} (hours estimated)`); }
        if (!a.clock_out_at) notes.push("Never clocked out");
        if (a.edited_at || edited.has(a.id)) notes.push("Corrected by admin");
        if (l) notes.push(l.half_day !== "none" ? `${leaveLabel(l.type)} (${l.half_day === "am" ? "morning" : "afternoon"} half day)` : `${leaveLabel(l.type)} recorded, but worked`);
        if (hol) notes.push(`Worked on a public holiday (${hol})`);
        else if (!workday) notes.push("Worked on a non-working day");
      } else if (hol) {
        row.kind = "holiday"; row.status = `Public holiday (${hol})`;
        sum.holidays++;
      } else if (l) {
        row.kind = "leave"; row.status = leaveLabel(l.type) + (l.half_day !== "none" ? " (half day)" : "");
        if (l.attachment_path) notes.push("MC uploaded");
        else if (l.type === "sick" || l.type === "hospitalisation") notes.push("No MC uploaded");
        if (l.reason) notes.push(`Reason: ${l.reason}`);
      } else {
        row.kind = "absent"; row.status = "Absent (no clock-in, no leave)";
        sum.absent++;
      }
      if (workday && !hol) {
        sum.workingDays++;
        if (l) {
          const n = l.half_day !== "none" ? 0.5 : 1;
          sum.leaveDays += n;
          sum.leaveByType[leaveLabel(l.type)] = (sum.leaveByType[leaveLabel(l.type)] ?? 0) + n;
        }
      }
      sum.ckOn += row.ckOn; sum.ckMissed += row.ckMissed; sum.ckTotal += row.ckTotal;
      sum.ckLate += ck.filter((c) => c.status === "late").length;
      row.notes = notes.join("; ");
      days.push(row);
    }
    staff.push({ id: p.id, name: p.full_name, workMode: p.work_mode === "wfh" ? "WFH" : "Office", from: pFrom, to: pTo, days, sum });
  }

  const leaveLines: LeaveLine[] = leaves.map((l) => ({
    name: name.get(l.staff_id) ?? "", type: leaveLabel(l.type), from: l.start_date, to: l.end_date,
    days: leaveDayCount(l, settings.work_days, holidaySet), halfDay: { none: "", am: "Morning", pm: "Afternoon" }[l.half_day],
    reason: l.reason ?? "", mc: !!l.attachment_path, cancelled: l.status === "cancelled",
    recordedAt: formatInTimeZone(new Date(l.created_at), timezone(), "d MMM yyyy HH:mm"),
    recordedBy: l.created_by === l.staff_id ? name.get(l.staff_id) ?? "" : l.created_by ? "Admin" : "",
  }));
  const ckLines: CheckinLine[] = checkins.map((c) => ({
    name: name.get(c.staff_id) ?? "", date: localYmd(c.due_at), due: localHHmm(c.due_at), answered: c.answered_at ? localHHmm(c.answered_at) : "",
    result: RESULT[c.status] ?? c.status, answer: c.kind ? KIND[c.kind] ?? c.kind : "", note: c.note ?? "",
  }));

  return { ...empty, staff, leave: leaveLines, checkins: ckLines, holidays, excludedCheckins };
}

// ------------------------------------------------------------------ shared wording

const periodText = (r: Report) => `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
const rulesText = (r: Report) => `Work days ${workDayNames(r.workDays)}, ${r.startTime}–${r.endTime}, late after ${addMin(r.startTime, r.lateGrace)}`;
const addMin = (hhmm: string, m: number) => { const [h, mm] = hhmm.split(":").map(Number); const t = h * 60 + mm + m; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
const generatedText = (r: Report) => formatInTimeZone(new Date(r.generatedAt), timezone(), "d MMM yyyy, HH:mm");
const hours = (m: number | null) => (m == null ? "" : fmtDuration(m));
export const reportFileName = (r: Report) => `DDS-Attendance-Leave-Report_${r.from}_to_${r.to}`;

export const SUMMARY_COLS = ["Staff", "Work mode", "Counted from", "Working days", "Days worked", "Days on leave", "Absent (no record)", "Public holidays",
  "Days late", "Total hours worked", "of which estimated*", "Forgot to clock out", "Check-ins on time", "Check-ins late", "Check-ins missed"];
export const summaryValues = (s: StaffReport) => [s.name, s.workMode, fmtDate(s.from), s.sum.workingDays, s.sum.worked, s.sum.leaveDays, s.sum.absent,
  s.sum.holidays, s.sum.late, hours(s.sum.minutes), hours(s.sum.minutesEstimated), s.sum.forgotClockOut, `${s.sum.ckOn}/${s.sum.ckTotal}`, s.sum.ckLate, s.sum.ckMissed];

function notes(r: Report) {
  return [
    "* Days where the staff member forgot to clock out were closed automatically at the end of the work day, so those hours are estimates.",
    "Each person is counted from their first day on the system (first clock-in or leave) or the start of the period, whichever is later.",
    r.holidays.length ? `Public holidays: ${r.holidays.map((h) => `${fmtDate(h.holiday_date, "d MMM")} ${h.name}`).join(", ")}.` : "No public holidays were set for this period (Reports page → Public holidays).",
    `Check-ins count only those due during working hours (${r.startTime}–${r.endTime})${r.excludedCheckins ? `; ${r.excludedCheckins} scheduled after hours on forgotten clock-out days were left out` : ""}.`,
    "Today is never included because the day isn't finished.",
  ];
}

// ------------------------------------------------------------------ Excel

export async function downloadExcel(r: Report) {
  const { default: writeXlsxFile } = await import("write-excel-file");
  type C = { value?: string | number; fontWeight?: "bold"; backgroundColor?: string; color?: string; wrap?: boolean; alignVertical?: "top"; fontSize?: number } | null;
  const H = (v: string): C => ({ value: v, fontWeight: "bold", backgroundColor: "#E7E2D6", wrap: true, alignVertical: "top" });
  const v = (x: string | number | null | undefined, extra: Partial<NonNullable<C>> = {}): C => (x === "" || x == null ? null : { value: x, alignVertical: "top", ...extra });

  const summary: C[][] = [
    [{ value: "DDS Marine — Attendance & Leave Report", fontWeight: "bold", fontSize: 14 }],
    [{ value: `Period: ${periodText(r)}  ·  ${rulesText(r)}  ·  Generated ${generatedText(r)} (Malaysia time)`, color: "#666666" }],
    [],
    SUMMARY_COLS.map(H),
    ...r.staff.map((s) => summaryValues(s).map((x) => v(x))),
    [],
    [{ value: "Leave taken by type", fontWeight: "bold" }],
    ["Staff", "Leave type", "Days"].map(H),
    ...r.staff.flatMap((s) => Object.entries(s.sum.leaveByType).sort().map(([k, n]) => [v(s.name), v(k), v(n)])),
    [],
    [{ value: "Notes", fontWeight: "bold" }],
    ...notes(r).map((n) => [{ value: n, color: "#666666" } as C]),
  ];
  const daily: C[][] = [
    ["Staff", "Date", "Day", "Status", "Clock in", "Lunch start", "Lunch end", "Clock out", "Hours worked", "Late", "Check-ins on time", "Check-ins missed", "Notes"].map(H),
    ...r.staff.flatMap((s) => s.days.map((d) => {
      const red = d.kind === "absent" ? { color: "#B42318" } : {};
      return [v(s.name, red), v(fmtDate(d.date), red), v(DOW[isoDow(d.date)], red), v(d.status, red), v(d.clockIn), v(d.lunchStart), v(d.lunchEnd), v(d.clockOut),
        v(hours(d.minutes)), v(d.late ? "Yes" : ""), v(d.ckTotal ? `${d.ckOn}/${d.ckTotal}` : ""), v(d.ckMissed || ""), v(d.notes, { wrap: true })];
    })),
  ];
  const leave: C[][] = [
    ["Staff", "Leave type", "From", "To", "Working days", "Half day", "Reason", "MC uploaded", "Status", "Recorded on", "Recorded by"].map(H),
    ...r.leave.map((l) => [v(l.name), v(l.type), v(fmtDate(l.from)), v(fmtDate(l.to)), v(l.days), v(l.halfDay), v(l.reason, { wrap: true }), v(l.mc ? "Yes" : "No"),
      v(l.cancelled ? "Cancelled" : "Active"), v(l.recordedAt), v(l.recordedBy)]),
  ];
  const checks: C[][] = [
    ["Staff", "Date", "Due", "Answered", "Result", "Answer", "Note"].map(H),
    ...r.checkins.map((c) => [v(c.name), v(fmtDate(c.date)), v(c.due), v(c.answered), v(c.result), v(c.answer), v(c.note, { wrap: true })]),
  ];
  const w = (...n: number[]) => n.map((width) => ({ width }));
  await writeXlsxFile([summary, daily, leave, checks] as never, {
    sheets: ["Summary", "Daily attendance", "Leave", "Check-ins"],
    columns: [w(22, 11, 13, 13, 12, 13, 15, 14, 10, 17, 17, 16, 15, 13, 14), w(20, 13, 6, 30, 9, 11, 10, 10, 12, 6, 15, 15, 60),
      w(20, 18, 13, 13, 13, 10, 40, 12, 10, 17, 20), w(20, 13, 8, 10, 9, 18, 70)],
    fileName: `${reportFileName(r)}.xlsx`,
  });
}

// ------------------------------------------------------------------ PDF (print)

const esc = (s: string | number) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function reportHtml(r: Report) {
  const td = (x: string | number) => `<td>${esc(x)}</td>`;
  const out: string[] = [`<!doctype html><html><head><meta charset="utf-8"><title>${esc(reportFileName(r))}</title><style>
@page { size: A4 landscape; margin: 12mm; }
body { font: 10.5px/1.4 Helvetica, Arial, sans-serif; color: #000; margin: 0; }
h1 { font-size: 17px; margin: 0 0 2px; } h2 { font-size: 13px; margin: 18px 0 6px; border-bottom: 1px solid #000; padding-bottom: 2px; }
.sub { color: #444; margin-bottom: 10px; }
table { border-collapse: collapse; width: 100%; margin-bottom: 6px; }
th, td { border: 1px solid #999; padding: 3px 5px; text-align: left; vertical-align: top; }
th { background: #eee; } tr { page-break-inside: avoid; } thead { display: table-header-group; }
.abs td { font-weight: bold; } .note { color: #444; font-size: 9.5px; }
.sig { margin-top: 32px; display: flex; gap: 60px; } .sig div { border-top: 1px solid #000; width: 220px; padding-top: 4px; }
.staff { page-break-before: always; }
@media screen { body { margin: 16px; } }
</style></head><body>
<h1>DDS Marine — Attendance &amp; Leave Report</h1>
<div class="sub">Period: ${esc(periodText(r))} · ${esc(rulesText(r))} · Generated ${esc(generatedText(r))} (Malaysia time) · Source: DDS Team</div>
<h2>Summary</h2>`];
  if (!r.staff.length) out.push("<p>No staff records in this period.</p>");
  else {
    out.push(`<table><thead><tr>${SUMMARY_COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>`);
    for (const s of r.staff) out.push(`<tr>${summaryValues(s).map(td).join("")}</tr>`);
    out.push("</tbody></table>");
    const lt = r.staff.flatMap((s) => Object.entries(s.sum.leaveByType).sort().map(([k, n]) => `<tr>${td(s.name)}${td(k)}${td(n)}</tr>`));
    if (lt.length) out.push(`<table style="width:auto"><thead><tr><th>Staff</th><th>Leave type</th><th>Days</th></tr></thead><tbody>${lt.join("")}</tbody></table>`);
  }
  out.push(`<div class="note">${notes(r).map(esc).join("<br>")}</div>`);
  for (const s of r.staff) {
    out.push(`<h2 class="staff">Daily attendance — ${esc(s.name)}</h2><table><thead><tr><th>Date</th><th>Day</th><th>Status</th><th>In</th><th>Lunch</th><th>Out</th><th>Hours</th><th>Late</th><th>Check-ins on time</th><th>Missed</th><th>Notes</th></tr></thead><tbody>`);
    for (const d of s.days) {
      out.push(`<tr${d.kind === "absent" ? ' class="abs"' : ""}>${td(fmtDate(d.date, "d MMM"))}${td(DOW[isoDow(d.date)])}${td(d.status)}${td(d.clockIn)}${td(d.lunchStart ? `${d.lunchStart}–${d.lunchEnd}` : "")}${td(d.clockOut)}${td(hours(d.minutes))}${td(d.late ? "Yes" : "")}${td(d.ckTotal ? `${d.ckOn}/${d.ckTotal}` : "")}${td(d.ckMissed || "")}<td class="note">${esc(d.notes)}</td></tr>`);
    }
    out.push("</tbody></table>");
  }
  if (r.leave.length) {
    out.push(`<h2>Leave records</h2><table><thead><tr><th>Staff</th><th>Type</th><th>From</th><th>To</th><th>Days</th><th>Reason</th><th>MC</th><th>Status</th><th>Recorded</th></tr></thead><tbody>`);
    for (const l of r.leave) out.push(`<tr>${td(l.name)}${td(l.type + (l.halfDay ? ` (${l.halfDay.toLowerCase()})` : ""))}${td(fmtDate(l.from))}${td(fmtDate(l.to))}${td(l.days)}<td class="note">${esc(l.reason)}</td>${td(l.mc ? "Yes" : "No")}${td(l.cancelled ? "Cancelled" : "Active")}${td(l.recordedAt)}</tr>`);
    out.push("</tbody></table>");
  }
  out.push(`<div class="sig"><div>Prepared by</div><div>Approved by (Managing Director)</div></div></body></html>`);
  return out.join("");
}

/** Opens the report in a print dialog, where "Save as PDF" is one of the printers. */
export function printReport(r: Report) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open(); doc.write(reportHtml(r)); doc.close();
  const title = document.title;
  document.title = reportFileName(r); // suggested PDF file name in most browsers
  let done = false;
  const cleanup = () => { if (done) return; done = true; document.title = title; frame.remove(); };
  frame.contentWindow!.addEventListener("afterprint", () => setTimeout(cleanup, 100));
  setTimeout(() => {
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    setTimeout(cleanup, 120_000); // in case the browser never reports the dialog closing
  }, 250);
}
