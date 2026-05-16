# Architecture Test Targets

- two peers inserting different rows converge to identical snapshot hashes.
- concurrent cell writes pick the same Lamport/peer/op winner everywhere.
- delete/update races keep deterministic tombstone visibility.
- duplicate unique keys select one stable winner and preserve losers.
- deleting a parent row derives stable FK visibility for children.
- compaction followed by snapshot sync converges with uncompacted peers.

