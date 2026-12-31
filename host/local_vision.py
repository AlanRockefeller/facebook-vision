#!/usr/bin/env python3
"""Starts the copy of Vision on this computer when it's needed, and stops it when it isn't.

The folder is the one given to `install-host.sh --local-vision DIR`, never one the browser
names. It holds `serve_local.py`, which serves Vision's API at 127.0.0.1:$PORT, and its
`.venv`. The server takes about 10 GB of memory, so it isn't left running.

start() returns at once. A supervisor of its own session outlives the helper and the
browser: it runs the server, and stops it after IDLE seconds without a new answer, whoever
asked. A server that something else started is used, but never stopped.
"""

from __future__ import annotations

import fcntl
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

PORT = 8020
IDLE = 20 * 60
POLL = 30.0
RETRY_AFTER = 5 * 60  # after a start that failed
MIN_FREE_GB = 14  # it takes about 10; leave some for everything else

_direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def state_dir() -> Path:
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    d = Path(runtime) / "facebook-vision" if runtime else Path.home() / ".cache/facebook-vision/run"
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    return d


def health(port: int) -> dict | None:
    """The server's own report, {} if something else answers there, None if nothing does."""
    try:
        with _direct.open(f"http://127.0.0.1:{port}/api/health", timeout=5) as r:
            found = json.load(r)
        return found if isinstance(found, dict) else {}
    except (ValueError, urllib.error.HTTPError, TimeoutError):
        return {}
    except OSError:
        return None


def free_gb() -> float | None:
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) / 2**20
    except (OSError, ValueError):
        pass
    return None


def start(folder: str | None, port: int = PORT, idle: float = IDLE, poll: float = POLL) -> dict:
    """Starts the server unless it's there. {"why": why it can't answer right now}, in words
    that follow "Not on this computer:"."""
    if not folder:
        return {"why": "it isn't running"}
    python, script = Path(folder) / ".venv/bin/python", Path(folder) / "serve_local.py"
    if not (python.is_file() and script.is_file()):
        return {"why": f"{folder} has no serve_local.py with a .venv"}
    state = state_dir()
    # The supervisor inherits this lock and holds it as long as it lives, so there's one.
    with open(state / "lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {"why": "it's starting up"}
        if health(port) is not None:
            return {"why": "it's still loading"}  # started by something else just now
        failed = state / "failed"
        try:
            if 0 <= time.time() - failed.stat().st_mtime < RETRY_AFTER:
                return {"why": failed.read_text()}
        except OSError:
            pass
        free = free_gb()
        if free is not None and free < MIN_FREE_GB:
            return {"why": f"only {free:.0f} GB of memory is free, and it needs {MIN_FREE_GB} to start"}
        subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), "supervise", folder, str(lock.fileno()), str(port), str(idle), str(poll)],
            pass_fds=(lock.fileno(),), start_new_session=True, cwd="/",
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    return {"why": "it's starting up"}


def stop(server: subprocess.Popen) -> None:
    if server.poll() is not None:
        return
    server.terminate()  # it takes no new requests, finishes the ones it has, and exits
    try:
        server.wait(30)
    except subprocess.TimeoutExpired:
        server.kill()
        server.wait()


def supervise(folder: str, port: int, idle: float, poll: float) -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # through the finally below
    state = state_dir()
    log, failed = state / "server.log", state / "failed"
    failed.unlink(missing_ok=True)
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME")}
    env["PORT"] = str(port)
    # If the supervisor is killed outright, the server goes too.
    setpriv = shutil.which("setpriv", path="/usr/bin:/bin")
    tied = [setpriv, "--pdeathsig", "TERM", "--"] if setpriv else []
    with open(log, "w") as err:
        server = subprocess.Popen(
            [*tied, str(Path(folder) / ".venv/bin/python"), str(Path(folder) / "serve_local.py")],
            cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=err, stderr=err,
        )
    try:
        answered, active, ready = None, time.monotonic(), False
        while True:
            try:
                code = server.wait(poll)
                break
            except subprocess.TimeoutExpired:
                pass
            found = health(port) or {}
            ready = ready or (found.get("preload") or {}).get("state") == "ready"
            queue = found.get("queue") or {}
            count = queue.get("batches")  # how many finds it has answered
            if queue.get("queued_jobs") or (count is not None and count != answered):
                answered, active = count, time.monotonic()
            elif time.monotonic() - active > idle:
                return
        # It ended by itself. Don't try again at every press if it can't start; but it's no
        # failure if someone stopped it, or another server had taken the port.
        if not ready and code not in (0, -signal.SIGTERM) and health(port) is None:
            failed.write_text(f"it couldn't start (exit {code}; see {log})")
    finally:
        stop(server)


if __name__ == "__main__":
    if len(sys.argv) != 7 or sys.argv[1] != "supervise":
        sys.exit("Started by fbvision_host.py. See the README.")
    _, _, folder_, _lock_fd, port_, idle_, poll_ = sys.argv  # the lock is held by being open
    supervise(folder_, int(port_), float(idle_), float(poll_))
