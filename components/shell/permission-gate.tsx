"use client";

/**
 * Route-level permission gate.
 *
 * Hiding a tab is a hint; this is the door. A cashier who types /ledgers into
 * the address bar gets an explanation and a way back to the till instead of a
 * screen full of another role's numbers.
 */

import * as React from "react";
import Link from "next/link";
import { Lock } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Permission } from "@/lib/domain";

export function RequirePermission({
  permission,
  children,
}: {
  permission: Permission;
  children: React.ReactNode;
}) {
  const { ready, can, role } = useSession();
  const { t } = useI18n();

  if (!ready) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  if (!can(permission)) {
    return (
      <div className="mx-auto mt-8 max-w-sm rounded-2xl border bg-card p-5 text-center">
        <span className="mx-auto flex size-11 items-center justify-center rounded-xl bg-muted">
          <Lock className="size-5 text-muted-foreground" />
        </span>
        <h1 className="mt-3 font-display text-base font-bold">{t("deny.title")}</h1>
        <p className="mt-1 text-[12px] leading-snug text-muted-foreground">
          {t("deny.body", { role: t(`role.${role}` as "role.cashier") })}
        </p>
        <Button asChild className="mt-4 w-full">
          <Link href={can("sale.create") ? "/sell" : "/home"}>{t("deny.back")}</Link>
        </Button>
      </div>
    );
  }

  return <>{children}</>;
}
