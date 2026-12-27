"use client";

/**
 * QR codes — the paper half of the module.
 *
 * One code for the counter and one per table, chair, bay or room, because "Table 4
 * scanned" tells the waiter where to go and "somebody scanned once" does not. Each
 * card carries the shop's name, the offer and the code at 3× so it prints; each
 * code is a plain URL, so a customer without a scanner app can still type it.
 *
 * A code is only useful once the menu has been published: the panel says so
 * plainly and offers the one button that fixes it, rather than handing the owner a
 * card that opens an empty page.
 */

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Download, ExternalLink, Pause, Play, Plus, Printer, QrCode as QrIcon, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { publishMenu, createStation, setStationActive, type MarketingCtx } from "@/lib/db/marketing";
import { publicMenuPath, publicMenuUrl } from "@/lib/marketing/menu";
import { STATION_KIND_META } from "@/lib/marketing/stations";
import { QR_STATION_KINDS, type QrStationKind, type QrStation } from "@/types/domain";
import { withBasePath } from "@/lib/base-path";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Section } from "@/components/shared/section";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { QrCode, downloadCardPng, downloadQrPng, printCard } from "./qr-code";

/** The browser's origin, once it exists — a QR needs an absolute address. */
function useOrigin(): string {
  const [origin, setOrigin] = React.useState("");
  React.useEffect(() => {
    setOrigin(window.location.origin);
  }, []);
  return origin;
}

export function QrPanel({
  ctx,
  slug,
  businessName,
  logoUrl,
}: {
  ctx: MarketingCtx;
  slug: string;
  businessName: string;
  logoUrl: string | null;
}) {
  const { t } = useI18n();
  const origin = useOrigin();
  const [busy, setBusy] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>("__general__");

  const stations = useLiveQuery(
    async () => {
      const rows = await getDb().qr_stations.where("business_id").equals(ctx.business_id).toArray();
      return rows.filter((row) => row.deleted_at === null).sort((a, b) => a.created_at.localeCompare(b.created_at));
    },
    [ctx.business_id],
  );
  const published = useLiveQuery(
    async () => getDb().public_menus.where("business_id").equals(ctx.business_id).first(),
    [ctx.business_id],
  );

  const current: QrStation | null =
    (selected && stations?.find((row) => row.id === selected)) || stations?.[0] || null;
  const currentUrl = current && slug ? publicMenuUrl(slug, current.code, origin || undefined) : "";
  const generalUrl = slug ? publicMenuUrl(slug, null, origin || undefined) : "";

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

  function copyLink(url: string) {
    navigator.clipboard?.writeText(url).then(
      () => toast.success(t("mkt.qr.copied")),
      () => toast.error(t("mkt.err.generic")),
    );
  }

  async function download(station: QrStation) {
    const url = publicMenuUrl(slug, station.code, origin || undefined);
    const file = `qr-${slug}-${station.code}.png`;
    try {
      await downloadCardPng(
        {
          url,
          businessName,
          logoUrl,
          headline: t("mkt.qr.headline"),
          cta: t("mkt.qr.ctaText"),
          station: station.name,
        },
        file,
      );
      toast.success(t("mkt.qr.saved"));
    } catch {
      toast.error(t("mkt.err.generic"));
    }
  }

  async function print(station: QrStation) {
    const url = publicMenuUrl(slug, station.code, origin || undefined);
    try {
      const opened = await printCard({
        url,
        businessName,
        logoUrl,
        headline: t("mkt.qr.headline"),
        cta: t("mkt.qr.ctaText"),
        station: station.name,
      });
      if (!opened) toast.error(t("mkt.qr.printBlocked"));
    } catch {
      toast.error(t("mkt.err.generic"));
    }
  }

  async function toggle(station: QrStation) {
    try {
      await setStationActive(ctx, station.id, !station.is_active);
      toast.success(t("mkt.qr.saved"));
    } catch {
      toast.error(t("mkt.err.generic"));
    }
  }

  return (
    <div className="space-y-3">
      {published === null && (
        <div className="flex flex-col gap-2 rounded-lg border border-brand/40 bg-brand/6 p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="text-[12.5px] font-bold">{t("mkt.qr.unpublished")}</div>
            <p className="text-[11.5px] leading-snug text-muted-foreground">{t("mkt.qr.unpublishedBody")}</p>
          </div>
          <Button size="sm" onClick={publish} disabled={busy} className="shrink-0">
            <RefreshCw className="size-3.5" />
            {t("mkt.set.publish")}
          </Button>
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Section
          title={t("mkt.qr.title")}
          action={`${stations?.length ?? 0}`}
          padded={false}
        >
          <div className="divide-y">
            <Row
              title={t("mkt.qr.general")}
              hint={t("mkt.qr.generalBody")}
              code={slug}
              scans={null}
              active
              onSelect={() => setSelected("__general__")}
              selected={selected === "__general__" || (!selected && !stations?.length)}
            />
            {(stations ?? []).map((station) => (
              <Row
                key={station.id}
                title={station.name}
                hint={t(STATION_KIND_META[station.kind].labelKey as "mkt.kind.table")}
                code={station.code}
                scans={station.scan_count}
                active={station.is_active}
                selected={current?.id === station.id}
                onSelect={() => setSelected(station.id)}
              />
            ))}
            {stations !== undefined && stations.length === 0 && (
              <EmptyState
                icon={QrIcon}
                title={t("mkt.qr.empty")}
                description={t("mkt.qr.emptyBody")}
                className="py-6"
              />
            )}
          </div>
          <div className="border-t p-3">
            <Button variant="outline" size="sm" className="w-full" onClick={() => setAdding(true)}>
              <Plus className="size-3.5" />
              {t("mkt.qr.add")}
            </Button>
          </div>
        </Section>

        <div className="space-y-3">
          <Section title={t("mkt.qr.preview")}>
            {selected === "__general__" ? (
              <div className="space-y-3">
                <div className="mx-auto w-fit rounded-lg border bg-white p-3">
                  {generalUrl ? <QrCode value={generalUrl} size={196} title={businessName} /> : <div className="size-[196px]" />}
                </div>
                <p className="text-center text-[11px] leading-snug text-muted-foreground">{t("mkt.qr.generalBody")}</p>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      generalUrl && downloadQrPng(generalUrl, `qr-${slug}.png`)
                    }
                    disabled={!generalUrl}
                  >
                    <Download className="size-3.5" />
                    PNG
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => copyLink(generalUrl)} disabled={!generalUrl}>
                    <ExternalLink className="size-3.5" />
                    {t("mkt.qr.copy")}
                  </Button>
                </div>
              </div>
            ) : current ? (
              <div className="space-y-3">
                <div className="mx-auto w-fit rounded-lg border bg-white p-3">
                  {currentUrl ? <QrCode value={currentUrl} size={196} title={current.name} /> : <div className="size-[196px]" />}
                </div>
                <div className="text-center">
                  <div className="text-[13px] font-bold">{current.name}</div>
                  <code className="text-[11px] text-muted-foreground">{withBasePath(publicMenuPath(slug, current.code))}</code>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button size="sm" onClick={() => download(current)} disabled={!origin}>
                    <Download className="size-3.5" />
                    {t("mkt.qr.download")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => print(current)} disabled={!origin}>
                    <Printer className="size-3.5" />
                    {t("mkt.qr.print")}
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button size="sm" variant="ghost" onClick={() => copyLink(currentUrl)} disabled={!currentUrl}>
                    <ExternalLink className="size-3.5" />
                    {t("mkt.qr.copy")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => toggle(current)}>
                    {current.is_active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                    {current.is_active ? t("mkt.qr.pause") : t("mkt.qr.resume")}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="py-6 text-center text-[11.5px] text-muted-foreground">{t("mkt.qr.pickStation")}</p>
            )}
          </Section>
          <Section title={t("mkt.qr.howTitle")}>
            <ol className="space-y-1.5 text-[11.5px] leading-snug text-muted-foreground">
              <li>1. {t("mkt.qr.how1")}</li>
              <li>2. {t("mkt.qr.how2")}</li>
              <li>3. {t("mkt.qr.how3")}</li>
            </ol>
          </Section>
        </div>
      </div>

      <AddStationDialog
        open={adding}
        onOpenChange={setAdding}
        ctx={ctx}
        onCreated={(station) => setSelected(station.id)}
      />
    </div>
  );
}

function Row({
  title,
  hint,
  code,
  scans,
  active,
  selected,
  onSelect,
}: {
  title: string;
  hint: string;
  code: string;
  scans: number | null;
  active: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onSelect}
      className={
        "flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/50 " +
        (selected ? "bg-brand/6" : "")
      }
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
        <QrIcon className="size-4 text-muted-foreground" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[12.5px] font-semibold">{title}</span>
          {!active && <Badge variant="muted" size="sm">{t("mkt.qr.paused")}</Badge>}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {hint} · <code>{code}</code>
        </span>
      </span>
      {scans !== null && (
        <span className="shrink-0 text-right text-[10.5px] text-muted-foreground tabular-nums">
          {t("mkt.qr.scans", { n: scans })}
        </span>
      )}
    </button>
  );
}

function AddStationDialog({
  open,
  onOpenChange,
  ctx,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ctx: MarketingCtx;
  onCreated: (station: QrStation) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = React.useState("");
  const [kind, setKind] = React.useState<QrStationKind>("table");
  const [busy, setBusy] = React.useState(false);

  async function submit() {
    setBusy(true);
    try {
      const station = await createStation(ctx, { name, kind });
      toast.success(t("mkt.qr.created", { name: station.name }));
      setName("");
      onOpenChange(false);
      onCreated(station);
    } catch {
      toast.error(t("mkt.err.generic"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("mkt.qr.createTitle")}</DialogTitle>
          <DialogDescription>{t("mkt.qr.createBody")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="station-name">{t("mkt.qr.name")}</Label>
            <Input
              id="station-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("mkt.qr.namePh")}
              maxLength={40}
            />
          </div>
          <div>
            <Label htmlFor="station-kind">{t("mkt.qr.kind")}</Label>
            <select
              id="station-kind"
              value={kind}
              onChange={(event) => setKind(event.target.value as QrStationKind)}
              className="h-9 w-full rounded-lg border bg-background px-2 text-[13px]"
            >
              {QR_STATION_KINDS.map((row) => (
                <option key={row} value={row}>
                  {t(STATION_KIND_META[row].labelKey as "mkt.kind.table")}
                </option>
              ))}
            </select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("mkt.cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || name.trim().length < 2}>
            {t("mkt.qr.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
