/**
 * The business chooser — one question on launch, one tap inside the app.
 *
 * The unit side (which flag does a trade get) lives in
 * `tests/capabilities.test.ts`. This file covers the *flow*: the tab-scoped
 * answer, the three-way launch rule, and the fact that both switchers offer the
 * chooser, the other businesses and the wizard — with no shop name typed into a
 * component.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("the launch answer is tab-scoped and junk means 'not answered'", async () => {
  const launch = await import("../lib/workspace/launch.ts");

  const memory = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = {
    sessionStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, String(value)),
      removeItem: (key: string) => void memory.delete(key),
    },
  };

  assert.equal(launch.launchChoiceMade(), false, "nothing stored yet");
  launch.markLaunchChoice();
  assert.equal(memory.get(launch.LAUNCH_CHOICE_KEY), "1");
  assert.equal(launch.launchChoiceMade(), true);
  launch.clearLaunchChoice();
  assert.equal(launch.launchChoiceMade(), false);

  memory.set(launch.LAUNCH_CHOICE_KEY, "yes");
  assert.equal(launch.launchChoiceMade(), false, "an exact value, not a fuzzy one");

  // A browser with storage disabled must not throw, and must still ask.
  (globalThis as unknown as { window: unknown }).window = {
    sessionStorage: {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    },
  };
  assert.equal(launch.launchChoiceMade(), false);
  assert.doesNotThrow(() => launch.markLaunchChoice());
  assert.doesNotThrow(() => launch.clearLaunchChoice());
  delete (globalThis as unknown as { window?: unknown }).window;
});

test("the shell keys the workspace on the tenant, so a switch resets the screen", () => {
  const shell = fs.readFileSync("components/shell/app-shell.tsx", "utf8");
  assert.match(shell, /needsBusinessChoice\(/, "the launch rule is the shared predicate");
  assert.match(shell, /router\.replace\("\/choose"\)/);
  assert.match(
    shell,
    /key=\{business\?\.id/,
    "children are keyed on the tenant — open tabs and filters cannot survive a switch",
  );
  assert.match(shell, /router\.replace\("\/onboarding"\)/, "no shop is still the wizard's job");
});

test("both switchers offer the chooser, the other shops and the wizard", () => {
  const header = fs.readFileSync("components/shell/business-switcher.tsx", "utf8");
  assert.match(header, /router\.push\("\/choose"\)/);
  assert.match(header, /biz\.viewAll/);
  assert.match(header, /biz\.add/);
  assert.match(header, /categoryName\(readFeatureConfig\(b\)\.categoryId\)/, "the real trade, not the coarse column");

  const sheet = fs.readFileSync("components/shell/account-sheet.tsx", "utf8");
  assert.match(sheet, /switchBusiness\(row\.id\)/, "a tap jumps straight to the other shop");
  assert.match(sheet, /router\.push\("\/choose"\)/);
  assert.match(sheet, /biz\.viewAll/);
  assert.match(sheet, /biz\.add/);
});

test("the chooser reads live rows and hardcodes no business", () => {
  const screen = fs.readFileSync("features/workspace/choose-business-screen.tsx", "utf8");
  assert.match(screen, /useSession\(\)/, "the cards are this login's businesses");
  assert.match(screen, /getDb\(\)\.branches/, "branch lines come from IndexedDB");
  assert.match(screen, /capabilitiesOfBusiness\(tenant\)/, "each badge follows that card's trade");
  assert.match(screen, /markLaunchChoice\(\)/, "answering the question is recorded");
  assert.match(screen, /switchBusiness\(tenant\.id\)/);
  assert.equal(fs.existsSync("app/choose/page.tsx"), true);

  // No sample tenant, phone number or branch name may appear in the screen.
  for (const banned of ["Kampala Central", "biz_kampala", "+256", "Nakasero"]) {
    assert.equal(screen.includes(banned), false, `${banned} belongs in the seed, never a card`);
  }
});

test("the chooser's copy exists in both packs", async () => {
  const en = JSON.parse(fs.readFileSync("locales/en.json", "utf8")) as Record<string, string>;
  const lg = JSON.parse(fs.readFileSync("locales/lg.json", "utf8")) as Record<string, string>;

  const keys = Object.keys(en).filter((key) => key.startsWith("workspace."));
  assert.ok(keys.length >= 8, "the screen's copy is translated, not inline");
  for (const key of keys) {
    assert.equal(typeof lg[key], "string", `${key} must exist in Luganda too`);
    assert.ok(lg[key].trim().length > 0, `${key} must not be empty`);
  }
  assert.equal(typeof en["biz.viewAll"], "string");
  assert.equal(typeof lg["biz.viewAll"], "string");
  assert.equal(en["workspace.chooseHint"].includes("{count}"), true, "the count is interpolated");
});
