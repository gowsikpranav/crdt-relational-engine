# Embedded TypeScript CRDT Relational Engine

Distributed relational database engine for Anvil P-01, CRDT-Native OLTP. The
project focuses on deterministic convergence under offline writes, randomized
pairwise synchronization, uniqueness conflicts, and foreign-key tombstones.

The implementation is written in TypeScript and exposed to the Python benchmark
harness through a small subprocess adapter. It intentionally avoids networking
frameworks, background servers, and external storage so benchmark runs are
simple and reproducible.

## Project Overview

This engine accepts a focused SQL subset for table creation, inserts, updates,
deletes, indexes, and selects. Local writes are recorded as immutable CRDT
operations. Replicas synchronize by exchanging operation logs and deriving a
canonical relational snapshot from the merged CRDT state.

Primary goals:

- deterministic convergence across replicas
- idempotent pairwise sync
- stable snapshot hashes
- deterministic uniqueness arbitration
- foreign-key behavior under partition and tombstone scenarios
- benchmark-compatible Python adapter integration

## Repository Layout

- `src/`: TypeScript CRDT, SQL, sync, uniqueness, FK, and hashing engine
- `src/tests/`: unit, property, randomized, and chaos tests
- `bridge/`: Node.js stdin/stdout JSON subprocess bridge
- `adapters/`: root Python benchmark adapter copy
- `Anvil-P-E/bench-p01-crdt/adapters/myteam.py`: benchmark-local adapter
- `docs/`: architecture and submission notes
- `scripts/demo.py`: reproducible local demo
- `Dockerfile`: containerized verification run

## Architecture Summary

```mermaid
flowchart TD
  Start([Official benchmark starts])
  Contract["Adapter contract<br/>open_peer / apply_schema / execute / sync / snapshot_hash / snapshot_state / close"]
  Adapter["Python adapter<br/>adapters.myteam:Engine"]
  Bridge["Local Node subprocess bridge<br/>newline-delimited JSON over stdin/stdout"]

  OpenPeers["Create independent peers<br/>Database(A), Database(B), Database(C)"]
  ApplySchema["Apply reference schema<br/>users, orders, indexes, FK, UNIQUE"]
  ExecuteSQL["Execute local SQL while peers may be partitioned<br/>INSERT / UPDATE / DELETE"]
  Operations["Append immutable CRDT operations<br/>op_id dedupe + Lamport timestamp"]
  Sync["Pairwise bidirectional sync<br/>A <-> B, B <-> C, A <-> C until quiescent"]
  Merge["Merge operation sets deterministically<br/>commutative + associative + idempotent"]
  CellMerge["Resolve rows at cell level<br/>independent LWW registers per column"]
  Constraints["Derive relational constraints<br/>unique arbitration + FK tombstone policy"]
  Snapshot["Export canonical visible snapshot<br/>hide tombstones and uniqueness losers"]
  Hash["Compute SHA-256 snapshot hash<br/>stable table, row, and field ordering"]
  Report["Generate report.json<br/>all benchmark assertions"]
  End([Deterministic merged state on every peer])

  Start --> Contract --> Adapter --> Bridge --> OpenPeers --> ApplySchema --> ExecuteSQL
  ExecuteSQL --> Operations --> Sync --> Merge --> CellMerge --> Constraints --> Snapshot --> Hash --> Report --> End

  Sync -. "duplicate delivery safe" .-> Operations
  Merge -. "same operation set on all peers" .-> Snapshot
  Constraints -. "eventual uniqueness" .-> Snapshot
  Constraints -. "tombstoned parents are referentially live" .-> Snapshot
```

Each benchmark peer maps to exactly one independent TypeScript `Database`
instance inside `bridge/server.ts`. Pairwise sync merges the two peers'
operation logs and replaces both sides with the canonical merged log.

The bridge protocol is newline-delimited JSON over stdin/stdout. There is no
HTTP server, gRPC service, websocket, or network dependency.

## CRDT Semantics

Writes are represented as immutable operations with globally unique `op_id`
values. Each operation contains:

- table name
- primary key
- field name
- scalar value
- operation type, `set` or `delete`
- Lamport timestamp
- originating peer id

Rows are modeled as cell-level LWW registers. Independent column updates merge
without overwriting unrelated fields. Deletes are represented as row
tombstones, not physical removals from the CRDT log.

### Cell-Level Merge

Different columns merge independently. If one peer updates `users.name` while
another peer updates `users.email`, the merged row preserves both writes. The
engine does not collapse an entire row to a single last-writer-wins value.

Merge properties covered by tests:

- associative operation-log merge
- commutative merge
- idempotent replay
- deterministic row and table hashing
- repeated sync quiescence

## Uniqueness Handling

Unique constraints are evaluated after CRDT merge as deterministic derived
state. Offline inserts are not rejected locally because a peer cannot know the
global unique-key set during partition.

When duplicate unique values are discovered, the engine performs eventual deterministic arbitration.
Candidates are sorted by:

1. Lamport timestamp
2. peer id
3. primary key

The first candidate is the winner. Losers remain in the CRDT log but are hidden
from visible benchmark snapshots. Conflict metadata is generated
deterministically for repeatable hashing and debugging.

## Foreign-Key Tombstone Policy

Declared benchmark policy: `tombstone`.

If a child row references a deleted parent:

- the parent remains internally as a CRDT tombstone
- tombstoned parents remain referentially live for FK resolution
- the parent is excluded from visible `snapshot_state()`
- the child remains visible and keeps its original foreign-key value
- deterministic FK decisions are derived from merged CRDT state

This policy avoids physical deletion while preserving enough metadata for
stable future merges and partition healing.

## Deterministic Convergence Guarantees

The implementation avoids nondeterministic iteration in benchmark-visible
state. Before hashing or exporting snapshots, it canonicalizes:

- tables
- rows
- fields
- operation order
- unique-conflict metadata
- index entries
- snapshot objects

`snapshot_hash()` hashes the canonical visible relational state, not
replica-local metadata such as peer summaries or raw Map insertion order.
This stable canonical serialization prevents hash drift when two peers have the
same logical state.

Repeated pairwise sync is expected to stabilize:

```text
A <-> B
A <-> B
A <-> B
```

After the first successful exchange, later exchanges should report no state
change and preserve the same hashes.

## Setup

Install dependencies:

```bash
npm ci
```

For a clean judge machine that expects the standard npm workflow, this also
works:

```bash
npm install
```

Run the TypeScript test suite:

```bash
npm test
```

On Windows PowerShell, if script execution blocks `npm`, use:

```bash
npm.cmd test
```

## Benchmark Instructions

QUICK CHECK:

```bash
cd Anvil-P-E/bench-p01-crdt
python self_check.py \
  --adapter adapters.myteam:Engine \
  --fk-policy tombstone \
  --quick
```

Full self-check:

```bash
cd Anvil-P-E/bench-p01-crdt
python self_check.py --adapter adapters.myteam:Engine --fk-policy tombstone
```

Expected result:

```text
WEIGHTED SCORE 1.00 / 1.00
```

## Randomized Test Commands

TypeScript randomized and chaos tests:

```bash
npm test
```

FULL RANDOMIZED RUN:

```bash
cd Anvil-P-E/bench-p01-crdt
python run.py \
  --adapter adapters.myteam:Engine \
  --fk-policy tombstone \
  --randomized-seeds 9999 31415 27182 16180 11235 \
  --rand-peers 5 \
  --rand-ops 150 \
  --out report.json
```

From the repository root, the same run is available as:

```bash
npm run benchmark:expected
```

On Windows PowerShell, prefer the command shim:

```powershell
npm.cmd run benchmark:expected
```

Demo script from the project root:

```bash
python scripts/demo.py
```

The demo opens three disconnected peers, applies duplicate email, parent
delete, child insert, and concurrent update operations, then performs pairwise
sync and prints the final identical hashes.

## Docker Usage

Build:

```bash
docker build -t p01-crdt-engine .
```

Run:

```bash
docker run --rm p01-crdt-engine
```

The container runs the benchmark quick `self_check.py` by default.

## Limitations

- SQL support is intentionally scoped to the benchmark subset.
- The engine is in-memory; no durable storage backend is included.
- The adapter is designed for benchmark subprocess execution, not production
  service deployment.
- Foreign-key behavior is implemented as deterministic derived visibility
  policy rather than full SQL database enforcement.
- This prototype prioritizes deterministic convergence correctness over
  performance optimization.
- Correctness, determinism, and reproducibility are prioritized over throughput
  tuning.

## Dependency Disclosure

| Dependency | Purpose |
|---|---|
| TypeScript | implementation language for the CRDT engine |
| Node.js | runtime for TypeScript execution and subprocess bridge |
| Node `crypto` | SHA-256 snapshot and metadata hashing |
| Node `readline` | stdin/stdout JSON-line IPC bridge |
| Python 3 | benchmark harness and adapter runtime |
| Python `subprocess` | starts the Node bridge from the adapter |
| Python `json` | request/response encoding for adapter IPC |
| npm | reproducible dependency installation |
| `@types/node` | development-time Node type definitions |

No database server, HTTP framework, gRPC library, websocket infrastructure, or
external runtime service is required.

## Reproducibility

Known-good verification:

```bash
npm.cmd test
cd Anvil-P-E/bench-p01-crdt
python self_check.py --adapter adapters.myteam:Engine --fk-policy tombstone --quick
```

Recent local verification:

- TypeScript suite: `78/78` passing
- Benchmark quick self-check: `1.00 / 1.00`

For deeper design details, see:

- `docs/architecture.md`
- `docs/submission.md`
