# fetch-track in Blood

This branch builds a standalone Blood port of the fetch-track 1.13.1 CLI. It uses the same executable name and retains the root query entry point used by fetch-mix. The repository's normal build and release tooling continues to build the Rust implementation.

## Build and test

From the repository root, run `just blood build` with Blood 0.0.25 on `PATH`. The executable is `blood/bin/fetch-track`. It needs yt-dlp 2024.08.01 or later and FFmpeg and ffprobe 4.4 or later. Metadata lookup also needs curl. Use `dependencies check` to inspect selected tool versions.

```sh
just blood build
blood/bin/fetch-track --help
blood/bin/fetch-track track verify ./generated.flac
just blood check
```

The check runs the frozen build and linter, plus behavioral tests using generated audio, an extractor fixture, and stubbed provider responses. The tests need Bash, jq, Python 3, FFmpeg, and ffprobe. Set `FETCH_MIX_CLI` to an absolute path to the compiled Blood fetch-mix binary to exercise both compiled programs against a loopback tracklist. Set `FETCH_TRACK_RUST_CLI` to an absolute path to Rust fetch-track 1.13.1 for a generated-tone verification comparison. Blood 0.0.25 does not provide a measured source-line coverage result for this port. The 90% line-coverage threshold is unverified.

## Acquisition contract

Use the following argument shape when calling from fetch-mix.

```sh
fetch-track --out-dir ./tracks --sources youtube --skip-verify --skip-metadata \
    --json --progress-target stdout -- 'Artist - Track Title'
```

Progress on stdout is NDJSON and ends with the acquisition result. The `candidate_selected` event carries `candidate.url`, and the `complete` event carries `result.path`, `duration_seconds`, `bandwidth_hz`, and `suggested_gain_db` even when verification and tagging are skipped. The CLI keeps the source codec and stream-copies packets when changing containers. The smoke tests verify candidate selection, event ordering, numbered collisions, packet preservation, metadata and attached artwork, and output containment.

## Differences from the Rust release

- Candidate sources are searched sequentially with Blood-specific scoring and fallback heuristics. Bandcamp requests use the same yt-dlp search prefix as Rust. The installed extractor lists Bandcamp URL extractors but no Bandcamp search extractor, and live search was not exercised.
- Human help, selection prompts, dependency reports, and diagnostics are formatted by the Blood CLI. Diagnostic output is phase-based, including when `--debug` is set. Missing tools require an explicit install or `--auto-install`. Tool checks ran with local tools and a fixture. Package-manager installation and upstream release downloads were not exercised.
- The Blood search and metadata cache has its own directory. Live identification and artwork requests were not exercised. A fixture verifies the metadata and artwork path.
- The branch has no Blood release channel. `self update` reports that a published Blood release is required. Build the branch for local use.
- The download process handles SIGINT and SIGTERM on POSIX, drains output, sends SIGTERM to the downloader's process group, and allows up to five seconds for cleanup before the runtime's forced termination. Tests verify that both the downloader and its child receive SIGTERM, the staging directory is cleaned, and the CLI exits 130. Search, tool probes, audio inspection, and provider calls use bounded library operations and lack the same CLI-wide signal handling. Killing a parent directly with SIGKILL cannot execute its cleanup handlers. Only native macOS behavior was exercised here.
- yt-dlp is invoked with its configuration files disabled. Downloads accept HTTP(S) URLs without user info, and explicit credentialed URLs are rejected before search. Staging accepts only regular files that resolve inside the download directory. FFmpeg remuxing restricts input protocols to file and pipe. The smoke tests use synthetic audio, fixture commands, and a loopback server.
