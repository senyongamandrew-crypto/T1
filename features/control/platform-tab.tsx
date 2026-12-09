"use client";

/**
 * The protected switchboard.
 *
 * Four levers, and one rule that outranks them all: **maintenance never blocks the
 * till.** A shop inside a maintenance window keeps selling into IndexedDB; what
 * pauses is cloud sync, new-device activation and the money rails. That promise is
 * stated on this panel, in the notice the shop will read, and enforced in
 * `lib/platform/state.ts`.
 */
import * as React from "react";
import { AlertTriangle, CheckCircle2, Loader2, Megaphone, Radio, ShieldAlert } from "lucide-react";
import { Section } from "@/components/shared/section";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useControlSession } from "@/components/control/control-gate";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import {  } from "@/lib/format";
import { updateControlConfig } from "@/lib/control/repository";
import type { PlatformConfig } from "@/types/domain";
import type { ControlData } from "./control-screen";

const VERSION_RE = /^\d+\.\d+\.\d+$/;

export function PlatformTab({ data, reload }: { data: ControlData; reload: (o?: { silent?: boolean }) => Promise<void> }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { canOperate } = useControlSession();
  const config = data.config;

  const [message, setMessage] = React.useState(config.maintenance_message ?? "");
  const [endsAt, setEndsAt] = React.useState(toLocalInput(config.maintenance_ends_at));
  const [reason, setReason] = React.useState("");
  const [confirming, setConfirming] = React.useState(false);
  const [announcement, setAnnouncement] = React.useState(config.announcement_banner ?? "");
  const [minVersion, setMinVersion] = React.useState(config.min_supported_app_version);
  const [supportPhone, setSupportPhone] = React.useState(config.support_phone ?? "");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [flash, setFlash] = React.useState<{ ok: boolean; text: string } | null>(null);

  const knownVersions = React.useMemo(
    () => Array.from(new Set(data.health.map((row) => row.app_version).filter((v): v is string => Boolean(v)))).sort(),
    [data.health],
  );

  const save = async (id: string, patch: Partial<PlatformConfig>, okKey: string) => {
    setBusy(id);
    setFlash(null);
    try {
      await updateControlConfig(patch, reason);
      await reload({ silent: true });
      setFlash({ ok: true, text: okKey });
      setReason("");
      setConfirming(false);
    } catch (err) {
      setFlash({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const maintenanceOn = config.maintenance_mode;
  const reasonReady = reason.trim().length >= 8;

  return (
    <div className="space-y-3">
      <div
        className={[
          "flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11.5px] leading-snug",
          maintenanceOn ? "border-warning/50 bg-warning/8" : "border-border bg-card",
        ].join(" ")}
      >
        <Radio className={maintenanceOn ? "mt-0.5 size-4 shrink-0 text-warning" : "mt-0.5 size-4 shrink-0 text-muted-foreground"} />
        <div className="min-w-0">
          <p className="font-bold">
            {maintenanceOn ? t("control.maintenanceOn") : t("control.maintenanceOff")}
            {config.updated_at ? (
              <span className="ml-1.5 font-normal text-muted-foreground">{fmt.ago(config.updated_at)}</span>
            ) : null}
          </p>
          <p className="text-muted-foreground">{t("control.switchboardBody", { n: data.overview.businesses_total })}</p>
        </div>
      </div>

      {flash ? (
        <div
          role="status"
          className={[
            "flex items-start gap-2 rounded-md border px-2.5 py-2 text-[11.5px] leading-snug",
            flash.ok ? "border-success/40 bg-success/8" : "border-destructive/40 bg-destructive/8",
          ].join(" ")}
        >
          {flash.ok ? (
            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />
          ) : (
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
          )}
          <span className="break-words">{flash.text}</span>
        </div>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-2">
        <Section title={t("control.maintenanceTitle")}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[12px] font-bold">{t("control.maintenanceToggle")}</p>
              <p className="text-[10.5px] leading-snug text-muted-foreground">{t("control.maintenanceToggleHint")}</p>
            </div>
            <Switch
              checked={maintenanceOn}
              disabled={!canOperate || busy !== null}
              onCheckedChange={(checked) => {
                if (checked) {
                  setConfirming(true);
                  setFlash(null);
                } else {
                  void save("maintenance-off", { maintenance_mode: false }, t("control.maintenanceSavedOff"));
                }
              }}
              aria-label={t("control.maintenanceToggle")}
            />
          </div>

          {maintenanceOn && !confirming ? (
            <p className="mt-2 rounded-md border border-warning/40 bg-warning/8 px-2.5 py-1.5 text-[11px] leading-snug">
              <span className="font-bold">{t("control.maintenanceLive")} </span>
              {config.maintenance_ends_at ? t("control.maintenanceUntil", { when: fmt.dateTime(config.maintenance_ends_at) }) : t("control.maintenanceNoEnd")}
            </p>
          ) : null}

          {confirming ? (
            <div className="mt-2.5 rounded-md border border-destructive/40 bg-destructive/6 p-2.5">
              <p className="flex items-center gap-1.5 text-[11.5px] font-bold">
                <ShieldAlert className="size-3.5 text-destructive" />
                {t("control.maintenanceConfirmTitle")}
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10.5px] leading-snug text-muted-foreground">
                <li>{t("control.maintenanceConfirm1")}</li>
                <li>{t("control.maintenanceConfirm2")}</li>
                <li>{t("control.maintenanceConfirm3")}</li>
              </ul>
              <div className="mt-2 flex gap-1.5">
                <Button variant="destructive" size="sm" className="flex-1" disabled={!reasonReady || busy !== null} onClick={() => void save("maintenance-on", { maintenance_mode: true, maintenance_message: message || null, maintenance_ends_at: fromLocalInput(endsAt) }, t("control.maintenanceSavedOn"))}>
                  {busy === "maintenance-on" ? <Loader2 className="animate-spin" /> : <AlertTriangle />}
                  {t("control.maintenanceStart")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                  {t("control.cancel")}
                </Button>
              </div>
            </div>
          ) : null}

          <label htmlFor="maint-msg" className="mt-3 block text-[11px] font-semibold">
            {t("control.maintenanceNotice")}
          </label>
          <textarea
            id="maint-msg"
            value={message}
            onChange={(event) => setMessage(event.target.value.slice(0, 280))}
            rows={3}
            placeholder={t("control.maintenanceNoticeHint")}
            className="mt-1 w-full rounded-md border bg-card px-2.5 py-2 text-[12px] leading-snug outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <div>
              <label htmlFor="maint-ends" className="block text-[10.5px] font-semibold text-muted-foreground">
                {t("control.maintenanceEnds")}
              </label>
              <Input id="maint-ends" type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} className="mt-0.5 h-9 text-[11.5px]" />
            </div>
            <div className="flex items-end">
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                disabled={!canOperate || busy !== null}
                onClick={() => void save("maintenance-save", { maintenance_message: message || null, maintenance_ends_at: fromLocalInput(endsAt) }, t("control.noticeSaved"))}
              >
                {busy === "maintenance-save" ? <Loader2 className="animate-spin" /> : null}
                {t("control.saveNotice")}
              </Button>
            </div>
          </div>
          <p className="mt-2 text-[10px] leading-snug text-muted-foreground">{t("control.offlinePromise")}</p>
        </Section>

        <div className="space-y-3">
          <Section title={t("control.announcementTitle")}>
            <p className="text-[10.5px] leading-snug text-muted-foreground">{t("control.announcementHint")}</p>
            <textarea
              value={announcement}
              onChange={(event) => setAnnouncement(event.target.value.slice(0, 280))}
              rows={3}
              placeholder={t("control.announcementPlaceholder")}
              className="mt-1.5 w-full rounded-md border bg-card px-2.5 py-2 text-[12px] leading-snug outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t("control.announcementTitle")}
            />
            <div className="mt-1.5 flex items-center gap-1.5">
              <Button
                variant="brand"
                size="sm"
                className="flex-1"
                disabled={!canOperate || busy !== null}
                onClick={() => void save("announcement", { announcement_banner: announcement.trim() || null }, announcement.trim() ? t("control.announcementSaved") : t("control.announcementCleared"))}
              >
                {busy === "announcement" ? <Loader2 className="animate-spin" /> : <Megaphone />}
                {t("control.announcementSave")}
              </Button>
              <span className="text-[10px] tabular-nums text-muted-foreground">{announcement.length}/280</span>
            </div>
            {config.announcement_banner ? (
              <p className="mt-1.5 rounded border-l-2 border-brand bg-brand-soft px-2 py-1 text-[10.5px] leading-snug text-brand-ink">
                {config.announcement_banner}
              </p>
            ) : null}
          </Section>

          <Section title={t("control.versionTitle")}>
            <p className="text-[10.5px] leading-snug text-muted-foreground">{t("control.versionHint")}</p>
            <div className="mt-1.5 flex gap-1.5">
              {knownVersions.map((version) => (
                <button
                  key={version}
                  type="button"
                  onClick={() => setMinVersion(version)}
                  className={[
                    "rounded-md border px-2 py-1 font-mono text-[11px] font-bold",
                    minVersion === version ? "border-brand bg-brand-soft text-brand-ink" : "border-border bg-card text-muted-foreground",
                  ].join(" ")}
                >
                  v{version}
                </button>
              ))}
            </div>
            <div className="mt-1.5 flex gap-1.5">
              <Input
                value={minVersion}
                onChange={(event) => setMinVersion(event.target.value)}
                className="h-9 flex-1 font-mono text-[12px]"
                aria-label={t("control.minVersion")}
              />
              <Button
                variant="brand"
                size="sm"
                disabled={!canOperate || busy !== null || !VERSION_RE.test(minVersion)}
                onClick={() => void save("min-version", { min_supported_app_version: minVersion }, t("control.versionSaved", { v: minVersion }))}
              >
                {busy === "min-version" ? <Loader2 className="animate-spin" /> : null}
                {t("control.versionSave")}
              </Button>
            </div>
            <div className="mt-2 flex items-center gap-1.5 border-t pt-2">
              <Input
                value={supportPhone}
                onChange={(event) => setSupportPhone(event.target.value)}
                placeholder={t("control.supportPhoneHint")}
                className="h-9 flex-1 text-[12px]"
                aria-label={t("control.supportPhone")}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!canOperate || busy !== null}
                onClick={() => void save("support", { support_phone: supportPhone.trim() || null }, t("control.supportSaved"))}
              >
                {busy === "support" ? <Loader2 className="animate-spin" /> : null}
                {t("control.save")}
              </Button>
            </div>
          </Section>
        </div>
      </div>

      <Section title={t("control.auditReason")}>
        <p className="text-[10.5px] leading-snug text-muted-foreground">{t("control.auditReasonNote")}</p>
        <Input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder={t("control.auditReasonHint")}
          className="mt-1.5 h-10 text-[12px]"
          aria-label={t("control.auditReason")}
        />
        <p className="mt-1 text-[10px] text-muted-foreground">
          {reasonReady ? t("control.reasonReady") : t("control.reasonShape")}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
          <Badge variant="muted" size="sm">{config.min_supported_app_version}</Badge>
          <span>{t("control.lastChange", { when: config.updated_at ? fmt.dateTime(config.updated_at) : "—" })}</span>
        </div>
      </Section>
    </div>
  );
}

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
