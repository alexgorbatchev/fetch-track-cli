"""Exercise the compiled CLI with local version, release, and package-manager stubs."""

import fcntl
import json
import os
from pathlib import Path
import shlex
import signal
import subprocess
import sys
import tempfile
import time


RELEASES = "https://github.com/yt-dlp/yt-dlp/releases"
TAG = "2026.10.01"


def stub(name, args):
    root = Path(os.environ["FIXTURE_ROOT"])
    case = os.environ["FIXTURE_CASE"]
    action = name
    if name == "curl":
        url = args[args.index("--url") + 1]
        assert url.startswith(RELEASES + "/"), url
        action = "latest" if url == RELEASES + "/latest" else Path(url).name
    with (root / "calls").open("a") as log:
        print(action, file=log)
    if action == "latest" and case != "latest":
        print(f"{RELEASES}/tag/{TAG}", end="")
    elif action == "SHA2-256SUMS":
        sums = Path(args[args.index("--output") + 1])
        sums.write_text("".join(f"{'0' * 64}  {asset}\n" for asset in
                                ("yt-dlp_macos.zip", "yt-dlp_linux.zip", "yt-dlp_linux_aarch64.zip")))
        print("200", end="")
    elif (case == "artifact" and action.endswith(".zip")) or case == action or name in ("brew", "apt-get"):
        with (root / "lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            pid_file = root / "pid"
            pid_file.write_text(str(os.getpid()))
            pid_file.rename(root / "started")
            if name in ("brew", "apt-get"):
                for _ in range(500):
                    if (root / "finish").exists():
                        (root / "finished").touch()
                        return
                    time.sleep(0.02)
                raise AssertionError("package-manager fixture never received completion marker")
            time.sleep(10)
    elif name in ("yt-dlp", "managed-yt-dlp"):
        assert args == ["--version"], args
        print(TAG)
    elif name in ("ffmpeg", "ffprobe"):
        assert args == ["-version"], args
        print(f"{name} version 8.0")
    else:
        raise AssertionError((name, args))


def run_case(cli, case, args, expected, signum, admitted=False, baseline=False, visual=False):
    with tempfile.TemporaryDirectory(prefix="fetch-track-deps-") as directory:
        root = Path(directory)
        tools = root / "bin"
        managed = root / "data" / "fetch-track" / "bin"
        tools.mkdir()
        managed.mkdir(parents=True)
        manager = "brew" if sys.platform == "darwin" else "apt-get"

        def executable(path, name):
            path.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} "
                            f"{shlex.quote(str(Path(__file__).resolve()))} --stub {name} \"$@\"\n")
            path.chmod(0o755)

        for name in ("yt-dlp", "ffmpeg", "ffprobe", "curl", manager):
            executable(tools / name, name)
        executable(managed / "yt-dlp", "managed-yt-dlp")
        env = {"PATH": str(tools), "HOME": str(root), "XDG_DATA_HOME": str(root / "data"),
               "FIXTURE_ROOT": directory, "FIXTURE_CASE": case, "AGENT": "0" if visual else "1"}
        if visual:
            print("$ fetch-track dependencies check", flush=True)
        with subprocess.Popen([cli, *args], cwd=root, env=env, start_new_session=True, text=True,
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as cli_process:
            started = root / "started"
            fixture_pid = None
            try:
                deadline = time.monotonic() + 4
                while not started.exists() and cli_process.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.01)
                assert started.exists(), (case, cli_process.poll())
                fixture_pid = int(started.read_text())
                cli_process.send_signal(signum)
                if admitted:
                    # The manager must hold its transaction until explicitly allowed to finish.
                    time.sleep(0.15)
                    assert cli_process.poll() is None
                    assert not (root / "finished").exists()
                    (root / "finish").touch()
                stdout, stderr = cli_process.communicate(timeout=3)
                if visual:
                    print(stdout, end="")
                    print(stderr, end="")
                    print(f"Exit status: {128 + signum if cli_process.returncode == -signum else cli_process.returncode}")
                if baseline:
                    assert cli_process.returncode == -signum, (case, cli_process.returncode, stdout, stderr)
                else:
                    assert cli_process.returncode == 130, (case, cli_process.returncode, stdout, stderr)
                    if not visual:
                        records = [json.loads(line) for line in stdout.splitlines()]
                        assert all(record.get("error") == "cancelled" or record.get("type") == "phase_start"
                                   for record in records), records
                        assert records[-1]["error"] == "cancelled", records
                        if "--progress-target" in args:
                            assert [record.get("type") for record in records[:-1]] == ["phase_start", "error"], records
                            assert all(record.get("phase") == "dependencies" for record in records[:-1]), records
                    with (root / "lock").open() as lock:
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    assert (root / "finished").exists() == admitted
                    assert not list((managed / ".yt-dlp-releases").glob("*"))
                calls = (root / "calls").read_text().splitlines()
                if admitted:
                    expected = [manager]
                if case == "artifact":
                    assert calls[:-1] == expected and calls[-1].endswith(".zip"), calls
                else:
                    assert calls == expected, (case, calls)
            finally:
                if cli_process.poll() is None:
                    cli_process.kill()
                if fixture_pid is not None:
                    with (root / "lock").open() as lock:
                        try:
                            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        except BlockingIOError:
                            try:
                                os.kill(fixture_pid, signal.SIGKILL)
                            except ProcessLookupError:
                                pass
                cli_process.wait(timeout=3)


def main():
    cli = str(Path(sys.argv[1]).resolve())
    legacy = os.environ.get("FETCH_TRACK_LEGACY_BLOOD_CLI")
    if len(sys.argv) == 3:
        run_case(cli, "yt-dlp", ["dependencies", "check"], ["yt-dlp"], signal.SIGINT,
                 baseline=sys.argv[2] == "--visual-baseline", visual=True)
        return
    if legacy:
        run_case(str(Path(legacy).resolve()), "yt-dlp", ["dependencies", "check", "--json"],
                 ["yt-dlp"], signal.SIGTERM, baseline=True)
    run_case(cli, "yt-dlp", ["dependencies", "check", "--json"], ["yt-dlp"], signal.SIGINT)
    run_case(cli, "yt-dlp", ["--auto-install", "--json", "--progress-target", "stdout", "--", "Ada - Café"],
             ["yt-dlp"], signal.SIGTERM)
    run_case(cli, "yt-dlp", ["track", "verify", "--auto-install", "--json", "generated.flac"],
             ["yt-dlp"], signal.SIGTERM)
    run_case(cli, "latest", ["dependencies", "update", "--json"], ["latest"], signal.SIGTERM)
    run_case(cli, "artifact", ["dependencies", "install", "--json", "yt-dlp", "ffmpeg"],
             ["latest", "SHA2-256SUMS"], signal.SIGTERM)
    run_case(cli, "manager", ["dependencies", "install", "--json", "ffmpeg", "ffprobe"],
             [], signal.SIGTERM, admitted=True)
    print("Dependency cancellation fixtures passed (6 compiled CLI cases).")


if __name__ == "__main__":
    if sys.argv[1] == "--stub":
        stub(sys.argv[2], sys.argv[3:])
    else:
        main()
