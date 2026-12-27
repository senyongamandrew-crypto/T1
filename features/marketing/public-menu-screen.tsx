"use client";

/**
 * `/m?b=<slug>&s=<station>` — the page a customer's phone opens.
 *
 * No session, no app chrome, no navigation: one shop's menu, one offer, and now
 * **one order**. Everything it needs is a single published row
 * (`public_menus.payload`), which is why it opens on a 3G phone in the time it
 * takes to draw it — there is no query per item and no dependency on the
 * visitor's IndexedDB having anything in it except the snapshot the shop
 * published.
 *
 * The flow is four states and not a wizard:
 *
 *   1. **welcome** — the offer, and a way past it;
 *   2. **claimed** — the code, big;
 *   3. **menu** — sticky categories, instant search, prices, what is sold out,
 *      the food sheet behind a sauce, and a basket that is one tap away;
 *   4. **tracker** — the four words the customer cares about, live.
 *
 * The order itself is sent as **choices, never prices** (`placeGuestOrder`):
 * the shop's own catalogue re-prices every line, so a doctored page cannot sell
 * a steak for one shilling. A returning visitor is recognised by the code
 * already in this browser's storage, and by the order already in it.
 */

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Check,
  CheckCircle2,
  ChefHat,
  Gift,
  Loader2,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  Utensils,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { recordScan } from "@/lib/db/marketing";
import { GuestOrderError, guestOrderTracker, placeGuestOrder, type GuestOrderTracker } from "@/lib/db/orders";
import { formatRewardCode } from "@/lib/marketing/rewards";
import { ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  choiceExtra,
  choiceGroupsOf,
  describeSelection,
  emptySelection,
  groupRule,
  optionAvailable,
  selectionKey,
  selectionProblem,
  toggleChoice,
  type ChoiceSelection,
} from "@/lib/menu/kitchen";
import {
  GUEST_STEPS,
  cleanTableCode,
  guestOrderCount,
  guestOrderProblem,
  guestOrderTotal,
  guestStep,
  guestStepIndex,
  type GuestPick,
} from "@/lib/orders/guest";
import type { ChoiceGroup, PublicMenuItem, PublicMenuPayload } from "@/types/domain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { ClaimCard, ClaimedCard, type ClaimedReward } from "./claim-card";

type Stage = "welcome" | "claimed" | "menu" | "tracker";

/** One line in the guest's basket: the dish, the food, and the money. */
type OrderLine = {
  key: string;
  item: PublicMenuItem;
  groups: ChoiceGroup[];
  selection: ChoiceSelection;
  unitPrice: number;
  modifiers: string[];
  quantity: number;
};

const orderKey = (slug: string) => `hax.order.${slug}`;

/** The four guest words, named once so the tracker never builds a key by hand. */
const STEP_LABEL: Record<(typeof GUEST_STEPS)[number], "pub.order.stepReceived" | "pub.order.stepPreparing" | "pub.order.stepReady" | "pub.order.stepServed"> = {
  RECEIVED: "pub.order.stepReceived",
  PREPARING: "pub.order.stepPreparing",
  READY: "pub.order.stepReady",
  SERVED: "pub.order.stepServed",
};

export function PublicMenuScreen() {
  const { t } = useI18n();
  const params = useSearchParams();
  const slug = params.get("b") ?? "";
  const stationCode = params.get("s");

  const [stage, setStage] = React.useState<Stage>("welcome");
  const [reward, setReward] = React.useState<ClaimedReward | null>(null);
  const [query, setQuery] = React.useState("");
  const [activeCategory, setActiveCategory] = React.useState<string>("");
  const [lines, setLines] = React.useState<OrderLine[]>([]);
  const [sheetItem, setSheetItem] = React.useState<PublicMenuItem | null>(null);
  const [cartOpen, setCartOpen] = React.useState(false);
  const [orderId, setOrderId] = React.useState<string | null>(null);

  const row = useLiveQuery(async () => {
    if (!slug) return null;
    const found = await getDb().public_menus.where("slug").equals(slug).first();
    return found ?? null;
  }, [slug]);

  const business = useLiveQuery(async () => {
    if (!row?.business_id) return null;
    return (await getDb().businesses.get(row.business_id)) ?? null;
  }, [row?.business_id]);

  const payload: PublicMenuPayload | null = row?.payload ?? null;
  const station = payload?.stations.find((item) => item.code === stationCode) ?? null;

  // One scan, one increment, per mount.
  const counted = React.useRef(false);
  React.useEffect(() => {
    if (counted.current || !payload) return;
    counted.current = true;
    void recordScan(payload.business_id, stationCode);
  }, [payload, stationCode]);

  // A code this browser already holds decides the opening screen.
  React.useEffect(() => {
    if (!slug) return;
    const stored = window.localStorage.getItem(`hax.menu.${slug}`);
    if (!stored) return;
    const code = stored.replace(/[^A-Z0-9]/g, "");
    void getDb()
      .reward_redemptions.toArray()
      .then((rows) => {
        const found = rows.find((item) => item.code === code);
        if (!found || found.status !== "ACTIVE") return;
        setReward({
          code: found.code,
          expires_at: found.expires_at,
          label: found.reward_label,
          name: found.customer_name,
        });
        setStage("menu");
      });
  }, [slug]);

  // …and an order already placed is still on its way, even after a reload.
  React.useEffect(() => {
    if (!slug) return;
    const stored = window.localStorage.getItem(orderKey(slug));
    if (stored) setOrderId(stored);
  }, [slug]);

  const cartCount = guestOrderCount(lines);
  const cartTotal = guestOrderTotal(lines.map((line) => ({ unit_price: line.unitPrice, quantity: line.quantity })));

  function addLine(item: PublicMenuItem, groups: ChoiceGroup[], selection: ChoiceSelection) {
    const extras = choiceExtra(groups, selection);
    const modifiers = describeSelection(groups, selection, ugxPlain);
    const choices = selectionKey(groups, selection);
    const key = `${item.id}::${choices}`;
    setLines((prev) => {
      const found = prev.find((line) => line.key === key);
      if (found) {
        return prev.map((line) =>
          line.key === key ? { ...line, quantity: Math.min(20, line.quantity + 1) } : line,
        );
      }
      return [
        ...prev,
        {
          key,
          item,
          groups,
          selection,
          unitPrice: item.price + extras,
          modifiers,
          quantity: 1,
        },
      ];
    });
    setSheetItem(null);
  }

  function step(key: string, delta: number) {
    setLines((prev) =>
      prev
        .map((line) =>
          line.key === key ? { ...line, quantity: Math.min(20, line.quantity + delta) } : line,
        )
        .filter((line) => line.quantity > 0),
    );
  }

  if (!slug || row === null) {
    return (
      <PublicShell>
        <div className="mx-auto mt-10 max-w-sm px-4 text-center">
          <span className="mx-auto flex size-12 items-center justify-center rounded-xl bg-muted">
            <Utensils className="size-5 text-muted-foreground" aria-hidden />
          </span>
          <h1 className="mt-3 font-display text-lg font-bold">{t("pub.notFound")}</h1>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">{t("pub.notFoundBody")}</p>
        </div>
      </PublicShell>
    );
  }

  if (row === undefined || !payload) {
    return (
      <PublicShell>
        <div className="flex min-h-[60dvh] items-center justify-center">
          <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
        </div>
      </PublicShell>
    );
  }

  if (stage === "welcome") {
    return (
      <PublicShell>
        <ClaimCard
          ctx={{ business_id: payload.business_id, branch_id: null }}
          businessName={payload.business_name}
          rewardLabel={payload.reward_label ?? t("pub.claim.defaultReward")}
          expiryDays={payload.reward_expiry_days}
          stationName={station?.name ?? null}
          onClaimed={(next) => {
            window.localStorage.setItem(`hax.menu.${slug}`, next.code);
            setReward(next);
            setStage("claimed");
          }}
          onSkip={() => setStage("menu")}
        />
      </PublicShell>
    );
  }

  if (stage === "claimed" && reward) {
    return (
      <PublicShell>
        <ClaimedCard reward={reward} businessName={payload.business_name} onViewMenu={() => setStage("menu")} />
      </PublicShell>
    );
  }

  if (stage === "tracker" && orderId) {
    return (
      <PublicShell>
        <OrderTracker
          orderId={orderId}
          onDone={(next) => {
            if (next) setOrderId(null);
            else setStage("menu");
          }}
        />
      </PublicShell>
    );
  }

  return (
    <PublicShell>
      <MenuView
        payload={payload}
        reward={reward}
        stationName={station?.name ?? null}
        query={query}
        setQuery={setQuery}
        activeCategory={activeCategory}
        setActiveCategory={setActiveCategory}
        claimOpen={Boolean(business && payload.reward_label)}
        onClaim={() => setStage("welcome")}
        cartCount={cartCount}
        cartTotal={cartTotal}
        onViewOrder={() => setCartOpen(true)}
        onPick={(item) => {
          const groups = choiceGroupsOf(item);
          if (groups.length === 0) {
            addLine(item, [], {});
            return;
          }
          setSheetItem(item);
        }}
      />

      {sheetItem ? (
        <ChoiceSheet
          item={sheetItem}
          open
          onOpenChange={(next) => {
            if (!next) setSheetItem(null);
          }}
          onAdd={(selection) => addLine(sheetItem, choiceGroupsOf(sheetItem), selection)}
        />
      ) : null}

      <CartSheet
        open={cartOpen}
        onOpenChange={setCartOpen}
        lines={lines}
        total={cartTotal}
        count={cartCount}
        payload={payload}
        stationName={station?.name ?? stationCode ?? null}
        onStep={step}
        onPlaced={(placed) => {
          setCartOpen(false);
          setLines([]);
          window.localStorage.setItem(orderKey(slug), placed.order_id);
          setOrderId(placed.order_id);
          setStage("tracker");
        }}
      />
    </PublicShell>
  );
}

/** The page's own frame: a light sheet, no app nav, safe-area padding. */
function PublicShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-background">
      <div className="mx-auto min-h-dvh max-w-lg border-x bg-card pb-28">{children}</div>
    </div>
  );
}

function MenuView({
  payload,
  reward,
  stationName,
  query,
  setQuery,
  activeCategory,
  setActiveCategory,
  claimOpen,
  onClaim,
  cartCount,
  cartTotal,
  onViewOrder,
  onPick,
}: {
  payload: PublicMenuPayload;
  reward: ClaimedReward | null;
  stationName: string | null;
  query: string;
  setQuery: (value: string) => void;
  activeCategory: string;
  setActiveCategory: (value: string) => void;
  claimOpen: boolean;
  onClaim: () => void;
  cartCount: number;
  cartTotal: number;
  onViewOrder: () => void;
  onPick: (item: PublicMenuItem) => void;
}) {
  const { t } = useI18n();

  const categories = React.useMemo(() => {
    const seen = new Map<string, { name: string; emoji: string | null }>();
    payload.items.forEach((item) => {
      const key = item.category_id ?? "menu";
      if (!seen.has(key)) seen.set(key, { name: item.category_name, emoji: item.emoji });
    });
    return [...seen].map(([id, row]) => ({ id, name: row.name, emoji: row.emoji }));
  }, [payload.items]);

  const needle = query.trim().toLowerCase();
  const items = React.useMemo(
    () =>
      payload.items.filter((item) => {
        if (!needle) return true;
        return (
          item.name.toLowerCase().includes(needle) ||
          (item.description ?? "").toLowerCase().includes(needle) ||
          item.category_name.toLowerCase().includes(needle)
        );
      }),
    [payload.items, needle],
  );

  const groups = React.useMemo(() => {
    const map = new Map<string, PublicMenuItem[]>();
    items.forEach((item) => {
      const key = item.category_id ?? "menu";
      map.set(key, [...(map.get(key) ?? []), item]);
    });
    return [...map].map(([id, list]) => ({
      id,
      name: list[0]?.category_name ?? t("pub.menu.all"),
      items: list,
    }));
  }, [items, t]);

  return (
    <div>
      <header className="border-b bg-brand px-4 pb-4 pt-5 text-brand-foreground">
        <div className="flex items-center gap-2.5">
          {payload.logo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={payload.logo_url} alt="" className="size-10 rounded-lg object-cover" />
          ) : (
            <span className="flex size-10 items-center justify-center rounded-lg bg-white/15 font-display text-base font-bold">
              {payload.business_name.trim().charAt(0).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <h1 className="truncate font-display text-lg font-bold leading-tight">{payload.business_name}</h1>
            <p className="truncate text-[11.5px] text-white/85">
              {stationName ? t("pub.menu.at", { station: stationName }) : payload.district ?? t("pub.menu.tagline")}
            </p>
          </div>
        </div>

        {reward ? (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg bg-white/15 px-3 py-2">
            <div className="min-w-0">
              <div className="text-[9.5px] font-bold uppercase tracking-[0.12em] text-white/80">{t("pub.menu.yourReward")}</div>
              <div className="font-display text-base font-bold tracking-[0.1em]">{formatRewardCode(reward.code)}</div>
            </div>
            <span className="text-right text-[10.5px] leading-tight text-white/85">{t("pub.menu.showAtCounter")}</span>
          </div>
        ) : (
          claimOpen && (
            <button
              type="button"
              onClick={onClaim}
              className="mt-3 flex w-full items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-left text-brand"
            >
              <span className="flex items-center gap-1.5 text-[12px] font-bold">
                <Gift className="size-4" aria-hidden />
                {t("pub.menu.claimBanner", { reward: payload.reward_label ?? "" })}
              </span>
              <span className="text-[10.5px] font-semibold">{t("pub.menu.claimCta")}</span>
            </button>
          )
        )}
      </header>

      <div className="sticky top-0 z-10 border-b bg-card px-4 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("pub.menu.search")}
            className="pl-8"
            aria-label={t("pub.menu.search")}
          />
        </div>
        {categories.length > 1 && (
          <div className="mt-2 flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {categories.map((category) => {
              const active = activeCategory === category.id;
              return (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => {
                    setActiveCategory(category.id);
                    document.getElementById(`cat-${category.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                  aria-pressed={active}
                  className={cn(
                    "flex h-9 shrink-0 items-center gap-1.5 rounded-lg border pl-1 pr-2.5 text-[11.5px] font-semibold transition-colors",
                    active
                      ? "border-brand bg-brand text-brand-foreground shadow-sm"
                      : "border-border bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "flex size-6 items-center justify-center rounded-md text-[13px]",
                      active ? "bg-white/20" : "bg-muted",
                    )}
                  >
                    {category.emoji ?? "🍴"}
                  </span>
                  {category.name}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <div className="px-4 py-14 text-center">
          <p className="text-[13px] font-semibold">{t("pub.menu.empty")}</p>
          <p className="mt-1 text-[11.5px] text-muted-foreground">{t("pub.menu.emptyBody")}</p>
        </div>
      ) : (
        <div className="px-4">
          {groups.map((group) => (
            <section key={group.id} id={`cat-${group.id}`} className="scroll-mt-28 pt-4">
              <h2 className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
                {group.items[0]?.emoji ? <span aria-hidden>{group.items[0].emoji}</span> : null}
                {group.name}
                <span className="rounded bg-muted px-1 text-[9px] font-bold tabular">{group.items.length}</span>
              </h2>
              <div className="mt-2 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                {group.items.map((item) => (
                  <DishCard key={item.id} item={item} onPick={onPick} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      <footer className="mt-6 border-t px-4 py-4 text-center text-[10.5px] text-muted-foreground">
        {t("pub.menu.poweredBy")}
      </footer>

      {/* The basket: always there, never in the way. */}
      {cartCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 mx-auto max-w-lg border-t bg-card px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
          <button
            type="button"
            onClick={onViewOrder}
            className="flex w-full items-center gap-3 rounded-lg bg-brand px-3 py-2.5 text-brand-foreground"
          >
            <span className="flex size-7 items-center justify-center rounded-md bg-white/20 text-[12px] font-bold tabular">
              {cartCount}
            </span>
            <span className="min-w-0 flex-1 truncate text-left text-[12.5px] font-semibold">
              {t("pub.order.viewOrder", { count: cartCount })}
            </span>
            <span className="shrink-0 text-[13px] font-bold tabular">{ugxPlain(cartTotal)}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * One dish on the guest's menu.
 *
 * Photo first, because that is how people order on a phone: the picture, the
 * name over two lines, the price, one button. A dish that has finished keeps its
 * place and says so — hiding it would make the menu flicker under a guest's
 * thumb, and a sold-out badge is information, not an embarrassment.
 */
function DishCard({ item, onPick }: { item: PublicMenuItem; onPick: (item: PublicMenuItem) => void }) {
  const { t } = useI18n();
  const asks = choiceGroupsOf(item).length > 0;

  return (
    <article className="flex flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
        {item.photo_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.photo_url}
            alt=""
            loading="lazy"
            className={cn("size-full object-cover", !item.available && "grayscale")}
          />
        ) : (
          <span className="flex size-full items-center justify-center text-[32px] leading-none" aria-hidden>
            {item.emoji ?? "🍽️"}
          </span>
        )}
        {!item.available ? (
          <span className="absolute left-2 top-2 rounded-md bg-card/95 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-destructive shadow-sm">
            {t("pub.menu.out")}
          </span>
        ) : item.is_service ? (
          <span className="absolute left-2 top-2 rounded-md bg-card/95 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-brand shadow-sm">
            {t("pub.menu.service")}
          </span>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-1 p-2.5">
        <h3 className="line-clamp-2 min-h-[2.5em] text-[12.5px] font-semibold leading-tight">{item.name}</h3>
        {item.description ? (
          <p className="line-clamp-1 text-[10px] leading-snug text-muted-foreground">{item.description}</p>
        ) : null}
        <div className="mt-auto pt-0.5 font-display text-[15px] font-bold tabular">{ugxPlain(item.price)}</div>
        <Button
          size="sm"
          variant={item.available ? "default" : "outline"}
          disabled={!item.available}
          onClick={() => onPick(item)}
          className="mt-1.5 w-full gap-1.5"
        >
          {!item.available ? (
            t("pub.menu.out")
          ) : (
            <>
              <Plus className="size-3.5" aria-hidden />
              {asks ? t("pub.order.choose") : t("pub.order.add")}
            </>
          )}
        </Button>
      </div>
    </article>
  );
}

/* -------------------------------------------------------------------------- */
/* The food sheet                                                              */
/* -------------------------------------------------------------------------- */

function ChoiceSheet({
  item,
  open,
  onOpenChange,
  onAdd,
}: {
  item: PublicMenuItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (selection: ChoiceSelection) => void;
}) {
  const { t } = useI18n();
  const groups = React.useMemo(() => choiceGroupsOf(item), [item]);
  const [selection, setSelection] = React.useState<ChoiceSelection>(() => emptySelection(groups));
  const extra = choiceExtra(groups, selection);
  const problem = selectionProblem(groups, selection);
  const total = item.price + extra;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ChefHat className="size-4" aria-hidden />
            {item.name}
          </DialogTitle>
          <DialogDescription>
            {ugxPlain(item.price)} · {t("pub.order.choose")}
          </DialogDescription>
        </DialogHeader>

        <div className="mt-2 space-y-3">
          {groups.map((group) => {
            const rule = groupRule(group);
            const picked = selection[group.id] ?? [];
            return (
              <div key={group.id} className="rounded-lg border bg-card p-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[12.5px] font-semibold">{group.title}</span>
                  <span className="shrink-0 text-[10px] font-semibold text-muted-foreground">
                    {rule.min === 0 && rule.max === 1
                      ? t("pub.order.pickUpTo", { max: rule.max })
                      : rule.max === 1
                        ? t("pub.order.pickOne")
                        : t("pub.order.pickUpTo", { max: rule.max })}
                  </span>
                </div>
                <div className="mt-1.5 space-y-1">
                  {group.options.map((option) => {
                    const on = picked.includes(option.id);
                    const served = optionAvailable(option);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        disabled={!served}
                        onClick={() => setSelection(toggleChoice(groups, selection, group.id, option.id))}
                        aria-pressed={on}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors",
                          on ? "border-brand bg-brand/10" : "bg-background hover:border-foreground/25",
                          !served && "opacity-50",
                        )}
                      >
                        <span
                          className={cn(
                            "flex size-4 shrink-0 items-center justify-center rounded border",
                            on ? "border-brand bg-brand text-brand-foreground" : "border-muted-foreground/40",
                          )}
                        >
                          {on ? <Check className="size-3" aria-hidden /> : null}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{option.name}</span>
                        {!served ? (
                          <Badge variant="muted" size="sm">{t("pub.order.soldOutOption")}</Badge>
                        ) : option.price_ugx > 0 ? (
                          <span className="shrink-0 text-[11.5px] font-semibold tabular">
                            +{ugxPlain(option.price_ugx)}
                          </span>
                        ) : (
                          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                            {t("pub.order.included")}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <div className="sticky bottom-0 -mx-5 mt-3 border-t bg-card px-4 py-3">
          <Button
            onClick={() => onAdd(selection)}
            disabled={Boolean(problem)}
            className="w-full gap-2 rounded-lg"
          >
            <Plus className="size-4" aria-hidden />
            {t("pub.order.add")} · {ugxPlain(total)}
          </Button>
          {problem ? (
            <p className="mt-1.5 text-center text-[10.5px] text-muted-foreground">{t("pub.order.required")}</p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* The basket and the checkout                                                 */
/* -------------------------------------------------------------------------- */

function CartSheet({
  open,
  onOpenChange,
  lines,
  total,
  count,
  payload,
  stationName,
  onStep,
  onPlaced,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lines: OrderLine[];
  total: number;
  count: number;
  payload: PublicMenuPayload;
  stationName: string | null;
  onStep: (key: string, delta: number) => void;
  onPlaced: (placed: { order_id: string }) => void;
}) {
  const { t } = useI18n();
  const [table, setTable] = React.useState(stationName ?? "");
  const [name, setName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  /**
   * Shown, not assumed: the phone knows whether it is online right now, and a
   * guest who is about to press "place order" deserves to hear that the ticket
   * will sit in the queue until the counter's phone sees it.
   */
  const [offline, setOffline] = React.useState(false);

  React.useEffect(() => {
    if (open && stationName) setTable((current) => current || stationName);
  }, [open, stationName]);

  React.useEffect(() => {
    const sync = () => setOffline(!navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  async function place() {
    if (!payload.branch_id) {
      toast.error(t("pub.order.unavailable"));
      return;
    }
    const picks: GuestPick[] = lines.map((line) => ({
      product_id: line.item.id,
      quantity: line.quantity,
      choices: line.groups.map((group) => ({
        group_id: group.id,
        option_ids: line.selection[group.id] ?? [],
      })),
    }));
    const draft = {
      business_id: payload.business_id,
      branch_id: payload.branch_id!,
      table_code: cleanTableCode(table),
      guest_name: name.trim() || null,
      guest_phone: phone.trim() || null,
      note: note.trim() || null,
      picks,
    };
    const problem = guestOrderProblem(draft);
    if (problem) {
      toast.error(
        problem === "table"
          ? t("pub.order.table")
          : problem === "phone"
            ? t("pub.order.phone")
            : t("pub.order.empty"),
      );
      return;
    }
    setBusy(true);
    try {
      const placed = await placeGuestOrder(draft);
      onPlaced(placed);
    } catch (error) {
      toast.error(
        error instanceof GuestOrderError ? error.message : t("err.save"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingBag className="size-4" aria-hidden />
            {t("pub.order.title")}
          </DialogTitle>
          <DialogDescription>
            {count} · {ugxPlain(total)}
          </DialogDescription>
        </DialogHeader>

        {lines.length === 0 ? (
          <p className="py-6 text-center text-[12.5px] text-muted-foreground">{t("pub.order.empty")}</p>
        ) : (
          <ul className="mt-2 divide-y">
            {lines.map((line) => (
              <li key={line.key} className="flex items-start gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-semibold">{line.item.name}</div>
                  {line.modifiers.length > 0 ? (
                    <div className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                      {line.modifiers.join(" · ")}
                    </div>
                  ) : null}
                  <div className="mt-0.5 text-[11px] text-muted-foreground tabular">
                    {t("pub.order.each", { price: ugxPlain(line.unitPrice) })}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onStep(line.key, -1)}
                    aria-label={t("pub.order.remove")}
                    className="flex size-7 items-center justify-center rounded-md border"
                  >
                    <Minus className="size-3.5" aria-hidden />
                  </button>
                  <NumericInput
                    value={line.quantity}
                    onValueChange={(next) => onStep(line.key, (next ?? 1) - line.quantity)}
                    min={1}
                    max={20}
                    className="h-7 w-11 px-1 text-center text-[12px] tabular"
                    aria-label={t("pub.order.add")}
                  />
                  <button
                    type="button"
                    onClick={() => onStep(line.key, 1)}
                    aria-label={t("pub.order.add")}
                    className="flex size-7 items-center justify-center rounded-md border"
                  >
                    <Plus className="size-3.5" aria-hidden />
                  </button>
                </div>
                <div className="w-16 shrink-0 text-right text-[12px] font-semibold tabular">
                  {ugxPlain(line.unitPrice * line.quantity)}
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 space-y-2.5 border-t pt-3">
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("pub.order.table")}
            </span>
            <Input
              value={table}
              onChange={(event) => setTable(event.target.value)}
              maxLength={24}
              className="h-10"
              placeholder={stationName ?? "Table 4"}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("pub.order.name")}
              </span>
              <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={40} className="h-10" />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("pub.order.phone")}
              </span>
              <Input
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                inputMode="tel"
                maxLength={16}
                className="h-10 tabular"
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("pub.order.note")}
            </span>
            <Input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={160}
              placeholder={t("pub.order.notePlaceholder")}
              className="h-10"
            />
          </label>
        </div>

        {offline ? (
          <p className="mt-2 rounded-md bg-muted/60 px-2.5 py-1.5 text-[10.5px] leading-snug text-muted-foreground">
            {t("pub.order.offline")}
          </p>
        ) : null}

        <div className="sticky bottom-0 -mx-5 mt-3 flex items-center gap-2 border-t bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("pub.order.total")}
            </p>
            <p className="text-[14px] font-bold tabular">{ugxPlain(total)}</p>
          </div>
          <Button
            onClick={() => void place()}
            disabled={busy || lines.length === 0 || !payload.branch_id}
            className="gap-2"
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Check className="size-4" aria-hidden />}
            {t("pub.order.checkout")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* The tracker                                                                 */
/* -------------------------------------------------------------------------- */

function OrderTracker({ orderId, onDone }: { orderId: string; onDone: (clear: boolean) => void }) {
  const { t } = useI18n();
  const [now, setNow] = React.useState(() => new Date().toISOString());

  const order: GuestOrderTracker | null | undefined = useLiveQuery(
    async () => (orderId ? guestOrderTracker(orderId) : null),
    [orderId],
  );

  const step = order ? guestStep(order.status) : "RECEIVED";
  const index = guestStepIndex(step);

  // The wait is arithmetic on `sent_at`, redrawn once a minute — never a stored
  // counter that a reload would lose.
  React.useEffect(() => {
    if (!order || step === "SERVED" || step === "REJECTED") return;
    const id = window.setInterval(() => setNow(new Date().toISOString()), 30_000);
    return () => window.clearInterval(id);
  }, [order, step]);

  if (order === undefined) {
    return (
      <div className="flex min-h-[60dvh] items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
      </div>
    );
  }

  if (order === null) {
    return (
      <div className="px-4 py-14 text-center">
        <p className="text-[13px] font-semibold">{t("pub.order.empty")}</p>
        <Button variant="outline" className="mt-3" onClick={() => onDone(true)}>
          {t("pub.order.again")}
        </Button>
      </div>
    );
  }

  const rejected = step === "REJECTED";
  const minutes = Math.max(
    0,
    Math.floor((new Date(now).getTime() - new Date(order.sent_at).getTime()) / 60_000),
  );

  return (
    <div className="px-4 pb-6 pt-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
            {t("pub.order.number", { number: order.order_number })}
          </p>
          <h1 className="mt-0.5 font-display text-lg font-bold leading-tight">
            {rejected ? t("pub.order.rejected") : t("pub.order.placed")}
          </h1>
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">
            {t("pub.order.table")}: {order.tab_code}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">{t("live.wait")}</p>
          <p className="font-display text-lg font-bold tabular">
            {t("pub.order.minutes", { count: minutes })}
          </p>
        </div>
      </div>

      {!rejected && step === "RECEIVED" ? (
        <p className="mt-2 rounded-md bg-muted/60 px-2.5 py-1.5 text-[10.5px] leading-snug text-muted-foreground">
          {t("pub.order.queue")}
        </p>
      ) : null}

      {rejected ? (
        <div className="mt-4 rounded-lg border border-warning/40 bg-warning/5 p-3">
          <p className="flex items-center gap-2 text-[12.5px] font-semibold">
            <XCircle className="size-4 text-warning" aria-hidden />
            {t("pub.order.rejected")}
          </p>
          <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">
            {t("pub.order.rejectedBody", { reason: order.void_reason ?? "" })}
          </p>
        </div>
      ) : (
        <ol className="mt-4 space-y-2">
          {GUEST_STEPS.map((row, position) => {
            const done = index >= position;
            const current = index === position;
            return (
              <li
                key={row}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg border px-3 py-2",
                  done ? "border-brand/40 bg-brand/5" : "bg-card",
                )}
              >
                <span
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full border",
                    done ? "border-brand bg-brand text-brand-foreground" : "text-muted-foreground",
                  )}
                >
                  {done ? <Check className="size-3.5" aria-hidden /> : <span className="text-[10px] font-bold">{position + 1}</span>}
                </span>
                <span className={cn("text-[12.5px] font-semibold", !done && "text-muted-foreground")}>
                  {t(STEP_LABEL[row])}
                </span>
                {current && !done ? (
                  <Loader2 className="ml-auto size-3.5 animate-spin text-brand" aria-hidden />
                ) : null}
                {done && position === index ? (
                  <CheckCircle2 className="ml-auto size-4 text-brand" aria-hidden />
                ) : null}
              </li>
            );
          })}
        </ol>
      )}

      <p className="mt-3 text-[10.5px] leading-snug text-muted-foreground">{t("pub.order.trackHint")}</p>

      <ul className="mt-4 divide-y border-t">
        {order.items.map((item, position) => (
          <li key={`${item.name}-${position}`} className="py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[12.5px] font-semibold">
                {item.qty} × {item.name}
              </span>
            </div>
            {item.modifiers.length > 0 ? (
              <p className="mt-0.5 pl-4 text-[10.5px] leading-snug text-muted-foreground">
                {item.modifiers.join(" · ")}
              </p>
            ) : null}
          </li>
        ))}
      </ul>

      <div className="mt-2 flex items-baseline justify-between border-t pt-2">
        <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
          {t("pub.order.total")}
        </span>
        <span className="text-[14px] font-bold tabular">{ugxPlain(order.total_ugx)}</span>
      </div>

      <Button variant="outline" className="mt-4 w-full" onClick={() => onDone(false)}>
        {t("pub.order.again")}
      </Button>
    </div>
  );
}
