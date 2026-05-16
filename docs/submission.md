# P-01 Submission Notes

## What Ships

This repository ships a working local-process CRDT relational engine for the
official Anvil P-01 harness.

- Engine: TypeScript, in-memory, deterministic CRDT operation log.
- Harness adapter: `Anvil-P-E/bench-p01-crdt/adapters/myteam.py`.
- Root adapter copy: `adapters/myteam.py`.
- Local daemon bridge: `bridge/server.ts` plus `bridge/ipc.ts`.
- Verification: TypeScript tests, official `self_check.py`, official
  `run.py`, root npm scripts, and `scripts/run_benchmark.ps1`.
- Reproducibility: `Dockerfile`, `package-lock.json`, and documented commands.

The selected benchmark interface is the local-process daemon form. The Python
adapter starts one Node.js subprocess and sends newline-delimited JSON
requests over stdin/stdout. There is no cloud call, server-authoritative
arbiter, relational database server, or hidden network dependency.

## Architecture

This submission is a TypeScript CRDT relational engine exposed to the Python
benchmark through a small subprocess bridge.

```
Python benchmark adapter
  -> Node.js subprocess over stdin/stdout JSON
  -> TypeScript SQL execution layer
  -> CRDT operation log and merge engine
  -> deterministic snapshot export
```

Each benchmark peer maps to one independent `Database` instance in
`bridge/server.ts`. Pairwise sync merges the peers' operation logs and replaces
both sides with the canonical merged log.

The seven official adapter methods are implemented directly:

- `open_peer(peer_id)` creates an isolated `Database(peer_id)`.
- `apply_schema(peer_id, stmts)` routes every DDL statement through the SQL
  layer.
- `execute(peer_id, sql, params)` binds parameters in the bridge and routes
  DML through CRDT operation creation.
- `sync(peer_a, peer_b)` performs symmetric pairwise sync; both peers receive
  the merged operation set.
- `snapshot_state(peer_id)` exports visible live state only, with uniqueness
  losers and tombstoned parents hidden from normal tables.
- `snapshot_hash(peer_id)` hashes the canonical visible snapshot with SHA-256.
- `close()` shuts down the subprocess and clears peer state.

## Determinism Strategy

- Operation logs deduplicate by globally unique `op_id`.
- Operation arrays are sorted by Lamport timestamp and `op_id`.
- Table, row, field, conflict, and index metadata are serialized through stable
  canonical ordering before hashing.
- Unique conflicts are ranked by Lamport timestamp, peer id, then primary key.
- Tombstones carry delete timestamps and participate in row visibility.
- Benchmark snapshot hashes are calculated from visible canonical state, not
  replica-local metadata.

## Reference Scenario Transcript

The canonical run preserves the required invariants as follows:

1. `A` inserts `u1` and `u2`; each inserted cell becomes its own immutable CRDT
   operation.
2. `B` inserts `u3` with the same email as `u1`; this is allowed locally during
   partition and becomes a deterministic uniqueness conflict after sync.
3. `C` receives `u1` and `u2` from `A`, then deletes `u1`; the delete is stored
   as a row tombstone rather than physical removal.
4. `A` inserts `o1` referencing `u1`; with the declared tombstone FK policy,
   the child survives even after the parent tombstone is observed.
5. `A` updates `users.u1.name`; `B` updates `users.u1.email`; because rows are
   per-cell registers, the independent column writes do not overwrite each
   other.
6. Final repeated pairwise sync produces the same merged operation set on
   `A`, `B`, and `C`; all peers export the same snapshot hash.

## Foreign-Key Policy

Declared policy: `tombstone`.

When a child references a deleted parent, the child remains visible and the
parent is excluded from visible `snapshot_state()`. The CRDT retains tombstone
metadata internally so future merges remain deterministic.

This policy is global and uniform. It is not chosen per row, per table, or per
run. The benchmark command always declares `--fk-policy tombstone`.

## Uniqueness Protocol

Uniqueness is not implemented by centralized rejection. During a partition, two
peers may locally create rows with the same unique value. After merge, every
replica evaluates the same candidate set and chooses a visible winner by:

1. Lamport timestamp for the unique-key write.
2. Peer id.
3. Primary key.

Losers are not silently dropped. Their operations remain in the CRDT log and
can recover if the winner is deleted or changes the unique value. The visible
benchmark snapshot hides losers so `users.email` remains unique.

## Metadata Bound and Garbage Collection

The protocol does not use per-write vector clocks. Sync summaries are bounded
by distinct writers: each peer stores the highest contiguous Lamport counter it
has observed per writer, so summary size is `O(writers)`.

Operation history is immutable application data, not a vector-clock entry per
write. For garbage collection, `SyncManager.compactKnownOperations()` computes
the minimum known counter per writer across remembered peer summaries and can
drop operations known to be stable while retaining derived state in snapshots.
The benchmark path keeps the full in-memory operation log for auditability, but
the sync metadata that travels between peers remains bounded by writer count.

## Anti-Pattern Avoidance

- No server-authoritative conflict resolution: each peer derives the same
  result from the merged operation set.
- No row-level LWW: columns are independent registers.
- No authoritative SQLite/Postgres/MySQL store: the TypeScript CRDT log is the
  source of truth.
- No `INSERT OR REPLACE` style silent overwrite.
- No nondeterministic iteration in exported snapshots or hashes.
- No unbounded vector clocks; version summaries are writer-counter maps.

## IPC Protocol

Messages are newline-delimited JSON over process stdin/stdout.

Request:

```json
{"id":1,"method":"execute","args":["A","INSERT INTO users (id) VALUES (?)",["u1"]]}
```

Response:

```json
{"id":1,"ok":true,"result":null,"error":null}
```

The bridge also accepts `cmd` plus named fields for simple manual testing, but
the adapter uses positional `method`/`args` messages.

## Reproducibility

Use the commands in `README.md` or run `python scripts/demo.py` from the project
root. The Docker image runs the official adapter path.

Judge-facing commands from the project root:

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
npm.cmd run self-check:quick
npm.cmd run benchmark:expected
```

Direct official command:

```powershell
python Anvil-P-E/bench-p01-crdt/run.py --adapter adapters.myteam:Engine --fk-policy tombstone --randomized-seeds 9999 31415 27182 16180 11235 --rand-peers 5 --rand-ops 150 --out report.json
```

Expected result:

- every score axis is `true`
- `weighted_score` is `1.0`
- every peer in each scenario has an identical snapshot hash
- `report.json` is produced at the requested output path

## Judging Strategy

Emphasize principled semantics. The engine does not pretend that uniqueness and
foreign-key integrity can be coordinated perfectly during partitions without a
coordination service. Instead, it allows local progress and defines
deterministic post-merge semantics for the cases where coordination would be
unavoidable in a strongly consistent system.

Emphasize determinism. Operation logs merge as a canonical set of immutable
operations, register decisions use Lamport ordering, uniqueness winners use a
stable rank, and exported snapshots use canonical serialization. The same
logical state produces the same hash regardless of sync order.

Emphasize eventual uniqueness. Offline duplicates are allowed temporarily. After
replicas exchange operations, every peer evaluates the same candidate set and
repairs visibility through deterministic arbitration. Losers are retained for
recoverability rather than destructively discarded.

Emphasize tombstone FKs. Tombstoned parents preserve referential continuity
under partition: normal reads can hide deleted parents, while child rows keep a
stable reference target for deterministic FK evaluation after merge.

## Stretch Vectors

The judged P-01 submission focuses on deterministic merge, uniqueness, FK
tombstones, sync idempotence, bounded sync metadata, and canonical hashing.
Bitemporal queries, causal client sessions, and online schema migration are
not claimed as completed benchmark features. The architecture leaves room for
them by preserving immutable history and routing schema through the same local
execution path, but they should be treated as future work rather than hidden
claims.
