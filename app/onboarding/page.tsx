import type { Metadata } from "next";
import { OnboardingPage } from "@/features/onboarding/onboarding-page";

export const metadata: Metadata = { title: "Set up your business" };

/** Self-service signup: no shell, no nav — one job until the shop exists. */
export default function OnboardingRoute() {
  return <OnboardingPage />;
}
