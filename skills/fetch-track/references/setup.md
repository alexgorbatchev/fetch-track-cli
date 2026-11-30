# External tools and release channels

Required tools are yt-dlp >=2024.08.01 and FFmpeg/ffprobe >=4.4. A tool on PATH that meets its minimum version is used; the managed copy is used only when that tool is missing or older. The managed directory is the platform data directory plus `fetch-track/bin`; XDG variables apply through platform directory resolution.

`dependencies install` installs unsatisfied tools; named installation and update operate on their listed tools. yt-dlp installs and updates by downloading its unpacked upstream build, which runs without extracting into the system temporary directory. `--auto-install` replaces a managed one-file yt-dlp build and keeps it, with a warning, when the replacement fails. FFmpeg and ffprobe use the platform FFmpeg package installer and may request system privileges. Human terminal commands can ask to install unsatisfied tools. Agent and redirected commands use explicit `dependencies install` or `--auto-install`.

`self update` (and `upgrade`) defaults to the canonical GitHub release channel (`https://github.com/alexgorbatchev/fetch-track-cli`). Override all three variables together to target a custom or local test release channel:

- `FETCH_TRACK_RUST_RELEASE_BASE_URL`: HTTPS base URL; loopback HTTP is accepted for local channels.
- `FETCH_TRACK_RUST_RELEASE_OWNER`: release owner segment.
- `FETCH_TRACK_RUST_RELEASE_REPO`: repository segment.

The release client requests `/<owner>/<repo>/releases/latest`, following the release tag redirect to discover the version, then downloads `/<owner>/<repo>/releases/download/<tag>/<asset>`. Asset names follow the native archive convention: `fetch-track_<version>_<os>_<arch>.tar.gz` on Unix and `.zip` on Windows (plus unversioned aliases). The version removes the tag's leading `v`; os is `linux`, `darwin`, or `windows`, and arch maps x86_64 to `amd64` and aarch64 to `arm64`. Archives contain the executable named `fetch-track` (`fetch-track.exe` on Windows). A version at least as new as the remote version succeeds without replacement. Download and extraction are staged beside the executable before native self-replacement.

No network is needed for `skill`, `--version`, or help.
