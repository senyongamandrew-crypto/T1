"use client";

/**
 * Product & Packaging Builder.
 *
 * The owner picks a shape for the product ("Piece → Packet → Carton", "Grams →
 * Quarter → Half → Kg → Sack"), types what one bulk package cost, and watches a
 * margin appear next to every portion size. Nothing here invents a product per
 * pack size: the rungs are multipliers on one base unit, which is why the shelf
 * count can never disagree with itself.
 *
 * Layout rules this screen follows:
 *  - one flat list of rungs with hairlines, no cards inside cards,
 *  - every money and quantity column is tabular,
 *  - all touch targets are at least 44px high on phones,
 *  - the margin is driven by the *batch cost*, not by the last selling price.
 */

import * as React from "react";
import { Check, Package, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { useModules } from "@/lib/hooks/use-modules";
import { useFeature } from "@/lib/hooks/use-features";
import { useCapabilities } from "@/lib/hooks/use-capabilities";
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import type { ProductCondition, WarrantyPolicy } from "@/types/domain";
import { ugxExact, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { marginPct } from "@/lib/inventory/costing";
import { packEdit, piecesProblem, retailForPack } from "@/lib/inventory/packs";
import { PackEditor, packFromUnit, packPieces, type PackChangeSource, type PackValue } from "./pack-editor";
import { COST_SCALE } from "@/lib/inventory/units";
import {
  UNIT_PRESETS,
  presetByCode,
  suggestedPrice,
  type UnitPresetCode,
} from "@/lib/inventory/presets";
import {
  CatalogError,
  loadProductDraft,
  saveProduct,
  suggestSku,
  type UnitDraft,
} from "@/lib/db/catalog";
import {
  SERVING_CONDITIONS,
  isBelowCost,
  normaliseServingPrices,
  servingMarginPct,
  surchargeOf,
} from "@/lib/pos/serving";
import { normaliseDepositUgx } from "@/lib/pos/deposits";
import {
  CoreExchangeError,
  coreRuleForProduct,
  saveCoreRule,
} from "@/lib/db/core-exchange";
import { DEFAULT_CORE_WINDOW_DAYS, cleanCoreRule } from "@/lib/core-exchange/ledger";
import type {
  CategoryTemplate,
  CoreDepositRule,
  ProductUnit,
  ServingCondition,
  ServingPrice,
} from "@/types/domain";
import { Button } from "@/components/ui/button";
import { BarcodeScanButton } from "@/components/shared/barcode-scanner";
import { barcodeOwner, normaliseBarcode } from "@/lib/inventory/barcode";
import { Input } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InventoryData } from "./use-inventory-data";
import { RecipeCard } from "./recipe-card";

/** Preset names are UI copy, so they live in the dictionary, not the module. */
const PRESET_LABEL = {
  piece_pack_carton: "pack.piece_pack_carton",
  weight_quarters: "pack.weight_quarters",
  bottle_crate: "pack.bottle_crate",
  single_piece: "pack.single_piece",
  custom: "pack.custom",
} as const satisfies Record<UnitPresetCode, string>;

/** Base units a shop actually counts in. A cm ladder would need its own column. */
const BASE_UNITS: { value: ProductUnit; label: string }[] = [
  { value: "pcs", label: "pcs" },
  { value: "g", label: "g" },
  { value: "ml", label: "ml" },
  { value: "tablet", label: "tablet" },
  { value: "roll", label: "roll" },
];

/** The dictionary keys the three conditions read as at the counter. */
const SERVING_LABEL: Record<ServingCondition, "serving.warm" | "serving.cold" | "serving.bar"> = {
  WARM_TAKEAWAY: "serving.warm",
  CHILLED_COUNTER: "serving.cold",
  DINE_IN_BAR: "serving.bar",
};

type DraftServing = { condition: ServingCondition; price: string; active: boolean };

/** All three rows, off, empty — a new product has no serving prices yet. */
function defaultServing(): DraftServing[] {
  return SERVING_CONDITIONS.map((condition) => ({ condition, price: "", active: false }));
}

type DraftRung = {
  key: string;
  id?: string;
  unit_name: string;
  base_unit_multiplier: number;
  retail_price: number;
  wholesale_price: number | null;
  wholesale_min_qty: number | null;
  barcode: string | null;
  is_default_sale_unit: boolean;
  /** True once the owner has typed a price — suggestions stop overwriting it. */
  touched: boolean;
};

const newKey = () => `r_${Math.random().toString(36).slice(2, 9)}`;

export function ProductSheet({
  open,
  onOpenChange,
  data,
  productId = null,
  initialBarcode = null,
  lockBarcode = false,
  onSaved,
  onExistingBarcode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
  productId?: string | null;
  /**
   * A barcode read by the scanner moments before this sheet opened. It is filled
   * in and locked, because the label is on the carton in the owner's hand — the
   * only reason to type it again is a misread, and retyping a 13-digit sticker is
   * how a digit gets lost.
   */
  initialBarcode?: string | null;
  /** Start locked (a scan); `false` for a product typed in by hand. */
  lockBarcode?: boolean;
  /** The product was written — the scan flow uses this to re-open the camera. */
  onSaved?: (result: { productId: string; barcode: string | null }) => void;
  /** The barcode typed here already belongs to another product. */
  onExistingBarcode?: (barcode: string) => void;
}) {
  const { t } = useI18n();
  const { staff, role, business, branch, requirePermission } = useSession();
  // The QR menu is a guest-ordering feature, so it comes from the trade table —
  // a supermarket can never inherit the checkbox from a copied product.
  const caps = useCapabilities();
  // Only a shop that actually sells work is offered the switch: a kiosk never
  // needs a product without stock, and showing it there is an invitation to
  // create one by accident.
  const { has } = useModules();
  const sellsServices = has("service_tickets");
  const editing = !!productId;

  const [name, setName] = React.useState("");
  const [sku, setSku] = React.useState("");
  /**
   * The sticker on the pack the till opens on. It is stored on that rung of the
   * ladder (`product_units.barcode`) — the same field the till searches — never
   * on the product, so a carton and a bottle can carry their own labels.
   */
  const [barcode, setBarcode] = React.useState("");
  const [barcodeLocked, setBarcodeLocked] = React.useState(lockBarcode);
  const nameRef = React.useRef<HTMLInputElement | null>(null);
  const [categoryId, setCategoryId] = React.useState("");
  const [supplierId, setSupplierId] = React.useState("");
  const [preset, setPreset] = React.useState<UnitPresetCode>("piece_pack_carton");
  const [baseUnit, setBaseUnit] = React.useState<ProductUnit>("pcs");
  const [rungs, setRungs] = React.useState<DraftRung[]>([]);
  /**
   * The pack the shop *buys in* — the one "what this stock cost" is the price of.
   *
   * It is one ladder rung, and this row is that rung's editor: the name, the
   * pieces and the money all live here. Nothing is assumed about what a carton
   * holds — 6, 10, 12, 24, 30, 100 or any whole number the owner types.
   */
  const [bulkPack, setBulkPack] = React.useState<PackValue>(() =>
    packFromUnit({ unit_name: "Single Piece", base_unit_multiplier: 1 }),
  );
  /** Which rung the row is describing. Every edit to the row edits that rung. */
  const [bulkRungKey, setBulkRungKey] = React.useState<string | null>(null);
  const [bulkPackTouched, setBulkPackTouched] = React.useState(false);
  const [bulkCost, setBulkCost] = React.useState("");
  const [marginTarget, setMarginTarget] = React.useState(20);
  const [reorder, setReorder] = React.useState(10);
  const [expiryTracked, setExpiryTracked] = React.useState(false);
  const [isService, setIsService] = React.useState(false);
  /** Shown on the guest's phone. Only a food & beverage shop has that phone. */
  const [onQr, setOnQr] = React.useState(true);
  const [openingQty, setOpeningQty] = React.useState("");
  const [openingCost, setOpeningCost] = React.useState("");
  const [openingRung, setOpeningRung] = React.useState(1);
  const [openingExpiry, setOpeningExpiry] = React.useState("");
  const [openingBatch, setOpeningBatch] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  /**
   * Warm / chilled / bar prices. Held as strings so the field can be emptied
   * while typing; the money only exists once it parses.
   */
  const [serving, setServing] = React.useState<DraftServing[]>(() => defaultServing());
  /**
   * What the product already had. If the feature is switched off, saving must
   * leave those prices exactly as they were — hiding a control must never wipe
   * the data behind it.
   */
  const savedServing = React.useRef<ServingPrice[]>([]);
  /** The refundable empty deposit, per piece. Kept even while the switch is off. */
  const [depositUgx, setDepositUgx] = React.useState("");
  const savedDeposit = React.useRef(0);

  /* --------------------------------------------------------- templates */
  /**
   * The shop type decides which fields exist: a pharmacy must be asked for a
   * batch and a date, a hardware shop must not be.
   */
  const template: CategoryTemplate | null = React.useMemo(() => {
    const category = business?.category;
    if (!category) return null;
    return data.templates.find((tpl) => tpl.applies_to.includes(category)) ?? null;
  }, [business?.category, data.templates]);

  const firstCategoryId = data.categories[0]?.id ?? "";
  const firstCategoryRef = React.useRef(firstCategoryId);
  firstCategoryRef.current = firstCategoryId;

  const allowFractions = template ? template.fields.fractional_weights : true;
  const expiryRequired = template ? template.fields.expiry_date : false;

  // The shelf decides what the form asks. A kiosk that sells one piece at a
  // time is not shown a ladder of pack sizes, a shop without a scale is not
  // offered grammes, and a shop that does not track batches is not asked for
  // a date. Nothing here changes what is stored: it hides inputs.
  const multiPack = useFeature("multi_pack_units");
  const servingOn = useFeature("serving_price_tiers");
  const depositOn = useFeature("crate_deposits");
  const expiryOn = useFeature("expiry_tracking");
  const serviceOn = useFeature("service_tickets");
  const weighOn = useFeature("weight_selling");
  // A warranty is a promise attached to a policy, and a used grade changes what
  // the shelf label says. Both fields exist only behind their switch — the form
  // never shows a control that stores nothing.
  const warrantyOn = useFeature("warranty_records");
  const tradeInOn = useFeature("trade_ins");
  // A core charge is a promise to take an old part back. It exists only behind
  // its switch, and switching it off retires the rule instead of deleting it —
  // deposits already held keep the window they were sold under.
  const coreOn = useFeature("core_exchange_ledger");
  const [condition, setCondition] = React.useState<ProductCondition>("new");
  const [policyId, setPolicyId] = React.useState("");
  const [coreEnabled, setCoreEnabled] = React.useState(false);
  const [coreValue, setCoreValue] = React.useState("");
  const [coreWindow, setCoreWindow] = React.useState(String(DEFAULT_CORE_WINDOW_DAYS));
  const [coreNotes, setCoreNotes] = React.useState("");
  const savedCore = React.useRef<CoreDepositRule | null>(null);
  const policies = useLiveQuery(
    async (): Promise<WarrantyPolicy[]> =>
      branch?.id
        ? (await getDb().warranty_policies.where("branch_id").equals(branch.id).toArray())
            .filter((row) => row.deleted_at === null && row.is_active)
            .sort((a, b) => a.name.localeCompare(b.name))
        : [],
    [branch?.id],
    [],
  );
  const shownRungs = multiPack ? rungs : rungs.filter((r) => r.is_default_sale_unit);

  const patchServing = (condition: ServingCondition, patch: Partial<DraftServing>) =>
    setServing((prev) => prev.map((row) => (row.condition === condition ? { ...row, ...patch } : row)));

  const rungsFromPreset = React.useCallback(
    (code: UnitPresetCode) => {
      const shape = presetByCode(code);
      const shapeRungs =
        allowFractions || shape.base_unit === "pcs"
          ? shape.rungs
          : shape.rungs.filter((r) => r.multiplier >= 1_000);
      const list = shapeRungs.length > 0 ? shapeRungs : shape.rungs;
      return {
        base: shape.base_unit,
        rows: list.map<DraftRung>((r) => ({
          key: newKey(),
          unit_name: r.name,
          base_unit_multiplier: r.multiplier,
          retail_price: 0,
          wholesale_price: null,
          wholesale_min_qty: null,
          barcode: null,
          is_default_sale_unit: r.is_default,
          touched: false,
        })),
      };
    },
    [allowFractions],
  );

  // The reset below must not depend on `rungsFromPreset`'s identity: the
  // category templates arrive from a live query, and a re-render must never
  // clear what the owner has already typed.
  const makeRungsRef = React.useRef(rungsFromPreset);
  makeRungsRef.current = rungsFromPreset;
  const multiPackRef = React.useRef(multiPack);
  multiPackRef.current = multiPack;

  /** Reset the whole sheet every time it opens — yesterday's product never lingers. */
  React.useEffect(() => {
    if (!open) return;
    setBusy(false);
    setLoading(false);
    setBulkCost("");
    setMarginTarget(20);
    setOpeningQty("");
    setOpeningCost("");
    setOpeningExpiry("");
    setOpeningBatch("");
    if (!productId) {
      const shape = makeRungsRef.current("piece_pack_carton");
      // A new product in a shop without pack sizes starts with the one unit it
      // sells. An existing ladder is never trimmed — editing keeps every pack.
      const startRows = multiPackRef.current
        ? shape.rows
        : shape.rows.filter((row) => row.is_default_sale_unit).slice(0, 1);
      const rows = startRows.length > 0 ? startRows : shape.rows.slice(0, 1);
      setName("");
      setSku("");
      // A scanned sticker arrives already filled and locked; the cursor belongs
      // on the name, because that is the only thing the scanner cannot know.
      setBarcode(normaliseBarcode(initialBarcode));
      setBarcodeLocked(lockBarcode && normaliseBarcode(initialBarcode).length > 0);
      setCategoryId(firstCategoryRef.current);
      setSupplierId("");
      setPreset("piece_pack_carton");
      setBaseUnit(shape.base);
      setRungs(rows);
      const lastRow = rows[rows.length - 1];
      setBulkPack(packFromUnit({ unit_name: lastRow.unit_name, base_unit_multiplier: lastRow.base_unit_multiplier }));
      setBulkRungKey(lastRow.key);
      setBulkPackTouched(false);
      setReorder(10);
      setExpiryTracked(false);
      setServing(defaultServing());
      savedServing.current = [];
      savedDeposit.current = 0;
      setDepositUgx("");
      setOpeningRung(shape.rows[0]?.base_unit_multiplier ?? 1);
      setCondition("new");
      setPolicyId("");
      savedCore.current = null;
      setCoreEnabled(false);
      setCoreValue("");
      setCoreWindow(String(DEFAULT_CORE_WINDOW_DAYS));
      setCoreNotes("");
      return;
    }
    let alive = true;
    setLoading(true);
    void (async () => {
      const draft = await loadProductDraft(productId);
      if (!alive || !draft) {
        setLoading(false);
        return;
      }
      const product = draft.product;
      // The core rule is its own row: read it after the product, and open the
      // panel on whatever the shop already promised.
      const rule = await coreRuleForProduct(product.business_id, product.id);
      if (alive) {
        savedCore.current = rule;
        setCoreEnabled(Boolean(rule?.is_active));
        setCoreValue(rule ? String(rule.core_value_ugx) : "");
        setCoreWindow(String(rule?.return_window_days ?? DEFAULT_CORE_WINDOW_DAYS));
        setCoreNotes(rule?.condition_notes ?? "");
      }
      setName(product.name);
      setSku(product.sku);
      // The barcode lives on the pack the till opens on.
      const defaultUnit = draft.units.find((u) => u.is_default_sale_unit) ?? draft.units[0];
      setBarcode(normaliseBarcode(defaultUnit?.barcode ?? product.barcode));
      setBarcodeLocked(lockBarcode && Boolean(defaultUnit?.barcode ?? product.barcode));
      setCategoryId(product.category_id ?? "");
      setSupplierId(product.supplier_id ?? "");
      setBaseUnit(product.base_unit);
      setPreset(product.base_unit === "g" || product.base_unit === "ml" ? "weight_quarters" : "piece_pack_carton");
      setReorder(product.reorder_level);
      setExpiryTracked(product.expiry_tracked);
      setIsService(product.track_stock === false);
      setOnQr(product.show_on_qr_menu !== false);
      setCondition(product.condition ?? "new");
      setPolicyId(product.warranty_policy_id ?? "");
      savedServing.current = normaliseServingPrices(product.serving_prices);
      savedDeposit.current = normaliseDepositUgx(product.deposit_ugx);
      setDepositUgx(savedDeposit.current > 0 ? String(savedDeposit.current) : "");
      setServing(
        SERVING_CONDITIONS.map((condition) => {
          const row = savedServing.current.find((entry) => entry.condition === condition);
          return {
            condition,
            price: row ? String(row.price_ugx) : "",
            active: row?.is_active ?? false,
          };
        }),
      );
      setRungs(
        draft.units.map((unit) => ({
          key: unit.id,
          id: unit.id,
          unit_name: unit.unit_name,
          base_unit_multiplier: unit.base_unit_multiplier,
          retail_price: unit.retail_price,
          wholesale_price: unit.wholesale_price,
          wholesale_min_qty: unit.wholesale_min_qty,
          barcode: unit.barcode,
          is_default_sale_unit: unit.is_default_sale_unit,
          touched: true,
        })),
      );
      const biggest = draft.units.reduce(
        (max, u) => (u.base_unit_multiplier > max ? u.base_unit_multiplier : max),
        1,
      );
      const biggestUnit = draft.units.reduce(
        (max, u) => (u.base_unit_multiplier > max.base_unit_multiplier ? u : max),
        draft.units[0],
      );
      if (biggestUnit) {
        setBulkPack(
          packFromUnit({ unit_name: biggestUnit.unit_name, base_unit_multiplier: biggestUnit.base_unit_multiplier }),
        );
        setBulkRungKey(biggestUnit.id);
      }
      setBulkPackTouched(false);
      // Open the margin table on the cost the shelf already carries, so an edit
      // starts from the truth instead of from an empty box.
      const level = data.rows.find((r) => r.product.id === productId);
      const perBase = level?.avg_cost_per_base_unit ?? 0;
      if (perBase > 0) setBulkCost(String(Math.round(perBase * biggest)));
      setOpeningRung(
        draft.units.find((u) => u.is_default_sale_unit)?.base_unit_multiplier ??
          draft.units[0]?.base_unit_multiplier ??
          1,
      );
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
    // `data` is a live query: it must not re-run this reset while the owner types.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, productId]);

  /* -------------------------------------------------- cost per base unit */

  /**
   * The pieces in the pack on screen. `0` means the owner has emptied the box
   * mid-typing: the arithmetic below holds at 1 so nothing divides by zero, but
   * every figure that depends on it is withheld until a real count is back.
   */
  const bulkPieces = packPieces(bulkPack);
  const bulkMultiplier = bulkPieces > 0 ? bulkPieces : 1;
  const bulkCostNum = Math.max(0, Math.round(Number(bulkCost) || 0));

  const baseCostMicros = React.useMemo(() => {
    const cost = Number(bulkCost);
    if (!Number.isFinite(cost) || cost <= 0 || bulkMultiplier <= 0) return 0;
    return Math.round((cost * COST_SCALE) / bulkMultiplier);
  }, [bulkCost, bulkMultiplier]);

  /** Fill any price the owner has not typed, from the bulk cost and target margin. */
  React.useEffect(() => {
    if (baseCostMicros <= 0) return;
    setRungs((prev) =>
      prev.map((rung) => {
        if (rung.touched) return rung;
        const share =
          UNIT_PRESETS.flatMap((p) => p.rungs).find(
            (r) => r.multiplier === rung.base_unit_multiplier,
          )?.share ?? 1;
        const price = suggestedPrice(baseCostMicros, { multiplier: rung.base_unit_multiplier, share }, marginTarget);
        if (price <= 0) return rung;
        const wholesale = Math.max(1, Math.round(price * 0.94));
        return {
          ...rung,
          retail_price: price,
          wholesale_price: rung.wholesale_price ?? wholesale,
          wholesale_min_qty: rung.wholesale_min_qty ?? (rung.base_unit_multiplier >= 1_000 ? 5 : 10),
        };
      }),
    );
  }, [baseCostMicros, marginTarget]);

  const choosePreset = (code: UnitPresetCode) => {
    setPreset(code);
    const shape = rungsFromPreset(code);
    setBaseUnit(shape.base);
    // A new ladder starts at the margin the owner is already looking at: the
    // bulk cost does not change just because the package shape did.
    const rows =
      baseCostMicros > 0
        ? shape.rows.map((rung) => {
            const share =
              UNIT_PRESETS.flatMap((p) => p.rungs).find(
                (r) => r.multiplier === rung.base_unit_multiplier,
              )?.share ?? 1;
            const price = suggestedPrice(
              baseCostMicros,
              { multiplier: rung.base_unit_multiplier, share },
              marginTarget,
            );
            return price > 0 ? { ...rung, retail_price: price } : rung;
          })
        : shape.rows;
    setRungs(rows);
    const lastRow = rows[rows.length - 1] ?? shape.rows[shape.rows.length - 1];
    setBulkPack(packFromUnit({ unit_name: lastRow.unit_name, base_unit_multiplier: lastRow.base_unit_multiplier }));
    setBulkRungKey(lastRow.key);
    setOpeningRung(shape.rows[0]?.base_unit_multiplier ?? 1);
  };

  const patchRung = (key: string, patch: Partial<DraftRung>) => {
    setRungs((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const addRung = () => {
    const biggest = rungs.reduce((max, r) => Math.max(max, r.base_unit_multiplier), 1);
    setRungs((prev) => [
      ...prev,
      {
        key: newKey(),
        unit_name: "",
        base_unit_multiplier: biggest * 2,
        retail_price: 0,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: false,
        touched: true,
      },
    ]);
    setPreset("custom");
  };

  /**
   * The one place the pack is set: the row under "what this stock cost".
   *
   * Reading a change by where it came from is the whole trick —
   *
   *   · **typing the pieces / renaming the pack** redefines the rung this row is
   *     showing, in place. 100 becomes 24 and the ladder row becomes
   *     "Carton (24 pcs)" — no second control, no duplicate size, and the cost
   *     per piece recalculates from the new count immediately.
   *   · **picking a pack from the dropdown** points the row at that size; if the
   *     product does not sell it yet, the size is added to the ladder and priced
   *     at the shillings per piece the shop already charges.
   *
   * A size another rung already holds is never created twice (`validateLadder`
   * would refuse it): the row simply moves to that rung instead.
   */
  const changeBulkPack = (next: PackValue, source: PackChangeSource) => {
    setBulkPackTouched(true);
    setBulkPack(next);
    if (source === "custom") return; // only revealing the label box

    const pieces = packPieces(next);
    const edit = packEdit(
      rungs.map((r) => ({
        key: r.key,
        unit_name: r.unit_name,
        base_unit_multiplier: Math.round(r.base_unit_multiplier),
        retail_price: r.retail_price,
      })),
      bulkRungKey,
      { label: next.label, pieces },
      source,
    );

    if (edit.kind === "rename") {
      patchRung(edit.key, {
        unit_name: edit.unit_name,
        base_unit_multiplier: edit.base_unit_multiplier,
        // A different pack size is a different price: let the margin table set it.
        ...(edit.repriced ? { touched: false } : {}),
      });
      return;
    }

    if (edit.kind === "select") {
      const row = rungs.find((r) => r.key === edit.key);
      if (row) {
        setBulkRungKey(row.key);
        setBulkPack(
          packFromUnit({ unit_name: row.unit_name, base_unit_multiplier: Math.round(row.base_unit_multiplier) }),
        );
      }
      return;
    }

    if (edit.kind === "add") {
      const key = newKey();
      const perPiece = baseCostMicros > 0 ? Math.ceil((baseCostMicros / COST_SCALE) * 1.25) : 0;
      setRungs((prev) => [
        ...prev,
        {
          key,
          unit_name: edit.unit_name,
          base_unit_multiplier: edit.pieces,
          retail_price: retailForPack(prev, edit.pieces, perPiece),
          wholesale_price: null,
          wholesale_min_qty: null,
          barcode: null,
          is_default_sale_unit: false,
          touched: false,
        },
      ]);
      setBulkRungKey(key);
      setPreset("custom");
    }
  };

  const setDefault = (key: string) => {
    setRungs((prev) => prev.map((r) => ({ ...r, is_default_sale_unit: r.key === key })));
  };

  const openingBase = Math.max(0, Math.round(Number(openingQty) || 0)) * openingRung;

  const submit = async () => {
    if (!staff || !business || !branch) return;
    if (!requirePermission("stock.adjust")) return;
    // Opening stock for a product that expires is a batch; a batch without a
    // date cannot be sold FEFO and cannot warn anyone.
    if (expiryOn && !editing && openingBase > 0 && (expiryTracked || expiryRequired) && !openingExpiry) {
      toast.error(t("inv.expiryRequiredLine"));
      return;
    }

    /**
     * The sticker goes on the pack the till opens on — the default rung. It is
     * stored on `product_units.barcode`, the one field the till searches, and it
     * is compared as a trimmed string: a 13-digit label that starts with 0 must
     * survive the round trip.
     */
    const cleanBarcode = normaliseBarcode(barcode) || null;
    if (cleanBarcode) {
      const taken = barcodeOwner(
        [...data.unitsByProduct.values()].flat(),
        cleanBarcode,
        productId,
      );
      if (taken) {
        const owner = data.rows.find((row) => row.product.id === taken.product_id);
        toast.error(t("qr.duplicate", { name: owner?.product.name ?? "…" }), {
          action: onExistingBarcode
            ? { label: t("qr.openExisting"), onClick: () => onExistingBarcode(cleanBarcode) }
            : undefined,
        });
        return;
      }
    }
    const defaultRungIndex = Math.max(0, rungs.findIndex((r) => r.is_default_sale_unit));

    const units: UnitDraft[] = rungs.map((r, index) => ({
      id: r.id,
      unit_name: r.unit_name,
      base_unit_multiplier: Math.round(r.base_unit_multiplier),
      retail_price: Math.round(Number(r.retail_price) || 0),
      wholesale_price:
        r.wholesale_price != null && Number(r.wholesale_price) > 0
          ? Math.round(Number(r.wholesale_price))
          : null,
      wholesale_min_qty:
        r.wholesale_price != null && Number(r.wholesale_price) > 0
          ? Math.max(1, Math.round(Number(r.wholesale_min_qty) || 1))
          : null,
      // The edited field owns the default rung's sticker; every other rung keeps
      // whatever barcode it already had (a carton's own label).
      barcode:
        index === defaultRungIndex ? cleanBarcode : normaliseBarcode(r.barcode) || null,
      is_default_sale_unit: r.is_default_sale_unit,
    }));

    // A core rule is validated *before* the product is written: a card that says
    // "requires core exchange" with no deposit behind it would be a lie.
    let coreDraft: ReturnType<typeof cleanCoreRule> | null = null;
    if (coreOn && coreEnabled) {
      try {
        coreDraft = cleanCoreRule({
          core_value_ugx: Math.round(Number(coreValue.replace(/[^\d]/g, "")) || 0),
          return_window_days: Math.round(Number(coreWindow) || DEFAULT_CORE_WINDOW_DAYS),
          condition_notes: coreNotes,
          is_active: true,
        });
      } catch (err) {
        toast.error((err as Error).message);
        return;
      }
    }

    setBusy(true);
    try {
      const existingSkus = new Set(
        data.rows.filter((r) => r.product.id !== productId).map((r) => r.product.sku.toUpperCase()),
      );
      const saved = await saveProduct({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        productId,
        draft: {
          name,
          sku: sku.trim() || suggestSku(name, existingSkus),
          barcode: null,
          emoji: data.rows.find((r) => r.product.id === productId)?.product.emoji ?? null,
          category_id: categoryId || null,
          supplier_id: supplierId || null,
          unit: baseUnit,
          base_unit: baseUnit,
          track_stock: !isService,
          reorder_level: isService ? 0 : Math.max(0, Math.round(Number(reorder) || 0)),
          expiry_tracked: isService ? false : expiryTracked || expiryRequired,
          // Only priced, switched-on conditions are stored; with the feature
          // off, the product keeps the price list it already had.
          serving_prices: servingOn
            ? serving
                .filter((row) => row.active && Math.round(Number(row.price) || 0) > 0)
                .map((row) => ({
                  condition: row.condition,
                  price_ugx: Math.round(Number(row.price)),
                  surcharge_ugx: surchargeOf(Number(row.price), shelfPrice),
                  is_active: true,
                }))
            : savedServing.current,
          // Same rule for empties: hidden field, kept data.
          deposit_ugx: depositOn ? normaliseDepositUgx(depositUgx) : savedDeposit.current,
          // Same rule again: with the switch off, the stored value is untouched.
          condition: tradeInOn ? condition : undefined,
          warranty_policy_id: warrantyOn ? policyId || null : undefined,
          show_on_qr_menu: caps.hasQrSelfOrdering ? onQr : undefined,
          tax_rate: 18,
          vat_class: "standard",
        },
        units,
        opening:
          !editing && !isService && openingBase > 0
            ? {
                quantity: Math.round(Number(openingQty) || 0),
                multiplier: openingRung,
                totalCost: Math.max(0, Math.round(Number(openingCost) || 0)),
                expiryDate: openingExpiry || null,
                batchNumber: openingBatch || null,
                supplier_id: supplierId || null,
              }
            : null,
      });
      // The core rule rides on the product it protects. Saving the product first
      // gives it an id; a new product can therefore be born with a core charge.
      if (coreOn) {
        const prior = savedCore.current;
        if (coreDraft) {
          await saveCoreRule({
            ctx: { business_id: business.id, branch_id: branch.id, staff, role },
            productId: saved.productId,
            draft: coreDraft,
          });
        } else if (prior) {
          // Off keeps the value it had, so re-enabling later is one tap.
          await saveCoreRule({
            ctx: { business_id: business.id, branch_id: branch.id, staff, role },
            productId: saved.productId,
            draft: {
              core_value_ugx: prior.core_value_ugx,
              return_window_days: prior.return_window_days,
              condition_notes: prior.condition_notes,
              is_active: false,
            },
          });
        }
      }
      toast.success(t("prod.saved", { name: name.trim() }), {
        description: cleanBarcode ? `${cleanBarcode} · ${ugxPlain(Number(openingCost) || 0)}` : ugxPlain(Number(openingCost) || 0),
      });
      onSaved?.({ productId: saved.productId, barcode: cleanBarcode });
      onOpenChange(false);
    } catch (err) {
      toast.error(
        platformErrorText(err, t) ??
          (err instanceof CatalogError || err instanceof CoreExchangeError
            ? err.message
            : t("err.generic")),
      );
    } finally {
      setBusy(false);
    }
  };

  // A sheet opened from a scan puts the cursor on the name, ready to type.
  React.useEffect(() => {
    if (!open || !initialBarcode) return;
    const timer = window.setTimeout(() => nameRef.current?.focus(), 120);
    return () => window.clearTimeout(timer);
  }, [open, initialBarcode]);

  const ladderValid =
    rungs.length > 0 &&
    rungs.every((r) => r.unit_name.trim().length >= 2 && r.base_unit_multiplier >= 1 && r.retail_price > 0) &&
    rungs.filter((r) => r.is_default_sale_unit).length === 1 &&
    (openingBase === 0 || Number(openingCost) > 0);

  /** What one base piece cost the shop — the same figure the ladder shows. */
  const costPerBase = baseCostMicros > 0 ? baseCostMicros / COST_SCALE : 0;
  /** The shelf price a condition is compared against for its uplift. */
  const shelfPrice = rungs.find((r) => r.is_default_sale_unit)?.retail_price ?? 0;
  const pricedConditions = serving.filter(
    (row) => row.active && Math.round(Number(row.price) || 0) > 0,
  );
  const servingValid =
    !servingOn || pricedConditions.every((row) => !isBelowCost(Number(row.price), costPerBase));

  const cheapest = rungs.reduce<number | null>((min, r) => {
    if (r.retail_price <= 0) return min;
    return min === null ? r.retail_price : Math.min(min, r.retail_price);
  }, null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0">
        <div className="border-b px-4 pb-3 pt-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Package className="size-4" />
              {editing ? t("prod.editTitle") : t("prod.new")}
            </DialogTitle>
            <DialogDescription>{t("prod.subtitle")}</DialogDescription>
          </DialogHeader>
        </div>

        <div className="space-y-4 px-4 py-3">
          {/* identity -------------------------------------------------- */}
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("prod.name")}
              </span>
              <Input
                ref={nameRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("prod.namePlaceholder")}
              />
            </label>
            <div className="block sm:col-span-2">
              <label
                htmlFor="prod-barcode"
                className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground"
              >
                {t("prod.barcode")}
              </label>
              <div className="flex items-stretch gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <Input
                    id="prod-barcode"
                    value={barcode}
                    onChange={(event) => setBarcode(normaliseBarcode(event.target.value))}
                    readOnly={barcodeLocked}
                    placeholder="6001234500011"
                    // Not `numeric`: a Code 128 shelf label may be `HAX-0001`,
                    // and a barcode is an identifier, never a number.
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    enterKeyHint="done"
                    aria-describedby="prod-barcode-hint"
                    className={cn(
                      "h-11 font-mono text-[13px] tabular",
                      barcodeLocked && "bg-muted pr-10",
                    )}
                  />
                  {barcodeLocked ? (
                    <button
                      type="button"
                      onClick={() => setBarcodeLocked(false)}
                      title={t("prod.barcodeEdit")}
                      aria-label={t("prod.barcodeEdit")}
                      className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground"
                    >
                      <Pencil className="size-3.5" />
                    </button>
                  ) : null}
                </div>
                <BarcodeScanButton
                  variant="outline"
                  className="h-11 shrink-0 px-2.5"
                  label={t("scan.title")}
                  title={t("scan.stockTitle")}
                  hint={t("scan.stockHint")}
                  manualLabel={t("scan.manual")}
                  manualAddLabel={t("scan.manualAdd")}
                  manualPlaceholder={t("scan.manualPlaceholder")}
                  torchLabel={t("scan.torch")}
                  cameraDeniedLabel={t("scan.cameraDenied")}
                  onScan={(code) => {
                    setBarcode(normaliseBarcode(code));
                    setBarcodeLocked(true);
                    return true;
                  }}
                />
              </div>
              <p id="prod-barcode-hint" className="mt-1 text-[10px] leading-snug text-muted-foreground">
                {barcodeLocked ? t("prod.barcodeLocked") : t("prod.barcodeHint")}
                {editing && sku ? ` · SKU ${sku}` : ""}
              </p>
            </div>
            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("prod.category")}
              </span>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="h-11 w-full rounded-lg border border-input bg-card px-2 text-[13px] font-medium"
              >
                <option value="">{t("prod.noCategory")}</option>
                {data.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("prod.supplier")}
              </span>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="h-11 w-full rounded-lg border border-input bg-card px-2 text-[13px] font-medium"
              >
                <option value="">{t("inv.noSupplier")}</option>
                {data.suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* packaging shape ------------------------------------------- */}
          <div className="border-t pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("prod.preset")}
              </span>
              <label className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                {t("prod.baseUnit")}
                <select
                  value={baseUnit}
                  onChange={(e) => setBaseUnit(e.target.value as ProductUnit)}
                  className="h-8 rounded-md border border-input bg-card px-1.5 text-[11.5px] font-semibold text-foreground"
                >
                  {BASE_UNITS.filter(
                    (u) => weighOn || (u.value !== "g" && u.value !== "ml") || u.value === baseUnit,
                  ).map((u) => (
                    <option key={u.value} value={u.value}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {multiPack ? (
            <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              {UNIT_PRESETS.map((p) => (
                <button
                  key={p.code}
                  type="button"
                  onClick={() => choosePreset(p.code)}
                  aria-pressed={preset === p.code}
                  className={cn(
                    "h-9 shrink-0 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors",
                    preset === p.code
                      ? "border-foreground bg-foreground text-background"
                      : "bg-card text-muted-foreground hover:border-foreground/25",
                  )}
                >
                  {t(PRESET_LABEL[p.code])}
                </button>
              ))}
            </div>
            ) : null}
            <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("prod.baseHint")}</p>
          </div>

          {/* bulk cost ------------------------------------------------- */}
          {/* what this stock cost — one row, one pack, one answer ---------- */}
          <div className="border-t pt-3">
            <div className="flex flex-wrap items-end gap-1.5">
              <label className="block min-w-[104px] flex-[2]" htmlFor="bulk-cost">
                <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("prod.costTitle")}
                </span>
                <div className="flex h-11 items-center gap-1 rounded-lg border border-input bg-field px-2 focus-within:border-brand">
                  <span className="text-[10px] font-semibold text-muted-foreground">UGX</span>
                  <NumericInput
                    id="bulk-cost"
                    value={bulkCost === "" ? null : Number(bulkCost)}
                    min={0}
                    onValueChange={(next) => setBulkCost(next == null ? "" : String(next))}
                    placeholder="150000"
                    className="h-9 min-w-0 flex-1 border-0 bg-transparent px-0 text-[15px] font-bold focus-visible:ring-0"
                  />
                </div>
              </label>

              {/*
                The pack this money bought — named and counted *here*, in the row
                that divides by it. Editing 100 to 24 renames the ladder row to
                "Carton (24 pcs)" and the cost per piece recalculates as you type.
              */}
              <div className="min-w-[176px] flex-[3]">
                <PackEditor
                  id="bulk-pack"
                  compact
                  value={bulkPack}
                  onChange={changeBulkPack}
                  disabled={isService}
                  productPacks={rungs
                    .filter((r) => Math.round(r.base_unit_multiplier) >= 1)
                    .map((r) => ({
                      label: r.unit_name.replace(/\(\s*\d+\s*(?:pcs|pieces)?\s*\)/gi, "").trim() || r.unit_name,
                      pieces: Math.round(r.base_unit_multiplier),
                    }))}
                  showError={bulkPackTouched && piecesProblem(bulkPack.pieces) !== null}
                />
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
              <div className="min-w-[132px]">
                <p className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("prod.costPerBase", { unit: baseUnit })}
                </p>
                <p
                  className={cn(
                    "text-[15px] font-bold tabular",
                    baseCostMicros > 0 && bulkPieces > 0 ? "text-brand" : "text-muted-foreground",
                  )}
                >
                  {baseCostMicros > 0 && bulkPieces > 0
                    ? ugxExact(baseCostMicros / COST_SCALE, baseUnit === "g" || baseUnit === "ml" ? 4 : 2)
                    : "—"}
                </p>
                {bulkCostNum > 0 && bulkPieces > 0 ? (
                  // The division, shown: 150,000 / 24 = 6,250 a piece.
                  <p className="text-[9.5px] tabular text-muted-foreground">
                    {ugxPlain(bulkCostNum)} ÷ {bulkPieces}
                  </p>
                ) : null}
              </div>
              <label className="block w-20" htmlFor="bulk-margin">
                <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("prod.targetMargin")}
                </span>
                <NumericInput
                  id="bulk-margin"
                  value={marginTarget}
                  min={0}
                  max={90}
                  emptyFallback={0}
                  onValueChange={(next) => setMarginTarget(next ?? 0)}
                  className="h-11 tabular"
                />
              </label>
            </div>
          </div>

          {/* the ladder ------------------------------------------------ */}
          <div className="border-t pt-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("prod.packages")}
              </span>
              {multiPack ? (
                <button
                  type="button"
                  onClick={addRung}
                  className="inline-flex h-8 items-center gap-1 rounded-md border px-2 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground hover:text-foreground"
                >
                  <Plus className="size-3" />
                  {t("prod.addRung")}
                </button>
              ) : null}
            </div>
            <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("prod.marginHint")}</p>

            <ul className="mt-2 divide-y rounded-lg border">
              {shownRungs.map((rung) => {
                const cost =
                  baseCostMicros > 0
                    ? (baseCostMicros * rung.base_unit_multiplier) / COST_SCALE
                    : 0;
                const margin = marginPct(cost, rung.retail_price);
                const wholesaleMargin =
                  rung.wholesale_price != null ? marginPct(cost, rung.wholesale_price) : null;
                return (
                  <li key={rung.key} className="px-2.5 py-2">
                    <div className="grid grid-cols-12 items-end gap-x-2 gap-y-1.5">
                      <label className="col-span-7 sm:col-span-4">
                        <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {t("prod.package")}
                        </span>
                        <Input
                          value={rung.unit_name}
                          onChange={(e) => patchRung(rung.key, { unit_name: e.target.value })}
                          placeholder="Half Kg (500g)"
                          className="h-10"
                        />
                      </label>
                      <label className="col-span-5 sm:col-span-2">
                        <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {t("prod.size", { unit: baseUnit })}
                        </span>
                        <NumericInput
                          value={rung.base_unit_multiplier}
                          min={1}
                          emptyFallback={1}
                          // Mid-typing the ladder keeps a 1 so nothing divides by
                          // zero; what the owner sees stays exactly what they typed.
                          onValueChange={(next) =>
                            patchRung(rung.key, {
                              base_unit_multiplier: Math.max(1, Math.round(next ?? 1)),
                            })
                          }
                          className="h-10 tabular"
                        />
                      </label>
                      <label className="col-span-7 sm:col-span-2">
                        <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {t("prod.price")}
                        </span>
                        <NumericInput
                          value={rung.retail_price || null}
                          min={0}
                          onValueChange={(next) =>
                            patchRung(rung.key, {
                              retail_price: Math.round(next ?? 0),
                              touched: true,
                            })
                          }
                          placeholder="0"
                          className="h-10 tabular"
                        />
                      </label>
                      <div className="col-span-5 sm:col-span-2">
                        <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {t("inv.margin")}
                        </span>
                        <p
                          className={cn(
                            "flex h-10 items-center text-[13px] font-bold tabular",
                            rung.retail_price <= 0
                              ? "text-muted-foreground"
                              : margin >= 20
                                ? "text-success"
                                : margin >= 10
                                  ? "text-foreground"
                                  : "text-destructive",
                          )}
                        >
                          {rung.retail_price <= 0 || baseCostMicros <= 0 ? "—" : `${margin.toFixed(0)}%`}
                        </p>
                        {rung.retail_price > 0 && baseCostMicros > 0 && (
                          <p className="-mt-1 text-[9px] text-muted-foreground tabular">
                            +{ugxPlain(Math.round(rung.retail_price - cost))}
                          </p>
                        )}
                      </div>
                      <div className="col-span-12 flex items-center justify-between gap-2 sm:col-span-2">
                        {multiPack ? (
                        <>
                        <button
                          type="button"
                          onClick={() => setDefault(rung.key)}
                          aria-pressed={rung.is_default_sale_unit}
                          className={cn(
                            "inline-flex h-10 items-center gap-1 rounded-md border px-2 text-[10px] font-bold uppercase tracking-wide",
                            rung.is_default_sale_unit
                              ? "border-primary bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <Check className="size-3" />
                          {t("prod.default")}
                        </button>
                        <button
                          type="button"
                          aria-label={t("common.remove")}
                          disabled={rungs.length === 1}
                          onClick={() => setRungs((prev) => prev.filter((r) => r.key !== rung.key))}
                          className="flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-30"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                        </>
                        ) : null}
                      </div>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-2 py-1.5">
                      <span className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                        {t("prod.wholesale")}
                      </span>
                      <NumericInput
                        value={rung.wholesale_price}
                        min={0}
                        onValueChange={(next) =>
                          patchRung(rung.key, {
                            wholesale_price: next == null ? null : Math.round(next),
                            touched: true,
                          })
                        }
                        placeholder="—"
                        className="h-8 w-24 tabular"
                      />
                      <span className="text-[10px] text-muted-foreground">{t("prod.minQty")}</span>
                      <NumericInput
                        value={rung.wholesale_min_qty}
                        min={1}
                        onValueChange={(next) =>
                          patchRung(rung.key, {
                            wholesale_min_qty: next == null ? null : Math.max(1, Math.round(next)),
                          })
                        }
                        placeholder="5"
                        className="h-8 w-16 tabular"
                      />
                      {wholesaleMargin !== null && baseCostMicros > 0 && (
                        <span className="ml-auto text-[10px] font-semibold text-muted-foreground tabular">
                          {t("inv.margin")} {wholesaleMargin.toFixed(0)}%
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {cheapest !== null && (
              <p className="mt-1.5 text-[10.5px] text-muted-foreground">
                {t("prod.cheapest", { price: ugxPlain(cheapest) })}
              </p>
            )}
          </div>

          {/* serving conditions ---------------------------------------- */}
          {servingOn ? (
            <div className="border-t pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("serving.title")}
                </span>
                {costPerBase > 0 ? (
                  <span className="text-[10px] font-semibold text-muted-foreground tabular">
                    {t("prod.costPerBase", { unit: baseUnit })}: {ugxPlain(Math.round(costPerBase))}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("serving.hint")}</p>

              <ul className="mt-2 space-y-1.5">
                {serving.map((row) => {
                  const price = Math.round(Number(row.price) || 0);
                  const margin = servingMarginPct(price, costPerBase);
                  const under = row.active && isBelowCost(price, costPerBase);
                  return (
                    <li
                      key={row.condition}
                      className={cn(
                        "rounded-lg border p-2",
                        row.active ? "bg-card" : "bg-muted/40",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => patchServing(row.condition, { active: !row.active })}
                          aria-pressed={row.active}
                          className={cn(
                            "inline-flex h-8 items-center gap-1 rounded-md border px-2 text-[10.5px] font-bold uppercase tracking-wide transition-colors",
                            row.active
                              ? "border-foreground bg-foreground text-background"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <Check className="size-3" />
                          {t(SERVING_LABEL[row.condition])}
                        </button>
                        <div className="ml-auto flex items-center gap-1.5">
                          <span className="text-[10px] font-semibold text-muted-foreground">UGX</span>
                          <NumericInput
                            value={row.price === "" ? null : Number(row.price)}
                            min={0}
                            disabled={!row.active}
                            onValueChange={(next) =>
                              patchServing(row.condition, { price: next == null ? "" : String(next) })
                            }
                            placeholder="0"
                            className="h-9 w-24 tabular"
                            aria-label={t(SERVING_LABEL[row.condition])}
                          />
                        </div>
                      </div>
                      {row.active ? (
                        <p
                          className={cn(
                            "mt-1 text-[10px] tabular",
                            under ? "font-semibold text-destructive" : "text-muted-foreground",
                          )}
                        >
                          {under
                            ? t("serving.belowCost")
                            : margin !== null
                              ? `${t("inv.margin")} ${margin.toFixed(0)}% · +${ugxPlain(Math.max(0, price - shelfPrice))}`
                              : "—"}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {/* refundable empties ---------------------------------------- */}
          {depositOn ? (
            <div className="border-t pt-3">
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("deposit.title")}
              </span>
              <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                {t("deposit.hint")}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <span className="text-[10px] font-semibold text-muted-foreground">UGX</span>
                <NumericInput
                  value={depositUgx === "" ? null : Number(depositUgx)}
                  min={0}
                  onValueChange={(next) => setDepositUgx(next == null ? "" : String(next))}
                  placeholder="0"
                  className="h-9 w-28 tabular"
                  aria-label={t("deposit.title")}
                />
                {normaliseDepositUgx(depositUgx) > 0 ? (
                  <span className="text-[10px] tabular text-muted-foreground">
                    {t("deposit.perPiece", { unit: baseUnit })}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* opening stock --------------------------------------------- */}
          {!editing && !isService && (
            <div className="border-t pt-3">
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("prod.opening")}
              </span>
              <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                {t("prod.openingHint")}
              </p>
              <div className="mt-2 grid grid-cols-12 gap-2">
                <label className="col-span-3">
                  <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("inv.quantity")}
                  </span>
                  <NumericInput
                    value={openingQty === "" ? null : Number(openingQty)}
                    min={0}
                    onValueChange={(next) => setOpeningQty(next == null ? "" : String(next))}
                    placeholder="0"
                    className="tabular"
                  />
                </label>
                <label className="col-span-5">
                  <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("prod.package")}
                  </span>
                  <select
                    value={openingRung}
                    onChange={(e) => setOpeningRung(Number(e.target.value))}
                    className="h-11 w-full rounded-lg border border-input bg-card px-1.5 text-[12px] font-medium"
                  >
                    {rungs.map((r) => (
                      <option key={r.key} value={r.base_unit_multiplier}>
                        {r.unit_name || `${r.base_unit_multiplier} ${baseUnit}`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="col-span-4">
                  <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("prod.openingCost")}
                  </span>
                  <NumericInput
                    value={openingCost === "" ? null : Number(openingCost)}
                    min={0}
                    onValueChange={(next) => setOpeningCost(next == null ? "" : String(next))}
                    className="tabular"
                  />
                </label>
                {expiryOn && (expiryTracked || expiryRequired) && (
                  <>
                    <label className="col-span-6">
                      <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                        {t("inv.expiry")}
                      </span>
                      <Input
                        type="date"
                        value={openingExpiry}
                        onChange={(e) => setOpeningExpiry(e.target.value)}
                      />
                    </label>
                    <label className="col-span-6">
                      <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                        {t("batch.batch")}
                      </span>
                      <Input
                        value={openingBatch}
                        onChange={(e) => setOpeningBatch(e.target.value)}
                        placeholder="B-2041"
                      />
                    </label>
                  </>
                )}
              </div>
              {sellsServices && serviceOn && (
                <label className="mt-2 flex items-start justify-between gap-3 border-t pt-2">
                  <span className="min-w-0">
                    <span className="block text-[12px] font-medium">{t("prod.isService")}</span>
                    <span className="mt-0.5 block text-[10.5px] leading-snug text-muted-foreground">
                      {t("prod.isServiceHint")}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={isService}
                    onChange={(e) => setIsService(e.target.checked)}
                    className="mt-0.5 size-5 shrink-0 accent-[var(--primary)]"
                  />
                </label>
              )}
              {caps.hasQrSelfOrdering ? (
                <label className="mt-2 flex items-start justify-between gap-3 border-t pt-2">
                  <span className="min-w-0">
                    <span className="block text-[12px] font-medium">{t("dish.qrMenu")}</span>
                    <span className="mt-0.5 block text-[10.5px] leading-snug text-muted-foreground">
                      {t("dish.qrMenuHint")}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={onQr}
                    onChange={(e) => setOnQr(e.target.checked)}
                    className="mt-0.5 size-5 shrink-0 accent-[var(--primary)]"
                    aria-label={t("dish.qrMenu")}
                  />
                </label>
              ) : null}
              {expiryOn ? (
              <label className="mt-2 flex items-center justify-between gap-3 border-t pt-2">
                <span className="text-[12px] font-medium">{t("prod.tracksExpiry")}</span>
                <input
                  type="checkbox"
                  checked={expiryTracked || expiryRequired}
                  disabled={expiryRequired}
                  onChange={(e) => setExpiryTracked(e.target.checked)}
                  className="size-5 accent-[var(--primary)]"
                />
              </label>
              ) : null}
              {warrantyOn ? (
                <div className="mt-2 space-y-1 border-t pt-2">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("product.warranty")}
                  </div>
                  <label className="block">
                    <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                      {t("product.warrantyPolicy")}
                    </span>
                    <select
                      value={policyId}
                      onChange={(e) => setPolicyId(e.target.value)}
                      className="h-9 w-full rounded-lg border border-input bg-card px-2 text-[12px] font-medium"
                    >
                      <option value="">{t("product.warrantyNone")}</option>
                      {(policies ?? []).map((policy) => (
                        <option key={policy.id} value={policy.id}>
                          {policy.name} · {t("warranty.policyDays", { days: policy.duration_days })}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="text-[10px] leading-snug text-muted-foreground">
                    {(policies ?? []).length === 0 ? t("product.noPolicies") : t("product.warrantyHint")}
                  </p>
                </div>
              ) : null}
              {tradeInOn ? (
                <label className="mt-1 block border-t pt-2">
                  <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("product.condition")}
                  </span>
                  <select
                    value={condition}
                    onChange={(e) => setCondition(e.target.value as ProductCondition)}
                    className="h-9 w-full rounded-lg border border-input bg-card px-2 text-[12px] font-medium"
                  >
                    <option value="new">{t("product.conditionNew")}</option>
                    <option value="used_a">{t("product.conditionUsedA")}</option>
                    <option value="used_b">{t("product.conditionUsedB")}</option>
                    <option value="used_c">{t("product.conditionUsedC")}</option>
                    <option value="defective">{t("product.conditionDefective")}</option>
                  </select>
                </label>
              ) : null}
              {coreOn ? (
                <div className="mt-1 space-y-1.5 border-t pt-2">
                  <label className="flex items-center justify-between gap-3">
                    <span className="text-[12px] font-medium">{t("core.panelTitle")}</span>
                    <input
                      type="checkbox"
                      checked={coreEnabled}
                      onChange={(e) => setCoreEnabled(e.target.checked)}
                      className="size-5 accent-[var(--primary)]"
                      aria-label={t("core.panelTitle")}
                    />
                  </label>
                  <p className="text-[10px] leading-snug text-muted-foreground">
                    {t("core.panelHint")}
                  </p>
                  {coreEnabled ? (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="block">
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            {t("core.valueLabel")}
                          </span>
                          <NumericInput
                            value={coreValue === "" ? null : Number(coreValue)}
                            min={0}
                            onValueChange={(next) => setCoreValue(next == null ? "" : String(next))}
                            placeholder="0"
                            className="h-9 tabular"
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            {t("core.windowLabel")}
                          </span>
                          <NumericInput
                            value={coreWindow === "" ? null : Number(coreWindow)}
                            min={1}
                            max={365}
                            emptyFallback={1}
                            onValueChange={(next) => setCoreWindow(next == null ? "" : String(next))}
                            className="h-9 tabular"
                          />
                        </label>
                      </div>
                      <label className="block">
                        <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                          {t("core.notesLabel")}
                        </span>
                        <Input
                          value={coreNotes}
                          onChange={(e) => setCoreNotes(e.target.value)}
                          maxLength={240}
                          placeholder={t("core.notesPlaceholder")}
                          className="h-9"
                        />
                      </label>
                    </>
                  ) : null}
                </div>
              ) : null}
              {!isService && (
                <label className="mt-1 flex items-center justify-between gap-3">
                  <span className="text-[12px] font-medium">{t("prod.reorderLevel")}</span>
                  <NumericInput
                    value={reorder}
                    min={0}
                    emptyFallback={0}
                    onValueChange={(next) => setReorder(next ?? 0)}
                    className="h-9 w-24 tabular"
                  />
                </label>
              )}
            </div>
          )}
        </div>

        {/* A menu item is sold at one price and bought at many: the recipe
            panel prices the plate from today's raw materials, live. */}
        {editing && productId ? (
          <div className="border-t px-4 py-3">
            <RecipeCard productId={productId} />
          </div>
        ) : null}

        <div className="sticky bottom-0 flex items-center gap-2 border-t bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("prod.ladderSummary", { count: rungs.length })}
            </p>
            <p className="truncate text-[11px] text-muted-foreground">
              {baseCostMicros > 0
                ? t("prod.costPerBase", { unit: baseUnit }) + `: UGX ${(baseCostMicros / COST_SCALE).toFixed(4)}`
                : t("prod.priceNeeded")}
            </p>
          </div>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="hidden sm:inline-flex">
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={busy || loading || name.trim().length < 2 || !ladderValid || !servingValid || bulkPieces < 1}
            className="gap-1.5"
          >
            <Package className="size-4" />
            {t("common.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
