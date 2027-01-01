"use client";

/**
 * Account & preferences — the drawer behind the header avatar.
 *
 * Everything about *this person on this phone* in one place, in the order it is
 * asked: who is signed in and whether a drawer is open, whether their work has
 * left the phone, what language they read, where the rest of the settings live,
 * and the two drawer actions that end the session or hand it on.
 *
 * The header used to carry a language button and a bare number beside it, which
 * on a 360 px phone left the business name truncated and the number unlabelled.
 * Both moved here, where there is room to say what they mean. Nothing in this
 * sheet is a constant: the name, the role, the shift and its start time, the
 * queue depth, the language and the avatar's dot all come from the session, the
 * branch's open shift and the sync provider.
 */

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRightLeft, Banknote, Check, ChevronRight, Cloud, CloudOff, Languages,
  LayoutGrid, Loader2, LogIn, Plus, RefreshCw, Settings, Store, SunMoon, UserRound,
} from "lucide-react";
import { readFeatureConfig } from "@/lib/db/features";
import { categoryName } from "@/lib/features/selection";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useSync } from "@/components/providers/sync-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ROLE_META, USER_ROLES, type UserRole } from "@/lib/domain";
import { useBranchShift } from "@/lib/hooks/use-branch-shift";
import { cn, initialsOf } from "@/lib/utils";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { useOutdoor } from "@/components/providers/theme-provider";
import { useTheme } from "next-themes";
import { LanguagePicker } from "./language-picker";
import { RoleBadge } from "./role-badge";
import { useDrawerPeople, SwitchOperatorDialog, CashUpDialog } from "@/features/pos/shift-gate";

export function AccountSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const router = useRouter();
  const {
    staff, role, setRole, business, businesses, branch, ready, session, signIn, refreshSession,
    switchBusiness,
  } = useSession();
  const { online, syncing, pending, conflicts, syncNow } = useSync();
  // The same hook the till's banner uses, so "expected in drawer" means one
  // thing in this app: the cash-up below and the cash-up at the till agree.
  const shiftState = useBranchShift(business?.id, branch?.id);
  const shift = shiftState?.shift ?? null;
  const people = useDrawerPeople();

  const [switching, setSwitching] = React.useState(false);
  const [cashingUp, setCashingUp] = React.useState(false);

  const name = staff?.full_name ?? "—";
  const roleLabel = t(`role.${role}` as "role.owner");
  const waiting = pending + conflicts;
  const onShift = Boolean(shift);

  function go(href: string) {
    onOpenChange(false);
    router.push(href);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className={cn(
            "left-0 top-auto bottom-0 w-full max-w-none translate-x-0 translate-y-0",
            "rounded-b-none rounded-t-xl border-x-0 border-b-0 p-0",
            "max-h-[88vh] overflow-y-auto",
          )}
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          // The handle and the backdrop are the ways out; a 40 px X in the
          // corner would sit on top of the avatar's row for no gain.
          hideClose
        >
          {/* Drag handle: the affordance that says "this came up from below". */}
          <div className="flex justify-center pb-1 pt-2" aria-hidden>
            <span className="h-1 w-10 rounded-full bg-border" />
          </div>

          {/* 1 · Who is here and is the drawer open ------------------------- */}
          <div className="flex items-start gap-3 px-4 pb-3 pt-1">
            <div className="relative shrink-0">
              <Avatar className="size-12 border border-border bg-secondary">
                <AvatarFallback className="bg-secondary font-display text-[15px] font-bold">
                  {ready ? initialsOf(name) : "··"}
                </AvatarFallback>
              </Avatar>
              <span
                className={cn(
                  "absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full border-2 border-card",
                  online ? "bg-brand" : "bg-muted-foreground",
                )}
                aria-hidden
              >
                <span className={cn("size-1.5 rounded-full", online ? "bg-brand-foreground" : "bg-card")} />
              </span>
            </div>
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex items-center gap-2">
                <DialogTitle className="truncate text-[15px] leading-tight">{name}</DialogTitle>
                <RoleBadge role={role} label={roleLabel} />
              </div>
              <DialogDescription className="mt-1 flex items-center gap-1.5 text-[11.5px] leading-snug">
                {onShift && shift ? (
                  <>
                    <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
                    <span className="truncate">
                      {t("acct.onShiftSince", { time: fmt.time(shift.opened_at) })}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground" aria-hidden />
                    <span className="truncate">{t("acct.offShift")}</span>
                  </>
                )}
              </DialogDescription>
            </div>
          </div>

          {/* 2 · Which shop this phone is on ----------------------------------
              A login can run several businesses and each one changes the whole
              workspace, so switching belongs here as well as in the header
              menu — the avatar is where people look for "my stuff". */}
          <section className="border-t px-4 py-3" aria-label={t("biz.switch")}>
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              <Store className="size-3.5" />
              {t("biz.mine")}
            </div>
            <ul className="mt-2 space-y-1">
              {businesses.map((row) => {
                const active = row.id === business?.id;
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      disabled={active}
                      onClick={() => {
                        // One tap to the other shop, not to the chooser: the
                        // chooser is for the cold start where no shop is open.
                        onOpenChange(false);
                        void switchBusiness(row.id).then(() => router.push("/home"));
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors",
                        active ? "border-brand/40 bg-brand-soft/30" : "bg-card hover:bg-muted/60",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-semibold leading-tight">{row.name}</span>
                        <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                          {categoryName(readFeatureConfig(row).categoryId)}
                        </span>
                      </span>
                      {active ? (
                        <Check className="size-3.5 shrink-0 text-brand" aria-hidden />
                      ) : (
                        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="mt-2 flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  router.push("/choose");
                }}
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border bg-card text-[11.5px] font-semibold"
              >
                <LayoutGrid className="size-3.5" aria-hidden />
                {t("biz.viewAll")}
              </button>
              <button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  try {
                    window.sessionStorage.setItem("hax_onboarding", "1");
                  } catch {
                    /* private mode */
                  }
                  router.push("/onboarding");
                }}
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border bg-card text-[11.5px] font-semibold"
              >
                <Plus className="size-3.5" aria-hidden />
                {t("biz.add")}
              </button>
            </div>
          </section>

          {/* 3 · Sync queue --------------------------------------------------- */}
          <section className="border-t px-4 py-3" aria-label={t("sync.queue")}>
            <div className="flex items-center gap-3">
              <span
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center rounded-lg border",
                  online ? "bg-card text-muted-foreground" : "border-warning/40 bg-warning/8 text-warning",
                )}
              >
                {online ? <Cloud className="size-[19px]" /> : <CloudOff className="size-[19px]" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-semibold leading-tight">{t("sync.queue")}</div>
                <div className="mt-0.5 truncate text-[10.5px] leading-snug text-muted-foreground">
                  {!online
                    ? t("sync.offlineHint")
                    : waiting > 0
                      ? t("acct.pendingItems", { count: waiting })
                      : t("acct.allSynced")}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={syncing || !online || waiting === 0}
                onClick={() => void syncNow()}
              >
                {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                {syncing ? t("acct.syncing") : t("acct.syncNow")}
              </Button>
            </div>
          </section>

          {/* 3 · Language ----------------------------------------------------- */}
          <section className="flex items-center gap-3 border-t px-4 py-3" aria-label={t("acct.language")}>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-card text-muted-foreground">
              <Languages className="size-[19px]" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-semibold leading-tight">{t("acct.language")}</div>
              <div className="mt-0.5 truncate text-[10.5px] leading-snug text-muted-foreground">
                {t("acct.languageHint")}
              </div>
            </div>
            <LanguagePicker compact />
          </section>

          {/* 4 · Settings ----------------------------------------------------- */}
          <section className="border-t" aria-label={t("settings.title")}>
            <button
              type="button"
              onClick={() => go("/settings")}
              className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/60 active:bg-muted"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-card text-muted-foreground">
                <Settings className="size-[19px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-semibold leading-tight">{t("settings.title")}</span>
                <span className="mt-0.5 block truncate text-[10.5px] leading-snug text-muted-foreground">
                  {t("acct.settingsDesc")}
                </span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </section>

          {/* 5 · Preferences (theme, contrast, viewer role) ------------------- */}
          <section className="border-t px-4 py-3" aria-label={t("acct.preferences")}>
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              <SunMoon className="size-3.5" />
              {t("acct.preferences")}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {(["light", "dark", "system"] as const).map((mode) => (
                <ThemeChoice key={mode} mode={mode} />
              ))}
              <OutdoorToggle />
            </div>
            {ready ? (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border bg-card px-2.5 py-1.5">
                <span className="flex items-center gap-1.5 text-[11.5px] font-semibold">
                  <UserRound className="size-3.5 text-muted-foreground" />
                  {t("role.demoSwitch")}
                </span>
                <RoleSwitch value={role} onChange={(next) => void setRole(next)} />
              </div>
            ) : null}
          </section>

          {/* 6 · Hand the drawer on, or close it ------------------------------ */}
          <div className="space-y-2 border-t px-4 py-3">
            <SheetAction
              icon={onShift ? ArrowRightLeft : LogIn}
              title={onShift ? t("acct.switchOperator") : t("shift.open")}
              hint={onShift ? t("acct.switchOperatorHint") : t("shift.gateBlurb")}
              onClick={() => {
                if (onShift) {
                  onOpenChange(false);
                  setSwitching(true);
                  return;
                }
                go("/sell");
              }}
            />
            <SheetAction
              icon={Banknote}
              title={t("shift.cashUp")}
              hint={onShift ? t("acct.endShiftHint") : t("acct.noShift")}
              disabled={!onShift}
              onClick={() => {
                onOpenChange(false);
                setCashingUp(true);
              }}
            />
          </div>

          <p className="px-4 pb-3 text-center text-[10px] text-muted-foreground">
            {session?.device_id ? t("acct.device", { device: session.device_id.slice(-6) }) : null}
          </p>
        </DialogContent>
      </Dialog>

      {switching ? (
        <SwitchOperatorDialog
          people={people}
          onClose={() => setSwitching(false)}
          onSubmit={async (id, secret) => {
            const result = await signIn(id, secret);
            if (!result.ok) {
              return result.reason === "locked"
                ? t("shift.locked", { seconds: result.secondsLeft })
                : result.reason === "wrong"
                  ? t("shift.wrongSecret", { left: result.attemptsLeft })
                  : t("shift.inactive");
            }
            await refreshSession();
            toast.success(
              t("shift.switched", { name: people.find((p) => p.id === id)?.full_name ?? "" }),
            );
            setSwitching(false);
            return null;
          }}
        />
      ) : null}

      {cashingUp && shiftState ? (
        <CashUpDialog
          state={shiftState}
          onClose={() => setCashingUp(false)}
          onDone={async () => {
            await refreshSession();
            setCashingUp(false);
          }}
        />
      ) : null}
    </>
  );
}

/** The avatar in the header: initials, a connection dot, and the way in. */
export function AccountTrigger() {
  const { staff, ready, role } = useSession();
  const { online } = useSync();
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const name = staff?.full_name ?? "—";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("acct.open")} — ${name}, ${t(`role.${role}` as "role.owner")}`}
        className="relative rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Avatar className="size-9 border border-border bg-secondary">
          <AvatarFallback className="bg-secondary font-display text-[11.5px] font-bold">
            {ready ? initialsOf(name) : "··"}
          </AvatarFallback>
        </Avatar>
        <span
          className={cn(
            "absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full border-2 border-background",
            online ? "bg-brand" : "bg-muted-foreground",
          )}
          aria-hidden
        >
          <span className={cn("size-1 rounded-full", online ? "bg-brand-foreground" : "bg-background")} />
        </span>
      </button>
      <AccountSheet open={open} onOpenChange={setOpen} />
    </>
  );
}

function SheetAction({
  icon: Icon,
  title,
  hint,
  onClick,
  disabled,
}: {
  icon: typeof Banknote;
  title: string;
  hint: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex w-full items-center gap-3 rounded-lg border bg-card px-3 py-2.5 text-left transition-colors",
        disabled ? "opacity-50" : "hover:bg-muted/60 active:bg-muted",
      )}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground">
        <Icon className="size-[17px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold leading-tight">{title}</span>
        <span className="mt-0.5 block truncate text-[10.5px] leading-snug text-muted-foreground">{hint}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

function ThemeChoice({ mode }: { mode: "light" | "dark" | "system" }) {
  const { theme, setTheme } = useTheme();
  const { t } = useI18n();
  const active = (theme ?? "system") === mode;
  return (
    <button
      type="button"
      onClick={() => setTheme(mode)}
      aria-pressed={active}
      className={cn(
        "rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors",
        active ? "border-foreground bg-foreground text-background" : "bg-card text-muted-foreground",
      )}
    >
      {t(`theme.${mode}` as "theme.light")}
    </button>
  );
}

function OutdoorToggle() {
  const { outdoor, setOutdoor } = useOutdoor();
  const { t } = useI18n();
  return (
    <label className="ml-auto flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
      {t("theme.outdoor")}
      <Switch checked={outdoor} onCheckedChange={setOutdoor} aria-label={t("theme.outdoor")} />
    </label>
  );
}

function RoleSwitch({ value, onChange }: { value: UserRole; onChange: (next: UserRole) => void }) {
  const { t } = useI18n();
  const label = (r: UserRole) => t(`role.${r}` as "role.owner");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-[11px] font-semibold"
        >
          {label(value)}
          <ChevronRight className="size-3 rotate-90 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[16rem]">
        <DropdownMenuLabel>{t("role.demoSwitch")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as UserRole)}>
          {USER_ROLES.map((r) => (
            <DropdownMenuRadioItem key={r} value={r} className="items-start">
              <span className="flex-1">
                <span className="flex items-center gap-1 font-semibold leading-tight">
                  {label(r)}
                  {r === value ? <Check className="size-3" /> : null}
                </span>
                <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                  {t(ROLE_META[r].descKey)}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
