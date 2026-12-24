/**
 * The seam between the Hub's screens and wherever the truth lives.
 *
 * Two implementations ship:
 *
 *   LocalAdapter — localStorage, seeded on first load, works offline with no
 *                  server. This is what the demo runs on.
 *   HttpAdapter  — the same interface over REST, for a real deployment.
 *
 * A screen never calls `fetch` or touches storage. It dispatches a command to the
 * store, the store asks the adapter, and the adapter either applies the command
 * locally or posts it. Swapping them is a one-line change in `main.ts` (or
 * `HAX_HUB_API` in the environment), and nothing above this file moves.
 */
import type { Session } from "../types";
import type { Applied, HubCommand, HubData } from "../core/commands";

export type Snapshot = {
  data: HubData;
  session: Session | null;
};

export type SignInResult = {
  session: Session;
  data: HubData;
};

export interface HubAdapter {
  readonly mode: "local" | "http";
  /** Shown in the footer of the sign-in card and the settings drawer. */
  readonly label: string;
  /** Everything the Hub needs to draw its first frame. */
  load(): Promise<Snapshot>;
  signIn(pin: string): Promise<SignInResult>;
  signOut(): Promise<void>;
  /** Applies one command and resolves with the new data plus its audit rows. */
  run(command: HubCommand): Promise<Applied & { data: HubData }>;
  /** Demo affordance: local only. */
  reset?: () => Promise<Snapshot>;
  /** Present when an adapter can tell that its writes are not surviving. */
  readonly storageBlocked?: boolean;
}

export type AdapterConfig =
  | { mode: "local" }
  | {
      mode: "http";
      baseUrl: string;
      /** Cookie session vs bearer token; the Hub supports both. */
      auth: "cookie" | "bearer";
      token?: string;
    };

export const HTTP_TIMEOUT_MS = 12_000;
