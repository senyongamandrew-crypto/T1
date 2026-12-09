"use client";

/**
 * Where a language choice lives.
 *
 * Three places, on purpose:
 *   · cookie  — the server can read it before the first paint,
 *   · localStorage — instant, survives a reload, and the pack cache lives here,
 *   · the offline database — so a shop that re-installs the PWA, or signs in on
 *     a second phone after syncing, gets the language it picked. It rides the
 *     normal outbox, so it reaches Postgres the same way every other write does.
 *
 * A language is a preference, not a financial event: it writes no audit row.
 */

import { getDb, getMeta, setMeta } from "./index";
import { isLocaleCode, type LocaleCode } from "@/locales/languages";
import { SESSION_META_KEY, type DemoSession } from "./seed";
import { newId } from "@/lib/utils";
import type { Business, UserRoleRecord } from "@/types/domain";

const nowIso = () => new Date().toISOString();

function outbox(business_id: string, entity: string, entity_id: string, payload: unknown) {
  return {
    id: newId("op"),
    business_id,
    entity,
    entity_id,
    op: "upsert" as const,
    payload,
    status: "pending" as const,
    attempts: 0,
    last_error: null,
    created_at: nowIso(),
    synced_at: null,
  };
}

/** The last language this shop (or this person) chose, from the offline DB. */
export async function readLocaleFromDb(): Promise<LocaleCode | null> {
  try {
    const db = getDb();
    // A device-level choice first: it exists before any business does, so the
    // language picked on the onboarding screen survives a reload.
    const deviceWide = await getMeta<string>("locale");
    if (isLocaleCode(deviceWide)) return deviceWide;

    const session = await getMeta<DemoSession>(SESSION_META_KEY);
    if (session?.user_role_id) {
      const staff = await db.users_roles.get(session.user_role_id);
      if (isLocaleCode(staff?.locale)) return staff.locale;
    }
    // Fall back to the active tenant's default, never to "whatever business
    // happens to be first in the database".
    const business = session?.business_id ? await db.businesses.get(session.business_id) : null;
    const fromBusiness = business?.settings?.locale;
    if (isLocaleCode(fromBusiness)) return fromBusiness;
    return null;
  } catch {
    // No database yet (first paint before seeding) — the cookie still works.
    return null;
  }
}

/**
 * Mirrors the choice into `users_roles.locale` (the person) and
 * `businesses.settings.locale` (the shop's default for new staff).
 */
export async function saveLocalePreference(locale: LocaleCode): Promise<void> {
  try {
    const db = getDb();
    // The device remembers first: /onboarding has no tenant yet, and a language
    // choice that evaporates on reload is exactly the bug this prevents.
    await setMeta("locale", locale);

    const session = await getMeta<DemoSession>(SESSION_META_KEY);
    if (!session?.business_id) return;
    const business = await db.businesses.get(session.business_id);
    if (!business) return;

    const at = nowIso();
    const updatedBusiness: Business = {
      ...business,
      settings: { ...business.settings, locale },
      updated_at: at,
    };

    const staffRow = session?.user_role_id ? await db.users_roles.get(session.user_role_id) : null;
    const updatedStaff: UserRoleRecord | null = staffRow
      ? { ...staffRow, locale, updated_at: at, sync_status: "pending" }
      : null;

    await db.transaction("rw", db.businesses, db.users_roles, db.outbox, async () => {
      await db.businesses.put(updatedBusiness);
      await db.outbox.add(outbox(business.id, "businesses", business.id, updatedBusiness));
      if (updatedStaff) {
        await db.users_roles.put(updatedStaff);
        await db.outbox.add(outbox(business.id, "users_roles", updatedStaff.id, updatedStaff));
      }
    });

    await setMeta("locale", locale);
  } catch {
    // Preference writes must never break a tap.
  }
}
