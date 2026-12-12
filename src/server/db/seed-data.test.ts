import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { buildSeedSql, SEED_USER_IDS } from "./seed-data";

const TODAY = "2026-12-09";

// D1 exec() takes one statement per line, which is how buildSeedSql formats its output.
const applySeed = (today = TODAY) => env.DB.exec(buildSeedSql(today));

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

describe("buildSeedSql", () => {
  it("passes every CHECK, foreign key and trigger of the schema", async () => {
    await applySeed();
    expect(await count("users")).toBe(2);
    expect(await count("contacts")).toBe(3);
    expect(await count("loans")).toBe(8);
  });

  it("has one statement per line (required by D1 exec)", () => {
    for (const line of buildSeedSql(TODAY).split("\n")) {
      expect(line.endsWith(";")).toBe(true);
    }
  });

  it("can run twice without duplicating rows", async () => {
    await applySeed();
    await applySeed();
    expect(await count("users")).toBe(2);
    expect(await count("contacts")).toBe(3);
    expect(await count("loans")).toBe(8);
  });

  it("only removes seed rows when re-run", async () => {
    await env.DB.prepare(
      "INSERT INTO users (id, line_user_id, display_name) VALUES ('real-user', 'U-other', '別の人')",
    ).run();
    await applySeed();
    await applySeed();
    expect(await count("users")).toBe(3);
    expect(SEED_USER_IDS).not.toContain("real-user");
  });

  it("covers the cases the UI and notifications need, relative to today", async () => {
    await applySeed();
    const { results } = await env.DB.prepare(
      `SELECT id, direction, due_on, returned_at, contact_id, owner_user_id FROM loans ORDER BY id`,
    ).all<{
      id: string;
      direction: string;
      due_on: string | null;
      returned_at: string | null;
      contact_id: string;
      owner_user_id: string;
    }>();
    const open = results.filter((l) => l.returned_at === null);
    expect(results).toHaveLength(8);
    expect(open.some((l) => l.due_on !== null && l.due_on < TODAY)).toBe(true); // overdue
    expect(open.some((l) => l.due_on === "2026-12-10")).toBe(true); // due tomorrow
    expect(open.some((l) => l.due_on === null)).toBe(true); // no due date
    expect(results.some((l) => l.returned_at !== null)).toBe(true); // returned
    expect(results.some((l) => l.direction === "borrowed")).toBe(true);
    // Overdue by exactly 7 days (a notify day) and a group of two loans sharing contact,
    // direction and due date.
    expect(open.some((l) => l.due_on === "2026-12-02")).toBe(true);
    const grouped = open.filter(
      (l) => l.contact_id === "seed-contact-1" && l.due_on === "2026-12-04",
    );
    expect(grouped).toHaveLength(2);
  });

  it("includes one linked contact and data for a second user", async () => {
    await applySeed();
    const linked = await env.DB.prepare(
      "SELECT count(*) AS n FROM contacts WHERE linked_user_id IS NOT NULL AND consented_at IS NOT NULL",
    ).first<{ n: number }>();
    expect(linked?.n).toBe(1);
    const others = await env.DB.prepare(
      "SELECT count(*) AS n FROM loans WHERE owner_user_id = 'seed-user-2'",
    ).first<{ n: number }>();
    expect(others?.n).toBe(1);
  });

  it("moves with the date it is given", async () => {
    await applySeed("2027-03-01"); // crosses a month end (2027-02 has 28 days)
    const row = await env.DB.prepare(
      "SELECT lent_on, due_on FROM loans WHERE id = 'seed-loan-2'",
    ).first<{ lent_on: string; due_on: string }>();
    expect(row).toEqual({ lent_on: "2027-02-19", due_on: "2027-03-02" });
  });

  it("rejects a date that is not a real calendar date, writing nothing", () => {
    for (const bad of ["2026-02-30", "2026-12-9", "2026/12/09", "", "2026-12-09T00:00:00Z"]) {
      expect(() => buildSeedSql(bad)).toThrow(RangeError);
    }
  });
});
