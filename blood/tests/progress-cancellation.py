"""Exercise progress connection and backpressure in the compiled CLI."""

import argparse
from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time


URL = "http://127.0.0.1:9/fixture"
MASTER = "Fixture - Tone.flac"
SIGNALS = (signal.SIGINT, signal.SIGTERM)


def wait_for(process, path):
    deadline = time.monotonic() + 5
    while not path.exists() and process.poll() is None and time.monotonic() < deadline:
        time.sleep(0.005)
    assert path.exists(), (path.name, process.returncode)


def stop(process):
    if process.poll() is None:
        process.kill()
        process.wait(timeout=3)


def expect_result(process, expected, message):
    stdout, stderr = process.communicate(timeout=3)
    assert process.returncode == expected, (process.returncode, stdout, stderr)
    assert json.loads(stdout)["error"] == message, stdout
    assert stderr == f"ERR: {message}\n", stderr


def opening(cli, signum):
    # A full loopback TCP accept queue leaves the next TCP handshake pending.
    with ExitStack() as resources:
        listener = resources.enter_context(socket.socket())
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        for _ in range(16):
            client = resources.enter_context(socket.socket())
            client.settimeout(0.15)
            try:
                client.connect(listener.getsockname())
            except socket.timeout:
                break
        else:
            raise AssertionError("could not fill the loopback listener backlog")
        root = resources.enter_context(tempfile.TemporaryDirectory(prefix="fetch-track-progress-"))
        target = f"tcp://127.0.0.1:{listener.getsockname()[1]}"
        with subprocess.Popen([cli, "--json", "--progress-target", target, "--", URL],
                              cwd=root, env={"HOME": root, "PATH": root}, start_new_session=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as process:
            try:
                time.sleep(0.50)
                assert process.poll() is None, process.communicate(timeout=1)
                process.send_signal(signum)
                expect_result(process, 130, "cancelled")
                assert not list(Path(root).iterdir())
            finally:
                stop(process)


def stub(root, tool, args):
    case = (root / "case").read_text()
    if args in (["-version"], ["--version"]):
        if case == "error-delivery" and tool == "yt-dlp":
            (root / "ready").touch()
            await_release(root)
            print("2020.01.01")
        else:
            print("2026.10.01" if tool == "yt-dlp" else f"{tool} version 8.0")
        return
    assert tool == "yt-dlp" and args[-1] == URL, (tool, args)
    if "--dump-single-json" in args:
        print(json.dumps({"id": "fixture", "title": "Fixture - Tone", "webpage_url": URL, "duration": 1}))
        return
    stage = Path(args[args.index("-o") + 1]).parent
    path = stage / MASTER
    shutil.copyfile(root / "tone.flac", path)
    (root / "extractor").write_text(str(os.getpid()))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    (root / "ready").touch()
    await_release(root)
    if case in ("transfer", "timeout", "stdout", "stderr"):
        print('__FETCH_PROGRESS__{"status":"downloading","downloaded_bytes":5,"total_bytes":10}', flush=True)
        signal.pause()
    else:
        print("__FETCH_PATH__" + json.dumps(str(path)))


def await_release(root):
    deadline = time.monotonic() + 5
    while not (root / "release").exists() and time.monotonic() < deadline:
        time.sleep(0.005)
    assert (root / "release").exists()


def fill_pipe(writer):
    flags = fcntl.fcntl(writer, fcntl.F_GETFL)
    assert flags & os.O_NONBLOCK, "reporter did not open the progress descriptor"
    for filler in (b"x" * 4096, b"x"):
        while True:
            try:
                os.write(writer, filler)
            except BlockingIOError:
                break


def stalled(cli, ffmpeg, ffprobe, case, signum):
    with tempfile.TemporaryDirectory(prefix="fetch-track-progress-") as directory:
        root = Path(directory).resolve()
        (root / "case").write_text(case)
        tools = root / "bin"
        tools.mkdir()
        extractor = tools / "yt-dlp"
        extractor.write_text(
            f"#!/bin/sh\nexec {shlex.quote(sys.executable)} {shlex.quote(str(Path(__file__).resolve()))}"
            ' --stub yt-dlp "$@"\n'
        )
        extractor.chmod(0o755)
        for name, real in (("ffmpeg", ffmpeg), ("ffprobe", ffprobe)):
            (tools / name).symlink_to(real)
        env = {"HOME": str(root), "PATH": str(tools), "XDG_CACHE_HOME": str(root / "cache"),
               "XDG_DATA_HOME": str(root / "data")}
        if case != "error-delivery":
            subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi",
                            "-i", "sine=frequency=1000:sample_rate=48000:duration=1", "tone.flac"],
                           cwd=root, env=env, check=True, timeout=5)
        output = root / "tracks"
        output.mkdir()
        previous = output / "existing.flac"
        previous.write_bytes(b"previously committed bytes")
        reader, writer = os.pipe()
        original_nonblock = fcntl.fcntl(writer, fcntl.F_GETFL) & os.O_NONBLOCK
        extractor_reaped = False
        shared_stdout = case == "stdout"
        shared_stderr = case == "stderr"
        target = case if shared_stdout or shared_stderr else f"fd://{writer}"
        args = ["--json", "--progress-target", target, "--job-id", "fixture", "--skip-verify",
                "--skip-metadata", "--no-cache", "--out-dir", str(output), "--", URL]
        try:
            with subprocess.Popen([cli, *args], cwd=root, env=env, start_new_session=True,
                                  pass_fds=() if shared_stdout or shared_stderr else (writer,),
                                  stdout=writer if shared_stdout else subprocess.PIPE,
                                  stderr=writer if shared_stderr else subprocess.PIPE, text=True) as process:
                try:
                    wait_for(process, root / "ready")
                    fill_pipe(writer)
                    (root / "release").touch()
                    if case == "completion":
                        wait_for(process, output / MASTER)
                    # Every required tool is version-checked before the failure is reported.
                    time.sleep(0.6 if case == "error-delivery" else 0.12)
                    assert process.poll() is None
                    sent = time.monotonic()
                    if signum is not None:
                        process.send_signal(signum)
                    if shared_stdout:
                        stdout, stderr = process.communicate(timeout=3)
                        assert stdout is None and stderr == "ERR: cancelled\n", stderr
                        assert process.returncode == 130, process.returncode
                    elif shared_stderr:
                        stdout, stderr = process.communicate(timeout=3)
                        assert stderr is None and json.loads(stdout)["error"] == "cancelled", stdout
                        assert process.returncode == 130, process.returncode
                    elif signum is None:
                        expect_result(process, 1, "progress destination stopped reading")
                    else:
                        expect_result(process, 130, "cancelled")
                    elapsed = time.monotonic() - sent
                    if signum is not None:
                        assert elapsed < 0.75, f"signal waited {elapsed:.2f}s for a stalled destination"
                    assert (fcntl.fcntl(writer, fcntl.F_GETFL) & os.O_NONBLOCK) == original_nonblock
                    os.close(writer)
                    writer = None
                    with os.fdopen(reader, "rb") as stream:
                        reader = None
                        raw = stream.read()
                    records = [json.loads(line) for line in raw.rstrip(b"x").splitlines()]
                    # A missing tool fails before any phase starts, so only that case has no records.
                    assert records or case == "error-delivery", records
                    assert all(record["job_id"] == "fixture" for record in records), records
                    assert [e["sequence"] for e in records] == list(range(1, len(records) + 1)), records
                    assert all(e["type"] not in ("complete", "error") for e in records), records
                    assert previous.read_bytes() == b"previously committed bytes"
                    committed = case == "completion"
                    assert {p.name for p in output.iterdir()} == (
                        {previous.name, MASTER} if committed else {previous.name}
                    )
                    if committed:
                        assert (output / MASTER).read_bytes() == (root / "tone.flac").read_bytes()
                    if (root / "extractor").exists():
                        pid = int((root / "extractor").read_text())
                        try:
                            os.kill(pid, 0)
                        except ProcessLookupError:
                            pass
                        else:
                            raise AssertionError(f"extractor {pid} survived cancellation")
                        extractor_reaped = True
                finally:
                    stop(process)
                    if not extractor_reaped and (root / "extractor").exists():
                        try:
                            os.kill(int((root / "extractor").read_text()), signal.SIGKILL)
                        except ProcessLookupError:
                            pass
        finally:
            for fd in (reader, writer):
                if fd is not None:
                    os.close(fd)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("cli", type=lambda path: str(Path(path).resolve()))
    args = parser.parse_args()
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    assert ffmpeg and ffprobe
    subprocess.run([args.cli, "--version"], check=True, stdout=subprocess.DEVNULL, timeout=5)
    for signum in SIGNALS:
        opening(args.cli, signum)
        for case in ("transfer", "completion", "error-delivery", "stdout", "stderr"):
            stalled(args.cli, ffmpeg, ffprobe, case, signum)
        print(f"{signum.name}: opening, transfer, completion, error delivery, and shared stdout/stderr", flush=True)
    stalled(args.cli, ffmpeg, ffprobe, "timeout", None)
    print("Stalled progress without a signal: write deadline and exit 1", flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--stub"]:
        stub(Path.cwd(), sys.argv[2], sys.argv[3:])
    else:
        main()
