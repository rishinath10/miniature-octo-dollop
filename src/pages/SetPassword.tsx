import { useState } from "react";
import { useAuth } from "../lib/auth";
import { errorMessage, supabase } from "../lib/supabase";

/** Shown at first sign-in (or after an admin reset): the person must choose their own password. */
export default function SetPassword() {
  const { profile, refresh } = useAuth();
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (a.length < 8) return setError("Use at least 8 characters.");
    if (a !== b) return setError("The two passwords don't match.");
    setBusy(true);
    setError(null);
    const { error: e1 } = await supabase.auth.updateUser({ password: a });
    if (e1 && !/different from the old/i.test(e1.message)) {
      setBusy(false);
      return setError(errorMessage(e1));
    }
    if (e1) {
      setBusy(false);
      return setError("Choose a new password, not the temporary one you were given.");
    }
    const { error: e2 } = await supabase.rpc("password_changed");
    setBusy(false);
    if (e2) return setError(errorMessage(e2));
    await refresh();
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-navy px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center text-cream">
          <img src="/icons/logo-256.png" alt="DDS" className="mx-auto mb-4 h-20 w-20" />
          <h1 className="text-2xl font-bold">Welcome{profile ? `, ${profile.full_name.split(" ")[0]}` : ""}</h1>
          <p className="mt-2 text-sm text-cream/70">Choose your own password to finish setting up. Only you will know it.</p>
        </div>
        <form onSubmit={submit} className="card space-y-4 p-6">
          <label className="block">
            <span className="label">New password</span>
            <input className="input" type={show ? "text" : "password"} autoComplete="new-password" required minLength={8} autoFocus
              value={a} onChange={(e) => setA(e.target.value)} />
            <span className="mt-1 block text-xs text-navy/50">At least 8 characters.</span>
          </label>
          <label className="block">
            <span className="label">Type it again</span>
            <input className="input" type={show ? "text" : "password"} autoComplete="new-password" required minLength={8}
              value={b} onChange={(e) => setB(e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-sm text-navy/70">
            <input type="checkbox" className="h-5 w-5 accent-gold" checked={show} onChange={(e) => setShow(e.target.checked)} />
            Show passwords
          </label>
          {error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button className="btn-primary w-full text-base" disabled={busy}>{busy ? "Saving…" : "Save and continue"}</button>
          <button type="button" className="w-full text-center text-sm text-navy/50 hover:underline" onClick={() => supabase.auth.signOut()}>
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}
