"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { loadSampleShop } from "@/lib/db/seed";
import { OnboardingWizard } from "./onboarding-wizard";

/**
 * Decides whether the wizard is the only thing on screen.
 *
 * A device with no tenant at all cannot use the app shell, so it is sent here;
 * an owner adding a second shop opens the same wizard from the switcher and
 * keeps the option to walk away.
 */
export function OnboardingPage() {
  const { ready, hasBusiness, refresh } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const [loadingSample, setLoadingSample] = React.useState(false);

  React.useEffect(() => {
    // Once a shop exists and the wizard was not opened deliberately, the app
    // is the better surface.
    if (ready && hasBusiness && typeof window !== "undefined") {
      const deliberate = window.sessionStorage.getItem("hax_onboarding") === "1";
      if (!deliberate) router.replace("/home");
    }
  }, [ready, hasBusiness, router]);

  async function openSample() {
    setLoadingSample(true);
    try {
      await loadSampleShop();
      await refresh();
      window.sessionStorage.removeItem("hax_onboarding");
      router.push("/home");
    } catch (err) {
      toast.error(t("err.localDb"), { description: err instanceof Error ? err.message : undefined });
    } finally {
      setLoadingSample(false);
    }
  }

  return (
    <div className="min-h-dvh bg-background">
      <OnboardingWizard firstRun={ready && !hasBusiness} />
      {ready && !hasBusiness ? (
        <div className="mx-auto max-w-md px-4 pb-10 text-center">
          <button
            type="button"
            onClick={openSample}
            disabled={loadingSample}
            className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50"
          >
            <Sparkles className="size-3.5" />
            {t("ob.sampleData")}
          </button>
          <p className="mx-auto mt-1 max-w-[19rem] text-[10px] leading-snug text-muted-foreground/80">
            {t("ob.sampleDataHint")}
          </p>
        </div>
      ) : null}
    </div>
  );
}
