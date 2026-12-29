"""Exercise compiled fetch-track binaries with an extractor that never uses the network."""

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


HOST = "http://127.0.0.1:9"
QUERY = "Ada - Signal (Radio Edit)"
VERSIONS = (
    ("radio", "Ada - Signal (Radio Edit)", 200, {"uploader": "Ada"}),
    ("original", "Ada - Signal (Original Mix)", 410, {"uploader": "Ada"}),
    ("remix", "Ada - Signal (Iona Remix)", 420, {"channel": "Ada - Topic"}),
)


def record(identifier, title, duration, **extra):
    return dict(id=identifier, title=title, duration=duration,
                webpage_url=f"{HOST}/{identifier}", **extra)


def search_fixture(root, case, target):
    source, query = target.split(":", 1)
    if case == "empty":
        return []
    if case in ("failed", "empty-with-failure", "malformed") and source == "scsearch8":
        raise ValueError("fixture source unavailable")
    if case == "empty-with-failure":
        return []
    if case == "failed":
        raise ValueError("fixture source unavailable")
    if case == "malformed":
        if query.endswith(" extended"):
            return [record("bad-phrase", "Ada - Signal [Official Audio]", 540), "{malformed"]
        if query.endswith(" official audio"):
            return [record("survives", "Ada - Signal", 420, policy=None, uploader=None)]
        return []
    if case == "ties":
        # Independent sources must overlap, and all phrases for each source run serially.
        if query == "Ada signal":
            (root / source).touch()
            deadline = time.monotonic() + 4
            while len(list(root.glob("*search8"))) < 3:
                if time.monotonic() > deadline:
                    raise ValueError("search sources did not overlap")
                time.sleep(0.025)
        return {
            "ytsearch8": [record("a", "Ada - Signal", 400)],
            "scsearch8": [record("b", "Ada - Signal", 400)],
            "bcsearch8": [record("d", "Ada - Signal", 400),
                          record("c", "Ada - Signal", 400, uploader="Someone")],
        }[source]
    if case == "duration":
        return [record(str(seconds), f"Ada - Signal (Version {index})", seconds)
                for index, seconds in enumerate((0, 89, 90, 179, 180, 269, 270, 540, 541, 900, 901, 3600, 3601))]
    if case == "identity":
        return [
            record("official", "Ada & Ben - Signal Fire (Iona Remix) [Official Audio]", 390,
                   channel="Sony Music"),
            record("different", "Ada - Signal Fire (Via Remix)", 480, uploader="Ben - Topic"),
            record("cover", "Ada & Ben - Signal Fire (Iona Remix) guitar cover", 450),
            record("partial", "Ben - Fire", 450),
            record("fuzzy", "Ada - Si.gnal Fi.re (Iona Remix)", 360),
            record("snip", "Ada & Ben - Signal Fire (Iona Remix)", 390, policy="snip"),
            record("premium", "Ada & Ben - Signal Fire (Iona Remix)", 390, monetization_model="SUB_HIGH_TIER"),
            record("other", "Ada & Ben - Something else", 350),
        ]
    if case == "duplicate":
        base = record("first", "Ada - Signal", 300.01, uploader="Ada")
        return [
            base,
            {**base, "id": "second", "title": "Ada - Signal (Extended)"},
            {**base, "webpage_url": f"{HOST}/third", "title": "Ada - Signal (Extended)"},
            {**base, "webpage_url": f"{HOST}/fourth", "id": "fourth", "duration": 300.99},
            {"id": "xyz", "title": "Ada - Signal (Dub Mix)", "duration": 400},
        ]
    if case == "unsafe":
        # No rejected URL should reach the downloader, even with a valid ID.
        return [
            {**record("unsafe", "Ada - Signal", 400), "webpage_url": "file:///generated.flac"},
            {**record("userinfo", "Ada - Signal", 390), "url": "http://synthetic@127.0.0.1:9/audio",
             "webpage_url": ""},
        ]
    return [record(identifier, title, duration, **extra)
            for identifier, title, duration, extra in VERSIONS]


def extractor(args):
    if "--version" in args:
        print("2026.10.01")
        return 0
    root = Path(os.environ["FIXTURE_ROOT"])
    case = os.environ["FIXTURE_CASE"]
    target = args[-1]
    action = ("search" if "--flat-playlist" in args else
              "probe" if "--dump-single-json" in args else "download")
    with (root / "calls").open("a") as log:
        log.write(f"{action} {target}\n")
    if action == "search":
        try:
            for row in search_fixture(root, case, target):
                print(json.dumps(row) if isinstance(row, dict) else row)
        except ValueError as error:
            print(error, file=sys.stderr)
            return 1
    elif action == "probe":
        if case == "probe-failed":
            return 1
        print(json.dumps({"title": "Ada - Signal (Radio Edit)", "artist": "Ada", "duration": 200}))
    else:
        if not target.startswith(HOST + "/") or (case == "fallback" and target.endswith("/original")):
            print("fixture download unavailable", file=sys.stderr)
            return 1
        output = Path(args[args.index("-o") + 1]).with_name("Ada - Signal.flac")
        shutil.copyfile(os.environ["FIXTURE_AUDIO"], output)
        print('__FETCH_PROGRESS__{"downloaded_bytes":50,"total_bytes":50,"status":"finished"}')
        print("__FETCH_PATH__" + json.dumps(str(output)))
    return 0


class Fixture:
    def __init__(self, root):
        self.root = root
        fixture_bin = root / "bin"
        fixture_bin.mkdir()
        stub = fixture_bin / "yt-dlp"
        stub.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} "
                        f"{shlex.quote(str(Path(__file__).resolve()))} --extractor \"$@\"\n")
        stub.chmod(0o755)
        curl = fixture_bin / "curl"
        curl.write_text("#!/bin/sh\nexit 7\n")
        curl.chmod(0o755)
        self.path = f"{fixture_bin}:{os.environ['PATH']}"
        self.audio = root / "generated.flac"
        subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-f",
                        "lavfi", "-i", "sine=frequency=440:duration=0.5", str(self.audio)],
                       check=True, timeout=10)
        self.runs = 0

    def run(self, cli, case, flags, query=QUERY, cache=False, agent="1"):
        self.runs += 1
        root = self.root / str(self.runs)
        root.mkdir()
        home = self.root / ("cache-home" if cache else f"home-{self.runs}")
        home.mkdir(exist_ok=True)
        env = {"PATH": self.path, "HOME": str(home), "XDG_CACHE_HOME": str(home / "cache"),
               "XDG_DATA_HOME": str(home / "data"), "AGENT": agent, "FIXTURE_ROOT": str(root),
               "FIXTURE_AUDIO": str(self.audio), "FIXTURE_CASE": case}
        cmd = [cli, "--skip-metadata", "--skip-verify", "--skip-fingerprint", "--js-runtime", "none",
               "--out-dir", str(root / "out"), *([] if cache else ["--no-cache"]), *flags, "--", query]
        with subprocess.Popen(cmd, env=env, stdin=subprocess.DEVNULL, start_new_session=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as child:
            try:
                stdout, stderr = child.communicate(timeout=15)
            except BaseException:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.communicate(timeout=2)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.communicate()
                raise
        calls = root / "calls"
        return child.returncode, stdout, stderr, (calls.read_text().splitlines() if calls.exists() else [])


def listed(fixture, binary, case, sources="youtube", query=QUERY):
    status, out, err, calls = fixture.run(binary, case, ["--list-candidates", "--sources", sources], query)
    assert status == 0, (case, status, out, err)
    result = json.loads(out)
    assert result["status"] == "candidates", result
    candidates = result.get("candidates", [])
    assert result.get("candidate_count", 0) == len(candidates), result
    # Rust omits zero-valued scores. Blood keeps the numeric field.
    return [{"score": 0, **item} for item in candidates], calls


def check_catalog(fixture, blood, rust):
    cases = [
        ("versions", "youtube", QUERY, ["original", "radio", "remix"]),
        ("versions", "youtube", "Ada - Signal (Extended Mix)", ["original", "remix", "radio"]),
        ("versions", "youtube", "Signal", ["original", "remix", "radio"]),
        ("identity", "youtube", "Ada & Ben - Signal Fire (Iona Remix)",
         ["official", "fuzzy", "cover", "different", "partial"]),
        ("duration", "youtube", "Ada - Signal",
         ["540", "270", "900", "541", "180", "269", "179", "90", "3600", "89", "901"]),
        ("ties", "youtube,soundcloud,bandcamp", "Ada - Signal", ["c", "d", "b", "a"]),
        ("ties", "bandcamp,soundcloud,youtube", "Ada - Signal", ["c", "d", "b", "a"]),
        ("duplicate", "youtube", "Ada - Signal", ["first", "xyz"]),
        ("malformed", "youtube,soundcloud", "Ada - Signal", ["survives"]),
    ]
    for case, sources, query, expected in cases:
        actual, actual_calls = listed(fixture, blood, case, sources, query)
        assert [item["id"] for item in actual] == expected, (case, query, actual)
        if rust:
            oracle, oracle_calls = listed(fixture, rust, case, sources, query)
            assert oracle == actual, (case, query, oracle, actual)
            for prefix in ("ytsearch8:", "scsearch8:", "bcsearch8:"):
                assert [call for call in actual_calls if prefix in call] == [
                    call for call in oracle_calls if prefix in call
                ], (case, query, actual_calls, oracle_calls)
    status, out, _, calls = fixture.run(blood, "unsafe", ["--list-candidates", "--sources", "youtube"])
    assert status == 1 and json.loads(out)["error"] == "no matching candidate found", (status, out)
    assert all(call.startswith("search ") for call in calls)
    status, out, err, calls = fixture.run(
        blood, "empty", ["--json", "--sources", "youtube"], "synthetic@youtube.com/watch")
    assert status == 2 and out == "" and "HTTP(S) URL without credentials" in err, (status, out, err)
    assert not calls and "synthetic" not in err


def check_selection(fixture, binary):
    flags = ["--json", "--sources", "youtube"]
    direct = f"{HOST}/direct"
    for query, case, extra, chosen, attempts in [
        (QUERY, "versions", [], "original", ["original"]),
        (QUERY, "fallback", [], "radio", ["original", "radio"]),
        (QUERY, "versions", ["--candidate-url", f"{HOST}/remix"], "remix", ["remix"]),
        (direct, "versions", [], "direct", ["direct"]),
        (direct, "versions", ["--interactive"], "direct", ["direct"]),
        (direct, "probe-failed", [], None, ["direct"]),
    ]:
        status, out, err, calls = fixture.run(binary, case, [*flags, *extra], query)
        assert status == 0, (query, case, status, out, err, calls)
        result = json.loads(out)
        selected = result.get("selected_candidate", {}).get("webpage_url")
        assert selected == (f"{HOST}/{chosen}" if chosen else None), (query, result)
        assert list(dict.fromkeys(call.rsplit("/", 1)[-1] for call in calls
                                  if call.startswith("download "))) == attempts, calls
        assert Path(result["output_file"]).read_bytes() == fixture.audio.read_bytes()
        if query == direct:
            assert any(call.startswith("search ") for call in calls) == ("--interactive" in extra), calls

    status, out, _, calls = fixture.run(binary, "fallback", [*flags, "--interactive"])
    assert status == 1 and json.loads(out)["status"] == "error", (status, out)
    assert {call for call in calls if call.startswith("download ")} == {f"download {HOST}/original"}, calls

    status, out, err, calls = fixture.run(binary, "versions", ["--interactive", "--sources", "youtube"], agent="0")
    assert status == 1 and not out and "requires a terminal" in err, (status, out, err)
    assert all(not call.startswith("download ") for call in calls), calls

    status, out, err, calls = fixture.run(binary, "versions", [*flags, "--progress-target", "stdout"])
    assert status == 0, (status, out, err)
    events = [json.loads(line) for line in out.splitlines()]
    assert [event["candidate"]["url"] for event in events if event.get("type") == "candidate_selected"] == [f"{HOST}/original"]
    assert any(event.get("type") == "complete" and event["percent"] == 100 for event in events)
    assert events[-1]["selected_candidate"]["webpage_url"] == f"{HOST}/original"


def check_empty_search(fixture, binary):
    for case, expected in [("empty", "no matching candidate found"),
                           ("failed", "fixture source unavailable"),
                           ("empty-with-failure", "fixture source unavailable")]:
        status, out, err, calls = fixture.run(binary, case, ["--list-candidates", "--sources", "youtube,soundcloud"])
        assert status == 1 and expected in json.loads(out)["error"], (case, status, out, err)
        assert all(call.startswith("search ") for call in calls), calls


def main():
    blood = str(Path(sys.argv[1]).resolve())
    reference = sys.argv[2] if len(sys.argv) > 2 else os.environ.get("FETCH_TRACK_RUST_CLI")
    rust = str(Path(reference).resolve()) if reference else None
    with tempfile.TemporaryDirectory(prefix="fetch-track-ranking-") as directory:
        fixture = Fixture(Path(directory))
        check_catalog(fixture, blood, rust)
        for binary in filter(None, (blood, rust)):
            check_selection(fixture, binary)
            check_empty_search(fixture, binary)
        # An incomplete response from one query must not poison the source cache.
        for attempt in range(2):
            status, out, err, calls = fixture.run(
                blood, "malformed", ["--list-candidates", "--sources", "youtube"], cache=True)
            assert status == 0 and len(calls) == 4, (attempt, status, out, err, calls)
        print(f"Search and selection fixtures passed ({fixture.runs} CLI runs).")


if __name__ == "__main__":
    if sys.argv[1] == "--extractor":
        sys.exit(extractor(sys.argv[2:]))
    main()
