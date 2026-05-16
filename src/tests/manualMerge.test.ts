import { strict as assert } from "node:assert";
import { test } from "node:test";

import { Database } from "../relational/Database.ts";

test("manual cell-level merge preserves independent updates", () => {

  // -------------------------
  // Create two peers
  // -------------------------

  const peerA = new Database("A");
  const peerB = new Database("B");

  // -------------------------
  // Initial insert
  // -------------------------

  peerA.execute(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT,
      name TEXT
    )
  `);

  // sync schema
  peerB.execute(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT,
      name TEXT
    )
  `);

  peerA.execute(`
    INSERT INTO users (id, email, name)
    VALUES ('u1', 'alice@x.com', 'Alice')
  `);

  // -------------------------
  // Initial sync
  // -------------------------

  peerA.syncWith(peerB);

  // -------------------------
  // Concurrent offline updates
  // -------------------------

  peerA.execute(`
    UPDATE users
    SET name='Alice Cooper'
    WHERE id='u1'
  `);

  peerB.execute(`
    UPDATE users
    SET email='alice@ex.org'
    WHERE id='u1'
  `);

  // -------------------------
  // Merge
  // -------------------------

  peerA.syncWith(peerB);

  // -------------------------
  // Read merged state
  // -------------------------

  const rowA = peerA.selectOne("users", "u1");
  const rowB = peerB.selectOne("users", "u1");

  // -------------------------
  // Assertions
  // -------------------------

  assert.equal(rowA.name, "Alice Cooper");
  assert.equal(rowA.email, "alice@ex.org");

  assert.equal(rowB.name, "Alice Cooper");
  assert.equal(rowB.email, "alice@ex.org");

  // deterministic convergence
  assert.deepEqual(rowA, rowB);
});
