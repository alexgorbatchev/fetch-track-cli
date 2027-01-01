Find audio tracks, download their original encoded stream, inspect their quality, and attach recognized metadata and artwork.

# What It Does

- Searches YouTube and SoundCloud, or accepts a direct URL supported by yt-dlp.
- Ranks candidates using artist, title, remix, channel, duration, and mix descriptions.
- Confirms by acoustic fingerprint that a query's download is the requested recording.
- Measures bandwidth, average bitrate, peak, RMS, clipping, and suggested gain, grades them against a minimum, and identifies radio edits from the title.
- Recognizes recordings through Shazam and AcoustID, enriches them through iTunes and MusicBrainz, and writes tags with square cover artwork.
- Streams structured progress for tools such as fetch-mix.

# How It Works

Search sources run concurrently. The highest ranked candidate is selected, with the next one as fallback, or a terminal prompt lets you choose with `--interactive`. A URL is downloaded as given. Downloads retain the source codec; an unsuitable container is remuxed with FFmpeg stream copy. Optional verification and metadata then run against the downloaded audio.

# How it Really Works

The default output directory is the current directory. Existing files are protected. A clean downloaded master is saved before optional verification or metadata, so a later warning does not discard it. Tag updates are staged and replaced atomically, and the untagged download is removed once the tagged file exists. A taken filename is numbered.

Quality inspection analyzes up to 60 seconds of decoded audio at its real sample rate, at most 48 kHz. Opus reaches about 20 kHz at every bitrate, so at minimums of 19 kHz and above it also needs an average of 145 kbps. Spectral bandwidth is an estimate, not proof of provenance. Radio-edit, extended-mix, intro and outro classifications use title and duration heuristics rather than beat detection. Silence measures 0 Hz and does not meet any minimum.

Recognition sends audio-derived signatures or fingerprints to external providers. Search and metadata services receive textual queries. Artwork is fetched from provider URLs. Search results are cached for 12 hours, URL metadata for 24 hours, and recording metadata for seven days under the platform cache directory's `fetch-track` folder. `--no-cache` bypasses reads and writes.

# Installation

Download the archive for your platform from [GitHub Releases](https://github.com/alexgorbatchev/fetch-track-cli/releases) and put the `fetch-track` executable on `PATH`. Releases cover macOS on arm64 and Linux on x86_64.

The CLI is implemented in [Blood](https://github.com/anomalyco/blood). To build it from source, install Blood 0.0.28, then run `just setup` and `just build` (outputs `bin/fetch-track`). Contributor instructions are in [AGENTS.md](AGENTS.md).

Runtime tools are yt-dlp 2024.08.01 or newer and FFmpeg/ffprobe 4.4 or newer. Metadata lookup also uses curl.

# Setup

Check tools with `fetch-track dependencies check`. Install missing tools with `fetch-track dependencies install`, or allow installation during a command with `--auto-install`. A yt-dlp, FFmpeg, or ffprobe already on `PATH` is used when it meets the minimum version; the managed copy is used only when that one is missing or too old. yt-dlp is installed as its unpacked upstream build into the application's managed binary directory, so runs do not unpack into the system temporary directory, and updating downloads the build again. FFmpeg installation uses the platform package manager and can request system privileges. Human terminal sessions offer a confirmation prompt for missing tools; agent and redirected sessions require explicit installation or `--auto-install`.

`fetch-track skill` prints an offline canonical skill-installation pointer. The guide is [skills/fetch-track/SKILL.md](skills/fetch-track/SKILL.md).

# Quick Start

```sh
fetch-track 'Artist - Track Title' --out-dir ./music
fetch-track 'https://soundcloud.com/artist/track' --skip-metadata
fetch-track track verify './music/Artist - Track Title.flac'
AGENT=1 fetch-track 'Artist - Track Title' --progress-target stdout
fetch-track dependencies check
```

Successful human acquisition ends with `DONE: <path>`. Agent acquisition and verification print `key: value` lines; `--json` prints one JSON object instead. When progress targets stdout, acquisition stdout contains only NDJSON. Human progress and warnings go to stderr. Text output displays home paths as `~/`; JSON and progress events carry openable paths.

# Commands

| Command | Behavior |
| :--- | :--- |
| `fetch-track <QUERY>...` | Search, download, optionally verify and tag; quoted URL or query recommended. |
| `fetch-track track verify [TARGET]...` | Inspect a local file or download and inspect a URL. |
| `fetch-track dependencies` / `dependencies check` | Report installed and required versions. |
| `fetch-track dependencies install [DEPENDENCY]...` | Install named tools, or missing/outdated tools. |
| `fetch-track dependencies update [DEPENDENCY]...` | Update named tools, or all tools. |
| `fetch-track self update` / `upgrade` | Update from GitHub Releases or a configured release channel. |
| `fetch-track skill` | Print the canonical skill pointer without accessing the network. |
| `fetch-track help [COMMAND]...` | Show command help. |

# Options & Flags

| Flag | Short | Default | Description |
| :--- | :--- | :--- | :--- |
| `--out-dir <DIRECTORY>` | `-o` | `.` | Destination directory. |
| `--sources <SOURCES>` | `-s` | `youtube,soundcloud` | Comma-separated search sources: youtube, soundcloud, bandcamp. |
| `--skip-verify` | | `false` | Skip quality and structure inspection. |
| `--skip-metadata` | | `false` | Skip recognition, artwork and tags. |
| `--interactive` | `-i` | `false` | Choose candidates in a human terminal. |
| `--no-cache` | | `false` | Bypass cache reads and writes. |
| `--list-candidates` | | `false` | List ranked candidates as JSON without downloading. |
| `--candidate-url <URL>` | | unset | Download only this listed candidate. |
| `--min-bandwidth-khz <KHZ>` | | `19.0` | Minimum bandwidth the verdict applies; also on `track verify`. |
| `--confirm-fingerprint[=<BOOL>]` | | `true` | Reject query downloads recognized as another recording. |
| `--js-runtime <RUNTIME>` | | `auto` | JavaScript runtime for yt-dlp. |
| `--job-id <ID>` | | generated | Job ID in progress events. |
| `--progress-target <URI>` | | unset | NDJSON destination: Unix socket, TCP, inherited descriptor, stdout or stderr. |
| `--progress-socket <PATH>` | | unset | Unix socket shortcut. |
| `--auto-install` | | `false` | Install missing/outdated tools without the application prompt. |
| `--verbose` | `-v` | `false` | Print detailed diagnostics instead of a spinner. |
| `--debug` | | `false` | Print diagnostics with elapsed milliseconds. |
| `--json` | | `false` | Print a machine-readable result. |
| `--version` | | `false` | Print raw version and exit. |
| `--help` | `-h` | `false` | Show help. |

Flags through `--progress-socket` apply to root acquisition. `--auto-install`, `--verbose`, `--debug`, `--json`, and `--version` are global. Every command supports help.

# Automation and Updates

Set `AGENT=1` for plain output and skill alerts. `FETCH_TRACK_PROGRESS_TARGET` supplies a progress destination; `--progress-target` takes precedence, followed by `--progress-socket`. See the [progress contract](skills/fetch-track/references/progress.md).

Reserve an inherited progress descriptor for this command rather than writing to or reconfiguring it concurrently. Pipes and sockets become nonblocking during reporting; original flags are restored on final cleanup. Cancellation under backpressure can leave an incomplete final NDJSON line, which consumers discard.

Self-update uses this repository's GitHub Releases. Another channel requires all three environment variables: `FETCH_TRACK_RUST_RELEASE_BASE_URL`, `FETCH_TRACK_RUST_RELEASE_OWNER`, and `FETCH_TRACK_RUST_RELEASE_REPO`. The base must use HTTPS, except HTTP on loopback. The channel must provide the release redirect and platform archives documented in [setup](skills/fetch-track/references/setup.md).

Exit statuses are 0 for success, 1 for runtime failures, 2 for argument validation or a radio-edit verification result, and 130 for cancellation. Acquisition treats optional verification and metadata failures as warnings. Ctrl-C and SIGTERM cancel work. Cancelled and timed-out tools receive SIGTERM to their whole process group, so they can remove their temporary files, and SIGKILL only if part of the group is still running five seconds later.

# License

MIT License (c) 2026 Alex Gorbatchev. See [LICENSE](LICENSE).
