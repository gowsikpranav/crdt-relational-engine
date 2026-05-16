import { strict as assert } from "node:assert";
import { test } from "node:test";

import { FKManager } from "../constraints/FKManager.ts";
import { UniqueConstraintEngine } from "../constraints/UniqueConstraintEngine.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import { Database } from "../relational/Database.ts";
import { SnapshotBuilder } from "../hash/SnapshotBuilder.ts";
import { ExecutionLayer } from "../sql/ExecutionLayer.ts";
import { SQLParser } from "../sql/SQLParser.ts";
import type { ForeignKeySchema } from "../core/types.ts";
import type { UniqueConstraint } from "../indexes/UniqueIndex.ts";

test("SQLParser parses the supported benchmark SQL subset", () => {
  assert.deepEqual(SQLParser.parse("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT);"), {
    kind: "create_table",
    table: "users",
    columns: [
      { name: "id", type: "TEXT" },
      { name: "email", type: "TEXT" },
      { name: "name", type: "TEXT" },
    ],
    primaryKey: ["id"],
    unique: [],
  });
  assert.deepEqual(SQLParser.parse("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT)"), {
    kind: "create_table",
    table: "users",
    columns: [
      { name: "id", type: "TEXT" },
      { name: "email", type: "TEXT" },
      { name: "name", type: "TEXT" },
    ],
    primaryKey: ["id"],
    unique: ["email"],
  });
  assert.deepEqual(SQLParser.parse("CREATE INDEX idx_users_email ON users (email)"), {
    kind: "create_index",
    name: "idx_users_email",
    table: "users",
    columns: ["email"],
    unique: false,
  });
  assert.deepEqual(SQLParser.parse("INSERT INTO users (id, email, name) VALUES ('u1', 'a@x.com', 'Ada')"), {
    kind: "insert",
    table: "users",
    columns: ["id", "email", "name"],
    values: ["u1", "a@x.com", "Ada"],
  });
  assert.deepEqual(SQLParser.parse("INSERT INTO users VALUES ('u1', 'a@x.com', 'Ada')"), {
    kind: "insert",
    table: "users",
    values: ["u1", "a@x.com", "Ada"],
  });
  assert.deepEqual(SQLParser.parse("UPDATE users SET name='Alice', email='alice@x.com' WHERE id='u1'"), {
    kind: "update",
    table: "users",
    values: { email: "alice@x.com", name: "Alice" },
    where: { column: "id", value: "u1" },
  });
  assert.deepEqual(SQLParser.parse("DELETE FROM users WHERE id='u1'"), {
    kind: "delete",
    table: "users",
    where: { column: "id", value: "u1" },
  });
  assert.deepEqual(SQLParser.parse("SELECT id, email FROM users WHERE id='u1'"), {
    kind: "select",
    table: "users",
    columns: ["id", "email"],
    where: { column: "id", value: "u1" },
  });
});

test("ExecutionLayer routes CREATE, INSERT, UPDATE, DELETE, and SELECT through CRDT state", () => {
  const db = new ExecutionLayer("A");

  assert.deepEqual(db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT)"), {
    kind: "ok",
    rowsAffected: 0,
  });
  assert.deepEqual(db.execute("CREATE INDEX idx_users_email ON users (email)"), {
    kind: "ok",
    rowsAffected: 0,
  });
  assert.equal(db.schema.listIndexes()[0].name, "idx_users_email");

  db.execute("INSERT INTO users (id, email, name) VALUES ('u1', 'alice@x.com', 'Alice')");
  assert.deepEqual(db.query("SELECT * FROM users"), [
    { id: "u1", email: "alice@x.com", name: "Alice" },
  ]);

  db.execute("UPDATE users SET name='Alice Cooper' WHERE id='u1'");
  assert.deepEqual(db.query("SELECT name FROM users WHERE id='u1'"), [
    { name: "Alice Cooper" },
  ]);

  db.execute("DELETE FROM users WHERE id='u1'");
  assert.deepEqual(db.query("SELECT * FROM users"), []);
  assert.equal(MergeEngine.fromLog("users", db.getOperationLog()).get("u1")?.tombstone?.deleted, true);
});

test("SQL TEST 1: INSERT then SELECT", () => {
  const db = new ExecutionLayer("A");

  db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT)");
  db.execute("INSERT INTO users VALUES ('u1', 'alice@x.com', 'Alice')");

  assert.deepEqual(db.query("SELECT * FROM users"), [
    { id: "u1", email: "alice@x.com", name: "Alice" },
  ]);
});

test("SQL TEST 2: UPDATE merges correctly through CRDT registers", () => {
  const a = new ExecutionLayer("A");
  const b = new ExecutionLayer("B");

  for (const db of [a, b]) {
    db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT)");
  }

  a.execute("INSERT INTO users VALUES ('u1', 'alice@x.com', 'Alice')");
  a.syncWith(b);
  a.execute("UPDATE users SET name='Alice Cooper' WHERE id='u1'");
  b.execute("UPDATE users SET email='alice@new.example' WHERE id='u1'");
  a.syncWith(b);

  assert.deepEqual(a.query("SELECT * FROM users"), [
    { id: "u1", email: "alice@new.example", name: "Alice Cooper" },
  ]);
  assert.deepEqual(a.query("SELECT * FROM users"), b.query("SELECT * FROM users"));
});

test("SQL TEST 3 and 4: DELETE creates tombstone and SELECT excludes tombstones", () => {
  const db = new ExecutionLayer("A");

  db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT)");
  db.execute("INSERT INTO users VALUES ('u1', 'alice@x.com', 'Alice')");
  db.execute("DELETE FROM users WHERE id='u1'");

  const table = MergeEngine.fromLog("users", db.getOperationLog());

  assert.equal(table.get("u1")?.tombstone?.deleted, true);
  assert.deepEqual(db.query("SELECT * FROM users"), []);
});

test("SQL TEST 5: duplicate emails trigger arbitration and SELECT hides loser by default", () => {
  const a = new ExecutionLayer("A");
  const b = new ExecutionLayer("B");

  for (const db of [a, b]) {
    db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT)");
  }

  a.execute("INSERT INTO users VALUES ('u1', 'same@x.com', 'Alice')");
  b.execute("INSERT INTO users VALUES ('u2', 'same@x.com', 'Bob')");
  a.syncWith(b);

  const unique = UniqueConstraintEngine.evaluate(MergeEngine.fromLog("users", a.getOperationLog()), [{
    name: "users.email",
    table: "users",
    columns: ["email"],
  }]);

  assert.equal(unique.indexes[0].getByValues(["same@x.com"])?.winnerRowId, "u1");
  assert.deepEqual(unique.indexes[0].getByValues(["same@x.com"])?.loserRowIds, ["u2"]);
  assert.deepEqual(a.query("SELECT * FROM users"), [
    { id: "u1", email: "same@x.com", name: "Alice" },
  ]);
});

test("CREATE INDEX rebuilds a deterministic functional index after merge", () => {
  const a = new ExecutionLayer("A");
  const b = new ExecutionLayer("B");

  for (const db of [a, b]) {
    db.execute("CREATE TABLE orders (id TEXT PRIMARY KEY, user_id TEXT, status TEXT)");
    db.execute("CREATE INDEX idx_orders_user_status ON orders (user_id, status)");
  }

  a.execute("INSERT INTO orders VALUES ('o2', 'u1', 'open')");
  b.execute("INSERT INTO orders VALUES ('o1', 'u1', 'open')");
  a.syncWith(b);

  assert.deepEqual(a.rebuildIndex("idx_orders_user_status"), {
    name: "idx_orders_user_status",
    table: "orders",
    columns: ["user_id", "status"],
    entries: [
      {
        key: "[\"u1\",\"open\"]",
        values: ["u1", "open"],
        rowIds: ["o1", "o2"],
      },
    ],
  });
  assert.deepEqual(a.rebuildIndex("idx_orders_user_status"), b.rebuildIndex("idx_orders_user_status"));
});

test("ExecutionLayer supports benchmark INSERT VALUES form and hides unique losers by default", () => {
  const a = new ExecutionLayer("A");
  const b = new ExecutionLayer("B");

  for (const db of [a, b]) {
    db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT)");
  }

  a.execute("INSERT INTO users VALUES ('u1', 'same@x.com', 'Alice')");
  b.execute("INSERT INTO users VALUES ('u2', 'same@x.com', 'Bob')");
  a.syncWith(b);

  assert.deepEqual(a.query("SELECT * FROM users"), [
    { id: "u1", email: "same@x.com", name: "Alice" },
  ]);
  assert.deepEqual(a.query("SELECT * FROM users"), b.query("SELECT * FROM users"));

  a.execute("DELETE FROM users WHERE id='u1'");
  a.syncWith(b);

  assert.deepEqual(b.query("SELECT * FROM users"), [
    { id: "u2", email: "same@x.com", name: "Bob" },
  ]);
});

test("minimal SQL layer syncs through operation logs and converges deterministically", () => {
  const a = new Database("A");
  const b = new Database("B");

  for (const db of [a, b]) {
    db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT)");
    db.execute("CREATE INDEX idx_users_email ON users (email)");
  }

  a.execute("INSERT INTO users (id, email, name) VALUES ('u1', 'alice@x.com', 'Alice')");
  b.execute("INSERT INTO users (id, email, name) VALUES ('u2', 'bob@x.com', 'Bob')");
  a.syncWith(b);

  assert.deepEqual(a.query("SELECT id, email FROM users"), [
    { id: "u1", email: "alice@x.com" },
    { id: "u2", email: "bob@x.com" },
  ]);
  assert.deepEqual(a.query("SELECT * FROM users"), b.query("SELECT * FROM users"));

  a.execute("UPDATE users SET name='Alice Cooper' WHERE email='alice@x.com'");
  b.execute("DELETE FROM users WHERE id='u2'");
  b.syncWith(a);

  assert.deepEqual(a.query("SELECT id, name FROM users"), [
    { id: "u1", name: "Alice Cooper" },
  ]);
  assert.deepEqual(a.query("SELECT * FROM users"), b.query("SELECT * FROM users"));
});

test("manual SQL benchmark verifies convergence, uniqueness, FK semantics, and identical snapshot hashes", () => {
  const usersEmail: UniqueConstraint = Object.freeze({
    name: "users.email",
    table: "users",
    columns: ["email"],
  });
  const ordersUserFk: ForeignKeySchema = Object.freeze({
    name: "orders.user_id",
    table: "orders",
    columns: ["user_id"],
    parentTable: "users",
    parentColumns: ["id"],
    onDelete: "restrict",
  });
  const a = new ExecutionLayer("A");
  const b = new ExecutionLayer("B");
  const c = new ExecutionLayer("C");

  for (const db of [a, b, c]) {
    db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT)");
    db.execute("CREATE TABLE orders (id TEXT PRIMARY KEY, user_id TEXT, status TEXT)");
    db.execute("CREATE INDEX idx_orders_user_status ON orders (user_id, status)");
  }

  a.execute("INSERT INTO users VALUES ('u1', 'alice@x.com', 'Alice')");
  b.execute("INSERT INTO users VALUES ('u2', 'alice@x.com', 'Alicia')");
  a.syncWith(b);
  b.syncWith(c);

  a.execute("UPDATE users SET name='Alice Cooper' WHERE id='u1'");
  a.syncWith(c);
  c.execute("DELETE FROM users WHERE id='u1'");
  a.execute("INSERT INTO orders VALUES ('o1', 'u1', 'open')");

  for (const [left, right] of [[a, b], [b, c], [a, c], [c, b], [b, a]] as const) {
    left.syncWith(right);
  }

  const peers = [a, b, c];
  const snapshots = peers.map((peer) => SnapshotBuilder.build([
    MergeEngine.fromLog("orders", peer.getOperationLog()),
    MergeEngine.fromLog("users", peer.getOperationLog()),
  ]));
  const unique = UniqueConstraintEngine.evaluate(MergeEngine.fromLog("users", a.getOperationLog()), [usersEmail]);
  const fkTables = new Map([
    ["users", MergeEngine.fromLog("users", a.getOperationLog())],
    ["orders", MergeEngine.fromLog("orders", a.getOperationLog())],
  ]);
  const fk = FKManager.evaluate(fkTables.get("orders")!, fkTables, [ordersUserFk]);

  assert.equal(new Set(snapshots.map((snapshot) => snapshot.hash)).size, 1);
  assert.equal(unique.indexes[0].getByValues(["alice@x.com"])?.winnerRowId, "u2");
  assert.deepEqual(unique.indexes[0].getByValues(["alice@x.com"])?.loserRowIds, []);
  assert.deepEqual(a.query("SELECT * FROM users"), [
    { id: "u2", email: "alice@x.com", name: "Alicia" },
  ]);
  assert.deepEqual(a.query("SELECT * FROM orders"), [
    { id: "o1", status: "open", user_id: "u1" },
  ]);
  assert.equal(fk.childRows.has("o1"), true);
  assert.equal(fk.tombstonedParentRows.has("u1"), true);
  assert.equal(fk.metadata.get("o1")?.[0].referenceIntact, true);
});
