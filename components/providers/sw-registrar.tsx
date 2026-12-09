"use client";

import * as React from "react";
import { BASE_PATH } from "@/lib/base-path";

/**
 * Registers the offline shell service worker.
 * Production only: in dev, a stale shell would hide HMR updates from the
 * person testing the app.
 *
 * Both the script URL and the scope carry `BASE_PATH`: on a sub-path host
 * (`/T1/`) a worker registered at `/sw.js` would 404, and one scoped to `/`
 * would claim paths the app does not own.
 */
export function ServiceWorkerRegistrar() {
  React.useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") return;

    const onLoad = () => {
      navigator.serviceWorker.register(`${BASE_PATH}/sw.js`, { scope: `${BASE_PATH}/` }).catch((err) => {
        console.warn("[hax] service worker registration failed", err);
      });
    };
    if (document.readyState === "complete") onLoad();
    else window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
  }, []);

  return null;
}
