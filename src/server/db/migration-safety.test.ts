import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  createContact,
  createDelivery,
  createItem,
  createLoan,
  createUser,
} from "../test/factories";

// Rebuilding a parent table (SQLite's way to change a CHECK, FK or column type) runs an implicit
// DELETE on DROP TABLE, which fires ON DELETE CASCADE on its children. D1 cannot turn foreign keys
// off, and `defer_foreign_keys` only defers checks, not cascades. These tests rebuild `loans` on
// the real schema to show the danger and to prove the procedure in DESIGN.md §10.
// This file rebuilds tables, so it lives apart from schema.test.ts (storage is per file).

const TABLES = [
  "users",
  "sessions",
  "contacts",
  "invites",
  "loans",
  "notification_runs",
  "notification_deliveries",
  "notification_items",
] as const;

async function countAll() {
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    const row = await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>();
    counts[table] = row?.n ?? -1;
  }
  return counts;
}

async function foreignKeyViolations() {
  const { results } = await env.DB.prepare("PRAGMA foreign_key_check").all();
  return results;
}

async function ddl(table: string, type: "table" | "index" | "trigger") {
  const { results } = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type = ? AND sql IS NOT NULL",
  )
    .bind(table, type)
    .all<{ sql: string }>();
  return results.map((r) => r.sql);
}

async function seed() {
  const user = await createUser();
  const contact = await createContact(user.id);
  const loan = await createLoan(user.id, contact.id);
  const delivery = await createDelivery(user.id, "2026-11-11");
  await createItem(delivery.id, loan.id);
  // Sent history: the guard trigger would reject re-inserting it, which the procedure handles.
  await env.DB.prepare(
    "UPDATE notification_deliveries SET status = 'sent', attempts = 1 WHERE id = ?",
  )
    .bind(delivery.id)
    .run();
  await env.DB.prepare("UPDATE notification_items SET status = 'sent' WHERE delivery_id = ?")
    .bind(delivery.id)
    .run();
}

/** Same table definition under a new name: the rebuild a migration would do. */
async function rebuildStatements(table: string) {
  const [create] = await ddl(table, "table");
  if (!create) throw new Error(`no table ${table}`);
  const indexes = await ddl(table, "index");
  return {
    // drizzle-kit qualifies CHECK columns ("loans"."direction"), so those must be renamed too.
    create: create
      // After a RENAME, SQLite re-quotes the stored DDL with "", so accept either quote style.
      .replace(new RegExp(`^CREATE TABLE [\`"]${table}[\`"]`), `CREATE TABLE \`${table}_new\``)
      .replaceAll(`"${table}".`, `"${table}_new".`),
    swap: [
      `INSERT INTO \`${table}_new\` SELECT * FROM \`${table}\``,
      `DROP TABLE \`${table}\``,
      `ALTER TABLE \`${table}_new\` RENAME TO \`${table}\``,
      ...indexes, // dropped together with the old table
    ],
  };
}

describe("rebuilding a parent table", () => {
  it("naively (as drizzle-kit generates it) silently deletes the children", async () => {
    await seed();
    const before = await countAll();
    const { create, swap } = await rebuildStatements("loans");

    await env.DB.batch(
      ["PRAGMA defer_foreign_keys = ON", create, ...swap].map((q) => env.DB.prepare(q)),
    );

    const after = await countAll();
    expect(after.loans).toBe(before.loans);
    expect(after.notification_items).toBe(0); // the sent history is gone
    expect(before.notification_items).toBeGreaterThan(0);
  });

  it("with the backup-and-restore procedure keeps every row and every FK valid", async () => {
    await seed();
    const before = await countAll();
    const { create, swap } = await rebuildStatements("loans");
    const itemTriggers = await ddl("notification_items", "trigger");
    const itemTriggerNames = itemTriggers.map((q) => q.match(/CREATE TRIGGER `([^`]+)`/)?.[1]);

    await env.DB.batch(
      [
        "PRAGMA defer_foreign_keys = ON",
        // 1. Back up every child of the rebuilt table (no FKs on the backup) and empty it.
        "CREATE TABLE `_bak_notification_items` AS SELECT * FROM `notification_items`",
        "DELETE FROM `notification_items`",
        // 2. Rebuild the parent: nothing is left to cascade into.
        create,
        ...swap,
        // 3. Restore the children. Guard triggers would reject restored history, so drop and
        //    re-create them around the restore.
        ...itemTriggerNames.map((name) => `DROP TRIGGER \`${name}\``),
        "INSERT INTO `notification_items` SELECT * FROM `_bak_notification_items`",
        ...itemTriggers,
        "DROP TABLE `_bak_notification_items`",
      ].map((q) => env.DB.prepare(q)),
    );

    expect(await countAll()).toEqual(before);
    expect(await foreignKeyViolations()).toEqual([]);
    expect(await ddl("notification_items", "trigger")).toEqual(itemTriggers);
    expect(await ddl("loans", "index")).toHaveLength(3);
  });
});
