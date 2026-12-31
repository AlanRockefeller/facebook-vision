"""Starting and stopping the Vision on this computer, with a small fake server."""

import json
import os
import socket
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import local_vision as lv  # noqa: E402

SERVER = """\
    import http.server, json, os, sys
    open("pids", "a").write(f"{os.getpid()}\\n")
    if os.path.exists("broken"):
        sys.exit(3)
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def do_GET(self):
            n = int(open("answers").read()) if os.path.exists("answers") else 0
            body = json.dumps({"preload": {"state": "ready"}, "queue": {"batches": n, "queued_jobs": int(os.path.exists("busy"))}}).encode()
            self.send_response(200); self.end_headers(); self.wfile.write(body)
    http.server.HTTPServer(("127.0.0.1", int(os.environ["PORT"])), H).serve_forever()
    """


def alive(pid):
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return False


class LocalVisionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name) / "vision"
        (self.dir / ".venv/bin").mkdir(parents=True)
        (self.dir / ".venv/bin/python").symlink_to(sys.executable)
        (self.dir / "serve_local.py").write_text(textwrap.dedent(SERVER))
        for p in (mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": tmp.name}), mock.patch.object(lv, "free_gb", lambda: 64)):
            p.start()
            self.addCleanup(p.stop)
        self.state = Path(tmp.name) / "facebook-vision"
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.addCleanup(self.end)

    def end(self):
        for pid in self.pids():
            if alive(pid):
                os.kill(pid, 15)
        self.until(lambda: not any(map(alive, self.pids())))
        self.until(self.unlocked)

    def pids(self):
        f = self.dir / "pids"
        return [int(x) for x in f.read_text().split()] if f.exists() else []

    def unlocked(self):
        import fcntl
        if not (self.state / "lock").exists():
            return True
        with open(self.state / "lock", "w") as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return True
            except BlockingIOError:
                return False

    def until(self, ok, seconds=10):
        end = time.monotonic() + seconds
        while not ok():
            self.assertLess(time.monotonic(), end, "timed out")
            time.sleep(0.02)

    def start(self, idle=60.0, poll=0.05):
        return lv.start(str(self.dir), self.port, idle, poll)["why"]

    def up(self):
        return bool(lv.health(self.port))

    def test_nothing_set_up(self):
        self.assertEqual(lv.start(None), {"why": "it isn't running"})
        self.assertIn("has no serve_local.py", lv.start(str(self.dir.parent))["why"])

    def test_starts_one_and_stops_it_when_idle(self):
        self.assertEqual(self.start(idle=1.0), "it's starting up")
        self.assertEqual(self.start(idle=1.0), "it's starting up")
        self.until(self.up)
        for n in range(1, 8):  # answers keep it up well past the idle time
            (self.dir / "answers").write_text(str(n))
            time.sleep(0.25)
            self.assertTrue(self.up())
        self.until(lambda: not self.up())
        self.until(self.unlocked)
        self.assertEqual(len(self.pids()), 1)
        self.assertFalse((self.state / "failed").exists())
        self.start()  # and again when it's next needed
        self.until(self.up)

    def test_not_stopped_while_a_find_is_running(self):
        (self.dir / "busy").touch()
        self.start(idle=0.3)
        self.until(self.up)
        time.sleep(1.0)
        self.assertTrue(self.up())
        (self.dir / "busy").unlink()
        self.until(lambda: not self.up())

    def test_one_started_by_something_else_is_left_alone(self):
        other = subprocess.Popen([sys.executable, "serve_local.py"], cwd=self.dir, env={**os.environ, "PORT": str(self.port)})
        self.addCleanup(lambda: (other.kill(), other.wait()))
        self.until(self.up)
        self.assertEqual(self.start(idle=0.0), "it's still loading")
        time.sleep(0.3)
        self.assertEqual(self.pids(), [other.pid])
        self.assertIsNone(other.poll())

    def test_a_failed_start_is_not_repeated_at_every_press(self):
        (self.dir / "broken").touch()
        self.start()
        self.until((self.state / "failed").exists)
        self.until(self.unlocked)
        self.assertIn("couldn't start (exit 3", self.start())
        self.assertEqual(len(self.pids()), 1)
        (self.dir / "broken").unlink()
        old = time.time() - lv.RETRY_AFTER - 1
        os.utime(self.state / "failed", (old, old))
        self.assertEqual(self.start(), "it's starting up")
        self.until(self.up)
        self.assertFalse((self.state / "failed").exists())

    def test_too_little_memory(self):
        with mock.patch.object(lv, "free_gb", lambda: 6.2):
            self.assertIn("only 6 GB of memory is free", self.start())
        self.assertEqual(self.pids(), [])

    def test_the_helper_takes_the_folder_from_its_config_only(self):
        import io
        import fbvision_host as host
        from test_host import frame, unframe
        for config, why in (({}, "it isn't running"), ({"local_vision": "/nowhere"}, "/nowhere has no serve_local.py with a .venv")):
            out = io.BytesIO()
            with mock.patch.object(host, "load_config", lambda config=config: config):
                host.serve(io.BytesIO(frame({"type": "vision_start", "folder": str(self.dir)})), out)
            self.assertEqual(unframe(out.getvalue()), [{"type": "vision_start", "data": {"why": why}}])


class InstallTests(unittest.TestCase):
    def test_local_vision_is_kept_by_a_later_install_and_can_be_removed(self):
        src = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory() as tmp:
            home, here = Path(tmp) / "home", Path(tmp) / "host"
            home.mkdir()
            here.mkdir()
            for f in ("install-host.sh", "fbvision_host.py"):
                (here / f).write_bytes((src / f).read_bytes())
            vision = Path(tmp) / "my vision"
            (vision / ".venv/bin").mkdir(parents=True)
            env = {"HOME": str(home), "PATH": os.environ["PATH"]}
            run = lambda *a: subprocess.run(["bash", str(here / "install-host.sh"), *a], env=env, capture_output=True, text=True)  # noqa: E731
            config = lambda: json.loads((here / "host-config.json").read_text())  # noqa: E731
            self.assertNotEqual(run("--local-vision", str(vision)).returncode, 0, "no server in it")
            self.assertNotEqual(run("--local-vision").returncode, 0)
            (vision / "serve_local.py").touch()
            (vision / ".venv/bin/python").symlink_to(sys.executable)
            self.assertEqual(run("--local-vision", str(vision)).returncode, 0)
            self.assertEqual(config(), {"local_vision": str(vision)})
            self.assertEqual(run("--firefox-only").returncode, 0)
            self.assertEqual(config()["local_vision"], str(vision))
            self.assertIn("codex", config())
            self.assertEqual(run("--local-vision", "none").returncode, 0)
            self.assertNotIn("local_vision", config())


if __name__ == "__main__":
    unittest.main()
