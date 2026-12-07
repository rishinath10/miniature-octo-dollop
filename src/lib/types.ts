export type Role = "super_admin" | "admin" | "staff";
export type WorkMode = "office" | "wfh";
export type Source = "app" | "telegram";
export type ProjectStatus = "active" | "on_hold" | "completed" | "archived";
export type TaskStatus = "todo" | "in_progress" | "waiting_client" | "review" | "done";
export type Priority = "low" | "normal" | "high" | "urgent";
export type Recurrence = "none" | "daily" | "weekly" | "monthly";
export type ActivityType =
  | "created" | "status_changed" | "assigned" | "due_changed" | "note"
  | "subtask_done" | "checklist_done" | "photo";

export interface Profile {
  id: string;
  full_name: string;
  email: string;
  role: Role;
  work_mode: WorkMode;
  is_active: boolean;
  last_activity_at: string | null;
  last_activity_source: Source | null;
  must_change_password: boolean;
  deleted_at: string | null;
  created_at: string;
}

export interface Settings {
  timezone: string;
  work_days: number[];
  start_time: string;
  end_time: string;
  late_grace_min: number;
  lunch_start: string | null;
  lunch_end: string | null;
  pings_enabled: boolean;
  pings_per_day: number;
  ping_reply_min: number;
  ping_backup_after_min: number;
  stale_task_days: number;
  checkins_enabled: boolean;
  checkin_interval_min: number;
  checkin_grace_min: number;
  checkin_note_required: boolean;
}

export type CheckinKind = "still" | "finished" | "switched" | "blocked" | "other" | "final";
export type CheckinStatus = "pending" | "on_time" | "late" | "missed";

export interface Checkin {
  id: string;
  staff_id: string;
  attendance_id: string;
  due_at: string;
  status: CheckinStatus;
  answered_at: string | null;
  kind: CheckinKind | null;
  task_id: string | null;
  next_task_id: string | null;
  note: string | null;
}

export interface CheckinState {
  enabled: boolean;
  interval_min: number;
  grace_min: number;
  note_required: boolean;
  attendance_id: string | null;
  on_lunch: boolean;
  checkin_id: string | null;
  due_at: string | null;
  status: CheckinStatus | null;
  last_answered_at: string | null;
  last_task_id: string | null;
  missed_today: number;
}

export interface Attendance {
  id: string;
  staff_id: string;
  work_date: string;
  clock_in_at: string;
  clock_out_at: string | null;
  lunch_start_at: string | null;
  lunch_end_at: string | null;
  is_late: boolean;
  source_in: Source;
  source_out: Source | null;
  auto_closed: boolean;
  edited_at: string | null;
  edited_by: string | null;
}

export interface AttendanceEdit {
  id: string;
  attendance_id: string;
  edited_by: string | null;
  reason: string;
  created_at: string;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  owner_id: string | null;
  status: ProjectStatus;
  color: string;
  created_at: string;
}

export interface Task {
  id: string;
  project_id: string;
  title: string;
  description: string;
  assignee_id: string | null;
  status: TaskStatus;
  priority: Priority;
  due_date: string | null;
  position: number;
  recurrence: Recurrence;
  recurrence_parent_id: string | null;
  completed_at: string | null;
  last_update_at: string;
  created_by: string | null;
  created_at: string;
}

export interface Subtask {
  id: string;
  task_id: string;
  title: string;
  is_done: boolean;
  position: number;
  assignee_id: string | null;
}

export interface ChecklistItem {
  id: string;
  task_id: string;
  text: string;
  is_done: boolean;
  position: number;
}

export interface Activity {
  id: string;
  task_id: string;
  actor_id: string | null;
  type: ActivityType;
  from_value: string | null;
  to_value: string | null;
  note: string | null;
  source: Source;
  created_at: string;
}

export interface Person {
  id: string;
  full_name: string;
  role: Role;
  is_active: boolean;
  deleted: boolean;
}

export type LiveState = "online" | "idle" | "on_break" | "on_leave" | "offline";

export interface LiveStatus {
  staff_id: string;
  full_name: string;
  email: string;
  work_mode: WorkMode;
  status: LiveState;
  attendance_id: string | null;
  clock_in_at: string | null;
  clock_out_at: string | null;
  lunch_start_at: string | null;
  lunch_end_at: string | null;
  is_late: boolean;
  last_activity_at: string | null;
  last_activity_source: Source | null;
  current_task_id: string | null;
  current_task_title: string | null;
  current_project_name: string | null;
  tasks_done_today: number;
  tasks_open: number;
  tasks_overdue: number;
  forgot_clock_out: boolean;
  next_checkin_at: string | null;
  checkin_overdue: boolean;
  checkins_answered: number;
  checkins_on_time: number;
  checkins_missed: number;
  quiet_hours: number;
  on_leave: LeaveType | null;
  leave_half_day: "am" | "pm" | null;
}

export const STATUSES: { key: TaskStatus; label: string }[] = [
  { key: "todo", label: "To do" },
  { key: "in_progress", label: "In progress" },
  { key: "waiting_client", label: "Waiting on client" },
  { key: "review", label: "Review" },
  { key: "done", label: "Done" },
];
export const statusLabel = (s: string) => STATUSES.find((x) => x.key === s)?.label ?? s;

export const PRIORITIES: { key: Priority; label: string }[] = [
  { key: "low", label: "Low" },
  { key: "normal", label: "Normal" },
  { key: "high", label: "High" },
  { key: "urgent", label: "Urgent" },
];

export const RECURRENCES: { key: Recurrence; label: string }[] = [
  { key: "none", label: "Does not repeat" },
  { key: "daily", label: "Daily (work days)" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
];

export const PROJECT_STATUSES: { key: ProjectStatus; label: string }[] = [
  { key: "active", label: "Active" },
  { key: "on_hold", label: "On hold" },
  { key: "completed", label: "Completed" },
  { key: "archived", label: "Archived" },
];

export const ROLE_LABEL: Record<Role, string> = {
  super_admin: "Super admin",
  admin: "Admin",
  staff: "Staff",
};

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  color: string;
  created_at: string;
}

export interface TemplateTask {
  id: string;
  template_id: string;
  title: string;
  description: string;
  priority: Priority;
  due_offset_days: number | null;
  recurrence: Recurrence;
  checklist: string[];
  position: number;
}

export type LeaveType = "annual" | "sick" | "emergency" | "hospitalisation" | "compassionate" | "maternity" | "paternity" | "unpaid" | "other";
export type HalfDay = "none" | "am" | "pm";

export interface LeaveRecord {
  id: string;
  staff_id: string;
  type: LeaveType;
  start_date: string;
  end_date: string;
  half_day: HalfDay;
  reason: string;
  attachment_path: string | null;
  attachment_name: string | null;
  status: "active" | "cancelled";
  created_by: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  created_at: string;
}

export const LEAVE_TYPES: { key: LeaveType; label: string }[] = [
  { key: "annual", label: "Annual leave" },
  { key: "sick", label: "Sick leave (MC)" },
  { key: "emergency", label: "Emergency leave" },
  { key: "hospitalisation", label: "Hospitalisation" },
  { key: "compassionate", label: "Compassionate leave" },
  { key: "maternity", label: "Maternity leave" },
  { key: "paternity", label: "Paternity leave" },
  { key: "unpaid", label: "Unpaid leave" },
  { key: "other", label: "Other" },
];
export const leaveLabel = (t: string | null | undefined) => LEAVE_TYPES.find((x) => x.key === t)?.label ?? "Leave";
