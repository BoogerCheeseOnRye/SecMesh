"""Package checks for the SecMesh Python wrapper (stdlib unittest)."""

from __future__ import annotations

import contextlib
import http.client
import io
import subprocess
import sys
import threading
import unittest
from pathlib import Path

from secmesh import __version__
from secmesh.cli import app_dir, make_server, selftest

ROOT = Path(__file__).resolve().parent.parent


class BundleTests(unittest.TestCase):
    def test_version_is_semver(self) -> None:
        self.assertRegex(__version__, r"^\d+\.\d+\.\d+$")

    def test_bundle_contains_v2_console(self) -> None:
        root = app_dir()
        console = (root / "crosslab" / "security_defender.html").read_text(
            encoding="utf-8", errors="replace"
        )
        self.assertIn("X448", console)
        self.assertIn("FrodoKEM", console)
        self.assertTrue((root / "lib" / "three.module.js").is_file())

    def test_selftest_returns_ok(self) -> None:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = selftest()
        self.assertEqual(rc, 0)
        self.assertIn("SECMESH-PACKAGE-OK", out.getvalue())

    def test_server_serves_app_and_blocks_traversal(self) -> None:
        httpd = make_server("127.0.0.1", 0)
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            conn.request("GET", "/")
            res = conn.getresponse()
            body = res.read()
            self.assertEqual(res.status, 200)
            self.assertIn(b"Aarkanum", body)

            conn.request("GET", "/crosslab/security_defender.html")
            res = conn.getresponse()
            body = res.read()
            self.assertEqual(res.status, 200)
            self.assertIn(b"FrodoKEM", body)

            conn.request("GET", "/exp-app.js")
            res = conn.getresponse()
            res.read()
            self.assertEqual(res.status, 200)
            self.assertIn("javascript", res.getheader("Content-Type", ""))

            conn.request("GET", "/%2e%2e/pyproject.toml")
            res = conn.getresponse()
            body = res.read()
            self.assertEqual(res.status, 404)
            self.assertNotIn(b"[project]", body)

            conn.request("GET", "/missing-page.html")
            res = conn.getresponse()
            res.read()
            self.assertEqual(res.status, 404)
        finally:
            conn.close()
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)

    def test_module_cli(self) -> None:
        ver = subprocess.run(
            [sys.executable, "-m", "secmesh", "--version"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(ver.returncode, 0)
        self.assertIn(__version__, ver.stdout)

        test = subprocess.run(
            [sys.executable, "-m", "secmesh", "selftest"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(test.returncode, 0)
        self.assertIn("SECMESH-PACKAGE-OK", test.stdout)


if __name__ == "__main__":
    unittest.main()
