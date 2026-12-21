// Runs the real migration on a throwaway local Postgres DB and attacks it:
// forged credits, reading other users' rows, double-spend, replayed grants.
// Needs a local Postgres (TEST_PG_URL, default postgres://localhost/postgres).
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const base = process.env.TEST_PG_URL ?? "postgres://localhost/postgres";
const dbName = `gostudio_test_${Date.now()}`;
const admin = new pg.Client(base);
let db: pg.Client;

// Minimal stand-in for what Supabase provides: roles, auth.users, auth.uid().
const supabaseStub = `
  do $$ begin
    if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  end $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean);
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid());
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;`;

const newUser = async () => (await db.query("insert into auth.users default values returning id")).rows[0].id as string;
const credits = async (u: string) => (await db.query("select credits from profiles where id = $1", [u])).rows[0].credits;
const newConversation = async (u: string) =>
  (await db.query("insert into conversations (user_id) values ($1) returning id", [u])).rows[0].id as string;

// Run a query as a signed-in browser user (role authenticated + their JWT subject).
async function asUser<T>(u: string, sql: string, params: unknown[] = []) {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [u]);
    await db.query("set local role authenticated");
    return (await db.query(sql, params)) as pg.QueryResult<T & pg.QueryResultRow>;
  } finally {
    await db.query("rollback");
  }
}

beforeAll(async () => {
  await admin.connect();
  await admin.query(`create database ${dbName}`);
  db = new pg.Client(base.replace(/\/[^/]*$/, `/${dbName}`));
  await db.connect();
  await db.query(supabaseStub);
  for (const f of ["001_init.sql", "002_storage_and_settlement.sql", "003_recipes.sql"])
    await db.query(readFileSync(`supabase/migrations/${f}`, "utf8"));
  await db.query("grant select on all tables in schema public to anon, authenticated, service_role");
});

afterAll(async () => {
  await db?.end();
  await admin.query(`drop database if exists ${dbName}`);
  await admin.end();
});

describe("credits", () => {
  it("grants 100 credits once on signup", async () => {
    const u = await newUser();
    expect(await credits(u)).toBe(100);
    await expect(
      db.query("insert into credit_ledger (user_id, delta, reason, ref) values ($1, 100, 'signup', $2)", [u, u]),
    ).rejects.toThrow(/duplicate key/);
  });

  it("blocks a browser user from editing credits or calling credit functions", async () => {
    const u = await newUser();
    await expect(asUser(u, "update profiles set credits = 999999 where id = $1", [u])).rejects.toThrow(/permission denied/);
    await expect(asUser(u, "select add_purchase($1, 'fake', 5000)", [u])).rejects.toThrow(/permission denied/);
    await expect(asUser(u, "select settle_turn(gen_random_uuid(), 0, 'done')")).rejects.toThrow(/permission denied/);
    expect(await credits(u)).toBe(100);
  });

  it("holds, then settles the real cost and refunds the rest, only once", async () => {
    const u = await newUser();
    const c = await newConversation(u);
    const turn = (await db.query("select start_turn($1, $2, 'a cat', 5, 60) as id", [u, c])).rows[0].id;
    expect(await credits(u)).toBe(40);
    await db.query("select settle_turn($1, 12, 'done')", [turn]);
    expect(await credits(u)).toBe(88);
    await db.query("select settle_turn($1, 12, 'done')", [turn]); // replay: no effect
    expect(await credits(u)).toBe(88);
  });

  it("settles a finished turn later without changing its status (fal prices arrive late)", async () => {
    const u = await newUser();
    const turn = (await db.query("select start_turn($1, $2, 'a dog', 5, 50) as id", [u, await newConversation(u)])).rows[0].id;
    await db.query("update turns set status = 'done' where id = $1", [turn]); // finishTurn
    expect(await credits(u)).toBe(50); // hold still in place, but a new turn may start
    await db.query("select settle_turn($1, 7)", [turn]); // cron, once fal has priced it
    const t = (await db.query("select status, cost from turns where id = $1", [turn])).rows[0];
    expect(t).toEqual({ status: "done", cost: 7 });
    expect(await credits(u)).toBe(93);
  });

  it("never charges more than hold + balance", async () => {
    const u = await newUser();
    const turn = (await db.query("select start_turn($1, $2, 'epic film', 5, 150) as id", [u, await newConversation(u)])).rows[0].id;
    await db.query("select settle_turn($1, 100000, 'done')", [turn]);
    expect(await credits(u)).toBe(0);
  });

  it("allows one active turn per user and rejects low balances", async () => {
    const u = await newUser();
    const c = await newConversation(u);
    await db.query("select start_turn($1, $2, 'one', 5, 10)", [u, c]);
    await expect(db.query("select start_turn($1, $2, 'two', 5, 10)", [u, c])).rejects.toThrow(/one_active_turn/);

    const poor = await newUser();
    await db.query("update profiles set credits = 2 where id = $1", [poor]);
    await expect(db.query("select start_turn($1, $2, 'x', 5, 10)", [poor, await newConversation(poor)]))
      .rejects.toThrow(/insufficient_credits/);
  });

  it("cannot start a turn in someone else's conversation", async () => {
    const [a, b] = [await newUser(), await newUser()];
    await expect(db.query("select start_turn($1, $2, 'x', 5, 10)", [a, await newConversation(b)]))
      .rejects.toThrow(/not_found/);
  });

  it("credits a purchase once per payment session", async () => {
    const u = await newUser();
    await db.query("select add_purchase($1, 'cs_test_1', 500)", [u]);
    await db.query("select add_purchase($1, 'cs_test_1', 500)", [u]); // webhook replay
    expect(await credits(u)).toBe(600);
  });
});

describe("row-level security", () => {
  it("shows a user only their own rows", async () => {
    const [a, b] = [await newUser(), await newUser()];
    await newConversation(a);
    await newConversation(b);
    const rows = (await asUser<{ user_id: string }>(a, "select user_id from conversations")).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.user_id === a)).toBe(true);
    expect((await asUser(a, "select * from profiles")).rows).toHaveLength(1);
  });

  it("lets users read only their own recipes and write none directly", async () => {
    const [a, b] = [await newUser(), await newUser()];
    await db.query("insert into recipes (user_id, name, text) values ($1, 'A', 'a'), ($2, 'B', 'b')", [a, b]);
    const rows = (await asUser<{ name: string }>(a, "select name from recipes")).rows;
    expect(rows.map((r) => r.name)).toEqual(["A"]);
    await expect(asUser(a, `insert into recipes (user_id, name, text) values ('${a}', 'X', 'x')`)).rejects.toThrow(/permission denied/);
  });

  it("shows nothing to signed-out visitors", async () => {
    await db.query("begin");
    await db.query("set local role anon");
    const { rows } = await db.query("select * from conversations");
    await db.query("rollback");
    expect(rows).toHaveLength(0);
  });
});
