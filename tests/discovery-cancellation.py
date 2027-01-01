"""Exercise pre-download cancellation with local extractor and terminal fixtures."""

import contextlib
import json
import os
from pathlib import Path
import pty
import selectors
import shlex
import signal
import subprocess
import sys
import tempfile
import time
import tty


URL = "http://127.0.0.1:9/signal"
QUERY = "Ada - Signal"
CANDIDATE = {"id": "signal", "title": QUERY, "duration": 420, "webpage_url": URL}


def block(root, name):
    # Keep a real descendant and both capture streams alive until SIGTERM.
    def finish(signum, _frame):
        (root / f"{name}{'-child' if child == 0 else ''}.term").touch()
        if child:
            os.waitpid(child, 0)
        os._exit(0)

    signal.signal(signal.SIGTERM, finish)
    child = 0
    child = os.fork()
    if child == 0:
        (root / f"{name}-child.pid").write_text(str(os.getpid()))
    else:
        print(json.dumps(CANDIDATE), flush=True)
        print("fixture waiting", file=sys.stderr, flush=True)
        pid_file = root / f"{name}.pid"
        pid_file.write_text(str(os.getpid()))
    time.sleep(20)
    os._exit(1)


def stub(args):
    name, *args = args
    if name in ("ffmpeg", "ffprobe") and args == ["-version"]:
        print(f"{name} version 8.0")
        return
    assert name == "yt-dlp", (name, args)
    if args == ["--version"]:
        print("2026.10.01")
        return
    root = Path(os.environ["FIXTURE_ROOT"])
    target = args[-1]
    with (root / "calls").open("a") as calls:
        print(target, file=calls)
    if "--dump-single-json" in args and target == URL:
        block(root, "probe")
    if "--progress-template" in args:
        assert target == URL, args
        print("fixture download failed", file=sys.stderr)
        sys.exit(1)
    assert "--flat-playlist" in args, args
    source, phrase = target.split(":", 1)
    if os.environ["FIXTURE_CASE"] == "search" and source != "ytsearch8" and phrase.endswith(" extended"):
        block(root, source)
    print(json.dumps(CANDIDATE))


def wait_for(predicate, cli):
    deadline = time.monotonic() + 5
    while not predicate() and cli.poll() is None and time.monotonic() < deadline:
        time.sleep(0.01)
    assert predicate(), ("fixture did not reach cancellation boundary", cli.poll())


def fixture_pids(root):
    return [int(path.read_text()) for path in root.glob("*.pid") if path.stat().st_size]


def run_case(binary, case, signum, visual=False, choose_default=False):
    with tempfile.TemporaryDirectory(prefix="fetch-track-discovery-") as directory, contextlib.ExitStack() as stack:
        root = Path(directory)
        tools = root / "bin"
        tools.mkdir()
        for tool in ("yt-dlp", "ffmpeg", "ffprobe"):
            path = tools / tool
            path.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} "
                            f"{shlex.quote(str(Path(__file__).resolve()))} --stub {tool} \"$@\"\n")
            path.chmod(0o755)
        env = {"HOME": directory, "PATH": str(tools), "XDG_CACHE_HOME": str(root / "cache"),
               "XDG_DATA_HOME": str(root / "data"), "FIXTURE_ROOT": directory, "FIXTURE_CASE": case,
               "AGENT": "0" if visual or case == "prompt" else "1"}
        flags = ["--js-runtime", "none", "--out-dir", "out"]
        if case == "prompt":
            flags += ["--interactive", "--sources", "youtube"]
            master, stdin = pty.openpty()
            stack.callback(os.close, master)
            stack.callback(os.close, stdin)
            tty.setraw(stdin)  # keep what the menu draws byte-for-byte
        else:
            stdin = subprocess.DEVNULL
            flags += ["--sources", "youtube,soundcloud,bandcamp"]
            if not visual:
                flags += ["--json", "--progress-target", "stdout"]
        target = URL if case == "probe" else QUERY
        if visual:
            interactive = "--interactive " if case == "prompt" else ""
            print(f"$ fetch-track {interactive}-- '{target}'", flush=True)
        cli = stack.enter_context(subprocess.Popen(
            [binary, *flags, "--", target], cwd=root, env=env, start_new_session=True,
            stdin=stdin, stdout=subprocess.PIPE, stderr=stdin if case == "prompt" else subprocess.PIPE))
        blocked = {"probe"} if case == "probe" else {"bcsearch8", "scsearch8"} if case == "search" else set()
        prompt = b""
        # The released tool's cache location, so both builds share records.
        cache = (root / "Library" / "Caches" if sys.platform == "darwin" else root / "cache") / "fetch-track"

        def cache_files():
            return {path.relative_to(cache): path.read_bytes() for path in cache.rglob("*") if path.is_file()}

        def ready():
            return all((root / f"{name}{suffix}.pid").is_file()
                       and (root / f"{name}{suffix}.pid").stat().st_size
                       for name in blocked for suffix in ("", "-child")) and (case != "search" or len(cache_files()) == 1)

        try:
            if case == "prompt":
                sel = stack.enter_context(selectors.DefaultSelector())
                sel.register(master, selectors.EVENT_READ)
                deadline = time.monotonic() + 5
                while b"Select track:" not in prompt and time.monotonic() < deadline:
                    if not sel.select(max(0, deadline - time.monotonic())):
                        break
                    prompt += os.read(master, 4096)
                assert b"Select track:" in prompt, prompt
            else:
                wait_for(ready, cli)
            before = cache_files()
            calls_before = (root / "calls").read_bytes()
            assert len(before) == (0 if case == "probe" else 1), before
            if choose_default:
                os.write(master, b"\r")
            else:
                cli.send_signal(signum)
            out, err = cli.communicate(timeout=3)
            if case == "prompt":
                while sel.select(0.2):
                    prompt += os.read(master, 4096)
                err = prompt
            if visual:
                print(out.decode(), end="")
                print(err.decode(), end="")
                print(f"Exit status: {128 - cli.returncode if cli.returncode < 0 else cli.returncode}")
                return
            if choose_default:
                assert cli.returncode == 1 and b"fixture download failed" in err, (out, err)
                assert (root / "calls").read_bytes() == calls_before + f"{URL}\n".encode() * 4  # one try per client
                assert not list((root / "out").iterdir())
                return
            assert cli.returncode == 130, (case, cli.returncode, out, err)
            if case == "prompt":
                assert b"cancelled" in err and not out, (out, err)
            else:
                records = [json.loads(line) for line in out.splitlines()]
                assert [(record["type"], record["phase"]) for record in records[:-1]] == [
                    ("phase_start", "search"), ("error", "search"),
                ], records
                assert records[-2]["error"] == records[-1]["error"] == "cancelled", records
            assert (root / "calls").read_bytes() == calls_before, case
            assert not (root / "out").exists(), case
            assert cache_files() == before, case
            for name in blocked:
                for suffix in ("", "-child"):
                    assert (root / f"{name}{suffix}.term").exists(), (name, suffix)
                    pid = int((root / f"{name}{suffix}.pid").read_text())
                    try:
                        os.kill(pid, 0)
                    except ProcessLookupError:
                        continue
                    raise AssertionError(f"{name}{suffix} still running: {pid}")
        finally:
            # Also clean up when running against a broken or older binary.
            if cli.poll() is None:
                cli.terminate()
                try:
                    cli.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    cli.kill()
                    cli.wait(timeout=3)
            for sig in (signal.SIGTERM, signal.SIGKILL):
                remaining = []
                for pid in fixture_pids(root):
                    try:
                        os.kill(pid, sig)
                        remaining.append(pid)
                    except ProcessLookupError:
                        pass
                if remaining and sig == signal.SIGTERM:
                    time.sleep(0.2)


if __name__ == "__main__":
    if sys.argv[1] == "--stub":
        stub(sys.argv[2:])
    else:
        binary = str(Path(sys.argv[1]).resolve())
        if len(sys.argv) > 2:
            case = sys.argv[2]
            signum = signal.SIGTERM if case == "probe" else signal.SIGINT
            run_case(binary, case, signum, visual="--visual" in sys.argv)
        else:
            run_case(binary, "search", signal.SIGINT)
            run_case(binary, "probe", signal.SIGTERM)
            run_case(binary, "prompt", signal.SIGINT)
            run_case(binary, "prompt", signal.SIGINT, choose_default=True)
            print("Discovery cancellation fixtures passed (3 cancellations and 1 prompt default).")
