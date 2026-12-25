"use client";

/**
 * The Shelf Map — every bin at this branch, what is in it, and when it runs down.
 *
 * Three jobs on one screen, because they are one thought:
 *
 *   1. **Place it.** Create a bin (`A3-M2`, zone "Cold Drinks"), then put many
 *      products in it in one action — a bay is forty lines, not forty taps.
 *   2. **Count it.** "Four on the shelf, refill at six." The total stock at the
 *      branch does not move: those units were always here, this says where.
 *   3. **Say it.** A talker for the shelf edge, printed from the same row the
 *      till sells from.
 *
 * The restock strip at the top is the alert from `restockAdvice`, said once per
 * bin: a shopkeeper walks to A3-M2 with one tray, not on four errands.
 *
 * Every rule enforced here is also enforced in `lib/db/shelves.ts` — the screen
 * may not be the only thing standing between a shop and a wrong badge.
 */
import * as React from "react";
import {
  Archive,
  Check,
  MapPin,
  PackageSearch,
  PencilLine,
  Plus,
  Printer,
  Search,
  Tag,
  TriangleAlert,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { platformErrorText } from "@/lib/platform/messages";
import {
  ShelfError,
  archiveShelfLocation,
  assignProducts,
  saveShelfLocation,
  setShelfPlan,
  unassignProducts,
} from "@/lib/db/shelves";
import { binCodeFrom, isValidBinCode, normaliseBinCode, restockGroups } from "@/lib/inventory/shelf";
import { useShelfData, type ShelfBin, type ShelfProductRow } from "./use-shelf-data";
import { ShelfTalkerSheet, type TalkerProduct } from "./shelf-talker-sheet";

type EditorState =
  | { mode: "closed" }
  | { mode: "new" }
  | { mode: "edit"; bin: ShelfBin };

export function ShelfMapSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const { business, branch, staff, role, requirePermission } = useSession();
  const data = useShelfData(business?.id, branch?.id);

  const [query, setQuery] = React.useState("");
  const [zone, setZone] = React.useState<string | null>(null);
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [editor, setEditor] = React.useState<EditorState>({ mode: "closed" });
  const [assignTo, setAssignTo] = React.useState<ShelfBin | null>(null);
  const [talkers, setTalkers] = React.useState<{ bin: ShelfBin; rows: ShelfProductRow[] } | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open) {
      setQuery("");
      setZone(null);
      setExpanded(null);
      setEditor({ mode: "closed" });
      setAssignTo(null);
      setTalkers(null);
    }
  }, [open]);

  const ctx =
    business && branch && staff
      ? {
          business_id: business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role: role ?? staff.role,
        }
      : null;

  const zones = React.useMemo(
    () => [...new Set((data?.bins ?? []).map((bin) => bin.location.zone))].sort(),
    [data?.bins],
  );

  const bins = React.useMemo(() => {
    const all = data?.bins ?? [];
    const q = query.trim().toLowerCase();
    return all.filter((bin) => {
      const matchesZone = !zone || bin.location.zone === zone;
      if (!matchesZone) return false;
      if (!q) return true;
      const haystack = [
        bin.location.bin_code,
        bin.location.zone,
        bin.location.aisle,
        bin.location.rack_level ?? "",
        bin.location.label ?? "",
        ...bin.rows.map((row) => row.product.name),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [data?.bins, query, zone]);

  const groups = React.useMemo(
    () => restockGroups((data?.placed ?? []).map((row) => row.product), data?.bins.map((bin) => bin.location) ?? []),
    [data?.placed, data?.bins],
  );

  async function run(action: () => Promise<unknown>, success: string, done?: () => void) {
    if (!requirePermission("stock.adjust")) return;
    setBusy(true);
    try {
      await action();
      toast.success(success);
      done?.();
    } catch (error) {
      toast.error(
        error instanceof ShelfError
          ? error.message
          : platformErrorText(error, t) || t("common.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MapPin className="size-4" />
              {t("shelf.title")}
            </DialogTitle>
            <DialogDescription>{t("shelf.hint")}</DialogDescription>
          </DialogHeader>

          {!data ? (
            <div className="space-y-2">
              <Skeleton className="h-16 rounded-lg" />
              <Skeleton className="h-40 rounded-lg" />
            </div>
          ) : (
            <div className="max-h-[64vh] space-y-2.5 overflow-auto pr-0.5">
              {/* restock alert: one line per bin, placement not a stock move */}
              {groups.length > 0 ? (
                <section className="rounded-lg border border-warning/40 bg-warning/10 p-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-warning">
                    <TriangleAlert className="size-3.5" />
                    {t("shelf.restockTitle")}
                  </div>
                  <ul className="mt-1.5 space-y-1">
                    {groups.map((group) => (
                      <li key={group.location_id} className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 text-[11.5px] font-semibold">
                          {t("shelf.restockLine", { bin: group.bin_code })}
                        </span>
                        <span className="shrink-0 text-[10px] font-semibold text-muted-foreground tabular">
                          {group.products.length}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setExpanded(group.location_id);
                            setZone(null);
                            setQuery("");
                          }}
                          className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase text-foreground hover:bg-warning/20"
                        >
                          {t("shelf.count")}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1.5 text-[10px] leading-snug text-muted-foreground">
                    {t("shelf.restockHint")}
                  </p>
                </section>
              ) : null}

              {/* search + zones + new bin */}
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="relative min-w-[180px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("shelf.search")}
                    className="h-9 pl-8 text-[12px]"
                  />
                </div>
                <Button
                  size="sm"
                  className="gap-1"
                  onClick={() => requirePermission("stock.adjust") && setEditor({ mode: "new" })}
                >
                  <Plus className="size-3.5" />
                  {t("shelf.new")}
                </Button>
              </div>

              {zones.length > 1 ? (
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setZone(null)}
                    aria-pressed={zone === null}
                    className={cn(
                      "h-7 rounded-md border px-2 text-[10.5px] font-bold",
                      zone === null ? "border-foreground bg-foreground text-background" : "text-muted-foreground",
                    )}
                  >
                    {t("pos.all")}
                  </button>
                  {zones.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => setZone(name)}
                      aria-pressed={zone === name}
                      className={cn(
                        "h-7 rounded-md border px-2 text-[10.5px] font-bold",
                        zone === name ? "border-foreground bg-foreground text-background" : "text-muted-foreground",
                      )}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              ) : null}

              {bins.length === 0 ? (
                <EmptyState
                  icon={MapPin}
                  title={t("shelf.none")}
                  description={t("shelf.noneHint")}
                  action={
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => requirePermission("stock.adjust") && setEditor({ mode: "new" })}
                    >
                      {t("shelf.new")}
                    </Button>
                  }
                />
              ) : (
                <ul className="space-y-1.5">
                  {bins.map((bin) => {
                    const isOpen = expanded === bin.location.id;
                    return (
                      <li key={bin.location.id} className="rounded-lg border bg-card">
                        <div className="flex items-center gap-2 p-2">
                          <button
                            type="button"
                            onClick={() => setExpanded(isOpen ? null : bin.location.id)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            <span className="rounded bg-foreground px-1.5 py-1 font-mono text-[10.5px] font-bold text-background">
                              {bin.location.bin_code}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-[12px] font-semibold">
                                {bin.location.zone}
                                {bin.location.label ? ` · ${bin.location.label}` : ""}
                              </span>
                              <span className="block truncate text-[10px] text-muted-foreground">
                                {t("shelf.aisle")} {bin.location.aisle}
                                {bin.location.rack_level ? ` · ${bin.location.rack_level}` : ""} ·{" "}
                                {t("shelf.productCount", { count: bin.rows.length })}
                              </span>
                            </span>
                          </button>
                          {bin.low > 0 ? (
                            <Badge variant="warning" size="sm">
                              {t("shelf.low", { count: bin.low })}
                            </Badge>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => setTalkers({ bin, rows: bin.rows })}
                            disabled={bin.rows.length === 0}
                            aria-label={t("shelf.talker")}
                            title={t("shelf.talker")}
                            className="flex size-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground hover:text-foreground disabled:opacity-40"
                          >
                            <Printer className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              requirePermission("stock.adjust") && setEditor({ mode: "edit", bin })
                            }
                            aria-label={t("shelf.edit")}
                            title={t("shelf.edit")}
                            className="flex size-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground hover:text-foreground"
                          >
                            <PencilLine className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              ctx &&
                              run(
                                () => archiveShelfLocation({ ctx, id: bin.location.id }),
                                t("shelf.archivedToast", { bin: bin.location.bin_code }),
                              )
                            }
                            disabled={busy}
                            aria-label={t("shelf.archive")}
                            title={t("shelf.archive")}
                            className="flex size-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground hover:border-destructive/40 hover:text-destructive"
                          >
                            <Archive className="size-3.5" />
                          </button>
                        </div>

                        {isOpen ? (
                          <div className="border-t p-2">
                            {bin.rows.length === 0 ? (
                              <p className="px-1 py-2 text-[11px] text-muted-foreground">
                                {t("shelf.noProducts")}
                              </p>
                            ) : (
                              <ul className="space-y-1">
                                {bin.rows.map((row) => (
                                  <ShelfRowEditor
                                    key={row.product.id}
                                    row={row}
                                    disabled={busy}
                                    onSave={(onShelf, min) =>
                                      ctx
                                        ? run(
                                            () =>
                                              setShelfPlan({
                                                ctx,
                                                product: row.product,
                                                onShelf,
                                                shelfMinQty: min,
                                              }),
                                            t("shelf.saved"),
                                          )
                                        : undefined
                                    }
                                    onTalker={() => setTalkers({ bin, rows: [row] })}
                                    onRemove={() =>
                                      ctx
                                        ? run(
                                            () =>
                                              unassignProducts({
                                                ctx,
                                                productIds: [row.product.id],
                                              }),
                                            t("shelf.removed"),
                                          )
                                        : undefined
                                    }
                                  />
                                ))}
                              </ul>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              className="mt-1.5 w-full gap-1"
                              onClick={() => requirePermission("stock.adjust") && setAssignTo(bin)}
                            >
                              <PackageSearch className="size-3.5" />
                              {t("shelf.addProducts")}
                            </Button>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}

              <p className="rounded-lg bg-muted px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
                {t("shelf.planHint")}
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* create / rename a bin ------------------------------------------- */}
      <BinEditor
        state={editor}
        onClose={() => setEditor({ mode: "closed" })}
        busy={busy}
        onSubmit={(draft) =>
          ctx
            ? run(
                () =>
                  saveShelfLocation({
                    ctx,
                    id: editor.mode === "edit" ? editor.bin.location.id : null,
                    draft,
                  }),
                t("shelf.savedBin"),
                () => setEditor({ mode: "closed" }),
              )
            : undefined
        }
      />

      {/* bulk placement --------------------------------------------------- */}
      <AssignProductsDialog
        bin={assignTo}
        candidates={data?.all ?? []}
        excludeIds={assignTo?.rows.map((row) => row.product.id) ?? []}
        busy={busy}
        onClose={() => setAssignTo(null)}
        onSubmit={(productIds) =>
          ctx && assignTo
            ? run(
                () => assignProducts({ ctx, locationId: assignTo.location.id, productIds }),
                t("shelf.assigned", { count: productIds.length, bin: assignTo.location.bin_code }),
                () => setAssignTo(null),
              )
            : undefined
        }
      />

      {/* printable labels -------------------------------------------------- */}
      <ShelfTalkerSheet
        open={talkers !== null}
        onOpenChange={(next) => {
          if (!next) setTalkers(null);
        }}
        location={talkers?.bin.location ?? null}
        products={(talkers?.rows ?? []).map(toTalkerProduct)}
      />
    </>
  );
}

function toTalkerProduct(row: ShelfProductRow): TalkerProduct {
  return {
    id: row.product.id,
    name: row.product.name,
    barcode: row.product.barcode,
    sell_price: row.product.sell_price,
    unit: row.product.unit,
  };
}

/* -------------------------------------------------------------------------- */
/* One product on a shelf                                                      */
/* -------------------------------------------------------------------------- */

function ShelfRowEditor({
  row,
  disabled,
  onSave,
  onTalker,
  onRemove,
}: {
  row: ShelfProductRow;
  disabled: boolean;
  onSave: (onShelf: number | null, min: number | null) => void | Promise<void>;
  onTalker: () => void;
  onRemove: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [onShelf, setOnShelf] = React.useState(row.tracked ? String(row.onShelf) : "");
  const [min, setMin] = React.useState(row.min === null ? "" : String(row.min));

  React.useEffect(() => {
    setOnShelf(row.tracked ? String(row.onShelf) : "");
    setMin(row.min === null ? "" : String(row.min));
  }, [row.tracked, row.onShelf, row.min]);

  const dirty =
    (onShelf === "" ? null : Number(onShelf)) !== (row.tracked ? row.onShelf : null) ||
    (min === "" ? null : Number(min)) !== row.min;

  return (
    <li className="rounded-md border bg-muted/30 p-1.5">
      <div className="flex items-center gap-1.5">
        <span className="text-sm" aria-hidden>
          {row.product.emoji ?? "📦"}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold">{row.product.name}</span>
        <span className="shrink-0 text-[10px] text-muted-foreground tabular">
          {t("shelf.total", { count: row.total })}
        </span>
        <button
          type="button"
          onClick={onTalker}
          aria-label={t("shelf.talker")}
          title={t("shelf.talker")}
          className="flex size-6 shrink-0 items-center justify-center rounded border text-muted-foreground hover:text-foreground"
        >
          <Tag className="size-3" />
        </button>
        <button
          type="button"
          onClick={() => void onRemove()}
          disabled={disabled}
          aria-label={t("shelf.remove")}
          title={t("shelf.remove")}
          className="flex size-6 shrink-0 items-center justify-center rounded border text-muted-foreground hover:text-destructive"
        >
          <X className="size-3" />
        </button>
      </div>
      <div className="mt-1 flex items-end gap-1.5">
        <label className="flex-1">
          <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("shelf.onShelf")}
          </span>
          <Input
            value={onShelf}
            onChange={(event) => setOnShelf(event.target.value.replace(/[^0-9]/g, ""))}
            inputMode="numeric"
            placeholder="—"
            className="h-7 text-[11px] tabular"
          />
        </label>
        <label className="flex-1">
          <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("shelf.min")}
          </span>
          <Input
            value={min}
            onChange={(event) => setMin(event.target.value.replace(/[^0-9]/g, ""))}
            inputMode="numeric"
            placeholder="—"
            className="h-7 text-[11px] tabular"
          />
        </label>
        <div className="w-16 shrink-0 pb-1 text-right">
          <span className="block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("shelf.inStore")}
          </span>
          <span className="text-[11px] font-bold tabular">{row.inStore}</span>
        </div>
        <Button
          size="sm"
          variant={dirty ? "default" : "outline"}
          disabled={!dirty || disabled}
          onClick={() => void onSave(onShelf === "" ? null : Number(onShelf), min === "" ? null : Number(min))}
          className="h-7 shrink-0 gap-1 px-2 text-[10.5px]"
        >
          <Check className="size-3" />
          {t("common.save")}
        </Button>
      </div>
      {row.advice.needed ? (
        <p className="mt-1 flex items-center gap-1 text-[10px] font-semibold text-warning">
          <TriangleAlert className="size-3" />
          {t("shelf.rowLow", { min: row.min ?? 0, onShelf: row.onShelf })}
        </p>
      ) : null}
    </li>
  );
}

/* -------------------------------------------------------------------------- */
/* Create / rename a bin                                                       */
/* -------------------------------------------------------------------------- */

type BinDraft = { zone: string; aisle: string; rack_level: string; bin_code: string; label: string };

function BinEditor({
  state,
  onClose,
  busy,
  onSubmit,
}: {
  state: EditorState;
  onClose: () => void;
  busy: boolean;
  onSubmit: (draft: BinDraft) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = React.useState<BinDraft>({
    zone: "",
    aisle: "",
    rack_level: "",
    bin_code: "",
    label: "",
  });
  const [touchedCode, setTouchedCode] = React.useState(false);

  React.useEffect(() => {
    if (state.mode === "closed") return;
    if (state.mode === "edit") {
      const { location } = state.bin;
      setDraft({
        zone: location.zone,
        aisle: location.aisle,
        rack_level: location.rack_level ?? "",
        bin_code: location.bin_code,
        label: location.label ?? "",
      });
      setTouchedCode(true);
      return;
    }
    setDraft({ zone: "", aisle: "", rack_level: "", bin_code: "", label: "" });
    setTouchedCode(false);
  }, [state]);

  // The code follows the aisle and level until the owner types their own.
  const suggested = binCodeFrom(draft.aisle, draft.rack_level);
  const code = touchedCode ? normaliseBinCode(draft.bin_code) : suggested;
  const valid = draft.zone.trim().length > 0 && draft.aisle.trim().length > 0 && isValidBinCode(code);

  return (
    <Dialog open={state.mode !== "closed"} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{state.mode === "edit" ? t("shelf.edit") : t("shelf.new")}</DialogTitle>
          <DialogDescription>{t("shelf.binHint")}</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-2">
          <label className="col-span-2">
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("shelf.zone")}
            </span>
            <Input
              value={draft.zone}
              onChange={(event) => setDraft({ ...draft, zone: event.target.value })}
              placeholder={t("shelf.zonePlaceholder")}
              maxLength={40}
            />
          </label>
          <label>
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("shelf.aisleName")}
            </span>
            <Input
              value={draft.aisle}
              onChange={(event) => setDraft({ ...draft, aisle: event.target.value })}
              placeholder="3"
              maxLength={20}
            />
          </label>
          <label>
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("shelf.rack")}
            </span>
            <Input
              value={draft.rack_level}
              onChange={(event) => setDraft({ ...draft, rack_level: event.target.value })}
              placeholder="M2"
              maxLength={20}
            />
          </label>
          <label className="col-span-2">
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("shelf.bin")}
            </span>
            <Input
              value={touchedCode ? draft.bin_code : suggested}
              onChange={(event) => {
                setTouchedCode(true);
                setDraft({ ...draft, bin_code: event.target.value });
              }}
              placeholder={t("shelf.binPlaceholder")}
              maxLength={12}
              className="font-mono uppercase"
            />
          </label>
          <label className="col-span-2">
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("shelf.label")}
            </span>
            <Input
              value={draft.label}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
              placeholder={t("shelf.labelPlaceholder")}
              maxLength={60}
            />
          </label>
        </div>

        <Button
          disabled={!valid || busy}
          onClick={() => void onSubmit({ ...draft, bin_code: code })}
          className="w-full"
        >
          {t("shelf.saveBin")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Bulk placement                                                              */
/* -------------------------------------------------------------------------- */

function AssignProductsDialog({
  bin,
  candidates,
  excludeIds,
  busy,
  onClose,
  onSubmit,
}: {
  bin: ShelfBin | null;
  candidates: ShelfProductRow["product"][];
  /** Products already in this bin — shown as placed, never re-assigned. */
  excludeIds: string[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (productIds: string[]) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [query, setQuery] = React.useState("");
  const [picked, setPicked] = React.useState<Set<string>>(new Set());

  React.useEffect(() => {
    if (bin) {
      setQuery("");
      setPicked(new Set());
    }
  }, [bin]);

  const rows = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const free = candidates.filter((product) => !excludeIds.includes(product.id));
    if (!q) return free;
    return free.filter(
      (product) =>
        product.name.toLowerCase().includes(q) ||
        product.sku.toLowerCase().includes(q) ||
        (product.barcode ?? "").includes(q),
    );
  }, [candidates, excludeIds, query]);

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };

  return (
    <Dialog open={bin !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("shelf.addProducts")}
            {bin ? ` · ${bin.location.bin_code}` : ""}
          </DialogTitle>
          <DialogDescription>{t("shelf.addProductsHint")}</DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`${t("common.search")} ${t("stock.products").toLowerCase()}`}
            className="h-9 pl-8 text-[12px]"
          />
        </div>

        <ul className="max-h-[46vh] space-y-1 overflow-auto">
          {rows.length === 0 ? (
            <li className="py-6 text-center text-[11.5px] text-muted-foreground">
              {t("shelf.noUnplaced")}
            </li>
          ) : (
            rows.map((product) => {
              const on = picked.has(product.id);
              return (
                <li key={product.id}>
                  <button
                    type="button"
                    onClick={() => toggle(product.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md border p-1.5 text-left",
                      on ? "border-foreground bg-muted" : "hover:border-foreground/25",
                    )}
                  >
                    <span className="text-sm" aria-hidden>
                      {product.emoji ?? "📦"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11.5px] font-semibold">{product.name}</span>
                      <span className="block font-mono text-[9px] uppercase text-muted-foreground">
                        {product.sku} · {ugxPlain(product.sell_price)}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded border",
                        on ? "border-foreground bg-foreground text-background" : "border-border",
                      )}
                    >
                      {on ? <Check className="size-3" /> : null}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <Button
          className="w-full"
          disabled={picked.size === 0 || busy}
          onClick={() => void onSubmit([...picked])}
        >
          {t("shelf.assign", { count: picked.size })}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
