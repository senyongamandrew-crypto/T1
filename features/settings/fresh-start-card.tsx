"use client";

/**
 * "Start a new shop" — the one honest way to clear this device.
 *
 * The books live in IndexedDB, which uninstalling the PWA does not touch, so a
 * shopkeeper who wants to try a different trade on the same phone has no way in
 * unless Settings offers one. It is offered as two deliberate steps:
 *
 *   1. **Save a copy** — one JSON file with every table, before anything is
 *      touched. It sits beside the button, not behind the dialog, so the copy is
 *      already on the phone by the time the warning appears.
 *   2. **Start fresh** — behind a typed word, only for the owner, and it ends on
 *      the setup wizard rather than on an empty dashboard.
 *
 * The card is rendered for every role, with the button disabled and the reason
 * written down: a cashier should not wonder whether the option exists.
 */

import * as React from "react";
import { AlertTriangle, Download, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n/provider";
import { withBasePath } from "@/lib/base-path";
import {
  downloadDeviceBooks,
  FRESH_START_WORD,
  readDeviceBooks,
  startFreshOnThisDevice,
} from "@/lib/db/fresh-start";

export function FreshStartCard({ canManage }: { canManage: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState<"copy" | "wipe" | null>(null);

  const wordTyped = typed.trim().toUpperCase() === FRESH_START_WORD;

  async function saveCopy() {
    setBusy("copy");
    try {
      const copy = await readDeviceBooks();
      const name = downloadDeviceBooks(copy);
      toast.success(t("settings.freshSaved"), { description: name });
    } catch (err) {
      toast.error(t("err.localDb"), { description: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  }

  async function clearDevice() {
    if (!wordTyped) return;
    setBusy("wipe");
    try {
      const result = await startFreshOnThisDevice();
      // The wizard is deliberate even for the split second before the reload.
      window.sessionStorage.setItem("hax_onboarding", "1");
      toast.success(t("settings.freshCleared"), {
        description: t("settings.freshCount", { rows: result.rows, tables: result.tables }),
      });
      // A hard navigation, not a router push: the shell's in-memory session still
      // points at a business that no longer exists.
      window.location.assign(withBasePath("/onboarding"));
    } catch (err) {
      setBusy(null);
      toast.error(t("err.localDb"), { description: err instanceof Error ? err.message : undefined });
    }
  }

  return (
    <section className="hax-card overflow-hidden">
      <header className="border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <Trash2 className="size-4 text-muted-foreground" />
          {t("settings.freshTitle")}
        </h2>
      </header>
      <div className="space-y-3 p-3.5">
        <p className="text-[11px] leading-snug text-muted-foreground">{t("settings.freshDesc")}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="outline" size="sm" className="w-full sm:w-auto" disabled={busy !== null} onClick={saveCopy}>
            <Download />
            {busy === "copy" ? t("settings.freshCopying") : t("settings.freshBackup")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="w-full text-destructive hover:text-destructive sm:w-auto"
            disabled={busy !== null || !canManage}
            onClick={() => {
              setTyped("");
              setOpen(true);
            }}
          >
            <Trash2 />
            {t("settings.freshStart")}
          </Button>
        </div>
        <p className="text-[10px] leading-snug text-muted-foreground">
          {canManage ? t("settings.freshBackupHint") : t("settings.freshOwnerOnly")}
        </p>
      </div>

      <Dialog open={open} onOpenChange={(next) => (busy === "wipe" ? undefined : setOpen(next))}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-destructive" />
              {t("settings.freshDialogTitle")}
            </DialogTitle>
            <DialogDescription>{t("settings.freshDialogBody")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 pt-3">
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-[11px] leading-snug text-foreground">
              {t("settings.freshDialogWarn")}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fresh-word" className="text-[11px]">
                {t("settings.freshTypePrompt", { word: FRESH_START_WORD })}
              </Label>
              <Input
                id="fresh-word"
                value={typed}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder={FRESH_START_WORD}
                onChange={(e) => setTyped(e.target.value)}
                disabled={busy === "wipe"}
              />
            </div>
            <div className="flex flex-col gap-2 pt-1 sm:flex-row-reverse">
              <Button
                variant="destructive"
                className="w-full sm:w-auto"
                disabled={!wordTyped || busy !== null}
                onClick={clearDevice}
              >
                <Trash2 />
                {busy === "wipe" ? t("settings.freshClearing") : t("settings.freshConfirm")}
              </Button>
              <Button
                variant="outline"
                className="w-full sm:w-auto"
                disabled={busy === "wipe"}
                onClick={() => setOpen(false)}
              >
                {t("settings.freshCancel")}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
