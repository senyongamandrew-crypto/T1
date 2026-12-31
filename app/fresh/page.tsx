"use client";

/**
 * `/fresh` — ten seconds of a clean app, in a sandbox, without touching a shop.
 *
 * Opening this link puts **this tab** into a separate database, then reloads into
 * the setup wizard. The shop's books are not read, not copied and not cleared;
 * closing the tab puts you back on them. `lib/db/workspace.ts` explains the
 * mechanics; `components/shell/fresh-workspace-banner.tsx` is the way out.
 *
 * The redirect is a full document load on purpose: the local database singleton is
 * built once per page load, so only a real navigation can switch which database is
 * open.
 */

import * as React from "react";
import { FlaskConical } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { withBasePath } from "@/lib/base-path";
import { enterFreshWorkspace } from "@/lib/db/workspace";

export default function FreshRoute() {
  const { t } = useI18n();

  React.useEffect(() => {
    enterFreshWorkspace();
    window.location.replace(withBasePath("/onboarding"));
  }, []);

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-6 text-center">
      <FlaskConical className="size-6 text-muted-foreground" aria-hidden />
      <p className="font-display text-[14px] font-bold">{t("fresh.opening")}</p>
      <p className="max-w-xs text-[11.5px] leading-snug text-muted-foreground">{t("fresh.openingHint")}</p>
    </div>
  );
}
