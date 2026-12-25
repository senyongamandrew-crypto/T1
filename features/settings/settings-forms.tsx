"use client";

/**
 * Owner-only editing surfaces for /settings.
 *
 * Each form is deliberately small and inline: an owner standing behind a
 * counter should not have to open a modal, and every field maps 1:1 to a column
 * on the business row so nothing here can invent branding.
 */

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Check, HandCoins, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { LogoPicker } from "@/components/shared/logo-picker";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePlatform } from "@/components/providers/platform-provider";
import { RenewalPanel } from "@/components/platform/subscription-lock";
import { paymentHistory } from "@/lib/db/platform";
import { platformErrorText } from "@/lib/platform/messages";
import { ugx } from "@/lib/format";
import { PLAN_META, type UserRole } from "@/lib/domain";
import { readFeatureConfig } from "@/lib/db/features";
import { categoryName } from "@/lib/features/selection";
import {
  SettingsError, addBranch, addStaff, setReceiptFooter, updateBusiness,
} from "@/lib/db/settings";
import type { Business, SubscriptionPayment, UserRoleRecord } from "@/types/domain";

function errText(err: unknown, t: (k: never, v?: never) => string): string {
  const locked = platformErrorText(err, t as (k: never) => string);
  if (locked) return locked;
  if (err instanceof SettingsError) {
    const map: Record<string, string> = {
      plan_limit: "err.planLimit",
      duplicate_code: "err.branch",
      invalid: "err.staff",
    };
    return t(map[err.code] as never);
  }
  return err instanceof Error ? err.message : String(err);
}

/* ---------------------------------------------------------------- profile */

export function BusinessEditor({
  business,
  onDone,
}: {
  business: Business;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const { staff, refresh } = useSession();
  const [busy, setBusy] = React.useState(false);
  const [form, setForm] = React.useState({
    name: business.name,
    legal_name: business.legal_name ?? "",
    tin: business.tin ?? "",
    phone: business.phone ?? "",
    district: business.district ?? "",
    address: business.address ?? "",
    logo_emoji: business.logo_emoji ?? "",
    logo_url: business.logo_url,
    footer: business.settings.receipt_footer ?? "",
  });

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save() {
    if (!staff) return;
    if (form.name.trim().length < 2) {
      toast.error(t("err.branch"));
      return;
    }
    setBusy(true);
    try {
      await updateBusiness({
        business,
        actor: staff as UserRoleRecord,
        patch: {
          name: form.name.trim(),
          legal_name: form.legal_name.trim() || null,
          tin: form.tin.trim() || null,
          phone: form.phone.trim() || null,
          district: form.district.trim() || business.district,
          address: form.address.trim() || null,
          logo_emoji: form.logo_emoji.trim() || business.logo_emoji,
          // An upload is stored as a data URL; null means "show the symbol".
          logo_url: form.logo_url,
        },
      });
      if ((business.settings.receipt_footer ?? "") !== form.footer) {
        await setReceiptFooter({ business, actor: staff as UserRoleRecord, footer: form.footer.trim() });
      }
      await refresh();
      toast.success(t("settings.saved"));
      onDone();
    } catch (err) {
      toast.error(errText(err, t as never));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2.5 border-t bg-muted/20 p-3.5">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label htmlFor="biz-name">{t("settings.name")}</Label>
          <Input id="biz-name" value={form.name} onChange={set("name")} className="mt-1" />
        </div>
        <div>
          <Label htmlFor="biz-phone">{t("settings.phone")}</Label>
          <Input id="biz-phone" value={form.phone} onChange={set("phone")} inputMode="tel" className="mt-1" />
        </div>
        <div>
          <Label htmlFor="biz-district">{t("settings.district")}</Label>
          <Input id="biz-district" value={form.district} onChange={set("district")} className="mt-1" />
        </div>
        <div>
          <Label htmlFor="biz-tin">{t("settings.tin")}</Label>
          <Input id="biz-tin" value={form.tin} onChange={set("tin")} className="mt-1 uppercase" />
        </div>
        <div className="sm:col-span-2">
          <Label>{t("settings.category")}</Label>
          {/* Read-only on purpose: the twenty-one-trade picker above owns this.
              An eleven-value <select> here was a second, older answer to the
              same question, and it was the one shopkeepers kept meeting. */}
          <div className="mt-1 flex items-center gap-2 rounded-lg border bg-muted/40 px-2.5 py-2">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">
              {categoryName(readFeatureConfig(business).categoryId)}
            </span>
            <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t("settings.categoryHint")}
            </span>
          </div>
        </div>
        <div>
          <Label htmlFor="biz-legal">{t("settings.legalName")}</Label>
          <Input id="biz-legal" value={form.legal_name} onChange={set("legal_name")} className="mt-1" />
        </div>
        <div className="sm:col-span-2">
          <Label>{t("settings.logo")}</Label>
          <div className="mt-1">
            <LogoPicker
              id="biz-logo"
              emoji={form.logo_emoji}
              logoUrl={form.logo_url}
              onChange={({ logoEmoji, logoUrl }) =>
                setForm((f) => ({ ...f, logo_emoji: logoEmoji, logo_url: logoUrl }))
              }
            />
          </div>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="biz-address">{t("settings.address")}</Label>
          <Input id="biz-address" value={form.address} onChange={set("address")} className="mt-1" />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="biz-footer">{t("settings.receiptFooter")}</Label>
          <Input id="biz-footer" value={form.footer} onChange={set("footer")} className="mt-1" />
          <p className="mt-1 text-[10.5px] text-muted-foreground">{t("settings.receiptFooterHint")}</p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={busy} size="sm">
          {busy ? <Loader2 className="animate-spin" /> : <Check />}
          {t("settings.save")}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone} disabled={busy}>
          <X /> {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- branch */

export function AddBranchForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { business, branches, staff, refresh } = useSession();
  const [busy, setBusy] = React.useState(false);
  const [name, setName] = React.useState("");
  const [code, setCode] = React.useState("");
  const [address, setAddress] = React.useState("");

  async function save() {
    if (!business || !staff || name.trim().length < 2) return;
    setBusy(true);
    try {
      await addBranch({
        business,
        actor: staff as UserRoleRecord,
        branch: { name, code, address },
      });
      await refresh();
      toast.success(t("settings.branchAdded"), { description: name });
      setName("");
      setCode("");
      setAddress("");
      onDone();
    } catch (err) {
      toast.error(errText(err, t as never));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2.5 border-t bg-muted/20 p-3.5">
      <div className="grid gap-2.5 sm:grid-cols-3">
        <div>
          <Label htmlFor="br-name">{t("settings.branchName")}</Label>
          <Input id="br-name" value={name} onChange={(e) => setName(e.target.value)} className="mt-1" />
        </div>
        <div>
          <Label htmlFor="br-code">{t("settings.branchCode")}</Label>
          <Input
            id="br-code"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            maxLength={4}
            className="mt-1 uppercase"
          />
        </div>
        <div>
          <Label htmlFor="br-addr">{t("settings.address")}</Label>
          <Input id="br-addr" value={address} onChange={(e) => setAddress(e.target.value)} className="mt-1" />
        </div>
      </div>
      <p className="text-[10.5px] text-muted-foreground">
        {business
          ? t("settings.limitReached", { n: String(PLAN_META[business.plan].branchLimit ?? "∞") })
          : null}
      </p>
      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={busy || name.trim().length < 2} size="sm">
          {busy ? <Loader2 className="animate-spin" /> : <Plus />}
          {t("settings.addBranch")}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone} disabled={busy}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ staff */

/** Every role except the owner — a shop has one identity, not a role picker. */
const ASSIGNABLE_ROLES: Exclude<UserRole, "owner">[] = ["manager", "cashier", "stock_clerk", "auditor"];

export function AddStaffForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { business, branches, branch, staff, refresh } = useSession();
  const [busy, setBusy] = React.useState(false);
  const [fullName, setFullName] = React.useState("");
  const [phone, setPhone] = React.useState("+256");
  const [role, setRole] = React.useState<Exclude<UserRole, "owner">>("cashier");
  const [pin, setPin] = React.useState("");
  const [branchId, setBranchId] = React.useState(branch?.id ?? branches[0]?.id ?? "");

  async function save() {
    if (!business || !staff) return;
    setBusy(true);
    try {
      await addStaff({
        business,
        actor: staff as UserRoleRecord,
        staff: {
          fullName,
          phone,
          role,
          pin,
          // Only the counter roles belong to a single branch; a manager,
          // auditor or owner works across the shop.
          branchId: role === "cashier" || role === "stock_clerk" ? branchId : null,
        },
      });
      await refresh();
      toast.success(t("settings.staffAdded"), { description: `${fullName} · PIN ••${pin.slice(-2)}` });
      setFullName("");
      setPhone("+256");
      setPin("");
      onDone();
    } catch (err) {
      toast.error(errText(err, t as never));
    } finally {
      setBusy(false);
    }
  }

  const valid = fullName.trim().length >= 2 && phone.replace(/\D/g, "").length === 12 && /^\d{4}$/.test(pin);

  return (
    <div className="space-y-2.5 border-t bg-muted/20 p-3.5">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div>
          <Label htmlFor="st-name">{t("settings.staffName")}</Label>
          <Input id="st-name" value={fullName} onChange={(e) => setFullName(e.target.value)} className="mt-1" />
        </div>
        <div>
          <Label htmlFor="st-phone">{t("settings.phone")}</Label>
          <Input
            id="st-phone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            className="mt-1 tabular"
          />
        </div>
        <div>
          <Label htmlFor="st-role">{t("settings.role")}</Label>
          <select
            id="st-role"
            value={role}
            onChange={(e) => setRole(e.target.value as Exclude<UserRole, "owner">)}
            className="mt-1 h-10 w-full rounded-lg border border-input bg-field px-2.5 text-sm"
          >
            {ASSIGNABLE_ROLES.map((r) => (
              <option key={r} value={r}>
                {t(`role.${r}` as "role.cashier")}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="st-pin">{t("settings.pinHint")}</Label>
          <Input
            id="st-pin"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
            inputMode="numeric"
            className="mt-1 text-center tracking-[0.4em] tabular"
          />
        </div>
        {(role === "cashier" || role === "stock_clerk") && branches.length > 1 ? (
          <div className="sm:col-span-2">
            <Label htmlFor="st-branch">{t("settings.branch")}</Label>
            <select
              id="st-branch"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="mt-1 h-10 w-full rounded-lg border border-input bg-field px-2.5 text-sm"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={busy || !valid} size="sm">
          {busy ? <Loader2 className="animate-spin" /> : <Plus />}
          {t("settings.addStaff")}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone} disabled={busy}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- plan */

export function PlanCard() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branches } = useSession();
  if (!business) return null;

  const meta = PLAN_META[business.plan];
  const used = branches.length;
  const daysLeft = business.trial_ends_at
    ? Math.max(
        0,
        Math.ceil((new Date(business.trial_ends_at).getTime() - Date.now()) / 86_400_000),
      )
    : null;

  return (
    <div className="space-y-2 p-3.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-bold">{t(`plan.${business.plan}`)}</span>
            <Badge variant={business.plan_status === "active" ? "success" : business.plan_status === "trial" ? "brand" : "muted"} size="sm">
              {business.plan_status === "trial"
                ? daysLeft !== null
                  ? t("settings.daysLeft", { count: daysLeft })
                  : t("plan.trial")
                : t(`plan.${business.plan_status}` as "plan.active")}
            </Badge>
          </div>
          <div className="mt-0.5 text-[10.5px] text-muted-foreground">
            {business.plan === "starter"
              ? t("plan.starterBlurb")
              : business.plan === "growth"
                ? t("plan.growthBlurb")
                : t("plan.proBlurb")}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[13px] font-bold tabular">
            {meta.priceUgx === 0 ? t("plan.starter") : `${meta.priceUgx.toLocaleString("en-UG")}`}
          </div>
          {meta.priceUgx > 0 && (
            <div className="text-[9.5px] text-muted-foreground">{t("plan.perMonth")}</div>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between rounded-lg bg-muted/50 px-2.5 py-1.5 text-[10.5px]">
        <span className="text-muted-foreground">{t("plan.branches")}</span>
        <span className="font-bold tabular">
          {used} / {meta.branchLimit ?? t("plan.unlimited")}
        </span>
      </div>
      <div className="flex items-center gap-2 text-[10.5px] text-muted-foreground">
        <span>{t("plan.status")}</span>
        <span className="font-bold text-foreground">
          {business.plan_status === "active"
            ? t("plan.active")
            : business.plan_status === "past_due"
              ? t("plan.pastDue")
              : business.plan_status === "cancelled"
                ? t("plan.cancelled")
                : t("plan.trial")}
        </span>
        {business.plan_status === "active" ? (
          <Badge variant="muted" size="sm" className="ml-auto">
            {t("plan.current")}
          </Badge>
        ) : business.trial_ends_at ? (
          <span className="ml-auto">
            {t("plan.trialEnds", { date: fmt.date(business.trial_ends_at) })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ subscription */

/**
 * The platform side of "plan": what the shop pays, when it is due, how many
 * automated ebanja reminder SMS are left, and who signed them up.
 *
 * `PlanCard` above answers "what am I allowed to do". This card answers "what do
 * I owe and how do I pay it" — the two questions are different, which is why
 * they are different rows in the database.
 */
export function SubscriptionCard() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business } = useSession();
  const { access, subscription, pending } = usePlatform();
  const [renewOpen, setRenewOpen] = React.useState(false);

  const payments = useLiveQuery(
    async () => (business ? paymentHistory(business.id, 3) : []),
    [business?.id],
    [] as SubscriptionPayment[],
  );

  if (!business) return null;

  const status = access.subscription.status;
  const statusLabel =
    status === "active"
      ? t("platform.statusActive")
      : status === "trialing"
        ? t("platform.statusTrialing")
        : status === "past_due"
          ? t("platform.statusPastDue")
          : status === "suspended"
            ? t("platform.statusSuspended")
            : t("platform.statusUnlinked");

  const tier = access.subscription.tier;

  return (
    <div className="space-y-2 border-t p-3.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[12.5px] font-bold">
              {tier === "free_starter"
                ? t("platform.tierFree")
                : tier === "pro_shop"
                  ? t("platform.tierPro")
                  : tier === "enterprise_branch"
                    ? t("platform.tierEnterprise")
                    : t("platform.statusUnlinked")}
            </span>
            <Badge
              variant={status === "active" ? "success" : status === "suspended" ? "danger" : "warning"}
              size="sm"
            >
              {statusLabel}
            </Badge>
            {pending.length > 0 && (
              <Badge variant="muted" size="sm">{t("platform.pendingConfirm")}</Badge>
            )}
          </div>
          <div className="mt-0.5 text-[10.5px] text-muted-foreground">
            {subscription?.billing_cycle === "annual" ? t("platform.cycleAnnual") : t("platform.cycleMonthly")}
            {access.subscription.periodEndsAt
              ? ` · ${t("platform.periodEnds", { date: fmt.date(access.subscription.periodEndsAt) })}`
              : ""}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[12.5px] font-bold tabular">{ugx(subscription?.amount_ugx ?? 0)}</div>
          {access.subscription.balanceOwed > 0 && (
            <div className="text-[9.5px] font-semibold text-warning tabular">
              {t("platform.balanceShort", { amount: ugx(access.subscription.balanceOwed).replace(/^UGX\s?/, "") })}
            </div>
          )}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-2 text-[11px]">
        <div className="rounded-lg bg-muted/50 px-2.5 py-1.5">
          <dt className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
            {t("platform.smsLabel")}
          </dt>
          <dd className="mt-0.5 font-bold tabular">
            {access.subscription.smsCredits === null
              ? "—"
              : t("platform.smsLeft", { count: access.subscription.smsCredits })}
          </dd>
        </div>
        <div className="rounded-lg bg-muted/50 px-2.5 py-1.5">
          <dt className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
            {t("platform.agentLabel")}
          </dt>
          <dd className="mt-0.5 truncate font-bold">
            {access.subscription.agentCode ?? t("platform.agentNone")}
          </dd>
        </div>
      </dl>

      {payments.length > 0 && (
        <div className="space-y-1">
          <div className="text-[9.5px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
            {t("platform.history")}
          </div>
          {payments.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="min-w-0 truncate text-muted-foreground">
                {fmt.date(p.created_at)} ·{" "}
                {p.method === "mtn_momo"
                  ? t("platform.mtn")
                  : p.method === "airtel_money"
                    ? t("platform.airtel")
                    : p.method === "cash"
                      ? t("platform.cash")
                      : t("platform.bank")}
              </span>
              <span className="shrink-0 font-semibold tabular">{ugx(p.amount_ugx)}</span>
              <Badge variant={p.status === "confirmed" ? "success" : p.status === "failed" ? "danger" : "muted"} size="sm">
                {p.status === "confirmed"
                  ? t("platform.paidConfirmed")
                  : p.status === "failed"
                    ? t("platform.paidFailed")
                    : t("platform.paidPending")}
              </Badge>
            </div>
          ))}
        </div>
      )}

      <Button
        variant={access.state === "ok" ? "outline" : "brand"}
        size="sm"
        className="w-full"
        onClick={() => setRenewOpen(true)}
      >
        <HandCoins />
        {t("platform.renewNow")}
      </Button>

      <Dialog open={renewOpen} onOpenChange={setRenewOpen}>
        <DialogContent className="max-w-md p-0">
          <DialogHeader className="px-4 pt-4">
            <DialogTitle>{t("platform.renewTitle")}</DialogTitle>
            <DialogDescription>{t("platform.renewBody")}</DialogDescription>
          </DialogHeader>
          <div className="max-h-[70vh] overflow-y-auto">
            <RenewalPanel />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
