---
created_on: 2026-10-14 08:25
last_modified: 2026-11-30 11:30
status: current
---

# fetch-track Rust development

This Git repository contains a Cargo workspace with the CLI, `crates/audio-metadata`, and `crates/cli-event-stream`. Shared dependencies outside this repository are pinned GitHub revisions. The final Go implementation is on the `go-legacy` branch.

## Development

- Prepare development dependencies: `just setup`; tests also need FFmpeg and yt-dlp on `PATH`.
- Build the distributable executable: `just build` (outputs `bin/fetch-track`).
- Run locally: `just run <args>` or `just run-ai <args>`.
- Format only this package: `just fmt`.
- Run behavioral tests: `just test`.
- Run formatting, strict Clippy, and at least 90% line coverage: `just check`.
- CI (`.github/workflows/ci.yml`) runs `just check` on Linux with FFmpeg and yt-dlp for pull requests and pushes to `main`.
- Keep disposable scratch under `.tmp/` and files that must outlive a session under `.state/`; use real local HTTP servers, FFmpeg-generated audio, and isolated subprocess fixtures.
- Read CLI, documentation, and skill-writing guidance before changing their corresponding interfaces.

## Architecture

- `src/cli.rs`: native Clap tree, dependency commands, dispatch and typed exit classification.
- `src/pipeline.rs` and `src/pipeline/`: candidate workflow, yt-dlp processes, probing, download and verification.
- The internal `crates/audio-metadata` package supplies provider resolution, native inspection, content-aware caching, image processing and atomic tag edits. Use its APIs directly rather than introducing re-export facades.
- `src/quality.rs`: RustFFT spectrum, calibrated signal measurements and structural heuristics.
- `audio_metadata::process::Tools` supplies bounded process output, deadlines and process-group termination with native `OsStr` arguments. The CLI builds it from `Manager::child_path`, so tools resolve to the copies dependency checks selected.
- `src/progress.rs` owns exact domain event schemas; the internal `crates/cli-event-stream` package owns native descriptor and socket transport.
- `src/update.rs`: the GitHub release channel, its environment override, and atomic executable replacement.

## Contracts

- Keep root query acquisition supported. Group maintenance and verification under their subjects.
- Preserve raw version output and exact offline `skill` pointer bytes. 
- Update `skills/fetch-track/` in the same change as command, flag, environment, output or side-effect changes. The documentation test compares it against the live Clap tree.
- Print returned runtime errors exactly once from `main`; use typed exit classification. Fold home paths in text output and diagnostics only; JSON results and progress events carry paths other programs can open.
- Preserve encoded audio packets. Select native containers from the actual codec and use FFmpeg stream copy when remuxing; never hide a transcoding step.
- Use the output directory exactly as specified, including `.`. Preserve downloaded masters if optional metadata or verification fails, and number a taken name instead of overwriting it.
- Retain complete progress results even when verification and metadata are skipped; emit candidate selection only after selection. engine-cli and fetch-mix parse `--json` results and progress events: keep field names, statuses, and the 0-100 overall `percent` stable.
- Keep cache keys content-aware for recognition, check cancellation before cache hits, and avoid storing credentials.
- Verify spectral changes using synthetic signals at their actual sample rate; do not infer bandwidth from aliased subsamples.
- Treat mix structure as heuristics. Silence measures 0 Hz.
- Signal cancellation, timeouts, output-limit failures and dropped runs must end the entire child process group, including extractor descendants: SIGTERM first, SIGKILL only after the bounded grace period, with output pipes kept open and drained until the group is gone. A one-file PyInstaller tool killed outright leaks its temporary unpack directory. Test termination with real subprocesses that trap signals.
- Release archives are named `fetch-track_<version>_<os>_<arch>` and `fetch-track_<os>_<arch>` with Go platform names, plus `checksums.txt`; self-update and engine-cli download them by these names.
- Self-update tests may replace only a copied fixture executable.
- Dependency installation tests must use configured local release fixtures; never invoke system package managers from tests.
