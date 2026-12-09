"use client";

import * as React from "react";
import { ThemeProvider as NextThemesProvider } from "next-themes";

const OUTDOOR_KEY = "hax_outdoor";

type OutdoorCtx = {
  outdoor: boolean;
  toggleOutdoor: () => void;
  setOutdoor: (v: boolean) => void;
};

const OutdoorContext = React.createContext<OutdoorCtx | null>(null);

/**
 * Two-axis theming:
 *   next-themes  -> class="dark" on <html>
 *   OutdoorContext -> class="outdoor" on <html> (sunlight contrast mode)
 * Both are persisted locally so a shop phone keeps its setting offline.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="light"
      enableSystem
      disableTransitionOnChange
      storageKey="hax_theme"
    >
      <OutdoorProvider>{children}</OutdoorProvider>
    </NextThemesProvider>
  );
}

function OutdoorProvider({ children }: { children: React.ReactNode }) {
  const [outdoor, setOutdoorState] = React.useState(false);

  React.useEffect(() => {
    try {
      const stored = window.localStorage.getItem(OUTDOOR_KEY) === "1";
      setOutdoorState(stored);
      document.documentElement.classList.toggle("outdoor", stored);
    } catch {
      /* ignore */
    }
  }, []);

  const setOutdoor = React.useCallback((v: boolean) => {
    setOutdoorState(v);
    document.documentElement.classList.toggle("outdoor", v);
    try {
      window.localStorage.setItem(OUTDOOR_KEY, v ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, []);

  const value = React.useMemo<OutdoorCtx>(
    () => ({ outdoor, setOutdoor, toggleOutdoor: () => setOutdoor(!outdoor) }),
    [outdoor, setOutdoor],
  );

  return <OutdoorContext.Provider value={value}>{children}</OutdoorContext.Provider>;
}

export function useOutdoor() {
  const ctx = React.useContext(OutdoorContext);
  if (!ctx) throw new Error("useOutdoor must be used inside <ThemeProvider>");
  return ctx;
}
