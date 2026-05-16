import { createInterface } from "node:readline/promises";

import { Database } from "../src/relational/Database.ts";
import {
  asArray,
  asString,
  asStringArray,
  bindParams,
  commandName,
  formatError,
  parseRequest,
  positionalArgs,
  type JsonValue,
  type RequestMessage,
  writeResponse,
} from "./ipc.ts";

const peers = new Map<string, Database>();

const rl = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

for await (const line of rl) {
  if (line.trim().length === 0) {
    continue;
  }

  let request: RequestMessage;

  try {
    request = parseRequest(line);
  } catch (error) {
    writeResponse(0, false, undefined, `invalid request: ${formatError(error)}`);
    continue;
  }

  try {
    const command = commandName(request);
    const result = dispatch(command, request);
    writeResponse(request.id, true, result);

    if (command === "close") {
      process.exit(0);
    }
  } catch (error) {
    writeResponse(request.id, false, undefined, formatError(error));
  }
}

function dispatch(command: string, request: RequestMessage): JsonValue | void {
  const args = positionalArgs(request);

  switch (command) {
    case "open_peer": {
      const peerId = request.peer ?? asString(args[0], "peer_id");
      peers.set(peerId, new Database(peerId));
      return;
    }

    case "apply_schema": {
      const peerId = request.peer ?? asString(args[0], "peer_id");
      const stmts = request.stmts ?? args[1];
      const peer = requirePeer(peerId);

      for (const stmt of asStringArray(stmts, "stmts")) {
        peer.execute(stmt);
      }

      return;
    }

    case "execute": {
      const peerId = request.peer ?? asString(args[0], "peer_id");
      const sql = request.sql ?? asString(args[1], "sql");
      const params = request.params ?? asArray(args[2] ?? [], "params");

      requirePeer(peerId).execute(bindParams(sql, params));
      return;
    }

    case "sync": {
      const peerA = request.peer_a ?? asString(args[0], "peer_a");
      const peerB = request.peer_b ?? asString(args[1], "peer_b");
      requirePeer(peerA).syncWith(requirePeer(peerB));
      return;
    }

    case "snapshot_hash": {
      const peerId = request.peer ?? asString(args[0], "peer_id");
      return requirePeer(peerId).snapshotHash();
    }

    case "snapshot_state": {
      const peerId = request.peer ?? asString(args[0], "peer_id");
      return requirePeer(peerId).snapshotState() as JsonValue;
    }

    case "close":
      peers.clear();
      return;

    default:
      throw new Error(`unknown command: ${command}`);
  }
}

function requirePeer(peerId: string): Database {
  const peer = peers.get(peerId);

  if (!peer) {
    throw new Error(`unknown peer: ${peerId}`);
  }

  return peer;
}
