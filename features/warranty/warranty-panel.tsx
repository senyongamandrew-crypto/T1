"use client";

/**
 * The warranty register.
 *
 * A counter that sells phones is asked one question more often than any other:
 * "This one is faulty — is it still covered?" Answering it from memory is how a
 * shop honours a promise it never made, or refuses one it did. So the register
 * leads with the lookup — IMEI or the customer's phone — and shows the answer
 * the customer can be told: live or ended, how many days are left, and what the
 * policy actually promised.
 *
 * A claim is appended, never edited. REPLACED is the only expensive one: it takes
 * a unit off the shelf, parks the faulty phone in the Defective / RMA bin as
 * stock, and moves the remaining days onto the new IMEI — all behind a manager's
 * PIN, because it is the shop giving away a phone.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ShieldCheck, ShieldPlus, Sparkles, TriangleAlert, Wrench } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ManagerOverrideDialog } from "@/components/rbac/manager-override-dialog";
import {
  WarrantyError,
  addSuggestedPolicies,
  listPolicies,
  logClaim,
  recentWarranties,
  savePolicy,
  warrantyBySerial,
  warrantyStats,
  type WarrantyCtx,
  type WarrantyLookup,
} from "@/lib/db/warranty";
import type { Approval } from "@/lib/db/staff";
import type { WarrantyResolution, WarrantyStatus } from "@/types/domain";

const statusTone: Record<WarrantyStatus, "success" | "brand" | "muted" | "danger"> = {
  ACTIVE: "success",
  CLAIMED: "brand",
  EXPIRED: "muted",
  VOIDED: "danger",
};

const statusKey = (status: WarrantyStatus) =>
  status === "ACTIVE"
    ? ("warranty.statusActive" as const)
    : status === "CLAIMED"
      ? ("warranty.statusClaimed" as const)
      : status === "EXPIRED"
        ? ("warranty.statusExpired" as const)
        : ("warranty.statusVoided" as const);

export function WarrantyPanel() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role, can } = useSession();
  const canManage = can("settings.manage");

  const ctx: WarrantyCtx | null =
    business && branch && staff && role
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const stats = useLiveQuery(
    async () =>
      branch?.id
        ? warrantyStats(branch.id)
        : { active: 0, expiring: 0, expired: 0, claimed: 0, policies: 0 },
    [branch?.id],
    { active: 0, expiring: 0, expired: 0, claimed: 0, policies: 0 },
  );
  const records = useLiveQuery(
    async () => (branch?.id ? recentWarranties(branch.id, 25) : []),
    [branch?.id],
    [],
  );
  const policies = useLiveQuery(
    async () => (branch?.id ? listPolicies(branch.id) : []),
    [branch?.id],
    [],
  );

  const [policy, setPolicy] = React.useState({ name: "", days: "365", terms: "" });
  const [busy, setBusy] = React.useState(false);

  async function addSuggested() {
    if (!ctx) return;
    setBusy(true);
    try {
      const added = await addSuggestedPolicies(ctx);
      toast.success(t("warranty.policySaved"), { description: `${added.length}` });
    } catch (error) {
      toast.error(error instanceof WarrantyError ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function createPolicy(e: React.FormEvent) {
    e.preventDefault();
    if (!ctx) return;
    setBusy(true);
    try {
      await savePolicy({
        ctx,
        draft: {
          name: policy.name,
          duration_days: Math.round(Number(policy.days) || 0),
          coverage_terms: policy.terms,
          is_active: true,
        },
      });
      toast.success(t("warranty.policySaved"), { description: policy.name });
      setPolicy({ name: "", days: "365", terms: "" });
    } catch (error) {
      toast.error(error instanceof WarrantyError ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-4 gap-2">
        {[
          [t("warranty.statActive"), stats?.active ?? 0, "text-success"],
          [t("warranty.statExpiring"), stats?.expiring ?? 0, "text-warning"],
          [t("warranty.statClaimed"), stats?.claimed ?? 0, "text-muted-foreground"],
          [t("warranty.statPolicies"), stats?.policies ?? 0, "text-foreground"],
        ].map(([label, value, tone]) => (
          <div key={String(label)} className="hax-card p-2.5">
            <div className="text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
              {label}
            </div>
            <div className={cn("mt-0.5 font-display text-[18px] font-bold leading-none tabular", tone)}>
              {value}
            </div>
          </div>
        ))}
      </div>

      {(stats?.expiring ?? 0) > 0 ? (
        <p className="flex items-center gap-1.5 rounded-lg border border-warning/40 bg-warning/5 px-2.5 py-1.5 text-[10.5px] text-warning">
          <TriangleAlert className="size-3.5 shrink-0" />
          {t("warranty.expiringHint", { count: stats?.expiring ?? 0 })}
        </p>
      ) : null}

      <WarrantyLookup
        onLogged={() => undefined}
        emptyHint={t("warranty.emptyHint")}
      />

      <section className="hax-card p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-[13px] font-bold">{t("warranty.recent")}</h3>
        </div>
        {(records ?? []).length === 0 ? (
          <EmptyState icon={ShieldCheck} title={t("warranty.empty")} description={t("warranty.emptyHint")} />
        ) : (
          <ul className="mt-2 divide-y">
            {(records ?? []).map(({ record, status, daysLeft }) => (
              <li key={record.id} className="flex items-start gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-semibold">
                    {record.product_name}
                  </div>
                  <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                    {record.serial_imei}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    {record.customer_name ?? "—"} · {record.policy_name}
                  </div>
                  {record.replaced_by_imei ? (
                    <div className="truncate font-mono text-[10px] text-brand-ink">
                      {t("warranty.swapNote", { imei: record.replaced_by_imei })}
                    </div>
                  ) : null}
                </div>
                <div className="shrink-0 text-right">
                  <Badge variant={statusTone[status]} size="sm">
                    {t(statusKey(status))}
                  </Badge>
                  <div className="mt-0.5 text-[10px] text-muted-foreground tabular">
                    {status === "ACTIVE"
                      ? t("warranty.daysLeft", { days: daysLeft })
                      : fmt.date(record.end_date)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {canManage ? (
        <section className="hax-card space-y-2 p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-[13px] font-bold">{t("warranty.policies")}</h3>
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1"
              onClick={() => void addSuggested()}
              disabled={busy}
            >
              <Sparkles className="size-3.5" />
              {t("warranty.suggested")}
            </Button>
          </div>

          {(policies ?? []).length > 0 ? (
            <ul className="divide-y rounded-lg border">
              {(policies ?? []).map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-2 px-2.5 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-[12px] font-semibold">{row.name}</div>
                    <div className="truncate text-[10px] text-muted-foreground">
                      {row.coverage_terms || t("warranty.noTerms")}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-[11px] font-bold tabular">{t("warranty.policyDays", { days: row.duration_days })}</div>
                    <div className="text-[9.5px] text-muted-foreground">
                      {row.is_active ? t("warranty.policyActive") : t("warranty.policyOff")}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}

          <form onSubmit={createPolicy} className="grid gap-2 sm:grid-cols-2">
            <Label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("warranty.policyName")}
              </span>
              <Input
                value={policy.name}
                onChange={(e) => setPolicy((p) => ({ ...p, name: e.target.value }))}
                placeholder={t("warranty.newPolicy")}
                className="h-9"
              />
            </Label>
            <Label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("warranty.durationDays")}
              </span>
              <NumericInput
                value={policy.days === "" ? null : Number(policy.days)}
                min={1}
                emptyFallback={1}
                onValueChange={(next) => setPolicy((p) => ({ ...p, days: next == null ? "" : String(next) }))}
                className="h-9"
              />
            </Label>
            <Label className="block sm:col-span-2">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("warranty.coverageTerms")}
              </span>
              <Input
                value={policy.terms}
                onChange={(e) => setPolicy((p) => ({ ...p, terms: e.target.value }))}
                className="h-9"
              />
            </Label>
            <Button
              type="submit"
              size="sm"
              className="gap-1 sm:col-span-2"
              disabled={busy || policy.name.trim().length < 3}
            >
              <ShieldPlus className="size-3.5" />
              {t("warranty.addPolicy")}
            </Button>
          </form>
        </section>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Lookup + claim                                                             */
/* -------------------------------------------------------------------------- */

/** The lookup itself — shared by the Operations tab and the till's modal. */
export function WarrantyLookup({
  onLogged,
  emptyHint,
}: {
  onLogged?: (result: { serial: string }) => void;
  emptyHint?: string;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role } = useSession();
  const [query, setQuery] = React.useState("");
  const [found, setFound] = React.useState<WarrantyLookup[] | null>(null);
  const [searching, setSearching] = React.useState(false);
  const [claimOn, setClaimOn] = React.useState<WarrantyLookup | null>(null);

  const ctx: WarrantyCtx | null =
    business && branch && staff && role
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    if (!business || !branch) return;
    const raw = query.trim();
    if (raw.length < 4) {
      setFound([]);
      return;
    }
    setSearching(true);
    try {
      const digits = raw.replace(/[^\d]/g, "");
      const bySerial = await warrantyBySerial({ businessId: business.id, serial: raw });
      if (bySerial && bySerial.record.branch_id === branch.id) {
        setFound([bySerial]);
        return;
      }
      // A phone number is not indexed — a branch holds a few hundred promises, so
      // one pass over its live rows is cheaper than a second index that can drift.
      const live = await recentWarranties(branch.id, 500);
      const matches = live.filter(({ record }) => {
        const phone = (record.customer_phone ?? "").replace(/[^\d]/g, "");
        return digits.length >= 7 && phone.endsWith(digits.slice(-9));
      });
      setFound(matches);
    } finally {
      setSearching(false);
    }
  }

  return (
    <section className="hax-card space-y-2 p-3">
      <div className="flex items-center gap-1.5">
        <ShieldCheck className="size-4 text-brand-ink" />
        <h3 className="font-display text-[13px] font-bold">{t("warranty.title")}</h3>
      </div>
      <form onSubmit={search} className="flex items-center gap-2">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("warranty.lookupPlaceholder")}
          aria-label={t("warranty.lookup")}
          autoComplete="off"
          className="h-10 font-mono text-[12px]"
        />
        <Button type="submit" size="sm" className="h-10 shrink-0" disabled={searching || query.trim().length < 4}>
          {t("warranty.search")}
        </Button>
      </form>

      {found !== null ? (
        found.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-[11.5px] text-muted-foreground">
            {t("warranty.notFound")}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {found.map((lookup) => (
              <li key={lookup.record.id} className="rounded-lg border p-2.5">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-semibold">{lookup.record.product_name}</div>
                    <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                      {lookup.record.serial_imei}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {lookup.record.customer_name ?? "—"} ·{" "}
                      {lookup.record.customer_phone
                        ? `${lookup.record.customer_phone} (${t("warranty.byPhone")})`
                        : ""}
                    </div>
                    <div className="mt-0.5 text-[10.5px]">
                      {t("warranty.covers", { terms: lookup.record.policy_name })}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {t("warranty.boughtOn", {
                        date: fmt.date(lookup.record.start_date),
                        receipt: lookup.record.receipt_no ?? "—",
                      })}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <Badge variant={statusTone[lookup.status]} size="sm">
                      {t(statusKey(lookup.status))}
                    </Badge>
                    <div className="mt-0.5 text-[10px] text-muted-foreground tabular">
                      {lookup.status === "ACTIVE"
                        ? t("warranty.daysLeft", { days: lookup.daysLeft })
                        : t("warranty.endedOn", { date: fmt.date(lookup.record.end_date) })}
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <Button
                    size="sm"
                    className="h-8 gap-1"
                    disabled={lookup.status !== "ACTIVE"}
                    onClick={() => setClaimOn(lookup)}
                  >
                    <Wrench className="size-3.5" />
                    {t("warranty.claim")}
                  </Button>
                  <span className="text-[10px] text-muted-foreground">
                    {lookup.record.claim_history.length
                      ? t("warranty.claims", { count: lookup.record.claim_history.length })
                      : t("warranty.noClaims")}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )
      ) : emptyHint ? (
        <p className="text-[10.5px] leading-snug text-muted-foreground">{emptyHint}</p>
      ) : null}

      {ctx ? (
        <ClaimDialog
          ctx={ctx}
          lookup={claimOn}
          onOpenChange={(open) => !open && setClaimOn(null)}
          onLogged={(result) => {
            toast.success(t("warranty.claimSaved"), {
              description: result.replacement
                ? `${t("warranty.swapped", {
                    days: Math.max(
                      0,
                      Math.ceil(
                        (new Date(result.replacement.end_date).getTime() - Date.now()) / 86_400_000,
                      ),
                    ),
                  })} · ${t("warranty.defectiveBin")}`
                : result.record.claim_history.at(-1)?.issue_reported,
            });
            onLogged?.({ serial: result.record.serial_imei });
            setClaimOn(null);
          }}
        />
      ) : null}
    </section>
  );
}

function ClaimDialog({
  ctx,
  lookup,
  onOpenChange,
  onLogged,
}: {
  ctx: WarrantyCtx;
  lookup: WarrantyLookup | null;
  onOpenChange: (open: boolean) => void;
  onLogged: (result: {
    record: Awaited<ReturnType<typeof logClaim>>["record"];
    replacement: Awaited<ReturnType<typeof logClaim>>["replacement"];
  }) => void;
}) {
  const { t } = useI18n();
  const [issue, setIssue] = React.useState("");
  const [resolution, setResolution] = React.useState<WarrantyResolution>("REPAIRED");
  const [replacement, setReplacement] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [pinOn, setPinOn] = React.useState(false);

  React.useEffect(() => {
    if (!lookup) return;
    setIssue("");
    setResolution("REPAIRED");
    setReplacement("");
    setBusy(false);
  }, [lookup?.record.id]);

  if (!lookup) return null;

  const needsPin = resolution === "REPLACED";

  async function submit(approval: Approval | null) {
    if (!lookup) return;
    setBusy(true);
    try {
      const result = await logClaim({
        ctx,
        record: lookup.record,
        draft: {
          issue_reported: issue,
          resolution,
          replacement_imei: resolution === "REPLACED" ? replacement : null,
        },
        approval,
      });
      onLogged(result);
    } catch (error) {
      toast.error(error instanceof WarrantyError ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog open={Boolean(lookup)} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wrench className="size-4" />
              {t("warranty.claimTitle")}
            </DialogTitle>
            <DialogDescription>
              {lookup.record.product_name} · <span className="font-mono">{lookup.record.serial_imei}</span>
              <span className="mt-1 block text-[10.5px]">{t("warranty.claimHint")}</span>
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("warranty.issue")}
              </span>
              <Input
                value={issue}
                onChange={(e) => setIssue(e.target.value)}
                placeholder={t("warranty.issuePlaceholder")}
                className="h-10"
              />
            </Label>

            <div>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("warranty.resolution")}
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {(["REPAIRED", "REPLACED", "REJECTED"] as WarrantyResolution[]).map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setResolution(value)}
                    className={cn(
                      "h-9 rounded-lg border text-[11px] font-semibold",
                      resolution === value
                        ? "border-brand bg-brand-soft text-brand-ink"
                        : "bg-card text-muted-foreground",
                    )}
                  >
                    {value === "REPAIRED"
                      ? t("warranty.repaired")
                      : value === "REPLACED"
                        ? t("warranty.replaced")
                        : t("warranty.claimRejected")}
                  </button>
                ))}
              </div>
            </div>

            {needsPin ? (
              <Label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("warranty.replacementImei")}
                </span>
                <Input
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                  placeholder={t("warranty.serialPlaceholder")}
                  autoComplete="off"
                  className="h-10 font-mono text-[11.5px] uppercase"
                />
                <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
                  {t("warranty.replacementHint")}
                </p>
              </Label>
            ) : null}

            {lookup.record.claim_history.length > 0 ? (
              <div className="rounded-lg border bg-muted/30 p-2">
                <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("warranty.recentClaims")}
                </div>
                <ul className="mt-1 space-y-0.5">
                  {lookup.record.claim_history.slice(-3).reverse().map((entry) => (
                    <li key={entry.id} className="truncate text-[10.5px] text-muted-foreground">
                      {entry.issue_reported} · {entry.resolution.toLowerCase()}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <Button
              className="w-full gap-1.5"
              disabled={busy || issue.trim().length < 5 || (needsPin && replacement.replace(/[^0-9A-Za-z]/g, "").length < 6)}
              onClick={() => {
                if (needsPin) setPinOn(true);
                else void submit(null);
              }}
            >
              {needsPin ? t("tradeIn.accept") : t("warranty.claim")}
            </Button>
            {issue.trim().length < 5 ? (
              <p className="text-[10px] text-muted-foreground">{t("warranty.claimNeedsIssue")}</p>
            ) : needsPin && replacement.replace(/[^0-9A-Za-z]/g, "").length < 6 ? (
              <p className="text-[10px] text-muted-foreground">{t("warranty.replacementNeeded")}</p>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      {needsPin ? (
        <ManagerOverrideDialog
          open={pinOn}
          onOpenChange={setPinOn}
          permission="stock.adjust"
          title={t("warranty.replaced")}
          detail={`${lookup.record.product_name} · ${lookup.record.serial_imei} → ${replacement}`}
          reason={t("warranty.claimTitle")}
          onApproved={async (approval) => {
            setPinOn(false);
            await submit(approval);
          }}
        />
      ) : null}
    </>
  );
}

/** The till's modal: the same lookup, in a sheet the cashier can open mid-sale. */
export function WarrantyLookupDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4" />
            {t("warranty.title")}
          </DialogTitle>
          <DialogDescription>{t("warranty.subtitle")}</DialogDescription>
        </DialogHeader>
        <WarrantyLookup onLogged={() => undefined} />
      </DialogContent>
    </Dialog>
  );
}
