"""A local web server for the viewer: the pages of dashboard/ at /, the cubes of a folder at /cubes/.

The cubes can then live anywhere (``--out``, DATACUBE_OUT) while the viewer stays in the repository.
"""
from __future__ import annotations

import http.server
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VIEWER_DIR = ROOT / "dashboard"


def make_server(cubes: Path, port: int = 8000, quiet: bool = False) -> http.server.ThreadingHTTPServer:
    """A server on 127.0.0.1 only (port 0: any free port). Call serve_forever() on it."""
    cubes, pages = Path(cubes).resolve(), VIEWER_DIR.resolve()
    if not (pages / "index.html").exists():
        raise FileNotFoundError(f"no viewer in {pages}")

    class Handler(http.server.SimpleHTTPRequestHandler):
        def translate_path(self, path):
            # one handler per request: choose its folder, then let the standard code clean the path
            p = urllib.parse.urlsplit(path).path
            if p == "/cubes" or p.startswith("/cubes/"):
                self.directory, path = str(cubes), path[len("/cubes"):] or "/"
            else:
                self.directory = str(pages)
            return super().translate_path(path)

        def log_message(self, *args):
            if not quiet:
                super().log_message(*args)

    return http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
