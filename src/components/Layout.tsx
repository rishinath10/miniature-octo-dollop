import { useState, type ComponentType } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useOnline } from "../lib/hooks";
import { Avatar } from "./ui";
import { supabase } from "../lib/supabase";
import { ROLE_LABEL } from "../lib/types";
import {
  IconBoard, IconCalendar, IconClock, IconLeave, IconFolder, IconList, IconMore, IconPulse, IconReport, IconSettings, IconUser, IconUsers,
} from "./icons";
import { TaskDrawer } from "./TaskDrawer";
import { InstallBanner, InstallButton } from "./InstallBanner";
import { CheckinBanner, CheckinProvider } from "./Checkin";

interface Item { to: string; label: string; icon: ComponentType<{ className?: string }> }

export function useNavItems() {
  const { isAdmin, isSuperAdmin } = useAuth();
  const items: Item[] = [];
  if (isAdmin) items.push({ to: "/dashboard", label: "Live", icon: IconPulse });
  // Only staff clock in; admins and the super admin start on Live status.
  if (!isAdmin) items.push({ to: "/my-day", label: "My Day", icon: IconClock });
  items.push(
    { to: "/board", label: "Board", icon: IconBoard },
    { to: "/calendar", label: "Calendar", icon: IconCalendar },
    { to: "/projects", label: "Projects", icon: IconFolder },
    { to: "/attendance", label: "Attendance", icon: IconList },
    { to: "/leave", label: "Leave", icon: IconLeave },
  );
  if (isAdmin) items.push({ to: "/reports", label: "Reports", icon: IconReport });
  if (isSuperAdmin) {
    items.push({ to: "/staff", label: "Staff", icon: IconUsers }, { to: "/settings", label: "Settings", icon: IconSettings });
  }
  items.push({ to: "/account", label: "Account", icon: IconUser });
  return items;
}

export function Layout() {
  const { profile } = useAuth();
  const items = useNavItems();
  const [moreOpen, setMoreOpen] = useState(false);
  const online = useOnline();
  const loc = useLocation();
  const primary = items.slice(0, 4);
  const overflow = items.slice(4);
  const overflowActive = overflow.some((i) => loc.pathname.startsWith(i.to));

  return (
    <CheckinProvider>
    <div className="min-h-full md:flex">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col bg-navy text-cream md:flex">
        <div className="flex items-center gap-3 px-5 py-6">
          <img src="/icons/logo-256.png" alt="" className="h-11 w-11" />
          <div>
            <div className="text-xl font-bold tracking-wide">DDS Team</div>
            <div className="mt-1 h-0.5 w-10 bg-gold" />
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 px-3">
          {items.map((i) => (
            <NavLink
              key={i.to}
              to={i.to}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  isActive ? "bg-white/10 text-white shadow-[inset_3px_0_0_var(--color-gold)]" : "text-cream/70 hover:bg-white/5 hover:text-cream"
                }`
              }
            >
              <i.icon />
              {i.label}
            </NavLink>
          ))}
        </nav>
        <InstallButton />
        <div className="flex items-center gap-3 border-t border-white/10 px-4 py-4 text-sm">
          <Avatar name={profile?.full_name ?? "?"} size={36} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">{profile?.full_name}</div>
            <div className="text-xs text-cream/60">{profile && ROLE_LABEL[profile.role]}</div>
          </div>
          <button className="rounded-lg px-2 py-1 text-xs font-semibold text-gold hover:bg-white/10" onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      </aside>

      {/* Mobile header */}
      <header className="pt-safe sticky top-0 z-30 bg-navy text-cream md:hidden">
        <div className="flex h-12 items-center justify-between px-4">
          <span className="flex items-center gap-2 font-bold tracking-wide">
            <img src="/icons/logo-256.png" alt="" className="h-7 w-7" />
            DDS Team
          </span>
          <NavLink to="/account" aria-label="Account"><Avatar name={profile?.full_name ?? "?"} size={30} /></NavLink>
        </div>
      </header>

      <main className="mx-auto w-full min-w-0 max-w-6xl flex-1 px-4 pb-28 pt-4 md:px-8 md:pb-10 md:pt-8">
        {!online && (
          <div role="status" className="mb-4 rounded-xl bg-amber-100 px-4 py-2.5 text-sm font-medium text-amber-900 ring-1 ring-amber-300">
            You're offline. What you see may be out of date, and changes won't save until you reconnect.
          </div>
        )}
        <CheckinBanner />
        <InstallBanner />
        <Outlet />
      </main>

      {/* Mobile bottom nav */}
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-cream-200 bg-white md:hidden">
        <div className="grid grid-cols-5">
          {primary.map((i) => (
            <NavLink
              key={i.to}
              to={i.to}
              className={({ isActive }) =>
                `flex flex-col items-center gap-0.5 pb-1.5 pt-2 text-[11px] font-semibold ${isActive ? "text-navy shadow-[inset_0_3px_0_var(--color-gold)]" : "text-navy/50"}`
              }
            >
              <i.icon className="h-6 w-6" />
              {i.label}
            </NavLink>
          ))}
          <button
            className={`flex flex-col items-center gap-0.5 pb-1.5 pt-2 text-[11px] font-semibold ${overflowActive ? "text-navy shadow-[inset_0_3px_0_var(--color-gold)]" : "text-navy/50"}`}
            onClick={() => setMoreOpen(true)}
          >
            <IconMore className="h-6 w-6" />
            More
          </button>
        </div>
      </nav>

      {moreOpen && (
        <div className="fixed inset-0 z-50 bg-navy/40 md:hidden" onClick={() => setMoreOpen(false)}>
          <div className="pb-safe-3 absolute inset-x-0 bottom-0 rounded-t-2xl bg-cream p-3" onClick={(e) => e.stopPropagation()}>
            {overflow.map((i) => (
              <NavLink
                key={i.to}
                to={i.to}
                onClick={() => setMoreOpen(false)}
                className="flex items-center gap-3 rounded-lg px-3 py-3 text-base font-medium hover:bg-white"
              >
                <i.icon />
                {i.label}
              </NavLink>
            ))}
            <button
              className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-base font-medium text-red-700 hover:bg-white"
              onClick={() => supabase.auth.signOut()}
            >
              Sign out
            </button>
          </div>
        </div>
      )}

      <TaskDrawer />
    </div>
    </CheckinProvider>
  );
}
