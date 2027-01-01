"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeftRight,
  Bell,
  Calculator,
  PackageOpen,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Ticket,
  Timer,
  WifiOff,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { usePlatform } from "@/components/providers/platform-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { useCapabilities } from "@/lib/hooks/use-capabilities";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CompletedSale } from "@/lib/db/pos";
import type { EscrowTransaction, ProductSellingUnit, ServingCondition } from "@/types/domain";
import { priceForCondition } from "@/lib/pos/serving";
import {
  addJobToCart,
  addToCart,
  cartBaseQty,
  lineKey,
  multiplierOf,
  removeLine,
  setLineQuantity,
  stepLine,
} from "@/lib/pos/cart";
import { usePosData } from "./use-pos-data";
import { ProductBrowser } from "./product-grid";
import { ChoiceDialog, type ChoicePick } from "./choice-dialog";
import { hasChoices } from "@/lib/menu/kitchen";
import { CartPanel, cartTotals, type CartLine } from "./cart-panel";
import { depositPerPiece } from "@/lib/pos/deposits";
import { VoiceEntryDialog } from "./voice-entry";
import { BarcodeScanner } from "@/components/shared/barcode-scanner";
import { findSaleMatch } from "@/lib/inventory/barcode";
import { useScanWedge } from "@/lib/hooks/use-scan-wedge";
import { CheckoutDialog } from "./checkout-dialog";
import { ReceiptDialog } from "./receipt-dialog";
import { EscrowQueue, EscrowShareDialog } from "./escrow";
import { DepositsSheet } from "./deposits-sheet";
import { VoidSaleSheet } from "./void-sale-sheet";
import { WarrantyLookupDialog } from "@/features/warranty/warranty-panel";
import { TradeInSheet } from "@/features/trade-in/trade-in-sheet";
import { PrintCalculatorDialog, type MeteredCartJob } from "@/features/metered/print-calculator";
import { SessionsBoard } from "@/features/metered/sessions-board";
import { sessionCharge } from "@/lib/metered/session";
import { LoyaltyBar, type LoyaltyCustomer } from "@/features/loyalty/loyalty-bar";
import { useLoyaltyConfig } from "@/features/loyalty/use-loyalty";
import { PinLockScreen } from "./staff-switch";
import { ManagerOverrideDialog } from "@/components/rbac/manager-override-dialog";
import { DEFAULT_DISCOUNT_LIMIT, type PaymentMethod } from "@/lib/domain";
import { discountDecision } from "@/lib/rbac";
import type { Approval } from "@/lib/db/staff";
import { ShiftGate, ShiftBanner } from "./shift-gate";
import { useBranchShift } from "@/lib/hooks/use-branch-shift";
import { planAllowsMarketing } from "@/lib/marketing/gate";
import { RedeemRewardButton } from "@/features/pos/redeem-reward";
import { LiveOrdersPanel, useLiveOrderBadge } from "./live-orders-panel";
import { orderLinesForTill, settleOrderOnSale } from "@/lib/db/orders";
import type { LiveOrderCard } from "@/lib/orders/live";
import type { PosProduct } from "./use-pos-data";
import type { CoreDepositRule } from "@/types/domain";

/** No rules loaded yet — the till must render before a switch is answered. */
const EMPTY_CORE_RULES = new Map<string, CoreDepositRule>();

export function PosScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { business, branch, can, role, staff, activeSession, pinLocked } = useSession();
  const shiftState = useBranchShift(business?.id, branch?.id);
  const { access } = usePlatform();
  /**
   * Maintenance window: this screen is only reachable through the emergency
   * door, so it takes cash and nothing else. The guard in `completeSale` is the
   * backstop; hiding the other tenders is the courtesy.
   */
  // Maintenance pauses the money rails, never the till.
  const moneyRailsBlocked = access.state === "maintenance";
  // Feature gates. A scanner that the shop never bought and a float the shop
  // never counts are clutter, and clutter at a busy till costs taps.
  const scanOn = useFeature("barcode_scanning");
  const floatOn = useFeature("float_shift_tracking");
  // A refundable empty only exists while the shop charges for one; with the
  // switch off no line is born with a deposit, so nothing new is held.
  const depositsOn = useFeature("crate_deposits");
  // Points are a phone number and a sum of rows. Off, the bar is not drawn and
  // the checkout offers no redemption at all.
  const loyaltyOn = useFeature("loyalty_points");
  // A phone sold with a promise, and a phone bought back: both are questions the
  // counter answers without leaving the till.
  const warrantyOn = useFeature("warranty_records");
  const tradeInOn = useFeature("trade_ins");
  // A page or a minute is priced by a price list, not a sticker: the calculator
  // and the station board come and go with the switch, and the price lists that
  // fed them stay put.
  const meteredOn = useFeature("metered_services");
  // A core is a deposit on the old part: the till shows it on the line and the
  // receipt charges it, and the returns board chases it.
  const coreOn = useFeature("core_exchange_ledger");
  const loyaltyConfig = useLoyaltyConfig(loyaltyOn ? branch?.id : undefined);
  const data = usePosData(business?.id, branch?.id);
  /** Core rules are read once per render pass, not per product tap. */
  const coreRules = data?.coreRules ?? EMPTY_CORE_RULES;

  const [lines, setLines] = React.useState<CartLine<PosProduct>[]>([]);
  const [query, setQuery] = React.useState("");
  const [category, setCategory] = React.useState<string | null>(null);
  const [voiceOpen, setVoiceOpen] = React.useState(false);
  /** The dish whose sides the waiter is choosing right now. */
  const [choiceProduct, setChoiceProduct] = React.useState<PosProduct | null>(null);
  const [scanOpen, setScanOpen] = React.useState(false);
  /** What the last good scan put in the cart — the overlay shows it under the lens. */
  const [lastScan, setLastScan] = React.useState<string | null>(null);
  const [checkoutOpen, setCheckoutOpen] = React.useState(false);
  /**
   * The rail the invoice is set to. Chosen on the panel, carried into the
   * checkout sheet, and reset when the bill is paid so the next customer does
   * not inherit somebody else's MoMo.
   */
  const [payMethod, setPayMethod] = React.useState<PaymentMethod>("cash");
  const [cartOpen, setCartOpen] = React.useState(false);
  const [receipt, setReceipt] = React.useState<CompletedSale | null>(null);
  const [receiptOpen, setReceiptOpen] = React.useState(false);
  const [escrowShare, setEscrowShare] = React.useState<{
    pin: string;
    orderRef: string;
    escrow: EscrowTransaction;
  } | null>(null);

  /**
   * Discounts. The cashier sets a whole-shilling amount; whether it may go
   * through without asking is a policy decision (`discountDecision`), not a UI
   * one — above the shop's limit the phone goes to a manager, whose PIN is
   * written into the audit trail next to the cashier's name.
   */
  const [discount, setDiscount] = React.useState(0);
  const [discountOpen, setDiscountOpen] = React.useState(false);
  const [discountDraft, setDiscountDraft] = React.useState("");
  const [approval, setApproval] = React.useState<Approval | null>(null);
  const [overrideOpen, setOverrideOpen] = React.useState(false);
  const [pendingDiscount, setPendingDiscount] = React.useState(0);
  /** The empties queue, opened from the header when the shop takes deposits. */
  const [depositsOpen, setDepositsOpen] = React.useState(false);
  const [voidsOpen, setVoidsOpen] = React.useState(false);
  const [warrantyOpen, setWarrantyOpen] = React.useState(false);
  const [tradeInOpen, setTradeInOpen] = React.useState(false);
  const [printOpen, setPrintOpen] = React.useState(false);
  const [sessionsOpen, setSessionsOpen] = React.useState(false);
  /** The customer the phone lookup found, with their live ledger balance. */
  const [loyaltyCustomer, setLoyaltyCustomer] = React.useState<LoyaltyCustomer | null>(null);
  /**
   * Till or board. The two halves of a service are one screen apart, never a
   * separate tab: a waiter carrying a plate does not go hunting through a menu.
   */
  const [sellView, setSellView] = React.useState<"till" | "orders">("till");
  /** The guest order loaded into this cart, so paying it closes the table. */
  const [handoff, setHandoff] = React.useState<{ tabId: string; tabCode: string; orderNumber: string } | null>(null);
  /**
   * A board of guest orders belongs to a kitchen. A duka has no plates coming
   * out of a pass, so the toggle never appears there and Sell stays a till.
   */
  // The live board belongs to a trade that serves guests, not to a shop that
  // happens to have a kitchen flag on: one answer, from the capability table.
  const caps = useCapabilities();
  const ordersBoardOn = caps.hasLiveOrdersQueue;
  const liveBadge = useLiveOrderBadge(ordersBoardOn ? branch?.id : undefined);

  const totals = cartTotals(lines, discount);
  const discountLimit =
    typeof business?.settings?.discount_limit === "number"
      ? business.settings.discount_limit
      : DEFAULT_DISCOUNT_LIMIT;

  /** Clear everything that was authorised for a cart that no longer exists. */

  const resetDiscount = () => {
    setDiscount(0);
    setApproval(null);
    setPendingDiscount(0);
  };

  function applyDiscount(amount: number) {
    const decision = discountDecision({
      role,
      overrides: staff?.permission_overrides ?? null,
      amount,
      limit: discountLimit,
    });
    if (decision === "needs_approval") {
      setPendingDiscount(amount);
      setOverrideOpen(true);
      return;
    }
    if (decision === "denied") {
      toast.error(t("deny.sale.discount"));
      return;
    }
    setDiscount(amount);
    setApproval(null);
    setDiscountOpen(false);
  }

  /**
   * Add packages to the cart. The stock guard is in base units across every
   * pack size, so "one sack" and "three half-kilos" of the same flour cannot
   * together promise more than the shelf holds.
   */
  const addProduct = React.useCallback(
    (
      product: PosProduct,
      unit: ProductSellingUnit | null = product.sell_unit,
      quantity = 1,
      unitPrice?: number,
      serving?: ServingCondition | null,
      choice?: Pick<ChoicePick, "modifiers" | "choices"> | null,
    ) => {
      setLines((prev) => {
        const result = addToCart({
          lines: prev,
          product,
          unit,
          quantity,
          unitPrice,
          serving,
          modifiers: choice?.modifiers,
          choices: choice?.choices,
          deposit: depositsOn
            ? depositPerPiece({ product, serving: serving ?? null })
            : 0,
          // One core per piece, from the product's own rule.
          core: coreOn ? Math.round(coreRules.get(product.id)?.core_value_ugx ?? 0) : 0,
        });
        if (result.status === "stock") {
          const free = Math.floor(
            Math.max(0, product.base_stock - cartBaseQty(prev, product.id)) /
              multiplierOf(unit),
          );
          toast.warning(
            free > 0
              ? `${product.name}: only ${free} left in that pack`
              : `${product.name}: not enough stock`,
          );
        }
        return result.lines;
      });
    },
    [depositsOn, coreOn, coreRules],
  );

  const inc = (key: string) =>
    setLines((prev) => stepLine(prev, key, 1));
  const dec = (key: string) => setLines((prev) => stepLine(prev, key, -1));
  const setQuantity = (key: string, quantity: number) =>
    setLines((prev) => setLineQuantity(prev, key, quantity));
  const remove = (key: string) => setLines((prev) => removeLine(prev, key));

  /**
   * A metered job goes in as its own line: the page count is inside the price,
   * so it must never merge with the tile's product or with another job.
   */
  const addMeteredJob = (job: MeteredCartJob) =>
    setLines((prev) =>
      addJobToCart({
        lines: prev,
        product: job.product,
        unit: job.product.sell_unit,
        unitPrice: job.unitPrice,
        note: job.note,
        consumables: job.consumables,
        sessionId: null,
      }),
    );

  /**
   * A stopped session is billed at the figure frozen on it — never recomputed
   * here, or the customer would pay for the time it took to walk to the till.
   */
  const billSession = (session: Parameters<typeof sessionCharge>[0] & {
    id: string;
    station_name: string;
    total_ugx: number;
    service_name: string;
  }, product: PosProduct) =>
    setLines((prev) =>
      addJobToCart({
        lines: prev,
        product,
        unit: product.sell_unit,
        unitPrice: session.total_ugx,
        note: `${session.station_name} · ${sessionCharge(session, new Date().toISOString()).minutes} min`,
        consumables: [],
        sessionId: session.id,
      }),
    );

  /* Scanning / typing a barcode ------------------------------------------ */
  /**
   * A barcode belongs to a *package*, not only to a product: the same sugar has
   * one code on the sack and another on the half-kilo. Scanning either puts the
   * right pack in the cart.
   */
  const findByCode = (
    code: string,
  ): { product: PosProduct; unit: ProductSellingUnit | null } | undefined => {
    const hit = findSaleMatch<PosProduct, ProductSellingUnit>(data?.products ?? [], code);
    return hit ? { product: hit.product, unit: hit.unit ?? hit.product.sell_unit } : undefined;
  };

  const handleSearchEnter = () => {
    const found = findByCode(query);
    if (found) {
      addProduct(found.product, found.unit);
      setQuery("");
    }
  };

  /** Stock is somebody else's job; a cashier only gets the reminder. */
  const canAddToStock = can("stock.adjust");
  const handOffToStock = (code: string) => {
    try {
      window.sessionStorage.setItem("hax.scan.pending", code);
    } catch {
      /* private mode — the stock room can type it */
    }
    setScanOpen(false);
    router.push("/stock");
  };

  /**
   * One read, one line. A known sticker adds its own pack at the price the shelf
   * says today (the wholesale tier included), and an unknown one is a to-do for
   * the stock room — never a crash in the middle of somebody's shopping.
   */
  const handleScanned = (raw: string): boolean => {
    const code = raw.trim();
    const found = findByCode(code);
    if (found) {
      addProduct(found.product, found.unit);
      const price = found.unit?.retail_price ?? found.product.sell_price;
      const label = t("pos.scanAdded", { name: found.product.name });
      setLastScan(label);
      toast.success(label, {
        description: t("pos.scanPrice", {
          price: ugx(price),
          unit: found.unit?.unit_name ?? found.product.unit,
        }),
      });
      return true;
    }
    setLastScan(null);
    toast.error(t("scan.notFound"), {
      description: t("scan.notFoundHint", { code }),
      action: canAddToStock
        ? { label: t("scan.addToStock"), onClick: () => handOffToStock(code) }
        : { label: t("scan.searchManually"), onClick: () => setQuery(code) },
    });
    return false;
  };

  /**
   * A USB or Bluetooth gun is a keyboard that ends in Enter. On the till the
   * cashier is not typing anywhere, so the code goes straight onto the receipt
   * without a dialog.
   */
  useScanWedge(
    (code) => {
      handleScanned(code);
    },
    { enabled: scanOn && !scanOpen },
  );

  /* Post-sale ------------------------------------------------------------- */
  /**
   * A guest's order, loaded into the till exactly as it was ordered.
   *
   * The lines are put in **without** the shelf guard on purpose: the kitchen is
   * already cooking this plate, so a shelf count that went to zero after the
   * order cannot be allowed to silently drop it. The stock rule still holds where
   * it belongs — `completeSale` refuses a sale the shelf cannot cover, and the
   * cashier sees that at the moment the money is taken, not a missing line now.
   */
  const loadOrderIntoCart = React.useCallback(
    async (card: LiveOrderCard) => {
      const rows = await orderLinesForTill(card.slip.tab_id);
      if (rows.length === 0) {
        toast.error(t("live.empty"));
        return;
      }
      const missing: string[] = [];
      setLines((prev) => {
        let next = prev;
        for (const row of rows) {
          const product = data?.products.find((item) => item.id === row.product_id);
          if (!product) {
            missing.push(row.product_name);
            continue;
          }
          const quantity = Math.max(0, Math.round(row.qty) - Math.round(row.void_qty));
          if (quantity === 0) continue;
          const unit = product.sell_unit ?? null;
          const signature = row.modifiers.join("|");
          const key = `${lineKey(product.id, unit?.id ?? null, null)}${signature ? `::${signature}` : ""}`;
          const found = next.find((line) => line.key === key);
          next = found
            ? next.map((line) =>
                line.key === key
                  ? { ...line, quantity: line.quantity + quantity, unitPrice: row.unit_price }
                  : line,
              )
            : [
                ...next,
                {
                  key,
                  product,
                  unit,
                  quantity,
                  unitPrice: Math.round(row.unit_price),
                  modifiers: row.modifiers,
                  choices: signature || undefined,
                },
              ];
        }
        return next;
      });
      setHandoff({ tabId: card.slip.tab_id, tabCode: card.slip.tab_code, orderNumber: card.slip.order_number });
      setSellView("till");
      if (missing.length > 0) {
        toast.warning(t("live.empty"), { description: missing.join(" · ") });
      } else {
        toast.success(t("live.loaded"), { description: t("live.loadedBody") });
      }
    },
    [data?.products, t],
  );

  function handleComplete(result: CompletedSale, meta?: { pin: string; orderRef: string }) {
    // Paying a table closes it: the sale and the order point at each other.
    if (handoff && business && branch && staff) {
      const tab = handoff;
      setHandoff(null);
      void settleOrderOnSale({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        tabId: tab.tabId,
        saleId: result.sale.id,
      }).catch(() => {
        // The money moved; a closed-tab failure must never fail the sale.
        toast.error(t("live.loadedElsewhere"));
      });
    }
    setLines([]);
    setPayMethod("cash");
    // The points were spent on that bill; the next customer starts at zero.
    setLoyaltyCustomer(null);
    setReceipt(result);
    if (meta && result.escrow) {
      setEscrowShare({ pin: meta.pin, orderRef: meta.orderRef, escrow: result.escrow });
      setReceiptOpen(false);
    } else {
      setReceiptOpen(true);
    }
  }

  if (!data) return <PosSkeleton />;

  /**
   * A shared phone with nobody signed in shows the lock, not the till. It is a
   * separate return, not an overlay: a blur over a cart is still a cart, and the
   * last customer's prices should not be readable by whoever picks the phone up.
   */
  if (pinLocked && !activeSession) {
    return (
      <div className="space-y-3 pb-24 lg:pb-0">
        <div className="flex items-end justify-between gap-3">
          <h1 className="truncate font-display text-[22px] font-bold leading-tight tracking-tight">
            {t("pos.title")}
          </h1>
        </div>
        <PinLockScreen />
      </div>
    );
  }

  return (
    <div className="space-y-3 pb-24 lg:pb-0">
      {/* header ------------------------------------------------------------ */}
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate font-display text-[22px] font-bold leading-tight tracking-tight">
            {t("pos.title")}
          </h1>
          <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">
            {t("dash.txCount", { count: data.today.count })} · {ugx(data.today.total)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {/* A deposit the shop cannot give back is a debt with no door. */}
          {depositsOn ? (
            <button
              type="button"
              onClick={() => setDepositsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground hover:border-foreground/40 hover:text-foreground"
            >
              <PackageOpen className="size-3.5" aria-hidden />
              {t("deposit.button")}
            </button>
          ) : null}
          {/* "Is this one still covered?" is answered at the counter, with the
              phone in the customer's hand. */}
          {warrantyOn ? (
            <button
              type="button"
              onClick={() => setWarrantyOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground hover:border-foreground/40 hover:text-foreground"
            >
              <ShieldCheck className="size-3.5" aria-hidden />
              {t("warranty.open")}
            </button>
          ) : null}
          {/* The shop buys a phone back at the same counter it sells one. */}
          {tradeInOn ? (
            <button
              type="button"
              onClick={() => setTradeInOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground hover:border-foreground/40 hover:text-foreground"
            >
              <ArrowLeftRight className="size-3.5" aria-hidden />
              {t("tradeIn.open")}
            </button>
          ) : null}
          {/* "How much is 24 colour pages?" — answered before the machine runs. */}
          {meteredOn ? (
            <>
              <button
                type="button"
                onClick={() => setPrintOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground hover:border-foreground/40 hover:text-foreground"
              >
                <Calculator className="size-3.5" aria-hidden />
                {t("metered.open")}
              </button>
              <button
                type="button"
                onClick={() => setSessionsOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground hover:border-foreground/40 hover:text-foreground"
              >
                <Timer className="size-3.5" aria-hidden />
                {t("metered.board")}
              </button>
            </>
          ) : null}
          {/* A mistake found two minutes after the customer leaves has to be
              fixable at the same counter, by the person allowed to fix it. */}
          {can("sale.void") ? (
            <button
              type="button"
              onClick={() => setVoidsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground hover:border-foreground/40 hover:text-foreground"
            >
              <RotateCcw className="size-3.5" aria-hidden />
              {t("loyalty.void")}
            </button>
          ) : null}
          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wide text-success">
            <WifiOff className="size-3.5" aria-hidden />
            {t("pos.offlineReady")}
          </span>
        </div>
      </div>

      {/* Who is at the till now comes from the drawer banner: a hand-over goes
          through that person's passkey, so there is no second, unauthenticated
          way to become somebody else on this till. */}

      {/* Till or board. Two halves of one service, one tap apart: a waiter
          carrying a plate must never have to hunt through a menu to find the
          order they are carrying it for. */}
      {ordersBoardOn ? (
      <div
        className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/40 p-1"
        role="group"
        aria-label={t("live.title")}
      >
        <button
          type="button"
          onClick={() => setSellView("till")}
          aria-pressed={sellView === "till"}
          className={cn(
            "flex h-9 items-center justify-center gap-1.5 rounded-md text-[12px] font-semibold transition-colors",
            sellView === "till" ? "bg-foreground text-background shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <ShoppingCart className="size-3.5" aria-hidden />
          {t("live.till")}
        </button>
        <button
          type="button"
          onClick={() => setSellView("orders")}
          aria-pressed={sellView === "orders"}
          className={cn(
            "flex h-9 items-center justify-center gap-1.5 rounded-md text-[12px] font-semibold transition-colors",
            sellView === "orders" ? "bg-foreground text-background shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Bell className="size-3.5" aria-hidden />
          {t("live.orders")}
          {liveBadge > 0 ? (
            <span
              role="status"
              aria-label={liveBadge === 1 ? t("live.badgeOne") : t("live.badgeMany", { count: liveBadge })}
              className={cn(
                "rounded px-1 text-[9.5px] font-bold tabular",
                sellView === "orders" ? "bg-background/20" : "bg-brand/15 text-brand",
              )}
            >
              {liveBadge}
            </span>
          ) : null}
        </button>
      </div>
      ) : null}

      {/* What this cart is for: the table whose order was loaded into it. */}
      {handoff ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border bg-brand/5 px-3 py-2">
          <div className="min-w-0">
            <p className="truncate text-[11.5px] font-semibold">
              {handoff.tabCode} · {t("live.order")} #{handoff.orderNumber}
            </p>
            <p className="truncate text-[10px] text-muted-foreground">{t("live.loadedBody")}</p>
          </div>
          <button
            type="button"
            onClick={() => setHandoff(null)}
            className="shrink-0 rounded-md border px-2 py-1 text-[10.5px] font-semibold text-muted-foreground hover:text-foreground"
          >
            {t("common.cancel")}
          </button>
        </div>
      ) : null}

      {/* The drawer's own session — who is on it, since when, with what float. */}
      {sellView === "till" && shiftState?.shift ? <ShiftBanner state={shiftState} /> : null}

      {ordersBoardOn && sellView === "orders" ? (
        <LiveOrdersPanel onSendToTill={(card) => void loadOrderIntoCart(card)} />
      ) : shiftState?.shift ? (
        <>
        {/* A reward code is spent from the till, inside a shift, so the redemption
            carries the operator and the drawer it was honoured from. The button is
            absent on a plan without the marketing module — nothing else changes. */}
        {business && planAllowsMarketing(business.plan) && staff ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
            <span className="text-[11px] leading-snug text-muted-foreground">{t("pos.redeemHint")}</span>
            <RedeemRewardButton
              ctx={{
                business_id: business.id,
                branch_id: branch?.id ?? null,
                staff: { id: staff.id, full_name: staff.full_name },
                role,
              }}
              shiftId={shiftState.shift?.id ?? null}
            />
          </div>
        ) : null}
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-2.5">
            {loyaltyOn ? (
              <LoyaltyBar
                config={loyaltyConfig}
                customer={loyaltyCustomer}
                onCustomer={setLoyaltyCustomer}
              />
            ) : null}
            <ProductBrowser
              grouped={caps.hasRestaurantMenu}
              products={data.products}
              categories={data.categories}
              query={query}
              onQuery={setQuery}
              category={category}
              onCategory={setCategory}
              onPick={(p, unit, serving) => {
                // A dish with sides asks one question first; one without goes
                // straight in, which is the tap a busy bar counts in seconds.
                if (!serving && hasChoices(p)) {
                  setChoiceProduct(p);
                  return;
                }
                if (serving) {
                  // One base piece, priced by the condition; the shelf count is the
                  // same one every other sale of this bottle draws from.
                  addProduct(p, null, 1, priceForCondition(p, serving), serving);
                  return;
                }
                addProduct(p, unit);
              }}
              onVoice={() => setVoiceOpen(true)}
              onScan={() => {
                setLastScan(null);
                setScanOpen(true);
              }}
            />
          </div>

          {/* desktop cart ---------------------------------------------------- */}
          <aside className="hidden lg:block">
            <div className="hax-card sticky top-20 flex max-h-[calc(100dvh-6rem)] flex-col p-3">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="font-display text-[13px] font-bold">{t("pos.invoice")}</h2>
                <span className="text-[10px] font-semibold text-muted-foreground">
                  {t("pos.cartLines", { count: totals.count })}
                </span>
              </div>
              <CartPanel
                lines={lines}
                onInc={inc}
                onDec={dec}
                onQuantity={setQuantity}
                onRemove={remove}
                onCharge={() => setCheckoutOpen(true)}
                onClear={() => {
                  setLines([]);
                  resetDiscount();
                }}
                discount={totals.discount}
                onDiscount={() => {
                  setDiscountDraft(discount ? String(discount) : "");
                  setDiscountOpen(true);
                }}
                onRemoveDiscount={() => resetDiscount()}
                method={payMethod}
                onMethod={setPayMethod}
                className="min-h-0 flex-1"
              />
            </div>
          </aside>
        </div>
        </>
      ) : (
        <ShiftGate />
      )}

      {/* empties queue ------------------------------------------------------ */}
      <DepositsSheet open={depositsOpen} onOpenChange={setDepositsOpen} />
      <VoidSaleSheet open={voidsOpen} onOpenChange={setVoidsOpen} />
      <WarrantyLookupDialog open={warrantyOpen} onOpenChange={setWarrantyOpen} />
      <TradeInSheet open={tradeInOpen} onOpenChange={setTradeInOpen} />
      <PrintCalculatorDialog
        open={printOpen}
        onOpenChange={setPrintOpen}
        products={data?.products ?? []}
        onAdd={addMeteredJob}
      />
      <Dialog open={sessionsOpen} onOpenChange={setSessionsOpen}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Timer className="size-4" aria-hidden />
              {t("metered.boardTitle")}
            </DialogTitle>
            <DialogDescription>{t("metered.boardHint")}</DialogDescription>
          </DialogHeader>
          <SessionsBoard
            compact
            products={data?.products ?? []}
            onBill={(session, _service, product) => {
              billSession(session, product);
              setSessionsOpen(false);
            }}
          />
        </DialogContent>
      </Dialog>

      {/* escrow queue ------------------------------------------------------ */}
      <EscrowQueue escrows={data.heldEscrows} />

      {/* mobile cart bar --------------------------------------------------- */}
      {lines.length > 0 && (
        <button
          type="button"
          onClick={() => setCartOpen(true)}
          className="fixed inset-x-3 bottom-[76px] z-30 flex items-center gap-2.5 rounded-lg border border-brand bg-brand px-3 py-2.5 text-brand-foreground shadow-raised lg:hidden"
        >
          <span className="relative flex size-8 items-center justify-center rounded-lg bg-black/15">
            <ShoppingCart className="size-4" />
            <span className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-ink text-[9px] font-bold text-background">
              {totals.count}
            </span>
          </span>
          <span className="min-w-0 flex-1 text-left">
            <span className="block text-[12px] font-bold leading-tight">{t("pos.viewOrderBar")}</span>
            <span className="block text-[10px] opacity-80">
              {t("pos.itemsCount", { count: totals.count })}
            </span>
          </span>
          <span className="shrink-0 font-display text-[15px] font-bold tabular">
            {ugx(totals.total)}
          </span>
        </button>
      )}

      {/* mobile cart sheet -------------------------------------------------- */}
      <Dialog open={cartOpen} onOpenChange={setCartOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShoppingBag className="size-4" />
              {t("pos.invoice")}
            </DialogTitle>
            <DialogDescription>{t("pos.itemsCount", { count: totals.count })}</DialogDescription>
          </DialogHeader>
          <CartPanel
            lines={lines}
            onInc={inc}
            onDec={dec}
            onQuantity={setQuantity}
            onRemove={remove}
            onCharge={() => {
              setCartOpen(false);
              setCheckoutOpen(true);
            }}
            onClear={() => {
              setLines([]);
              setCartOpen(false);
              resetDiscount();
            }}
            discount={totals.discount}
            onDiscount={() => {
              setCartOpen(false);
              setDiscountDraft(discount ? String(discount) : "");
              setDiscountOpen(true);
            }}
            onRemoveDiscount={() => resetDiscount()}
            method={payMethod}
            onMethod={setPayMethod}
          />
        </DialogContent>
      </Dialog>

      {/* how is it served -------------------------------------------------- */}
      <ChoiceDialog
        product={choiceProduct}
        open={Boolean(choiceProduct)}
        onOpenChange={(next) => {
          if (!next) setChoiceProduct(null);
        }}
        onConfirm={(pick) => {
          if (!choiceProduct) return;
          addProduct(choiceProduct, choiceProduct.sell_unit, 1, pick.unitPrice, null, pick);
          setChoiceProduct(null);
        }}
      />

      {/* scan to receipt ---------------------------------------------------- */}
      {scanOn ? (
      <BarcodeScanner
          open={scanOpen}
          onOpenChange={setScanOpen}
          onScan={(code) => handleScanned(code)}
          title={t("scan.tillTitle")}
          hint={t("scan.tillHint")}
          manualLabel={t("scan.manual")}
          manualPlaceholder={t("scan.manualPlaceholder")}
          manualAddLabel={t("scan.manualAdd")}
          torchLabel={t("scan.torch")}
          cameraDeniedLabel={t("scan.cameraDenied")}
          footer={
            <Button
              onClick={() => {
                setScanOpen(false);
                setCartOpen(true);
              }}
              className="w-full gap-1.5"
            >
              <ShoppingCart className="size-4" />
              {t("scan.done")}
            </Button>
          }
        >
          {/* The bill is the only thing that matters under the lens. */}
          <div className="flex items-baseline justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("scan.last")}
              </p>
              <p className="truncate text-[13px] font-semibold">
                {lastScan ?? t("scan.empty")}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-display text-lg font-bold tabular text-primary">{ugx(totals.total)}</p>
              <p className="text-[10px] font-semibold text-muted-foreground">
                {t("scan.items", { count: totals.count })}
              </p>
            </div>
          </div>
        </BarcodeScanner>
      ) : null}

      {/* dialogs ------------------------------------------------------------ */}
      <VoiceEntryDialog
        open={voiceOpen}
        onOpenChange={setVoiceOpen}
        products={data.products}
        onAdd={(parsed) => {
          for (const line of parsed) {
            if (!line.product) continue;
            addProduct(line.product, line.unit, line.quantity, line.unitPrice ?? undefined);
          }
        }}
      />

      <CheckoutDialog
        open={checkoutOpen}
        onOpenChange={setCheckoutOpen}
        lines={lines}
        loyalty={
          loyaltyOn && loyaltyConfig && loyaltyCustomer
            ? {
                customer: loyaltyCustomer.customer,
                balance: loyaltyCustomer.balance,
                config: loyaltyConfig,
              }
            : null
        }
        discount={totals.discount}
        approval={approval ? { id: approval.approved_by, full_name: approval.approved_by_name } : null}
        initialMethod={payMethod}
        onComplete={(result, escrowMeta) => {
          handleComplete(result, escrowMeta);
          resetDiscount();
        }}
        moneyRailsBlocked={moneyRailsBlocked}
      />

      <ReceiptDialog
        result={receipt}
        open={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        onNewSale={() => {
          setReceiptOpen(false);
          setReceipt(null);
        }}
      />

      <EscrowShareDialog
        data={escrowShare}
        onClose={() => setEscrowShare(null)}
        onDone={() => {
          setEscrowShare(null);
          setReceiptOpen(true);
        }}
      />

      {/* discount sheet ------------------------------------------------------ */}
      <Dialog open={discountOpen} onOpenChange={setDiscountOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Ticket className="size-4" />
              {t("pos.discountTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("pos.discountHint", { limit: ugx(discountLimit) })}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={discountDraft}
            onChange={(e) => setDiscountDraft(e.target.value.replace(/[^\d]/g, ""))}
            inputMode="numeric"
            autoFocus
            placeholder="0"
            className="h-12 text-center font-display text-[22px] font-bold tabular"
          />
          <div className="flex flex-wrap gap-1.5">
            {[1_000, 2_000, 5_000, 10_000].map((amount) => (
              <button
                key={amount}
                type="button"
                onClick={() => setDiscountDraft(String(amount + (Number(discountDraft) || 0)))}
                className="rounded-md border px-2 py-1 text-[11px] font-semibold tabular hover:border-foreground/40"
              >
                +{ugx(amount)}
              </button>
            ))}
          </div>
          {approval && (
            <p className="text-[11px] font-semibold text-success">
              {t("pos.discountApproved", { name: approval.approved_by_name })}
            </p>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setDiscountOpen(false)} className="flex-1">
              {t("common.cancel")}
            </Button>
            <Button
              className="flex-1"
              onClick={() => {
                const amount = Number(discountDraft) || 0;
                if (amount > totals.subtotal) {
                  toast.error(t("pos.discountTooBig"));
                  return;
                }
                applyDiscount(amount);
                setDiscountOpen(false);
              }}
            >
              {t("pos.applyDiscount")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ManagerOverrideDialog
        open={overrideOpen}
        onOpenChange={setOverrideOpen}
        permission="sale.discount"
        title={t("pos.discountTitle")}
        detail={`${ugx(pendingDiscount)} / ${ugx(totals.subtotal)}`}
        reason="discount above limit"
        onApproved={(result) => {
          setApproval(result);
          setDiscount(pendingDiscount);
          toast.success(t("pos.discountApproved", { name: result.approved_by_name }));
        }}
      />

      {!can("sale.create") && (
        <p className="text-center text-[11px] text-destructive">{t("common.notAllowed")}</p>
      )}
    </div>
  );
}

function PosSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-5 w-28" />
      <Skeleton className="h-11 rounded-lg" />
      <div className="flex gap-1.5">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-7 w-20 rounded-md" />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 12 }).map((_, i) => (
          <Skeleton key={i} className="h-[92px] rounded-lg" />
        ))}
      </div>
    </div>
  );
}

