"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { usePlatform } from "@/components/providers/platform-provider";
import { isEmergencyTill } from "@/lib/platform/state";
import { MaintenanceScreen } from "@/components/platform/maintenance-screen";
import { SubscriptionLockScreen, SubscriptionLockBanner } from "@/components/platform/subscription-lock";
import {
  AnnouncementBanner,
  EmergencyBanner,
  GraceBanner,
  UpdateBanner,
} from "@/components/platform/platform-banners";
import { useI18n } from "@/lib/i18n/provider";
import { MobileHeader, DesktopHeader } from "./app-header";
import { BottomNav } from "./bottom-nav";
import { SideNav } from "./side-nav";

/**
 * One shell for every breakpoint:
 *   < lg  -> sticky masthead + fixed 5-tab bottom bar
 *   >= lg -> fixed left sidebar; the same components, re-laid-out
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const { error, ready, hasBusiness } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const { access } = usePlatform();

  /**
   * The emergency till is a *session* fact, so it is read after mount (reading
   * sessionStorage during render would hydrate a different tree on the server).
   */
  const [emergency, setEmergency] = React.useState(false);
  React.useEffect(() => {
    setEmergency(pathname === "/sell" && isEmergencyTill());
  }, [pathname, access.state]);

  // No tenant on this device: the shell has nothing to show, so the wizard is
  // the only sensible destination. (A shop that is mid-onboarding never sees
  // an empty dashboard that looks broken.)
  React.useEffect(() => {
    if (ready && !hasBusiness) router.replace("/onboarding");
  }, [ready, hasBusiness, router]);

  if (ready && !hasBusiness) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background">
        <span className="size-6 animate-spin rounded-full border-2 border-muted border-t-foreground" />
      </div>
    );
  }

  // A maintenance window closes the platform, not the shop's books: nothing is
  // rendered but the explanation and the one door left open (the cash-only till).
  if (access.state === "maintenance" && !emergency) {
    return <MaintenanceScreen />;
  }

  return (
    <div className="min-h-dvh bg-background">
      <SideNav />
      <div className="lg:pl-[272px]">
        <MobileHeader />
        <DesktopHeader />
        <AnnouncementBanner />
        <UpdateBanner />
        <EmergencyBanner />
        <GraceBanner />
        {access.state === "locked" ? <SubscriptionLockBanner /> : null}
        {error && (
          <div className="mx-3 mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/8 p-3 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <div className="font-semibold">{t("shell.noStorage")}</div>
              <p className="mt-0.5 text-xs leading-snug">
                {t("shell.noStorageBody", { error: String(error) })}
              </p>
            </div>
          </div>
        )}
        <main
          id="main"
          className="mx-auto w-full max-w-6xl px-3 pb-[calc(72px+env(safe-area-inset-bottom))] pt-3 sm:px-4 lg:px-6 lg:pb-12 lg:pt-6"
        >
          {access.state === "locked" && pathname === "/sell" ? (
            <SubscriptionLockScreen />
          ) : (
            children
          )}
        </main>
      </div>
      <BottomNav />
    </div>
  );
}
