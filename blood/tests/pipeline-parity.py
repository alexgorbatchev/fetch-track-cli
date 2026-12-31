#!/usr/bin/env python3
"""Run the same acquisitions and verifications through the Rust and Blood binaries.

usage: pipeline-parity.py <rust-binary> <blood-binary>

Both use the extractor fixture from cli-smoke.sh and FFmpeg audio. Metadata lookup is skipped
and networking is denied where sandbox-exec exists, so nothing reaches a provider.
"""
import hashlib, json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path

rust, blood = (os.path.abspath(p) for p in sys.argv[1:3])
smoke = (Path(__file__).parent / "cli-smoke.sh").read_text()
stub = smoke.split("<<'YT'\n", 1)[1].split("\nYT\n", 1)[0] + "\n"
wrap = [shutil.which("sandbox-exec"), "-p", "(version 1)(allow default)(deny network*)"] if shutil.which("sandbox-exec") else []
offline = ["--sources", "youtube", "--skip-metadata", "--confirm-fingerprint=false"]
URL = "https://example.invalid/audio"
CASES = [
    ["--list-candidates", "--sources", "youtube", "--", "Ada - First"],
    [*offline, "--skip-verify", "--json", "--", "Ada - First"],
    [*offline, "--skip-verify", "--", "Ada - First"],
    [*offline, "--skip-verify", "-v", "--", "Ada - First"],
    [*offline, "--skip-verify", "--json", "--progress-target", "stdout", "--job-id", "j", "--", "Ada - First"],
    [*offline, "--skip-verify", "--progress-target", "stderr", "--job-id", "j", "--", "Ada - First"],
    [*offline, "--json", "--", URL],
    [*offline, "--", URL],
    [*offline, "--candidate-url", URL, "--json", "--", "Ada - First"],
    [*offline, "--candidate-url", "https://example.invalid/preview", "--json", "--", "Ada - First"],
    ["--interactive", *offline, "--skip-verify", "--json", "--", "Ada - First"],
    ["--interactive", *offline, "--skip-verify", "--", "Ada - First"],
    ["--list-candidates", "--json", "--sources", "youtube", "--", "Ada - First"],
    ["--json", "track", "verify", "tone.flac"],
    ["track", "verify", "tone.flac"],
    ["verify", "tone.flac", "--min-bandwidth-khz", "10"],
    ["--json", "track", "verify", "absent.flac"],
    ["track", "verify", "absent.flac"],
]

def normalize(data, root):
    text = data.decode(errors="replace").replace(str(root), "<root>")
    text = re.sub(r'"timestamp":"[^"]*"', '"timestamp":"<time>"', text)
    return text

def run(binary, argv, agent):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory).resolve()
        for name in ("bin", "home", "cwd"):
            (root / name).mkdir()
        tone = root / "cwd" / "tone.flac"
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
                        "sine=frequency=14000:sample_rate=48000:duration=1", "-fflags", "+bitexact", tone], check=True)
        (root / "bin" / "yt-dlp").write_text(stub)
        (root / "bin" / "yt-dlp").chmod(0o755)
        env = {"PATH": f"{root}/bin:{os.environ['PATH']}", "HOME": str(root / "home"),
               "XDG_DATA_HOME": str(root / "home/data"), "XDG_CACHE_HOME": str(root / "home/cache"),
               "FIXTURE_AUDIO": str(tone), "FIXTURE_LOG": str(root / "yt.log")}
        if agent:
            env["AGENT"] = "1"
        done = subprocess.run([*wrap, binary, *argv], cwd=root / "cwd", env=env, capture_output=True,
                              stdin=subprocess.DEVNULL, timeout=60)
        files = {str(p.relative_to(root / "cwd")): hashlib.sha256(p.read_bytes()).hexdigest()[:12]
                 for p in sorted((root / "cwd").rglob("*")) if p.is_file()}
        return done.returncode, normalize(done.stdout, root), normalize(done.stderr, root), files

failures = 0
for argv in CASES:
    for agent in (False, True):
        a, b = run(rust, argv, agent), run(blood, argv, agent)
        if a != b:
            failures += 1
            print(f"DIFF argv={argv} agent={agent}")
            for label, left, right in zip(("exit", "stdout", "stderr", "files"), a, b):
                if left != right:
                    print(f"  {label}\n    rust  {left!r}\n    blood {right!r}")
print(f"{len(CASES) * 2} runs, {failures} differences")
sys.exit(1 if failures else 0)
