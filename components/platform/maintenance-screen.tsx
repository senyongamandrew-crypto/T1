"use client";

/**
 * The maintenance screen.
 *
 * Shown instead of the whole app when `platform_config.maintenance_mode` is on.
 * Design rules, learned from a counter full of customers:
 *
 *   · Say what happened and when it ends. "Something went wrong" is not a status.
 *   · Say what is safe. The shop's fear is that a migration ate today's sales.
 *   · Leave one door open: an all-cash sale on the emergency till, queued on the
 *     phone, because the customer in front of the counter cannot wait.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Clock, LifeBuoy, RefreshCw, ShieldCheck, Wrench } from "lucide-react";
import { BrandMark } from "@/components/shell/brand-mark";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { usePlatform } from "@/components/providers/platform-provider";
import { enterEmergencyTill } from "@/lib/platform/state";

export function MaintenanceScreen() {
  const { t } = useI18n();
  const fmt = useFormat();
  const router = useRouter();
  const { access, refresh } = usePlatform();
  const [retrying, setRetrying] = React.useState(false);

  const resumesAt = access.maintenance.resumesAt;

  const retry = async () => {
    setRetrying(true);
    try {
      await refresh();
    } finally {
      setRetrying(false);
    }
  };

  const emergency = () => {
    enterEmergencyTill();
    router.push("/sell");
  };

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-md space-y-4">
        <div className="flex items-center gap-2.5">
          <BrandMark size={34} />
          <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {t("platform.maintenanceKicker")}
          </div>
        </div>

        <div className="hax-card overflow-hidden">
          <div className="border-b bg-warning/[0.06] px-4 py-3.5">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning">
                <Wrench className="size-4" />
              </span>
              <div className="min-w-0">
                <h1 className="font-display text-[17px] font-bold leading-tight">
                  {t("platform.maintenanceTitle")}
                </h1>
                <p className="mt-1 text-[12.5px] leading-snug text-muted-foreground">
                  {access.maintenance.message?.trim() || t("platform.maintenanceBody")}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3 p-4">
            <div className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2.5">
              <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p className="text-[12px] leading-snug">
                {resumesAt
                  ? t("platform.maintenanceResumes", { when: fmt.dateTime(resumesAt) })
                  : t("platform.maintenanceUnknown")}
              </p>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-success/25 bg-success/[0.06] px-3 py-2.5">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" />
              <p className="text-[12px] leading-snug">{t("platform.maintenanceSafe")}</p>
            </div>

            <div className="space-y-2 pt-1">
              <Button variant="brand" className="w-full" onClick={emergency}>
                {t("platform.emergencySale")}
                <ArrowRight />
              </Button>
              <p className="text-center text-[11px] leading-snug text-muted-foreground">
                {t("platform.emergencyHint")}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                className="flex-1"
                onClick={retry}
                disabled={retrying}
              >
                <RefreshCw className={retrying ? "animate-spin" : undefined} />
                {t("platform.retry")}
              </Button>
              {access.supportPhone ? (
                <Button variant="ghost" asChild>
                  <a href={`tel:${access.supportPhone.replace(/[^\d+]/g, "")}`}>
                    <LifeBuoy />
                    {t("platform.support")}
                  </a>
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        <p className="text-center text-[10.5px] leading-relaxed text-muted-foreground">
          {t("platform.maintenanceFoot")}
        </p>
      </div>
    </div>
  );
}
