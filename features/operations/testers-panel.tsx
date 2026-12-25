"use client";

/**
 * The Active Testers board.
 *
 * A counter tester is a small, quiet kind of stock loss that everyone forgets:
 * the foundation opened in March is still on the shelf in September, and the
 * label said six months. So the board leads with the thing a shop cannot see —
 * *when the seal broke, and when this stops being fit to use* — and gives the
 * one action that ends its life, in one tap.
 *
 * The cost line is deliberate. Every row here has already taken money out of
 * stock and into Marketing; seeing the running total is what stops a counter
 * opening three bottles of the same shade "just in case".
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { FlaskConical, PackageX, Sparkles, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/shared/bits";
import { getDb } from "@/lib/db";
import { TesterError, closeTester, type CloseStatus } from "@/lib/db/testers";
import { paoDaysLeft, paoExpiryAt, paoLabel, paoState } from "@/lib/inventory/tester";
import type { TesterRecord } from "@/types/domain";

const stateTone: Record<ReturnType<typeof paoState>, "default" | "warning" | "danger" | "success"> = {
  none: "default",
  ok: "success",
  due: "warning",
  expired: "danger",
};

export function TestersPanel() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { branch, business, staff, role } = useSession();
  const [busy, setBusy] = React.useState<string | null>(null);

  const rows = useLiveQuery(
    async () =>
      branch?.id
        ? (await getDb().testers.where("branch_id").equals(branch.id).toArray())
            .filter((row) => row.deleted_at === null)
            .sort((a, b) => {
              if (a.status !== b.status) return a.status === "ACTIVE" ? -1 : 1;
              return b.opened_at.localeCompare(a.opened_at);
            })
        : [],
    [branch?.id],
    undefined,
  );

  const active = (rows ?? []).filter((row) => row.status === "ACTIVE");
  const closed = (rows ?? []).filter((row) => row.status !== "ACTIVE").slice(0, 8);
  const expensed = active.reduce((sum, row) => sum + row.cost_expensed_ugx, 0);
  const expiring = active.filter((row) => ["due", "expired"].includes(paoState(row))).length;

  async function close(row: TesterRecord, status: CloseStatus) {
    if (!business || !branch || !staff) return;
    setBusy(row.id);
    try {
      await closeTester({
        ctx: {
          business_id: business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role: role ?? staff.role,
        },
        id: row.id,
        status,
      });
      toast.success(
        status === "EMPTY" ? t("tester.closedEmpty") : t("tester.closedDamaged"),
        { description: row.product_name },
      );
    } catch (error) {
      toast.error(error instanceof TesterError ? error.message : t("common.failed"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <div className="hax-card p-2.5">
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("tester.statOpen")}
          </div>
          <div className="mt-0.5 font-display text-[18px] font-bold leading-none tabular">
            {active.length}
          </div>
        </div>
        <div className="hax-card p-2.5">
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("tester.statExpensed")}
          </div>
          <div className="mt-0.5 font-display text-[15px] font-bold leading-none tabular">
            {ugx(expensed)}
          </div>
        </div>
        <div
          className={cn(
            "hax-card p-2.5",
            expiring > 0 && "border-warning/40 bg-warning/5",
          )}
        >
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("tester.pao")}
          </div>
          <div className="mt-0.5 flex items-center gap-1 font-display text-[18px] font-bold leading-none tabular">
            {expiring > 0 ? <TriangleAlert className="size-3.5 text-warning" /> : null}
            {expiring}
          </div>
        </div>
      </div>

      <section className="hax-card p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-[13px] font-bold">{t("tester.boardTitle")}</h2>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
              {t("tester.boardHint")}
            </p>
          </div>
          <FlaskConical className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </div>

        {rows === undefined ? (
          <div className="mt-3 space-y-2">
            <div className="h-14 animate-pulse rounded-lg bg-muted" />
            <div className="h-14 animate-pulse rounded-lg bg-muted" />
          </div>
        ) : active.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              icon={Sparkles}
              title={t("tester.none")}
              description={t("tester.noneHint")}
            />
          </div>
        ) : (
          <ul className="mt-2 divide-y">
            {active.map((row) => {
              const state = paoState(row);
              const daysLeft = paoDaysLeft(row);
              const expiry = paoExpiryAt(row.opened_at, row.pao_months);
              return (
                <li key={row.id} className="py-2.5">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-bold">{row.product_name}</span>
                        {row.sku_variant ? (
                          <span className="rounded bg-muted px-1 py-px text-[9.5px] font-semibold text-muted-foreground">
                            {row.sku_variant}
                          </span>
                        ) : null}
                        <Badge variant={stateTone[state]} size="sm">
                          {state === "none"
                            ? t("tester.paoNone")
                            : daysLeft === null
                              ? t("tester.paoNone")
                              : daysLeft < 0
                                ? t("tester.paoExpired", { days: Math.abs(daysLeft) })
                                : t("tester.paoDue", { days: daysLeft })}
                        </Badge>
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-muted-foreground tabular">
                        {t("tester.openedOn", { date: fmt.date(row.opened_at) })} ·{" "}
                        {t("tester.pao")} {paoLabel(row.pao_months)}
                        {expiry ? ` → ${fmt.date(expiry)}` : ""} · {ugx(row.cost_expensed_ugx)}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {t("tester.by", { name: row.opened_by_name })} ·{" "}
                        {t("tester.approvedBy", { name: row.approved_by_name })}
                        {row.override_reason ? ` · ${row.override_reason}` : ""}
                      </div>
                    </div>
                  </div>
                  <div className="mt-1.5 flex gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 flex-1 gap-1"
                      disabled={busy === row.id}
                      onClick={() => void close(row, "EMPTY")}
                    >
                      <PackageX className="size-3.5" />
                      {t("tester.markEmpty")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 flex-1 gap-1 text-destructive"
                      disabled={busy === row.id}
                      onClick={() => void close(row, "DAMAGED")}
                    >
                      <TriangleAlert className="size-3.5" />
                      {t("tester.markDamaged")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {closed.length > 0 ? (
        <section className="hax-card p-3">
          <h2 className="font-display text-[13px] font-bold">{t("tester.history")}</h2>
          <ul className="mt-1.5 divide-y">
            {closed.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-2 py-1.5">
                <div className="min-w-0">
                  <div className="truncate text-[11.5px] font-semibold">
                    {row.product_name}
                    {row.sku_variant ? ` · ${row.sku_variant}` : ""}
                  </div>
                  <div className="text-[10px] text-muted-foreground tabular">
                    {row.closed_at ? t("tester.closedOn", { date: fmt.date(row.closed_at) }) : ""} ·{" "}
                    {t("tester.by", { name: row.closed_by_name ?? "—" })}
                    {row.close_note ? ` · ${row.close_note}` : ""}
                  </div>
                </div>
                <Badge variant={row.status === "DAMAGED" ? "danger" : "default"} size="sm">
                  {row.status === "DAMAGED" ? t("tester.markDamaged") : t("tester.markEmpty")}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
