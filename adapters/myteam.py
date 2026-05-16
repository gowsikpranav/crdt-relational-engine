from __future__ import annotations

import json
import subprocess
import threading
from pathlib import Path
from typing import Any

from adapter import Adapter


class MyTeamAdapter(Adapter):
    def __init__(self) -> None:
        self._engine_root = Path(__file__).resolve().parents[1]
        self._proc = subprocess.Popen(
            ["node", "bridge/server.ts"],
            cwd=self._engine_root,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self._next_id = 1
        self._lock = threading.Lock()

    def open_peer(self, peer_id: str) -> None:
        self._request("open_peer", [peer_id])

    def apply_schema(self, peer_id: str, stmts: list[str]) -> None:
        self._request("apply_schema", [peer_id, stmts])

    def execute(
        self,
        peer_id: str,
        sql: str,
        params: tuple[Any, ...] = (),
    ) -> None:
        self._request("execute", [peer_id, sql, list(params)])

    def sync(self, peer_a: str, peer_b: str) -> None:
        self._request("sync", [peer_a, peer_b])

    def snapshot_hash(self, peer_id: str) -> str:
        return str(self._request("snapshot_hash", [peer_id]))

    def snapshot_state(self, peer_id: str) -> dict[str, list[dict[str, Any]]]:
        state = self._request("snapshot_state", [peer_id])
        if not isinstance(state, dict):
            raise RuntimeError(f"bridge returned invalid snapshot_state: {state!r}")
        return state

    def close(self) -> None:
        if self._proc.poll() is not None:
            return

        try:
            self._request("close", [])
        except Exception:
            self._proc.terminate()
        finally:
            try:
                self._proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait(timeout=2)

    def _request(self, method: str, args: list[Any]) -> Any:
        with self._lock:
            if self._proc.poll() is not None:
                stderr = self._proc.stderr.read() if self._proc.stderr else ""
                raise RuntimeError(f"bridge exited with code {self._proc.returncode}: {stderr}")

            request_id = self._next_id
            self._next_id += 1
            payload = json.dumps({"id": request_id, "method": method, "args": args})

            assert self._proc.stdin is not None
            assert self._proc.stdout is not None
            self._proc.stdin.write(payload + "\n")
            self._proc.stdin.flush()

            line = self._proc.stdout.readline()
            if not line:
                stderr = self._proc.stderr.read() if self._proc.stderr else ""
                raise RuntimeError(f"bridge closed stdout while handling {method}: {stderr}")

            response = json.loads(line)
            if response.get("id") != request_id:
                raise RuntimeError(f"bridge response id mismatch: {response!r}")
            if not response.get("ok"):
                raise RuntimeError(response.get("error") or f"bridge failed during {method}")

            return response.get("result")


Engine = MyTeamAdapter
