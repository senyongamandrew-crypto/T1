"use client";

/**
 * Thin strips above the content. Each one has exactly one job:
 *
 *   · AnnouncementBanner — the platform owner's message to every shop.
 *   · GraceBanner        — payment is late, the till still opens, for N days.
 *   · UpdateBanner       — this build is older than the platform supports.
 *   · EmergencyBanner    — the emergency till is open (maintenance window).
 *
 * They stack in that order and never take more than two lines. A banner nobody
 * can dismiss is a banner nobody reads.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Info, Lock, RefreshCw, TimerReset, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { usePlatform } from "@/components/providers/platform-provider";
import { dismissAnnouncement, isAnnouncementDismissed } from "@/lib/db/platform";
import { leaveEmergencyTill } from "@/lib/platform/state";

export function AnnouncementBanner() {
  const { t } = useI18n();
  const { access, config } = usePlatform();
  const [hidden, setHidden] = React.useState(false);

  const text = access.announcement?.trim();

  React.useEffect(() => {
    let cancelled = false;
    if (!text) return;
    isAnnouncementDismissed(text).then((seen) => {
      if (!cancelled) setHidden(seen);
    });
    return () => {
      cancelled = true;
    };
  }, [text]);

  if (!text || hidden) return null;

  const close = async () => {
    setHidden(true);
    await dismissAnnouncement(text);
  };

  return (
    <div className="border-b border-info/25 bg-info/[0.07] px-3 py-2 sm:px-4 lg:px-6">
      <div className="mx-auto flex max-w-6xl items-start gap-2">
        <Info className="mt-0.5 size-3.5 shrink-0 text-info" />
        <p className="min-w-0 flex-1 text-[11.5px] leading-snug">{text}</p>
        <button
          type="button"
          onClick={close}
          aria-label={t("platform.dismiss")}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
      {config?.updated_at ? <span className="sr-only">{config.updated_at}</span> : null}
    </div>
  );
}

export function GraceBanner() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { access } = usePlatform();

  if (access.state !== "grace") return null;
  const days = access.subscription.graceDaysLeft ?? 0;

  return (
    <div className="border-b border-warning/30 bg-warning/[0.08] px-3 py-2 sm:px-4 lg:px-6">
      <div className="mx-auto flex max-w-6xl items-center gap-2">
        <TimerReset className="size-3.5 shrink-0 text-warning" />
        <p className="min-w-0 flex-1 text-[11.5px] leading-snug">
          <span className="font-bold">{t("platform.graceTitle")}</span>{" "}
          <span className="text-muted-foreground">
            {t("platform.graceBody", { count: days })}
            {access.subscription.periodEndsAt
              ? ` · ${t("platform.periodEnds", { date: fmt.date(access.subscription.periodEndsAt) })}`
              : ""}
          </span>
        </p>
      </div>
    </div>
  );
}

export function UpdateBanner() {
  const { t } = useI18n();
  const { access } = usePlatform();
  if (!access.needsUpdate) return null;

  return (
    <div className="border-b border-destructive/25 bg-destructive/[0.06] px-3 py-2 sm:px-4 lg:px-6">
      <div className="mx-auto flex max-w-6xl items-start gap-2">
        <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-destructive" />
        <p className="text-[11.5px] leading-snug">
          <span className="font-bold">{t("platform.updateTitle")}</span>{" "}
          <span className="text-muted-foreground">
            {t("platform.updateBody", { version: access.minSupportedVersion })}
          </span>
        </p>
      </div>
    </div>
  );
}

/** Shown on the emergency till so nobody mistakes it for a normal trading day. */
export function EmergencyBanner() {
  const { t } = useI18n();
  const router = useRouter();
  const { access } = usePlatform();
  const [leaving, setLeaving] = React.useState(false);

  if (access.state !== "maintenance") return null;

  const leave = () => {
    setLeaving(true);
    leaveEmergencyTill();
    router.push("/home");
  };

  return (
    <div className="border-b border-warning/30 bg-warning/[0.1] px-3 py-2 sm:px-4 lg:px-6">
      <div className="mx-auto flex max-w-6xl items-center gap-2">
        <Lock className="size-3.5 shrink-0 text-warning" />
        <p className="min-w-0 flex-1 text-[11.5px] leading-snug">{t("platform.emergencyBanner")}</p>
        <Button variant="ghost" size="sm" onClick={leave} disabled={leaving} className="shrink-0">
          <RefreshCw className={leaving ? "animate-spin" : undefined} />
          {t("platform.emergencyExit")}
        </Button>
      </div>
    </div>
  );
}
