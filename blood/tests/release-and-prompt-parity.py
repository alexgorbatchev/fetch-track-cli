#!/usr/bin/env python3
"""Self-update and terminal prompts, for the Blood build and, when named, the released one.

Updates run against a loopback release stub and replace only throwaway copies of
a binary. Every tool the prompts reach is a fixture.
"""
import contextlib
import http.server
import io
import json
import os
from pathlib import Path
import re
import select
import shlex
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time

NEW_VERSION = "99.0.0"
REPLACEMENT = b"#!/bin/sh\necho replaced\n"
ANSI = re.compile(rb"\x1b\[[0-9;?]*[A-Za-z]")


class Releases(http.server.BaseHTTPRequestHandler):
    tag = f"v{NEW_VERSION}"
    missing = ""
    requests: list

    def respond(self, body):
        self.requests.append(self.path)
        if self.path.endswith("/releases/latest") and self.missing != "latest":
            self.send_response(302)
            self.send_header("Location", self.path.replace("/releases/latest", f"/releases/tag/{self.tag}"))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        data = b""
        status = 404
        if "/releases/download/" in self.path and self.missing != "asset":
            archive = io.BytesIO()
            with tarfile.open(fileobj=archive, mode="w:gz") as tar:
                info = tarfile.TarInfo("fetch-track" if self.missing != "binary" else "other")
                info.size, info.mode = len(REPLACEMENT), 0o755
                tar.addfile(info, io.BytesIO(REPLACEMENT))
            data, status = archive.getvalue(), 200
        elif "/releases/tag/" in self.path:
            status = 200
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if body:
            self.wfile.write(data)

    def do_GET(self):
        self.respond(True)

    def do_HEAD(self):
        self.respond(False)

    def log_message(self, *_):
        pass


def upgrade(binary, root, base, flags, variables=None):
    home = Path(tempfile.mkdtemp(dir=root))
    installed = home / "fetch-track"
    shutil.copy2(binary, installed)
    env = {"PATH": os.environ["PATH"], "HOME": str(home), "AGENT": "0",
           "FETCH_TRACK_RUST_RELEASE_BASE_URL": base, "FETCH_TRACK_RUST_RELEASE_OWNER": "owner",
           "FETCH_TRACK_RUST_RELEASE_REPO": "repo", **(variables or {})}
    env = {key: value for key, value in env.items() if value is not None}
    result = subprocess.run([installed, *flags], env=env, capture_output=True, text=True, timeout=60)
    after = installed.read_bytes()
    state = "replaced" if after == REPLACEMENT else "kept" if after == Path(binary).read_bytes() else "damaged"
    return result.returncode, result.stdout, result.stderr, state


def check_updates(root, binaries):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Releases)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    version = subprocess.run([binaries[0], "--version"], capture_output=True, text=True, check=True).stdout.strip()
    cases = [("newer", f"v{NEW_VERSION}", "", base, None, "replaced"),
             ("current", f"v{version}", "", base, None, "kept"),
             ("no release", f"v{NEW_VERSION}", "latest", base, None, "kept"),
             ("no asset", f"v{NEW_VERSION}", "asset", base, None, "kept"),
             ("no binary", f"v{NEW_VERSION}", "binary", base, None, "kept"),
             ("remote http", f"v{NEW_VERSION}", "", "http://example.invalid", None, "kept"),
             ("partial source", f"v{NEW_VERSION}", "", base, {"FETCH_TRACK_RUST_RELEASE_REPO": None}, "kept")]
    try:
        for name, tag, missing, source, variables, expected in cases:
            for flags in (["self", "update"], ["upgrade", "--json"]):
                seen = []
                for binary in binaries:
                    Releases.tag, Releases.missing, Releases.requests = tag, missing, []
                    code, out, err, state = upgrade(binary, root, source, flags, variables)
                    assert state == expected, (name, binary, code, out, err)
                    seen.append((code, out, err, Releases.requests))
                assert seen[0] == seen[-1], (name, flags, seen)
                assert (seen[0][0] == 0) == (name in ("newer", "current")), (name, seen[0])
    finally:
        server.shutdown()
        server.server_close()
    return len(cases) * 2


def terminal(command, env, cwd, keys, marker):
    """Run on its own terminal, type `keys` once `marker` shows, and return the text."""
    master, slave = os.openpty()
    with subprocess.Popen(command, env=env, cwd=cwd, stdin=slave, stdout=slave, stderr=slave,
                          start_new_session=True, preexec_fn=lambda: os.login_tty(os.dup(0))) as child:
        os.close(slave)
        seen, sent, deadline = b"", False, time.monotonic() + 20
        try:
            while time.monotonic() < deadline:
                if select.select([master], [], [], 0.05)[0]:
                    try:
                        chunk = os.read(master, 4096)
                    except OSError:
                        break
                    if not chunk:
                        break
                    seen += chunk
                elif child.poll() is not None:
                    break
                if not sent and marker in ANSI.sub(b"", seen):
                    time.sleep(0.2)
                    for key in keys:
                        os.write(master, key)
                        time.sleep(0.15)
                    sent = True
            child.wait(timeout=5)
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
            os.close(master)
    assert sent, (command, seen)
    return child.returncode, ANSI.sub(b"", seen).decode().replace("\r", "")


def fixture(root, name, body):
    path = root / name
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(0o755)


def check_prompts(root, binaries):
    missing = root / "missing"
    missing.mkdir()
    for tool in ("yt-dlp", "brew", "apt-get", "curl"):
        fixture(missing, tool, "exit 1\n")
    complete = root / "complete"
    complete.mkdir()
    rows = [{"id": name, "title": f"Ada - Signal{suffix}", "uploader": "Ada", "duration": length,
             "webpage_url": f"http://127.0.0.1:9/{name}"}
            for name, suffix, length in (("first", "", 420), ("second", " (Radio Edit)", 200))]
    listing = " ".join(shlex.quote(json.dumps(row)) for row in rows)
    fixture(complete, "yt-dlp", f"""case " $* " in
*" --version "*) echo 2026.10.01 ;;
*" --flat-playlist "*) printf '%s\\n' {listing} ;;
*) for last do :; done; echo "fixture refused $last" >&2; exit 1 ;;
esac
""")
    for tool in ("ffmpeg", "ffprobe"):
        fixture(complete, tool, f'echo "{tool} version 8.0"\n')

    def run(binary, tools, args, keys, marker):
        home = Path(tempfile.mkdtemp(dir=root))
        env = {"PATH": str(tools), "HOME": str(home), "XDG_DATA_HOME": str(home / "data"),
               "XDG_CACHE_HOME": str(home / "cache"), "AGENT": "0", "TERM": "xterm"}
        return terminal([binary, "--js-runtime", "none", "--no-cache", *args], env, home, keys, marker)

    for binary in binaries:
        for keys, answer in (([b"n"], "no"), ([b"\x1b"], None)):
            code, text = run(binary, missing, ["--", "Ada - Signal"], keys if answer else [b"n"],
                             b"Install missing or outdated audio tools?")
            assert code == 1 and "required dependencies:" in text and "[Y/n]" in text, (binary, code, text)
        search = ["--interactive", "--skip-metadata", "--skip-verify", "--skip-fingerprint",
                  "--sources", "youtube", "--", "Ada - Signal"]
        code, text = run(binary, complete, search, [b"\x1b[B", b"\r"], b"Select track:")
        assert code == 1 and "fixture refused http://127.0.0.1:9/second" in text, (binary, code, text)
        code, text = run(binary, complete, search, [b"\x1b[B", b"\x1b[A", b"\r"], b"Select track:")
        assert "fixture refused http://127.0.0.1:9/first" in text, (binary, code, text)
        code, text = run(binary, complete, search, [b"\x1b"], b"Select track:")
        assert code != 0 and "fixture refused" not in text, (binary, code, text)
    return len(binaries) * 5


def check_install_failures(root, binaries):
    """Failed installs and missing tools are worded as the released binary words them."""
    tools = root / "failing"
    tools.mkdir()
    for manager in ("brew", "apt-get"):
        fixture(tools, manager, 'echo "Error: no formula" >&2\nexit 1\n')
    fixture(tools, "curl", 'echo "curl: (7) Failed to connect" >&2\nexit 7\n')
    cases = [["dependencies", "check"], ["dependencies", "check", "--json"],
             ["dependencies", "install", "ffmpeg"], ["dependencies", "install"],
             ["dependencies", "update", "ffprobe", "--json"], ["dependencies", "install", "yt-dlp"],
             ["--auto-install", "--", "Ada - Signal"]]
    for args in cases:
        seen = []
        for binary in binaries:
            home = Path(tempfile.mkdtemp(dir=root))
            env = {"PATH": str(tools), "HOME": str(home), "XDG_DATA_HOME": str(home / "data"),
                   "AGENT": "0", "HTTPS_PROXY": "http://127.0.0.1:9"}
            result = subprocess.run([binary, *args], env=env, cwd=home, stdin=subprocess.DEVNULL,
                                    capture_output=True, text=True, timeout=60)
            seen.append((result.returncode, result.stdout, result.stderr))
        assert seen[0] == seen[-1], (args, seen)
        assert seen[0][0] == 1 and seen[0][2].startswith("ERR: "), (args, seen[0])
    return len(cases)


def main():
    binaries = [str(Path(arg).resolve()) for arg in sys.argv[1:]]
    with tempfile.TemporaryDirectory(prefix="fetch-track-release-") as directory:
        root = Path(directory).resolve()
        runs = (check_updates(root, binaries) + check_prompts(root, binaries)
                + check_install_failures(root, binaries))
    print(f"Self-update and prompt fixtures passed ({runs} cases, {len(binaries)} binaries).")


if __name__ == "__main__":
    main()
