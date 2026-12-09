"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { Toaster } from "sonner";
import { I18nProvider } from "@/lib/i18n/provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "./theme-provider";
import { SessionProvider } from "./session-provider";
import { PlatformProvider } from "./platform-provider";
import { SyncProvider } from "./sync-provider";
import { ServiceWorkerRegistrar } from "./sw-registrar";

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <I18nProvider>
        <TooltipProvider delayDuration={250}>
          <SessionProvider>
            <PlatformProvider>
              <SyncProvider>
                {children}
                <AppToaster />
                <ServiceWorkerRegistrar />
              </SyncProvider>
            </PlatformProvider>
          </SessionProvider>
        </TooltipProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}

function AppToaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      position="top-center"
      offset={68}
      closeButton
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      toastOptions={{
        classNames: {
          toast:
            "!rounded-lg !border !border-border !bg-card !text-card-foreground !shadow-raised !font-sans",
          title: "!text-[13px] !font-bold",
          description: "!text-[12px] !text-muted-foreground",
          actionButton: "!bg-brand !text-brand-foreground",
        },
      }}
    />
  );
}
