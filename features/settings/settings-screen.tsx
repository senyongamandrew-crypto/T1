"use client";

import * as React from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Building2, Check, ChevronRight, Contrast, Languages, MapPin, Moon, Plus, RotateCcw,
  ShieldCheck, Smartphone, Store, Sun, Trash2, Users,
} from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "next-themes";
import { getDb } from "@/lib/db";
import { FRESH_START_ON_LOAD, resetDemoData, SAMPLE_BUSINESS_ID } from "@/lib/db/seed";
import { useSession } from "@/components/providers/session-provider";
import { useOutdoor } from "@/components/providers/theme-provider";
import { useI18n } from "@/lib/i18n/provider";
import { BusinessMark } from "@/components/shell/brand-mark";
import { useFormat } from "@/lib/i18n/format";
import { ROLE_META, USER_ROLES, type UserRole } from "@/lib/domain";
import { prettyPhone } from "@/lib/format";
import { cn, initialsOf } from "@/lib/utils";
import { PageHeader } from "@/components/shell/app-header";
import { RoleBadge } from "@/components/shell/role-badge";
import { LanguagePicker } from "@/components/shell/language-picker";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { AddBranchForm, AddStaffForm, BusinessEditor, PlanCard, SubscriptionCard } from "./settings-forms";
import { BusinessShapeCard } from "./business-shape";
import { CategoryFeaturesCard } from "./category-features";
import { FreshStartCard } from "./fresh-start-card";
import { CounterSecurityCard } from "./counter-security";
import { OperatorTitleCard } from "./operator-title";
import { LoyaltyRulesCard } from "./loyalty-rules-card";
import { MeteredPriceListCard } from "@/features/metered/price-list-sheet";
import { InstallCard } from "@/components/pwa/install-prompt";
import { revokeDevice, setStaffActive } from "@/lib/db/settings";
import { readFeatureConfig } from "@/lib/db/features";
import { categoryName } from "@/lib/features/selection";

export function SettingsScreen() {
  const { t, language, coverage, speechLocale } = useI18n();
  const fmt = useFormat();
  const { business, branches, branch, staffList, role, staff, can, refresh, session } = useSession();
  const { theme, setTheme } = useTheme();
  const { outdoor, setOutdoor } = useOutdoor();
  const [resetting, setResetting] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [addingBranch, setAddingBranch] = React.useState(false);
  const [addingStaff, setAddingStaff] = React.useState(false);
  const canManage = can("settings.manage");

  const devices = useLiveQuery(
    async () =>
      business?.id
        ? (await getDb().devices.where("business_id").equals(business.id).toArray())
        : [],
    [business?.id],
  );

  /**
   * The handset in the owner's hand — read from the session, never from a
   * hardcoded demo id. On a shop's own phone this is the row that must stay.
   */
  const thisDeviceId = session?.device_id ?? null;
  const [revoking, setRevoking] = React.useState<string | null>(null);

  return (
    <div className="space-y-3.5">
      <PageHeader title={t("settings.title")} subtitle={business?.name} />

      {/* What kind of shop this is. The 21-trade picker owns the category and
          the feature switches; the module card below keeps the older panel
          switches (and re-derives them when the trade changes). */}
      <CategoryFeaturesCard />

      {/* The loyalty programme's rules, on the branch it runs at. Hidden unless
          the shop switched the programme on. */}
      <LoyaltyRulesCard />

      {/* What a page and a minute cost, and the paper the job eats. Hidden
          unless the shop switched metered pricing on; the price lists survive
          the switch either way. */}
      <MeteredPriceListCard />

      <BusinessShapeCard />

      {/* Business ---------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Building2 className="size-4 text-muted-foreground" />
            {t("settings.businessProfile")}
          </h2>
          {canManage ? (
            <Button variant="ghost" size="sm" onClick={() => setEditing((v) => !v)}>
              {editing ? t("common.cancel") : t("settings.edit")}
            </Button>
          ) : (
            <span className="text-[10px] font-semibold text-muted-foreground">{t("settings.ownerOnly")}</span>
          )}
        </header>
        <div className="space-y-2.5 p-3.5">
          <div className="flex items-center gap-3">
            {/* The same mark the shell uses: an uploaded picture wins, then the
                symbol, then the Hax tile — never an empty square. */}
            <BusinessMark business={business ?? null} size={44} className="rounded-lg" />
            <div className="min-w-0">
              <div className="truncate text-[14px] font-bold">{business?.name}</div>
              <div className="truncate text-[11px] text-muted-foreground">{business?.legal_name}</div>
            </div>
            <Badge variant="success" className="ml-auto shrink-0">{t("settings.efrisOn")}</Badge>
          </div>
          <Separator />
          <dl className="grid grid-cols-2 gap-2.5 text-[12px]">
            <Field label={t("settings.tin")} value={business?.tin ?? "—"} />
            <Field label={t("settings.district")} value={business?.district ?? "—"} />
            <Field label={t("settings.phone")} value={prettyPhone(business?.phone)} />
            {/* The trade, not the legacy module shape: the picker above speaks in
                twenty-one trades, so the summary has to read back the same name. */}
            <Field
              label={t("settings.category")}
              value={business ? categoryName(readFeatureConfig(business).categoryId) : "—"}
            />
            <Field label={t("settings.address")} value={business?.address ?? "—"} />
            <Field label={t("settings.efrisDevice")} value={business?.efris_device_id ?? "—"} className="col-span-2" />
            <Field
              label={t("settings.collection")}
              value={
                business?.settings.collection
                  ? `${business.settings.collection.method === "mtn_momo" ? "MTN MoMo" : "Airtel Money"} · ${prettyPhone(business.settings.collection.number)}`
                  : "—"
              }
            />
            <Field label={t("settings.receiptFooter")} value={business?.settings.receipt_footer || "—"} className="col-span-2" />
          </dl>
        </div>
        {editing && business && (
          <BusinessEditor business={business} onDone={() => setEditing(false)} />
        )}
      </section>

      {/* Plan -------------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <ShieldCheck className="size-4 text-muted-foreground" />
            {t("settings.plan")}
          </h2>
        </header>
        <PlanCard />
        <SubscriptionCard />
      </section>

      {/* Branches ---------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Store className="size-4 text-muted-foreground" />
            {t("settings.branches")}
          </h2>
          <div className="flex items-center gap-1.5">
            <span className="text-[10.5px] font-semibold text-muted-foreground">{branches.length}</span>
            {canManage ? (
              <Button variant="ghost" size="sm" onClick={() => setAddingBranch((v) => !v)}>
                <Plus className="size-3.5" /> {t("settings.addBranch")}
              </Button>
            ) : null}
          </div>
        </header>
        <ul className="divide-y">
          {branches.map((b) => (
            <li key={b.id} className="flex items-center gap-2.5 px-3.5 py-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted font-mono text-[9px] font-bold text-muted-foreground">
                {b.code}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[12.5px] font-semibold">{b.name}</span>
                  {b.id === branch?.id && <Badge variant="brand" size="sm">{t("settings.current")}</Badge>}
                </div>
                <div className="mt-0.5 flex items-center gap-1 text-[10.5px] text-muted-foreground">
                  <MapPin className="size-2.5" />
                  <span className="truncate">{b.address}</span>
                  <span className="size-[3px] shrink-0 rounded-full bg-border" />
                  <span className="shrink-0">{b.opens_at}–{b.closes_at}</span>
                </div>
              </div>
            </li>
          ))}
        </ul>
        {addingBranch ? <AddBranchForm onDone={() => setAddingBranch(false)} /> : null}
      </section>

      {/* Staff ------------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Users className="size-4 text-muted-foreground" />
            {t("settings.staff")}
          </h2>
          <div className="flex items-center gap-1.5">
            <Badge variant="muted">{staffList.length}</Badge>
            {canManage ? (
              <>
                <Link
                  href="/team"
                  className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-brand-ink hover:underline"
                >
                  <Users className="size-3" /> {t("team.edit")}
                </Link>
                <Button variant="ghost" size="sm" onClick={() => setAddingStaff((v) => !v)}>
                  <Plus className="size-3.5" /> {t("settings.addStaff")}
                </Button>
              </>
            ) : null}
          </div>
        </header>
        {staffList.length === 0 ? (
          <p className="px-3.5 py-4 text-[11.5px] text-muted-foreground">{t("settings.noStaff")}</p>
        ) : null}
        <ul className="divide-y">
          {staffList.map((u) => (
            <li key={u.id} className="flex items-center gap-2.5 px-3.5 py-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted font-display text-[11px] font-bold">
                {initialsOf(u.full_name)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] font-semibold">{u.full_name}</div>
                <div className="text-[10.5px] text-muted-foreground tabular">{prettyPhone(u.phone)}</div>
              </div>
              <div className="shrink-0 text-right">
                <RoleBadge role={u.role} label={t(`role.${u.role}` as "role.owner")} />
                <div className="mt-1 text-[9.5px] text-muted-foreground">
                  {u.is_active === false
                    ? t("settings.inactive")
                    : u.branch_id
                      ? branches.find((b) => b.id === u.branch_id)?.code
                      : t("biz.allBranches")}
                </div>
              </div>
              {canManage && u.role !== "owner" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn("shrink-0", u.is_active === false && "text-muted-foreground")}
                  aria-label={u.is_active === false ? t("settings.activate") : t("settings.deactivate")}
                  onClick={async () => {
                    if (!business || !staff) return;
                    const next = u.is_active === false;
                    const row = await setStaffActive({
                      business,
                      staffId: u.id,
                      active: next,
                      actor: staff,
                    });
                    if (row) {
                      await refresh();
                      toast.success(next ? t("settings.staffOn") : t("settings.staffOff"), {
                        description: u.full_name,
                      });
                    }
                  }}
                >
                  <Switch checked={u.is_active !== false} aria-label={t("settings.activate")} />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        <div className="grid grid-cols-3 divide-x border-t bg-muted/30">
          {USER_ROLES.map((r) => (
            <div key={r} className="p-2.5">
              <div className="flex items-center gap-1 text-[10.5px] font-bold">
                {r === "owner" ? <ShieldCheck className="size-3" /> : <Users className="size-3" />}
                {t(`role.${r}` as "role.owner")}
              </div>
              <p className="mt-0.5 line-clamp-2 text-[9.5px] leading-snug text-muted-foreground">
                {t(ROLE_META[r].descKey)}
              </p>
            </div>
          ))}
        </div>
        {addingStaff ? <AddStaffForm onDone={() => setAddingStaff(false)} /> : null}
      </section>

      {/* Counter security --------------------------------------------------- */}
      <CounterSecurityCard />

      {/* What the counter is called ----------------------------------------- */}
      <OperatorTitleCard />

      {/* Devices ----------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Smartphone className="size-4 text-muted-foreground" />
            {t("settings.devices")}
          </h2>
        </header>
        <ul className="divide-y">
          {(devices ?? []).map((d) => {
            const isThis = d.id === thisDeviceId;
            return (
              <li key={d.id} className="flex items-center gap-2.5 px-3.5 py-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                  <Smartphone className="size-3.5 text-muted-foreground" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-semibold">{d.name}</div>
                  <div className="text-[10px] text-muted-foreground tabular">
                    {d.platform} · v{d.app_version} · {t("settings.seenAgo", { ago: fmt.ago(d.last_seen_at) })}
                  </div>
                </div>
                <Badge variant={isThis ? "success" : "muted"} size="sm">
                  {isThis ? t("settings.thisPhone") : t("settings.synced")}
                </Badge>
                {canManage && !isThis && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    aria-label={`${t("settings.revoke")} — ${d.name}`}
                    disabled={revoking === d.id}
                    onClick={async () => {
                      if (!business || !staff) return;
                      setRevoking(d.id);
                      const gone = await revokeDevice({
                        business,
                        deviceId: d.id,
                        currentDeviceId: thisDeviceId,
                        actor: staff,
                      });
                      setRevoking(null);
                      if (gone) toast.success(t("settings.deviceRevoked"), { description: gone.name });
                    }}
                  >
                    <Trash2 className="size-3.5" />
                    <span className="hidden sm:inline">{t("settings.revoke")}</span>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        {(devices ?? []).length === 0 && (
          <p className="px-3.5 py-4 text-[11.5px] text-muted-foreground">{t("settings.noDevices")}</p>
        )}
        <p className="border-t px-3.5 py-2 text-[10px] leading-snug text-muted-foreground">
          {t("settings.devicesHint")}
        </p>
      </section>

      {/* Install on this phone --------------------------------------------- */}
      <InstallCard />

      {/* Appearance & language -------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Contrast className="size-4 text-muted-foreground" />
            {t("theme.label")} & {t("lang.label")}
          </h2>
        </header>
        <div className="divide-y">
          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div className="flex items-center gap-2">
              <Sun className="size-4 text-muted-foreground" />
              <span className="text-[12.5px] font-semibold">{t("theme.light")} / {t("theme.dark")}</span>
            </div>
            <div className="flex rounded-lg border p-0.5">
              {(["light", "dark", "system"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setTheme(mode)}
                  className={cn(
                    "h-9 rounded-md px-2.5 text-[11px] font-bold capitalize",
                    theme === mode ? "bg-foreground text-background" : "text-muted-foreground",
                  )}
                >
                  {mode === "dark" && <Moon className="mr-0.5 inline size-3" />}
                  {t(`theme.${mode}` as "theme.light")}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div>
              <div className="text-[12.5px] font-semibold">{t("theme.outdoor")}</div>
              <div className="text-[10.5px] text-muted-foreground">{t("theme.outdoorHint")}</div>
            </div>
            <Switch checked={outdoor} onCheckedChange={setOutdoor} aria-label={t("theme.outdoor")} />
          </div>

          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Languages className="size-4 text-muted-foreground" />
                <span className="text-[12.5px] font-semibold">{t("lang.label")}</span>
              </div>
              <div className="mt-0.5 pl-6 text-[10.5px] leading-snug text-muted-foreground">
                {language.native} · {t("lang.coverage", { pct: coverage })} ·{" "}
                {speechLocale ? t("lang.speechOk") : t("lang.speechNone")}
              </div>
            </div>
            <LanguagePicker />
          </div>
        </div>
      </section>

      {/* Starting over ----------------------------------------------------
          The books are on this phone, so trying another trade needs a real
          door: a copy first, then a typed word, then the wizard. Hidden in
          demo mode, where clearing would only rebuild the sample shop. */}
      {!FRESH_START_ON_LOAD ? <FreshStartCard canManage={canManage} /> : null}

      {/* Sample data ------------------------------------------------------
          Only on the showroom shop. A real business gets the fresh-start card
          above instead, which saves a copy before it deletes anything. */}
      {FRESH_START_ON_LOAD || business?.id === SAMPLE_BUSINESS_ID ? (
      <section className="hax-card overflow-hidden">
        <div className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-[12.5px] font-bold">{t("settings.demoDataset")}</div>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
              {t("settings.demoDatasetDesc")}
            </p>
            {FRESH_START_ON_LOAD ? (
              <p className="mt-1 inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[10px] font-semibold text-warning">
                {t("settings.demoModeOn")}
              </p>
            ) : (
              <p className="mt-1 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {t("settings.sampleOnly")}
              </p>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={resetting}
            onClick={async () => {
              setResetting(true);
              await resetDemoData();
              await refresh();
              setResetting(false);
              toast.success(t("demo.rebuilt"), { description: t("settings.rebuildConfirm") });
            }}
            className="shrink-0"
          >
            <RotateCcw className={cn(resetting && "animate-spin")} />
            {t("demo.rebuild")}
          </Button>
        </div>
      </section>
      ) : null}

      <div className="flex items-center justify-center gap-2 pb-2 text-[10px] text-muted-foreground">
        <Check className="size-3" />
        {t("settings.versionLine", {
          version: "1.0.0",
          date: business ? fmt.date(business.updated_at) : "—",
        })}
        <ChevronRight className="size-3" />
      </div>
    </div>
  );
}

function Field({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate font-semibold">{value}</dd>
    </div>
  );
}
