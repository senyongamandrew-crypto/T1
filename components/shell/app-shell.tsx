"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { usePlatform } from "@/components/providers/platform-provider";
import { SubscriptionLockScreen, SubscriptionLockBanner } from "@/components/platform/subscription-lock";
import {
  AnnouncementBanner,
  GraceBanner,
  MaintenanceBanner,
  UpdateBanner,
} from "@/components/platform/platform-banners";
import { InstallPrompt } from "@/components/pwa/install-prompt";
import { FreshWorkspaceBanner } from "@/components/shell/fresh-workspace-banner";
import { useI18n } from "@/lib/i18n/provider";
import { launchChoiceMade, needsBusinessChoice } from "@/lib/workspace/launch";
import { MobileHeader, DesktopHeader } from "./app-header";
import { BottomNav } from "./bottom-nav";
import { SideNav } from "./side-nav";

/**
 * One shell for every breakpoint:
 *   < lg  -> sticky masthead + fixed 5-tab bottom bar
 *   >= lg -> fixed left sidebar; the same components, re-laid-out
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const { error, ready, hasBusiness, businesses, business } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const { access } = usePlatform();

  // Three-way launch, decided here so every entry point agrees:
  //   · no tenant      → the wizard (a shop mid-onboarding never sees an empty
  //                      dashboard that looks broken);
  //   · one tenant     → straight in, no extra tap for a single-shop owner;
  //   · two or more    → the chooser, once per tab (`launchChoiceMade`), so a
  //                      reload or a route change never bounces a person out of
  //                      Settings to answer the same question again.
  React.useEffect(() => {
    if (!ready) return;
    if (!hasBusiness) {
      router.replace("/onboarding");
      return;
    }
    if (needsBusinessChoice({ ready, businessCount: businesses.length, chosen: launchChoiceMade() })) {
      router.replace("/choose");
    }
  }, [ready, hasBusiness, businesses.length, router]);

  if (ready && !hasBusiness) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background">
        <span className="size-6 animate-spin rounded-full border-2 border-muted border-t-foreground" />
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-background">
      <SideNav />
      <div className="lg:pl-[272px]">
        <MobileHeader />
        <DesktopHeader />
        {/* The sandbox stripe, above everything: which books this tab is on. */}
        <FreshWorkspaceBanner />
        <AnnouncementBanner />
        <InstallPrompt />
        <MaintenanceBanner />
        <UpdateBanner />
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
            /* Keyed on the tenant: switching business remounts the screen, so an
               open tab, a stock filter or a half-typed sale from the old shop
               cannot survive into the new one. */
            <React.Fragment key={business?.id ?? "none"}>{children}</React.Fragment>
          )}
        </main>
      </div>
      <BottomNav />
    </div>
  );
}
