"use client";

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Building2, Check, ChevronRight, Contrast, Languages, MapPin, Moon, RotateCcw,
  ShieldCheck, Smartphone, Store, Sun, Users,
} from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "next-themes";
import { getDb } from "@/lib/db";
import { resetDemoData } from "@/lib/db/seed";
import { useSession } from "@/components/providers/session-provider";
import { useOutdoor } from "@/components/providers/theme-provider";
import { useI18n } from "@/lib/i18n/provider";
import { LOCALES } from "@/lib/i18n";
import { ROLE_META, USER_ROLES, type UserRole } from "@/lib/domain";
import { formatDate, prettyPhone, timeAgo } from "@/lib/format";
import { cn, initialsOf } from "@/lib/utils";
import { PageHeader } from "@/components/shell/app-header";
import { RoleBadge } from "@/components/shell/role-badge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";

export function SettingsScreen() {
  const { t, locale, setLocale } = useI18n();
  const { business, branches, branch, staffList, role } = useSession();
  const { theme, setTheme } = useTheme();
  const { outdoor, setOutdoor } = useOutdoor();
  const [resetting, setResetting] = React.useState(false);

  const devices = useLiveQuery(async () => getDb().devices.toArray(), []);

  return (
    <div className="space-y-3.5">
      <PageHeader title={t("settings.title")} subtitle={business?.name} />

      {/* Business ---------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Building2 className="size-4 text-muted-foreground" />
            {t("settings.businessProfile")}
          </h2>
        </header>
        <div className="space-y-2.5 p-3.5">
          <div className="flex items-center gap-3">
            <span className="flex size-11 items-center justify-center rounded-xl bg-brand/15 text-2xl">
              {business?.logo_emoji}
            </span>
            <div className="min-w-0">
              <div className="truncate text-[14px] font-bold">{business?.name}</div>
              <div className="truncate text-[11px] text-muted-foreground">{business?.legal_name}</div>
            </div>
            <Badge variant="success" className="ml-auto shrink-0">EFRIS</Badge>
          </div>
          <Separator />
          <dl className="grid grid-cols-2 gap-2.5 text-[12px]">
            <Field label="TIN" value={business?.tin ?? "—"} />
            <Field label="District" value={business?.district ?? "—"} />
            <Field label="Phone" value={prettyPhone(business?.phone)} />
            <Field label="Currency" value="UGX · Africa/Kampala" />
            <Field label="EFRIS device" value={business?.efris_device_id ?? "—"} className="col-span-2" />
          </dl>
        </div>
      </section>

      {/* Branches ---------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Store className="size-4 text-muted-foreground" />
            {t("settings.branches")}
          </h2>
          <span className="text-[10.5px] font-semibold text-muted-foreground">{branches.length}</span>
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
                  {b.id === branch?.id && <Badge variant="brand" size="sm">current</Badge>}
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
      </section>

      {/* Staff ------------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Users className="size-4 text-muted-foreground" />
            {t("settings.staff")}
          </h2>
          <Badge variant="muted">{staffList.length}</Badge>
        </header>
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
                  {u.branch_id ? branches.find((b) => b.id === u.branch_id)?.code : "all branches"}
                </div>
              </div>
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
                {ROLE_META[r].description}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Devices ----------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <header className="border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Smartphone className="size-4 text-muted-foreground" />
            {t("settings.devices")}
          </h2>
        </header>
        <ul className="divide-y">
          {(devices ?? []).map((d) => (
            <li key={d.id} className="flex items-center gap-2.5 px-3.5 py-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                <Smartphone className="size-3.5 text-muted-foreground" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-semibold">{d.name}</div>
                <div className="text-[10px] text-muted-foreground">
                  {d.platform} · v{d.app_version} · seen {timeAgo(d.last_seen_at)}
                </div>
              </div>
              <Badge variant={d.id === "dev_techo_kkb" ? "success" : "muted"} size="sm">
                {d.id === "dev_techo_kkb" ? "this phone" : "synced"}
              </Badge>
            </li>
          ))}
        </ul>
      </section>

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
                    "h-7 rounded-md px-2 text-[10.5px] font-bold capitalize",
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
            <div className="flex items-center gap-2">
              <Languages className="size-4 text-muted-foreground" />
              <span className="text-[12.5px] font-semibold">{t("lang.label")}</span>
            </div>
            <div className="flex rounded-lg border p-0.5">
              {LOCALES.map((l) => (
                <button
                  key={l.code}
                  type="button"
                  onClick={() => setLocale(l.code)}
                  className={cn(
                    "h-7 rounded-md px-2.5 text-[10.5px] font-bold",
                    locale === l.code ? "bg-foreground text-background" : "text-muted-foreground",
                  )}
                >
                  {l.nativeLabel}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Demo data -------------------------------------------------------- */}
      <section className="hax-card overflow-hidden">
        <div className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-[12.5px] font-bold">Demo dataset</div>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
              Rebuild Kampala Central General Traders with 30 days of trading, fresh stock and a new
              offline queue. Local changes on this phone are replaced.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={resetting}
            onClick={async () => {
              setResetting(true);
              await resetDemoData();
              setResetting(false);
              toast.success("Demo data rebuilt");
            }}
            className="shrink-0"
          >
            <RotateCcw className={cn(resetting && "animate-spin")} />
            Rebuild
          </Button>
        </div>
      </section>

      <div className="flex items-center justify-center gap-2 pb-2 text-[10px] text-muted-foreground">
        <Check className="size-3" />
        Hax v1.0.0 · schema 1 · seeded {business ? formatDate(business.updated_at) : "—"}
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
