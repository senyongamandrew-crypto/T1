/**
 * Entry point.
 *
 * Chooses an adapter, builds the store, mounts the UI. That is the entire boot
 * sequence — there is no router to configure, no provider tree, no hydration.
 */
import "./styles.css";
import { demoRoster, LocalAdapter } from "./data/local";
import { HttpAdapter, adapterConfigFromWindow } from "./data/http";
import { HubStore } from "./state/store";
import { mount } from "./ui/app";

const root = document.getElementById("hub-root");
if (!root) throw new Error("Hub root element is missing.");

const config = adapterConfigFromWindow();
const adapter = config.mode === "http" ? new HttpAdapter(config) : new LocalAdapter();
const store = new HubStore(adapter);

mount(root, store, {
  // The demo roster is shown only in local mode; a real deployment learns the
  // operators from the server after sign-in, never from the bundle.
  roster: adapter.mode === "local" ? demoRoster() : [],
});

// A stale tab holding an old bundle is the usual source of "the button does
// nothing". Say so instead of failing silently.
window.addEventListener("error", (event) => {
  console.error("[hub]", event.error ?? event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  console.error("[hub] unhandled", event.reason);
});
