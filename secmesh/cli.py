"""Command line: serve the bundled SecMesh web app or check the bundle.

    secmesh serve [--host 127.0.0.1] [--port 8080] [--open]
    secmesh selftest
    python -m secmesh --version

Stdlib only. The Node service manager, taskbar icon and sealed fabric peers
are not part of the Python package; use ``node app/serve.js`` from the repo for
those.
"""

from __future__ import annotations

import argparse
import functools
import http.server
import sys
import webbrowser
from pathlib import Path

from . import __version__

REQUIRED = (
    "index.html",
    "experiments.html",
    "readme.html",
    "crosslab/security_defender.html",
    "crosslab/physics_simulator.html",
    "crosslab/secsim-core.mjs",
    "exp-app.js",
    "exp-core.mjs",
    "elements.data.js",
    "lib/three.module.js",
    "lib/addons/Addons.js",
)

BUNDLE_MARKERS = (
    ("index.html", ("Aarkanum",)),
    ("crosslab/security_defender.html", ("X448", "FrodoKEM")),
)


def app_dir() -> Path:
    """Return the bundled web app directory.

    In a wheel or sdist install it is ``secmesh/app``. In a source checkout it
    is the repository's top-level ``app/`` directory, next to ``secmesh/``.
    """
    here = Path(__file__).resolve().parent
    for candidate in (here / "app", here.parent / "app"):
        if candidate.is_dir():
            return candidate
    raise FileNotFoundError("SecMesh web bundle is missing (no app/ directory found)")


def selftest() -> int:
    """Check that the bundled web app is present and recognises the v2 suite."""
    try:
        root = app_dir()
    except OSError as exc:
        print(f"SECMESH-PACKAGE-FAIL: {exc}", file=sys.stderr)
        return 1

    problems: list[str] = []
    for rel in REQUIRED:
        path = root / rel
        if not path.is_file():
            problems.append(f"missing file: {rel}")
        elif path.stat().st_size == 0:
            problems.append(f"empty file: {rel}")

    for rel, markers in BUNDLE_MARKERS:
        path = root / rel
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        for marker in markers:
            if marker not in text:
                problems.append(f"{rel} does not contain {marker!r}")

    if problems:
        for problem in problems:
            print(f"SECMESH-PACKAGE-FAIL: {problem}", file=sys.stderr)
        return 1

    files = sum(1 for path in root.rglob("*") if path.is_file())
    print(
        f"SECMESH-PACKAGE-OK: bundle files={files} · checks={len(REQUIRED)} "
        f"· version={__version__} · app={root}"
    )
    return 0


class _BundleHandler(http.server.SimpleHTTPRequestHandler):
    # ES modules must be served as JavaScript, or browsers refuse to load them.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".json": "application/json",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
    }

    def log_message(self, format: str, *args: object) -> None:
        if getattr(self.server, "verbose", False):
            super().log_message(format, *args)


def make_server(
    host: str = "127.0.0.1", port: int = 8080, verbose: bool = False
) -> http.server.ThreadingHTTPServer:
    """Create a threaded HTTP server for the bundled app on ``host:port``."""
    root = app_dir()
    handler = functools.partial(_BundleHandler, directory=str(root))
    httpd = http.server.ThreadingHTTPServer((host, port), handler)
    httpd.daemon_threads = True
    httpd.verbose = verbose  # type: ignore[attr-defined]
    httpd.secmesh_root = str(root)  # type: ignore[attr-defined]
    return httpd


def serve(
    host: str = "127.0.0.1",
    port: int = 8080,
    open_browser: bool = False,
    verbose: bool = False,
) -> int:
    """Serve the bundled web app until interrupted."""
    httpd = make_server(host=host, port=port, verbose=verbose)
    real_port = httpd.server_address[1]
    display_host = "127.0.0.1" if host in ("", "0.0.0.0", "::") else host
    url = f"http://{display_host}:{real_port}/"
    print(f"SecMesh {__version__} serving {getattr(httpd, 'secmesh_root', app_dir())}")
    print(f"  {url}  (Ctrl+C to stop)")
    if open_browser:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        httpd.server_close()
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="secmesh", description="SecMesh offline security UI and defense console"
    )
    p.add_argument("--version", action="version", version=f"secmesh {__version__}")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("serve", help="serve the bundled web app")
    s.add_argument("--host", default="127.0.0.1", help="bind address (default 127.0.0.1)")
    s.add_argument(
        "--port", type=int, default=8080, help="port (default 8080; 0 picks a free port)"
    )
    s.add_argument("--open", action="store_true", help="open the app in the default browser")
    s.add_argument("--verbose", action="store_true", help="log HTTP requests")
    s.set_defaults(func=_cmd_serve)

    t = sub.add_parser("selftest", help="check that the bundled web app is complete")
    t.set_defaults(func=_cmd_selftest)

    return p


def _cmd_serve(args: argparse.Namespace) -> int:
    return serve(
        host=args.host, port=args.port, open_browser=args.open, verbose=args.verbose
    )


def _cmd_selftest(args: argparse.Namespace) -> int:
    return selftest()


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return int(args.func(args) or 0)
    except OSError as exc:
        print(f"secmesh: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
