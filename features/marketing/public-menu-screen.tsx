"use client";

/**
 * `/m?b=<slug>&s=<station>` — the page a customer's phone opens.
 *
 * No session, no app chrome, no navigation: one shop's menu, one offer, one form.
 * Everything it needs is a single published row (`public_menus.payload`), which is
 * why it opens on a 3G phone in the time it takes to draw it — there is no query
 * per item and no dependency on the visitor's IndexedDB having anything in it
 * except the snapshot the shop published.
 *
 * The flow is deliberately three states and not a wizard:
 *
 *   1. **welcome** — the offer, and a way past it;
 *   2. **claimed** — the code, big;
 *   3. **menu** — sticky categories, instant search, prices, and what is sold out.
 *
 * A returning visitor is recognised by the code already in this browser's storage
 * (and by the phone number on the server side, which is what actually prevents a
 * second welcome reward).
 */

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { Gift, Loader2, Search, Utensils } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { recordScan } from "@/lib/db/marketing";
import { formatRewardCode } from "@/lib/marketing/rewards";
import { ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { PublicMenuItem, PublicMenuPayload } from "@/types/domain";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ClaimCard, ClaimedCard, type ClaimedReward } from "./claim-card";

type Stage = "welcome" | "claimed" | "menu";

export function PublicMenuScreen() {
  const { t } = useI18n();
  const params = useSearchParams();
  const slug = params.get("b") ?? "";
  const stationCode = params.get("s");

  const [stage, setStage] = React.useState<Stage>("welcome");
  const [reward, setReward] = React.useState<ClaimedReward | null>(null);
  const [query, setQuery] = React.useState("");
  const [activeCategory, setActiveCategory] = React.useState<string>("");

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
      />
    </PublicShell>
  );
}

/** The page's own frame: a light sheet, no app nav, safe-area padding. */
function PublicShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-background">
      <div className="mx-auto min-h-dvh max-w-lg border-x bg-card pb-10">{children}</div>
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
}) {
  const { t } = useI18n();

  const categories = React.useMemo(() => {
    const seen = new Map<string, string>();
    payload.items.forEach((item) => seen.set(item.category_id ?? "menu", item.category_name));
    return [...seen].map(([id, name]) => ({ id, name }));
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
          <div className="mt-2 flex gap-1.5 overflow-x-auto pb-0.5">
            {categories.map((category) => (
              <button
                key={category.id}
                type="button"
                onClick={() => {
                  setActiveCategory(category.id);
                  document.getElementById(`cat-${category.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className={cn(
                  "shrink-0 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-colors",
                  activeCategory === category.id
                    ? "border-brand bg-brand/10 text-brand"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {category.name}
              </button>
            ))}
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
              <h2 className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{group.name}</h2>
              <ul className="mt-1.5 divide-y">
                {group.items.map((item) => (
                  <li key={item.id} className="flex items-start gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-semibold">{item.name}</span>
                        {!item.available && (
                          <Badge variant="muted" size="sm">{t("pub.menu.out")}</Badge>
                        )}
                        {item.is_service && (
                          <Badge variant="info" size="sm">{t("pub.menu.service")}</Badge>
                        )}
                      </div>
                      {item.description && (
                        <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{item.description}</p>
                      )}
                    </div>
                    <div className="shrink-0 text-right text-[12.5px] font-bold tabular-nums">
                      {ugxPlain(item.price)}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <footer className="mt-6 border-t px-4 py-4 text-center text-[10.5px] text-muted-foreground">
        {t("pub.menu.poweredBy")}
      </footer>
    </div>
  );
}
