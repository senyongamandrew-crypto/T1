"use client";

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { computeCapitalScore, offerFor, nextSteps, type CapitalScore, type CreditOffer } from "@/lib/growth/score";
import { splitSalesByVat, summariseEfris, taxPosition, type EfrisSummary, type TaxPosition, type VatSplit } from "@/lib/growth/tax";
import { summarisePostings, type TaxSummary } from "@/lib/tax/engine";
import { computePnl, PNL_PERIODS, type PnlPeriod, type PnlSummary } from "@/lib/ledgers/pnl";
import type { UssdWorld } from "@/lib/growth/ussd";
import { buildUssdWorld } from "@/lib/growth/ussd-world";
import type {
  Business,
  CreditEntry,
  EfrisRecord,
  Expense,
  Payment,
  Product,
  PurchaseOrder,
  Sale,
  SaleItem,
  StockLevel,
  TaxObligation,
  TaxPosting,
  TaxRule,
} from "@/types/domain";

export type GrowthWindow = {
  from: Date;
  to: Date;
  label: string;
  /** Days in the window, inclusive. */
  days: number;
};

/** The scoring lookback the lender actually uses: 90 days, like a SACCO would. */
export function scoreWindow(now: Date): GrowthWindow {
  const to = new Date(now);
  const from = new Date(now.getTime() - 89 * 86_400_000);
  from.setHours(0, 0, 0, 0);
  return { from, to, label: "Last 90 days", days: 90 };
}

/**
 * Tax is filed monthly, so the tax panel looks at the current calendar month.
 * The label is printed on screen, so it is formatted in the shop's language.
 */
export function taxWindow(now: Date, locale = "en-UG"): GrowthWindow {
  const from = new Date(now.getFullYear(), now.getMonth(), 1);
  const to = new Date(now);
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  return {
    from,
    to,
    label: new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(to),
    days,
  };
}

export type GrowthData = {
  business: Business | null;
  branchName: string;
  score: CapitalScore;
  offer: CreditOffer;
  steps: ReturnType<typeof nextSteps>;
  vatSplit: VatSplit;
  tax: TaxPosition;
  efris: EfrisSummary;
  /** Newest first, with the sale number so the queue reads like a device log. */
  efrisQueue: { record: EfrisRecord; sale: Sale | null }[];
  obligations: TaxObligation[];
  /** Every tax rule (live or expired) — what the configuration panel lists. */
  taxRules: TaxRule[];
  /** The tax ledger for the business, unfiltered: the report panel picks a window. */
  taxPostings: TaxPosting[];
  /** This month, from the ledger — never re-estimated from sales. */
  ledgerSummary: TaxSummary;
  ussd: UssdWorld;
  /** Open purchase orders behind the USSD world, for the delivery-PIN write. */
  orders: PurchaseOrder[];
  window: GrowthWindow;
  taxWindow: GrowthWindow;
  /** The same front-door/back-door statement Ledgers shows. */
  pnl: Record<PnlPeriod, PnlSummary>;
};

export function useGrowthData(
  businessId: string | undefined,
  branchId: string | undefined,
): GrowthData | null {
  // The tax period is printed on screen ("December 2025"), so it follows the
  // interface language like every other label on the page.
  const { intlLocale } = useI18n();
  return useLiveQuery(async (): Promise<GrowthData | null> => {
    if (!branchId || !businessId) return null;
    const db = getDb();

    const [business, branch, products, stockLevels, sales, payments, expenses, efrisRows, obligations, orders, ledger, taxRules, taxPostings] =
      await Promise.all([
        db.businesses.get(businessId),
        db.branches.get(branchId),
        db.products.where("business_id").equals(businessId).toArray(),
        db.stock_levels.where("branch_id").equals(branchId).toArray(),
        db.sales.where("branch_id").equals(branchId).toArray(),
        db.payments.where("branch_id").equals(branchId).toArray(),
        db.expenses.where("branch_id").equals(branchId).toArray(),
        db.efris_tax_records.where("branch_id").equals(branchId).toArray(),
        db.tax_obligations.where("business_id").equals(businessId).toArray(),
        db.purchase_orders.where("branch_id").equals(branchId).toArray(),
        db.customers_credit_ledger.where("business_id").equals(businessId).toArray(),
        db.tax_rules.where("business_id").equals(businessId).toArray(),
        db.tax_postings.where("business_id").equals(businessId).toArray(),
      ]);

    const now = new Date();
    const window = scoreWindow(now);
    const tWindow = taxWindow(now, intlLocale);

    const saleIds = new Set(sales.map((s) => s.id));
    const items: SaleItem[] = saleIds.size
      ? (await db.sale_items.where("business_id").equals(businessId).toArray()).filter((i) =>
          saleIds.has(i.sale_id),
        )
      : [];

    const score = computeCapitalScore({
      sales: sales as Sale[],
      payments: payments as Payment[],
      stockLevels: stockLevels as StockLevel[],
      products: products as Product[],
      creditEntries: ledger as CreditEntry[],
      now,
    });
    const offer = offerFor(score.total, { monthlyRevenue: score.metrics.monthlyRevenue });
    const steps = nextSteps(score);

    const vatSplit = splitSalesByVat({
      sales: sales as Sale[],
      items,
      products: products as Product[],
      from: tWindow.from,
      to: tWindow.to,
    });
    const vatRegistered = business?.settings?.vat_registered !== false;
    const tax = taxPosition({
      vatRegistered,
      split: vatSplit,
      expenses: expenses as Expense[],
      from: tWindow.from,
      to: tWindow.to,
      annualTurnover: score.metrics.monthlyRevenue * 12,
    });

    const branchEfris = (efrisRows as EfrisRecord[]).sort((a, b) =>
      (b.submitted_at ?? "").localeCompare(a.submitted_at ?? ""),
    );
    const efris = summariseEfris(branchEfris);
    const saleById = new Map(sales.map((s) => [s.id, s]));
    const efrisQueue = branchEfris.slice(0, 6).map((record) => ({
      record,
      sale: record.sale_id ? saleById.get(record.sale_id) ?? null : null,
    }));

    // One pure builder for the bot's world, shared with scripts/check-growth.ts.
    const { world: ussd, orders: botOrders } = buildUssdWorld({
      shopName: business?.name ?? "Hax",
      branchName: branch?.name ?? "Shop",
      products: products as Product[],
      stockLevels: stockLevels as StockLevel[],
      sales: sales as Sale[],
      saleItems: items,
      orders: orders as PurchaseOrder[],
      ledger: ledger as CreditEntry[],
      now,
    });

    return {
      business: business ?? null,
      branchName: branch?.name ?? "Shop",
      score,
      offer,
      steps,
      vatSplit,
      tax,
      efris,
      efrisQueue,
      obligations: (obligations as TaxObligation[]).sort((a, b) => a.due_date.localeCompare(b.due_date)),
      taxRules: (taxRules as TaxRule[])
        .filter((rule) => rule.deleted_at === null)
        .sort((a, b) => b.effective_from.localeCompare(a.effective_from) || a.name.localeCompare(b.name)),
      taxPostings: (taxPostings as TaxPosting[]).filter((row) => row.deleted_at === null),
      ledgerSummary: summarisePostings(
        (taxPostings as TaxPosting[]).filter((row) => row.deleted_at === null),
        { from: tWindow.from, to: tWindow.to },
      ),
      ussd,
      orders: botOrders,
      window,
      taxWindow: tWindow,
      pnl: Object.fromEntries(
        PNL_PERIODS.map((period) => [
          period,
          computePnl({ sales: sales as Sale[], expenses: expenses as Expense[], period, now }),
        ]),
      ) as Record<PnlPeriod, PnlSummary>,
    };
  }, [branchId, businessId, intlLocale]) ?? null;
}
