"use client";

/**
 * Self-service onboarding — four steps, one screen, a phone on a shop counter.
 *
 * The wizard never asks for anything it does not use: step 1 collects what
 * appears on a receipt, step 2 shows what the category turns on (and lets the
 * owner disagree), step 3 collects where money lands and which language the
 * staff read, step 4 gets the shop to a state where it can sell today — a
 * starter catalogue with editable prices and a couple of staff PINs.
 *
 * Nothing is written until the last button: `createBusiness()` does the whole
 * tenant in one transaction, so a dropped connection mid-wizard leaves no
 * half-built shop behind.
 */

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, ArrowRight, Building2, Check, CheckCircle2, ImagePlus, Loader2, Plus,
  Store, Trash2, UserPlus, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { LogoPicker } from "@/components/shared/logo-picker";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { LanguagePicker } from "@/components/shell/language-picker";
import { SecretField } from "@/components/shared/secret-field";
import { CategoryFeatureSetup } from "@/components/features/category-feature-setup";
import { TradePicker } from "@/components/features/trade-picker";
import { presetsFromModules, type Presets, type StarterItem } from "@/lib/onboarding/categories";
import { profileForTrade, shapeBehind } from "@/lib/categories/trades";
import { createBusiness, type OnboardingStaff } from "@/lib/db/onboarding";
import { applyCategoryPreset } from "@/lib/features/config";
import type { FeatureKey } from "@/lib/features/registry";
import { normalizePhone, prettyPhone, ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { passwordProblem } from "@/lib/auth/password";
import {
  defaultOperatorLabel,
  operatorTitleChoices,
  cleanOperatorLabel,
} from "@/lib/staff/titles";
import type { BusinessCategory, UserRole } from "@/lib/domain";
import type { LocaleCode } from "@/locales/languages";

type Draft = {
  name: string;
  ownerName: string;
  /** One of the twenty-one trades; the module shape is derived from it. */
  tradeId: string;
  district: string;
  phone: string;
  tin: string;
  logoEmoji: string;
  logoUrl: string | null;
  branchName: string;
  collectionMethod: "mtn_momo" | "airtel_money";
  collectionNumber: string;
  merchantCode: string;
  presets: Presets;
  /** The switches chosen in step 2 — seeded from the trade, then the owner's. */
  features: FeatureKey[];
  stockMode: "catalog" | "manual" | "skip";
  items: StarterItem[];
  staff: OnboardingStaff[];
  /**
   * What this shop calls the person at the counter. Defaulted from the trade
   * ("Bartender" for a bar, "Dispenser" for a pharmacy) and editable here.
   */
  operatorLabel: string;
  /** The owner's own passkey — six or more characters, hashed at creation. */
  ownerPassword: string;
};

const STEP_COUNT = 4;

export function OnboardingWizard({ firstRun }: { firstRun: boolean }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { refresh, switchBusiness, session } = useSession();

  const [step, setStep] = React.useState(1);
  const [busy, setBusy] = React.useState(false);
  const [draft, setDraft] = React.useState<Draft>(() => {
    const profile = profileForTrade("retail");
    return {
      name: "",
      ownerName: "",
      tradeId: "retail",
      district: "",
      phone: "",
      tin: "",
      logoEmoji: profile.emoji,
      logoUrl: null,
      branchName: "Main Branch",
      collectionMethod: "mtn_momo",
      collectionNumber: "",
      merchantCode: "",
      presets: presetsFromModules(profile.essentials),
      features: applyCategoryPreset("retail"),
      stockMode: "catalog",
      items: profile.starter.map((i) => ({ ...i })),
      staff: [],
      operatorLabel: defaultOperatorLabel({ tradeId: "retail" }),
      ownerPassword: "",
    };
  });

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  /**
   * Changing the trade re-derives the module shape, the presets and the starter
   * catalogue. The trade itself is what the feature registry keys on; the shape
   * is only what the older panels read, and `shapeBehind()` is the one mapping.
   */
  function chooseTrade(tradeId: string) {
    const profile = profileForTrade(tradeId);
    setDraft((d) => ({
      ...d,
      tradeId,
      logoEmoji: d.logoUrl ? d.logoEmoji : profile.emoji,
      presets: presetsFromModules(profile.essentials),
      features: applyCategoryPreset(tradeId),
      items: profile.starter.map((i) => ({ ...i })),
      // The word for the counter follows the shop. The owner can still type
      // their own after choosing; changing the trade is a fresh start.
      operatorLabel: defaultOperatorLabel({ tradeId }),
    }));
  }

  const phoneDigits = normalizePhone(draft.phone);
  const phoneOk = phoneDigits.length === 12 && phoneDigits.startsWith("256");
  const ownerPasswordProblem = passwordProblem(draft.ownerPassword);
  const step1Ok =
    draft.name.trim().length >= 2 &&
    phoneOk &&
    draft.district.trim().length >= 2 &&
    ownerPasswordProblem === null;
  const collectionOk =
    !draft.collectionNumber || normalizePhone(draft.collectionNumber).length === 12;

  const canContinue =
    step === 1 ? step1Ok : step === 2 ? true : step === 3 ? collectionOk : true;

  async function finish() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await createBusiness({
        profile: {
          name: draft.name,
          ownerName: draft.ownerName || draft.name,
          category: shapeBehind(draft.tradeId),
          district: draft.district,
          phone: draft.phone,
          tin: draft.tin || null,
          logoEmoji: draft.logoEmoji,
          logoUrl: draft.logoUrl,
        },
        branch: { name: draft.branchName },
        locale: locale as LocaleCode,
        collection: draft.collectionNumber
          ? {
              method: draft.collectionMethod,
              number: normalizePhone(draft.collectionNumber),
              merchantCode: draft.merchantCode || null,
            }
          : null,
        presets: draft.presets,
        features: { categoryId: draft.tradeId, enabledFeatures: draft.features },
        stock: { mode: draft.stockMode, items: draft.items },
        staff: draft.staff,
        operatorLabel: draft.operatorLabel,
        ownerPassword: draft.ownerPassword,
        deviceId: session?.device_id ?? "device_web",
      });
      await refresh();
      await switchBusiness(result.businessId);
      toast.success(t("ob.done", { name: draft.name.trim() }), {
        description: t("ob.doneDesc"),
      });
      router.push("/home");
    } catch (err) {
      console.error("[hax] onboarding failed", err);
      toast.error(t("err.onboarding"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col px-4 pb-8 pt-5">
      {/* header ----------------------------------------------------------- */}
      <header className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-[10.5px] font-bold uppercase tracking-[0.14em] text-brand-ink">
            <span className="size-1.5 rounded-full bg-brand" />
            Hax
          </span>
          <LanguagePicker compact />
        </div>
        <div>
          <h1 className="font-display text-[22px] font-bold leading-tight tracking-tight">
            {t("ob.title")}
          </h1>
          <p className="mt-1 text-[12.5px] leading-snug text-muted-foreground">{t("ob.subtitle")}</p>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10.5px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
            <span>{t("ob.step", { n: step })}</span>
            <span className="tabular">{Math.round((step / STEP_COUNT) * 100)}%</span>
          </div>
          <Progress value={(step / STEP_COUNT) * 100} className="h-1.5" />
        </div>
      </header>

      <div className="mt-4 flex-1 space-y-3">
        {step === 1 ? (
          <StepProfile
            draft={draft}
            set={set}
            onTrade={chooseTrade}
            phoneOk={phoneOk}
            passwordProblem={ownerPasswordProblem}
          />
        ) : null}
        {step === 2 ? (
          <div className="space-y-4">
            {/* The four product-form switches the catalogue already understands… */}
            <StepPresets draft={draft} set={set} />
            {/* …then the trade's full feature list, with its own confirm bar. */}
            <div className="overflow-visible rounded-lg border bg-card">
              <CategoryFeatureSetup
                key={draft.tradeId}
                startAtStep={2}
                initialCategoryId={draft.tradeId}
                initialEnabledFeatures={draft.features}
                confirmLabel={t("ob.next")}
                onBack={() => setStep(1)}
                onConfirm={(result) => {
                  const on = result.enabledFeatures;
                  setDraft((d) => ({
                    ...d,
                    features: on,
                    presets: {
                      ...d.presets,
                      // The two product-form switches that have a feature of
                      // their own follow the feature, so the form and the panel
                      // cannot disagree about the same shop.
                      expiry: on.includes("expiry_tracking"),
                      bulk_to_unit:
                        d.presets.bulk_to_unit ||
                        on.includes("multi_pack_units") ||
                        on.includes("weight_selling"),
                    },
                  }));
                  setStep(3);
                }}
              />
            </div>
          </div>
        ) : null}
        {step === 3 ? <StepBranch draft={draft} set={set} /> : null}
        {step === 4 ? <StepStock draft={draft} set={set} setDraft={setDraft} /> : null}
      </div>

      {/* footer ----------------------------------------------------------- */}
      {/* Step 2 carries its own sticky bar (Back / Next), so the wizard's steps aside. */}
      <footer
        className={cn(
          "sticky bottom-0 mt-4 -mx-4 border-t bg-card px-4 py-3",
          step === 2 && "hidden",
        )}
      >
        <div className="flex items-center gap-2">
          {step > 1 ? (
            <Button variant="outline" onClick={() => setStep((s) => s - 1)} disabled={busy}>
              <ArrowLeft /> {t("ob.back")}
            </Button>
          ) : null}
          {step < STEP_COUNT ? (
            <Button
              className="flex-1"
              onClick={() => setStep((s) => s + 1)}
              disabled={!canContinue}
            >
              {t("ob.next")} <ArrowRight />
            </Button>
          ) : (
            <Button className="flex-1" variant="brand" onClick={finish} disabled={busy || !step1Ok}>
              {busy ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
              {busy ? t("ob.creating") : t("ob.finish")}
            </Button>
          )}
        </div>
        {firstRun ? (
          <p className="mt-2 text-center text-[10.5px] leading-snug text-muted-foreground">
            {t("ob.subtitle")}
          </p>
        ) : null}
      </footer>
    </main>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 1 — the business as it appears on a receipt                           */
/* -------------------------------------------------------------------------- */

type SetFn = <K extends keyof Draft>(key: K, value: Draft[K]) => void;

function StepProfile({
  draft,
  set,
  onTrade,
  phoneOk,
  passwordProblem: ownerProblem,
}: {
  draft: Draft;
  set: SetFn;
  onTrade: (tradeId: string) => void;
  phoneOk: boolean;
  /** Why the owner's passkey is not acceptable yet, or null. */
  passwordProblem: ReturnType<typeof passwordProblem>;
}) {
  const { t } = useI18n();
  const titleChoices = operatorTitleChoices({ tradeId: draft.tradeId });

  return (
    <section className="space-y-3">
      <StepHeader icon={Building2} title={t("ob.profileTitle")} desc={t("ob.profileDesc")} />

      <Field label={t("ob.businessName")} hint={t("ob.businessNameHint")}>
        <Input
          value={draft.name}
          onChange={(e) => set("name", e.target.value)}
          placeholder="Nakato Hardware & General Store"
          autoFocus
        />
      </Field>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t("ob.ownerName")}>
          <Input
            value={draft.ownerName}
            onChange={(e) => set("ownerName", e.target.value)}
            placeholder="Nakato Sarah"
          />
        </Field>
        <Field label={t("ob.district")}>
          <Input
            value={draft.district}
            onChange={(e) => set("district", e.target.value)}
            placeholder="Kampala"
          />
        </Field>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t("ob.phone")}>
          <Input
            value={draft.phone}
            onChange={(e) => set("phone", e.target.value)}
            placeholder="0772 345 678"
            inputMode="tel"
          />
          {draft.phone && !phoneOk ? (
            <p className="mt-1 text-[10.5px] font-semibold text-destructive">+256 7XX XXX XXX</p>
          ) : null}
        </Field>
        <Field label={t("ob.tin")} hint={t("ob.tinHint")}>
          <Input
            value={draft.tin}
            onChange={(e) => set("tin", e.target.value)}
            placeholder="1002345678"
            inputMode="numeric"
          />
        </Field>
      </div>

      <div className="space-y-1.5">
        <Label>{t("ob.category")}</Label>
        {/* One picker for the whole product: all twenty-one trades, from the
            registry. Onboarding used to offer the eleven module shapes here and
            then ask the same question again in step 2. */}
        <TradePicker value={draft.tradeId} onChange={onTrade} />
        <p className="text-[10.5px] leading-snug text-muted-foreground">{t("ob.categoryHint")}</p>
      </div>

      {/* What the person at the counter is called in this shop ------------- */}
      <div className="space-y-1.5 rounded-lg border bg-muted/20 p-2.5">
        <Label htmlFor="ob-operator-label">{t("ob.operatorLabel")}</Label>
        <div className="flex flex-wrap gap-1.5">
          {titleChoices.map((choice) => (
            <button
              key={choice}
              type="button"
              onClick={() => set("operatorLabel", choice)}
              aria-pressed={draft.operatorLabel === choice}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                draft.operatorLabel === choice
                  ? "border-foreground bg-foreground text-background"
                  : "bg-card hover:border-foreground/40",
              )}
            >
              {choice}
            </button>
          ))}
        </div>
        <Input
          id="ob-operator-label"
          value={draft.operatorLabel}
          onChange={(e) => set("operatorLabel", e.target.value)}
          placeholder={titleChoices[0]}
          maxLength={24}
          className="mt-1 h-9 text-[12.5px]"
        />
        <p className="text-[10.5px] leading-snug text-muted-foreground">
          {t("ob.operatorLabelHint", { label: draft.operatorLabel || titleChoices[0] })}
        </p>
      </div>

      {/* The owner's own passkey ----------------------------------------- */}
      <div className="space-y-1.5">
        <Label htmlFor="ob-owner-password">{t("ob.ownerPassword")}</Label>
        <SecretField
          id="ob-owner-password"
          value={draft.ownerPassword}
          onChange={(next) => set("ownerPassword", next)}
          placeholder={t("ob.passwordPlaceholder")}
          autoComplete="new-password"
        />
        <p
          className={cn(
            "text-[10.5px] leading-snug",
            draft.ownerPassword && ownerProblem ? "font-semibold text-destructive" : "text-muted-foreground",
          )}
        >
          {draft.ownerPassword && ownerProblem ? t("ob.passwordWeak") : t("ob.passwordHint")}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label>{t("ob.logo")}</Label>
        <LogoPicker
          emoji={draft.logoEmoji}
          logoUrl={draft.logoUrl}
          onChange={({ logoEmoji, logoUrl }) => {
            set("logoEmoji", logoEmoji);
            set("logoUrl", logoUrl);
          }}
        />
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 2 — what the category switches on                                     */
/* -------------------------------------------------------------------------- */

const PRESET_ROWS: { key: keyof Presets; label: "preset.expiry" | "preset.batches" | "preset.variants" | "preset.bulk"; hint: "preset.expiryHint" | "preset.batchesHint" | "preset.variantsHint" | "preset.bulkHint" }[] = [
  { key: "expiry", label: "preset.expiry", hint: "preset.expiryHint" },
  { key: "batches", label: "preset.batches", hint: "preset.batchesHint" },
  { key: "variants", label: "preset.variants", hint: "preset.variantsHint" },
  { key: "bulk_to_unit", label: "preset.bulk", hint: "preset.bulkHint" },
];

function StepPresets({ draft, set }: { draft: Draft; set: SetFn }) {
  const { t } = useI18n();
  const profile = profileForTrade(draft.tradeId);

  return (
    <section className="space-y-3">
      <StepHeader icon={Store} title={t("preset.title")} desc={t("preset.desc")} />

      <div className="flex items-center gap-2.5 rounded-lg border bg-card p-2.5">
        <span className="flex size-9 items-center justify-center rounded-lg bg-brand-soft text-lg">
          {profile.emoji}
        </span>
        <div className="min-w-0">
          <div className="truncate text-[12.5px] font-bold">{t(profile.labelKey)}</div>
          <div className="text-[10.5px] text-muted-foreground">
            {profile.starter.length} {t("ob.useStarter").split(" ").slice(-1)}
          </div>
        </div>
        <Badge variant="brand" size="sm" className="ml-auto">
          {draft.presets.expiry ? "+" : ""}
        </Badge>
      </div>

      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {PRESET_ROWS.map((row) => (
          <li key={row.key} className="flex items-start gap-3 p-3">
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-bold">{t(row.label)}</div>
              <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">{t(row.hint)}</p>
            </div>
            <Switch
              checked={draft.presets[row.key]}
              onCheckedChange={(v) =>
                set("presets", { ...draft.presets, [row.key]: Boolean(v) })
              }
              aria-label={t(row.label)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 3 — branch, language, where the money lands                           */
/* -------------------------------------------------------------------------- */

function StepBranch({ draft, set }: { draft: Draft; set: SetFn }) {
  const { t } = useI18n();

  return (
    <section className="space-y-3">
      <StepHeader icon={Wallet} title={t("ob.branchTitle")} desc={t("ob.branchDesc")} />

      <Field label={t("ob.branchName")} hint={t("ob.branchHint")}>
        <Input value={draft.branchName} onChange={(e) => set("branchName", e.target.value)} />
      </Field>

      <div className="space-y-1.5">
        <Label>{t("ob.language")}</Label>
        <LanguagePicker />
        <p className="text-[10.5px] leading-snug text-muted-foreground">{t("lang.fallback")}</p>
      </div>

      <div className="space-y-2 rounded-lg border bg-card p-3">
        <div className="text-[12.5px] font-bold">{t("ob.collection")}</div>
        <div className="flex gap-1.5">
          {(
            [
              ["mtn_momo", "MTN MoMo", "bg-mtn/25"],
              ["airtel_money", "Airtel Money", "bg-airtel/15"],
            ] as const
          ).map(([code, label, tone]) => (
            <button
              key={code}
              type="button"
              onClick={() => set("collectionMethod", code)}
              aria-pressed={draft.collectionMethod === code}
              className={cn(
                "flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border-2 text-[11.5px] font-bold",
                draft.collectionMethod === code
                  ? "border-foreground bg-foreground text-background"
                  : "border-input bg-card",
              )}
            >
              <span className={cn("size-2 rounded-full", tone)} />
              {label}
            </button>
          ))}
        </div>
        <Field label={t("ob.collection")}>
          <Input
            value={draft.collectionNumber}
            onChange={(e) => set("collectionNumber", e.target.value)}
            placeholder="0772 000 000"
            inputMode="tel"
          />
        </Field>
        <Field label={t("ob.merchantCode")}>
          <Input
            value={draft.merchantCode}
            onChange={(e) => set("merchantCode", e.target.value)}
            placeholder="883201"
            inputMode="numeric"
          />
        </Field>
        <p className="text-[10.5px] leading-snug text-muted-foreground">{t("ob.collectionHint")}</p>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 4 — starter stock and staff                                           */
/* -------------------------------------------------------------------------- */

function StepStock({
  draft,
  set,
  setDraft,
}: {
  draft: Draft;
  set: SetFn;
  setDraft: React.Dispatch<React.SetStateAction<Draft>>;
}) {
  const { t } = useI18n();
  const profile = profileForTrade(draft.tradeId);
  const shopTitle = defaultOperatorLabel({ tradeId: draft.tradeId });
  const [staff, setStaff] = React.useState<OnboardingStaff>({
    fullName: "",
    phone: "",
    role: "cashier",
    password: "",
  });
  const [staffError, setStaffError] = React.useState<string | null>(null);

  const value = draft.items.reduce((sum, i) => sum + i.cost * (i.qty ?? 0), 0);

  function updateItem(index: number, patch: Partial<StarterItem>) {
    setDraft((d) => ({
      ...d,
      items: d.items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  }

  function addStaff() {
    setStaffError(null);
    if (staff.fullName.trim().length < 2) return setStaffError(t("ob.required"));
    if (normalizePhone(staff.phone).length !== 12) return setStaffError(t("ob.phone"));
    if (passwordProblem(staff.password ?? "")) return setStaffError(t("ob.staffPin"));
    setDraft((d) => ({ ...d, staff: [...d.staff, { ...staff }] }));
    setStaff({ fullName: "", phone: "", role: "cashier", password: "" });
  }

  return (
    <section className="space-y-3">
      <StepHeader icon={Store} title={t("ob.stockTitle")} desc={t("ob.stockDesc")} />

      {/* stock mode ------------------------------------------------------ */}
      <div className="space-y-1.5">
        {(
          [
            ["catalog", "ob.useStarter", "ob.starterHint"],
            ["manual", "ob.addManually", "ob.addManuallyHint"],
            ["skip", "ob.skipped", "ob.addManuallyHint"],
          ] as const
        ).map(([mode, label, hint]) => {
          const active = draft.stockMode === mode;
          return (
            <button
              key={mode}
              type="button"
              onClick={() => {
                set("stockMode", mode);
                if (mode === "catalog") set("items", profile.starter.map((i) => ({ ...i })));
              }}
              className={cn(
                "flex w-full items-start gap-2.5 rounded-lg border-2 p-3 text-left transition-colors",
                active ? "border-foreground bg-muted/50" : "border-input bg-card hover:border-foreground/25",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-2",
                  active ? "border-foreground bg-foreground text-background" : "border-input",
                )}
              >
                {active ? <Check className="size-2.5" /> : null}
              </span>
              <span className="min-w-0">
                <span className="block text-[12.5px] font-bold leading-tight">
                  {mode === "catalog" ? t(label, { category: t(profile.labelKey) }) : t(label)}
                </span>
                <span className="mt-0.5 block text-[10.5px] leading-snug text-muted-foreground">
                  {mode === "catalog" ? t(hint, { n: profile.starter.length }) : t(hint)}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {draft.stockMode === "catalog" ? (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="flex items-center justify-between border-b px-3 py-2">
            <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
              {t("ob.editPrices")}
            </span>
            <span className="text-[10.5px] font-semibold text-muted-foreground tabular">
              {t("ob.itemsChosen", { n: draft.items.length, value: ugx(value) })}
            </span>
          </div>
          <ul className="max-h-[42vh] divide-y overflow-y-auto">
            {draft.items.length === 0 ? (
              <li className="p-4 text-center text-[11.5px] text-muted-foreground">
                {t("common.noResults")}
              </li>
            ) : null}
            {draft.items.map((item, index) => (
              <li key={`${item.name}-${index}`} className="flex items-center gap-2 px-3 py-2">
                <span className="text-base">{item.emoji}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11.5px] font-semibold">{item.name}</div>
                  <div className="text-[9.5px] uppercase tracking-wide text-muted-foreground">
                    {item.category}
                  </div>
                </div>
                <label className="sr-only" htmlFor={`qty-${index}`}>
                  {t("ob.qty")}
                </label>
                <NumericInput
                  id={`qty-${index}`}
                  value={item.qty ?? 0}
                  min={0}
                  max={9999}
                  emptyFallback={0}
                  onValueChange={(next) => updateItem(index, { qty: next ?? 0 })}
                  align="center"
                  className="h-8 w-10 px-1 text-[11px]"
                />
                <label className="sr-only" htmlFor={`price-${index}`}>
                  {t("ob.sellPrice")}
                </label>
                <NumericInput
                  id={`price-${index}`}
                  value={item.sell}
                  min={0}
                  emptyFallback={0}
                  onValueChange={(next) => updateItem(index, { sell: next ?? 0 })}
                  align="right"
                  className="h-8 w-[68px] px-1 text-[11px]"
                />
                <button
                  type="button"
                  onClick={() =>
                    setDraft((d) => ({ ...d, items: d.items.filter((_, i) => i !== index) }))
                  }
                  aria-label={t("ob.removeItem")}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* staff ----------------------------------------------------------- */}
      <div className="space-y-2 rounded-lg border bg-card p-3">
        <div className="flex items-center gap-1.5 text-[12.5px] font-bold">
          <UserPlus className="size-4 text-muted-foreground" />
          {t("ob.staffInvite")}
        </div>

        {draft.staff.length > 0 ? (
          <ul className="divide-y rounded-lg border">
            {draft.staff.map((s, i) => (
              <li key={`${s.phone}-${i}`} className="flex items-center gap-2 px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11.5px] font-semibold">{s.fullName}</div>
                  <div className="text-[9.5px] text-muted-foreground tabular">{prettyPhone(s.phone)}</div>
                </div>
                <Badge variant={s.role === "manager" ? "info" : "muted"} size="sm">
                  {t(`role.${s.role}` as "role.manager")}
                </Badge>
                <button
                  type="button"
                  onClick={() => setDraft((d) => ({ ...d, staff: d.staff.filter((_, x) => x !== i) }))}
                  aria-label={t("ob.remove")}
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[10.5px] leading-snug text-muted-foreground">{t("ob.staffNone")}</p>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Field label={t("ob.staffName")}>
            <Input
              value={staff.fullName}
              onChange={(e) => setStaff((s) => ({ ...s, fullName: e.target.value }))}
              placeholder="Okello Brian"
            />
          </Field>
          <Field label={t("ob.staffPhone")}>
            <Input
              value={staff.phone}
              onChange={(e) => setStaff((s) => ({ ...s, phone: e.target.value }))}
              placeholder="0782 661 004"
              inputMode="tel"
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t("ob.staffRole")}>
            <div className="flex gap-1.5">
              {(["manager", "cashier"] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setStaff((s) => ({ ...s, role: r as Exclude<UserRole, "owner"> }))}
                  aria-pressed={staff.role === r}
                  className={cn(
                    "h-10 flex-1 rounded-lg border-2 text-[11px] font-bold",
                    staff.role === r ? "border-foreground bg-foreground text-background" : "border-input bg-card",
                  )}
                >
                  {r === "cashier" ? draft.operatorLabel || shopTitle : t("role.manager")}
                </button>
              ))}
            </div>
          </Field>
          <Field label={t("ob.staffPin")} hint={t("ob.pinHint")}>
            <SecretField
              value={staff.password ?? ""}
              onChange={(next) => setStaff((s) => ({ ...s, password: next }))}
              placeholder={t("ob.passwordPlaceholder")}
              autoComplete="new-password"
            />
          </Field>
        </div>
        {staffError ? (
          <p className="text-[10.5px] font-semibold text-destructive">{staffError}</p>
        ) : null}
        <Button variant="outline" size="sm" onClick={addStaff} className="w-full">
          <Plus /> {t("ob.staffAdd")}
        </Button>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Bits                                                                       */
/* -------------------------------------------------------------------------- */

function StepHeader({
  icon: Icon,
  title,
  desc,
}: {
  icon: typeof Building2;
  title: string;
  desc: string;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground text-background">
        <Icon className="size-4" />
      </span>
      <div className="min-w-0">
        <h2 className="font-display text-[16px] font-bold leading-tight tracking-tight">{title}</h2>
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{desc}</p>
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
      {hint ? <p className="text-[10px] leading-snug text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
