"use client";

import { AlertTriangle } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { MobileHeader, DesktopHeader } from "./app-header";
import { BottomNav } from "./bottom-nav";
import { SideNav } from "./side-nav";

/**
 * One shell for every breakpoint:
 *   < lg  -> sticky masthead + fixed 5-tab bottom bar
 *   >= lg -> fixed left sidebar; the same components, re-laid-out
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const { error } = useSession();

  return (
    <div className="min-h-dvh bg-background">
      <SideNav />
      <div className="lg:pl-[272px]">
        <MobileHeader />
        <DesktopHeader />
        {error && (
          <div className="mx-3 mt-3 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/8 p-3 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <div className="font-semibold">Local storage is unavailable</div>
              <p className="mt-0.5 text-xs leading-snug">
                Hax could not open IndexedDB in this browser ({error}). Private windows and
                some locked-down browsers block offline storage.
              </p>
            </div>
          </div>
        )}
        <main
          id="main"
          className="mx-auto w-full max-w-6xl px-3 pb-[calc(72px+env(safe-area-inset-bottom))] pt-3 sm:px-4 lg:px-6 lg:pb-12 lg:pt-6"
        >
          {children}
        </main>
      </div>
      <BottomNav />
    </div>
  );
}
