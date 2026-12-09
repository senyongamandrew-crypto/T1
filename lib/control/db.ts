"use client";

/**
 * The console's own database.
 *
 * Deliberately **separate** from `hax_v1`, the merchant database on the same
 * device. Two reasons:
 *
 *   1. Blast radius. A bug in a founder tool must not be able to write to a
 *      shop's books. Different database, different tables, no shared handle.
 *   2. Deployment shape. The console is designed to live on its own subdomain
 *      with its own origin; in this single-origin build the separation is what
 *      makes that move a one-line change rather than a refactor.
 *
 * In production the reads are Postgres (`v_platform_overview`,
 * `fn_platform_tenants()`); here they are a seeded local platform so the console
 * is usable without a server. `lib/control/repository.ts` is the seam.
 */
import Dexie, { type Table } from "dexie";
import type { PlatformConfig } from "@/types/domain";
import type {
  ControlAdmin,
  ControlHealthRow,
  ControlTenant,
  PlatformAction,
  TranslationSuggestion,
} from "@/types/control";

export const CONTROL_DB_NAME = "hax_control";
export const CONTROL_SCHEMA_VERSION = 1;

export const CONTROL_STORES = {
  /** Console operators, mirrored from `platform_admins`. */
  admins: "admin_id, email, role",
  /** The tenant directory, denormalised exactly as `fn_platform_tenants()` returns it. */
  tenants: "business_id, name, status, plan_tier, district, agent_code, [status+plan_tier]",
  /** `system_health_logs` with the business label already joined on. */
  health: "log_id, business_id, severity, created_at, resolved_at, app_version, [severity+created_at]",
  /** `translation_suggestions`. */
  translations: "id, locale, status, created_at, [status+locale]",
  /** `platform_audit_logs`. */
  actions: "id, business_id, action, created_at",
  /** `platform_config` — one row, same id, same shape as the merchant mirror. */
  config: "id",
} satisfies Record<string, string>;

export class ControlDatabase extends Dexie {
  admins!: Table<ControlAdmin, string>;
  tenants!: Table<ControlTenant, string>;
  health!: Table<ControlHealthRow, string>;
  translations!: Table<TranslationSuggestion, string>;
  actions!: Table<PlatformAction, string>;
  config!: Table<PlatformConfig, string>;

  constructor() {
    super(CONTROL_DB_NAME);
    this.version(CONTROL_SCHEMA_VERSION).stores(CONTROL_STORES);
  }
}

let _control: ControlDatabase | null = null;

/** Lazy singleton — never constructed during SSR. */
export function getControlDb(): ControlDatabase {
  if (typeof window === "undefined") {
    throw new Error("getControlDb() is client-only.");
  }
  if (!_control) _control = new ControlDatabase();
  return _control;
}
