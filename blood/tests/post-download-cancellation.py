"""Exercise cancellation of compiled fetch-track after the extractor returns."""

import argparse
import itertools
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time


URL = "http://127.0.0.1:9/fixture"
QUERY = "Fixture - Tone"
CASES = {
    "inspect": ("acquire", "download", False),
    "remux": ("acquire", "download", False),
    "fingerprint": ("acquire", "download", False),
    "decode": ("acquire", "verify", True),
    "local-decode": ("local", None, False),
    "spectrum": ("local", None, False),
    "url-decode": ("url", None, False),
    "provider": ("acquire", "metadata", True),
    "artwork": ("acquire", "metadata", True),
    "tag": ("acquire", "metadata", True),
}
MASTER = "Fixture - Download.flac"


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def wait_until(predicate, timeout=10):
    deadline = time.monotonic() + timeout
    while not predicate() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert predicate(), "fixture did not reach its synchronization point"


def block(root):
    worker = """
from pathlib import Path
import signal
import sys

root = Path(sys.argv[1])
def finish(signum, frame):
    (root / "child-terminated").touch()
    sys.exit(0)

signal.signal(signal.SIGTERM, finish)
(root / "child-ready").touch()
signal.pause()
"""

    def finish(signum, frame):
        (root / "leader-terminated").touch()

    signal.signal(signal.SIGTERM, finish)
    with subprocess.Popen([sys.executable, "-c", worker, str(root)]) as child:
        (root / "pending").write_text(f"{os.getpid()} {child.pid}")
        (root / "pending").rename(root / "pids")
        wait_until((root / "child-ready").exists)
        (root / "started").touch()
        child.wait(timeout=12)
    sys.exit(1)


def stub(name, args):
    root = Path(os.environ["FIXTURE_ROOT"])
    case = os.environ["FIXTURE_CASE"]
    if args in (["--version"], ["-version"]):
        print("2026.10.01" if name == "yt-dlp" else f"{name} version 8.0")
        return
    action = name
    if name == "yt-dlp":
        if "--flat-playlist" in args:
            print(json.dumps({
                "id": "fixture", "title": QUERY, "uploader": "Fixture",
                "duration": 420, "webpage_url": URL,
            }))
            print(json.dumps({
                "id": "fallback", "title": QUERY + " (Radio Edit)", "uploader": "Fixture",
                "duration": 205, "webpage_url": URL + "-fallback",
            }))
            return
        assert args[-1] == URL, args
        pattern = Path(args[args.index("-o") + 1])
        path = pattern.parent / MASTER
        if case == "remux":
            path = path.with_suffix(".mka")
        shutil.copyfile(root / "tone.flac", path)
        (root / "download-path").write_text(str(path))
        print("__FETCH_PATH__" + json.dumps(str(path)))
        action = "download"
    elif name == "ffprobe":
        action = "inspect" if "-show_streams" in args else "bitrate"
    elif name == "ffmpeg":
        if "-n" in args:
            action = "remux"
        elif "pipe:1" in args and "f32le" in args:
            action = "decode" if case not in ("local-decode", "url-decode") else case
        elif "image2pipe" in args:
            # Tags are written natively; the last child of tagging squares the artwork.
            action = "tag"
        else:
            action = "ffmpeg"
    elif name == "curl":
        if any(arg.startswith("https://amp.shazam.com/") for arg in args):
            action = "fingerprint"
        elif any(arg.startswith("https://itunes.apple.com/search") for arg in args):
            action = "provider"
        elif any(arg.startswith("https://example.invalid/") for arg in args):
            action = "artwork"
        else:
            raise AssertionError("unexpected provider request")
    with (root / "calls").open("a") as log:
        print(action, file=log)
    if action == "decode" and case == "spectrum":
        # A full analysis window of synthetic samples, with the decoder's PID
        # published after the last byte. Signal once the CLI has reaped it.
        sys.stdout.buffer.write(b"\x00\x00\x80\x3e" * (60 * 48_000))
        sys.stdout.buffer.flush()
        (root / "pending").write_text(str(os.getpid()))
        (root / "pending").rename(root / "started")
        return
    if action == case:
        if action == "remux":
            assert args[-1].startswith("file:")
            Path(args[-1][5:]).write_bytes(b"unfinished audio")
        block(root)
    if name == "curl":
        if action == "fingerprint":
            print('{"matches":[]}200', end="")
        elif action == "provider":
            print(json.dumps({"results": [{
                "trackName": "Download", "artistName": "Fixture",
                "collectionName": "Generated Set",
                "artworkUrl100": "https://example.invalid/100x100bb.png",
            }]}))
        else:
            sys.stdout.buffer.write((root / "cover.png").read_bytes())
    elif name in ("ffmpeg", "ffprobe"):
        os.execv(os.environ[f"REAL_{name.upper()}"], [name, *args])


def run_case(cli, case, signum, baseline, visual):
    mode, phase, committed = CASES[case]
    with tempfile.TemporaryDirectory(prefix="fetch-track-audio-") as directory:
        root = Path(directory).resolve()
        tools = root / "bin"
        tools.mkdir()
        for name in ("yt-dlp", "ffmpeg", "ffprobe", "curl"):
            path = tools / name
            path.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} "
                            f"{shlex.quote(str(Path(__file__).resolve()))} --stub {name} \"$@\"\n")
            path.chmod(0o755)
        ffmpeg = shutil.which("ffmpeg")
        ffprobe = shutil.which("ffprobe")
        assert ffmpeg and ffprobe
        env = {"PATH": str(tools), "HOME": str(root), "XDG_DATA_HOME": str(root / "data"),
               "XDG_CACHE_HOME": str(root / "cache"), "FIXTURE_ROOT": str(root),
               "FIXTURE_CASE": case, "REAL_FFMPEG": ffmpeg, "REAL_FFPROBE": ffprobe}
        subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                        "sine=frequency=14000:sample_rate=48000:duration=3", "tone.flac"],
                       cwd=root, env=env, check=True, timeout=10)
        if case == "tag":
            subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                            "color=c=blue:s=64x64", "-frames:v", "1", "cover.png"],
                           cwd=root, env=env, check=True, timeout=10)
        output = root / "tracks"
        output.mkdir()
        prior = output / "Fixture - Tone.flac"
        prior.write_bytes(b"previously committed file")
        args = [] if visual else ["--json"]
        if visual:
            args += ["--verbose"]
        if mode == "local":
            args = ["track", "verify", *args, "tone.flac"]
        elif mode == "url":
            args = ["track", "verify", *args, URL]
        else:
            if not visual:
                args += ["--progress-target", "stdout", "--job-id", "fixture"]
            if case != "decode":
                args += ["--skip-verify"]
            if case not in ("decode", "provider", "artwork", "tag"):
                args += ["--skip-metadata"]
            if case != "fingerprint":
                args += ["--confirm-fingerprint=false"]
            args += ["--no-cache", "--out-dir", "tracks", "--sources", "youtube", "--", QUERY]
        if visual:
            print("$ " + shlex.join(["fetch-track", *args]), flush=True)
        with subprocess.Popen([cli, *args], cwd=root, env=env, start_new_session=True,
                              text=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE) as process:
            pids = []
            try:
                started = root / "started"
                wait_until(lambda: started.exists() or process.poll() is not None)
                assert started.exists(), (case, process.communicate(timeout=1))
                if case == "spectrum":
                    decoder = int(started.read_text())
                    wait_until(lambda: not alive(decoder))
                    assert process.poll() is None
                    assert "bitrate" not in (root / "calls").read_text().splitlines()
                else:
                    pids = [int(pid) for pid in (root / "pids").read_text().split()]
                process.send_signal(signum)
                # The baseline abandons its child processes, which can hold the CLI's pipes.
                if baseline:
                    process.wait(timeout=3)
                    for pid in pids:
                        os.kill(pid, signal.SIGTERM)
                    if pids:
                        wait_until((root / "leader-terminated").exists)
                        wait_until((root / "child-terminated").exists)
                stdout, stderr = process.communicate(timeout=7)
                actual = process.returncode
                if visual:
                    print(stderr, end="")
                    print(stdout, end="")
                    print(f"Exit status: {128 - actual if actual < 0 else actual}")
                expected = -signum if baseline else 130
                assert actual == expected, (case, signal.Signals(signum), actual, stdout, stderr)
                if baseline:
                    pids.clear()
                    return
                if not visual:
                    records = [json.loads(line) for line in stdout.splitlines()]
                    assert records[-1]["status"] == "error" and records[-1]["error"] == "cancelled", records
                    if phase:
                        events = records[:-1]
                        assert [e["sequence"] for e in events] == list(range(1, len(events) + 1)), events
                        assert all(e["job_id"] == "fixture" for e in events), events
                        assert events[-1]["type"] == "error" and events[-1]["phase"] == phase, events
                        assert events[-1]["error"] == "cancelled", events
                        assert not any(e["type"] in ("complete", "tagged") for e in events), events
                        selected = [e["candidate"]["url"] for e in events if e["type"] == "candidate_selected"]
                        assert selected == [URL], events
                    else:
                        assert len(records) == 1, records
                assert prior.read_bytes() == b"previously committed file"
                assert {p.name for p in output.iterdir()} == ({prior.name, MASTER} if committed else {prior.name})
                if committed:
                    assert (output / MASTER).read_bytes() == (root / "tone.flac").read_bytes()
                if mode == "url":
                    stage = Path((root / "download-path").read_text()).parent.parent
                    assert stage.parent == root and not stage.exists(), stage
                calls = (root / "calls").read_text().splitlines()
                terminal_action = "decode" if case == "spectrum" else case
                assert calls[-1] == terminal_action and calls.count(terminal_action) == 1, calls
                assert calls.count("download") == (0 if mode == "local" else 1), calls
                assert not any(alive(pid) for pid in pids), (case, "owned subprocess survived cancellation", pids)
                pids.clear()
                # The CLI itself supplies the graceful shutdown for these tools.
                if case in ("remux", "decode", "local-decode", "url-decode"):
                    assert (root / "leader-terminated").exists()
                    assert (root / "child-terminated").exists()
            finally:
                if process.poll() is None:
                    process.kill()
                    if (root / "pids").exists():
                        pids = [int(pid) for pid in (root / "pids").read_text().split()]
                for pid in pids:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                process.wait(timeout=4)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("cli", type=lambda path: str(Path(path).resolve()))
    parser.add_argument("--case", choices=CASES)
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument("--visual", action="store_true")
    args = parser.parse_args()
    cases = [args.case] if args.case else CASES
    signals = [signal.SIGINT] if args.visual else [signal.SIGINT, signal.SIGTERM]
    for case, signum in itertools.product(cases, signals):
        started = time.monotonic()
        run_case(args.cli, case, signum, args.baseline, args.visual)
        if not args.visual:
            print(f"{case} {signum.name}: {'baseline signal exit' if args.baseline else 'exit 130'} "
                  f"({time.monotonic() - started:.2f}s)", flush=True)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--stub":
        stub(sys.argv[2], sys.argv[3:])
    else:
        main()
