/**
 * Language packs, loaded on demand.
 *
 * English is the only pack that is always in the bundle — it is the fallback
 * for every other language, so it can never be missing. Everything else is a
 * `import()` away: a Luganda user downloads Luganda, a Rutooro user downloads
 * Rutooro, and a shop on 2G never pays for ten dictionaries it will not read.
 *
 * The registry in `locales/languages.ts` is the table of contents; this file is
 * the shelf.
 */

import en from "@/locales/en.json";
import type { LocaleCode } from "@/locales/languages";

export type Dictionary = Record<keyof typeof en, string>;
export type TranslationKey = keyof typeof en;
/** A regional pack: any subset of the English keys. Missing keys fall back. */
export type PartialDictionary = Partial<Dictionary>;

export const REFERENCE: Dictionary = en as Dictionary;
export const REFERENCE_KEYS = Object.keys(REFERENCE) as TranslationKey[];

/**
 * One loader per locale. Adding a language means adding a line here and a JSON
 * file — TypeScript fails the build if the registry and this map disagree.
 */
const LOADERS: Record<LocaleCode, () => Promise<{ default: PartialDictionary }>> = {
  en: async () => ({ default: REFERENCE }),
  lg: () => import("@/locales/lg.json"),
  sw: () => import("@/locales/sw.json"),
  xog: () => import("@/locales/xog.json"),
  nyn: () => import("@/locales/nyn.json"),
  cgg: () => import("@/locales/cgg.json"),
  ttj: () => import("@/locales/ttj.json"),
  ach: () => import("@/locales/ach.json"),
  lgg: () => import("@/locales/lgg.json"),
  kdi: () => import("@/locales/kdi.json"),
};

const memory = new Map<LocaleCode, PartialDictionary>([["en", REFERENCE]]);
const inflight = new Map<LocaleCode, Promise<PartialDictionary>>();

/**
 * The pack is also kept in localStorage so switching language works offline and
 * a second visit paints instantly instead of waiting on a chunk.
 */
const CACHE_PREFIX = "hax_pack:";
const CACHE_VERSION = "1";

function readCache(code: LocaleCode): PartialDictionary | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${CACHE_PREFIX}${code}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { v: string; d: PartialDictionary };
    return parsed.v === CACHE_VERSION ? parsed.d : null;
  } catch {
    return null;
  }
}

function writeCache(code: LocaleCode, dict: PartialDictionary) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${CACHE_PREFIX}${code}`, JSON.stringify({ v: CACHE_VERSION, d: dict }));
  } catch {
    /* private mode or quota — the network path still works */
  }
}

/** Already-loaded packs, for synchronous rendering after the first load. */
export function peekDictionary(code: LocaleCode): PartialDictionary {
  return memory.get(code) ?? readCache(code) ?? (code === "en" ? REFERENCE : {});
}

/** Loads a pack once; concurrent callers share the same promise. */
export async function loadDictionary(code: LocaleCode): Promise<PartialDictionary> {
  const cached = memory.get(code);
  if (cached) return cached;

  const pending = inflight.get(code);
  if (pending) return pending;

  const task = (async () => {
    const fromDisk = readCache(code);
    if (fromDisk) {
      memory.set(code, fromDisk);
      return fromDisk;
    }
    const mod = await LOADERS[code]();
    const dict = mod.default ?? {};
    memory.set(code, dict);
    writeCache(code, dict);
    return dict;
  })().finally(() => inflight.delete(code));

  inflight.set(code, task);
  return task;
}

/** Percentage of English keys this pack covers, rounded down. */
export function coverageOf(code: LocaleCode, dict?: PartialDictionary): number {
  const pack = dict ?? memory.get(code) ?? {};
  const total = REFERENCE_KEYS.length;
  const have = REFERENCE_KEYS.filter((key) => typeof pack[key] === "string" && pack[key]!.length > 0).length;
  return Math.floor((have / total) * 100);
}

/** Which keys a translator still has to write, in English order. */
export function missingKeys(code: LocaleCode, dict?: PartialDictionary): TranslationKey[] {
  const pack = dict ?? memory.get(code) ?? {};
  return REFERENCE_KEYS.filter((key) => !(typeof pack[key] === "string" && pack[key]!.length > 0));
}

/** Drops the in-memory copy only — a cold start with the disk cache intact. */
export function forgetPack(code: LocaleCode) {
  if (code !== "en") memory.delete(code);
}

export function clearPackCache(code?: LocaleCode) {
  memory.clear();
  memory.set("en", REFERENCE);
  if (typeof window === "undefined") return;
  try {
    const codes = code ? [code] : Object.keys(LOADERS);
    for (const c of codes) window.localStorage.removeItem(`${CACHE_PREFIX}${c}`);
  } catch {
    /* ignore */
  }
}

/** Exposed for the QA script, which walks every pack without a browser. */
export const PACK_LOADERS = LOADERS;
