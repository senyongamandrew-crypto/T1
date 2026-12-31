"use client";

/**
 * Bulk stock intake — "the lorry has arrived, what do I type?".
 *
 * The owner receives goods the way the delivery actually comes: five cartons of
 * a hundred, three sacks of fifty kilos, one crate of twelve. They pick the
 * package from the product's own ladder, so the app — not the owner — does the
 * multiplication into base units, and the shelf never ends up holding a number
 * nobody can explain.
 *
 * Three rules this screen enforces, in the order they bite:
 *
 *  1. **A delivery has a supplier.** No supplier, no delivery: a stock number
 *     with nobody to call about it is how a shop stops keeping records.
 *  2. **The invoice total is the truth.** The owner types the number at the
 *     bottom of the delivery note; if the lines disagree, one press spreads the
 *     difference so the batches add up to the money that left the drawer.
 *  3. **Expiry is not optional where the category tracks it.** A pharmacy, an
 *     agrovet or a milk crate cannot be received without a date, and the field
 *     says so before the save button is reached.
 */

import * as React from "react";
import { PackagePlus, Plus, Search, Trash2, TriangleAlert, Truck, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { ugx, ugxExact, ugxPerUnit, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { COST_SCALE, calculateWeightedCost } from "@/lib/inventory/units";
import { intakeMath, reconcileLineCosts } from "@/lib/inventory/intake";
import {
  blendedBaseCost,
  intakeTotals,
  sizeBaseCost,
  sizeCost,
  sizeUnits,
  suggestedPackCost,
  withLineCost,
  withPackCost,
  withPieces,
  withQuantity,
  type SizeEntry,
} from "@/lib/inventory/mixed-intake";
import { CatalogError, createSupplier, saveProductPack } from "@/lib/db/catalog";
import { InventoryError } from "@/lib/db/inventory";
import { PayablesError, receiveDelivery } from "@/lib/db/purchasing";
import type { TransportBasis } from "@/lib/inventory/landed";
import {
  readPackCosts,
  rememberPackCosts,
  savedPackCost,
  type PackCostBook,
} from "@/lib/inventory/pack-costs";
import type { Product, ProductSellingUnit } from "@/types/domain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { BarcodeScanButton } from "@/components/shared/barcode-scanner";
import { findSaleMatch } from "@/lib/inventory/barcode";
import { isPreparedDish, isReceivableItem, receivesInPacks } from "@/lib/menu/kitchen";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InventoryData, InventoryRow } from "./use-inventory-data";
import {
  PackEditor,
  packError,
  packFromUnit,
  packPieces,
  productPacksOf,
  type PackValue,
  type ProductPack,
} from "./pack-editor";

/**
 * One **size row** on a delivery: "5 × Carton (24)". A product can have several
 * of these at once — that is what mixed receiving is — so `lines` is flat and the
 * screen groups it by `product.id`.
 *
 * The two costs are both live and both exact: `packCost` is what one package
 * cost, `lineCost` is the whole row. `anchor` remembers which one the clerk
 * typed last, so a quantity change moves the other instead of fighting them.
 */
type Line = {
  key: string;
  product: Product;
  /** The ladder row this pack matches, when the product already sells it. */
  unit: ProductSellingUnit | null;
  /**
   * The pack as the delivery actually arrived — preset or hand-edited. This is
   * the source of truth for the multiplication; `unit` only supplies the retail
   * price (and the id `receiveDelivery` needs once the pack is on the ladder).
   */
  pack: PackValue;
  quantity: number;
  /** Exact UGX for ONE package — `24 500 ÷ 12 = 2 041.666…`, never rounded. */
  packCost: number;
  /** Exact UGX for the whole row. */
  lineCost: number;
  /** Which cost the clerk typed last: that one is held, the other follows. */
  anchor: "pack" | "line";
  expiryDate: string;
  batchNumber: string;
};

/** A line read as the pure size entry the arithmetic works on. */
const entryOf = (line: Line): SizeEntry => ({
  key: line.key,
  pieces: Math.max(1, packPieces(line.pack) || 1),
  quantity: line.quantity,
  packCost: line.packCost,
  lineCost: line.lineCost,
  anchor: line.anchor,
});

/** …and written back, with the costs the entry derived. */
const applyEntry = (line: Line, entry: SizeEntry): Line => ({
  ...line,
  quantity: entry.quantity,
  packCost: entry.packCost,
  lineCost: entry.lineCost,
  anchor: entry.anchor,
});

/** "bottle" → "Bottle", for the loose single unit's name. */
const unitWord = (baseUnit: string) =>
  baseUnit ? baseUnit.charAt(0).toUpperCase() + baseUnit.slice(1) : "Single";

type Card = { productId: string; product: Product; lines: Line[] };

/** `lines` grouped by product, in the order each product first appeared. */
function cardsOf(lines: readonly Line[]): Card[] {
  const order: string[] = [];
  const byId = new Map<string, Card>();
  for (const line of lines) {
    const id = line.product.id;
    let card = byId.get(id);
    if (!card) {
      card = { productId: id, product: line.product, lines: [] };
      byId.set(id, card);
      order.push(id);
    }
    card.lines.push(line);
  }
  return order.map((id) => byId.get(id)!);
}

const newKey = () => `l_${Math.random().toString(36).slice(2, 9)}`;
// Paying a supplier from the counter: the note, the two wallets, or a bank slip
// when the depot banks with Absa/Stanbic.
const METHOD_ORDER = ["cash", "mtn_momo", "airtel_money", "bank_transfer"] as const;

export function IntakeSheet({
  open,
  onOpenChange,
  data,
  initialProduct = null,
  onAddToCatalogue,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
  initialProduct?: InventoryRow | null;
  /**
   * A barcode on the lorry that the catalogue does not have yet. The parent opens
   * Add Product **over** this sheet, so the invoice being typed is not thrown
   * away by a stray bottle of a new brand.
   */
  onAddToCatalogue?: (barcode: string) => void;
}) {
  const { t } = useI18n();
  const { staff, role, business, branch, requirePermission } = useSession();

  const [query, setQuery] = React.useState("");
  const [lines, setLines] = React.useState<Line[]>([]);
  const [supplierId, setSupplierId] = React.useState("");
  const [invoice, setInvoice] = React.useState("");
  const [note, setNote] = React.useState("");
  const [invoiceTotal, setInvoiceTotal] = React.useState("");
  const [paid, setPaid] = React.useState(false);
  /**
   * Did this supplier charge VAT? Off by default. A shop may reclaim input tax
   * only where it holds the document, so this is a decision the owner makes per
   * delivery — never something the app infers from the total.
   */
  const [vatCharged, setVatCharged] = React.useState(false);
  // Transport is part of what the goods cost, so it is asked for on the delivery
  // itself — not added later as an expense nobody ties back to these batches.
  const [transport, setTransport] = React.useState("");
  const [transportBasis, setTransportBasis] = React.useState<TransportBasis>("value");
  const [termsDays, setTermsDays] = React.useState("14");
  const [method, setMethod] = React.useState<(typeof METHOD_ORDER)[number]>("cash");
  const [busy, setBusy] = React.useState(false);
  const [newSupplierOpen, setNewSupplierOpen] = React.useState(false);
  const [supplierName, setSupplierName] = React.useState("");
  const [supplierPhone, setSupplierPhone] = React.useState("");
  const [supplierBusy, setSupplierBusy] = React.useState(false);
  /**
   * The prices this shop last paid per package, per product. Read once when the
   * sheet opens; written back after a delivery so the next lorry auto-fills the
   * figure the supplier actually charged (see `lib/inventory/pack-costs`).
   */
  const [packBook, setPackBook] = React.useState<PackCostBook>({});

  const unitsFor = React.useCallback(
    (productId: string) =>
      (data.unitsByProduct.get(productId) ?? []).filter((u) => u.is_active),
    [data.unitsByProduct],
  );

  const defaultUnit = React.useCallback(
    (productId: string) => {
      const list = unitsFor(productId);
      return list.find((u) => u.is_default_sale_unit) ?? list[0] ?? null;
    },
    [unitsFor],
  );

  /**
   * What one base unit last cost, from the newest lorry that carried it.
   *
   * The batch is the saved buying price: `receiveStock` writes the money paid
   * divided by the base units received, to four decimals. Reading it back is how
   * a supplier's price change on one delivery becomes the auto-fill on the next —
   * there is no second place where a pack price could go stale.
   */
  const lastBaseCost = React.useCallback(
    (productId: string) => {
      let newest: { at: string; cost: number } | null = null;
      for (const batch of data.batches) {
        if (batch.product_id !== productId) continue;
        if (!Number.isFinite(batch.buying_cost_per_base_unit)) continue;
        if (!newest || batch.received_at >= newest.at) {
          newest = { at: batch.received_at, cost: batch.buying_cost_per_base_unit };
        }
      }
      return newest?.cost ?? null;
    },
    [data.batches],
  );

  /**
   * A sensible starting price for ONE package of `pieces` base units.
   *
   * Unrounded on purpose: a tin at `24 500 ÷ 12` stays 2 041.666…, so twelve of
   * them are 24 500 on the invoice, not 24 504. The pieces come from the pack on
   * screen, never from a ladder row — a carton edited from 100 to 24 must be
   * priced as 24.
   */
  const suggestCostFor = React.useCallback(
    (product: Product, pieces: number) => {
      // The shop's own price for this pack comes first: it is what the supplier
      // charged last time, per pack, with nothing averaged away.
      const remembered = savedPackCost(packBook, product.id, pieces);
      if (remembered != null) return remembered;
      const level = data.rows.find((row) => row.product.id === product.id);
      return suggestedPackCost({
        pieces,
        lastBatchBaseCost: lastBaseCost(product.id),
        averageBaseCost: level?.avg_cost_per_base_unit ?? null,
        costPrice: product.cost_price,
        defaultPackSize: level?.pack_size ?? 1,
      });
    },
    [data.rows, lastBaseCost, packBook],
  );

  /** The ladder row a pack matches, so an existing size is reused, never doubled. */
  const unitForPack = React.useCallback(
    (productId: string, pack: PackValue): ProductSellingUnit | null => {
      const pieces = packPieces(pack);
      if (pieces < 1) return null;
      const list = unitsFor(productId);
      const same = list.filter((u) => u.base_unit_multiplier === pieces);
      const label = pack.label.trim().toLowerCase();
      return (
        same.find((u) => u.unit_name.trim().toLowerCase() === label || u.unit_name.trim().toLowerCase().startsWith(label)) ??
        same[0] ??
        null
      );
    },
    [unitsFor],
  );

  /**
   * A fresh size row, with the product's default pack already in the editor and
   * its price already filled from live state. `pieces` picks another size on the
   * same card ("+ Add another size").
   */
  const lineFor = React.useCallback(
    (product: Product, quantity: number, pieces?: number): Line => {
      const unit = defaultUnit(product.id);
      const pack = unit ? packFromUnit(unit) : { code: "single", label: unitWord(product.base_unit), pieces: "1" };
      if (pieces != null && Math.max(1, Math.round(pieces)) !== Math.max(1, packPieces(pack) || 1)) {
        const size = Math.max(1, Math.round(pieces));
        const match = productPacksOf(unitsFor(product.id)).find((option) => option.pieces === size);
        pack.label = match?.label ?? unitWord(product.base_unit);
        pack.code = null;
        pack.pieces = String(size);
      }
      const size = Math.max(1, packPieces(pack) || 1);
      const packCost = suggestCostFor(product, size);
      return {
        key: newKey(),
        product,
        unit,
        pack,
        quantity,
        packCost,
        lineCost: packCost * Math.max(0, quantity),
        anchor: "pack",
        expiryDate: "",
        batchNumber: "",
      };
    },
    [defaultUnit, suggestCostFor, unitsFor],
  );

  React.useEffect(() => {
    if (!open) return;
    let alive = true;
    void readPackCosts()
      .then((book) => {
        if (alive) setPackBook(book);
      })
      .catch(() => {
        /* a phone with storage disabled simply gets the batch-based guess */
      });
    setQuery("");
    setInvoice("");
    setNote("");
    setInvoiceTotal("");
    setPaid(false);
    setVatCharged(false);
    setMethod("cash");
    setBusy(false);
    setNewSupplierOpen(false);
    setSupplierName("");
    setSupplierPhone("");
    if (initialProduct) {
      const quantity = Math.max(1, initialProduct.reorder_level * 2 - initialProduct.quantity || 1);
      setLines([lineFor(initialProduct.product, quantity)]);
      setSupplierId(initialProduct.product.supplier_id ?? "");
    } else {
      setLines([]);
      setSupplierId("");
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialProduct]);

  const rowsByProduct = React.useMemo(
    () => new Map(data.rows.map((r) => [r.product.id, r])),
    [data.rows],
  );

  /**
   * What may arrive on a lorry.
   *
   * A prepared dish never can: there is no carton of "Chicken plate × 24" on any
   * supplier invoice, and offering one is how a kitchen ends up tracking plates
   * as if they were tins. Raw stock and sealed drinks are the two things that do
   * arrive, so those are the only two the search offers.
   */
  const receivable = React.useMemo(
    () => data.rows.filter((row) => isReceivableItem(row.product)),
    [data.rows],
  );

  const matches = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? receivable.filter(
          (r) =>
            r.product.name.toLowerCase().includes(q) ||
            r.product.sku.toLowerCase().includes(q) ||
            (r.product.barcode ?? "").toLowerCase().includes(q),
        )
      : receivable;
    return list.filter((r) => !lines.some((l) => l.product.id === r.product.id)).slice(0, 30);
  }, [receivable, query, lines]);

  /**
   * A dish typed into Receive Stock is not a mistake to hide behind "no results".
   * The owner is asking the right question in the wrong room, so the sheet says
   * where the answer lives — and how to take the dish off the menu instead.
   */
  const dishHit = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return null;
    return (
      data.rows.find(
        (row) =>
          isPreparedDish(row.product) &&
          (row.product.name.toLowerCase().includes(q) || row.product.sku.toLowerCase().includes(q)),
      ) ?? null
    );
  }, [data.rows, query]);

  const addLine = (row: InventoryRow) => {
    setLines((prev) => [...prev, lineFor(row.product, 1)]);
    if (!supplierId && row.product.supplier_id) setSupplierId(row.product.supplier_id);
    setQuery("");
  };

  /**
   * One beep, one line. A delivery is a row of items on a shelf, not one product:
   * scanning the same carton twice bumps the count instead of adding a second
   * line, and scanning something new adds it — the invoice total re-prices itself
   * from the ladder as it goes.
   */
  const scanIntoDelivery = (code: string) => {
    const scannable: Array<
      Product & { units: ProductSellingUnit[]; sell_unit: ProductSellingUnit | null }
    > = data.rows.map((row) => {
      const units = (data.unitsByProduct.get(row.product.id) ?? []).filter((u) => u.is_active);
      return {
        ...row.product,
        units,
        sell_unit: units.find((u) => u.is_default_sale_unit) ?? units[0] ?? null,
      };
    });
    const dish = data.rows.find(
      (row) => isPreparedDish(row.product) && (row.product.barcode ?? "").toLowerCase() === code.trim().toLowerCase(),
    );
    if (dish) {
      toast.error(t("inv.receiveDishTitle"), { description: t("inv.receiveDishNote") });
      return false;
    }
    const hit = findSaleMatch<
      Product & { units: ProductSellingUnit[]; sell_unit: ProductSellingUnit | null },
      ProductSellingUnit
    >(scannable, code);
    if (!hit) {
      toast.error(t("scan.notFound"), {
        description: code,
        action: onAddToCatalogue
          ? { label: t("scan.addToStock"), onClick: () => onAddToCatalogue(code) }
          : undefined,
      });
      return false;
    }
    setLines((prev) => {
      const existing = prev.find((line) => line.product.id === hit.product.id);
      if (existing) {
        return prev.map((line) =>
          line.key === existing.key
            ? applyEntry(line, withQuantity(entryOf(line), line.quantity + 1))
            : line,
        );
      }
      const row = data.rows.find((r) => r.product.id === hit.product.id);
      if (!row) return prev;
      const line = lineFor(row.product, 1);
      return [...prev, { ...line, unit: hit.unit ?? line.unit }];
    });
    if (!supplierId && hit.product.supplier_id) setSupplierId(hit.product.supplier_id);
    toast.success(`+1 · ${hit.product.name}`, { description: hit.unit?.unit_name ?? code });
    return true;
  };

  /** Expiry and batch are per product card, so every size row carries them. */
  const patchCard = (productId: string, next: Partial<Pick<Line, "expiryDate" | "batchNumber">>) => {
    setLines((prev) => prev.map((line) => (line.product.id === productId ? { ...line, ...next } : line)));
  };

  /** Quantity, following whichever cost the clerk typed last. */
  const setQuantity = (key: string, quantity: number) => {
    setLines((prev) =>
      prev.map((line) => (line.key === key ? applyEntry(line, withQuantity(entryOf(line), quantity)) : line)),
    );
  };

  /** The clerk typed what ONE package cost — the line total follows, exactly. */
  const setPackCost = (key: string, packCost: number) => {
    setLines((prev) =>
      prev.map((line) => (line.key === key ? applyEntry(line, withPackCost(entryOf(line), packCost)) : line)),
    );
  };

  /** The clerk typed what the WHOLE row cost — the pack cost follows, exactly. */
  const setLineCost = (key: string, lineCost: number) => {
    setLines((prev) =>
      prev.map((line) => (line.key === key ? applyEntry(line, withLineCost(entryOf(line), lineCost)) : line)),
    );
  };

  /**
   * Pick a preset or edit the pieces — the ladder row follows the pack, and a
   * carton that now holds 24 is priced as 24, at the same cost per base unit.
   */
  const setPack = (key: string, pack: PackValue) => {
    const line = lines.find((l) => l.key === key);
    if (!line) return;
    const pieces = Math.max(1, packPieces(pack) || 1);
    const was = Math.max(1, packPieces(line.pack) || 1);
    const next =
      pieces === was
        ? { ...line, pack, unit: unitForPack(line.product.id, pack) }
        : {
            // One pack of the new size, priced at the base cost this row already
            // carries — the clerk's own figure, not a fresh guess.
            ...applyEntry(line, withPieces(entryOf(line), pieces)),
            pack,
            unit: unitForPack(line.product.id, pack),
          };
    setLines((prev) => prev.map((row) => (row.key === key ? next : row)));
  };

  /** Remove one whole product card from the delivery. */
  const removeCard = (productId: string) => {
    setLines((prev) => prev.filter((line) => line.product.id !== productId));
  };

  /** Remove one size row; the product stays while any size remains. */
  const removeSize = (key: string) => {
    setLines((prev) => prev.filter((line) => line.key !== key));
  };

  /**
   * "+ Add another size" on a product card — the whole point of this screen.
   *
   * The next size is the smallest one the product already sells that this
   * delivery does not yet use, so 5 cartons can be followed by 6 bottles in one
   * tap. When every size is already on the card the largest is offered again and
   * the clerk edits the pieces, which is a real thing to type and not an invented
   * number.
   */
  const addSize = (product: Product) => {
    setLines((prev) => {
      const onCard = prev.filter((line) => line.product.id === product.id);
      const used = new Set(onCard.map((line) => Math.max(1, packPieces(line.pack) || 1)));
      const sizes = [
        ...new Set([1, ...productPacksOf(unitsFor(product.id)).map((pack) => pack.pieces)]),
      ].sort((a, b) => a - b);
      const next = sizes.find((pieces) => !used.has(pieces)) ?? sizes[sizes.length - 1] ?? 1;
      return [...prev, lineFor(product, 1, next)];
    });
  };

  const maths = React.useMemo(
    () =>
      lines.map((line) => ({
        line,
        math: intakeMath({
          quantity: line.quantity,
          // The pack in the editor, not the ladder row: a carton edited from 100
          // to 24 must land 24 pieces a carton on the shelf.
          multiplier: Math.max(1, packPieces(line.pack) || line.unit?.base_unit_multiplier || 1),
          lineCost: line.lineCost,
          retailPrice: line.unit?.retail_price ?? null,
        }),
      })),
    [lines],
  );

  /** Rows the clerk has actually filled in — a size row at 0 is a draft. */
  const liveLines = React.useMemo(() => lines.filter((line) => Math.round(line.quantity) > 0), [lines]);

  /**
   * The delivery's own totals, summed with full precision and rounded **once**,
   * at the point of display. `exactCost` is what the rows really add to — the
   * number that makes twelve loose tins of Blue Band 24 500 and not 24 504.
   */
  const totals = React.useMemo(() => intakeTotals(lines.map(entryOf)), [lines]);
  const exactCost = totals.cost;
  const lineSum = totals.roundedCost;
  const totalUnits = totals.baseUnits;
  const productCount = new Set(liveLines.map((line) => line.product.id)).size;
  const invoiceValue = Number(invoiceTotal) > 0 ? Math.round(Number(invoiceTotal)) : lineSum;
  const difference = invoiceValue - lineSum;

  // Expiry is a feature: a shop that never records dates is neither blocked by
  // a missing one nor shown two columns it will not fill.
  const expiryOn = useFeature("expiry_tracking");
  const missingExpiry =
    expiryOn && liveLines.some((line) => line.product.expiry_tracked && !line.expiryDate);

  const spread = () => {
    if (lines.length === 0) return;
    const { costs } = reconcileLineCosts(
      lines.map((l) => l.lineCost),
      invoiceValue,
    );
    setLines((prev) => prev.map((line, i) => ({ ...line, lineCost: costs[i] })));
    toast.info(t("inv.spreadDone", { amount: ugxPlain(invoiceValue) }));
  };

  const saveSupplier = async () => {
    if (!staff || !business || !branch) return;
    setSupplierBusy(true);
    try {
      const supplier = await createSupplier({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        name: supplierName,
        phone: supplierPhone,
      });
      setSupplierId(supplier.id);
      setNewSupplierOpen(false);
      setSupplierName("");
      setSupplierPhone("");
      toast.success(t("inv.supplierAdded", { name: supplier.name }));
    } catch (err) {
      toast.error(platformErrorText(err, t) ?? (err instanceof CatalogError ? err.message : t("err.generic")));
    } finally {
      setSupplierBusy(false);
    }
  };

  const submit = async () => {
    if (!staff || !branch || !business) return;
    if (!requirePermission("stock.adjust")) return;
    if (lines.length === 0) {
      toast.error(t("inv.addProduct"));
      return;
    }
    if (!supplierId) {
      toast.error(t("inv.supplierRequired"));
      return;
    }
    if (missingExpiry) {
      toast.error(t("inv.expiryRequiredLine"));
      return;
    }
    // A pack with no pieces would receive nothing and cost everything.
    const badPack = liveLines.find((line) => packError(line.pack));
    if (badPack) {
      toast.error(t("pack.bad"), { description: badPack.product.name });
      return;
    }
    setBusy(true);
    try {
      const ctx = { business_id: business.id, branch_id: branch.id, staff, role };
      /**
       * A pack the product does not sell yet is saved on **its own** ladder
       * before the delivery lands, so the till can sell the 24-cartons
       * tomorrow and the next restock of this item offers them without the
       * owner re-typing anything. Other products never move.
       */
      const savedUnits = new Map<string, ProductSellingUnit>();
      const savedSizes = new Map<string, ProductSellingUnit>();
      for (const line of liveLines) {
        const pieces = Math.max(1, packPieces(line.pack) || 1);
        if (line.unit && line.unit.base_unit_multiplier === pieces) continue;
        const sizeKey = `${line.product.id}:${pieces}`;
        const known = savedSizes.get(sizeKey);
        if (known) {
          savedUnits.set(line.key, known);
          continue;
        }
        const unit = await saveProductPack({
          ctx,
          productId: line.product.id,
          label: line.pack.label,
          pieces,
        });
        savedSizes.set(sizeKey, unit);
        savedUnits.set(line.key, unit);
      }

      const result = await receiveDelivery({
        ctx,
        supplierId,
        invoiceNo: invoice || null,
        note: note || null,
        transportCost: Math.max(0, Math.round(Number(transport.replace(/[^\d]/g, "")) || 0)),
        transportBasis,
        termsDays: paid ? null : Number(termsDays) || null,
        paid,
        method,
        vatCharged,
        lines: lines
          .filter((line) => Math.round(line.quantity) > 0)
          .map((line) => ({
            product: line.product,
            quantity: Math.max(1, Math.round(line.quantity)),
            // The pack just saved wins; otherwise the row the editor matched.
            unit: savedUnits.get(line.key) ?? line.unit,
            // The pack's own exact price; `lineTotal` is what carries the money.
            unitCost: line.packCost,
            /*
             * The whole size row's money, in full precision. `receiveDelivery`
             * rounds once, when it writes the invoice — so twelve tins at
             * 2 041.666… reach the batch as 24 500, not 24 504.
             */
            lineTotal: line.lineCost,
            expiryDate: line.expiryDate || null,
            batchNumber: line.batchNumber.trim() || null,
          })),
      });
      /*
       * Remember the pack prices the clerk just confirmed, one entry per size
       * row, so the next delivery of this product opens with the supplier's
       * current price already in the box. The delivery itself is already saved:
       * a failure here costs a prefilled number, never a shilling of stock.
       */
      const byProduct = new Map<string, { pieces: number; cost: number }[]>();
      for (const line of liveLines) {
        const pieces = Math.max(1, packPieces(line.pack) || 1);
        const rows = byProduct.get(line.product.id) ?? [];
        rows.push({ pieces, cost: line.packCost });
        byProduct.set(line.product.id, rows);
      }
      for (const [productId, rows] of byProduct) {
        const book = await rememberPackCosts(productId, rows).catch(() => null);
        if (book) setPackBook(book);
      }

      toast.success(t("inv.intakeSaved", { grn: result.receiptNo, units: result.itemsReceived }), {
        description: `${ugx(result.total)} · ${
          paid ? t("inv.intakeSavedHint") : t("inv.savedOnAccount", { days: Number(termsDays) || 0 })
        }`,
      });
      onOpenChange(false);
    } catch (err) {
      toast.error(
        platformErrorText(err, t) ??
          (err instanceof InventoryError || err instanceof CatalogError ? err.message : t("err.delivery")),
      );
    } finally {
      setBusy(false);
    }
  };

  const supplier = data.suppliers.find((s) => s.id === supplierId) ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0">
        <div className="border-b px-4 pb-3 pt-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Truck className="size-4" />
              {t("inv.intakeTitle")}
            </DialogTitle>
            <DialogDescription>{t("inv.intakeDesc")}</DialogDescription>
          </DialogHeader>
        </div>

        <div className="space-y-3 px-4 py-3">
          {/* supplier -------------------------------------------------- */}
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.supplier")} <span className="text-destructive">*</span>
              </span>
              <div className="flex gap-1.5">
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className={cn(
                    "h-11 min-w-0 flex-1 rounded-lg border bg-card px-2 text-[13px] font-medium",
                    supplierId ? "border-input" : "border-destructive/60",
                  )}
                >
                  <option value="">{t("inv.pickSupplier")}</option>
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setNewSupplierOpen((v) => !v)}
                  aria-label={t("inv.newSupplier")}
                  className="size-11 shrink-0 px-0"
                >
                  <UserPlus className="size-4" />
                </Button>
              </div>
            </div>
            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.invoiceRef")}
              </span>
              <Input
                value={invoice}
                onChange={(e) => setInvoice(e.target.value)}
                placeholder={t("inv.invoicePlaceholder")}
              />
            </label>
          </div>

          {newSupplierOpen && (
            <div className="rounded-lg border border-dashed p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.newSupplier")}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <Input
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  placeholder={t("inv.supplierName")}
                  className="h-10 min-w-[140px] flex-1"
                />
                <Input
                  value={supplierPhone}
                  onChange={(e) => setSupplierPhone(e.target.value)}
                  placeholder={t("inv.supplierPhone")}
                  inputMode="tel"
                  className="h-10 min-w-[130px] flex-1 tabular"
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void saveSupplier()}
                  disabled={supplierBusy || supplierName.trim().length < 2}
                  className="h-10 gap-1.5"
                >
                  <Plus className="size-3.5" />
                  {t("common.add")}
                </Button>
              </div>
            </div>
          )}

          {/* product picker -------------------------------------------- */}
          <div>
            <div className="flex items-stretch gap-1.5">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("inv.searchProducts")}
                  className="pl-9"
                  inputMode="search"
                />
              </div>
              {/* Multi-scan: the lorry is a queue, so the camera stays open. */}
              <BarcodeScanButton
                variant="outline"
                className="h-11 shrink-0 px-2.5"
                label={t("inv.scanReceive")}
                title={t("scan.stockTitle")}
                hint={t("scan.stockHint")}
                continuous
                manualLabel={t("scan.manual")}
                manualAddLabel={t("scan.manualAdd")}
                manualPlaceholder={t("scan.manualPlaceholder")}
                torchLabel={t("scan.torch")}
                cameraDeniedLabel={t("scan.cameraDenied")}
                onScan={scanIntoDelivery}
              />
            </div>
            {/* A dish belongs to the other door — say so instead of "no results". */}
            {dishHit ? (
              <div className="mt-2 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2">
                <p className="flex items-center gap-1.5 text-[11.5px] font-semibold">
                  <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-hidden />
                  {t("inv.receiveDishTitle")} · {dishHit.product.name}
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                  {t("inv.receiveDishNote")}
                </p>
              </div>
            ) : null}

            <div className="mt-2 max-h-[150px] overflow-y-auto rounded-lg border">
              {matches.length === 0 ? (
                <p className="px-3 py-4 text-center text-[12px] text-muted-foreground">
                  {t("common.noResults")}
                </p>
              ) : (
                <ul className="divide-y">
                  {matches.map((row) => (
                    <li key={row.product.id}>
                      <button
                        type="button"
                        onClick={() => addLine(row)}
                        className="flex min-h-[44px] w-full items-center gap-2.5 px-2.5 py-1.5 text-left hover:bg-muted"
                      >
                        <span className="text-base">{row.product.emoji ?? "📦"}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-semibold">
                            {row.product.name}
                          </span>
                          <span className="block font-mono text-[9.5px] uppercase text-muted-foreground">
                            {row.product.sku} · {row.display_qty} {row.display_unit} {t("inv.onHand").toLowerCase()}
                          </span>
                        </span>
                        <Plus className="size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* received lines — one card per product, many sizes on it -------- */}
          {lines.length > 0 && (
            <ul className="space-y-2">
              {cardsOf(lines).map((card) => {
                const cardTotals = intakeTotals(card.lines.map(entryOf));
                const level = rowsByProduct.get(card.productId);
                const head = card.lines[0];
                const ladder = productPacksOf(unitsFor(card.productId));
                // The loose single is always offered: "5 cartons + 6 bottles"
                // is the delivery, and a ladder that only knows cartons would
                // make the bottles untypeable.
                const single: ProductPack = { label: unitWord(card.product.base_unit), pieces: 1 };
                const packChoices = ladder.some((pack) => pack.pieces === 1) ? ladder : [single, ...ladder];
                const blended = level
                  ? blendedBaseCost({
                      onHand: level.quantity,
                      averageBaseCost: level.avg_cost_per_base_unit,
                      addedUnits: cardTotals.baseUnits,
                      addedCost: cardTotals.cost,
                    })
                  : null;
                return (
                  <li key={card.productId} className="rounded-lg border">
                    <div className="flex items-start gap-2 px-2.5 pt-2">
                      <span className="text-base">{card.product.emoji ?? "📦"}</span>
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[12.5px] font-semibold">{card.product.name}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {t("inv.onHand")}: {level?.display_qty ?? 0} {level?.display_unit ?? card.product.base_unit} ·{" "}
                          {t("inv.buying")} {ugxPlain(level?.avg_cost_pack ?? 0)}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={t("common.remove")}
                        onClick={() => removeCard(card.productId)}
                        className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>

                    <div className="space-y-1.5 px-2.5 pb-2 pt-1.5">
                      {card.lines.map((line) => {
                        const entry = entryOf(line);
                        const math = maths.find((m) => m.line.key === line.key)?.math;
                        const units = sizeUnits(entry);
                        const cost = sizeCost(entry);
                        const perUnit = sizeBaseCost(entry);
                        return (
                          <div key={line.key} className="rounded-md border border-dashed bg-muted/30 p-1.5">
                            <div className="flex items-start gap-1.5">
                              <div className="min-w-0 flex-1">
                                {receivesInPacks(card.product) ? (
                                  /* The package selector is the shop's own ladder
                                     plus the presets plus a custom size — and the
                                     pieces are editable, so "Carton (24)" today
                                     can be "Carton (12)" next month. */
                                  <PackEditor
                                    compact
                                    id={`pack-${line.key}`}
                                    value={line.pack}
                                    onChange={(pack) => setPack(line.key, pack)}
                                    packageCost={line.packCost}
                                    productPacks={packChoices}
                                  />
                                ) : (
                                  <p className="rounded-md bg-muted/60 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                                    {t("inv.bulkNote", { unit: card.product.base_unit })}
                                  </p>
                                )}
                              </div>
                              {card.lines.length > 1 && (
                                <button
                                  type="button"
                                  aria-label={t("inv.removeSize")}
                                  onClick={() => removeSize(line.key)}
                                  className="mt-4 flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                >
                                  <Trash2 className="size-3.5" />
                                </button>
                              )}
                            </div>

                            <div className="mt-1.5 grid grid-cols-12 gap-1.5">
                              <label className="col-span-4">
                                <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                                  {t("inv.quantity")}
                                </span>
                                <NumericInput
                                  value={line.quantity}
                                  min={0}
                                  emptyFallback={0}
                                  onValueChange={(next) => setQuantity(line.key, next ?? 0)}
                                  className="h-10 tabular"
                                />
                              </label>
                              <label className="col-span-4">
                                <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                                  {t("inv.packCost")}
                                </span>
                                <NumericInput
                                  value={Math.round(line.packCost * 100) / 100}
                                  decimals={2}
                                  min={0}
                                  emptyFallback={0}
                                  onValueChange={(next) => setPackCost(line.key, next ?? 0)}
                                  placeholder="0"
                                  className="h-10 tabular"
                                />
                              </label>
                              <label className="col-span-4">
                                <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                                  {t("inv.lineCost")}
                                </span>
                                <NumericInput
                                  value={Math.round(line.lineCost * 100) / 100}
                                  decimals={2}
                                  min={0}
                                  emptyFallback={0}
                                  onValueChange={(next) => setLineCost(line.key, next ?? 0)}
                                  placeholder="0"
                                  className="h-10 tabular"
                                />
                              </label>
                            </div>

                            {units > 0 && (
                              <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px]">
                                <span className="font-semibold">
                                  +{units.toLocaleString("en-UG")} {card.product.base_unit}
                                </span>
                                <span className="font-semibold text-brand tabular">{ugxExact(cost)}</span>
                                <span className="text-muted-foreground tabular">
                                  ~{ugxPerUnit(perUnit, card.product.base_unit)}
                                </span>
                                {math && math.profitPerPackage > 0 && (
                                  <span className="font-semibold text-success tabular">
                                    {t("prod.profit")} {ugxPlain(math.profitPerPackage)}
                                  </span>
                                )}
                              </p>
                            )}
                          </div>
                        );
                      })}

                      <div className="flex items-center justify-between gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-9 gap-1.5"
                          onClick={() => addSize(card.product)}
                        >
                          <Plus className="size-3.5" />
                          {t("inv.addSize")}
                        </Button>
                        <p className="text-right text-[10.5px] text-muted-foreground">
                          <span className="font-semibold text-foreground tabular">
                            +{cardTotals.baseUnits.toLocaleString("en-UG")} {card.product.base_unit}
                          </span>{" "}
                          · <span className="font-semibold text-foreground tabular">{ugxExact(cardTotals.cost)}</span>
                        </p>
                      </div>
                    </div>

                    {expiryOn ? (
                      <div className="grid grid-cols-2 gap-1.5 border-t px-2.5 py-2">
                        <label>
                          <span className="mb-0.5 flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                            {t("inv.expiry")}
                            {card.product.expiry_tracked && <span className="text-destructive">*</span>}
                          </span>
                          <Input
                            type="date"
                            value={head.expiryDate}
                            onChange={(e) => patchCard(card.productId, { expiryDate: e.target.value })}
                            className={cn(
                              card.product.expiry_tracked && !head.expiryDate && "border-destructive/60",
                            )}
                          />
                        </label>
                        <label>
                          <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                            {t("batch.batch")} <span className="normal-case">({t("common.optional")})</span>
                          </span>
                          <Input
                            value={head.batchNumber}
                            onChange={(e) => patchCard(card.productId, { batchNumber: e.target.value })}
                            placeholder="B-2041"
                          />
                        </label>
                      </div>
                    ) : null}

                    {blended != null && cardTotals.baseUnits > 0 && (
                      <p className="border-t px-2.5 py-1.5 text-[10px] text-muted-foreground">
                        {t("inv.newAvg")}:{" "}
                        <span className="font-semibold text-foreground tabular">
                          {ugxPerUnit(blended, card.product.base_unit)}
                        </span>
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* invoice total --------------------------------------------- */}
          <div className="rounded-lg border p-2.5">
            <div className="flex items-end gap-2">
              <label className="min-w-0 flex-1">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("inv.totalCost")}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-muted-foreground">UGX</span>
                  <NumericInput
                    value={invoiceTotal === "" ? null : Number(invoiceTotal)}
                    min={0}
                    onValueChange={(next) => setInvoiceTotal(next == null ? "" : String(next))}
                    placeholder={String(lineSum)}
                    className="tabular"
                  />
                </div>
              </label>
              {difference !== 0 && (
                <Button type="button" variant="outline" size="sm" onClick={spread} className="h-11 gap-1.5">
                  <TriangleAlert className="size-3.5" />
                  {t("inv.spread")}
                </Button>
              )}
            </div>
            <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
              {difference === 0 ? t("inv.totalCostHint") : t("inv.totalMismatch", { amount: ugxPlain(Math.abs(difference)) })}
            </p>
            {Math.round(exactCost) !== exactCost && (
              /* The rows are exact; only the shilling the invoice prints is
                 rounded. Saying both is what stops a clerk chasing a shilling. */
              <p className="mt-0.5 text-[10px] text-muted-foreground tabular">
                {t("inv.exactTotal", { amount: ugxExact(exactCost, 4) })}
              </p>
            )}
          </div>

          {/* transport ------------------------------------------------- */}
          <div className="rounded-lg border p-2.5">
            <Label htmlFor="intake-transport" className="text-[12.5px]">
              {t("inv.transport")}
            </Label>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
              {t("inv.transportHint")}
            </p>
            <div className="mt-1.5 flex items-center gap-1.5">
              <Input
                id="intake-transport"
                inputMode="numeric"
                value={transport}
                onChange={(e) => setTransport(e.target.value)}
                placeholder="0"
                className="tabular"
              />
              <div className="flex shrink-0 gap-1">
                {(["value", "quantity"] as const).map((basis) => (
                  <button
                    key={basis}
                    type="button"
                    onClick={() => setTransportBasis(basis)}
                    aria-pressed={transportBasis === basis}
                    className={cn(
                      "h-10 rounded-md border px-2 text-[10px] font-bold uppercase tracking-wide",
                      transportBasis === basis
                        ? "border-foreground bg-foreground text-background"
                        : "bg-card",
                    )}
                  >
                    {basis === "value" ? t("inv.transportByValue") : t("inv.transportByQty")}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* payment --------------------------------------------------- */}
          <div className="rounded-lg border p-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Label htmlFor="intake-paid" className="text-[12.5px]">
                  {t("inv.paidNow")}
                </Label>
                <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                  {t("inv.paidHint")}
                </p>
              </div>
              <Switch id="intake-paid" checked={paid} onCheckedChange={setPaid} />
            </div>
            <div className="mt-2 flex items-center justify-between gap-3 border-t pt-2">
              <div className="min-w-0">
                <Label htmlFor="intake-vat" className="text-[12.5px]">
                  {t("inv.vatCharged")}
                </Label>
                <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">{t("inv.vatChargedHint")}</p>
              </div>
              <Switch id="intake-vat" checked={vatCharged} onCheckedChange={setVatCharged} />
            </div>
            <label className="mt-2 block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.note")}
              </span>
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("inv.notePlaceholder")}
              />
            </label>
            {!paid && (
              <label className="mt-2 block">
                <span className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("inv.terms")}
                  </span>
                  <Badge variant="warning">{t("inv.onAccount")}</Badge>
                </span>
                <Input
                  inputMode="numeric"
                  value={termsDays}
                  onChange={(e) => setTermsDays(e.target.value)}
                  placeholder="14"
                  className="tabular"
                />
                <span className="mt-0.5 block text-[10px] text-muted-foreground">{t("inv.termsHint")}</span>
              </label>
            )}
            {paid && (
              <div className="mt-2 flex gap-1.5">
                {METHOD_ORDER.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethod(m)}
                    aria-pressed={method === m}
                    className={cn(
                      "h-10 flex-1 rounded-md border text-[10.5px] font-bold uppercase tracking-wide transition-colors",
                      method === m ? "border-foreground bg-foreground text-background" : "bg-card",
                    )}
                  >
                    {m === "cash" ? t("common.cash") : m === "mtn_momo" ? "MTN" : "Airtel"}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* The live footer: what is on the lorry, and what it costs — the two
            numbers the clerk reads back to the driver before signing. */}
        <div className="sticky bottom-0 space-y-1.5 border-t bg-card px-4 py-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <p className="text-[10.5px] font-semibold text-muted-foreground">
              {t("inv.footerCount", {
                products: productCount,
                units: totalUnits.toLocaleString("en-UG"),
              })}
            </p>
            <p className="font-display text-[16px] font-bold tabular">
              {t("inv.totalCost")}:{" "}
              {ugx(invoiceValue + Math.max(0, Math.round(Number(transport.replace(/[^\d]/g, "")) || 0)))}
            </p>
          </div>
          {supplier ? (
            <p className="truncate text-[10px] text-muted-foreground">{supplier.name}</p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} className="hidden sm:inline-flex">
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() => void submit()}
              disabled={busy || lines.length === 0 || !supplierId || missingExpiry}
              className="ml-auto gap-1.5"
            >
              <PackagePlus className="size-4" />
              {t("inv.saveDelivery")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
