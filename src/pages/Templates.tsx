import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { errorMessage, supabase } from "../lib/supabase";
import { PRIORITIES, RECURRENCES, type Priority, type ProjectTemplate, type Recurrence, type TemplateTask } from "../lib/types";
import { IconPlus, IconRepeat } from "../components/icons";
import { Empty, Field, Modal, PageHeader, Spinner, useConfirm, useToast } from "../components/ui";
import { TemplatePicker } from "../components/TemplatePicker";

const COLORS = ["#C8973F", "#0E2240", "#2563EB", "#059669", "#DC2626", "#7C3AED", "#DB2777", "#EA580C", "#0891B2", "#64748B"];
type Tpl = ProjectTemplate & { template_tasks: TemplateTask[] };

export default function Templates() {
  const [tpls, setTpls] = useState<Tpl[] | null>(null);
  const [editing, setEditing] = useState<Tpl | "new" | null>(null);
  const [picking, setPicking] = useState(false);
  const load = useCallback(async () => {
    const { data } = await supabase.from("project_templates").select("*, template_tasks(*)").order("name");
    setTpls(((data as Tpl[]) ?? []).map((t) => ({ ...t, template_tasks: [...t.template_tasks].sort((a, b) => a.position - b.position) })));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!tpls) return <Spinner />;
  return (
    <div>
      <Link to="/projects" className="mb-2 inline-block text-sm text-navy/60 hover:underline">← Projects</Link>
      <PageHeader title="Project templates" subtitle="Ready-made task lists for work that repeats. Create a project from one in a few clicks."
        actions={<>
          <button className="btn-ghost ring-1 ring-cream-200" onClick={() => setEditing("new")}><IconPlus className="h-4 w-4" />New template</button>
          <button className="btn-primary" onClick={() => setPicking(true)}>Use a template</button>
        </>} />
      {tpls.length === 0 ? <Empty>No templates yet.</Empty> : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {tpls.map((t) => (
            <article key={t.id} className="card p-4">
              <div className="mb-1 flex items-center gap-2">
                <span className="h-3 w-3 rounded-full" style={{ background: t.color }} />
                <h2 className="flex-1 font-bold">{t.name}</h2>
                <button className="btn-ghost min-h-9 px-3 py-1 text-gold-600" onClick={() => setEditing(t)}>Edit</button>
              </div>
              <p className="mb-3 text-sm text-navy/60">{t.description}</p>
              <ol className="space-y-1 text-sm">
                {t.template_tasks.map((x) => (
                  <li key={x.id} className="flex items-baseline gap-2">
                    <span className="w-14 shrink-0 text-right text-xs tabular-nums text-navy/40">{x.due_offset_days === null ? "—" : `day ${x.due_offset_days}`}</span>
                    <span className="flex-1">{x.title}{x.recurrence !== "none" && <IconRepeat className="ml-1 inline h-3 w-3 text-gold-600" />}</span>
                    {x.checklist.length > 0 && <span className="text-xs text-navy/40">{x.checklist.length} ✓</span>}
                  </li>
                ))}
              </ol>
            </article>
          ))}
        </div>
      )}
      <TemplateEditor target={editing} onClose={() => setEditing(null)} onSaved={load} />
      <TemplatePicker open={picking} onClose={() => setPicking(false)} />
    </div>
  );
}

interface Row { id?: string; title: string; description: string; priority: Priority; offset: string; recurrence: Recurrence; checklist: string }

function TemplateEditor({ target, onClose, onSaved }: { target: Tpl | "new" | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [f, setF] = useState({ name: "", description: "", color: COLORS[0] });
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setErr(null);
    if (target === "new") {
      setF({ name: "", description: "", color: COLORS[0] });
      setRows([{ title: "", description: "", priority: "normal", offset: "0", recurrence: "none", checklist: "" }]);
    } else if (target) {
      setF({ name: target.name, description: target.description, color: target.color });
      setRows(target.template_tasks.map((t) => ({
        id: t.id, title: t.title, description: t.description, priority: t.priority,
        offset: t.due_offset_days === null ? "" : String(t.due_offset_days), recurrence: t.recurrence, checklist: t.checklist.join("\n"),
      })));
    }
  }, [target]);
  if (!target) return null;

  const setRow = (i: number, patch: Partial<Row>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => setRows((r) => {
    const j = i + d;
    if (j < 0 || j >= r.length) return r;
    const c = [...r];
    [c[i], c[j]] = [c[j], c[i]];
    return c;
  });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const clean = rows.filter((r) => r.title.trim());
    if (!clean.length) return setErr("Add at least one task.");
    const bad = clean.find((r) => r.recurrence !== "none" && r.offset === "");
    if (bad) return setErr(`"${bad.title}" repeats, so it needs a due day.`);
    setBusy(true);
    try {
      let id = target === "new" ? null : target.id;
      if (id) {
        const { error } = await supabase.from("project_templates").update({ ...f, name: f.name.trim() }).eq("id", id);
        if (error) throw error;
      } else {
        const { data, error } = await supabase.from("project_templates").insert({ ...f, name: f.name.trim() }).select("id").single();
        if (error) throw error;
        id = data.id;
      }
      const keep = clean.filter((r) => r.id).map((r) => r.id!);
      if (target !== "new") {
        const removed = target.template_tasks.filter((t) => !keep.includes(t.id)).map((t) => t.id);
        if (removed.length) {
          const { error } = await supabase.from("template_tasks").delete().in("id", removed);
          if (error) throw error;
        }
      }
      const payload = clean.map((r, i) => ({
        ...(r.id ? { id: r.id } : {}),
        template_id: id, title: r.title.trim(), description: r.description.trim(), priority: r.priority,
        due_offset_days: r.offset === "" ? null : Math.max(0, Math.min(730, Number(r.offset))),
        recurrence: r.recurrence, checklist: r.checklist.split("\n").map((s) => s.trim()).filter(Boolean), position: i + 1,
      }));
      const existing = payload.filter((p) => "id" in p);
      const added = payload.filter((p) => !("id" in p));
      if (existing.length) {
        const { error } = await supabase.from("template_tasks").upsert(existing);
        if (error) throw error;
      }
      if (added.length) {
        const { error } = await supabase.from("template_tasks").insert(added);
        if (error) throw error;
      }
      toast("Template saved");
      onSaved();
      onClose();
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (target === "new") return;
    if (!(await confirm({ title: `Delete "${target.name}"?`, body: "Projects already created from it are not affected.", confirmLabel: "Delete template", danger: true }))) return;
    const { error } = await supabase.from("project_templates").delete().eq("id", target.id);
    if (error) return toast(errorMessage(error), "error");
    toast("Template deleted");
    onSaved();
    onClose();
  };

  return (
    <Modal open wide onClose={onClose} title={target === "new" ? "New template" : "Edit template"}>
      <form onSubmit={save} className="space-y-4">
        <Field label="Name"><input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Description"><textarea className="input min-h-16" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div>
          <span className="label">Colour</span>
          <div className="flex flex-wrap gap-2">
            {COLORS.map((c) => (
              <button type="button" key={c} onClick={() => setF({ ...f, color: c })} aria-label={c}
                className={`h-8 w-8 rounded-full ${f.color === c ? "ring-2 ring-navy ring-offset-2" : ""}`} style={{ background: c }} />
            ))}
          </div>
        </div>

        <div>
          <span className="label">Tasks ({rows.length}) · "Due day" = days after the project's start date</span>
          <ol className="space-y-3">
            {rows.map((r, i) => (
              <li key={r.id ?? `new-${i}`} className="rounded-xl bg-white p-3 ring-1 ring-black/5">
                <div className="flex items-start gap-2">
                  <span className="mt-2.5 w-5 text-right text-xs font-bold text-navy/40">{i + 1}</span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <input className="input font-semibold" placeholder="Task title" value={r.title} onChange={(e) => setRow(i, { title: e.target.value })} />
                    <div className="grid grid-cols-3 gap-2">
                      <label><span className="label">Due day</span>
                        <input type="number" min={0} max={730} className="input" placeholder="none" value={r.offset} onChange={(e) => setRow(i, { offset: e.target.value })} /></label>
                      <label><span className="label">Priority</span>
                        <select className="input" value={r.priority} onChange={(e) => setRow(i, { priority: e.target.value as Priority })}>
                          {PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                        </select></label>
                      <label><span className="label">Repeat</span>
                        <select className="input" value={r.recurrence} onChange={(e) => setRow(i, { recurrence: e.target.value as Recurrence })}>
                          {RECURRENCES.map((x) => <option key={x.key} value={x.key}>{x.key === "none" ? "No" : x.label}</option>)}
                        </select></label>
                    </div>
                    <details className="text-sm" open={!!r.description || !!r.checklist}>
                      <summary className="cursor-pointer text-navy/60">Description and checklist</summary>
                      <div className="mt-2 space-y-2">
                        <textarea className="input min-h-14" placeholder="Description (optional)" value={r.description} onChange={(e) => setRow(i, { description: e.target.value })} />
                        <textarea className="input min-h-20" placeholder={"Checklist, one item per line"} value={r.checklist} onChange={(e) => setRow(i, { checklist: e.target.value })} />
                      </div>
                    </details>
                  </div>
                  <div className="flex flex-col">
                    <button type="button" className="rounded p-1.5 text-navy/40 hover:bg-cream hover:text-navy" onClick={() => move(i, -1)} aria-label="Move up">▲</button>
                    <button type="button" className="rounded p-1.5 text-navy/40 hover:bg-cream hover:text-navy" onClick={() => move(i, 1)} aria-label="Move down">▼</button>
                    <button type="button" className="rounded p-1.5 text-navy/40 hover:bg-red-50 hover:text-red-600" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} aria-label="Remove task">✕</button>
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <button type="button" className="btn-ghost mt-2 text-gold-600" onClick={() => setRows((r) => [...r, { title: "", description: "", priority: "normal", offset: r.length ? String(Number(r[r.length - 1].offset || 0) + 1) : "0", recurrence: "none", checklist: "" }])}>
            <IconPlus className="h-4 w-4" />Add task
          </button>
        </div>

        {err && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        <div className="flex items-center justify-between gap-2">
          {target !== "new" ? <button type="button" className="text-sm font-semibold text-red-600 hover:underline" onClick={remove}>Delete template</button> : <span />}
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save template"}</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
