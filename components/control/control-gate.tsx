"use client";

/**
 * The console's door.
 *
 * Three things happen here, in this order:
 *
 *   1. **No admin, no console.** Until `platform_admins` answers, nothing renders
 *      but a spinner. A merchant who guesses the URL gets the sign-in panel — and
 *      the sign-in panel only lists identities that exist in the table.
 *   2. **A moderator sees, and cannot touch.** The role is shown, and every write
 *      in the repository refuses separately (`requireOperator`), so the badge is a
 *      courtesy rather than the security.
 *   3. **A visible way out.** "Lock console" clears the session; nothing about the
 *      console is sticky, and no merchant route links here.
 *
 * The repository re-checks the admin on every call, which is what makes "verify
 * in the layout and in every query" true rather than aspirational.
 */
import * as React from "react";
import Link from "next/link";
import { Loader2, Lock, ShieldAlert, ShieldCheck, Store } from "lucide-react";
import { BrandMark } from "@/components/shell/brand-mark";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/lib/i18n/provider";
import {
  listControlAdmins,
  peekControlAdmin,
  signInControlAdmin,
  signOutControlAdmin,
} from "@/lib/control/repository";
import type { ControlAdmin } from "@/types/control";

type ControlSessionValue = {
  admin: ControlAdmin;
  /** False for moderators: the console renders read-only. */
  canOperate: boolean;
  signOut: () => Promise<void>;
};

const ControlSessionContext = React.createContext<ControlSessionValue | null>(null);

export function useControlSession(): ControlSessionValue {
  const ctx = React.useContext(ControlSessionContext);
  if (!ctx) throw new Error("useControlSession must be used inside <ControlGate>");
  return ctx;
}

export function ControlGate({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [state, setState] = React.useState<"loading" | "anon" | "admin">("loading");
  const [admin, setAdmin] = React.useState<ControlAdmin | null>(null);
  const [admins, setAdmins] = React.useState<ControlAdmin[]>([]);
  const [busy, setBusy] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const current = await peekControlAdmin();
      if (cancelled) return;
      if (current) {
        setAdmin(current);
        setState("admin");
      } else {
        setAdmins(await listControlAdmins());
        setState("anon");
      }
    })().catch(() => setState("anon"));
    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = async (id: string) => {
    setBusy(id);
    try {
      const next = await signInControlAdmin(id);
      setAdmin(next);
      setState("admin");
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    await signOutControlAdmin();
    setAdmin(null);
    setAdmins(await listControlAdmins());
    setState("anon");
  };

  if (state === "loading") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (state === "anon" || !admin) {
    return (
      <div className="flex min-h-dvh flex-col bg-background">
        <header className="flex items-center gap-2.5 border-b px-4 py-3">
          <BrandMark size={30} />
          <div className="text-[12px] font-bold">{t("control.title")}</div>
          <Link href="/home" className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
            <Store className="size-3.5" />
            {t("control.backToShop")}
          </Link>
        </header>

        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-4 py-10">
          <div className="hax-card overflow-hidden">
            <div className="border-b bg-muted/40 px-4 py-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="size-4 text-warning" />
                <h1 className="font-display text-[15px] font-bold">{t("control.signInTitle")}</h1>
              </div>
              <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">{t("control.signInBody")}</p>
            </div>
            <div className="space-y-2 p-4">
              {admins.map((row) => (
                <button
                  key={row.admin_id}
                  type="button"
                  onClick={() => signIn(row.admin_id)}
                  disabled={busy !== null}
                  className="flex w-full items-center gap-2.5 rounded-lg border bg-card px-3 py-2.5 text-left transition-colors hover:bg-muted disabled:opacity-60"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-brand-soft text-[12px] font-bold text-brand-ink">
                    {row.full_name
                      .split(" ")
                      .map((p) => p[0])
                      .slice(0, 2)
                      .join("")}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-bold">{row.full_name}</span>
                    <span className="block truncate text-[10.5px] text-muted-foreground">{row.email}</span>
                  </span>
                  <Badge variant={row.role === "founder" ? "brand" : row.role === "support" ? "info" : "muted"} size="sm">
                    {t(roleKey(row.role))}
                  </Badge>
                  {busy === row.admin_id ? <Loader2 className="size-3.5 animate-spin" /> : null}
                </button>
              ))}
              <p className="pt-1 text-[10.5px] leading-snug text-muted-foreground">{t("control.signInFoot")}</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <ControlSessionContext.Provider value={{ admin, canOperate: admin.role !== "moderator", signOut }}>
      <div className="min-h-dvh bg-background">
        <header className="sticky top-0 z-30 border-b bg-card/95">
          <div className="mx-auto flex max-w-7xl items-center gap-2 px-3 py-2 sm:px-5">
            <BrandMark size={28} />
            <div className="min-w-0">
              <div className="text-[12.5px] font-bold leading-tight">{t("control.title")}</div>
              <div className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                {t("control.subtitle")}
              </div>
            </div>

            <div className="ml-auto flex items-center gap-1.5">
              <span className="hidden items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 sm:flex">
                <ShieldCheck className="size-3.5 text-success" />
                <span className="text-[11px] font-bold">{admin.full_name}</span>
                <Badge variant={admin.role === "founder" ? "brand" : admin.role === "support" ? "info" : "muted"} size="sm">
                  {t(roleKey(admin.role))}
                </Badge>
              </span>
              {admin.role === "moderator" ? (
                <Badge variant="warning" size="sm">{t("control.readOnly")}</Badge>
              ) : null}
              <Button variant="ghost" size="icon-sm" onClick={signOut} aria-label={t("control.lock")} title={t("control.lock")}>
                <Lock />
              </Button>
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl px-3 pb-16 pt-3 sm:px-5">{children}</main>
      </div>
    </ControlSessionContext.Provider>
  );
}

function roleKey(role: ControlAdmin["role"]) {
  if (role === "founder") return "control.roleFounder" as const;
  if (role === "support") return "control.roleSupport" as const;
  return "control.roleModerator" as const;
}
