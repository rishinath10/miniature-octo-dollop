import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { errorMessage, supabase } from "../lib/supabase";
import { fmtDate, todayLocal } from "../lib/time";
import type { ProjectTemplate, TemplateTask } from "../lib/types";
import { Field, Modal, useToast } from "./ui";

type Tpl = ProjectTemplate & { template_tasks: Pick<TemplateTask, "id" | "due_offset_days">[] };

/** Admin: create a project from a template. */
export function TemplatePicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { people } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [tpls, setTpls] = useState<Tpl[] | null>(null);
  const [sel, setSel] = useState<Tpl | null>(null);
  const [f, setF] = useState({ name: "", assignee: "", start: todayLocal() });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSel(null);
    supabase.from("project_templates").select("*, template_tasks(id, due_offset_days)").order("name")
      .then(({ data }) => setTpls((data as Tpl[]) ?? []));
  }, [open]);

  const choose = (t: Tpl) => {
    setSel(t);
    const monthly = /month/i.test(t.name);
    const start = monthly ? todayLocal().slice(0, 8) + "01" : todayLocal();
    const suffix = monthly ? fmtDate(start, "MMMM yyyy") : /renewal|compliance/i.test(t.name) ? fmtDate(start, "yyyy") : "";
    setF({ name: suffix ? `${t.name} – ${suffix}` : t.name, assignee: people.find((p) => p.role === "staff" && p.is_active)?.id ?? "", start });
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sel) return;
    setBusy(true);
    const { data, error } = await supabase.rpc("create_project_from_template", {
      p_template: sel.id, p_name: f.name, p_assignee: f.assignee || null, p_start: f.start || null,
    });
    setBusy(false);
    if (error) return toast(errorMessage(error), "error");
    toast(`Project created with ${sel.template_tasks.length} tasks`);
    onClose();
    nav(`/projects/${data}`);
  };

  const last = sel ? Math.max(0, ...sel.template_tasks.map((t) => t.due_offset_days ?? 0)) : 0;

  return (
    <Modal open={open} onClose={onClose} title={sel ? `New project: ${sel.name}` : "New project from template"} wide>
      {!tpls ? <p className="text-sm text-navy/60">Loading…</p> : !sel ? (
        tpls.length === 0 ? (
          <p className="text-sm text-navy/70">No templates yet. <Link className="font-semibold text-gold-600 underline" to="/templates" onClick={onClose}>Create one</Link>.</p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {tpls.map((t) => (
                <button key={t.id} onClick={() => choose(t)} className="card flex flex-col gap-1 p-4 text-left transition hover:ring-gold/60">
                  <span className="flex items-center gap-2 font-bold"><span className="h-3 w-3 rounded-full" style={{ background: t.color }} />{t.name}</span>
                  <span className="line-clamp-3 text-sm text-navy/60">{t.description}</span>
                  <span className="mt-1 text-xs font-semibold text-gold-600">{t.template_tasks.length} tasks</span>
                </button>
              ))}
            </div>
            <Link to="/templates" onClick={onClose} className="inline-block text-sm font-semibold text-navy/60 hover:underline">Edit templates →</Link>
          </div>
        )
      ) : (
        <form onSubmit={create} className="space-y-3">
          <p className="text-sm text-navy/70">{sel.description}</p>
          <Field label="Project name"><input className="input" required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Assign all tasks to" hint="You can reassign single tasks later.">
              <select className="input" value={f.assignee} onChange={(e) => setF({ ...f, assignee: e.target.value })}>
                <option value="">Leave unassigned</option>
                {people.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
              </select>
            </Field>
            <Field label="Start date" hint={`Due dates are counted from here (last one: ${f.start ? fmtDate(addDays(f.start, last), "d MMM yyyy") : "—"}).`}>
              <input type="date" className="input" required value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
            </Field>
          </div>
          <div className="flex justify-between gap-2 pt-1">
            <button type="button" className="btn-ghost" onClick={() => setSel(null)}>← Back</button>
            <button className="btn-primary" disabled={busy}>{busy ? "Creating…" : `Create project (${sel.template_tasks.length} tasks)`}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function addDays(ymd: string, n: number) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
