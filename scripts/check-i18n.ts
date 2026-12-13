/**
 * Localization QA — the part of a ten-language app that cannot be eyeballed.
 *
 * A missing Luganda string used to be a compile error, and that was a good
 * property. With on-demand packs it becomes a runtime fallback instead, which is
 * friendlier but silent, so this script takes over the job:
 *
 *   1. the registry, the loaders and the JSON files must agree,
 *   2. no pack may contain a key English does not have (a typo would otherwise
 *      look translated and never render),
 *   3. no pack may drop a {placeholder} — that is how a receipt prints "UGX ",
 *   4. every key the UI asks for must exist (otherwise the screen shows `t(x)`),
 *   5. the fallback chain must actually work,
 *   6. the coverage number printed in the picker must be true,
 *   7. a few files that used to hardcode English must stay dictionary-driven,
 *   8. the debt vocabulary is Ebanja/Kwewola in every pack — but the stored
 *      identifiers keep their historical spelling so old data still resolves.
 *
 * Usage:
 *   npx tsx scripts/check-i18n.ts                 # verify everything
 *   npx tsx scripts/check-i18n.ts --todo ach      # what to translate next
 *   npx tsx scripts/check-i18n.ts --todo sw --write   # …as a starter JSON
 */
import fs from "node:fs";
import path from "node:path";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 60 - name.length))}`);

const ROOT = process.cwd();
const ARGS = process.argv.slice(2);
const TODO = ARGS.find((a) => a.startsWith("--todo"));
const WRITE = ARGS.includes("--write");
const FRAGMENT_FLOOR = 1; // a pack must translate at least one phrase

async function main() {
  const {
    LANGUAGES, LANGUAGE_BY_CODE, LOCALE_CODES, DEFAULT_LOCALE, FALLBACK_LOCALE, REGIONS,
    isLocaleCode, languageOf, speechLocaleFor, REGION_LABEL_KEY,
  } = await import("../locales/languages");
  const {
    REFERENCE, REFERENCE_KEYS, PACK_LOADERS, loadDictionary, peekDictionary, coverageOf,
    missingKeys, clearPackCache, forgetPack,
  } = await import("../lib/i18n/dictionaries");
  const { translate, hasSamePlaceholders, placeholdersOf } = await import("../lib/i18n");
  type TranslationKey = keyof typeof REFERENCE;
  /** Untyped view of English, so the audit can index with a plain string. */
  const EN: Record<string, string> = REFERENCE as Record<string, string>;

  /* ------------------------------------------------- 1 · the registry */
  section("Registry");
  ok("English and Luganda lead the registry", LOCALE_CODES[0] === "en" && LOCALE_CODES[1] === "lg");
  ok("every locale code is unique", new Set(LOCALE_CODES).size === LOCALE_CODES.length);
  ok("registry has a loader for every language", LOCALE_CODES.every((c) => typeof PACK_LOADERS[c] === "function"));
  ok(
    "no orphan loaders",
    Object.keys(PACK_LOADERS).every((c) => (LOCALE_CODES as readonly string[]).includes(c)),
  );
  ok("English is the fallback", DEFAULT_LOCALE === "en" && FALLBACK_LOCALE === "en");
  ok(
    "every language declares a known region",
    LANGUAGES.every((l) => (REGIONS as readonly string[]).includes(l.region)),
  );
  ok("every region heading is translatable", REGIONS.every((r) => !!EN[REGION_LABEL_KEY[r]]));
  ok(
    "codes look like language tags",
    LOCALE_CODES.every((c) => /^[a-z]{2,3}$/.test(c)),
    LOCALE_CODES.join(" "),
  );
  ok(
    "every language has an Intl tag",
    LANGUAGES.every((l) => /^[a-z]{2,3}(-[A-Za-z]{2})?$/.test(l.intl)),
  );
  ok("unknown codes fall back to English", languageOf("xx").code === "en" && !isLocaleCode("xx"));

  /* --------------------------------------------------- 2 · the packs */
  section("Packs");
  const packs: Record<string, Record<string, string>> = {};
  const referenceSet = new Set(REFERENCE_KEYS);

  for (const code of LOCALE_CODES) {
    const file = path.join(ROOT, "locales", `${code}.json`);
    const exists = fs.existsSync(file);
    ok(`${code}: JSON file exists`, exists, file.replace(ROOT + "/", ""));
    if (!exists) continue;
    let parsed: Record<string, string>;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      ok(`${code}: parses as JSON`, false, String(err));
      continue;
    }
    packs[code] = parsed;

    const unknown = Object.keys(parsed).filter((k) => !referenceSet.has(k as TranslationKey));
    ok(`${code}: only keys English has`, unknown.length === 0, unknown.slice(0, 3).join(", "));

    const empty = Object.entries(parsed).filter(([, v]) => typeof v !== "string" || v.trim() === "");
    ok(`${code}: no empty strings`, empty.length === 0, empty.slice(0, 3).map(([k]) => k).join(", "));

    const broken = Object.entries(parsed).filter(
      ([k, v]) => referenceSet.has(k as TranslationKey) && !hasSamePlaceholders(k as TranslationKey, v),
    );
    ok(
      `${code}: placeholders preserved`,
      broken.length === 0,
      broken.slice(0, 2).map(([k]) => `${k} wants {${placeholdersOf(EN[k]).join("}{")}}`).join(" · "),
    );

    const entries = Object.keys(parsed).length;
    const lang = LANGUAGE_BY_CODE[code];
    // A complete pack derives its count from the reference pack, so the only
    // way it can lie is by declaring a stale number; a draft must declare one.
    ok(
      `${code}: registry key count is truthful`,
      lang.status === "complete" ? lang.keys === undefined || lang.keys === entries : lang.keys === entries,
      lang.keys === undefined ? `derived · ${entries} keys` : `registry ${lang.keys} · file ${entries}`,
    );

    const realCoverage = Math.floor((entries / REFERENCE_KEYS.length) * 100);
    const claimed = coverageOf(code, parsed);
    ok(`${code}: coverage ${realCoverage}% matches the engine`, claimed === realCoverage, `${claimed}%`);

    const same = Object.entries(parsed).filter(([k, v]) => v === EN[k]).length;
    if (code !== "en") {
      ok(
        `${code}: translates at least one phrase`,
        entries - same >= FRAGMENT_FLOOR,
        `${entries} keys · ${same} identical to English`,
      );
    }
  }

  ok("English is complete", Object.keys(packs.en ?? {}).length === REFERENCE_KEYS.length);
  ok("Luganda is complete", (packs.lg ? Object.keys(packs.lg).length : 0) === REFERENCE_KEYS.length);

  /* ------------------------------------------------ 3 · the fallback */
  section("Fallback");
  clearPackCache();
  const xogPack = await loadDictionary("xog");
  ok("loads a regional pack on demand", Object.keys(xogPack).length > 20, `${Object.keys(xogPack).length} keys`);
  const unmapped = missingKeys("xog", xogPack)[0];
  ok(
    "an untranslated key falls back to English, never to the key",
    translate(unmapped, undefined, xogPack) === EN[unmapped],
    `${unmapped} → "${translate(unmapped, undefined, xogPack)}"`,
  );
  ok(
    "an empty pack renders English",
    translate("common.save", undefined, {}) === EN["common.save"],
  );
  const withVars = translate("lang.switched", { lang: "Kiswahili" }, {});
  ok("placeholders are interpolated", withVars.includes("Kiswahili"), withVars);
  ok(
    "a typo'd placeholder is left visible, not silently dropped",
    translate("lang.switched", { wrong: 1 }, {}).includes("{lang}"),
  );
  ok("English itself is never empty", REFERENCE_KEYS.every((k) => (EN[k] ?? "").trim().length > 0));

  /* --------------------------------------------- 4 · the source scan */
  section("Source");
  const source = collectSource(ROOT);
  const literals = new Set<string>();
  for (const text of source.values()) {
    for (const m of text.matchAll(/"([a-z][a-zA-Z]*\.[a-zA-Z0-9_.]+)"/g)) literals.add(m[1]);
    for (const m of text.matchAll(/'([a-z][a-zA-Z]*\.[a-zA-Z0-9_.]+)'/g)) literals.add(m[1]);
  }

  const called = new Set<string>();
  for (const text of source.values()) {
    for (const m of text.matchAll(/\bt\(\s*"([^"]+)"/g)) called.add(m[1]);
    for (const m of text.matchAll(/\bt\(\s*'([^']+)'/g)) called.add(m[1]);
  }
  const missing = [...called].filter((k) => !referenceSet.has(k as TranslationKey));
  ok("every t() literal exists in English", missing.length === 0, missing.slice(0, 5).join(", "));
  ok("the screens call a lot of keys", called.size > 100, `${called.size} literals`);

  // Dead keys are not harmless: every key is a phrase every translator is asked
  // to write. If nothing reads it, it should not be in the pack.
  const unused = REFERENCE_KEYS.filter((k) => !literals.has(k));
  ok(
    "every English key is used by the UI",
    unused.length === 0,
    `${REFERENCE_KEYS.length - unused.length}/${REFERENCE_KEYS.length} used` +
      (unused.length ? ` · dead: ${unused.join(", ")}` : ""),
  );

  /* ------------------------------------- 5 · no hardcoded UI English */
  section("Hardcoded strings");
  const mustBeClean: { file: string; banned: string[] }[] = [
    { file: "lib/pos/receipt.ts", banned: ["\"Subtotal\"", "\"TOTAL\"", "\"Change\"", "Powered by Hax", "\"Customer:\""] },
    { file: "lib/ledgers/reminder.ts", banned: ["Hello ${", "Your ebanja balance", "Webale nnyo"] },
    { file: "lib/domain.ts", banned: ["label: \"Cash\"", "label: \"MTN MoMo\"", "Stock purchase\""] },
  ];
  for (const { file, banned } of mustBeClean) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    const found = banned.filter((b) => text.includes(b));
    ok(`${file}: no hardcoded UI copy`, found.length === 0, found.join(", "));
  }
  ok(
    "payment labels come from the dictionary",
    /\bPAYMENT_LABEL_KEY\b/.test(fs.readFileSync(path.join(ROOT, "lib/domain.ts"), "utf8")),
  );
  ok(
    "screens use the labels hook, not a meta string",
    ![...source.entries()].some(([f, t]) => f.includes("features/") && /PAYMENT_META\[[^\]]+\]\.(label|short|rail)/.test(t)),
  );

  /* --------------------------------------- 5a · one debt word, everywhere */
  section("Terminology");
  // Ebanja is a customer's debt; Kwewola is the act of giving goods on credit.
  // The retired word may survive in SQL/IndexedDB identifiers — never in a pack.
  const retired = /kukopa/i;
  const packsOnDisk = fs
    .readdirSync(path.join(ROOT, "locales"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""));
  const leaks = packsOnDisk.flatMap((code) => {
    const pack = JSON.parse(fs.readFileSync(path.join(ROOT, "locales", `${code}.json`), "utf8")) as Record<string, string>;
    return Object.entries(pack)
      .filter(([k, v]) => retired.test(k) || retired.test(String(v)))
      .map(([k]) => `${code}:${k}`);
  });
  ok("no pack still says \"kukopa\"", leaks.length === 0, leaks.slice(0, 6).join(", "));
  ok(
    "the debt vocabulary is in the packs",
    ["ledgers.ebanja", "receipt.ebanjaBal", "led.matchEbanja", "pay.credit", "pos.tenderCredit"].every(
      (k) => k in EN,
    ),
  );
  // Backward compatibility is a feature: these names are already in Postgres and
  // in shoppers' offline databases. Renaming them silently would orphan rows.
  const ledgersDb = fs.readFileSync(path.join(ROOT, "lib/db/ledgers.ts"), "utf8");
  ok(
    "the stored ledger kind keeps its old value",
    /kind: "kukopa"/.test(ledgersDb) && /applyToKukopa/.test(ledgersDb),
  );
  const ledgersSql = fs.readFileSync(path.join(ROOT, "supabase/migrations/0006_ledgers.sql"), "utf8");
  ok(
    "the SQL function and view keep their names",
    /fn_apply_kukopa_payment/.test(ledgersSql) && /v_kukopa_debtors/.test(ledgersSql) && /'kukopa'/.test(ledgersSql),
  );

  /* ------------------------------ 5b · selection is what the app uses */
  section("Selection = adoption");
  // Nothing may format a date behind the dictionary's back: the hook is the
  // only path, so the chosen language is the one on screen.
  const rawFormat = [...source.entries()].filter(
    ([file, text]) =>
      !file.startsWith("lib/format.ts") &&
      !file.startsWith("lib/i18n/format.ts") &&
      // A call that names its locale is fine (receipts, reminders, exports).
      localeLessCalls(stripImports(text)).length > 0,
  );
  ok(
    "dates and relative times go through useFormat()",
    rawFormat.length === 0,
    rawFormat.map(([f]) => f).join(", "),
  );
  ok(
    "the formatter hook reads the active locale",
    /intlLocale/.test(fs.readFileSync(path.join(ROOT, "lib/i18n/format.ts"), "utf8")),
  );
  // A denial in English is the most visible way to break the promise.
  const rawDenial = [...source.entries()].filter(([file, text]) =>
    /denialMessage\(\s*[a-zA-Z_.]+\s*\)/.test(stripImports(text)),
  );
  ok("permission denials are translated", rawDenial.length === 0, rawDenial.map(([f]) => f).join(", "));

  const provider = fs.readFileSync(path.join(ROOT, "lib/i18n/provider.tsx"), "utf8");
  ok("a switch writes the cookie", /writeCookie\(next\)/.test(provider));
  ok("a switch writes localStorage", /writeLocal\(next\)/.test(provider));
  ok("a switch writes the offline database", /saveLocalePreference\(next\)/.test(provider));
  ok("a switch that cannot load rolls back", /localeRef\.current = previous/.test(provider));
  ok("the document language follows the locale", /document\.documentElement\.lang = locale/.test(provider));
  ok("other tabs adopt the change", /addEventListener\("storage"/.test(provider));

  const offline = fs.readFileSync(path.join(ROOT, "app/offline/page.tsx"), "utf8");
  ok("the offline page uses the same packs", /loadDictionary\(/.test(offline) && /translate\(/.test(offline));

  /* ------------------------------------------------ 6 · voice readiness */
  section("Voice");
  ok("English has a speech tag", !!speechLocaleFor("en"), String(speechLocaleFor("en")));
  ok("Swahili has a speech tag", !!speechLocaleFor("sw"), String(speechLocaleFor("sw")));
  ok(
    "languages without a device engine say so rather than guessing",
    LANGUAGES.filter((l) => l.speech === null).length > 0,
    `${LANGUAGES.filter((l) => l.speech === null).length} typed-only`,
  );
  ok(
    "a missing speech tag degrades to English in the UI",
    speechLocaleFor("kdi") === null,
  );

  /* ------------------------------------------------ 6b · persistence */
  section("Persistence");
  // A fake browser so the offline database and the pack cache can be exercised
  // exactly as they run on a phone.
  const memory = new Map<string, string>();
  (globalThis as any).window = globalThis;
  (globalThis as any).localStorage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
  };
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  (globalThis as any).indexedDB = indexedDB;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  (globalThis as any).crypto ??= { randomUUID: () => "00000000-0000-4000-8000-000000000000" };

  clearPackCache();
  const fresh = await loadDictionary("xog");
  ok(
    "a downloaded pack is cached for the next offline launch",
    memory.has("hax_pack:xog"),
    `${Object.keys(fresh).length} keys`,
  );
  forgetPack("xog"); // cold start: no memory, warm disk
  ok(
    "the pack survives a cold start from cache",
    Object.keys(peekDictionary("xog")).length > 20,
    `${Object.keys(peekDictionary("xog")).length} keys from hax_pack:xog`,
  );

  // Seed the demo shop, then prove the choice round-trips through IndexedDB.
  const { seedDatabase } = await import("../lib/db/seed");
  await seedDatabase(true);
  const db = (await import("../lib/db")).getDb();
  const { readLocaleFromDb, saveLocalePreference } = await import("../lib/db/prefs");

  ok("the seed opens in English", (await readLocaleFromDb()) === "en");
  const auditsBefore = await db.audit_logs.count();
  await saveLocalePreference("ttj");
  ok("the choice is written to the staff row", (await readLocaleFromDb()) === "ttj");
  const biz = await db.businesses.toCollection().first();
  ok("the choice is written to the business", biz?.settings?.locale === "ttj", String(biz?.settings?.locale));
  const queued = await db.outbox.where("entity").anyOf(["businesses", "users_roles"]).toArray();
  ok("the choice rides the sync queue", queued.length >= 2, `${queued.length} ops`);
  ok(
    "a language is not a financial event",
    (await db.audit_logs.count()) === auditsBefore,
    `${auditsBefore} audit rows before and after`,
  );

  // A device with no tenant yet (the /onboarding screen) must still remember the
  // pick. Without this, a language chosen before signup evaporates on reload and
  // the screens fall back to English under a Luganda badge.
  await db.transaction("rw", db.businesses, db.users_roles, db.meta, async () => {
    await db.businesses.clear();
    await db.users_roles.clear();
    await db.meta.delete("session");
  });
  await saveLocalePreference("lg");
  ok("a device with no shop still remembers the language", (await readLocaleFromDb()) === "lg");

  // The rule this product promises: a language you can choose is a language
  // every panel already speaks. Only a complete pack may be adopted.
  const pickerSrc = fs.readFileSync(path.join(ROOT, "components/shell/language-picker.tsx"), "utf8");
  ok(
    "an incomplete pack cannot be adopted silently",
    pickerSrc.includes('next.status !== "complete"') && pickerSrc.includes("lang.incompleteTitle"),
  );
  const incomplete = LANGUAGES.filter((l) => (l.keys ?? REFERENCE_KEYS.length) !== REFERENCE_KEYS.length);
  ok(
    "only complete packs are offered as a switch",
    incomplete.every((l) => l.status !== "complete"),
    `${incomplete.map((l) => l.code).join(", ")} gated`,
  );

  /* ------------------------------------------------------- 7 · report */
  section("Coverage");
  const rows = LANGUAGES.map((l) => {
    const entries = Object.keys(packs[l.code] ?? {}).length;
    return {
      code: l.code,
      language: l.native,
      region: l.region,
      keys: entries,
      pct: Math.floor((entries / REFERENCE_KEYS.length) * 100),
      status: l.status,
      speech: l.speech ?? "—",
    };
  });
  console.log(
    ["code", "language", "region", "keys", "cvr", "status", "speech"].map((h) => h.padEnd(h === "language" ? 14 : 10)).join(""),
  );
  for (const r of rows) {
    console.log(
      [
        r.code.padEnd(10),
        r.language.padEnd(14).slice(0, 14),
        r.region.padEnd(10),
        String(r.keys).padEnd(10),
        `${r.pct}%`.padEnd(10),
        r.status.padEnd(10),
        r.speech,
      ].join(""),
    );
  }

  /* --------------------------------------------------------- 8 · --todo */
  if (TODO) {
    const code = TODO.includes("=") ? TODO.split("=")[1] : ARGS[ARGS.indexOf(TODO) + 1];
    if (!isLocaleCode(code)) {
      console.error(`\nUnknown locale "${code}". Choose one of: ${LOCALE_CODES.join(", ")}`);
      process.exitCode = 1;
      return;
    }
    const missingHere = missingKeys(code, packs[code]);
    console.log(`\n── ${code} · ${missingHere.length} keys still to translate`);
    const draft: Record<string, string> = {};
    for (const key of missingHere) {
      draft[key] = "";
      console.log(`${key}\n    en: ${REFERENCE[key]}`);
    }
    if (WRITE) {
      const file = path.join(ROOT, "locales", `${code}.todo.json`);
      fs.writeFileSync(file, JSON.stringify(draft, null, 2) + "\n");
      console.log(`\nWrote ${file.replace(ROOT + "/", "")} — fill in the empty strings and merge into ${code}.json.`);
    }
    return;
  }

  console.log(
    `\n${failures === 0 ? "✅ i18n OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
      `${LOCALE_CODES.length} languages · ${REFERENCE_KEYS.length} English keys · ` +
      `${rows.filter((r) => r.status === "complete").length} complete · ` +
      `${rows.filter((r) => r.status !== "complete").length} awaiting review`,
  );
  if (failures > 0) process.exitCode = 1;
}

/** Calls to the date helpers that do not name a locale (and so default to en-GB). */
function localeLessCalls(text: string): string[] {
  const names = ["formatDate", "formatTime", "formatDateTime", "timeAgo", "dayLabel"];
  const found: string[] = [];
  for (const name of names) {
    const pattern = new RegExp(`\\b${name}\\(`, "g");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      let depth = 0;
      let commas = 0;
      for (let i = match.index + match[0].length - 1; i < text.length; i++) {
        const ch = text[i];
        if (ch === "(") depth++;
        else if (ch === ")") {
          depth--;
          if (depth === 0) break;
        } else if (ch === "," && depth === 1) commas++;
      }
      if (commas === 0) found.push(name);
    }
  }
  return found;
}

/** Drops import statements, so an unused-looking import is not counted as a call. */
function stripImports(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*import\b/.test(line))
    .join("\n");
}

/** Every TypeScript/TSX file under the app, minus the dictionaries themselves. */
function collectSource(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (["node_modules", ".next", ".git", "public"].includes(entry.name)) continue;
        walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name) && !full.includes(`${path.sep}locales${path.sep}`)) {
        out.set(path.relative(root, full), fs.readFileSync(full, "utf8"));
      }
    }
  };
  for (const dir of ["app", "components", "features", "lib"]) walk(path.join(root, dir));
  // The registry itself carries key literals (region headings, notes).
  for (const file of fs.readdirSync(path.join(root, "locales"))) {
    if (file.endsWith(".ts")) {
      out.set(`locales/${file}`, fs.readFileSync(path.join(root, "locales", file), "utf8"));
    }
  }
  return out;
}

main().catch((err) => {
  console.error("❌ i18n check crashed", err);
  process.exitCode = 1;
});
