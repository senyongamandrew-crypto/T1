"use client";

/**
 * The directory: everyone a QR code, a credit tab or a counter conversation put in
 * the book.
 *
 * Two lists, side by side, because they answer the two questions a shop actually
 * asks: *who are my people* (name, phone, tags, visits, whether they may be texted)
 * and *what is outstanding* (the codes still live, and the ones already spent, with
 * who took them and at which shift).
 *
 * Consent is a switch the owner can work in both directions, and STOP has a row of
 * its own here — a customer who texts STOP to the shop's phone has to be honoured
 * by the person holding that phone, not by a webhook that may not exist yet.
 */

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { MessageSquareOff, Search, Ticket, UserRound, Users } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { optInCustomer, optOutCustomer, type MarketingCtx } from "@/lib/db/marketing";
import { prettyPhone, ugx } from "@/lib/format";
import { formatRewardCode } from "@/lib/marketing/rewards";
import { useFormat } from "@/lib/i18n/format";
import type { Customer, RewardRedemption } from "@/types/domain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section } from "@/components/shared/section";
import { EmptyState } from "@/components/shared/bits";

type Filter = "all" | "in" | "out";

export function CustomersPanel({ ctx }: { ctx: MarketingCtx }) {
  const { t } = useI18n();
  const { date } = useFormat();
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<Filter>("all");

  const customers = useLiveQuery(
    async () =>
      (await getDb().customers.where("business_id").equals(ctx.business_id).toArray()).filter(
        (row) => row.deleted_at === null,
      ),
    [ctx.business_id],
  );
  const rewards = useLiveQuery(
    async () =>
      (await getDb().reward_redemptions.where("business_id").equals(ctx.business_id).toArray()).sort((a, b) =>
        b.issued_at.localeCompare(a.issued_at),
      ),
    [ctx.business_id],
  );

  const needle = query.trim().toLowerCase();
  const rows = React.useMemo(() => {
    const list = customers ?? [];
    return list
      .filter((row) => {
        if (filter === "in") return row.sms_opt_in === true && !row.opt_out_at;
        if (filter === "out") return row.sms_opt_in !== true || Boolean(row.opt_out_at);
        return true;
      })
      .filter((row) => {
        if (!needle) return true;
        return (
          row.name.toLowerCase().includes(needle) ||
          row.phone.includes(needle.replace(/[^\d+]/g, "")) ||
          (row.email ?? "").toLowerCase().includes(needle)
        );
      })
      .sort((a, b) => (b.last_activity_at ?? "").localeCompare(a.last_activity_at ?? ""));
  }, [customers, filter, needle]);

  async function stop(customer: Customer) {
    try {
      await optOutCustomer(ctx, customer.id, "manual");
      toast.success(t("mkt.cust.stopped", { name: customer.name }));
    } catch {
      toast.error(t("mkt.err.generic"));
    }
  }

  async function resume(customer: Customer) {
    try {
      await optInCustomer(ctx, customer.id);
      toast.success(t("mkt.cust.resumed", { name: customer.name }));
    } catch {
      toast.error(t("mkt.err.generic"));
    }
  }

  const live = (rewards ?? []).filter((row) => row.status === "ACTIVE");

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Section title={t("mkt.cust.title")} action={t("mkt.cust.count", { n: rows.length })} padded={false}>
          <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("mkt.cust.search")}
                className="pl-8"
                aria-label={t("mkt.cust.search")}
              />
            </div>
            <div className="flex gap-1">
              {(["all", "in", "out"] as Filter[]).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={filter === key ? "default" : "outline"}
                  onClick={() => setFilter(key)}
                >
                  {t(key === "all" ? "mkt.cust.all" : key === "in" ? "mkt.cust.on" : "mkt.cust.off")}
                </Button>
              ))}
            </div>
          </div>

          {rows.length === 0 ? (
            <EmptyState
              icon={Users}
              title={t("mkt.cust.empty")}
              description={t("mkt.cust.emptyBody")}
            />
          ) : (
            <ul className="divide-y">
              {rows.map((customer) => {
                const allowed = customer.sms_opt_in === true && !customer.opt_out_at;
                return (
                  <li key={customer.id} className="flex items-start gap-3 px-3.5 py-2.5">
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                      <UserRound className="size-4 text-muted-foreground" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-semibold">{customer.name}</span>
                        {(customer.tags ?? []).slice(0, 3).map((tag) => (
                          <Badge key={tag} variant="muted" size="sm">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span className="tabular-nums">{prettyPhone(customer.phone)}</span>
                        <span>·</span>
                        <span>{t("mkt.cust.visits", { n: customer.visit_count ?? 1 })}</span>
                        <span>·</span>
                        <span className="tabular-nums">{ugx(customer.total_spent ?? 0)}</span>
                        {customer.dob_month_day && (
                          <>
                            <span>·</span>
                            <span>{customer.dob_month_day}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <Badge variant={allowed ? "success" : "muted"} size="sm">
                        {allowed ? t("mkt.cust.consentOn") : t("mkt.cust.consentOff")}
                      </Badge>
                      <div className="mt-1">
                        {allowed ? (
                          <button
                            type="button"
                            onClick={() => stop(customer)}
                            className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-muted-foreground hover:text-foreground"
                          >
                            <MessageSquareOff className="size-3" />
                            {t("mkt.cust.stop")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => resume(customer)}
                            className="text-[10.5px] font-semibold text-muted-foreground hover:text-foreground"
                          >
                            {t("mkt.cust.resume")}
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title={t("mkt.cust.rewards")} action={t("mkt.cust.live", { n: live.length })} padded={false}>
          {rewards && rewards.length === 0 ? (
            <EmptyState
              icon={Ticket}
              title={t("mkt.cust.noRewards")}
              description={t("mkt.cust.noRewardsBody")}
            />
          ) : (
            <ul className="divide-y">
              {(rewards ?? []).slice(0, 40).map((reward) => (
                <RewardRow key={reward.id} reward={reward} date={date} />
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}

function RewardRow({ reward, date }: { reward: RewardRedemption; date: (iso: string) => string }) {
  const { t } = useI18n();
  const status = reward.status;
  return (
    <li className="px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <code className="text-[13px] font-bold tracking-[0.06em]">{formatRewardCode(reward.code)}</code>
        <Badge
          variant={status === "ACTIVE" ? "success" : status === "REDEEMED" ? "info" : "muted"}
          size="sm"
        >
          {t(status === "ACTIVE" ? "mkt.cust.statusActive" : status === "REDEEMED" ? "mkt.cust.statusRedeemed" : "mkt.cust.statusExpired")}
        </Badge>
      </div>
      <div className="mt-0.5 truncate text-[11.5px]">{reward.customer_name}</div>
      <div className="text-[10.5px] text-muted-foreground">
        {status === "REDEEMED" && reward.redeemed_at
          ? t("mkt.cust.redeemedBy", { name: reward.redeemed_by_name ?? "—", date: date(reward.redeemed_at) })
          : t("mkt.cust.expires", { date: date(reward.expires_at) })}
        {reward.station_code ? ` · ${reward.station_code}` : ""}
      </div>
    </li>
  );
}
