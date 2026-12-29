#!/bin/sh
set -eu

cli=${1:-./bin/fetch-track}
case "$cli" in /*) ;; *) cli=$PWD/$cli ;; esac
tmp=$(mktemp -d "${TMPDIR:-/tmp}/fetch-track-blood.XXXXXXXX")
tmp=$(cd "$tmp" && pwd -P)
server=
track=
cleanup() {
    if [ -n "$track" ]; then
        kill "$track" 2>/dev/null || true
        wait "$track" 2>/dev/null || true
    fi
    if [ -n "$server" ]; then
        kill "$server" 2>/dev/null || true
        wait "$server" 2>/dev/null || true
    fi
    rm -r -- "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export REAL_CURL=$(command -v curl)
export HOME=$tmp/home XDG_DATA_HOME=$tmp/data XDG_CACHE_HOME=$tmp/cache
export FIXTURE_AUDIO=$tmp/generated.flac FIXTURE_LOG=$tmp/yt.log FIXTURE_COVER=$tmp/cover.png
unset ACOUSTID_API_KEY
mkdir "$tmp/bin" "$HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
export PATH=$tmp/bin:$PATH
export AGENT=0
ffmpeg -nostdin -hide_banner -loglevel error -f lavfi \
    -i 'sine=frequency=14000:sample_rate=48000:duration=1' "$FIXTURE_AUDIO"

ffmpeg -nostdin -hide_banner -loglevel error -f lavfi \
    -i 'color=c=blue:s=64x64' -frames:v 1 "$FIXTURE_COVER"

cat >"$tmp/bin/curl" <<'CURL'
#!/bin/sh
set -eu
for arg do
    case "$arg" in
        https://amp.shazam.com/*) printf '{"matches":[]}200'; exit 0 ;;
        https://itunes.apple.com/search*)
            printf '%s' '{"results":[{"trackName":"First","artistName":"Ada","collectionName":"Generated Set","primaryGenreName":"Electronic","releaseDate":"2026-01-01T00:00:00Z","artworkUrl100":"https://example.invalid/100x100bb.png"}]}'
            exit 0
            ;;
        https://example.invalid/*x*bb.png) cat "$FIXTURE_COVER"; exit 0 ;;
        http://127.0.0.1:*) exec "$REAL_CURL" "$@" ;;
    esac
done
printf 'Fixture blocked non-loopback request\n' >&2
exit 7
CURL
cat >"$tmp/bin/yt-dlp" <<'YT'
#!/bin/sh
set -eu
mode=download
previous=
pattern=
client=
for word do
    case "$word" in
        --version) printf '2026.10.01\n'; exit 0 ;;
        --dump-single-json) mode=probe ;;
        --flat-playlist) mode=search ;;
    esac
    if [ "$previous" = -o ]; then pattern=$word; fi
    if [ "$previous" = --extractor-args ]; then client=$word; fi
    previous=$word
done
printf '%s %s\n' "$mode" "$previous" >>"$FIXTURE_LOG"
case "$mode" in
    probe) printf '%s\n' '{"title":"Ada - First","artist":"Ada","duration":420,"ext":"flac"}' ;;
    search)
        printf '%s\n' \
            '{"id":"fixture","title":"Ada - First","uploader":"Ada","duration":420,"webpage_url":"https://example.invalid/audio"}' \
            '{"id":"preview","title":"Ada - First","uploader":"Ada","duration":30,"policy":"SNIP","webpage_url":"https://example.invalid/preview"}'
        ;;
    download)
        test -n "$pattern"
        if [ -n "${FIXTURE_SIGNALS:-}" ]; then
            printf '%s\n' "$client" >>"$FIXTURE_SIGNALS/clients"
            if [ "$client" = 'youtube:player_client=ios,android,web' ]; then
                printf '%s\n' 'ERROR: unable to download video data: connection reset by peer' >&2
                exit 1
            fi
            exec python3 - "$FIXTURE_SIGNALS" <<'PY_FIXTURE'
import os
from pathlib import Path
import signal
import subprocess
import sys

root = Path(sys.argv[1])
code = """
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
with subprocess.Popen([sys.executable, "-c", code, str(root)]) as child:
    def finish(signum, frame):
        (root / "leader-terminated").touch()

    signal.signal(signal.SIGTERM, finish)
    (root / "leader-ready").write_text(f"{os.getpid()} {child.pid}")
    print('__FETCH_PROGRESS__{"status":"downloading","downloaded_bytes":25,"total_bytes":50}', flush=True)
    child.wait(timeout=10)
    sys.exit(1)
PY_FIXTURE
        fi
        file=${pattern%/*}/Ada\ -\ First.${FIXTURE_EXT:-flac}
        case "${FIXTURE_ESCAPE:-0}" in
            1) file=$FIXTURE_AUDIO ;;
            symlink) ln -s "$FIXTURE_AUDIO" "$file" ;;
            *) cp "$FIXTURE_AUDIO" "$file"; chmod 640 "$file" ;;
        esac
        printf '__FETCH_PROGRESS__{"status":"finished","downloaded_bytes":50,"total_bytes":50}\n'
        printf '__FETCH_PATH__"%s"\n' "$file"
        ;;
esac
YT
chmod +x "$tmp/bin/curl" "$tmp/bin/yt-dlp"

"$cli" --version | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'
COLUMNS=96 "$cli" --help >"$tmp/root-help"
grep -q -- '--progress-target' "$tmp/root-help"
grep -Fq 'verify [OPTIONS] [TARGET]...' "$tmp/root-help"
grep -Fq 'completion <SHELL>' "$tmp/root-help"
grep -Fxq 'Use "fetch-track [command] --help" for more information about a command.' "$tmp/root-help"
COLUMNS=96 "$cli" track --help >"$tmp/track-help"
grep -Fq 'verify [OPTIONS] [TARGET]...' "$tmp/track-help"
grep -Fxq 'Use "fetch-track track [command] --help" for more information about a command.' "$tmp/track-help"
"$cli" --json dependencies check | jq -e '.status == "ok" and [.dependencies[].name] == ["yt-dlp","ffmpeg","ffprobe"]' >/dev/null
status=0
"$cli" --json --sources bogus -- 'Ada - First' >"$tmp/invalid.json" 2>"$tmp/invalid" || status=$?
test "$status" -eq 2
test ! -s "$tmp/invalid.json"
grep -q 'sources must contain' "$tmp/invalid"
status=0
"$cli" --json -- 'https://fixture:secret@example.invalid/audio' >"$tmp/credentials.json" \
    2>"$tmp/credentials" || status=$?
test "$status" -eq 2
test ! -s "$tmp/credentials.json"
grep -q 'HTTP(S) URL without credentials' "$tmp/credentials"
if grep -q 'fixture:secret' "$tmp/credentials"; then exit 1; fi
test ! -e "$FIXTURE_LOG"

"$cli" --list-candidates --sources youtube -- 'Ada - First' >"$tmp/candidates.json"
jq -e '.status == "candidates" and .candidate_count == 1 and .candidates[0].webpage_url == "https://example.invalid/audio"' "$tmp/candidates.json" >/dev/null
if "$cli" --candidate-url https://example.invalid/preview --sources youtube -- 'Ada - First' >"$tmp/unranked" 2>&1; then exit 1; fi
if grep -q '^download ' "$FIXTURE_LOG"; then exit 1; fi

"$cli" --out-dir "$tmp/out" --sources youtube --skip-verify --skip-metadata \
    --json --progress-target stdout --job-id contract -- 'Ada - First' >"$tmp/result.jsonl"
jq -se '
    ([.[] | select(.type?)]) as $events |
    ($events | map(.sequence)) == [range(1; ($events | length) + 1)] and
    ($events | map(.percent)) == ($events | map(.percent) | sort) and
    all($events[]; .job_id == "contract" and (.timestamp | length) > 0) and
    any($events[]; .type == "candidate_selected" and .candidate.url == "https://example.invalid/audio") and
    any($events[]; .type == "complete" and .percent == 100 and
        (.result | has("path") and has("duration_seconds") and has("bandwidth_hz") and has("suggested_gain_db"))) and
    .[-1].status == "success" and .[-1].selected_candidate.webpage_url == "https://example.invalid/audio"
' "$tmp/result.jsonl" >/dev/null
cmp -s "$FIXTURE_AUDIO" "$tmp/out/Ada - First.flac"
ffprobe -v error -show_entries stream=codec_name -of csv=p=0 "$tmp/out/Ada - First.flac" | grep -qx flac

"$cli" --out-dir "$tmp/out" --sources youtube --skip-verify --skip-metadata \
    --candidate-url https://example.invalid/audio --json -- 'Ada - First' >"$tmp/collision.json"
jq -e '.status == "success" and (.output_file | endswith("Ada - First (1).flac"))' "$tmp/collision.json" >/dev/null
cmp "$FIXTURE_AUDIO" "$tmp/out/Ada - First.flac"
cmp "$FIXTURE_AUDIO" "$tmp/out/Ada - First (1).flac"

ffmpeg -nostdin -hide_banner -loglevel error -i "$FIXTURE_AUDIO" -c:a copy "$tmp/generated.mka"
FIXTURE_AUDIO=$tmp/generated.mka FIXTURE_EXT=mka "$cli" --out-dir "$tmp/remux" --skip-verify \
    --skip-metadata --json -- https://example.invalid/audio >"$tmp/remux.json"
remux=$(jq -er '.output_file' "$tmp/remux.json")
ffprobe -v error -show_entries format=format_name -of csv=p=0 "$remux" | grep -qx flac
ffmpeg -nostdin -v error -i "$FIXTURE_AUDIO" -map 0:a:0 -c:a copy -f hash "$tmp/input.hash"
ffmpeg -nostdin -v error -i "$remux" -map 0:a:0 -c:a copy -f hash "$tmp/remux.hash"
cmp "$tmp/input.hash" "$tmp/remux.hash"

"$cli" --out-dir "$tmp/tagged" --sources youtube --skip-verify \
    --confirm-fingerprint=false --json --progress-target stdout -- 'Ada - First' >"$tmp/tagged.jsonl"
jq -se '
    any(.[]; .type == "metadata_found" and .metadata.album == "Generated Set") and
    any(.[]; .type == "artwork_downloaded") and any(.[]; .type == "tagged") and
    .[-1].status == "success" and .[-1].metadata.source == "iTunes API"
' "$tmp/tagged.jsonl" >/dev/null || { cat "$tmp/tagged.jsonl" >&2; exit 1; }
tagged=$(jq -ser '.[-1].output_file' "$tmp/tagged.jsonl")
ffprobe -v error -show_streams -show_format -of json "$tagged" | jq -e '
    .format.tags.album == "Generated Set" and
    any(.streams[]; .codec_type == "video" and .disposition.attached_pic == 1)
' >/dev/null

HOME="$HOME" FIXTURE_ESCAPE=1 "$cli" --out-dir "$tmp/escape" --sources youtube --skip-verify \
    --skip-metadata --confirm-fingerprint=false --json -- 'Ada - First' >"$tmp/escape.json" && exit 1
jq -e '.status == "error" and (.error | contains("escaped the download directory"))' "$tmp/escape.json" >/dev/null
test -z "$(find "$tmp/escape" -type f -print)"

"$cli" track verify --json "$FIXTURE_AUDIO" >"$tmp/verify.json"
jq -e '.status == "success" and .verification.codec == "flac" and
    .verification.bandwidth_hz == 14800 and .verification.gain_offset_db == 9.1 and
    .verification.low_quality_reasons == ["bandwidth_below_minimum"]' "$tmp/verify.json" >/dev/null
if [ -n "${FETCH_TRACK_RUST_CLI:-}" ]; then
    "$FETCH_TRACK_RUST_CLI" track verify --json "$FIXTURE_AUDIO" | jq -S . >"$tmp/rust-verify.json"
    jq -S . "$tmp/verify.json" >"$tmp/blood-verify.json"
    cmp "$tmp/rust-verify.json" "$tmp/blood-verify.json"
fi

# A caller can change directories before opening the artifact reported by the CLI.
mkdir -p "$tmp/caller" "$tmp/reader" "$tmp/alias-target/subdir"
ln -s "$tmp/alias-target/subdir" "$tmp/caller/alias"
direct=http://127.0.0.1:9/audio
check_output_dir() {
    expected=$1
    shift
    (cd "$tmp/caller" && "$cli" --no-cache --skip-verify --skip-metadata \
        --json --progress-target stdout "$@" -- "$direct") >"$tmp/path-result.jsonl"
    artifact=$(jq -ser '
        .[-1] as $result |
        select($result.status == "success") |
        select(any(.[]; .type == "complete" and .result.path == $result.output_file)) |
        $result.output_file
    ' "$tmp/path-result.jsonl")
    (cd "$tmp/reader" && cmp "$FIXTURE_AUDIO" "$artifact" && test "$expected" -ef "$artifact")
}

check_output_dir "$tmp/caller/tracks/Ada - First.flac" --out-dir ./tracks
test -n "$(find "$tmp/caller/tracks/Ada - First.flac" -perm 0640)"
check_output_dir "$tmp/caller/Ada - First.flac"
check_output_dir "$tmp/caller/Ada - First (1).flac" --out-dir .
check_output_dir "$tmp/caller/plain/Ada - First.flac" --out-dir plain
ln -s "$tmp/absent" "$tmp/caller/plain/Ada - First (1).flac"
check_output_dir "$tmp/caller/plain/Ada - First (2).flac" --out-dir plain
test -L "$tmp/caller/plain/Ada - First (1).flac"
check_output_dir "$tmp/caller/tracks/nested/Ada - First.flac" --out-dir tracks/nested
check_output_dir "$tmp/parent/Ada - First.flac" --out-dir ../parent
check_output_dir "$tmp/alias-target/subdir/Ada - First.flac" --out-dir alias
check_output_dir "$tmp/alias-target/up/Ada - First.flac" --out-dir alias/../up

ln -s "$tmp/absent" "$tmp/caller/dangling"
ln -s loop "$tmp/caller/loop"
touch "$tmp/caller/file"
for invalid in '' dangling loop file file/subdir; do
    before=$(grep -c '^download ' "$FIXTURE_LOG")
    status=0
    (cd "$tmp/caller" && "$cli" --no-cache --skip-verify --skip-metadata \
        --json --out-dir "$invalid" -- "$direct") >"$tmp/path-error.json" 2>"$tmp/path-error" || status=$?
    test "$status" -eq 1
    jq -e '.status == "error" and (has("output_file") | not)' "$tmp/path-error.json" >/dev/null
    test "$before" -eq "$(grep -c '^download ' "$FIXTURE_LOG")"
done
test ! -e "$tmp/absent"
test -L "$tmp/caller/dangling"

mkdir "$tmp/verify-cwd"
(cd "$tmp/verify-cwd" && "$cli" track verify --json "$direct") >"$tmp/verify-url.json"
jq -Se '.verification' "$tmp/verify-url.json" >"$tmp/url-report.json"
jq -Se '.verification' "$tmp/verify.json" >"$tmp/file-report.json"
cmp "$tmp/url-report.json" "$tmp/file-report.json"
test -z "$(find "$tmp/verify-cwd" -mindepth 1 -print)"
if [ -n "${FETCH_TRACK_RUST_CLI:-}" ]; then
    (cd "$tmp/verify-cwd" && "$FETCH_TRACK_RUST_CLI" track verify --json "$direct") >"$tmp/rust-url.json"
    jq -S . "$tmp/rust-url.json" >"$tmp/rust-url-sorted.json"
    jq -S . "$tmp/verify-url.json" >"$tmp/verify-url-sorted.json"
    cmp "$tmp/rust-url-sorted.json" "$tmp/verify-url-sorted.json"
    test -z "$(find "$tmp/verify-cwd" -mindepth 1 -print)"
fi
status=0
(cd "$tmp/verify-cwd" && FIXTURE_ESCAPE=symlink "$cli" track verify --json "$direct") \
    >"$tmp/verify-link.json" 2>"$tmp/verify-link" || status=$?
test "$status" -eq 1
jq -e '.status == "error" and (.error | contains("non-regular output file"))' "$tmp/verify-link.json" >/dev/null
test -z "$(find "$tmp/verify-cwd" -mindepth 1 -print)"
test -z "$(find "$tmp/caller" "$tmp/parent" "$tmp/alias-target" -name '*.blood-tmp-*' -o -name '.audio-metadata-*')"

mkdir "$tmp/signals"
FIXTURE_SIGNALS="$tmp/signals" "$cli" --out-dir "$tmp/cancel" --sources youtube --skip-verify --skip-metadata \
    --json --progress-target stdout -- 'Ada - First' >"$tmp/cancel.jsonl" 2>"$tmp/cancel.stderr" &
track=$!
attempts=0
until [ -s "$tmp/signals/leader-ready" ] && [ -f "$tmp/signals/child-ready" ] &&
    grep -q '"type":"progress"' "$tmp/cancel.jsonl"; do
    attempts=$((attempts + 1))
    [ "$attempts" -lt 100 ] || { cat "$tmp/cancel.stderr" >&2; exit 1; }
    sleep 0.05
done
kill -TERM "$track"
status=0
wait "$track" || status=$?
track=
test "$status" -eq 130
test -f "$tmp/signals/leader-terminated"
test -f "$tmp/signals/child-terminated"
printf '%s\n' youtube:player_client=ios,android,web youtube:player_client=android_creator,web >"$tmp/expected-clients"
cmp "$tmp/expected-clients" "$tmp/signals/clients"
jq -se 'any(.[]; .type == "error" and .phase == "download" and .error == "cancelled")' "$tmp/cancel.jsonl" >/dev/null
test -z "$(find "$tmp/cancel" -mindepth 1 -print)"

if [ -n "${FETCH_MIX_CLI:-}" ]; then
    ln -s "$cli" "$tmp/bin/fetch-track"
    python3 - "$tmp/port" <<'PY' &
import http.server
import socketserver
from pathlib import Path
import sys

class Tracklist(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        document = b"<h1>Tracklist</h1><p>[00:00] Ada - First</p>\n"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(document)))
        self.end_headers()
        self.wfile.write(document)

server = socketserver.TCPServer(("127.0.0.1", 0), Tracklist)
Path(sys.argv[1]).write_text(str(server.server_address[1]))
server.serve_forever()
PY
    server=$!
    attempts=0
    until [ -s "$tmp/port" ]; do
        attempts=$((attempts + 1))
        [ "$attempts" -lt 50 ] || exit 1
        sleep 0.1
    done
    "$FETCH_MIX_CLI" --json --no-cache --skip-verify --skip-metadata --sources youtube \
        --out-dir "$tmp/mix" "http://127.0.0.1:$(cat "$tmp/port")/fixtures.html" >"$tmp/mix.json" || { cat "$tmp/mix.json" >&2; exit 1; }
    jq -e '.status == "success" and (.tracks | length) == 1 and .tracks[0].status == "completed"' "$tmp/mix.json" >/dev/null
    cmp "$FIXTURE_AUDIO" "$tmp/mix/01 - Ada - First.flac"
    printf 'Compiled fetch-mix acquired 01 - Ada - First.flac with compiled fetch-track.\n'
fi
