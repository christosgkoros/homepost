import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { openPGlite } = require("./pglite.js");

describe("the PGlite pool", () => {
  let db;
  let pool;

  beforeAll(async () => {
    db = await openPGlite("memory://");
    pool = db.pool;
    await pool.query("CREATE TABLE t (id bigserial PRIMARY KEY, name text UNIQUE, data bytea)");
  });

  afterAll(async () => {
    await db?.close();
  });

  it("returns values typed as pg does", async () => {
    const { rows, rowCount } = await pool.query(
      "SELECT 9007199254740993::int8 AS big, 1.50::numeric AS n, $1::bytea AS b, now() AS at, $2::jsonb AS j, $3::text AS missing",
      [Buffer.from("hi"), JSON.stringify({ a: 1 }), undefined],
    );
    expect(rowCount).toBe(1);
    expect(rows[0]).toMatchObject({
      big: "9007199254740993",
      n: "1.50",
      j: { a: 1 },
      missing: null,
    });
    expect(Buffer.isBuffer(rows[0].b) && rows[0].b.toString()).toBe("hi");
    expect(rows[0].at).toBeInstanceOf(Date);
  });

  it("runs several statements without parameters, and counts affected rows", async () => {
    const result = await pool.query(
      "INSERT INTO t (name) VALUES ('a'), ('b'); UPDATE t SET data = '\\x00' WHERE name IN ('a', 'b')",
    );
    expect(result.rowCount).toBe(2);
    const { rows } = await pool.query("DELETE FROM t WHERE name = $1 RETURNING id", ["b"]);
    expect(typeof rows[0].id).toBe("string");
  });

  it("keeps working after a query fails", async () => {
    await expect(pool.query("INSERT INTO t (name) VALUES ($1)", ["a"])).rejects.toThrow(/unique/);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM t WHERE name = $1", ["a"]);
    expect(rows[0].n).toBe(1);
  });

  it("makes pool.query wait while a client holds the connection", async () => {
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("INSERT INTO t (name) VALUES ($1)", ["in-tx"]);
    let seen;
    const outside = pool
      .query("SELECT count(*)::int AS n FROM t WHERE name = $1", ["in-tx"])
      .then(({ rows }) => (seen = rows[0].n));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen).toBeUndefined();
    await client.query("ROLLBACK");
    client.release();
    await outside;
    expect(seen).toBe(0);
  });

  it("rolls back a client released mid-transaction", async () => {
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("INSERT INTO t (name) VALUES ($1)", ["forgotten"]);
    client.release();
    client.release(); //twice is harmless
    const { rowCount } = await pool.query("SELECT 1 FROM t WHERE name = $1", ["forgotten"]);
    expect(rowCount).toBe(0);
  });
});
