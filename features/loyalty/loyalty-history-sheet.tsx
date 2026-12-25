"use client";

/**
 * The customer's points profile: the balance, and **every row that made it**.
 *
 * A loyalty balance that cannot be explained is a dispute waiting for a busy
 * Saturday. So this is a table, not a card: what happened, how many points it
 * moved, what the balance was after, who wrote it and why. Nothing is ever
 * edited here — a correction is a new `ADJUST` row with a reason and a manager
 * PIN, which is the same rule the database enforces.
 */
import * as React from "react";
import { BadgeCheck, History, Plus, ShieldCheck, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ManagerOverrideDialog } from "@/components/rbac/manager-override-dialog";
import { platformErrorText } from "@/lib/platform/messages";
import { LoyaltyError, adjustPoints } from "@/lib/db/loyalty";
import { formatPoints } from "@/lib/loyalty/points";
import type { Approval } from "@/lib/db/staff";
import type { Customer, LoyaltyEntryType } from "@/types/domain";
import { useCustomerPoints } from "./use-loyalty";

const TYPE_TONE: Record<LoyaltyEntryType, "success" | "brand" | "warning" | "muted"> = {
  EARN: "success",
  REDEEM: "brand",
  ADJUST: "warning",
  EXPIRE: "muted",
};

const TYPE_KEY: Record<LoyaltyEntryType, `loyalty.type.${Lowercase<LoyaltyEntryType>}`> = {
  EARN: "loyalty.type.earn",
  REDEEM: "loyalty.type.redeem",
  ADJUST: "loyalty.type.adjust",
  EXPIRE: "loyalty.type.expire",
};

export function LoyaltyHistorySheet({
  open,
  onOpenChange,
  customer,
  redeemValueUgx = 50,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customer: Customer | null;
  redeemValueUgx?: number;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role } = useSession();
  const points = useCustomerPoints(customer?.id, redeemValueUgx);

  const [adjustOpen, setAdjustOpen] = React.useState(false);
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [approvalOpen, setApprovalOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setAdjustOpen(false);
      setAmount("");
      setReason("");
      setApprovalOpen(false);
      setBusy(false);
    }
  }, [open]);

  const signed = Number(amount.replace(/[^-\d]/g, "")) || 0;
  const valid = signed !== 0 && reason.trim().length >= 5;

  async function submit(approval: Approval) {
    if (!customer || !business || !branch || !staff) return;
    setBusy(true);
    try {
      await adjustPoints({
        ctx: {
          business_id: business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role: role ?? staff.role,
        },
        customer: { id: customer.id, name: customer.name },
        points: signed,
        reason,
        approval,
      });
      toast.success(t("loyalty.adjusted"), {
        description: `${formatPoints(signed)} · ${customer.name}`,
      });
      setAdjustOpen(false);
      setApprovalOpen(false);
      setAmount("");
      setReason("");
    } catch (error) {
      toast.error(
        error instanceof LoyaltyError ? error.message : platformErrorText(error, t) || t("common.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  if (!customer) return null;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History className="size-4" />
              {t("loyalty.history")}
            </DialogTitle>
            <DialogDescription>{customer.name}</DialogDescription>
          </DialogHeader>

          <div className="flex items-center gap-2 rounded-lg border bg-muted/40 p-2.5">
            <span className="flex size-9 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
              <Sparkles className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("loyalty.balance")}
              </div>
              <div className="font-display text-[18px] font-bold leading-tight tabular">
                {points ? `${points.balance} ${t("loyalty.pts")}` : "—"}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("loyalty.worth")}
              </div>
              <div className="text-[13px] font-bold tabular">{ugx(points?.valueUgx ?? 0)}</div>
            </div>
          </div>

          {!points ? (
            <Skeleton className="h-32 rounded-lg" />
          ) : points.entries.length === 0 ? (
            <p className="rounded-lg border border-dashed px-3 py-6 text-center text-[11.5px] text-muted-foreground">
              {t("loyalty.noHistory")}
            </p>
          ) : (
            <div className="max-h-[38vh] overflow-auto rounded-lg border">
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 bg-muted/70 text-[9px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-bold">{t("loyalty.when")}</th>
                    <th className="px-2 py-1.5 text-left font-bold">{t("loyalty.what")}</th>
                    <th className="px-2 py-1.5 text-right font-bold">{t("loyalty.points")}</th>
                    <th className="px-2 py-1.5 text-right font-bold">{t("loyalty.after")}</th>
                    <th className="px-2 py-1.5 text-left font-bold">{t("loyalty.by")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {points.entries.map((entry) => (
                    <tr key={entry.id} className="align-top">
                      <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">
                        {fmt.date(entry.occurred_at)}
                      </td>
                      <td className="px-2 py-1.5">
                        <Badge variant={TYPE_TONE[entry.type]} size="sm">
                          {t(TYPE_KEY[entry.type])}
                        </Badge>
                        {entry.reason ? (
                          <span className="mt-0.5 block max-w-[160px] truncate text-[10px] text-muted-foreground">
                            {entry.reason}
                          </span>
                        ) : null}
                      </td>
                      <td
                        className={cn(
                          "whitespace-nowrap px-2 py-1.5 text-right font-bold tabular",
                          entry.points > 0 ? "text-success" : "text-destructive",
                        )}
                      >
                        {formatPoints(entry.points)}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right tabular">{entry.balance_after}</td>
                      <td className="px-2 py-1.5">
                        <span className="block max-w-[110px] truncate">{entry.created_by_name}</span>
                        {entry.approved_by_name ? (
                          <span className="flex items-center gap-0.5 text-[9.5px] text-muted-foreground">
                            <BadgeCheck className="size-2.5" />
                            {entry.approved_by_name}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="flex items-start gap-1.5 rounded-lg bg-muted px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-3 shrink-0" />
            {t("loyalty.ledgerHint")}
          </p>

          {!adjustOpen ? (
            <Button variant="outline" onClick={() => setAdjustOpen(true)} className="w-full gap-1.5">
              <Plus className="size-4" />
              {t("loyalty.adjust")}
            </Button>
          ) : (
            <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/[0.06] p-2.5">
              <div className="text-[11px] font-bold uppercase tracking-wide text-warning">
                {t("loyalty.adjustTitle")}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  value={amount}
                  onChange={(event) => setAmount(event.target.value.replace(/[^-\d]/g, ""))}
                  inputMode="numeric"
                  placeholder="+20 / -20"
                  aria-label={t("loyalty.points")}
                  className="h-9 tabular"
                />
                <Input
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder={t("loyalty.reasonPlaceholder")}
                  maxLength={120}
                  aria-label={t("loyalty.reason")}
                  className="h-9"
                />
              </div>
              <Button
                size="sm"
                disabled={!valid || busy}
                onClick={() => setApprovalOpen(true)}
                className="w-full"
              >
                {t("loyalty.adjust")}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ManagerOverrideDialog
        open={approvalOpen}
        onOpenChange={setApprovalOpen}
        permission="sale.discount"
        title={t("loyalty.adjustTitle")}
        detail={`${customer.name} · ${formatPoints(signed)} · ${reason || t("loyalty.reason")}`}
        onApproved={async (approval) => {
          await submit(approval);
        }}
      />
    </>
  );
}
