/**
 * Multi-tenant isolation checks.
 *
 * There is no browser here, so this file answers the questions a browser test
 * would ask, but by construction:
 *
 *   1. Does every local store carry the tenant key it needs?
 *   2. Can two businesses coexist in one IndexedDB without bleeding into each
 *      other's products, sales, customers or audit trail?
 *   3. Does the SQL enforce the same boundary (RLS + tenant guard trigger)?
 *   4. Do the roles nest the way the brief says (Cashier ⊂ Manager ⊂ Owner)?
 *   5. Is any demo branding hardcoded into the UI?
 *   6. Can a device with no shop skip onboarding?
 */
import { indexedDB, IDBKeyRange } from "fake-indexeddb";
import fs from "node:fs";
import path from "node:path";

(globalThis as any).indexedDB = indexedDB;
(globalThis as any).IDBKeyRange = IDBKeyRange;
(globalThis as any).window = globalThis;
(globalThis as any).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
(globalThis as any).crypto ??= { randomUUID: () => "00000000-0000-4000-8000-000000000000" };

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`✅ ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures += 1;
    console.log(`❌ ${label}${detail ? ` — ${detail}` : ""}`);
  }
  return ok;
}

const ROOT = path.resolve(import.meta.dirname ?? __dirname, "..");

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const rel = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (["node_modules", ".next", "seed"].includes(entry.name)) continue;
        walk(rel);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        out.push(rel);
      }
    }
  };
  walk(dir);
  return out;
}

async function main() {
  console.log("── Local stores ────────────────────────────────────────────────");
  const { STORES } = await import("../lib/db/schema");

  // The tenant root, the client-only queue and the reference tables that are
  // deliberately business-wide (staff can work any branch, a customer is shared
  // by every branch). Everything else must carry BOTH keys.
  /**
   * Global reference data: readable by every shop, written only by migration.
   * It is deliberately NOT tenant-scoped — the category templates are the same
   * five rows for every business on the server.
   */
  const GLOBAL_REFERENCE = new Set(["category_templates"]);

  /**
   * Platform governance (0010_platform.sql): the config is one row for the whole
   * platform, and the billing tables belong to a business but never to a branch —
   * a subscription is paid by the shop, not by a counter. They are mirrored here
   * only so the guardrail works offline; they are not tenant trading rows and
   * every one of them is read through a policy that names the platform helpers.
   */
  const PLATFORM_TABLES = new Set([
    "platform_config",
    "business_subscriptions",
    "subscription_payments",
    "system_health_logs",
  ]);

  const BUSINESS_WIDE = new Set([
    "businesses",
    "branches",
    "meta",
    "outbox",
    "users_roles",
    "devices",
    "categories",
    "products",
    "suppliers",
    "customers",
    "tax_obligations",
    "momo_parsed_messages",
    // A tax rule is the business's registration, not a branch's: the rate a
    // Kamwokya till charges is the same one the Kikuubo till charges, and URA is
    // owed on the business, not on the counter.
    "tax_rules",
    // A core rule hangs on the product, and a product is the business's: the
    // alternator at Nakawa and the one at Kikuubo are the same part with the
    // same deposit. The *entries* are per branch, because money is.
    "core_deposit_rules",
    // A published menu belongs to the shop, not to a counter: the same customer
    // scans the same code whichever till happens to be open, and a campaign is
    // sent once for the business rather than once per branch.
    "public_menus",
    "sms_campaigns",
    "sms_messages",
  ]);

  const missingBusiness: string[] = [];
  const missingBranch: string[] = [];
  for (const [name, spec] of Object.entries(STORES)) {
    if (name === "meta" || name === "businesses") continue;
    if (GLOBAL_REFERENCE.has(name)) continue;
    if (PLATFORM_TABLES.has(name)) continue;
    if (!spec.split(",").map((s) => s.trim()).includes("business_id")) missingBusiness.push(name);
    if (!BUSINESS_WIDE.has(name) && !spec.includes("branch_id") && !spec.includes("sale_id")) {
      missingBranch.push(name);
    }
  }
  check("every store carries business_id", missingBusiness.length === 0, missingBusiness.join(", "));
  check("every transactional store carries branch_id", missingBranch.length === 0, missingBranch.join(", "));

  console.log("\n── Two shops, one device ───────────────────────────────────────");
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const { createBusiness } = await import("../lib/db/onboarding");

  await seedDatabase(true);
  const db = getDb();
  const demo = (await db.businesses.toArray())[0];
  check("a sample shop exists after an explicit seed", Boolean(demo), demo?.name);

  const created = await createBusiness({
    profile: {
      name: "Nakawa Pharmacy",
      ownerName: "Aisha Nabirye",
      category: "pharmacy",
      district: "Kampala",
      phone: "0782111222",
      tin: null,
      logoEmoji: "💊",
      logoUrl: null,
    },
    branch: { name: "Main counter" },
    locale: "lg",
    collection: { method: "mtn_momo", number: "+256782111222", merchantCode: null },
    presets: { expiry: true, batches: true, variants: false, bulk_to_unit: false },
    stock: { mode: "catalog" },
    staff: [{ fullName: "Brian Okello", phone: "0783999888", role: "cashier", pin: "4321" }],
    deviceId: "dev_test_new",
  });

  const pharmacy = await db.businesses.get(created.businessId);
  check("the new tenant exists with its own branding", pharmacy?.name === "Nakawa Pharmacy", pharmacy?.name ?? "missing");
  check("the new tenant starts on a trial plan", pharmacy?.plan_status === "trial" && pharmacy?.plan === "growth");
  check("the new tenant keeps its first branch", (await db.branches.where("business_id").equals(created.businessId).count()) === 1);

  const categoryCount = (await db.categories.where("business_id").equals(created.businessId).toArray()).length;
  check("the new tenant has its own categories only", categoryCount > 0 && categoryCount < 20, `${categoryCount} categories`);

  const demoIds = new Set((await db.products.where("business_id").equals(demo.id).toArray()).map((p) => p.id));
  const pharmacyProducts = await db.products.where("business_id").equals(created.businessId).toArray();
  check(
    "no product leaks between tenants",
    pharmacyProducts.every((p) => !demoIds.has(p.id)) && pharmacyProducts.every((p) => p.business_id === created.businessId),
    `${pharmacyProducts.length} pharmacy products`,
  );

  const pharmacySales = await db.sales.where("business_id").equals(created.businessId).count();
  const demoSales = await db.sales.where("business_id").equals(demo.id).count();
  check("a new shop starts with no sales", pharmacySales === 0, `demo still has ${demoSales}`);

  const pharmacyCustomers = await db.customers.where("business_id").equals(created.businessId).count();
  check("customers are per-tenant", pharmacyCustomers === 0, `${pharmacyCustomers} customers`);

  const pharmacyLedger = await db.customers_credit_ledger.where("business_id").equals(created.businessId).count();
  check("the credit ledger is per-tenant", pharmacyLedger === 0);

  const audits = await db.audit_logs.where("business_id").equals(created.businessId).toArray();
  check("onboarding writes its own audit trail", audits.length > 0, `${audits.length} rows`);
  check(
    "no audit row crosses tenants",
    audits.every((a) => a.business_id === created.businessId && (a.branch_id === null || a.branch_id === created.branchId)),
  );

  const team = await db.users_roles.where("business_id").equals(created.businessId).toArray();
  check(
    "a fresh shop has its owner and only the staff it invited",
    team.length === 2 &&
      team.some((t) => t.role === "owner" && t.full_name === "Aisha Nabirye") &&
      team.some((t) => t.role === "cashier" && t.full_name === "Brian Okello"),
    team.map((t) => `${t.full_name}/${t.role}`).join(", "),
  );
  check(
    "the cashier is pinned to a branch, the owner is not",
    team.find((t) => t.role === "cashier")?.branch_id === created.branchId &&
      team.find((t) => t.role === "owner")?.branch_id === null,
  );

  const queued = await db.outbox.where("business_id").equals(created.businessId).toArray();
  check("every queued op is stamped with its tenant", queued.length > 0 && queued.every((q) => q.business_id === created.businessId), `${queued.length} ops`);

  const devices = await db.devices.where("business_id").equals(demo.id).count();
  const pharmacyDevices = await db.devices.where("business_id").equals(created.businessId).count();
  check("devices belong to one shop each", devices > 0 && pharmacyDevices === 1, `${devices} demo / ${pharmacyDevices} new`);

  console.log("\n── Onboarding gate ─────────────────────────────────────────────");
  const { needsOnboarding, listBusinesses } = await import("../lib/db/onboarding");
  const shops = await listBusinesses();
  check("the switcher lists every shop the device may open", shops.length === 2, shops.map((s) => s.name).join(" · "));
  check("a device with shops does not need onboarding", (await needsOnboarding()) === false);

  console.log("\n── Role nesting ────────────────────────────────────────────────");
  const { PERMISSIONS, ROLE_PERMISSIONS, TAB_ACCESS, ROLE_META, PLAN_META } = await import("../lib/domain");
  const permSet = new Set(PERMISSIONS as readonly string[]);

  const badPerms = Object.values(ROLE_PERMISSIONS).flat().filter((p) => !permSet.has(p));
  check("every role permission exists in the vocabulary", badPerms.length === 0, badPerms.join(", "));

  const cashierNotInManager = ROLE_PERMISSIONS.cashier.filter((p) => !ROLE_PERMISSIONS.manager.includes(p));
  const managerNotInOwner = ROLE_PERMISSIONS.manager.filter((p) => !ROLE_PERMISSIONS.owner.includes(p));
  check("Cashier ⊆ Manager", cashierNotInManager.length === 0, cashierNotInManager.join(", "));
  check("Manager ⊆ Owner", managerNotInOwner.length === 0, managerNotInOwner.join(", "));

  check(
    "a Cashier cannot see profit, tax or settings",
    !ROLE_PERMISSIONS.cashier.includes("report.profit") &&
      !ROLE_PERMISSIONS.cashier.includes("tax.view") &&
      !ROLE_PERMISSIONS.cashier.includes("settings.manage"),
  );
  check(
    "a Cashier can still sell, look up stock and close a shift",
    ["sale.create", "product.view", "stock.view", "shift.close"].every((p) => ROLE_PERMISSIONS.cashier.includes(p as never)),
  );
  check(
    "a Manager sees debtors but not profit",
    ROLE_PERMISSIONS.manager.includes("credit.view") && !ROLE_PERMISSIONS.manager.includes("report.profit"),
  );
  check(
    "every tab maps to a permission the role can hold",
    Object.values(TAB_ACCESS).every((p) => permSet.has(p)),
    Object.entries(TAB_ACCESS).map(([k, v]) => `${k}:${v}`).join(" "),
  );
  check(
    "each role has a label and a description",
    Object.values(ROLE_META).every((m) => Boolean(m.labelKey) && Boolean(m.descKey)),
  );
  check(
    "plan limits are ordered starter < growth < pro",
    PLAN_META.starter.branchLimit === 1 &&
      PLAN_META.growth.branchLimit === 5 &&
      PLAN_META.pro.branchLimit === null,
  );

  console.log("\n── Navigation ──────────────────────────────────────────────────");
  const navSrc = read("components/shell/nav-items.ts");
  const navPerms = [...navSrc.matchAll(/permission:\s*"([a-z.]+)"/g)].map((m) => m[1]);
  check("nav items declare permissions", navPerms.length >= 5, navPerms.join(", "));
  check("every nav permission exists", navPerms.every((p) => permSet.has(p)));
  // Both shells go through `visibleNav`, which ANDs the permission with the
  // shop's modules: a cashier without `sale.create` loses the till, and a kiosk
  // that runs no bench never sees one. Neither shell filters on its own.
  const navShells = ["components/shell/side-nav.tsx", "components/shell/bottom-nav.tsx"];
  check(
    "the nav is filtered by permission, not greyed out",
    navShells.every((f) => read(f).includes("visibleNav(")) &&
      /visibleNav\([\s\S]{0,200}?can\(item\.permission\)/.test(navSrc) &&
      !navShells.some((f) => /NAV_ITEMS\.filter/.test(read(f))),
  );
  check(
    "…and a module the shop does not run hides its entry",
    /item\.modules\s*\|\|\s*item\.modules\.some\(hasModule\)/.test(navSrc),
  );

  console.log("\n── SQL enforcement ─────────────────────────────────────────────");
  const migrations = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .map((f) => read(path.join("supabase/migrations", f)))
    .join("\n");

  const tables = [...migrations.matchAll(/create table (?:if not exists )?(?:public\.)?(\w+)/gi)]
    .map((m) => m[1])
    // auth.* is the Supabase stub schema, not a tenant table.
    .filter((t) => t !== "auth" && t !== "users");
  const rlsEnabled = [...migrations.matchAll(/alter table (\w+)\s+enable row level security/gi)].map((m) => m[1]);
  const unguarded = tables.filter((t) => !rlsEnabled.includes(t));
  check("every SQL table has RLS enabled", unguarded.length === 0, unguarded.join(", "));
  check("RLS is not just enabled, it is used", (migrations.match(/create policy /g) ?? []).length > tables.length);

  const tenancy = read("supabase/migrations/0008_tenancy.sql");
  // 0008 declared the original seven; 0012 adds the four service shapes. The
  // guard only needs to know the enum exists and the first set is intact — the
  // values themselves are checked against the client union in check-categories.
  check(
    "the tenancy migration declares the category enum",
    tenancy.includes("business_category as enum") && tenancy.includes("agro_inputs"),
  );
  check("the tenancy migration adds plans", tenancy.includes("plan_code") && tenancy.includes("plan_status"));
  check("the tenancy migration enforces branch limits", tenancy.includes("enforce_branch_limit"));
  check("the tenancy migration guards every insert with the tenant id", tenancy.includes("guard_business_id"));
  check("the tenancy migration exposes my_businesses()", tenancy.includes("function public.my_businesses()"));
  check("the tenancy migration creates a shop atomically", tenancy.includes("function public.create_business("));
  check("subscriptions are append-only", /subscriptions_immutable/.test(tenancy));

  console.log("\n── No hardcoded branding ───────────────────────────────────────");
  const uiFiles = [
    ...sourceFiles("app"),
    ...sourceFiles("components"),
    ...sourceFiles("features"),
    ...sourceFiles("lib"),
  ].filter((f) => !f.startsWith("lib/db/seed/") && !f.includes("check-"));

  const banned = [
    "Kampala Central General Traders",
    "Kampala Central",
    "Kikuubo Main",
    "Hax shop",
    "+256772401882",
    "0772 401 882",
  ];
  const hits: string[] = [];
  for (const file of uiFiles) {
    const src = read(file);
    for (const needle of banned) {
      if (src.includes(needle)) hits.push(`${file} → ${needle}`);
    }
  }
  check("no demo shop name, phone or branch name in the UI", hits.length === 0, hits.slice(0, 5).join(" | "));

  const receipt = read("features/pos/receipt-dialog.tsx");
  check("the receipt prints the active business name", receipt.includes("business?.name"));
  check("the receipt prints the owner's footer", receipt.includes("receipt_footer"));
  check("the escrow link is tenant-scoped", read("lib/pos/receipt.ts").includes("businessId"));
  check("an SMS reminder uses the shop's own number", read("features/ledgers/kukopa-tab.tsx").includes("settings.collection?.number"));

  console.log("\n── Scoped reads ────────────────────────────────────────────────");
  const hooks = [
    "features/pos/use-pos-data.ts",
    "features/inventory/use-inventory-data.ts",
    "features/ledgers/use-ledgers-data.ts",
    "features/growth/use-growth-data.ts",
    "lib/hooks/use-dashboard-data.ts",
    "lib/hooks/use-shop.ts",
  ];
  const unscoped = hooks.filter((h) => !read(h).includes("business_id"));
  check("every screen hook filters by business_id", unscoped.length === 0, unscoped.join(", "));
  const firstBiz = uiFiles.filter((f) => read(f).includes("businesses.toCollection().first()"));
  check("nothing reads \"the first business in the database\"", firstBiz.length === 0, firstBiz.join(", "));

  console.log(
    failures === 0
      ? "\n✅ tenancy OK — 2 tenants isolated, roles nested, RLS enforced"
      : `\n❌ ${failures} failures`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("❌ tenancy check crashed:", err);
  process.exit(1);
});
