# fetch-track in Blood

This branch builds a standalone Blood port of the fetch-track 1.13.1 CLI. It uses the same executable name and retains the root query entry point used by fetch-mix. The repository's normal build and release tooling continues to build the Rust implementation.

## Build and test

From the repository root, run `just blood build` with Blood 0.0.26 on `PATH`. The executable is `blood/bin/fetch-track`. It needs yt-dlp 2024.08.01 or later and FFmpeg and ffprobe 4.4 or later. Metadata lookup also needs curl. Use `dependencies check` to inspect selected tool versions.

```sh
just blood build
blood/bin/fetch-track --help
blood/bin/fetch-track track verify ./generated.flac
just blood check
```

The check runs the frozen build and linter, plus behavioral tests using generated audio, an extractor fixture, and stubbed provider responses. The tests need Bash, jq, Python 3, FFmpeg, and ffprobe. Set `FETCH_MIX_CLI` to an absolute path to the compiled Blood fetch-mix binary to exercise both compiled programs against a loopback tracklist. Set `FETCH_TRACK_RUST_CLI` to an absolute path to Rust fetch-track 1.13.1 to compare candidate ranking, cache behavior, extractor client order and download fallback, selection, and generated-tone verification from a file and a loopback URL against that release. The same variable runs both compiled programs over generated argument vectors (`tests/argv.py`) and over fixture acquisitions and verifications (`tests/pipeline-parity.py`), comparing exit codes, output, and written files. The shell completion scripts are copies of the ones the Rust release prints. Blood 0.0.26 does not provide a measured source-line coverage result for this port. The 90% line-coverage threshold is unverified.

## Acquisition contract

Use the following argument shape when calling from fetch-mix.

```sh
fetch-track --out-dir ./tracks --sources youtube --skip-verify --skip-metadata \
    --json --progress-target stdout -- 'Artist - Track Title'
```

Relative output directories are resolved against the caller's working directory. As in the Rust release, JSON results and events report output paths the way `--out-dir` spells them, so pass an absolute directory when another process opens them from a different working directory.

Progress on stdout is NDJSON. With `--json`, the acquisition result is the final record when stdout is writable. A stalled or interrupted progress record stops delivery to that stream. When progress has a separate destination, the JSON result is still written to stdout. Readers should process only newline-terminated records. The progress connection and individual writes have ten-second and one-second deadlines, respectively. The `candidate_selected` event carries `candidate.url`, and the `complete` event carries `result.path`, `duration_seconds`, `bandwidth_hz`, and `suggested_gain_db` even when verification and tagging are skipped. The CLI keeps the source codec and stream-copies packets when changing containers. The smoke tests verify candidate selection, event ordering, numbered collisions, packet preservation, metadata and attached artwork, and output containment.

## Behavior shared with the Rust release

Selection menus, the offer to install missing tools, self-update, the extractor client order and retries, the search and URL-metadata cache, staging layout and dependency messages follow Rust fetch-track 1.13.1. Point `FETCH_TRACK_RUST_CLI` at that build to compare both compiled programs.

`self update` (also `upgrade`) replaces the running executable with a published release. `FETCH_TRACK_RUST_RELEASE_BASE_URL`, `_OWNER` and `_REPO`, set together, name another release source. As in the Rust release, the download has no checksum. This repository publishes Rust releases, so updating a Blood build from the default source installs the Rust program.

## Differences from the Rust release

- Blood accepts only credential-free HTTP(S) candidate URLs, stages only regular files that resolve inside the download directory, and restricts FFmpeg remuxing to the file and pipe protocols.
- curl is the HTTP transport, including for installing yt-dlp, which the Rust release downloads itself.
- The identification and provider caches kept by the Blood metadata library have their own record format, so those records are not shared with the Rust release.
- Blood does not update itself on Windows.
- Blood 0.0.26 has no measured line coverage for this port. Live search, identification, artwork and release requests are replaced by fixtures. The signal and terminal fixtures run on macOS.
