/**
 * The chrome around the screens: what the masthead keeps, what the account sheet
 * holds, and where the language control went.
 *
 * These are structural tests. The header's job is to be small — two regions,
 * four controls — and every number in it has to come from state, so what is
 * pinned here is the shape of the markup plus the absence of anything that was
 * moved out or invented.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, "utf8");

test("the masthead is business context on the left, sync and account on the right", () => {
  const header = read("components/shell/app-header.tsx");
  const mobile = header.slice(header.indexOf("export function MobileHeader"), header.indexOf("export function DesktopHeader"));

  assert.match(mobile, /<BusinessSwitcher compact \/>/, "who and where");
  assert.match(mobile, /<SyncIndicator compact \/>/, "is my work safe");
  assert.match(mobile, /<AccountTrigger \/>/, "who am I");
  assert.ok(!/LanguagePicker/.test(mobile), "the language button left the masthead");
  assert.ok(!/<UserMenu \/>/.test(mobile), "the dropdown left too — the avatar opens the sheet");
  // Two regions, not three: the left one is allowed to shrink, the right never is.
  assert.match(mobile, /min-w-0 flex-1/);
  assert.match(mobile, /shrink-0 items-center/);
});

test("the language control lives in the account sheet, settings, and the desktop menu", () => {
  const sheet = read("components/shell/account-sheet.tsx");
  assert.match(sheet, /<LanguagePicker compact \/>/);

  const settings = read("features/settings/settings-screen.tsx");
  assert.match(settings, /<LanguagePicker \/>/, "Settings keeps the full picker");

  const menu = read("components/shell/user-menu.tsx");
  assert.match(menu, /t\("acct\.language"\)/, "the desktop dropdown names it");
  assert.match(menu, /language\.native/, "…and shows the language in force");

  // Nothing in the chrome may hard-code a language name.
  assert.ok(!/English|Luganda/.test(sheet), "the sheet reads the language from state");
});

test("the sync badge shows a number only when the queue has work", () => {
  const sync = read("components/shell/sync-indicator.tsx");
  const compact = sync.slice(sync.indexOf("if (compact)"), sync.indexOf("return (\n    <Dialog>\n      <DialogTrigger asChild>\n        <button\n          type=\"button\"\n          aria-label={`${t(\"sync.queue\")}: ${label}`}\n          className={cn(\n            \"inline-flex h-10"));
  assert.match(compact, /count > 0 &&/, "no zero badge");
  assert.match(compact, /CloudOff/, "offline has its own icon");
  assert.match(compact, /animate-spin/, "a drain in flight is visible");
  assert.match(sync, /<SyncSheet \/>/, "tapping it opens the queue itself, not a menu");
  assert.ok(!/pending\.toString|pending \+ \"\"/.test(sync), "the count is the provider's, not a literal");
});

test("the account sheet has the five sections, in order, each bound to live state", () => {
  const sheet = read("components/shell/account-sheet.tsx");

  // 1 · operator and shift, from the session and the branch's open shift.
  assert.match(sheet, /initialsOf\(name\)/, "the avatar is the person's initials");
  assert.match(sheet, /<RoleBadge role=\{role\} label=\{roleLabel\} \/>/);
  assert.match(sheet, /useBranchShift\(business\?\.id, branch\?\.id\)/);
  assert.match(sheet, /fmt\.time\(shift\.opened_at\)/, "the start time is the shift's");
  assert.match(sheet, /acct\.offShift/, "…and no shift says so instead of inventing one");

  // 2 · sync queue: the count and the flush both come from the provider.
  assert.match(sheet, /t\("acct\.pendingItems", \{ count: waiting \}\)/);
  assert.match(sheet, /t\("acct\.allSynced"\)/);
  assert.match(sheet, /onClick=\{\(\) => void syncNow\(\)\}/);
  assert.match(sheet, /disabled=\{syncing \|\| !online \|\| waiting === 0\}/);

  // 3 · language row, reusing the one picker.
  assert.match(sheet, /<LanguagePicker compact \/>/);

  // 4 · settings row with a descriptor and a chevron.
  assert.match(sheet, /go\("\/settings"\)/);
  assert.match(sheet, /acct\.settingsDesc/);

  // 5 · the two drawer actions, last, and the real dialogs behind them.
  assert.match(sheet, /<SwitchOperatorDialog/);
  assert.match(sheet, /<CashUpDialog/);
  assert.match(sheet, /state=\{shiftState\}/, "the cash-up uses the branch's own maths");
  const switchAt = sheet.indexOf("acct.switchOperator");
  const cashAt = sheet.indexOf("t(\"shift.cashUp\")");
  assert.ok(switchAt > 0 && cashAt > switchAt, "Switch Operator, then End Shift / Cash-Up");

  // Dismissable: a drag handle and Radix's backdrop, not a custom trap.
  assert.match(sheet, /h-1 w-10 rounded-full/, "the drag handle");
  assert.match(sheet, /<Dialog open=\{open\} onOpenChange=\{onOpenChange\}>/);
});

test("nothing in the chrome hard-codes a name, a count or a timestamp", () => {
  for (const path of [
    "components/shell/app-header.tsx",
    "components/shell/account-sheet.tsx",
    "components/shell/bottom-nav.tsx",
    "components/shell/sync-indicator.tsx",
  ]) {
    const src = read(path);
    assert.ok(!/\b\d{2}:\d{2}\b/.test(src), `${path} formats no time by hand`);
    assert.ok(!/Ssemakula|Kampala Central/.test(src), `${path} names no person or shop`);
    assert.ok(!/["'](\d+) pending["']/.test(src), `${path} writes no count inline`);
  }
});
