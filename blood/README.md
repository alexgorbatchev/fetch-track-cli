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

## Differences from the Rust release

- Search runs up to three sources concurrently and runs each source's query variants serially. It ranks by recording identity, version intent, publisher, and duration, with ties ordered by source and URL. An automatic query download can fall back to the next ranked upload. Explicit and interactive selections stay fixed.
- Search shares the Rust release's yt-dlp prefixes, including `bcsearch8`. Live search was not exercised. Blood accepts only credential-free HTTP(S) candidate URLs and constructs a YouTube watch URL for a bare YouTube ID. Search uses Unicode decomposition for candidate matching and de-duplication. Both implementations reuse complete source answers, including empty results, for 12 hours. A failed or partial answer leaves that source eligible for a fresh search. Blood treats unreadable or unwritable cache storage as a cache miss or skipped write so acquisition can proceed. Versioned search cache entries keep results from older candidate filters out of the current search.
- Blood displays a numbered selection prompt with the source, duration, score, and the default choice. Rust uses an arrow-key menu. Blood emits `candidate_selected` for each ranked candidate it attempts. YouTube client retries stay on the selected candidate and share a five-minute deadline. They use Rust's client order for recognized temporary transport failures. Access failures, invalid output and cancellation stop client retries. Blood isolates each client attempt's output, and reported percentages never go backwards. Rust retries more extractor errors and applies its client arguments to all downloads.
- Help, usage errors, `completion`, and `skill` follow the Rust release. Selection prompts and human dependency reports differ in layout. Diagnostic output is phase-based, including when `--debug` is set. Missing tools require an explicit install or `--auto-install`; Blood does not offer to install them from a terminal prompt. `--auto-install` of yt-dlp needs curl, and its network errors are worded differently. Dependency tests use version, release, and package-manager stubs.
- The Blood search and metadata cache has its own directory. Live identification and artwork requests were not exercised. A fixture verifies the metadata and artwork path.
- The branch has no Blood release channel. `self update` reports that a published Blood release is required. Build the branch for local use.
- On POSIX, SIGINT and SIGTERM cancel dependency probes, owned tool releases, search, metadata probing, interactive selection, downloads, remuxing, verification, fingerprint confirmation, provider requests, and tagging with exit 130. Cancellation removes staged files and retains any master already published. Complete search answers already cached remain available. The CLI gives extractor, remux and verification process groups up to five seconds to handle SIGTERM before forced termination. The pinned metadata library aborts its own subprocess groups. An already-running system package manager is allowed to finish. The same watcher covers progress connection, event writes, and final progress delivery. Cancellation during terminal delivery retains a master that was already published. The signal fixtures run on macOS.
- yt-dlp is invoked with its configuration files disabled. Downloads accept HTTP(S) URLs without user info, and explicit credentialed URLs are rejected before search. Staging accepts only regular files that resolve inside the download directory. FFmpeg remuxing restricts input protocols to file and pipe. The smoke tests use synthetic audio, fixture commands, and a loopback server.
