"use client";

/**
 * Settings → Per-page & per-minute pricing.
 *
 * A print shop's price list is not a sticker: it is a ladder of breaks, two
 * modifiers, a floor and a rounding step — and, for the cyber café half, a
 * minute rate. This card is where a manager writes that down once, so the
 * calculator and the station board never have to guess.
 *
 * Two rules the form enforces rather than warns about:
 *   · the till product must be a **service** (stock off), because a page is not
 *     a box on a shelf;
 *   · a consumable must be **stock** (the ream is), because a print job's paper
 *     has to leave a real shelf count.
 *
 * Retiring a price list is `is_active: false`, never a delete: past bills quote
 * the price they were charged, and a stopped session keeps its own snapshot.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Loader2, Plus, Printer, Timer, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  METERED_LIMITS,
  ROUNDING_STEPS,
  priceMetered,
  serviceProblem,
} from "@/lib/metered/pricing";
import {
  MeteredError,
  defaultTiers,
  listMeteredServices,
  retireMeteredService,
  saveMeteredService,
  type MeteredCtx,
  type MeteredServiceDraft,
} from "@/lib/db/metered";
import type { MeteredBillingMode, MeteredService, Product } from "@/types/domain";

const BILLING_MODES: MeteredBillingMode[] = ["PER_UNIT_TIERED", "PER_MINUTE"];

/** A blank draft for a new price list, in the shop's money. */
function emptyDraft(mode: MeteredBillingMode): MeteredServiceDraft {
  return {
    name: "",
    product_id: "",
    billing_mode: mode,
    base_rate_ugx: 200,
    min_charge_ugx: 500,
    rounding_step: 100,
    tiers: defaultTiers(200),
    colour_uplift_pct: 100,
    a3_uplift_pct: 100,
    rate_per_minute_ugx: 1_000,
    consumable_links: [],
    is_active: true,
  };
}

function toDraft(service: MeteredService): MeteredServiceDraft {
  return {
    name: service.name,
    product_id: service.product_id,
    billing_mode: service.billing_mode,
    base_rate_ugx: service.base_rate_ugx,
    min_charge_ugx: service.min_charge_ugx,
    rounding_step: service.rounding_step,
    tiers: service.tiers.map((tier) => ({ ...tier })),
    colour_uplift_pct: service.colour_uplift_pct,
    a3_uplift_pct: service.a3_uplift_pct,
    rate_per_minute_ugx: service.rate_per_minute_ugx,
    consumable_links: service.consumable_links.map((link) => ({ ...link })),
    is_active: service.is_active,
  };
}

export function MeteredPriceListCard() {
  const { t } = useI18n();
  const { business, branch, staff, role, can } = useSession();
  const on = useFeature("metered_services");
  const canManage = can("settings.manage") && can("stock.adjust");

  const services = useLiveQuery(
    async () => (branch?.id ? listMeteredServices(branch.id) : []),
    [branch?.id],
  );
  const products = useLiveQuery(
    async () =>
      business?.id
        ? (await getDb().products.where("business_id").equals(business.id).toArray())
            .filter((row) => row.deleted_at === null && row.is_active)
            .sort((a, b) => a.name.localeCompare(b.name))
        : [],
    [business?.id],
  );

  const [editing, setEditing] = React.useState<MeteredService | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [draft, setDraft] = React.useState<MeteredServiceDraft>(() => emptyDraft("PER_UNIT_TIERED"));
  const [saving, setSaving] = React.useState(false);

  const byId = React.useMemo(() => new Map((products ?? []).map((p) => [p.id, p])), [products]);
  const serviceProducts = React.useMemo(
    () => (products ?? []).filter((p) => !p.track_stock),
    [products],
  );
  const stockProducts = React.useMemo(
    () => (products ?? []).filter((p) => p.track_stock),
    [products],
  );

  if (!on) return null;

  const ctx: MeteredCtx | null =
    business && branch && staff
      ? {
          business_id: business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role,
        }
      : null;

  const open = creating || Boolean(editing);

  const startNew = () => {
    setEditing(null);
    setDraft(emptyDraft("PER_UNIT_TIERED"));
    setCreating(true);
  };

  const startEdit = (service: MeteredService) => {
    setEditing(service);
    setDraft(toDraft(service));
    setCreating(true);
  };

  const close = () => {
    setCreating(false);
    setEditing(null);
  };

  const patch = (next: Partial<MeteredServiceDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  const problem = serviceProblem(draft);

  const save = async () => {
    if (!ctx) return;
    setSaving(true);
    try {
      await saveMeteredService({ ctx, serviceId: editing?.id ?? null, draft });
      toast.success(t("metered.saved"));
      close();
    } catch (error) {
      toast.error(error instanceof MeteredError ? error.message : t("metered.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const retire = async (service: MeteredService) => {
    if (!ctx) return;
    try {
      await retireMeteredService({ ctx, serviceId: service.id });
      toast.success(t("metered.retired"));
    } catch (error) {
      toast.error(error instanceof MeteredError ? error.message : t("metered.saveFailed"));
    }
  };

  const preview =
    draft.product_id && !problem
      ? priceMetered(
          {
            base_rate_ugx: draft.base_rate_ugx,
            min_charge_ugx: draft.min_charge_ugx,
            rounding_step: draft.rounding_step,
            tiers: draft.tiers,
            colour_uplift_pct: draft.colour_uplift_pct,
            a3_uplift_pct: draft.a3_uplift_pct,
            consumable_links: draft.consumable_links,
          },
          { pages: 10, colour: true, duplex: false, paper: "A4" },
        )
      : null;

  return (
    <section className="rounded-xl border bg-card p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold leading-tight">
            <Printer className="size-4 text-muted-foreground" aria-hidden />
            {t("metered.settingsTitle")}
          </h2>
          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
            {t("metered.settingsHint")}
          </p>
        </div>
        {canManage ? (
          <Button size="sm" variant="outline" onClick={startNew} className="shrink-0">
            <Plus className="size-3.5" aria-hidden />
            {t("metered.new")}
          </Button>
        ) : null}
      </div>

      {services === undefined ? (
        <div className="mt-3 space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : services.length === 0 ? (
        <p className="mt-2 text-[11px] text-muted-foreground">{t("metered.emptyLists")}</p>
      ) : (
        <ul className="mt-2 divide-y rounded-lg border">
          {services.map((service) => (
            <li key={service.id} className="flex flex-wrap items-center gap-2 p-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[12.5px] font-semibold">{service.name}</span>
                  <Badge variant={service.is_active ? "success" : "muted"}>
                    {service.is_active ? t("metered.active") : t("metered.inactive")}
                  </Badge>
                </div>
                <div className="mt-0.5 text-[10.5px] text-muted-foreground">
                  {service.billing_mode === "PER_MINUTE" ? (
                    <>
                      <Timer className="mr-1 inline size-3" aria-hidden />
                      {t("metered.perMinuteShort", { rate: ugx(service.rate_per_minute_ugx) })}
                    </>
                  ) : (
                    t("metered.perPageShort", {
                      rate: ugx(service.base_rate_ugx),
                      floor: ugx(service.min_charge_ugx),
                    })
                  )}
                  {service.tiers.length > 0
                    ? ` · ${t("metered.tierCount", { count: service.tiers.length })}`
                    : ""}
                  {service.consumable_links.length > 0
                    ? ` · ${t("metered.consumableCount", { count: service.consumable_links.length })}`
                    : ""}
                </div>
              </div>
              {canManage ? (
                <div className="flex shrink-0 items-center gap-1">
                  <Button size="sm" variant="outline" onClick={() => startEdit(service)}>
                    {t("metered.edit")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => retire(service)}
                    disabled={!service.is_active}
                  >
                    {t("metered.retire")}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={open} onOpenChange={(value) => !value && close()}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editing ? t("metered.editTitle") : t("metered.new")}</DialogTitle>
            <DialogDescription>{t("metered.formHint")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="metered-name">{t("metered.name")}</Label>
                <Input
                  id="metered-name"
                  value={draft.name}
                  maxLength={METERED_LIMITS.maxNameLength}
                  onChange={(event) => patch({ name: event.target.value })}
                  placeholder="Photocopy A4"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="metered-product">{t("metered.product")}</Label>
                <select
                  id="metered-product"
                  value={draft.product_id}
                  onChange={(event) => patch({ product_id: event.target.value })}
                  className="h-9 w-full rounded-lg border bg-background px-2 text-[12px]"
                >
                  <option value="">{t("metered.pickProduct")}</option>
                  {serviceProducts.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name}
                    </option>
                  ))}
                </select>
                <p className="text-[10px] leading-snug text-muted-foreground">
                  {serviceProducts.length === 0 ? t("metered.noProducts") : t("metered.productHint")}
                </p>
              </div>
            </div>

            <div className="flex gap-1.5">
              {BILLING_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() =>
                    patch({
                      billing_mode: mode,
                      tiers: mode === "PER_MINUTE" ? [] : draft.tiers,
                    })
                  }
                  className={cn(
                    "flex-1 rounded-md border px-2 py-1.5 text-[11.5px] font-semibold",
                    draft.billing_mode === mode
                      ? "border-brand bg-brand-soft text-brand-ink"
                      : "text-muted-foreground",
                  )}
                >
                  {mode === "PER_MINUTE" ? t("metered.modeMinute") : t("metered.modeUnit")}
                </button>
              ))}
            </div>

            {draft.billing_mode === "PER_MINUTE" ? (
              <div className="grid gap-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="metered-rate">{t("metered.ratePerMinute")}</Label>
                  <Input
                    id="metered-rate"
                    type="number"
                    inputMode="numeric"
                    value={draft.rate_per_minute_ugx}
                    onChange={(event) =>
                      patch({ rate_per_minute_ugx: Number(event.target.value) || 0 })
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="metered-min">{t("metered.minCharge")}</Label>
                  <Input
                    id="metered-min"
                    type="number"
                    inputMode="numeric"
                    value={draft.min_charge_ugx}
                    onChange={(event) => patch({ min_charge_ugx: Number(event.target.value) || 0 })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="metered-step">{t("metered.roundingStep")}</Label>
                  <select
                    id="metered-step"
                    value={draft.rounding_step}
                    onChange={(event) => patch({ rounding_step: Number(event.target.value) })}
                    className="h-9 w-full rounded-lg border bg-background px-2 text-[12px]"
                  >
                    {ROUNDING_STEPS.map((step) => (
                      <option key={step} value={step}>
                        {step}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <>
                <div className="grid gap-2 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor="metered-base">{t("metered.baseRate")}</Label>
                    <Input
                      id="metered-base"
                      type="number"
                      inputMode="numeric"
                      value={draft.base_rate_ugx}
                      onChange={(event) => patch({ base_rate_ugx: Number(event.target.value) || 0 })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="metered-min">{t("metered.minCharge")}</Label>
                    <Input
                      id="metered-min"
                      type="number"
                      inputMode="numeric"
                      value={draft.min_charge_ugx}
                      onChange={(event) => patch({ min_charge_ugx: Number(event.target.value) || 0 })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="metered-step">{t("metered.roundingStep")}</Label>
                    <select
                      id="metered-step"
                      value={draft.rounding_step}
                      onChange={(event) => patch({ rounding_step: Number(event.target.value) })}
                      className="h-9 w-full rounded-lg border bg-background px-2 text-[12px]"
                    >
                      {ROUNDING_STEPS.map((step) => (
                        <option key={step} value={step}>
                          {step}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="metered-colour">{t("metered.colourUplift")}</Label>
                    <Input
                      id="metered-colour"
                      type="number"
                      inputMode="numeric"
                      value={draft.colour_uplift_pct}
                      onChange={(event) =>
                        patch({ colour_uplift_pct: Number(event.target.value) || 0 })
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="metered-a3">{t("metered.a3Uplift")}</Label>
                    <Input
                      id="metered-a3"
                      type="number"
                      inputMode="numeric"
                      value={draft.a3_uplift_pct}
                      onChange={(event) => patch({ a3_uplift_pct: Number(event.target.value) || 0 })}
                    />
                  </div>
                </div>

                {/* Tiers ---------------------------------------------------- */}
                <div className="space-y-1.5">
                  <Label>{t("metered.tiers")}</Label>
                  <p className="text-[10px] leading-snug text-muted-foreground">
                    {t("metered.tiersHint")}
                  </p>
                  {draft.tiers.map((tier, index) => (
                    <div key={index} className="flex items-center gap-1.5">
                      <span className="w-14 shrink-0 text-[10.5px] text-muted-foreground">
                        {t("metered.tierFrom")}
                      </span>
                      <Input
                        type="number"
                        inputMode="numeric"
                        aria-label={t("metered.tierMin")}
                        value={tier.min_qty}
                        onChange={(event) =>
                          patch({
                            tiers: draft.tiers.map((row, i) =>
                              i === index ? { ...row, min_qty: Number(event.target.value) || 0 } : row,
                            ),
                          })
                        }
                        className="h-8 w-20 text-[12px]"
                      />
                      <span className="text-[10.5px] text-muted-foreground">
                        {t("metered.tierRate")}
                      </span>
                      <Input
                        type="number"
                        inputMode="numeric"
                        aria-label={t("metered.tierRate")}
                        value={tier.unit_rate_ugx}
                        onChange={(event) =>
                          patch({
                            tiers: draft.tiers.map((row, i) =>
                              i === index
                                ? { ...row, unit_rate_ugx: Number(event.target.value) || 0 }
                                : row,
                            ),
                          })
                        }
                        className="h-8 w-24 text-[12px]"
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("common.remove")}
                        onClick={() => patch({ tiers: draft.tiers.filter((_, i) => i !== index) })}
                      >
                        <X className="size-3" aria-hidden />
                      </Button>
                    </div>
                  ))}
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={draft.tiers.length >= METERED_LIMITS.maxTiers}
                      onClick={() =>
                        patch({
                          tiers: [
                            ...draft.tiers,
                            { min_qty: 500, unit_rate_ugx: Math.max(1, Math.round(draft.base_rate_ugx / 2)) },
                          ],
                        })
                      }
                    >
                      <Plus className="size-3" aria-hidden />
                      {t("metered.addTier")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => patch({ tiers: defaultTiers(draft.base_rate_ugx) })}
                    >
                      {t("metered.suggestTiers")}
                    </Button>
                  </div>
                </div>

                {/* Consumables ---------------------------------------------- */}
                <div className="space-y-1.5">
                  <Label>{t("metered.consumables")}</Label>
                  <p className="text-[10px] leading-snug text-muted-foreground">
                    {t("metered.consumablesHint")}
                  </p>
                  {draft.consumable_links.map((link, index) => (
                    <div key={index} className="flex items-center gap-1.5">
                      <select
                        aria-label={t("metered.consumableProduct")}
                        value={link.product_id}
                        onChange={(event) =>
                          patch({
                            consumable_links: draft.consumable_links.map((row, i) =>
                              i === index ? { ...row, product_id: event.target.value } : row,
                            ),
                          })
                        }
                        className="h-8 min-w-0 flex-1 rounded-lg border bg-background px-2 text-[11.5px]"
                      >
                        <option value="">{t("metered.pickProduct")}</option>
                        {stockProducts.map((product) => (
                          <option key={product.id} value={product.id}>
                            {product.name}
                          </option>
                        ))}
                      </select>
                      <Input
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        aria-label={t("metered.consumableQty")}
                        value={link.qty_per_unit}
                        onChange={(event) =>
                          patch({
                            consumable_links: draft.consumable_links.map((row, i) =>
                              i === index
                                ? { ...row, qty_per_unit: Number(event.target.value) || 0 }
                                : row,
                            ),
                          })
                        }
                        className="h-8 w-20 text-[12px]"
                      />
                      <span className="text-[10px] text-muted-foreground">
                        {t("metered.perSheet")}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("common.remove")}
                        onClick={() =>
                          patch({
                            consumable_links: draft.consumable_links.filter((_, i) => i !== index),
                          })
                        }
                      >
                        <X className="size-3" aria-hidden />
                      </Button>
                    </div>
                  ))}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={draft.consumable_links.length >= METERED_LIMITS.maxConsumables}
                    onClick={() =>
                      patch({
                        consumable_links: [
                          ...draft.consumable_links,
                          { product_id: "", qty_per_unit: 1 },
                        ],
                      })
                    }
                  >
                    <Plus className="size-3" aria-hidden />
                    {t("metered.addConsumable")}
                  </Button>
                </div>

                {preview ? (
                  <p className="rounded-md bg-muted/50 px-2 py-1.5 text-[11px] text-muted-foreground">
                    {t("metered.preview", {
                      pages: preview.pages,
                      amount: ugx(preview.totalUgx),
                    })}
                  </p>
                ) : null}
              </>
            )}

            <button
              type="button"
              onClick={() => patch({ is_active: !draft.is_active })}
              aria-pressed={draft.is_active}
              className={cn(
                "w-full rounded-md border px-2 py-1.5 text-[11.5px] font-semibold",
                draft.is_active ? "border-brand bg-brand-soft text-brand-ink" : "text-muted-foreground",
              )}
            >
              {draft.is_active ? t("metered.active") : t("metered.inactive")}
            </button>

            {problem ? (
              <p className="text-[11px] font-semibold text-destructive">{problem}</p>
            ) : null}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button onClick={save} disabled={Boolean(problem) || !ctx || saving}>
              {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
