import { supabase } from "./supabase";
import { fmtDate } from "./time";
import type { LeaveRecord } from "./types";

export const MC_BUCKET = "medical-certificates";

/** "3 Dec" / "3 – 5 Dec" / "28 Nov – 2 Dec 2026" with day count. */
export function leaveDates(l: Pick<LeaveRecord, "start_date" | "end_date" | "half_day">) {
  const days = Math.round((Date.parse(l.end_date) - Date.parse(l.start_date)) / 86400000) + 1;
  const range = l.start_date === l.end_date
    ? fmtDate(l.start_date, "EEE d MMM yyyy")
    : `${fmtDate(l.start_date, "d MMM")} – ${fmtDate(l.end_date, "d MMM yyyy")}`;
  const len = l.half_day === "am" ? "morning (half day)" : l.half_day === "pm" ? "afternoon (half day)" : days === 1 ? "1 day" : `${days} days`;
  return { range, len, days: l.half_day === "none" ? days : 0.5 };
}

/** Shrinks big phone photos before upload (keeps PDFs and HEIC as they are). */
async function shrink(file: File): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1_500_000) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
    return out && out.size < file.size ? out : file;
  } catch {
    return file;
  }
}

/** Uploads an MC into the staff member's private folder. Returns its storage path. */
export async function uploadMc(staffId: string, file: File): Promise<string> {
  if (file.size > 10 * 1024 * 1024) throw new Error("The file is larger than 10 MB. Take a photo instead, or compress the PDF.");
  if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(file.type) && !/\.(heic|heif)$/i.test(file.name)) {
    throw new Error("Upload a photo (JPG, PNG, HEIC) or a PDF.");
  }
  const body = await shrink(file);
  const ext = body !== file ? "jpg" : (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5);
  const path = `${staffId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(MC_BUCKET).upload(path, body, {
    contentType: body !== file ? "image/jpeg" : file.type || "application/octet-stream",
    upsert: false,
  });
  if (error) throw error;
  return path;
}

/** Opens a private MC in a new tab (short-lived link). */
export async function openMc(path: string) {
  const win = window.open("", "_blank");
  const { data, error } = await supabase.storage.from(MC_BUCKET).createSignedUrl(path, 300);
  if (error || !data) {
    win?.close();
    throw error ?? new Error("Couldn't open the file");
  }
  if (win) win.location.href = data.signedUrl;
  else window.location.href = data.signedUrl;
}
