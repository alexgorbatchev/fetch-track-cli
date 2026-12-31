#!/usr/bin/env python3
"""Check the terminal spinner against the Rust binary.

usage: spinner.py <blood-binary> [rust-binary]

Stderr is a pseudo-terminal and the extractor fixture is slowed down, so several
frames are drawn. Networking is denied where sandbox-exec exists.
"""
import os, pty, re, select, shutil, subprocess, sys, tempfile, time
from pathlib import Path

binaries = [os.path.abspath(p) for p in sys.argv[1:3]]
smoke = (Path(__file__).parent / "cli-smoke.sh").read_text()
stub = smoke.split("<<'YT'\n", 1)[1].split("\nYT\n", 1)[0] + "\n"
slow = stub.replace("\n", "\nsleep 0.6\n", 1)
wrap = [shutil.which("sandbox-exec"), "-p", "(version 1)(allow default)(deny network*)"] if shutil.which("sandbox-exec") else []
ACQUIRE = ["--sources", "youtube", "--skip-metadata", "--confirm-fingerprint=false", "--skip-verify", "--", "Ada - First"]
CASES = {"acquire": (ACQUIRE, False), "json": (["--json", *ACQUIRE], True), "verbose": (["-v", *ACQUIRE], True)}


def stderr_of(binary, argv):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory).resolve()
        for name in ("bin", "home", "cwd"):
            (root / name).mkdir()
        tone = root / "cwd" / "tone.flac"
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
                        "sine=frequency=14000:sample_rate=48000:duration=1", tone], check=True, timeout=30)
        (root / "bin" / "yt-dlp").write_text(slow)
        (root / "bin" / "yt-dlp").chmod(0o755)
        env = {"PATH": f"{root}/bin:{os.environ['PATH']}", "HOME": str(root / "home"), "TERM": "xterm",
               "XDG_DATA_HOME": str(root / "home/data"), "XDG_CACHE_HOME": str(root / "home/cache"),
               "FIXTURE_AUDIO": str(tone), "FIXTURE_LOG": str(root / "yt.log")}
        primary, secondary = pty.openpty()
        process = subprocess.Popen([*wrap, binary, *argv], cwd=root / "cwd", env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=secondary)
        os.close(secondary)
        data, deadline = b"", time.monotonic() + 60
        try:
            while time.monotonic() < deadline:
                if select.select([primary], [], [], 0.1)[0]:
                    try:
                        chunk = os.read(primary, 4096)
                    except OSError:
                        break
                    if not chunk:
                        break
                    data += chunk
            assert process.wait(timeout=10) == 0, data
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            os.close(primary)
        return data.decode(errors="replace")


for name, (argv, silent) in CASES.items():
    seen = []
    for binary in binaries:
        text = stderr_of(binary, argv)
        frames = re.findall(r"([-\\|]) (search|download|verify|metadata)", text)
        if silent:
            assert not frames, (binary, name, text)
            continue
        assert {frame for frame, _ in frames} == {"-", "\\", "|"}, (binary, name, text)
        # The line is erased before the run ends.
        assert re.search(r"\x1b\[2K[\r\n]*$", text), (binary, name, text[-80:])
        seen.append({message for _, message in frames})
    assert len({frozenset(messages) for messages in seen}) <= 1, (name, seen)
print(f"spinner: {len(CASES)} cases, {len(binaries)} binaries")
