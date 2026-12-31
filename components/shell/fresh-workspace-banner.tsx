"use client";

/**
 * The label on the sandbox.
 *
 * A fresh workspace looks exactly like a real one — same screens, same empty
 * wizard — and that is precisely why it needs a stripe that says which database
 * this tab is on. Without it, a shopkeeper who opened `/fresh` to look at a
 * different trade would start typing real stock into a sandbox, or worse, believe
 * their books had been wiped.
 *
 * It also carries the way home: leaving the workspace and reloading, which lands
 * on the shop's own books exactly as they were.
 */

import * as React from "react";
import { ArrowLeft, FlaskConical } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { withBasePath } from "@/lib/base-path";
import { isFreshWorkspace, leaveFreshWorkspace } from "@/lib/db/workspace";

export function FreshWorkspaceBanner() {
  const { t } = useI18n();
  // Read after mount: the server has no session storage and must not guess.
  const [fresh, setFresh] = React.useState(false);

  React.useEffect(() => setFresh(isFreshWorkspace()), []);

  if (!fresh) return null;

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-warning/40 bg-warning/10 px-3 py-1.5">
      <FlaskConical className="size-3.5 shrink-0 text-warning" aria-hidden />
      <p className="min-w-0 flex-1 text-[11px] leading-snug">
        <span className="font-bold">{t("fresh.banner")}</span>{" "}
        <span className="text-muted-foreground">{t("fresh.bannerHint")}</span>
      </p>
      <button
        type="button"
        onClick={() => {
          leaveFreshWorkspace();
          // A full load: the database singleton is built once per page load.
          window.location.assign(withBasePath("/home"));
        }}
        className="inline-flex items-center gap-1 rounded-md border bg-card px-2 py-1 text-[10.5px] font-semibold"
      >
        <ArrowLeft className="size-3" aria-hidden />
        {t("fresh.exit")}
      </button>
    </div>
  );
}
