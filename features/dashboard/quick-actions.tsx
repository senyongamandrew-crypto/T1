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
      <span
        className={cn(
          "flex size-8 items-center justify-center rounded-lg",
          primary
            ? "bg-brand-foreground/15 text-brand-foreground"
            : locked
              ? "bg-muted text-muted-foreground"
              : "bg-muted text-foreground/70",
        )}
      >
        {locked ? <Lock className="size-4" /> : <Icon className="size-4" />}
      </span>
      <span className="mt-1.5 block text-left">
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
    "tap group flex min-h-[82px] flex-col items-start justify-between rounded-xl border p-2.5 text-left transition-all active:scale-[0.98]";

  if (href) {
    return (
      <Link
        href={href}
        className={cn(
          base,
          primary
            ? "border-brand bg-brand shadow-sm hover:bg-brand/90"
            : "bg-card hover:border-foreground/20 hover:bg-muted/40",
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
          ? "border-dashed bg-muted/40 opacity-80 hover:opacity-100"
          : "bg-card hover:border-foreground/20 hover:bg-muted/40",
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
          label={t("dash.logKukopa")}
          sub={t("ledgers.kukopa")}
          locked={!canCredit}
          onClick={guard("credit.give", () => setKukopaOpen(true))}
        />
      </div>

      <ExpenseDialog open={expenseOpen} onOpenChange={setExpenseOpen} />
      <KukopaDialog open={kukopaOpen} onOpenChange={setKukopaOpen} debtors={debtors} />
    </>
  );
}
