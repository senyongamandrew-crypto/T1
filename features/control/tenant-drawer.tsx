"use client";

/**
 * The owner action drawer.
 *
 * Every control on this panel is one of the five things a founder may actually do
 * to a tenant — and each of them writes an audit row carrying the operator's name,
 * the reason typed here, and a before/after snapshot. The panel is deliberately
 * *not* a viewer into the shop: it shows plan, sync and volume counts, never a
 * customer name, phone number or ebanja balance.
 */
import * as React from "react";
import {
  Ban,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useControlSession } from "@/components/control/control-gate";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { prettyPhone, ugx, ugxPlain } from "@/lib/format";
import { priceFor } from "@/lib/platform/access";
import {
  reactivateTenant,
  recordRenewal,
  suspendTenant,
  topUpSms,
  extendTrial,
} from "@/lib/control/repository";
import { SMS_TOP_UP_PACKS, TRIAL_EXTENSIONS, type ControlTenant, type PlatformAction } from "@/types/control";
import type { BillingMethod } from "@/types/domain";
import { actionLabel, CATEGORY_KEY, PLAN_KEY, STATUS_KEY, STATUS_TONE } from "./labels";

const METHODS: { value: BillingMethod; key: Parameters<ReturnType<typeof useI18n>["t"]>[0] }[] = [
  { value: "mtn_momo", key: "control.method.momo" },
  { value: "airtel_money", key: "control.method.airtel" },
  { value: "bank_transfer", key: "control.method.bank" },
  { value: "cash", key: "control.method.cash" },
];

export function TenantDrawer({
  tenant,
  actions,
  onClose,
  reload,
}: {
  tenant: ControlTenant;
  actions: PlatformAction[];
  onClose: () => void;
  reload: (o?: { silent?: boolean }) => Promise<void>;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { canOperate } = useControlSession();
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);

  const [method, setMethod] = React.useState<BillingMethod>("mtn_momo");
  const [amount, setAmount] = React.useState(() =>
    String(priceFor(tenant.plan_tier, tenant.billing_cycle) || priceFor("pro_shop", "monthly")),
  );
  const [txId, setTxId] = React.useState("");

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  const run = async (id: string, fn: () => Promise<unknown>, okKey: string) => {
    setBusy(id);
    setResult(null);
    try {
      await fn();
      setResult({ ok: true, text: okKey });
      setReason("");
      setTxId("");
      await reload({ silent: true });
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const needsTx = method === "mtn_momo" || method === "airtel_money";
  const renewalReady = Number(amount) > 0 && (!needsTx || txId.trim().length >= 4);
  const isSuspended = tenant.status === "suspended";

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={tenant.name}>
      <button type="button" className="absolute inset-0 bg-foreground/40" onClick={onClose} aria-label={t("control.close")} />
      <div className="relative flex h-full w-full max-w-md flex-col border-l bg-card shadow-raised">
        <header className="flex items-start gap-2 border-b px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="truncate font-display text-[16px] font-bold leading-tight">{tenant.name}</h2>
              <Badge variant={STATUS_TONE[tenant.status]} size="sm">
                {t(STATUS_KEY[tenant.status])}
              </Badge>
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {t(CATEGORY_KEY[tenant.category])} · {tenant.district} · {t(PLAN_KEY[tenant.plan])}
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t("control.close")}>
            <X />
          </Button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
          {result ? (
            <div
              className={[
                "flex items-start gap-2 rounded-md border px-2.5 py-2 text-[11.5px] leading-snug",
                result.ok ? "border-success/40 bg-success/8 text-foreground" : "border-destructive/40 bg-destructive/8 text-foreground",
              ].join(" ")}
              role="status"
            >
              {result.ok ? (
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />
              ) : (
                <Clock className="mt-0.5 size-3.5 shrink-0 text-destructive" />
              )}
              <span className="break-words">{result.text}</span>
            </div>
          ) : null}

          <section>
            <h3 className="mb-1.5 text-[9.5px] font-bold uppercase tracking-[0.11em] text-muted-foreground">
              {t("control.diagnostics")}
            </h3>
            <dl className="grid grid-cols-2 gap-1.5">
              <Fact label={t("control.colOwner")} value={`${tenant.owner_name}`} hint={prettyPhone(tenant.owner_phone)} />
              <Fact label={t("control.agent")} value={tenant.agent_code ?? t("platform.agentNone")} />
              <Fact label={t("control.appVersion")} value={tenant.app_version ? `v${tenant.app_version}` : "—"} icon={<Smartphone />} />
              <Fact label={t("control.lastSync")} value={tenant.last_sync_at ? fmt.ago(tenant.last_sync_at) : t("control.never")} hint={tenant.last_sync_at ? fmt.dateTime(tenant.last_sync_at) : undefined} />
              <Fact label={t("control.stockItems")} value={tenant.stock_items.toLocaleString("en-UG")} />
              <Fact label={t("control.salesCount")} value={tenant.sales_count.toLocaleString("en-UG")} />
              <Fact label={t("control.staffCount")} value={tenant.staff_count.toLocaleString("en-UG")} />
              <Fact label={t("control.smsCredits")} value={tenant.sms_credits.toLocaleString("en-UG")} />
              <Fact
                label={tenant.status === "trialing" ? t("control.trialEnds") : t("control.renewsOn")}
                value={fmt.date((tenant.status === "trialing" ? tenant.trial_ends_at : tenant.current_period_end) ?? "")}
              />
              <Fact label={t("control.arrears")} value={ugx(tenant.balance_ugx)} />
              <Fact label={t("control.joinDate")} value={fmt.date(tenant.created_at)} />
              <Fact label={t("control.monthlyValue")} value={ugx(tenant.billing_cycle === "annual" ? Math.round(tenant.amount_ugx / 12) : tenant.amount_ugx)} />
            </dl>
            {tenant.suspended_reason ? (
              <p className="mt-2 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11px] leading-snug">
                <span className="font-bold">{t("control.suspensionReason")}: </span>
                {tenant.suspended_reason}
              </p>
            ) : null}
            <p className="mt-1.5 text-[10px] leading-snug text-muted-foreground">{t("control.diagnosticsNote")}</p>
          </section>

          {!canOperate ? (
            <p className="rounded-md border border-warning/40 bg-warning/8 px-2.5 py-2 text-[11.5px] leading-snug">
              {t("control.readOnlyNote")}
            </p>
          ) : (
            <section className="space-y-3 rounded-lg border bg-muted/20 p-3">
              <div>
                <h3 className="text-[9.5px] font-bold uppercase tracking-[0.11em] text-muted-foreground">
                  {t("control.ownerActions")}
                </h3>
                <label htmlFor="control-reason" className="mt-1.5 block text-[11px] font-semibold">
                  {t("control.auditReason")}
                </label>
                <Input
                  id="control-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder={t("control.auditReasonHint")}
                  className="mt-1 h-10 text-[12px]"
                />
                <p className="mt-1 text-[10px] text-muted-foreground">{t("control.auditReasonNote")}</p>
              </div>

              <div className="border-t pt-2.5">
                <p className="text-[11px] font-bold">{t("control.extendTrial")}</p>
                <div className="mt-1.5 flex gap-1.5">
                  {TRIAL_EXTENSIONS.map((days) => (
                    <Button
                      key={days}
                      variant="outline"
                      size="sm"
                      className="flex-1"
                      disabled={busy !== null}
                      onClick={() =>
                        run(`trial-${days}`, () => extendTrial(tenant.business_id, days, reason), t("control.trialExtended", { n: days }))
                      }
                    >
                      {busy === `trial-${days}` ? <Loader2 className="animate-spin" /> : <Clock />}
                      {t("control.days", { n: days })}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="border-t pt-2.5">
                <p className="text-[11px] font-bold">{t("control.recordRenewal")}</p>
                <p className="text-[10px] text-muted-foreground">{t("control.recordRenewalHint")}</p>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  <Input
                    value={amount}
                    onChange={(event) => setAmount(event.target.value.replace(/[^\d]/g, ""))}
                    inputMode="numeric"
                    className="h-10 text-[12px] tabular-nums"
                    aria-label={t("control.amount")}
                  />
                  <select
                    value={method}
                    onChange={(event) => setMethod(event.target.value as BillingMethod)}
                    className="h-10 rounded-md border bg-card px-2 text-[12px] font-semibold"
                    aria-label={t("control.method")}
                  >
                    {METHODS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {t(option.key)}
                      </option>
                    ))}
                  </select>
                </div>
                <Input
                  value={txId}
                  onChange={(event) => setTxId(event.target.value)}
                  placeholder={needsTx ? t("control.txPlaceholder") : t("control.txOptional")}
                  className="mt-1.5 h-10 text-[12px]"
                  aria-label={t("control.txId")}
                />
                <p className="mt-1 text-[10px] text-muted-foreground">{t("control.amountNote", { amount: ugxPlain(Number(amount) || 0) })}</p>
                <Button
                  variant="brand"
                  size="sm"
                  className="mt-1.5 w-full"
                  disabled={busy !== null || !renewalReady}
                  onClick={() =>
                    run(
                      "renewal",
                      () => recordRenewal({ businessId: tenant.business_id, amount: Number(amount), method, providerTxId: txId, reason }),
                      t("control.renewalRecorded"),
                    )
                  }
                >
                  {busy === "renewal" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                  {t("control.confirmRenewal")}
                </Button>
              </div>

              <div className="border-t pt-2.5">
                <p className="text-[11px] font-bold">{t("control.topUpSms")}</p>
                <div className="mt-1.5 flex gap-1.5">
                  {SMS_TOP_UP_PACKS.map((credits) => (
                    <Button
                      key={credits}
                      variant="outline"
                      size="sm"
                      className="flex-1"
                      disabled={busy !== null}
                      onClick={() =>
                        run(`sms-${credits}`, () => topUpSms(tenant.business_id, credits, reason), t("control.smsToppedUp", { n: credits }))
                      }
                    >
                      {busy === `sms-${credits}` ? <Loader2 className="animate-spin" /> : <MessageSquarePlus />}
                      {credits.toLocaleString("en-UG")}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="border-t pt-2.5">
                {isSuspended ? (
                  <>
                    <p className="text-[11px] font-bold">{t("control.reactivate")}</p>
                    <p className="text-[10px] text-muted-foreground">{t("control.reactivateHint")}</p>
                    <Button
                      variant="brand"
                      size="sm"
                      className="mt-1.5 w-full"
                      disabled={busy !== null}
                      onClick={() => run("reactivate", () => reactivateTenant(tenant.business_id, reason), t("control.reactivated"))}
                    >
                      {busy === "reactivate" ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
                      {t("control.reactivate")}
                    </Button>
                  </>
                ) : (
                  <>
                    <p className="text-[11px] font-bold">{t("control.suspend")}</p>
                    <p className="text-[10px] text-muted-foreground">{t("control.suspendHint")}</p>
                    <Button
                      variant="destructive"
                      size="sm"
                      className="mt-1.5 w-full"
                      disabled={busy !== null || reason.trim().length < 8}
                      onClick={() => run("suspend", () => suspendTenant(tenant.business_id, reason), t("control.suspended"))}
                    >
                      {busy === "suspend" ? <Loader2 className="animate-spin" /> : <Ban />}
                      {reason.trim().length < 8 ? t("control.reasonRequired") : t("control.suspend")}
                    </Button>
                  </>
                )}
              </div>
            </section>
          )}

          <section>
            <h3 className="mb-1.5 text-[9.5px] font-bold uppercase tracking-[0.11em] text-muted-foreground">
              {t("control.auditTrail")}
            </h3>
            {actions.length === 0 ? (
              <p className="text-[11.5px] text-muted-foreground">{t("control.auditEmpty")}</p>
            ) : (
              <ul className="space-y-1.5">
                {actions.map((action) => (
                  <li key={action.id} className="rounded-md border px-2 py-1.5 text-[11px] leading-snug">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">{actionLabel(action.action, t)}</span>
                      <span className="text-[10px] text-muted-foreground">{fmt.dateTime(action.created_at)}</span>
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {action.admin_name}
                      {action.reason ? ` · ${action.reason}` : ""}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <footer className="border-t px-4 py-2.5">
          <Button variant="ghost" size="sm" className="w-full" onClick={onClose}>
            {t("control.close")}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function Fact({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: string;
  hint?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="rounded-md border bg-card px-2 py-1.5">
      <dt className="text-[9.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground">{label}</dt>
      <dd className="flex items-center gap-1 text-[11.5px] font-semibold leading-tight">
        {icon ? <span className="text-muted-foreground [&_svg]:size-3">{icon}</span> : null}
        <span className="truncate">{value}</span>
      </dd>
      {hint ? <dd className="truncate text-[9.5px] text-muted-foreground">{hint}</dd> : null}
    </div>
  );
}
