import type { Metadata } from "next";
import { ControlGate } from "@/components/control/control-gate";

/**
 * The console is not indexed, not linked from the shop, and not part of the PWA
 * shell. The gate below is the *first* check; `lib/control/repository` repeats it
 * on every read and write, so a hand-typed fetch cannot skip the layout.
 */
export const metadata: Metadata = {
  title: "Platform console",
  robots: { index: false, follow: false, nocache: true },
};

export default function ControlCenterLayout({ children }: { children: React.ReactNode }) {
  return <ControlGate>{children}</ControlGate>;
}
