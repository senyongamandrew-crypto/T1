/**
 * The offline Hub: everything in `localStorage`, seeded from `core/seed.ts`.
 *
 * This adapter is deliberately not a mock that returns canned answers. It runs
 * the same `applyCommand` the server would, persists the result, and keeps the
 * audit rows that command produced. Point `HttpAdapter` at a backend and the
 * behaviour above the adapter does not change at all.
 */
import type { AuditEntry, Operator, Session } from "../types";
import { applyCommand, HubError, type Applied, type HubCommand, type HubData } from "../core/commands";
import {
  AUDIT,
  DEMO_PINS,
  EVENTS,
  OPERATORS,
  PLANS,
  PLATFORM_MAINTENANCE,
  RELEASES,
  TENANTS,
  seedHealth,
} from "../core/seed";
import type { HubAdapter, SignInResult, Snapshot } from "./adapter";

const STORE_KEY = "hax.hub.store@1";
const SESSION_KEY = "hax.hub.session@1";
const FAIL_KEY = "hax.hub.authfail@1";

export function seedData(): HubData {
  const tenants = TENANTS.map((t) => ({ ...t }));
  return {
    operators: OPERATORS.map((o) => ({ ...o })),
    plans: PLANS.map((p) => ({ ...p })),
    tenants,
    platform: { ...PLATFORM_MAINTENANCE },
    health: seedHealth(tenants),
    events: EVENTS.map((e) => ({ ...e })),
    audit: AUDIT.map((a) => ({ ...a })),
    releases: RELEASES.map((r) => ({ ...r })),
  };
}

function readJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // A full or blocked storage should be loud: the operator's change would be
    // lost, and silently pretending otherwise is how data gets re-entered twice.
    throw new HubError(
      "This browser refused to save the change (storage full or blocked). Free some space or use a normal window, then try again.",
    );
  }
}

/**
 * Keep the newest health sample per tenant's bucket, capped so a long session
 * does not grow storage without bound. Six hours at 5-minute samples.
 */
function trimHealth(data: HubData): HubData {
  const cutoff = Date.now() - 6 * 3_600_000;
  const health = data.health.filter((h) => new Date(h.at).getTime() >= cutoff);
  return { ...data, health: health.length ? health : data.health.slice(-20) };
}

const MAX_AUDIT = 2_000;

export class LocalAdapter implements HubAdapter {
  readonly mode = "local" as const;
  readonly label = "Local demo store — changes live in this browser";

  private data: HubData = seedData();

  async load(): Promise<Snapshot> {
    const stored = readJson<HubData>(STORE_KEY);
    this.data = stored ?? seedData();
    if (!stored) this.persist();
    return { data: this.data, session: readJson<Session>(SESSION_KEY) };
  }

  async signIn(pin: string): Promise<SignInResult> {
    const attempts = readJson<{ count: number; until: number }>(FAIL_KEY);
    if (attempts && attempts.until > Date.now()) {
      const wait = Math.ceil((attempts.until - Date.now()) / 1000);
      throw new HubError(`Too many wrong PINs. Try again in ${wait} second${wait === 1 ? "" : "s"}.`);
    }
    const clean = pin.replace(/\D/g, "");
    const operator = this.data.operators.find((o) => DEMO_PINS[o.id] === clean);
    if (!operator) {
      const count = (attempts?.count ?? 0) + 1;
      writeJson(FAIL_KEY, { count, until: count >= 5 ? Date.now() + 15_000 : 0 });
      throw new HubError(
        count >= 5 ? "Five wrong PINs. The keypad is locked for 15 seconds." : "That PIN is not recognised.",
      );
    }
    window.localStorage.removeItem(FAIL_KEY);

    const now = new Date();
    const session: Session = {
      operatorId: operator.id,
      name: operator.name,
      email: operator.email,
      role: operator.role,
      startedAt: now.toISOString(),
    };

    this.data = {
      ...this.data,
      operators: this.data.operators.map((o) =>
        o.id === operator.id ? { ...o, lastSeenAt: now.toISOString() } : o,
      ),
      audit: [
        {
          id: `au-${now.getTime().toString(36)}`,
          at: now.toISOString(),
          action: "operator.signin" as const,
          operatorId: operator.id,
          operatorName: operator.name,
          operatorRole: operator.role,
          scope: "platform" as const,
          tenantId: null,
          tenantName: null,
          entity: "session",
          summary: `${operator.name} signed in as ${operator.role}`,
          before: null,
          after: { role: operator.role },
        },
        ...this.data.audit,
      ].slice(0, MAX_AUDIT),
    };

    writeJson(SESSION_KEY, session);
    this.persist();
    return { session, data: this.data };
  }

  async signOut(): Promise<void> {
    const session = readJson<Session>(SESSION_KEY);
    window.localStorage.removeItem(SESSION_KEY);
    if (!session) return;
    const operator = this.operatorOf(session.operatorId);
    if (!operator) return;
    const now = new Date();
    this.data = {
      ...this.data,
      audit: [
        {
          id: `au-${now.getTime().toString(36)}`,
          at: now.toISOString(),
          action: "operator.signout" as const,
          operatorId: operator.id,
          operatorName: operator.name,
          operatorRole: operator.role,
          scope: "platform",
          tenantId: null,
          tenantName: null,
          entity: "session",
          summary: `${operator.name} signed out`,
          before: null,
          after: null,
        } satisfies AuditEntry,
        ...this.data.audit,
      ],
    };
    this.persist();
  }

  async run(command: HubCommand): Promise<Applied & { data: HubData }> {
    const session = readJson<Session>(SESSION_KEY);
    if (!session) throw new HubError("Your session ended. Sign in again to continue.");
    const operator = this.operatorOf(session.operatorId);
    if (!operator) throw new HubError("That operator no longer exists.");

    const applied = applyCommand(this.data, operator, command);
    const next: HubData = {
      ...trimHealth(applied.data),
      audit: [...applied.audit, ...applied.data.audit].slice(0, MAX_AUDIT),
    };
    this.data = next;
    this.persist();
    return { ...applied, data: next };
  }

  async reset(): Promise<Snapshot> {
    window.localStorage.removeItem(STORE_KEY);
    this.data = seedData();
    this.persist();
    return { data: this.data, session: readJson<Session>(SESSION_KEY) };
  }

  private operatorOf(id: string): Operator | null {
    return this.data.operators.find((o) => o.id === id) ?? null;
  }

  private persist(): void {
    writeJson(STORE_KEY, this.data);
  }
}

/** Used by the sign-in screen to explain who can do what without a round trip. */
export function demoRoster(): { role: Operator["role"]; name: string; pin: string }[] {
  return OPERATORS.map((o) => ({ role: o.role, name: o.name, pin: DEMO_PINS[o.id] ?? "----" }));
}
