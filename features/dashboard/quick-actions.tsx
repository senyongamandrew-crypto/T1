"use client";

import * as React from "react";
import Link from "next/link";
import { HandCoins, Lock, ReceiptText, ScanLine } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { cn } from "@/lib/utils";
import type { Permission } from "@/lib/domain";
import { ExpenseDialog } from "./expense-dialog";
import { KukopaDialog, type DebtorRow } from "./kukopa-dialog";

function ActionTile({
  icon: Icon,
  label,
  sub,
  primary,
  locked,
  onClick,
  href,
}: {
  icon: React.ElementType;
  label: string;
  sub: string;
  primary?: boolean;
  locked?: boolean;
  onClick?: () => void;
  href?: string;
}) {
  const inner = (
    <>
      {locked ? (
        <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      ) : (
        <Icon
          className={cn("size-4 shrink-0", primary ? "text-brand-foreground" : "text-foreground/70")}
          aria-hidden
        />
      )}
      <span className="block text-left">
        <span
          className={cn(
            "block text-[11.5px] font-bold leading-tight",
            primary && "text-brand-foreground",
          )}
        >
          {label}
        </span>
        <span
          className={cn(
            "mt-0.5 block text-[9.5px] leading-tight",
            primary ? "text-brand-foreground/70" : "text-muted-foreground",
          )}
        >
          {sub}
        </span>
      </span>
    </>
  );

  const base =
    "group flex min-h-[64px] flex-col items-start justify-between gap-2 rounded-md border p-3 text-left transition-colors active:translate-y-px";

  if (href) {
    return (
      <Link
        href={href}
        className={cn(
          base,
          primary
            ? "border-brand bg-brand hover:bg-brand-strong"
            : "bg-card hover:border-foreground/25 hover:bg-muted/50",
        )}
      >
        {inner}
      </Link>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      aria-disabled={locked}
      className={cn(
        base,
        locked
          ? "border-dashed bg-card text-muted-foreground"
          : "bg-card hover:border-foreground/25 hover:bg-muted/50",
      )}
    >
      {inner}
    </button>
  );
}

export function QuickActions({ debtors }: { debtors: DebtorRow[] }) {
  const { t } = useI18n();
  const { can, requirePermission } = useSession();
  const [expenseOpen, setExpenseOpen] = React.useState(false);
  const [kukopaOpen, setKukopaOpen] = React.useState(false);

  const guard = (permission: Permission, open: () => void) => () => {
    if (requirePermission(permission)) open();
  };

  const canExpense = can("expense.create");
  const canCredit = can("credit.give");

  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <ActionTile
          href="/sell"
          primary
          icon={ScanLine}
          label={t("dash.newSale")}
          sub={t("nav.sell")}
        />
        <ActionTile
          icon={ReceiptText}
          label={t("dash.recordExpense")}
          sub={t("dash.category")}
          locked={!canExpense}
          onClick={guard("expense.create", () => setExpenseOpen(true))}
        />
        <ActionTile
          icon={HandCoins}
          label={t("dash.logEbanja")}
          sub={t("ledgers.ebanja")}
          locked={!canCredit}
          onClick={guard("credit.give", () => setKukopaOpen(true))}
        />
      </div>

      <ExpenseDialog open={expenseOpen} onOpenChange={setExpenseOpen} />
      <KukopaDialog open={kukopaOpen} onOpenChange={setKukopaOpen} debtors={debtors} />
    </>
  );
}
