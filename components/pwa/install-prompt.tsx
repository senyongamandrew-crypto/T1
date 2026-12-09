"use client";

/**
 * "Put Hax on the home screen."
 *
 * Hax ships as a PWA, not as a store app: the shop opens the site once and adds
 * it to the home screen, after which it opens full-screen with its own icon and
 * keeps working with no network. Two audiences, two paths:
 *
 *   · **Chromium on Android** fires `beforeinstallprompt`. We keep the event and
 *     show our own button, because the browser's mini-infobar appears at a random
 *     moment — often while a cashier is mid-sale.
 *   · **Safari on iOS** has no prompt at all. The only honest thing to do is
 *     tell the user the two taps (Share, then *Add to Home Screen*).
 *
 * Everything is hidden once the app is already installed, and the strip can be
 * dismissed for good — a banner that cannot be dismissed is a banner nobody
 * reads.
 */
import * as React from "react";
import { CheckCircle2, Download, Share, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n/provider";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const DISMISS_KEY = "hax_install_dismissed_v1";

/** True when the page is already running as an installed app. */
function runningStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const modes = ["standalone", "fullscreen", "minimal-ui"];
  if (modes.some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches)) return true;
  // iOS Safari predates display-mode for home-screen apps.
  return Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

/** iPhone/iPad, including iPadOS 13+ which reports a desktop Safari UA. */
function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return true;
  return /macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
}

export function useInstallState() {
  const [deferred, setDeferred] = React.useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(true);
  const [ios, setIos] = React.useState(false);

  React.useEffect(() => {
    setInstalled(runningStandalone());
    setIos(isIosDevice());
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) === "1");
    } catch {
      setDismissed(false);
    }

    const onPrompt = (event: Event) => {
      // Keep the event: it may only be used once, and only from a tap.
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const install = React.useCallback(async () => {
    if (!deferred) return false;
    await deferred.prompt();
    const choice = await deferred.userChoice;
    setDeferred(null);
    if (choice.outcome === "accepted") setInstalled(true);
    return choice.outcome === "accepted";
  }, [deferred]);

  const dismiss = React.useCallback(() => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* a browser with storage off simply sees the strip again next visit */
    }
  }, []);

  return { canPrompt: Boolean(deferred), installed, dismissed, ios, install, dismiss };
}

/**
 * The strip above the content on a shop's phone. Silent when there is nothing
 * useful to say: already installed, already dismissed, or a browser that will
 * neither prompt nor accept a home-screen icon.
 */
export function InstallPrompt() {
  const { t } = useI18n();
  const { canPrompt, installed, dismissed, ios, install, dismiss } = useInstallState();

  if (installed || dismissed || (!canPrompt && !ios)) return null;

  return (
    <div className="border-b border-brand/30 bg-brand-soft px-3 py-2 sm:px-4 lg:px-6">
      <div className="mx-auto flex max-w-6xl items-start gap-2">
        <Smartphone className="mt-0.5 size-3.5 shrink-0 text-brand-ink" />
        <div className="min-w-0 flex-1">
          <p className="text-[11.5px] font-bold leading-snug text-brand-ink">
            {canPrompt ? t("pwa.installTitle") : t("pwa.iosTitle")}
          </p>
          <p className="mt-0.5 text-[10.5px] leading-snug text-brand-ink/80">
            {canPrompt ? t("pwa.installBody") : t("pwa.iosBody")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canPrompt ? (
            <Button size="sm" variant="brand" onClick={() => void install()}>
              <Download />
              {t("pwa.install")}
            </Button>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={dismiss}
            aria-label={t("pwa.notNow")}
            title={t("pwa.notNow")}
          >
            <X />
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The same offer as a Settings panel: install state, the button when the browser
 * allows one, and the two taps written out for the browsers that do not.
 */
export function InstallCard() {
  const { t } = useI18n();
  const { canPrompt, installed, ios, install } = useInstallState();

  return (
    <section className="hax-card overflow-hidden">
      <header className="flex items-center justify-between border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <Smartphone className="size-4 text-muted-foreground" />
          {t("pwa.settingsTitle")}
        </h2>
        {installed ? (
          <span className="inline-flex items-center gap-1 text-[10.5px] font-bold text-success">
            <CheckCircle2 className="size-3.5" />
            {t("pwa.installedBadge")}
          </span>
        ) : null}
      </header>
      <div className="space-y-2.5 p-3.5">
        {installed ? (
          <p className="text-[12px] leading-snug text-muted-foreground">{t("pwa.installedBody")}</p>
        ) : (
          <>
            <p className="text-[12px] leading-snug text-muted-foreground">{t("pwa.settingsHint")}</p>
            {canPrompt ? (
              <Button variant="brand" onClick={() => void install()}>
                <Download />
                {t("pwa.install")}
              </Button>
            ) : (
              <ol className="space-y-1.5">
                <li className="flex items-start gap-2 text-[11.5px] leading-snug">
                  <Share className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <span>{ios ? t("pwa.stepIos") : t("pwa.stepAndroid")}</span>
                </li>
                <li className="flex items-start gap-2 text-[11.5px] leading-snug">
                  <Download className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <span>{t("pwa.stepOpen")}</span>
                </li>
              </ol>
            )}
          </>
        )}
        <p className="text-[10.5px] leading-snug text-muted-foreground">{t("pwa.offlineNote")}</p>
      </div>
    </section>
  );
}
