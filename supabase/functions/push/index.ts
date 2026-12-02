// Web Push reminders for hourly check-ins.
//   GET                          → { publicKey } so the app can subscribe a device
//   POST { action: "send_due" }  → service role only (database scheduler): send due reminders
//   POST { action: "test" }      → signed-in user: send a test notification to their own devices
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@example.com";
// Never crash at start-up over a bad key: report it instead (see GET).
let setupError: string | null = null;
if (!PUBLIC || !PRIVATE) setupError = "VAPID keys are not set";
else {
  try {
    webpush.setVapidDetails(SUBJECT, PUBLIC.trim(), PRIVATE.trim());
  } catch (e) {
    setupError = (e as Error).message;
  }
}
const configured = !setupError;

interface Sub { endpoint: string; p256dh: string; auth: string }

async function send(sub: Sub, payload: Record<string, unknown>) {
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload),
      { TTL: 600, urgency: "high" },
    );
    return "ok" as const;
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    // 404/410: the device unsubscribed or the browser data was cleared.
    return code === 404 || code === 410 ? ("gone" as const) : ("error" as const);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method === "GET") {
    return json({
      publicKey: configured ? PUBLIC.trim() : null,
      // Diagnostics only (no secret values): lengths help spot truncated or quoted keys.
      setupError,
      publicKeyLength: PUBLIC.length,
      privateKeyLength: PRIVATE.length,
      subjectOk: /^(mailto:|https:)/.test(SUBJECT),
    });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!configured) return json({ error: "Reminders are not set up on the server yet" }, 503);

  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const body = await req.json().catch(() => ({}));

  if (body.action === "send_due") {
    if (token !== serviceKey) return json({ error: "Forbidden" }, 403);
    const { data, error } = await admin.rpc("due_checkin_reminders");
    if (error) return json({ error: error.message }, 500);
    const rows = (data ?? []) as (Sub & { checkin_id: string; due_at: string })[];
    const notified = new Set<string>();
    const gone: string[] = [];
    for (const r of rows) {
      const res = await send(r, {
        title: "Hourly check-in",
        body: "What are you working on? Tap to update your task.",
        tag: "dds-checkin",
        url: "/my-day?checkin=1",
      });
      if (res === "ok") notified.add(r.checkin_id);
      if (res === "gone") gone.push(r.endpoint);
      if (res !== "error") notified.add(r.checkin_id); // don't retry a dead device every minute
    }
    if (notified.size) await admin.from("checkins").update({ notified_at: new Date().toISOString() }).in("id", [...notified]);
    if (gone.length) await admin.from("push_subscriptions").delete().in("endpoint", gone);
    return json({ sent: notified.size, removed: gone.length });
  }

  if (body.action === "test") {
    const { data: u } = await admin.auth.getUser(token);
    if (!u?.user) return json({ error: "Not signed in" }, 401);
    const { data: subs } = await admin.from("push_subscriptions").select("endpoint, p256dh, auth").eq("user_id", u.user.id);
    let ok = 0;
    for (const s of (subs ?? []) as Sub[]) {
      const res = await send(s, { title: "Reminders are on", body: "You'll get a notification when your hourly check-in is due.", tag: "dds-test", url: "/my-day" });
      if (res === "ok") ok++;
      if (res === "gone") await admin.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
    }
    return json({ sent: ok });
  }

  return json({ error: "Unknown action" }, 400);
});
