from __future__ import annotations

import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BENCH = ROOT / "Anvil-P-E" / "bench-p01-crdt"

sys.path.insert(0, str(BENCH))

from adapters.myteam import Engine  # noqa: E402
from scenarios.reference import SCHEMA  # noqa: E402


def print_hashes(adapter: Engine, label: str) -> dict[str, str]:
    hashes = {peer: adapter.snapshot_hash(peer) for peer in ["A", "B", "C"]}
    print(f"\n{label}")
    for peer, digest in hashes.items():
      print(f"  {peer}: {digest}")
    print(f"  identical: {len(set(hashes.values())) == 1}")
    return hashes


def main() -> int:
    adapter = Engine()

    try:
        print("Distributed CRDT relational demo")
        print("Focus: correctness under partition")
        print("\n1. Open three disconnected peers: A, B, C")

        for peer in ["A", "B", "C"]:
            adapter.open_peer(peer)
            adapter.apply_schema(peer, SCHEMA)

        print("\n2. Apply concurrent partitioned operations")
        print("  A inserts u1 and u2")
        adapter.execute(
            "A",
            "INSERT INTO users (id, email, name) VALUES (?, ?, ?)",
            ("u1", "alice@x.com", "Alice"),
        )
        adapter.execute(
            "A",
            "INSERT INTO users (id, email, name) VALUES (?, ?, ?)",
            ("u2", "bob@x.com", "Bob"),
        )

        print("  B inserts duplicate email alice@x.com as u3")
        adapter.execute(
            "B",
            "INSERT INTO users (id, email, name) VALUES (?, ?, ?)",
            ("u3", "alice@x.com", "Alice2"),
        )

        print("  A shares u1 with C, then C deletes parent u1")
        adapter.sync("A", "C")
        adapter.execute("C", "DELETE FROM users WHERE id = ?", ("u1",))

        print("  A concurrently inserts child order o1 referencing u1")
        adapter.execute(
            "A",
            "INSERT INTO orders (id, user_id, status, total_cents) VALUES (?, ?, ?, ?)",
            ("o1", "u1", "pending", 1200),
        )

        print("  A and B concurrently update different columns on u1")
        adapter.sync("A", "B")
        adapter.execute("A", "UPDATE users SET name = ? WHERE id = ?", ("Alice Cooper", "u1"))
        adapter.execute("B", "UPDATE users SET email = ? WHERE id = ?", ("alice@ex.org", "u1"))

        print_hashes(adapter, "Hashes before final healing")

        print("\n3. Pairwise sync: A<->B, B<->C, A<->C")
        for _ in range(3):
            adapter.sync("A", "B")
            adapter.sync("B", "C")
            adapter.sync("A", "C")

        final_hashes = print_hashes(adapter, "4. Final convergence")

        print("\nVisible canonical state on A")
        print(json.dumps(adapter.snapshot_state("A"), indent=2, sort_keys=True))

        if len(set(final_hashes.values())) != 1:
            print("ERROR: peers did not converge", file=sys.stderr)
            return 1

        print("\nResult: PASS - all peers converged to identical hashes")
        return 0
    finally:
        adapter.close()


if __name__ == "__main__":
    raise SystemExit(main())
