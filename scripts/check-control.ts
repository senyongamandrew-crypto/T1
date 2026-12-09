/**
 * The private console, checked where a demo cannot see it.
 *
 * A super-admin surface fails in three quiet ways, and each one is a section:
 *
 *   1. **SQL** — a console query that forgot `platform_admins`, or an admin RPC
 *      that any authenticated shop could call. Every console object is checked
 *      for its gate, and the tenant directory is checked for customer columns it
 *      must not return.
 *   2. **The door** — the route is behind the gate in the layout *and* the
 *      repository refuses an anonymous or read-only caller, so a hand-typed fetch
 *      is no better than a hand-typed URL. The console also keeps its own
 *      database, so it can never be a lens into a merchant's Dexie store.
 *   3. **The work** — seeded tenants are governed for real: a trial extends, a
 *      suspension needs a reason, every accepted write leaves an audit row.
 *
 *   npx tsx scripts/check-control.ts
 */
import fs from "node:fs";
import path from "node:path";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

(globalThis as any).indexedDB = indexedDB;
(globalThis as any).IDBKeyRange = IDBKeyRange;
(globalThis as any).window = globalThis;
const memory = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k),
};
(globalThis as any).crypto ??= { randomUUID: () => "00000000-0000-4000-8000-000000000000" };

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 58 - name.length))}`);
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

async function main() {
  /* ------------------------------------------------------------------ 1 · SQL */
  section("The migration");
  const sql = read("supabase/migrations/0011_control_center.sql");
  const normalized = sql.replace(/\r/g, "");

  for (const table of ["platform_audit_logs", "translation_suggestions"]) {
    ok(`table ${table} exists`, new RegExp(`create table if not exists ${table}\\b`).test(normalized));
    ok(
      `${table} has RLS on`,
      new RegExp(`alter table ${table}\\s+enable row level security`).test(normalized),
    );
  }
  ok("the audit log is append-only", /platform_audit_immutable/.test(normalized) && /append-only/.test(normalized));
  ok("translation review has its own state machine", /create type translation_state as enum/.test(normalized));

  const rpcs = [
    "fn_whoami_platform_admin",
    "fn_platform_audit",
    "fn_platform_tenants",
    "fn_admin_extend_trial",
    "fn_admin_top_up_sms",
    "fn_admin_record_renewal",
    "fn_admin_suspend_business",
    "fn_admin_reactivate_business",
    "fn_admin_review_translation",
  ];
  for (const fn of rpcs) {
    ok(`rpc ${fn}()`, new RegExp(`create or replace function public\\.${fn}\\(`).test(normalized));
  }

  for (const view of ["v_platform_overview", "v_platform_health", "v_platform_agents"]) {
    ok(`view ${view} exists`, new RegExp(`create or replace view ${view}\\b`).test(normalized));
  }

  // Every admin RPC must verify the caller inside its own body. A function that
  // reads `businesses` without this is a public read of every tenant.
  // Two exceptions, both by design: `fn_whoami_platform_admin()` *is* the check,
  // and `fn_platform_audit()` verifies by selecting the admin row it stamps.
  const selfGated = ["fn_whoami_platform_admin", "fn_platform_audit"];
  ok(
    "the audit writer takes its identity from platform_admins",
    /from platform_admins where user_id = auth\.uid\(\) and is_active/.test(normalized),
  );
  const ungated = rpcs.filter((fn) => {
    if (selfGated.includes(fn)) return false;
    const from = normalized.indexOf(`function public.${fn}(`);
    if (from < 0) return true;
    const body = normalized.slice(from, normalized.indexOf("$$;", normalized.indexOf("as $$", from)) + 3);
    return !/is_platform_(admin|operator)\(\)/.test(body);
  });
  ok("every admin RPC re-checks platform_admins", ungated.length === 0, ungated.join(", ") || `${rpcs.length} gated`);
  ok(
    "the console objects are closed to anon",
    /revoke\s+all\s+on\s+platform_audit_logs\s+from\s+anon/i.test(normalized) &&
      /revoke\s+all\s+on\s+translation_suggestions\s+from\s+anon/i.test(normalized),
  );

  const tenantStart = normalized.indexOf("function public.fn_platform_tenants(");
  const tenantBody = normalized.slice(
    tenantStart,
    normalized.indexOf("$$;", normalized.indexOf("as $$", tenantStart)) + 3,
  );
  ok("the tenant directory returns no customer identities", !/from\s+customers|customer_name|customer_phone/.test(tenantBody));
  ok("the tenant directory returns no ebanja balances", !/credit_entries/.test(tenantBody));
  ok("the tenant directory carries the agent code", /onboarded_by_agent_code/.test(tenantBody));

  ok("a trial may only be extended by 7, 14 or 30 days", /in\s*\(\s*7\s*,\s*14\s*,\s*30\s*\)/i.test(normalized));
  ok("a suspension needs a written reason", /length\(\s*(?:btrim|trim)\(\s*p_reason\s*\)\s*\)\s*<\s*8/.test(normalized));
  ok("a MoMo renewal needs a transaction id", /provider_tx_id/.test(normalized));

  /* ---------------------------------------------------------------- 2 · code */
  section("The door");
  const layout = read("app/control-center/layout.tsx");
  const page = read("app/control-center/page.tsx");
  ok("the route is the only way in", /ControlGate/.test(layout), "layout wraps the console");
  ok("the page renders the console screen", /features\/control\/control-screen/.test(page));
  ok("the console is noindex", /robots/.test(layout) && /index:\s*false/.test(layout));
  ok("crawlers are told to stay out", /disallow: \["\/control-center"\]/.test(read("app/robots.ts")));

  const repo = read("lib/control/repository.ts");
  const adminChecks = (repo.match(/requireAdmin\(\)|requireOperator\(\)/g) ?? []).length;
  ok("every repository query goes through the gate", adminChecks >= 15, `${adminChecks} call sites`);
  ok("writes are refused to moderators", /role === "moderator"[\s\S]{0,60}NotPlatformOperatorError/.test(repo));
  ok("every write leaves an audit row", (repo.match(/await audit\(/g) ?? []).length >= 8);

  const controlDb = read("lib/control/db.ts");
  ok("the console has its own database", /hax_control/.test(controlDb));
  ok("…and never borrows the merchant database", !/from "@\/lib\/db"|getDb\(\)/.test(controlDb));
  const merchantImports = (repo.match(/from "@\/lib\/db"/g) ?? []).length;
  ok("only the documented mirror touches the merchant database", merchantImports === 1);

  const ui = fs
    .readdirSync("features/control")
    .filter((file) => file.endsWith(".tsx") || file.endsWith(".ts"))
    .map((file) => `features/control/${file}`);
  const uiSource = ui.map(read).join("\n");
  ok("the console renders no customer tables", !/from\s+customers|credit_entries|customer_phone/.test(uiSource));
  ok("the console never prints a raw error code", !/platform:suspended/.test(uiSource));

  const en = JSON.parse(read("locales/en.json")) as Record<string, string>;
  const lg = JSON.parse(read("locales/lg.json")) as Record<string, string>;
  const controlKeys = Object.keys(en).filter((key) => key.startsWith("control."));
  ok("the console is translated in English", controlKeys.length >= 200, `${controlKeys.length} keys`);
  ok("…and in Luganda", controlKeys.every((key) => typeof lg[key] === "string" && lg[key].length > 0));
  const used = new Set(
    Array.from(uiSource.matchAll(/"control\.[A-Za-z0-9_.]+"/g)).map((match) => match[0].slice(1, -1)),
  );
  const missing = Array.from(used).filter((key) => !(key in en));
  ok("every key the console asks for exists", missing.length === 0, missing.join(", ") || `${used.size} used`);

  /* ------------------------------------------------------------- 3 · runtime */
  section("The work");
  const control = await import("../lib/control/repository.ts");
  await control.signInControlAdmin("adm_founder");
  const tenants = await control.listTenants();
  const overview = await control.getOverview();
  ok("the directory lists every seeded business", tenants.length >= 15, `${tenants.length} tenants`);
  ok("the overview counts them the same way", overview.businesses_total === tenants.length);
  ok("the directory carries no customer fields", tenants.every((t) => !("customer_name" in t) && !("credit_balance" in t)));

  const atRisk = tenants.find((tenant) => tenant.status === "past_due") ?? tenants[0];
  const before = atRisk.sms_credits;
  const topped = await control.topUpSms(atRisk.business_id, 100, "Support goodwill after a failed sync");
  ok("a top-up lands on the tenant", topped.sms_credits === before + 100);

  let reasonRefused = false;
  try {
    await control.suspendTenant(atRisk.business_id, "no");
  } catch (err) {
    reasonRefused = err instanceof control.ControlValidationError;
  }
  ok("a one-word suspension is refused", reasonRefused);

  const extended = await control.extendTrial(atRisk.business_id, 7, "Owner asked for one more week");
  ok("the trial extension is written", Boolean(extended.trial_ends_at));

  const actions = await control.listActions(50);
  ok("every action is attributable", actions.length >= 3 && actions.every((a) => a.admin_name.length > 0));
  ok("the reasons survive the round trip", actions.some((a) => /goodwill|week/.test(a.reason ?? "")));

  await control.signInControlAdmin("adm_moderator");
  let moderatorBlocked = false;
  try {
    await control.extendTrial(atRisk.business_id, 7);
  } catch (err) {
    moderatorBlocked = err instanceof control.NotPlatformOperatorError;
  }
  ok("a moderator cannot write, even with the session key", moderatorBlocked);

  await control.signOutControlAdmin();
  let anonymousBlocked = false;
  try {
    await control.listActions();
  } catch (err) {
    anonymousBlocked = err instanceof control.NotPlatformAdminError;
  }
  ok("a signed-out console reads nothing", anonymousBlocked);

  // Malformed values must be refused before they reach a phone.
  await control.signInControlAdmin("adm_support");
  let versionRefused = false;
  try {
    await control.updateControlConfig({ min_supported_app_version: "v1" }, "typo");
  } catch (err) {
    versionRefused = err instanceof control.ControlValidationError;
  }
  ok("a malformed minimum version is refused", versionRefused);

  const config = await control.updateControlConfig({ maintenance_mode: false }, "Checked by the console guard");
  ok("maintenance is off after the check", config.maintenance_mode === false);

  console.log(
    `\n${failures === 0 ? "✅ control OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
      `2 tables · ${rpcs.length} RPCs · 3 views · ${tenants.length} tenants · ${actions.length} audited actions`,
  );
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("❌ control check crashed", err);
  process.exitCode = 1;
});
