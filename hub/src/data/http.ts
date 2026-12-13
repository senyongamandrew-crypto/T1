/**
 * The Hub talking to a real backend.
 *
 * The endpoints are the smallest set that can carry every screen:
 *
 *   GET    /state              → { data, session }
 *   POST   /session   { pin }  → { session, data }
 *   DELETE /session            → 204
 *   POST   /commands { command } → { data, audit, message, result? }
 *
 * Everything is JSON over HTTPS. Sessions are an HttpOnly cookie by default;
 * `bearer` is there for terminals and for services that cannot hold cookies.
 * Errors come back as `{ error: string }` and are shown to the operator verbatim,
 * because "suspended" and "already suspended" are different sentences to a
 * support agent on a call.
 */
import { HubError, type Applied, type HubCommand, type HubData } from "../core/commands";
import type { Session } from "../types";
import { HTTP_TIMEOUT_MS, type AdapterConfig, type HubAdapter, type SignInResult, type Snapshot } from "./adapter";

type HttpConfig = Extract<AdapterConfig, { mode: "http" }>;

export class HttpAdapter implements HubAdapter {
  readonly mode = "http" as const;
  readonly label: string;

  constructor(private readonly config: HttpConfig) {
    this.label = `Connected to ${config.baseUrl}`;
  }

  async load(): Promise<Snapshot> {
    return this.request<Snapshot>("GET", "/state");
  }

  async signIn(pin: string): Promise<SignInResult> {
    return this.request<SignInResult>("POST", "/session", { pin });
  }

  async signOut(): Promise<void> {
    await this.request<null>("DELETE", "/session");
  }

  async run(command: HubCommand): Promise<Applied & { data: HubData }> {
    return this.request<Applied & { data: HubData }>("POST", "/commands", { command });
  }

  private headers(): HeadersInit {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.config.auth === "bearer" && this.config.token) {
      headers.authorization = `Bearer ${this.config.token}`;
    }
    return headers;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const base = this.config.baseUrl.replace(/\/$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: this.headers(),
        credentials: this.config.auth === "cookie" ? "include" : "same-origin",
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      const aborted = error instanceof DOMException && error.name === "AbortError";
      throw new HubError(
        aborted
          ? "The Hub server did not answer in 12 seconds. Check the connection and try again."
          : `Cannot reach the Hub server at ${base}. It may be down, or the URL may be wrong.`,
      );
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 204) return undefined as T;

    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }

    if (!response.ok) {
      if (response.status === 401) {
        throw new HubError(
          (payload as { error?: string } | null)?.error ??
            "Your session expired. Sign in again — the server did not recognise the cookie.",
        );
      }
      throw new HubError(
        (payload as { error?: string } | null)?.error ??
          `The server refused the request (HTTP ${response.status}).`,
      );
    }

    if (payload === null) throw new HubError("The server answered with something that is not JSON.");
    return payload as T;
  }
}

/**
 * Which adapter to build.
 *
 * `hax.hub.config.js` on the deployment server (or a `?api=` query parameter for
 * a one-off) can point the Hub at a backend without a rebuild:
 *
 *   window.HAX_HUB_API = { baseUrl: "https://hub-api.hax.ug", auth: "cookie" };
 */
export function adapterConfigFromWindow(): AdapterConfig {
  const w = window as Window & {
    HAX_HUB_API?: { baseUrl?: string; auth?: "cookie" | "bearer"; token?: string };
  };
  const url = new URL(window.location.href);
  const override = url.searchParams.get("api");
  if (override) return { mode: "http", baseUrl: override, auth: "cookie" };
  if (w.HAX_HUB_API?.baseUrl) {
    return {
      mode: "http",
      baseUrl: w.HAX_HUB_API.baseUrl,
      auth: w.HAX_HUB_API.auth ?? "cookie",
      token: w.HAX_HUB_API.token,
    };
  }
  return { mode: "local" };
}

export type { Session };
