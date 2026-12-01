import { useState } from "react";
import { errorMessage, supabase } from "../lib/supabase";
import { Field, Modal, useToast } from "./ui";

/** Post a message, remark or link on a task (shown in its activity, visible to admins). */
export function AddUpdateModal({ task, onClose, onSaved }: { task: { id: string; title: string } | null; onClose: () => void; onSaved?: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  if (!task) return null;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    const { error } = await supabase.from("task_activity").insert({ task_id: task.id, type: "note", note: text.trim() });
    setBusy(false);
    if (error) return toast(errorMessage(error), "error");
    toast("Update posted");
    setText("");
    onSaved?.();
    onClose();
  };
  return (
    <Modal open onClose={onClose} title="Add update">
      <form onSubmit={save} className="space-y-3">
        <p className="text-sm font-semibold">{task.title}</p>
        <Field label="Message, remark or link" hint="Links starting with https:// become clickable. Make sure Google Drive files are shared with the MD.">
          <textarea autoFocus className="input min-h-28" value={text} onChange={(e) => setText(e.target.value)}
            placeholder="e.g. Sent the quotation. File: https://drive.google.com/…" />
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={busy || !text.trim()}>{busy ? "Posting…" : "Post update"}</button>
        </div>
      </form>
    </Modal>
  );
}
