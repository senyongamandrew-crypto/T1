import type { Metadata } from "next";
import { ChooseBusinessScreen } from "@/features/workspace/choose-business-screen";

export const metadata: Metadata = { title: "Choose a business" };

/**
 * The launch chooser: no shell, no nav — one question before any workspace.
 *
 * Reached on startup when this login runs more than one business (the shell
 * decides), and any time from the header's business menu or the account sheet.
 */
export default function ChooseRoute() {
  return <ChooseBusinessScreen />;
}
