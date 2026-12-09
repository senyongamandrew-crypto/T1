import { indexedDB, IDBKeyRange } from "fake-indexeddb";
(globalThis as any).indexedDB = indexedDB;
(globalThis as any).IDBKeyRange = IDBKeyRange;
(globalThis as any).window = globalThis;
(globalThis as any).localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

async function main() {
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const { STORES } = await import("../lib/db/schema");
  await seedDatabase(true);
  const db = getDb() as any;
  for (const name of Object.keys(STORES)) {
    const rows = await db[name].toArray();
    const kkb = rows.filter((r: any) => r.branch_id === "br_kikuubo").length;
    const nkw = rows.filter((r: any) => r.branch_id === "br_nakawa").length;
    const nob = rows.filter((r: any) => r.branch_id === undefined || r.branch_id === null).length;
    console.log(`${name.padEnd(26)} total=${String(rows.length).padStart(4)}  kkb=${String(kkb).padStart(3)} nkw=${String(nkw).padStart(3)} nobranch=${nob}`);
  }
}
main();
