"use client";

/**
 * Counter security — the optional switches, in the place the owner already looks.
 *
 * The wording matters more than the widgets: a shopkeeper needs to know what
 * happens to the till *tonight* if they flip this, not what "RBAC" stands for.
 */
import * as React from "react";
import Link from "next/link";
import { KeyRound, ShieldCheck, Users } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { setCounterSecurity } from "@/lib/db/settings";
import { DEFAULT_DISCOUNT_LIMIT } from "@/lib/domain";
import { ugx } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

export function CounterSecurityCard() {
  const { t } = useI18n();
  const { business, staff, can, refresh } = useSession();
  const canManage = can("settings.manage") && Boolean(business && staff);

  const shared = business?.settings?.shared_device === true;
  const requireVoid = business?.settings?.require_void_approval === true;
  const limit =
    typeof business?.settings?.discount_limit === "number"
      ? business.settings.discount_limit
      : DEFAULT_DISCOUNT_LIMIT;

  const [limitDraft, setLimitDraft] = React.useState(String(limit));
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => setLimitDraft(String(limit)), [limit]);

  async function save(patch: { shared_device?: boolean; discount_limit?: number; require_void_approval?: boolean }) {
    if (!business || !staff) return;
    setBusy(true);
    try {
      await setCounterSecurity({ business, actor: staff, ...patch });
      await refresh();
      toast.success(t("settings.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("err.save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="hax-card overflow-hidden">
      <header className="flex items-center justify-between border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <ShieldCheck className="size-4 text-muted-foreground" />
          {t("security.title")}
        </h2>
        {!canManage && <span className="text-[10px] font-semibold text-muted-foreground">{t("settings.ownerOnly")}</span>}
      </header>

      <div className="divide-y">
        <div className="flex items-start gap-2.5 px-3.5 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-semibold">{t("security.sharedTitle")}</p>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">{t("security.sharedBody")}</p>
          </div>
          <Switch
            checked={shared}
            disabled={!canManage || busy}
            onCheckedChange={(next) => void save({ shared_device: next })}
            aria-label={t("security.sharedTitle")}
          />
        </div>

        <div className="flex items-start gap-2.5 px-3.5 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-semibold">{t("security.discountTitle")}</p>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">{t("security.discountBody")}</p>
            <div className="mt-1.5 flex items-center gap-1.5">
              <Input
                value={limitDraft}
                onChange={(e) => setLimitDraft(e.target.value.replace(/[^\d]/g, ""))}
                inputMode="numeric"
                disabled={!canManage}
                className="h-8 w-28 text-[12px] tabular"
                aria-label={t("security.discountTitle")}
              />
              <span className="text-[10.5px] text-muted-foreground tabular">
                = {ugx(Number(limitDraft) || 0)}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="ml-auto h-7 px-2 text-[10.5px]"
                disabled={!canManage || busy || String(Number(limitDraft) || 0) === String(limit)}
                onClick={() => void save({ discount_limit: Number(limitDraft) || 0 })}
              >
                {t("common.save")}
              </Button>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2.5 px-3.5 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-semibold">{t("security.voidTitle")}</p>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">{t("security.voidBody")}</p>
          </div>
          <Switch
            checked={requireVoid}
            disabled={!canManage || busy}
            onCheckedChange={(next) => void save({ require_void_approval: next })}
            aria-label={t("security.voidTitle")}
          />
        </div>

        {can("staff.manage") && (
          <Link
            href="/team"
            className="flex items-center gap-2 px-3.5 py-2.5 text-[11.5px] font-semibold hover:bg-muted/40"
          >
            <Users className="size-3.5 text-muted-foreground" />
            {t("team.title")}
            <span className="ml-auto text-muted-foreground">→</span>
          </Link>
        )}
        <Link
          href="/audit"
          className="flex items-center gap-2 px-3.5 py-2.5 text-[11.5px] font-semibold hover:bg-muted/40"
        >
          <KeyRound className="size-3.5 text-muted-foreground" />
          {t("audit.title")}
          <span className="ml-auto text-muted-foreground">→</span>
        </Link>
      </div>
    </section>
  );
}
