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
CLIENTS = (
    "youtube:player_client=ios,android,web",
    "youtube:player_client=android_creator,web",
    "youtube:player_client=mweb,web",
    "default",
)
TEMPORARY = "ERROR: unable to download video data: connection reset by peer"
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
    if case == "unicode":
        return [record("composed", "Ada - Café", 420), record("decomposed", "Ada - Cafe\u0301", 420)]
    if case == "sigma":
        return [record("medial", "Ada - Φωσ", 420), record("final", "Ada - φως", 420)]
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
        client = args[args.index("--extractor-args") + 1] if "--extractor-args" in args else "default"
        with (root / "clients").open("a") as log:
            log.write(f"{client} {target}\n")
        if case == "access-denied":
            print("ERROR: HTTP Error 403: Forbidden (connection reset by peer)", file=sys.stderr)
            return 1
        if case == "mixed-error":
            print("ERROR: sign in to confirm access", file=sys.stderr)
            print(TEMPORARY, file=sys.stderr)
            return 1
        if case == "bad-report":
            print('__FETCH_PATH__"not-in-staging"')
            return 0
        if ((case == "retry-next" and client == CLIENTS[0]) or
                (case == "retry" and client in CLIENTS[:3]) or
                (case == "retry-fallback" and target.endswith("/original"))):
            print('__FETCH_PROGRESS__{"downloaded_bytes":25,"total_bytes":50,"status":"downloading"}')
            print('__FETCH_PROGRESS__{"downloaded_bytes":50,"total_bytes":50,"status":"finished"}')
            if case == "retry":
                output.write_text("interrupted output")
            print(TEMPORARY, file=sys.stderr)
            return 1
        if case == "retry":
            if output.exists():
                print("fixture found output from an earlier attempt", file=sys.stderr)
                return 1
            print('__FETCH_PROGRESS__{"downloaded_bytes":10,"total_bytes":50,"status":"downloading"}')
            print('__FETCH_PROGRESS__{"downloaded_bytes":40,"total_bytes":50,"status":"downloading"}')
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

    def run(self, cli, case, flags, query=QUERY, cache=None, agent="1"):
        self.runs += 1
        root = self.root / str(self.runs)
        root.mkdir()
        home = self.root / (f"cache-{cache}" if cache else f"home-{self.runs}")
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
        clients = root / "clients"
        self.clients = clients.read_text().splitlines() if clients.exists() else []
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


def check_cache(fixture, binary, is_rust=False):
    flags = ["--list-candidates", "--sources", "youtube"]
    slot = "rust" if is_rust else "blood"
    start = int(time.time())
    status, out, err, calls = fixture.run(binary, "versions", flags, cache=slot)
    end = int(time.time())
    assert status == 0 and len(calls) == 4, (status, out, err, calls)
    expected = json.loads(out)
    home = fixture.root / f"cache-{slot}"
    files = list(home.rglob("*.json" if is_rust else "consumer-json-*"))
    assert len(files) == 1, files
    path = files[0]
    initial = path.read_text()
    outer, payload = ("", initial) if is_rust else initial.split("\n", 1)
    entry = json.loads(payload)
    assert start + 43200 <= entry["expires"] <= end + 43200, entry
    status, out, err, calls = fixture.run(binary, "failed", flags, cache=slot)
    assert status == 0 and json.loads(out) == expected and not calls, (status, out, err, calls)
    status, out, err, calls = fixture.run(binary, "empty", [*flags, "--no-cache"], cache=slot)
    assert status == 1 and "no matching candidate found" in (out + err) and len(calls) == 4, (status, out, err, calls)
    assert path.read_text() == initial, "cache bypass wrote a new entry"
    other = ["--list-candidates", "--sources", "soundcloud"]
    status, out, err, calls = fixture.run(binary, "versions", other, cache=slot)
    assert status == 0 and len(calls) == 4 and all("scsearch8:" in call for call in calls), (status, out, err, calls)
    status, out, err, calls = fixture.run(binary, "versions", flags, query="Signal", cache=slot)
    assert status == 0 and calls == ["search ytsearch8:Signal"], (status, out, err, calls)

    if not is_rust:
        entry["candidates"][0]["webpage_url"] = "http://synthetic@127.0.0.1:9/audio"
        path.write_text(outer + "\n" + json.dumps(entry))
        status, out, err, calls = fixture.run(binary, "versions", flags, cache=slot)
        assert status == 0 and json.loads(out) == expected and len(calls) == 4, (status, out, err, calls)
        entry = json.loads(path.read_text().split("\n", 1)[1])

    entry["expires"] = int(time.time()) - 1
    path.write_text(("" if is_rust else outer + "\n") + json.dumps(entry))
    status, out, err, calls = fixture.run(binary, "versions", flags, cache=slot)
    assert status == 0 and json.loads(out) == expected and len(calls) == 4, (status, out, err, calls)
    replacement = path.read_text()
    payload = replacement if is_rust else replacement.split("\n", 1)[1]
    assert json.loads(payload)["expires"] > time.time()

    # One source can be reused when another fails. A partial or failed answer must be retried.
    slot += "-partial"
    sources = ["--list-candidates", "--sources", "youtube,soundcloud"]
    status, out, err, calls = fixture.run(binary, "malformed", sources, cache=slot)
    assert status == 0 and [item["id"] for item in json.loads(out)["candidates"]] == ["survives"], (status, out, err, calls)
    status, out, err, calls = fixture.run(binary, "failed", sources, cache=slot)
    assert status == 1 and len(calls) == 8, (status, out, err, calls)
    status, out, err, calls = fixture.run(binary, "versions", flags, cache=slot)
    assert status == 0 and json.loads(out) == expected and len(calls) == 4, (status, out, err, calls)
    status, out, err, calls = fixture.run(binary, "versions", sources, cache=slot)
    assert status == 0 and len(calls) == 4 and all("scsearch8:" in call for call in calls), (status, out, err, calls)

    slot += "-empty"
    for expected_count in (4, 0):
        status, out, err, calls = fixture.run(binary, "empty", flags, cache=slot)
        assert status == 1 and "no matching candidate found" in (out + err) and len(calls) == expected_count, (status, out, err, calls)


def check_retry(fixture, binary, is_rust=False):
    flags = ["--json", "--sources", "youtube", "--progress-target", "stdout"]
    original = f"{HOST}/original"
    radio = f"{HOST}/radio"
    fixed = ["--candidate-url", original]
    if not is_rust:
        status, out, err, _ = fixture.run(binary, "retry", [*flags, *fixed])
        events = [json.loads(line) for line in out.splitlines()]
        assert status == 0 and Path(events[-1]["output_file"]).read_bytes() == fixture.audio.read_bytes(), (status, out, err)
        assert fixture.clients == [f"{client} {original}" for client in CLIENTS], fixture.clients
        assert [event["candidate"]["url"] for event in events if event.get("type") == "candidate_selected"] == [original]
        updates = [event for event in events if event.get("type") == "progress"]
        # As in the Rust CLI, every extractor line is reported and a retry never moves backwards.
        percents = [event["percent"] for event in updates]
        assert percents == sorted(percents) and percents[0] == 50 and percents[-1] == 60, updates
        assert {event["message"] for event in updates} == {"downloading", "finished"}, updates
        assert events[-2]["type"] == "complete" and events[-2]["percent"] == 100, events
        assert sorted(Path(events[-1]["output_file"]).parent.iterdir()) == [Path(events[-1]["output_file"])]

        for case in ("access-denied", "mixed-error", "bad-report"):
            status, out, err, _ = fixture.run(binary, case, [*flags, *fixed])
            assert status == 1 and fixture.clients == [f"{CLIENTS[0]} {original}"], (case, status, out, err, fixture.clients)
        status, out, err, _ = fixture.run(binary, "retry-fallback", ["--json", "--sources", "bandcamp"])
        assert status == 0 and fixture.clients == [f"default {original}", f"default {radio}"], (status, out, err, fixture.clients)

    status, out, err, _ = fixture.run(binary, "retry-next", [*flags, *fixed])
    events = [json.loads(line) for line in out.splitlines()]
    assert status == 0 and events[-1]["selected_candidate"]["webpage_url"] == original, (status, out, err)
    assert Path(events[-1]["output_file"]).read_bytes() == fixture.audio.read_bytes()
    assert fixture.clients == [f"{client} {original}" for client in CLIENTS[:2]], fixture.clients

    status, out, err, _ = fixture.run(binary, "retry-fallback", flags)
    events = [json.loads(line) for line in out.splitlines()]
    assert status == 0 and events[-1]["selected_candidate"]["webpage_url"] == radio, (status, out, err)
    assert Path(events[-1]["output_file"]).read_bytes() == fixture.audio.read_bytes()
    assert fixture.clients == [f"{client} {original}" for client in CLIENTS] + [f"{CLIENTS[0]} {radio}"], fixture.clients
    status, out, err, _ = fixture.run(binary, "retry-fallback", [*flags, *fixed])
    assert status == 1 and TEMPORARY in (out + err), (status, out, err)
    assert fixture.clients == [f"{client} {original}" for client in CLIENTS], fixture.clients


def check_unicode_cache(fixture, blood, rust, baseline):
    flags = ["--list-candidates", "--sources", "youtube"]
    query = "Ada - Cafe"
    slot = "unicode"
    home = fixture.root / f"cache-{slot}"

    def candidates(binary, case, search, expected, cache=None):
        status, out, err, calls = fixture.run(binary, case, flags, search, cache=cache)
        assert status == 0, (status, out, err, calls)
        assert [(row["id"], row["score"]) for row in json.loads(out)["candidates"]] == [(expected, 422)], out
        return calls

    previous = {}
    if baseline:
        assert len(candidates(baseline, "unicode", query, "decomposed", cache=slot)) == 4
        previous = {path: path.read_bytes() for path in home.rglob("consumer-json-*")}
        assert len(previous) == 1, previous
        entry = json.loads(next(iter(previous.values())).split(b"\n", 1)[1])
        assert {row["id"] for row in entry["candidates"]} == {"decomposed"}, entry

    assert len(candidates(blood, "unicode", query, "composed", cache=slot)) == 4
    current = {path: path.read_bytes() for path in home.rglob("consumer-json-*")}
    assert len(current) == len(previous) + 1, current.keys()
    assert all(current[path] == contents for path, contents in previous.items()), current.keys()
    assert not candidates(blood, "failed", query, "composed", cache=slot)
    assert {path: path.read_bytes() for path in home.rglob("consumer-json-*")} == current

    for search in ("Ada - Café", "Ada - Cafe\u0301"):
        assert len(candidates(blood, "unicode", search, "composed")) == 4
    if rust:
        for search in (query, "Ada - Café", "Ada - Cafe\u0301"):
            assert len(candidates(rust, "unicode", search, "composed")) == 4


def check_sigma_cache(fixture, blood, rust, baseline):
    flags = ["--list-candidates", "--sources", "youtube"]
    query = "ΦΩΣ"
    slot = "sigma"
    home = fixture.root / f"cache-{slot}"

    def candidates(binary, case, expected, cache=None):
        status, out, err, calls = fixture.run(binary, case, flags, query, cache=cache)
        assert status == 0, (status, out, err, calls)
        rows = json.loads(out)["candidates"]
        assert [row["id"] for row in rows] == [expected], rows
        return rows, calls

    previous = {}
    if baseline:
        _, calls = candidates(baseline, "sigma", "medial", cache=slot)
        assert calls == ["search ytsearch8:ΦΩΣ"], calls
        previous = {path: path.read_bytes() for path in home.rglob("consumer-json-*")}
        assert len(previous) == 1, previous

    rows, calls = candidates(blood, "sigma", "final", cache=slot)
    assert calls == ["search ytsearch8:ΦΩΣ"], calls
    current = {path: path.read_bytes() for path in home.rglob("consumer-json-*")}
    assert len(current) == len(previous) + 1, current.keys()
    assert all(current[path] == contents for path, contents in previous.items()), current.keys()
    assert candidates(blood, "failed", "final", cache=slot) == (rows, [])
    if rust:
        assert candidates(rust, "sigma", "final") == (rows, calls)

    # The artist/title query exercises Unicode lowercase in search expansion.
    with_artist = "Ada - ΦΩΣ"
    expected_calls = [
        "search ytsearch8:Ada φως",
        "search ytsearch8:Ada φως extended",
        "search ytsearch8:Ada φως official audio",
        "search ytsearch8:Ada - ΦΩΣ",
    ]
    expanded = []
    for binary in filter(None, (blood, rust)):
        status, out, err, calls = fixture.run(binary, "sigma", flags, with_artist)
        assert status == 0, (status, out, err, calls)
        candidates_with_artist = json.loads(out)["candidates"]
        assert [row["id"] for row in candidates_with_artist] == ["final"], out
        assert calls == expected_calls, calls
        expanded.append(candidates_with_artist)
    assert expanded[0] == expanded[-1], expanded


def main():
    blood = str(Path(sys.argv[1]).resolve())
    reference = sys.argv[2] if len(sys.argv) > 2 else os.environ.get("FETCH_TRACK_RUST_CLI")
    rust = str(Path(reference).resolve()) if reference else None
    baseline = os.environ.get("FETCH_TRACK_LEGACY_BLOOD_CLI")
    baseline = str(Path(baseline).resolve()) if baseline else None
    sigma_baseline = os.environ.get("FETCH_TRACK_PRE_SIGMA_BLOOD_CLI")
    sigma_baseline = str(Path(sigma_baseline).resolve()) if sigma_baseline else None
    with tempfile.TemporaryDirectory(prefix="fetch-track-ranking-") as directory:
        fixture = Fixture(Path(directory))
        check_unicode_cache(fixture, blood, rust, baseline)
        check_sigma_cache(fixture, blood, rust, sigma_baseline)
        check_catalog(fixture, blood, rust)
        for binary in filter(None, (blood, rust)):
            check_selection(fixture, binary)
            check_empty_search(fixture, binary)
            check_cache(fixture, binary, is_rust=binary == rust)
            check_retry(fixture, binary, is_rust=binary == rust)
        print(f"Search, cache and extraction fixtures passed ({fixture.runs} CLI runs).")


if __name__ == "__main__":
    if sys.argv[1] == "--extractor":
        sys.exit(extractor(sys.argv[2:]))
    main()
