#!/bin/sh
set -eu

cli=${1:-./bin/fetch-track}
case "$cli" in /*) ;; *) cli=$PWD/$cli ;; esac
tmp=$(mktemp -d "${TMPDIR:-/tmp}/fetch-track-blood.XXXXXXXX")
tmp=$(cd "$tmp" && pwd -P)
server=
cleanup() {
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
export FIXTURE_AUDIO=$tmp/generated.flac FIXTURE_LOG=$tmp/yt.log
unset ACOUSTID_API_KEY
mkdir "$tmp/bin" "$HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
export PATH=$tmp/bin:$PATH
export AGENT=0
ffmpeg -nostdin -hide_banner -loglevel error -f lavfi \
    -i 'sine=frequency=14000:sample_rate=48000:duration=1' "$FIXTURE_AUDIO"

cat >"$tmp/bin/curl" <<'CURL'
#!/bin/sh
set -eu
for arg do
    case "$arg" in
        https://amp.shazam.com/*) printf '{"matches":[]}200'; exit 0 ;;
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
for word do
    case "$word" in
        --version) printf '2026.10.01\n'; exit 0 ;;
        --dump-single-json) mode=probe ;;
        --flat-playlist) mode=search ;;
    esac
    if [ "$previous" = -o ]; then pattern=$word; fi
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
        file=${pattern%/*}/Ada\ -\ First.flac
        if [ "${FIXTURE_ESCAPE:-0}" = 1 ]; then file=$FIXTURE_AUDIO; else cp "$FIXTURE_AUDIO" "$file"; fi
        printf '__FETCH_PROGRESS__{"status":"finished","downloaded_bytes":50,"total_bytes":50}\n'
        printf '__FETCH_PATH__"%s"\n' "$file"
        ;;
esac
YT
chmod +x "$tmp/bin/curl" "$tmp/bin/yt-dlp"

"$cli" --version | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'
"$cli" --help | grep -q -- '--progress-target'
"$cli" --json dependencies check | jq -e '.status == "ok" and [.dependencies[].name] == ["yt-dlp","ffmpeg","ffprobe"]' >/dev/null
if "$cli" --sources bogus -- 'Ada - First' >"$tmp/invalid" 2>&1; then exit 1; fi
grep -q 'sources must contain' "$tmp/invalid"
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

HOME="$HOME" FIXTURE_ESCAPE=1 "$cli" --out-dir "$tmp/escape" --sources youtube --skip-verify \
    --skip-metadata --confirm-fingerprint=false --json -- 'Ada - First' >"$tmp/escape.json" && exit 1
jq -e '.status == "error" and (.error | contains("escaped the download directory"))' "$tmp/escape.json" >/dev/null
test -z "$(find "$tmp/escape" -type f -print)"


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
