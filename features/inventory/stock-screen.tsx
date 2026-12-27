"use client";

/**
 * Module 2 — Stock.
 *
 * The screen answers three questions in the order a shop owner asks them:
 *   1. What is running out?           (filters + one glance at the list)
 *   2. What did it cost and what do I make on it?  (buying / selling / margin)
 *   3. What do I need to order, and can I order it from a basic phone?
 */

import * as React from "react";
import {
  ArrowDownUp,
  Boxes,
  CircleOff,
  CircleCheck,
  PackageCheck,
  CalendarClock,
  ClipboardList,
  FlaskConical,
  MapPin,
  PackageMinus,
  PackagePlus,
  PencilLine,
  Search,
  Skull,
  TriangleAlert,
  Truck,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import type { TranslationKey } from "@/lib/i18n";
import { ugx, ugxCompact, ugxPerUnit, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { expiringLabel, formatDayShort } from "@/lib/inventory/labels";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/shared/stat-card";
import { Section } from "@/components/shared/section";
import { EmptyState } from "@/components/shared/bits";
import { useInventoryData, type InventoryRow } from "./use-inventory-data";
import { profileOf } from "@/lib/categories/registry";
import { isFrontDoorItem, isRawIngredient } from "@/lib/menu/kitchen";
import { setDishAvailability } from "@/lib/db/menu";
import { markOrderReceived } from "@/lib/db/inventory";
import type { PurchaseOrder } from "@/types/domain";
import { IntakeSheet } from "./intake-sheet";
import { WastageSheet } from "./wastage-sheet";
import { TesterSheet } from "./tester-sheet";
import { ShelfBadge } from "./shelf-badge";
import { ShelfMapSheet } from "./shelf-map-sheet";
import { ProductSheet } from "./product-sheet";
import { DishSheet } from "./dish-sheet";
import { BatchHealth } from "./batch-health";
import { PurchaseOrderSheet } from "./purchase-order-sheet";
import { ScanReceiveFlow } from "./scan-receive";
import { ScanLine } from "lucide-react";

type Filter = "all" | "low" | "out" | "expiring";

const FILTERS: { key: Filter; icon: React.ElementType }[] = [
  { key: "all", icon: Boxes },
  { key: "low", icon: TriangleAlert },
  { key: "out", icon: PackageMinus },
  { key: "expiring", icon: CalendarClock },
];

/**
 * How an order reads once it is no longer just "sent". Partial receipt is the
 * normal state of a delivery in Uganda — the lorry brings what it has — so it gets
 * its own label and tone rather than looking like a draft nobody sent.
 */
const PO_BADGE: Record<
  "draft" | "partially_received" | "received" | "cancelled",
  { key: TranslationKey; variant: "muted" | "warning" | "success" | "danger" }
> = {
  draft: { key: "inv.poDraft", variant: "muted" },
  partially_received: { key: "inv.poPartial", variant: "warning" },
  received: { key: "inv.poReceived", variant: "success" },
  cancelled: { key: "inv.poCancelled", variant: "danger" },
};

export function StockScreen() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { branch, business, staff, role, can, requirePermission } = useSession();
  const data = useInventoryData(business?.id, branch?.id);

  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<Filter>("all");
  const [intakeOpen, setIntakeOpen] = React.useState(false);
  const [wastageOpen, setWastageOpen] = React.useState(false);
  const [target, setTarget] = React.useState<InventoryRow | null>(null);
  const [orderOpen, setOrderOpen] = React.useState(false);
  const [productOpen, setProductOpen] = React.useState(false);
  const [productTarget, setProductTarget] = React.useState<string | null>(null);
  /** The item the "Open as tester" button was pressed on. */
  const [testerRow, setTesterRow] = React.useState<InventoryRow | null>(null);
  const [testerOpen, setTesterOpen] = React.useState(false);
  /** The shelf map — bins, placement and the refill alert. */
  const [shelfOpen, setShelfOpen] = React.useState(false);
  /** Scan-to-receive: the camera, the quick-restock sheet and Add Product. */
  const [scanOpen, setScanOpen] = React.useState(false);
  /** A barcode handed over from the till's "Add to stock" action. */
  const [pendingCode, setPendingCode] = React.useState<string | null>(null);
  /** A sticker on the lorry that is not in the catalogue yet. */
  const [productCode, setProductCode] = React.useState<string | null>(null);

  /**
   * A kitchen has two catalogues in one list, and they must never be read as
   * one. "Menu items" is what the till sells; "raw stock" is what the cook buys.
   * The split is a filter, not a second screen, so a dish and its chicken are
   * still one shelf, one search box and one set of numbers.
   */
  const hospitality = profileOf(business?.category).code === "food_beverage";
  const [stockSide, setStockSide] = React.useState<"menu" | "ingredient">("menu");
  /** The dish sheet — the short form — opened on a dish or a raw material. */
  const [dishOpen, setDishOpen] = React.useState(false);
  const [dishTarget, setDishTarget] = React.useState<string | null>(null);
  const [dishRole, setDishRole] = React.useState<"menu" | "ingredient">("menu");

  /**
   * The till sends an unknown barcode here through sessionStorage — the two
   * screens are separate routes, and a URL query would be lost on a static
   * export. It opens the same scan flow, so the sticker the cashier just read
   * is already in the box.
   */
  React.useEffect(() => {
    try {
      const pending = window.sessionStorage.getItem("hax.scan.pending");
      if (!pending) return;
      window.sessionStorage.removeItem("hax.scan.pending");
      setPendingCode(pending);
      setScanOpen(true);
    } catch {
      /* private mode: the cashier can scan it again */
    }
  }, []);

  const costVisible = can("product.view_cost");

  /** The rows on the side of the kitchen that is showing. */
  const scoped = React.useMemo(() => {
    if (!data) return [];
    if (!hospitality) return data.rows;
    // The front door is dishes *and* drinks together — that is the list the
    // counter works from. The back door is only what the kitchen buys.
    return stockSide === "menu"
      ? data.rows.filter((row) => isFrontDoorItem(row.product))
      : data.rows.filter((row) => isRawIngredient(row.product));
  }, [data, hospitality, stockSide]);

  /** How many rows sit on each side — the two numbers on the toggle. */
  const sideCounts = React.useMemo(() => {
    const rows = data?.rows ?? [];
    const menu = rows.filter((row) => isFrontDoorItem(row.product)).length;
    return { menu, ingredient: rows.length - menu };
  }, [data?.rows]);

  const counts = React.useMemo(() => {
    const rows = scoped;
    return {
      all: rows.length,
      low: rows.filter((r) => r.status === "low").length,
      out: rows.filter((r) => r.status === "out").length,
      expiring: rows.filter((r) => r.expiry === "expired" || r.expiry === "soon").length,
    };
  }, [scoped]);

  const rows = React.useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return scoped.filter((row) => {
      const matchesQuery =
        !q ||
        row.product.name.toLowerCase().includes(q) ||
        row.product.sku.toLowerCase().includes(q) ||
        (row.product.barcode ?? "").toLowerCase().includes(q);
      const matchesFilter =
        filter === "all" ||
        (filter === "low" && row.status === "low") ||
        (filter === "out" && row.status === "out") ||
        (filter === "expiring" && (row.expiry === "expired" || row.expiry === "soon"));
      return matchesQuery && matchesFilter;
    });
  }, [data, scoped, query, filter]);

  const openIntake = (row: InventoryRow | null = null) => {
    if (!requirePermission("stock.adjust")) return;
    setTarget(row);
    setIntakeOpen(true);
  };

  // Expiry alerts and the prep/spoilage log are features. Loss write-off
  // itself is core stock control and stays reachable from the row menu.
  const expiryOn = useFeature("expiry_tracking");
  const wasteOn = useFeature("prep_waste_logs");
  // A cosmetics counter, a salon or a pharmacy opens a piece for customers to
  // try; a duka never does, so the action is a switch and not a permanent icon.
  const testersOn = useFeature("tester_tracking");
  // A supermarket's bins and a hardware rack are places, not counts: the badge
  // and the map only exist for a shop that said it wants them.
  const shelvesOn = useFeature("shelf_locations");
  const filters = React.useMemo(() => (expiryOn ? FILTERS : FILTERS.filter((f) => f.key !== "expiring")), [expiryOn]);

  const openWastage = (row: InventoryRow | null = null) => {
    if (!requirePermission("stock.adjust")) return;
    setTarget(row);
    setWastageOpen(true);
  };

  const openTester = (row: InventoryRow) => {
    if (!requirePermission("stock.adjust")) return;
    setTesterRow(row);
    setTesterOpen(true);
  };

  /** `code` opens Add Product with a scanned sticker already in the box. */
  /**
   * "We have it / we have run out" — one press from the list, because that is
   * how a kitchen actually finds out: a waiter says the matooke is finished and
   * the owner is already walking past the screen. The write republishes the
   * guest page silently, so the QR menu and the till say the same thing.
   */
  const toggleAvailability = async (row: InventoryRow) => {
    if (!business || !branch || !staff || !requirePermission("stock.adjust")) return;
    const next = Boolean(row.product.sold_out);
    try {
      await setDishAvailability({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        productId: row.product.id,
        available: next,
      });
      toast.success(next ? t("inv.markedAvailable", { name: row.product.name }) : t("inv.markedSoldOut", { name: row.product.name }));
    } catch (error) {
      toast.error(t("err.save"), { description: error instanceof Error ? error.message : undefined });
    }
  };

  const openProduct = (productId: string | null = null, code: string | null = null) => {
    if (!requirePermission("stock.adjust")) return;
    // A kitchen gets the four-question dish form; a shop keeps the ladder form.
    if (hospitality) {
      setDishTarget(productId);
      setDishRole(stockSide);
      setDishOpen(true);
      return;
    }
    setProductTarget(productId);
    setProductCode(code);
    setProductOpen(true);
  };

  const openOrders = () => {
    if (!requirePermission("supplier.order")) return;
    setOrderOpen(true);
  };

  /** Closing a sent order: the lorry actually arrived. */
  const closeOrder = async (order: PurchaseOrder) => {
    if (!staff || !business) return;
    await markOrderReceived({
      ctx: { business_id: business.id, branch_id: order.branch_id, staff, role },
      order,
    });
    toast.success(t("inv.receivedToast", { po: order.po_no }));
  };

  if (!data) return <StockSkeleton />;

  const { kpi } = data;

  return (
    <div className="space-y-3 pb-4">
      {/* header ------------------------------------------------------------ */}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h1 className="font-display text-[22px] font-bold leading-tight tracking-tight">
            {t("inv.title")}
          </h1>
          <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">
            {branch?.name} · {kpi.skus} {t("stock.products").toLowerCase()} · {kpi.unitsOnHand}{" "}
            {t("inv.unitsOnHand")}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {wasteOn ? (
            <Button size="sm" variant="outline" onClick={() => openWastage()} className="gap-1.5">
              <Skull className="size-3.5" />
              <span className="hidden sm:inline">{t("inv.wastage")}</span>
            </Button>
          ) : null}
          {shelvesOn ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShelfOpen(true)}
              className="gap-1.5"
              title={t("shelf.title")}
            >
              <MapPin className="size-3.5" />
              <span className="hidden sm:inline">{t("shelf.mapButton")}</span>
              {data.shelfLocations.length > 0 && (
                <span className="rounded bg-muted px-1 text-[10px] font-bold tabular">
                  {data.shelfLocations.length}
                </span>
              )}
            </Button>
          ) : null}
          <Button
            size="sm"
            onClick={() => {
              if (!requirePermission("stock.adjust")) return;
              setPendingCode(null);
              setScanOpen(true);
            }}
            className="gap-1.5"
          >
            <ScanLine className="size-3.5" />
            <span className="hidden sm:inline">{t("inv.scanReceive")}</span>
            <span className="sm:hidden">{t("scan.title")}</span>
          </Button>
          <Button size="sm" variant="outline" onClick={() => openProduct(null)} className="gap-1.5">
            <PencilLine className="size-3.5" />
            <span className="hidden sm:inline">
              {hospitality
                ? stockSide === "ingredient"
                  ? t("inv.addRaw")
                  : t("inv.addDish")
                : t("prod.new")}
            </span>
          </Button>
          <Button size="sm" onClick={() => openIntake()} className="gap-1.5">
            <PackagePlus className="size-3.5" />
            {t("inv.receive")}
          </Button>
          <Button size="sm" variant="outline" onClick={openOrders} className="gap-1.5">
            <Truck className="size-3.5" />
            {t("inv.orderSupplies")}
            {counts.low + counts.out > 0 && (
              <span className="ml-0.5 rounded bg-black/15 px-1 text-[10px] font-bold">
                {counts.low + counts.out}
              </span>
            )}
          </Button>
        </div>
      </div>

      {/* KPI strip --------------------------------------------------------- */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <StatCard
          label={t("inv.stockAtCost")}
          value={costVisible ? ugx(kpi.costValue) : "•••"}
          hint={
            costVisible
              ? `${t("inv.retailValue")}: ${ugxCompact(kpi.retailValue)}`
              : t("stock.costLocked")
          }
          icon={Boxes}
          tone="brand"
          locked={!costVisible}
        />
        <StatCard
          label={t("inv.lowTitle")}
          value={String(kpi.lowCount)}
          hint={`${kpi.outCount} ${t("inv.outTitle").toLowerCase()}`}
          icon={TriangleAlert}
          tone={kpi.lowCount > 0 ? "warning" : "success"}
        />
        {expiryOn ? (
        <StatCard
          label={t("inv.expiringSoon")}
          value={String(kpi.expiringCount)}
          hint={kpi.expiredCount > 0 ? `${kpi.expiredCount} ${t("inv.expired").toLowerCase()}` : undefined}
          icon={CalendarClock}
          tone={kpi.expiringCount > 0 ? "warning" : "default"}
        />
        ) : null}
        <StatCard
          label={t("inv.lost30")}
          value={costVisible ? ugxCompact(kpi.wastageValue30) : "•••"}
          hint={`${kpi.wastageUnits30} ${t("inv.unitsOnHand")} · ${t("inv.lostHint")}`}
          icon={Skull}
          tone={kpi.wastageValue30 > 0 ? "danger" : "success"}
          locked={!costVisible}
        />
      </div>

      {/* the shelves that are running down -------------------------------- */}
      {shelvesOn ? <ShelfRestockStrip rows={data.rows} onOpenMap={() => setShelfOpen(true)} /> : null}

      {/* list -------------------------------------------------------------- */}
      <div className="hax-card overflow-hidden">
        <div className="space-y-2 border-b p-3">
          {/* Menu or pantry — one toggle, two catalogues, defaulting to what
              the counter sells. Only a kitchen has both. */}
          {hospitality ? (
            <div
              className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/40 p-1"
              role="group"
              aria-label={t("inv.splitLabel")}
            >
              {(["menu", "ingredient"] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => {
                    setStockSide(side);
                    setFilter("all");
                  }}
                  aria-pressed={stockSide === side}
                  className={cn(
                    "flex h-9 items-center justify-center gap-1.5 rounded-md text-[12px] font-semibold transition-colors",
                    stockSide === side
                      ? "bg-foreground text-background shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {side === "menu" ? t("inv.splitMenu") : t("inv.splitIngredient")}
                  <span
                    className={cn(
                      "rounded px-1 text-[9.5px] font-bold tabular",
                      stockSide === side ? "bg-background/20" : "bg-muted",
                    )}
                  >
                    {side === "menu" ? sideCounts.menu : sideCounts.ingredient}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`${t("common.search")} ${t("stock.products").toLowerCase()}`}
              className="pl-9"
              inputMode="search"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {filters.map(({ key, icon: Icon }) => {
              const label =
                key === "all"
                  ? t("inv.all")
                  : key === "low"
                    ? t("inv.lowTitle")
                    : key === "out"
                      ? t("inv.outTitle")
                      : t("inv.expiringFilter");
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  aria-pressed={filter === key}
                  className={cn(
                    "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors",
                    filter === key
                      ? "border-foreground bg-foreground text-background"
                      : "bg-card text-muted-foreground hover:border-foreground/25",
                  )}
                >
                  <Icon className="size-3" />
                  {label}
                  <span
                    className={cn(
                      "rounded px-1 text-[9.5px] font-bold tabular",
                      filter === key ? "bg-background/20" : "bg-muted",
                    )}
                  >
                    {counts[key]}
                  </span>
                </button>
              );
            })}
            <span className="ml-auto hidden shrink-0 items-center gap-1 text-[10.5px] text-muted-foreground sm:inline-flex">
              <ArrowDownUp className="size-3" />
              {rows.length} {t("common.items")}
            </span>
          </div>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon={Boxes}
            title={t("inv.none")}
            description={t("inv.noneHint")}
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                {t("common.clear")}
              </Button>
            }
          />
        ) : (
          <>
            {/* desktop column labels */}
            <div className="hidden items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground lg:flex">
              <span className="flex-1">{t("inv.product")}</span>
              <span className="w-24 text-right">
              {t("inv.buying")}
              <span className="ml-1 font-medium normal-case tracking-normal text-muted-foreground/70">
                / {t("inv.unit").toLowerCase()}
              </span>
            </span>
              <span className="w-24 text-right">{t("inv.selling")}</span>
              <span className="w-16 text-right">{t("inv.margin")}</span>
              <span className="w-20 text-right">{t("inv.onHand")}</span>
              <span className="w-28 text-right">{t("inv.expiry")}</span>
              <span className="w-[88px]" />
            </div>
            <ul className="divide-y">
              {rows.map((row) => (
                <StockRow
                  key={row.product.id}
                  row={row}
                  costVisible={costVisible}
                  onRestock={() => openIntake(row)}
                  onWastage={() => openWastage(row)}
                  onTester={testersOn ? () => openTester(row) : null}
                  shelfOn={shelvesOn}
                  onEdit={() => openProduct(row.product.id)}
                  onToggleAvailable={
                    hospitality && isFrontDoorItem(row.product)
                      ? () => void toggleAvailability(row)
                      : null
                  }
                />
              ))}
            </ul>
          </>
        )}
      </div>

      {/* expiry & batch health --------------------------------------------- */}
      {expiryOn ? (
        <BatchHealth data={data} costVisible={costVisible} onEditProduct={(id) => openProduct(id)} />
      ) : null}

      {/* purchase-order book ---------------------------------------------- */}
      <Section
        title={t("inv.poBook")}
        action={`${data.orders.length}`}
        padded={false}
        className="overflow-hidden"
      >
        {data.orders.length === 0 ? (
          <p className="px-3.5 py-6 text-center text-[12px] text-muted-foreground">{t("inv.poEmpty")}</p>
        ) : (
          <ul className="divide-y">
            {data.orders.slice(0, 5).map((order) => (
              <li key={order.id} className="flex items-center gap-2.5 px-3.5 py-2">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                  <ClipboardList className="size-3.5 text-muted-foreground" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-semibold">
                    {order.po_no} · {order.supplier_name}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {order.item_count} {t("common.items")} ·{" "}
                    {order.sent_at ? fmt.date(order.sent_at) : fmt.date(order.created_at)} ·{" "}
                    {order.channel === "ussd" ? "*284#" : order.channel === "whatsapp" ? "WhatsApp" : "—"}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-[12px] font-bold tabular">{ugxPlain(order.total)}</p>
                  {order.status === "sent" || order.status === "partially_received" ? (
                    <button
                      type="button"
                      onClick={() => void closeOrder(order)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-info/40 bg-info/10 px-1.5 text-[9.5px] font-bold uppercase tracking-wide text-info hover:bg-info/15"
                    >
                      <PackageCheck className="size-3" />
                      {order.status === "partially_received" ? t("inv.poReceiveMore") : t("inv.markReceived")}
                    </button>
                  ) : (
                    <Badge variant={PO_BADGE[order.status].variant}
                      size="sm"
                    >
                      {t(PO_BADGE[order.status].key)}
                    </Badge>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <IntakeSheet
        open={intakeOpen}
        onOpenChange={setIntakeOpen}
        data={data}
        initialProduct={target}
        onAddToCatalogue={(code) => openProduct(null, code)}
      />

      <WastageSheet
        open={wastageOpen}
        onOpenChange={setWastageOpen}
        data={data}
        initialProduct={target}
      />

      <ProductSheet
        open={productOpen}
        onOpenChange={(next) => {
          setProductOpen(next);
          if (!next) setProductCode(null);
        }}
        data={data}
        productId={productTarget}
        initialBarcode={productCode}
        lockBarcode={!!productCode}
        onExistingBarcode={(productId) => openProduct(productId)}
      />

      <DishSheet
        open={dishOpen}
        onOpenChange={(next) => {
          setDishOpen(next);
          if (!next) setDishTarget(null);
        }}
        data={data}
        productId={dishTarget}
        initialRole={dishRole}
        onOpenPackSizes={(id) => {
          // A crate→bottle ladder is the retail form's job; one tap hands the
          // same row over instead of growing a second pack editor here.
          setDishOpen(false);
          setDishTarget(null);
          openProduct(id);
        }}
      />

      <ScanReceiveFlow
        open={scanOpen}
        onOpenChange={(next) => {
          setScanOpen(next);
          if (!next) setPendingCode(null);
        }}
        data={data}
        initialCode={pendingCode}
        onConsumeInitialCode={() => setPendingCode(null)}
      />

      <PurchaseOrderSheet open={orderOpen} onOpenChange={setOrderOpen} data={data} />

      {/* where everything lives ------------------------------------------- */}
      <ShelfMapSheet open={shelfOpen} onOpenChange={setShelfOpen} />

      {/* open a sealed piece as a tester ---------------------------------- */}
      <TesterSheet
        open={testerOpen}
        onOpenChange={(next) => {
          setTesterOpen(next);
          if (!next) setTesterRow(null);
        }}
        row={testerRow}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Row                                                                         */
/* -------------------------------------------------------------------------- */

function StockRow({
  row,
  costVisible,
  onRestock,
  onWastage,
  onTester,
  shelfOn,
  onEdit,
  onToggleAvailable,
}: {
  row: InventoryRow;
  costVisible: boolean;
  onRestock: () => void;
  onWastage: () => void;
  /** Null when the shop does not track testers — the button is not drawn. */
  onTester: (() => void) | null;
  /** The shelf badge is drawn only for a shop running the shelf map. */
  shelfOn: boolean;
  onEdit: () => void;
  /** Front-door rows get a one-press "sold out / back on" beside edit. */
  onToggleAvailable: (() => void) | null;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const ratio = Math.min(100, (row.quantity / Math.max(row.reorder_level * 3, 1)) * 100);
  const tone = row.status === "out" ? "danger" : row.status === "low" ? "warning" : "success";
  const expiry = expiringLabel(row, t);

  return (
    <li className="px-3 py-2.5 transition-colors hover:bg-muted/40">
      <div className="flex items-center gap-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-base">
          {row.product.emoji ?? "📦"}
        </span>

        <div className="min-w-0 flex-1">
          {/* The name owns the whole width. A status badge in this line is what
              squeezed "Posho" into "P…" on a phone: the badge never shrank, so
              the name did. Every badge now sits on the metadata line below. */}
          <div className="line-clamp-2 text-[12.5px] font-semibold leading-tight">{row.product.name}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px] text-muted-foreground">
            {row.product.sold_out ? (
              <Badge variant="muted" size="sm">
                {t("inv.soldOut")}
              </Badge>
            ) : null}
            {row.status !== "ok" && (
              <Badge variant={row.status === "out" ? "danger" : "warning"} size="sm">
                {row.status === "out" ? t("inv.outTitle") : t("inv.lowTitle")}
              </Badge>
            )}
            {row.expiry === "expired" && (
              <Badge variant="danger" size="sm">
                {t("inv.expired")}
              </Badge>
            )}
            {row.expiry === "soon" && expiry && (
              <Badge variant="warning" size="sm">
                {expiry}
              </Badge>
            )}
            {shelfOn ? (
              <ShelfBadge bin={row.shelf_bin} low={row.shelf_low} title={t("shelf.badgeTitle", { bin: row.shelf_bin ?? "" })} />
            ) : null}
            <span className="font-mono text-[9.5px] uppercase">{row.product.sku}</span>
            <span>·</span>
            <span>
              {t("inv.reorderAtPacks", { count: row.reorder_packs, unit: row.display_unit })}
            </span>
            {row.cover_days !== null && (
              <>
                <span className="hidden sm:inline">·</span>
                <span className="hidden sm:inline">
                  {t("inv.daysCover")} {row.cover_days}d
                </span>
              </>
            )}
          </div>
        </div>

        {/* desktop money columns */}
        <div className="hidden items-center gap-2 lg:flex">
          <div className="w-24 text-right">
            <p
              className="text-[11.5px] font-semibold tabular"
              title={ugxPerUnit(row.avg_cost, row.product.base_unit)}
            >
              {costVisible ? ugxPlain(row.avg_cost_pack) : "•••"}
            </p>
          </div>
          <div className="w-24 text-right">
            <p className="text-[11.5px] font-semibold tabular">{ugxPlain(row.avg_sell_pack)}</p>
          </div>
          <div className="w-16 text-right">
            <p
              className={cn(
                "text-[11.5px] font-bold tabular",
                !costVisible
                  ? "text-muted-foreground"
                  : row.margin >= 20
                    ? "text-success"
                    : row.margin >= 10
                      ? "text-foreground"
                      : "text-destructive",
              )}
            >
              {costVisible ? `${row.margin.toFixed(0)}%` : "•••"}
            </p>
          </div>
          <div className="w-28 text-right">
            {row.expiry_date ? (
              <>
                <p className="text-[11px] font-semibold tabular">{fmt.dayShort(row.expiry_date)}</p>
                <p className="text-[9px] text-muted-foreground">{expiry ?? ""}</p>
              </>
            ) : (
              <p className="text-[10px] text-muted-foreground">{t("inv.noExpiry")}</p>
            )}
          </div>
        </div>

        <div className="w-16 shrink-0 text-right lg:w-20">
          <div className="flex items-baseline justify-end gap-1">
            <span className="text-[13px] font-bold tabular">{row.display_qty}</span>
            <span className="ml-1 text-[9px] uppercase text-muted-foreground">
              {row.display_unit}
            </span>
          </div>
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                "h-full rounded-full",
                tone === "danger" ? "bg-destructive" : tone === "warning" ? "bg-warning" : "bg-success",
              )}
              style={{ width: `${Math.max(ratio, row.quantity > 0 ? 6 : 0)}%` }}
            />
          </div>
        </div>

        <div className="flex shrink-0 gap-1">
          {onToggleAvailable ? (
            <button
              type="button"
              onClick={onToggleAvailable}
              aria-label={row.product.sold_out ? t("inv.markAvailable") : t("inv.markSoldOut")}
              title={row.product.sold_out ? t("inv.markAvailable") : t("inv.markSoldOut")}
              aria-pressed={!row.product.sold_out}
              className={cn(
                "flex size-11 items-center justify-center rounded-lg border bg-card transition-colors",
                row.product.sold_out
                  ? "border-warning/50 text-warning hover:border-warning"
                  : "text-muted-foreground hover:border-foreground/30 hover:text-foreground",
              )}
            >
              {row.product.sold_out ? <CircleOff className="size-4" /> : <CircleCheck className="size-4" />}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onEdit}
            aria-label={t("prod.editTitle")}
            title={t("prod.editTitle")}
            className="flex size-11 items-center justify-center rounded-lg border bg-card text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
          >
            <PencilLine className="size-4" />
          </button>
          <button
            type="button"
            onClick={onRestock}
            aria-label={t("inv.receive")}
            title={t("inv.receive")}
            className="flex size-11 items-center justify-center rounded-lg border bg-card text-muted-foreground transition-colors hover:border-success/40 hover:bg-success/10 hover:text-success"
          >
            <PackagePlus className="size-4" />
          </button>
          {onTester ? (
            <button
              type="button"
              onClick={onTester}
              aria-label={t("tester.open")}
              title={t("tester.open")}
              className="flex size-11 items-center justify-center rounded-lg border bg-card text-muted-foreground transition-colors hover:border-brand/40 hover:bg-brand-soft hover:text-brand-ink"
            >
              <FlaskConical className="size-4" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onWastage}
            aria-label={t("inv.wastage")}
            title={t("inv.wastage")}
            className="flex size-11 items-center justify-center rounded-lg border bg-card text-muted-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
          >
            <PackageMinus className="size-4" />
          </button>
        </div>
      </div>

      {/* phone: the three numbers the brief asks for, on their own line */}
      <div className="mt-1.5 flex items-center gap-3 pl-11 text-[10.5px] lg:hidden">
        <span className="text-muted-foreground">
          {t("inv.buying")}{" "}
          <b
            className="tabular text-foreground"
            title={ugxPerUnit(row.avg_cost, row.product.base_unit)}
          >
            {costVisible ? ugxPlain(row.avg_cost_pack) : "•••"}
          </b>
        </span>
        <span className="text-muted-foreground">
          {t("inv.selling")} <b className="tabular text-foreground">{ugxPlain(row.avg_sell_pack)}</b>
        </span>
        <span className="text-muted-foreground">
          {t("inv.margin")}{" "}
          <b
            className={cn(
              "tabular",
              !costVisible ? "text-muted-foreground" : row.margin >= 20 ? "text-success" : "text-foreground",
            )}
          >
            {costVisible ? `${row.margin.toFixed(0)}%` : "•••"}
          </b>
        </span>
        {row.expiry_date && (
          <span className="ml-auto text-muted-foreground">{fmt.dayShort(row.expiry_date)}</span>
        )}
      </div>
    </li>
  );
}

/**
 * "Move stock from Store to A3-M2" — the refill alert, said once per bin.
 *
 * It is a **placement** message: the units are already at the branch, so nothing
 * is bought, sold or written off. Only the top two bins are shown — a strip that
 * lists eleven aisles is a wall the owner stops reading.
 */
function ShelfRestockStrip({ rows, onOpenMap }: { rows: InventoryRow[]; onOpenMap: () => void }) {
  const { t } = useI18n();
  const groups = React.useMemo(() => {
    const byBin = new Map<string, { bin: string; count: number }>();
    for (const row of rows) {
      if (!row.shelf_low || !row.shelf_bin) continue;
      const group = byBin.get(row.shelf_bin) ?? { bin: row.shelf_bin, count: 0 };
      group.count += 1;
      byBin.set(row.shelf_bin, group);
    }
    return [...byBin.values()].sort((a, b) => b.count - a.count);
  }, [rows]);

  if (groups.length === 0) return null;

  return (
    <section className="rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2">
      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-warning">
        <TriangleAlert className="size-3" />
        {t("shelf.restockTitle")}
      </div>
      <ul className="mt-1 space-y-0.5">
        {groups.slice(0, 2).map((group) => (
          <li key={group.bin} className="flex items-center gap-2 text-[11.5px]">
            <span className="min-w-0 flex-1 truncate font-semibold">
              {t("shelf.restockLine", { bin: group.bin })}
            </span>
            <span className="shrink-0 text-[10px] font-semibold text-muted-foreground tabular">
              {group.count}
            </span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onOpenMap}
        className="mt-1 text-[10.5px] font-bold uppercase tracking-wide text-warning underline-offset-2 hover:underline"
      >
        {t("shelf.openMap")}
      </button>
    </section>
  );
}

function StockSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-6 w-40" />
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[86px] rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-[520px] rounded-lg" />
    </div>
  );
}
