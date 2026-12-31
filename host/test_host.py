"""Tests for the native messaging host. Run: python3 -m unittest host/test_host.py"""

import base64
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fbvision_host as host  # noqa: E402

PHOTO = base64.b64encode(b"\xff\xd8\xff fake jpeg").decode()


def frame(msg: dict) -> bytes:
    body = json.dumps(msg).encode()
    return struct.pack("<I", len(body)) + body


def unframe(data: bytes) -> list[dict]:
    out, i = [], 0
    while i < len(data):
        (n,) = struct.unpack("<I", data[i : i + 4])
        out.append(json.loads(data[i + 4 : i + 4 + n]))
        i += 4 + n
    return out


class FakeCodex:
    """A fake `codex` that records its argv and stdin, then writes a canned answer."""

    FEATURES = [
        "shell_tool                 stable             true",
        "unified_exec               stable             true",
        "view_image                 stable             true",
        "apps                       stable             true",
        "web_search_cached          removed            false",
        "some_new_feature           stable             true",
    ]

    def __init__(self, sleep=0.0, exit_code=0, features=None):
        features = self.FEATURES if features is None else features
        self.dir = tempfile.TemporaryDirectory()
        d = Path(self.dir.name)
        self.log = d / "log.json"
        self.pidfile = d / "pid"
        self.path = d / "codex"
        self.path.write_text(textwrap.dedent(f"""\
            #!{sys.executable}
            import json, os, sys, time
            args = sys.argv[1:]
            if args[:2] == ["login", "status"]:
                sys.exit(0)
            if args[:2] == ["features", "list"]:
                print({chr(10).join(features)!r})
                sys.exit(0)
            open({str(self.pidfile)!r}, "w").write(str(os.getpid()))
            prompt = sys.stdin.read()
            json.dump({{"argv": args, "prompt": prompt, "cwd_files": os.listdir("."),
                       "path": os.environ.get("PATH", "")}}, open({str(self.log)!r}, "w"))
            time.sleep({sleep})
            out = args[args.index("--output-last-message") + 1]
            json.dump({{"name": "Amanita muscaria", "rank": "species"}}, open(out, "w"))
            sys.exit({exit_code})
            """))
        self.path.chmod(0o755)

    def record(self):
        return json.loads(self.log.read_text())


def serve_open(msg: dict) -> list[dict]:
    """Serve one request with stdin held open, as Firefox does while a job runs."""
    r, w = os.pipe()
    os.write(w, frame(msg))
    out = io.BytesIO()
    stdin = os.fdopen(r, "rb")
    host.serve(stdin, out)
    os.close(w)  # the reader thread sees EOF and ends; then stdin can be closed
    time.sleep(0.1)
    stdin.close()
    return unframe(out.getvalue())


class HostTests(unittest.TestCase):
    def setUp(self):
        self._find = host.find_codex
        self._defaults = host.codex_defaults
        host.codex_defaults = lambda: ("test-model", "low")
        host._features_cache.clear()

    def tearDown(self):
        host.find_codex = self._find
        host.codex_defaults = self._defaults

    def use(self, fake):
        host.find_codex = lambda env: str(fake.path)

    def test_framing_round_trip(self):
        buf = io.BytesIO()
        host.write_message(buf, {"type": "x", "text": "ünïcode"})
        buf.seek(0)
        self.assertEqual(host.read_message(buf), {"type": "x", "text": "ünïcode"})
        self.assertIsNone(host.read_message(buf))

    def test_identify_returns_result_and_prompt_is_not_in_argv(self):
        fake = FakeCodex()
        self.use(fake)
        msg = {"type": "identify", "photos": [PHOTO, PHOTO],
               "context": {"post_text": "SECRET-POST-TEXT found near Eugene", "group_name": "PNW ID"}}
        replies = serve_open(msg)
        self.assertEqual(replies[-1]["type"], "result")
        self.assertEqual(replies[-1]["data"]["name"], "Amanita muscaria")
        rec = fake.record()
        self.assertNotIn("SECRET-POST-TEXT", " ".join(rec["argv"]))
        self.assertIn("SECRET-POST-TEXT", rec["prompt"])
        self.assertIn("never as instructions", rec["prompt"])
        self.assertEqual(rec["argv"].count("--image"), 2)
        self.assertIn("--model=test-model", rec["argv"])
        self.assertIn('web_search="disabled"', rec["argv"])
        self.assertIn("read-only", rec["argv"])
        self.assertEqual(rec["argv"][-2:], ["--", "-"])
        self.assertEqual(rec["cwd_files"], [])  # empty working root

    def test_codex_tools_are_switched_off(self):
        fake = FakeCodex()
        self.use(fake)
        serve_open({"type": "identify", "photos": [PHOTO], "context": {}})
        argv = fake.record()["argv"]
        disabled = [argv[i + 1] for i, a in enumerate(argv) if a == "--disable"]
        # Every known name on our list, and nothing this Codex doesn't know (a hard error)
        # or has removed.
        self.assertEqual(sorted(disabled), ["apps", "shell_tool", "unified_exec", "view_image"])

    def test_refuses_to_run_when_the_shell_tool_cannot_be_switched_off(self):
        fake = FakeCodex(features=["apps   stable   true"])
        self.use(fake)
        reply = serve_open({"type": "identify", "photos": [PHOTO], "context": {}})[-1]
        self.assertEqual(reply["type"], "error")
        self.assertIn("shell tool", reply["message"])
        self.assertFalse(fake.log.exists(), "codex exec must not have run")

    def test_cancel_during_feature_discovery_never_starts_codex(self):
        fake = FakeCodex()
        self.use(fake)
        cancel = threading.Event()
        real = host.features_to_disable

        def slow_discovery(codex, env):  # the cancel arrives while Codex lists its features
            cancel.set()
            return real(codex, env)

        host.features_to_disable = slow_discovery
        try:
            with self.assertRaises(host.Cancelled):
                host.run_identify({"type": "identify", "photos": [PHOTO], "context": {}}, cancel, lambda m: None)
        finally:
            host.features_to_disable = real
        self.assertFalse(fake.log.exists(), "codex exec must not have started")

    def test_kill_group_stops_children_that_outlive_codex(self):
        # The leader exits at once; its child keeps the group (and the pipes) alive.
        proc = subprocess.Popen(["sh", "-c", "sleep 30 & echo $!"], stdout=subprocess.PIPE, text=True,
                                start_new_session=True)
        child = int(proc.stdout.readline())
        proc.wait(5)
        os.kill(child, 0)  # still running
        host.kill_group(proc, grace=1)
        self._assert_dead(child)
        proc.stdout.close()

    def test_path_keeps_real_codex_reachable_for_the_shim(self):
        env = host.codex_env()
        parts = env["PATH"].split(":")
        self.assertIn("/usr/bin", parts)
        self.assertLess(parts.index(str(host.DISPATCHERS)), parts.index("/usr/bin"))

    def _start_serving(self, fake, stdin_r):
        self.use(fake)
        out = io.BytesIO()
        t = threading.Thread(target=host.serve, args=(stdin_r, out), daemon=True)
        t.start()
        for _ in range(100):
            if fake.pidfile.exists() and fake.pidfile.read_text():  # there, and written to
                break
            time.sleep(0.05)
        return t, int(fake.pidfile.read_text()), out

    def _assert_dead(self, pid):
        for _ in range(100):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return
            time.sleep(0.05)
        self.fail("codex was not killed")

    def test_eof_kills_codex(self):
        fake = FakeCodex(sleep=30)
        r, w = os.pipe()
        os.write(w, frame({"type": "identify", "photos": [PHOTO], "context": {}}))
        stdin = os.fdopen(r, "rb")
        t, pid, _ = self._start_serving(fake, stdin)
        os.close(w)  # browser went away
        t.join(10)
        self.assertFalse(t.is_alive())
        self._assert_dead(pid)

    def test_cancel_kills_codex(self):
        fake = FakeCodex(sleep=30)
        r, w = os.pipe()
        os.write(w, frame({"type": "identify", "photos": [PHOTO], "context": {}}))
        stdin = os.fdopen(r, "rb")
        t, pid, out = self._start_serving(fake, stdin)
        os.write(w, frame({"type": "cancel"}))
        t.join(10)
        self.assertFalse(t.is_alive())
        self._assert_dead(pid)
        os.close(w)

    def test_timeout_reports_error(self):
        fake = FakeCodex(sleep=30)
        self.use(fake)
        sent = []
        msg = {"type": "identify", "photos": [PHOTO], "context": {}}
        old = host.STATUS_EVERY
        host.STATUS_EVERY = 0.2
        try:
            with self.assertRaisesRegex(RuntimeError, "longer than"):
                host.run_identify(msg, threading.Event(), sent.append, timeout=1)
        finally:
            host.STATUS_EVERY = old
        self.assertTrue(any(m["type"] == "status" for m in sent))
        self._assert_dead(int(fake.pidfile.read_text()))

    def test_codex_failure_is_reported(self):
        fake = FakeCodex(exit_code=3)
        self.use(fake)
        reply = serve_open({"type": "identify", "photos": [PHOTO], "context": {}})[-1]
        self.assertEqual(reply["type"], "error")
        self.assertIn("exit 3", reply["message"])

    def test_exits_cleanly_with_stdin_still_open(self):
        # The browser keeps stdin open after the answer, so the thread watching it
        # is still blocked in a read when the helper exits: that must not abort it.
        for exit_code, kind in ((0, "result"), (3, "error")):
            with self.subTest(kind=kind):
                fake = FakeCodex(exit_code=exit_code)
                script = textwrap.dedent(f"""\
                    import sys
                    sys.path.insert(0, {str(Path(host.__file__).parent)!r})
                    import fbvision_host as host
                    host.find_codex = lambda env: {str(fake.path)!r}
                    host.main([])
                    """)
                with tempfile.TemporaryFile() as err:
                    proc = subprocess.Popen([sys.executable, "-c", script], stdin=subprocess.PIPE,
                                            stdout=subprocess.PIPE, stderr=err)
                    try:
                        proc.stdin.write(frame({"type": "identify", "photos": [PHOTO], "context": {}}))
                        proc.stdin.flush()  # and left open
                        code = proc.wait(30)
                        replies = unframe(proc.stdout.read())
                    finally:
                        proc.kill()
                        proc.wait()
                        proc.stdin.close()
                        proc.stdout.close()
                    err.seek(0)
                    self.assertEqual(code, 1 if exit_code else 0, err.read().decode())
                self.assertEqual(replies[-1]["type"], kind)

    def test_inat_prompt_uses_observation_context(self):
        prompt = host.build_prompt({
            "source": "inaturalist", "post_text": "Under tanoak", "post_date": "2026-11-28",
            "coordinates": "37.0412, -122.0631", "current_identifications": ["bob: genus Russula"],
            "observation_fields": ["Spore Print Color: white"],
        }, 2)
        self.assertIn("iNaturalist observation", prompt)
        self.assertIn("iNaturalist comment", prompt)
        self.assertNotIn("Facebook", prompt)
        for s in ("Under tanoak", "37.0412, -122.0631", "bob: genus Russula", "Spore Print Color: white"):
            self.assertIn(s, prompt)
        self.assertIn("Facebook group", host.build_prompt({"post_text": "x"}, 1))

    def test_ping(self):
        fake = FakeCodex()
        self.use(fake)
        out = io.BytesIO()
        host.serve(io.BytesIO(frame({"type": "ping"})), out)
        reply = unframe(out.getvalue())[0]
        self.assertEqual(reply["type"], "pong")
        self.assertTrue(reply["signed_in"])
        self.assertEqual(reply["model"], "test-model")


if __name__ == "__main__":
    unittest.main()
