"use client";

/**
 * Tax rules — the configuration half of the module.
 *
 * A rule says: this class and rate apply to this scope, between these dates. The
 * three scopes exist because that is how shops actually differ: one default for
 * the business, an override for a category (agro-inputs are zero-rated, most
 * medicines are exempt), and the rare single-product exception.
 *
 * Nothing here edits a rule in place. Adding a rate closes the previous window the
 * day before the new one starts, which is what keeps a March receipt reporting
 * March's VAT in September. Ending a rule closes its window; it never deletes the
 * rule the ledger points at.
 */
import * as React from "react";
import { toast } from "sonner";
import { useLiveQuery } from "dexie-react-hooks";
import { CircleAlert, Plus, ShieldCheck, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { getDb } from "@/lib/db";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Section } from "@/components/shared/section";
import { createTaxRule, endTaxRule, seedDefaultTaxRule, TaxError, type TaxCtx } from "@/lib/db/tax";
import { STANDARD_VAT_RATE, TAX_CLASSES, toDay, type TaxBasis, type TaxClass, type TaxScope } from "@/lib/tax/engine";
import type { GrowthData } from "./use-growth-data";

const CLASS_LABEL: Record<TaxClass, string> = {
  standard: "Standard",
  zero_rated: "Zero-rated",
  exempt: "Exempt",
};

const today = () => toDay(new Date()) ?? "";

export function TaxRulesPanel({ data }: { data: GrowthData }) {
  const { t } = useI18n();
  const { branch, staff, role, can } = useSession();
  const canConfigure = can("tax.configure");

  const catalog = useLiveQuery(async () => {
    const businessId = data.business?.id;
    if (!businessId) return { categories: [], products: [] };
    const db = getDb();
    const [categories, products] = await Promise.all([
      db.categories.where("business_id").equals(businessId).toArray(),
      db.products.where("business_id").equals(businessId).toArray(),
    ]);
    return {
      categories: categories
        .filter((c) => c.deleted_at === null)
        .sort((a, b) => a.sort_order - b.sort_order),
      products: products
        .filter((p) => p.deleted_at === null)
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }, [data.business?.id]);

  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [name, setName] = React.useState("");
  const [scope, setScope] = React.useState<TaxScope>("business");
  const [scopeId, setScopeId] = React.useState("");
  const [taxClass, setTaxClass] = React.useState<TaxClass>("standard");
  const [rate, setRate] = React.useState(String(STANDARD_VAT_RATE));
  const [basis, setBasis] = React.useState<TaxBasis>("inclusive");
  const [from, setFrom] = React.useState(today());

  const ctx: TaxCtx | null =
    data.business && branch && staff
      ? {
          business_id: data.business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role,
        }
      : null;

  const reset = () => {
    setName("");
    setScope("business");
    setScopeId("");
    setTaxClass("standard");
    setRate(String(STANDARD_VAT_RATE));
    setBasis("inclusive");
    setFrom(today());
    setOpen(false);
  };

  async function save() {
    if (!ctx) return;
    setBusy(true);
    try {
      await createTaxRule({
        ctx,
        input: {
          name,
          scope,
          scope_id: scope === "business" ? null : scopeId || null,
          tax_class: taxClass,
          rate: Number(rate.replace(/[^\d.]/g, "")) || 0,
          basis,
          effective_from: from,
        },
      });
      toast.success(t("tax.ruleSaved"), { description: name });
      reset();
    } catch (err) {
      toast.error(err instanceof TaxError ? err.message : t("tax.ruleFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function seed() {
    if (!ctx) return;
    setBusy(true);
    try {
      await seedDefaultTaxRule(ctx);
      toast.success(t("tax.seeded"));
    } catch (err) {
      toast.error(err instanceof TaxError ? err.message : t("tax.ruleFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function end(ruleId: string) {
    if (!ctx) return;
    setBusy(true);
    try {
      await endTaxRule({ ctx, ruleId, effectiveTo: today(), reason: "Ended from the tax tab" });
      toast.success(t("tax.ruleEnded"));
    } catch (err) {
      toast.error(err instanceof TaxError ? err.message : t("tax.ruleFailed"));
    } finally {
      setBusy(false);
    }
  }

  const label = (rule: GrowthData["taxRules"][number]) => {
    if (rule.scope === "business") return t("tax.scopeBusiness");
    if (rule.scope === "category")
      return catalog?.categories.find((c) => c.id === rule.scope_id)?.name ?? t("tax.scopeCategory");
    return catalog?.products.find((p) => p.id === rule.scope_id)?.name ?? "—";
  };

  const scopeOptions =
    scope === "category" ? (catalog?.categories ?? []) : scope === "product" ? (catalog?.products ?? []) : [];

  return (
    <Section
      title={t("tax.rulesTitle")}
      action={`${data.taxRules.filter((r) => r.is_active && r.effective_to === null).length} ${t("tax.live")}`}
    >
      {data.taxRules.length === 0 ? (
        <div className="rounded-lg border border-dashed p-3">
          <p className="flex items-start gap-1.5 text-[11.5px] font-semibold leading-snug">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
            {t("tax.noRules")}
          </p>
          <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("tax.noRulesHint")}</p>
          {canConfigure && (
            <Button size="sm" className="mt-2" onClick={seed} disabled={busy}>
              <ShieldCheck /> {t("tax.seedDefault", { rate: STANDARD_VAT_RATE })}
            </Button>
          )}
        </div>
      ) : (
        <ul className="space-y-1.5">
          {data.taxRules.map((rule) => {
            const live = rule.is_active && rule.effective_to === null;
            return (
              <li key={rule.id} className="rounded-lg border p-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-bold leading-tight">{rule.name}</p>
                    <p className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                      {label(rule)} · {rule.effective_from}
                      {rule.effective_to ? ` → ${rule.effective_to}` : ` → ${t("tax.openEnded")}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Badge variant={live ? "brand" : "muted"} size="sm">
                      {CLASS_LABEL[rule.tax_class]}
                      {rule.tax_class === "standard" ? ` ${rule.rate}%` : ""}
                    </Badge>
                    {live && canConfigure && (
                      <button
                        type="button"
                        onClick={() => end(rule.id)}
                        disabled={busy}
                        aria-label={t("tax.endRule")}
                        className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <p className="mt-1 text-[10px] text-muted-foreground">
                  {rule.basis === "inclusive" ? t("tax.inclusive") : t("tax.exclusive")}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      {canConfigure && !open && (
        <Button variant="outline" size="sm" className="mt-2 w-full" onClick={() => setOpen(true)}>
          <Plus /> {t("tax.addRule")}
        </Button>
      )}

      {canConfigure && open && (
        <div className="mt-2 space-y-2 rounded-lg border bg-muted/30 p-2">
          <label className="block">
            <Label className="text-[10px] uppercase tracking-wide">{t("tax.ruleName")}</Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("tax.ruleNameHint")}
              className="h-10 text-[13px]"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <Label className="text-[10px] uppercase tracking-wide">{t("tax.scope")}</Label>
              <select
                value={scope}
                onChange={(e) => {
                  setScope(e.target.value as TaxScope);
                  setScopeId("");
                }}
                className="h-10 w-full rounded-lg border border-input bg-card px-2 text-[12px] font-medium"
              >
                <option value="business">{t("tax.scopeBusiness")}</option>
                <option value="category">{t("tax.scopeCategory")}</option>
                <option value="product">{t("tax.scopeProduct")}</option>
              </select>
            </label>
            <label className="block">
              <Label className="text-[10px] uppercase tracking-wide">{t("tax.class")}</Label>
              <select
                value={taxClass}
                onChange={(e) => setTaxClass(e.target.value as TaxClass)}
                className="h-10 w-full rounded-lg border border-input bg-card px-2 text-[12px] font-medium"
              >
                {TAX_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {CLASS_LABEL[c]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {scope !== "business" && (
            <label className="block">
              <Label className="text-[10px] uppercase tracking-wide">
                {scope === "category" ? t("tax.scopeCategory") : t("tax.scopeProduct")}
              </Label>
              <select
                value={scopeId}
                onChange={(e) => setScopeId(e.target.value)}
                className="h-10 w-full rounded-lg border border-input bg-card px-2 text-[12px] font-medium"
              >
                <option value="">—</option>
                {scopeOptions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {"name" in item ? item.name : ""}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <Label className="text-[10px] uppercase tracking-wide">{t("tax.rate")}</Label>
              <Input
                inputMode="decimal"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                disabled={taxClass !== "standard"}
                className="h-10 text-[13px]"
              />
            </label>
            <label className="block">
              <Label className="text-[10px] uppercase tracking-wide">{t("tax.basis")}</Label>
              <select
                value={basis}
                onChange={(e) => setBasis(e.target.value as TaxBasis)}
                className="h-10 w-full rounded-lg border border-input bg-card px-2 text-[12px] font-medium"
              >
                <option value="inclusive">{t("tax.inclusive")}</option>
                <option value="exclusive">{t("tax.exclusive")}</option>
              </select>
            </label>
          </div>

          <label className="block">
            <Label className="text-[10px] uppercase tracking-wide">{t("tax.starts")}</Label>
            <Input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="h-10 text-[13px]"
            />
          </label>

          <p className="text-[10px] leading-snug text-muted-foreground">
            {basis === "inclusive"
              ? `${t("tax.inclusiveHint")} ${ugx(Math.round((1000 * Number(rate || 0)) / (100 + Number(rate || 0))))} / 1,000`
              : t("tax.exclusiveHint")}
          </p>

          <div className={cn("flex gap-2")}>
            <Button variant="outline" size="sm" className="flex-1" onClick={reset} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" className="flex-1" onClick={save} disabled={busy || !name.trim()}>
              {t("tax.saveRule")}
            </Button>
          </div>
        </div>
      )}

      {!canConfigure && <p className="mt-1 text-[10px] italic text-muted-foreground">{t("tax.configDenied")}</p>}
    </Section>
  );
}
