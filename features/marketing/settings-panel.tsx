"use client";

/**
 * What the card promises, and what the shop is called on a phone.
 *
 * Everything here is written once and read everywhere: the slug is the address on
 * the sticker, the reward label is the line on the welcome card *and* the
 * `[Offer]` in a campaign, the expiry decides how long a code lives, the sender ID
 * is what the handset shows, and the quiet hours are the guardrail that stops a
 * blast at 2 a.m.
 *
 * Publishing sits here too, with the reason it exists: a price edited at the till
 * reaches a customer's phone only when the snapshot is rewritten.
 */

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Check, CloudUpload, Copy, Link2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { publishMenu, saveMarketingSettings, setMenuVisibility, type MarketingCtx } from "@/lib/db/marketing";
import { marketingSettingsOf, slugify } from "@/lib/marketing/gate";
import { publicMenuUrl } from "@/lib/marketing/menu";
import { withBasePath } from "@/lib/base-path";
import { ugx } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/shared/section";
import { EmptyState } from "@/components/shared/bits";
import { Utensils } from "lucide-react";
import { QrCode } from "./qr-code";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

export function MarketingSettingsPanel({ ctx }: { ctx: MarketingCtx }) {
  const { t } = useI18n();
  const business = useLiveQuery(async () => getDb().businesses.get(ctx.business_id), [ctx.business_id]);
  const published = useLiveQuery(
    async () => getDb().public_menus.where("business_id").equals(ctx.business_id).first(),
    [ctx.business_id],
  );

  const saved = business ? marketingSettingsOf(business) : null;

  const [slug, setSlug] = React.useState("");
  const [reward, setReward] = React.useState("");
  const [expiry, setExpiry] = React.useState<number | null>(7);
  const [sender, setSender] = React.useState("");
  const [quietStart, setQuietStart] = React.useState(21);
  const [quietEnd, setQuietEnd] = React.useState(7);
  const [auto, setAuto] = React.useState(true);
  const [enabled, setEnabled] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [origin, setOrigin] = React.useState("");

  React.useEffect(() => setOrigin(window.location.origin), []);

  // Fill the form from the saved row, once, and again when the business reloads.
  React.useEffect(() => {
    if (!saved) return;
    setSlug(saved.slug);
    setReward(saved.reward_label);
    setExpiry(saved.reward_expiry_days);
    setSender(saved.sms_sender_id);
    setQuietStart(saved.quiet_hours.start);
    setQuietEnd(saved.quiet_hours.end);
    setAuto(saved.auto_publish);
    setEnabled(saved.enabled);
  }, [saved?.slug, saved?.reward_label, saved?.reward_expiry_days, saved?.sms_sender_id, saved?.auto_publish, saved?.enabled, saved?.quiet_hours.start, saved?.quiet_hours.end]);

  async function save() {
    setBusy(true);
    try {
      await saveMarketingSettings(ctx, {
        slug: slugify(slug),
        reward_label: reward.trim(),
        reward_expiry_days: expiry ?? 7,
        sms_sender_id: sender,
        quiet_hours: { start: quietStart, end: quietEnd },
        auto_publish: auto,
        enabled,
      });
      toast.success(t("mkt.set.saved"));
    } catch {
      toast.error(t("mkt.err.generic"));
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    setBusy(true);
    try {
      const row = await publishMenu(ctx);
      toast.success(t("mkt.set.published", { n: row.item_count }));
    } catch {
      toast.error(t("mkt.err.generic"));
    } finally {
      setBusy(false);
    }
  }

  const finalSlug = slugify(slug || saved?.slug || "shop");
  const url = origin ? publicMenuUrl(finalSlug, null, origin) : withBasePath(`/m?b=${finalSlug}`);

  function copy() {
    navigator.clipboard?.writeText(url).then(
      () => toast.success(t("mkt.set.copied")),
      () => toast.error(t("mkt.err.generic")),
    );
  }

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Section title={t("mkt.set.title")} padded={false}>
        <div className="space-y-3 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <Label htmlFor="mkt-slug">{t("mkt.set.slug")}</Label>
              <Input
                id="mkt-slug"
                value={slug}
                onChange={(event) => setSlug(event.target.value)}
                placeholder="kafeshop"
                maxLength={48}
              />
              <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("mkt.set.slugHint")}</p>
            </div>
            <div>
              <Label htmlFor="mkt-sender">{t("mkt.set.sender")}</Label>
              <Input
                id="mkt-sender"
                value={sender}
                onChange={(event) => setSender(event.target.value.toUpperCase().slice(0, 11))}
                placeholder="HAX"
                maxLength={11}
              />
              <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("mkt.set.senderHint")}</p>
            </div>
          </div>

          <div>
            <Label htmlFor="mkt-reward">{t("mkt.set.reward")}</Label>
            <Input
              id="mkt-reward"
              value={reward}
              onChange={(event) => setReward(event.target.value)}
              placeholder={t("mkt.set.rewardPh")}
              maxLength={80}
            />
            <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("mkt.set.rewardHint")}</p>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <Label htmlFor="mkt-expiry">{t("mkt.set.expiry")}</Label>
              <NumericInput
                id="mkt-expiry"
                value={expiry}
                onValueChange={setExpiry}
                min={1}
                max={60}
                stepper
              />
              <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("mkt.set.expiryHint")}</p>
            </div>
            <div>
              <Label>{t("mkt.set.quiet")}</Label>
              <div className="flex items-center gap-1.5">
                <select
                  value={quietStart}
                  onChange={(event) => setQuietStart(Number(event.target.value))}
                  className="h-9 flex-1 rounded-lg border bg-background px-2 text-[13px] tabular-nums"
                  aria-label={t("mkt.set.quietFrom")}
                >
                  {HOURS.map((hour) => (
                    <option key={hour} value={hour}>{String(hour).padStart(2, "0")}:00</option>
                  ))}
                </select>
                <span className="text-[11px] text-muted-foreground">{t("mkt.set.to")}</span>
                <select
                  value={quietEnd}
                  onChange={(event) => setQuietEnd(Number(event.target.value))}
                  className="h-9 flex-1 rounded-lg border bg-background px-2 text-[13px] tabular-nums"
                  aria-label={t("mkt.set.quietTo")}
                >
                  {HOURS.map((hour) => (
                    <option key={hour} value={hour}>{String(hour).padStart(2, "0")}:00</option>
                  ))}
                </select>
              </div>
              <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">{t("mkt.set.quietHint")}</p>
            </div>
          </div>

          <div className="space-y-2 rounded-lg border p-2.5">
            <Toggle
              label={t("mkt.set.auto")}
              hint={t("mkt.set.autoHint")}
              checked={auto}
              onChange={setAuto}
            />
            <Toggle
              label={t("mkt.set.enabled")}
              hint={t("mkt.set.enabledHint")}
              checked={enabled}
              onChange={setEnabled}
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={busy}>
              <Check className="size-4" />
              {t("mkt.set.save")}
            </Button>
            <Button variant="outline" onClick={publish} disabled={busy}>
              <CloudUpload className="size-4" />
              {t("mkt.set.publish")}
            </Button>
          </div>
          <p className="flex items-start gap-1.5 text-[10.5px] leading-snug text-muted-foreground">
            <ShieldCheck className="mt-px size-3.5 shrink-0" aria-hidden />
            {t("mkt.set.publishHint")}
          </p>
        </div>
      </Section>

      <div className="space-y-3">
        <MenuListCard ctx={ctx} />
        <Section title={t("mkt.set.link")}>
          <div className="space-y-2">
            <div className="mx-auto w-fit rounded-lg border bg-white p-3">
              {origin ? <QrCode value={url} size={168} title={business?.name ?? "Menu"} /> : <div className="size-[168px]" />}
            </div>
            <div className="flex items-center gap-1.5 rounded-lg border bg-muted/30 p-2">
              <Link2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-[10.5px] text-muted-foreground">{url}</span>
              <button type="button" onClick={copy} aria-label={t("mkt.set.copy")} className="text-muted-foreground hover:text-foreground">
                <Copy className="size-3.5" />
              </button>
            </div>
            <p className="text-[10.5px] leading-snug text-muted-foreground">
              {published
                ? t("mkt.set.lastPublished", { n: published.item_count })
                : t("mkt.set.neverPublished")}
            </p>
          </div>
        </Section>
      </div>
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="text-[12px] font-semibold">{label}</div>
        <p className="text-[10.5px] leading-snug text-muted-foreground">{hint}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

/**
 * What the customer sees.
 *
 * A list rather than a field inside the product sheet: the question here is
 * "what is on my menu?", asked once, while the product sheet is about cost and
 * margin. Ticking a box rewrites the published snapshot immediately, because a
 * customer may be holding the phone that reads it.
 */
function MenuListCard({ ctx }: { ctx: MarketingCtx }) {
  const { t } = useI18n();
  const products = useLiveQuery(
    async () =>
      (await getDb().products.where("business_id").equals(ctx.business_id).toArray())
        .filter((row) => row.deleted_at === null && row.is_active !== false)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [ctx.business_id],
  );
  const [busy, setBusy] = React.useState<string | null>(null);

  async function toggle(productId: string, visible: boolean) {
    setBusy(productId);
    try {
      await setMenuVisibility(ctx, productId, visible);
      toast.success(t("mkt.set.menuUpdated"));
    } catch {
      toast.error(t("mkt.err.generic"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Section title={t("mkt.set.menuTitle")} action={t("mkt.set.menuCount", { n: products?.length ?? 0 })} padded={false}>
      <p className="border-b px-3.5 py-2 text-[10.5px] leading-snug text-muted-foreground">{t("mkt.set.menuHint")}</p>
      {products && products.length === 0 ? (
        <EmptyState
          icon={Utensils}
          title={t("mkt.set.menuEmpty")}
          description={t("mkt.set.menuEmptyBody")}
        />
      ) : (
        <ul className="max-h-[320px] divide-y overflow-y-auto">
          {(products ?? []).map((product) => {
            const visible = product.show_on_qr_menu !== false;
            return (
              <li key={product.id} className="flex items-center justify-between gap-3 px-3.5 py-2">
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] font-semibold">{product.name}</div>
                  <div className="text-[10.5px] text-muted-foreground">
                    {product.category_id ? "" : ""}
                    <span className="tabular-nums">{ugx(product.sell_price)}</span>
                  </div>
                </div>
                <Switch
                  checked={visible}
                  disabled={busy === product.id}
                  onCheckedChange={(next) => toggle(product.id, next)}
                  aria-label={product.name}
                />
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
