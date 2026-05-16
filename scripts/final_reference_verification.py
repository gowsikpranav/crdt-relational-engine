from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
BENCH = ROOT / "Anvil-P-E" / "bench-p01-crdt"

sys.path.insert(0, str(BENCH))

from adapters.myteam import Engine  # noqa: E402
from scenarios.reference import FINAL_SYNC_ORDER, OPERATIONS, PEERS, SCHEMA, Stmt, Sync  # noqa: E402


def assert_equal(actual: Any, expected: Any, label: str) -> None:
    if actual != expected:
        raise AssertionError(f"{label}: expected {expected!r}, got {actual!r}")


def main() -> int:
    adapter = Engine()

    try:
        for peer in PEERS:
            adapter.open_peer(peer)
            adapter.apply_schema(peer, SCHEMA)

        for operation in OPERATIONS:
            if isinstance(operation, Stmt):
                adapter.execute(operation.peer, operation.sql, operation.params)
            elif isinstance(operation, Sync):
                adapter.sync(operation.a, operation.b)
            else:
                raise TypeError(f"unknown operation: {operation!r}")

        for left, right in FINAL_SYNC_ORDER:
            adapter.sync(left, right)

        hashes = {peer: adapter.snapshot_hash(peer) for peer in PEERS}
        states = {peer: adapter.snapshot_state(peer) for peer in PEERS}
        canonical_state = states[PEERS[0]]

        assert_equal(len(set(hashes.values())), 1, "all peers identical hash count")
        assert_equal(states, {peer: canonical_state for peer in PEERS}, "all peers identical state")

        users = canonical_state.get("users", [])
        orders = canonical_state.get("orders", [])
        users_by_id = {row["id"]: row for row in users}
        orders_by_id = {row["id"]: row for row in orders}

        assert_equal(sorted(users_by_id), ["u2", "u3"], "visible user winners")
        assert_equal(users_by_id["u2"]["email"], "bob@x.com", "u2 email winner")
        assert_equal(users_by_id["u3"]["email"], "alice@x.com", "duplicate email winner")
        assert_equal("u1" in users_by_id, False, "u1 hidden by tombstone")
        assert_equal(orders_by_id["o1"]["user_id"], "u1", "order keeps tombstoned parent reference")
        assert_equal(orders_by_id["o1"]["status"], "pending", "order status")
        assert_equal(orders_by_id["o1"]["total_cents"], 1200, "order total")

        emails = [row["email"] for row in users]
        assert_equal(len(emails), len(set(emails)), "visible unique emails")

        print("OFFICIAL REFERENCE VERIFICATION: PASS")
        print("hashes:")
        for peer, digest in hashes.items():
            print(f"  {peer}: {digest}")
        print("canonical_state:")
        print(json.dumps(canonical_state, indent=2, sort_keys=True))
        print("checks:")
        print("  all peers identical: true")
        print("  same hashes: true")
        print("  same winners: true")
        print("  tombstone FK behavior: true")
        return 0
    finally:
        adapter.close()


if __name__ == "__main__":
    raise SystemExit(main())
