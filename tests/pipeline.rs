use audio_metadata::metadata::Endpoints;
use cli_event_stream::Reporter;
mod common;
use axum::{
    Json, Router,
    routing::{get, post},
};
use common::Fixture;
use fetch_track_cli::{CancellationToken, Error, pipeline::Options, progress::Event};
use serde_json::json;
use tokio::io::AsyncReadExt;

#[tokio::test]
async fn query_acquisition_emits_ordered_events_and_always_final_artifact() {
    let fixture = Fixture::new();
    let (writer, mut reader) = tokio::io::duplex(65536);
    let p = fixture.pipeline(Endpoints::default(), Reporter::writer(writer));
    let options = Options {
        out_dir: fixture.root().join("output"),
        sources: vec!["youtube".into(), "soundcloud".into()],
        skip_verify: true,
        skip_metadata: true,
        interactive: false,
        agent: true,
        verbose: false,
        confirm_fingerprint: false,
        ..Default::default()
    };
    let token = CancellationToken::new();
    let result = p.acquire("Artist - Song", &options, &token).await.unwrap();
    assert!(result.path.ends_with("Artist - Song.flac"));
    assert!(fixture.root().join("output/Artist - Song.flac").is_file());
    assert!(!options.out_dir.join(".tmp").exists());
    let cached = p
        .search(&options.sources, "Artist Song", "Artist", "Song", &token)
        .await
        .unwrap();
    assert!(!cached.is_empty());
    drop(p);
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes).await.unwrap();
    let events: Vec<Event> = bytes
        .split(|b| *b == b'\n')
        .filter(|b| !b.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    let selected = events
        .iter()
        .position(|e| e.kind == "candidate_selected")
        .unwrap();
    let found = events
        .iter()
        .position(|e| e.kind == "candidate_found")
        .unwrap();
    assert!(found < selected);
    assert_eq!(
        events
            .iter()
            .filter(|e| e.kind == "candidate_selected")
            .count(),
        1
    );
    let complete = events.iter().find(|e| e.kind == "complete").unwrap();
    assert_eq!(complete.result.as_ref().unwrap().path, result.path);
    assert_eq!(complete.percent, Some(100.0));
    assert!(!complete.job_id.is_empty());
    assert!(
        events
            .windows(2)
            .all(|w| w[0].sequence + 1 == w[1].sequence)
    );
    assert!(events.iter().all(|e| e.job_id == complete.job_id));
    assert!(
        events
            .iter()
            .any(|e| e.kind == "progress" && e.phase == "download")
    );
}

#[tokio::test]
async fn complete_pipeline_resolves_tags_and_verifies_with_local_services() {
    let fixture = Fixture::new();
    let app=Router::new().route("/shazam",post(||async{Json(json!({"track":{"title":"Song","subtitle":"Artist","images":{"coverart":""}}}))})).route("/itunes",get(||async{Json(json!({"results":[{"trackName":"Song","artistName":"Artist","collectionName":"Album","releaseDate":"1999-01-02T00:00:00Z"}]}))})).route("/mb",get(||async{Json(json!({"recordings":[]}))}));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/", listener.local_addr().unwrap());
    let url = |p: &str| format!("{base}{p}").parse().unwrap();
    let endpoints = Endpoints {
        itunes: url("itunes"),
        musicbrainz: url("mb"),
        shazam: shazam_client::Endpoints {
            recognition: Some(url("shazam")),
            ..Default::default()
        },
        ..Default::default()
    };
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let p = fixture.pipeline(endpoints, Reporter::default());
    let options = Options {
        out_dir: fixture.root().join("output"),
        sources: vec!["youtube".into()],
        skip_verify: false,
        skip_metadata: false,
        interactive: false,
        agent: true,
        verbose: false,
        ..Default::default()
    };
    let result = p
        .acquire(
            "https://example.org/audio",
            &options,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    assert_eq!(result.title, "Song (Extended Mix)");
    assert_eq!(result.artist, "Artist");
    assert_eq!(result.album, "Album");
    assert_eq!(result.release_year, "1999");
    assert!(result.duration_seconds > 7.0);
    assert!(result.bandwidth_hz > 13000);
    server.abort();
}

#[test]
fn cli_runs_root_workflow_ndjson_stdout_dependency_checks_and_verify() {
    let fixture = Fixture::new();
    let out = fixture
        .cli()
        .args([
            "Artist - Song",
            "--out-dir",
            "output",
            "--skip-verify",
            "--skip-metadata",
            "--confirm-fingerprint=false",
            "--progress-target",
            "stdout",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let events: Vec<Event> = out
        .stdout
        .split(|b| *b == b'\n')
        .filter(|b| !b.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(events.last().unwrap().kind, "complete");
    let out = fixture
        .cli()
        .args(["dependencies", "check"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(String::from_utf8_lossy(&out.stdout).contains("ffprobe: OK (version "));
    let out = fixture
        .cli()
        .args(["track", "verify"])
        .arg(&fixture.audio)
        .output()
        .unwrap();
    assert!(out.status.success());
    let report = String::from_utf8(out.stdout).unwrap();
    for line in [
        "codec: flac, bitrate unmeasured",
        "duration: 0:08 (Short Track (<= 4.0 mins))",
        "status: STATUS: High fidelity",
        "rec: MIX LENGTH",
    ] {
        assert!(report.contains(line), "{line:?} missing from {report}");
    }
    let out = fixture
        .cli()
        .args([
            "Artist - Song",
            "--out-dir",
            "output",
            "--skip-verify",
            "--skip-metadata",
            "--confirm-fingerprint=false",
        ])
        .output()
        .unwrap();
    assert!(out.status.success());
    let text = String::from_utf8(out.stdout).unwrap();
    assert!(
        text.contains("output: output/Artist - Song (1).flac"),
        "{text}"
    );
    assert!(fixture.root().join("output/Artist - Song.flac").is_file());
    std::fs::remove_file(fixture.bin.join("yt-dlp")).unwrap();
    let out = fixture.cli().arg("Artist - Song").output().unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&out.stderr).contains("2024.08.01"));
}

#[tokio::test]
async fn search_missing_sources_cancel_and_no_candidate_are_typed() {
    let fixture = Fixture::new();
    let p = fixture.pipeline(Endpoints::default(), Reporter::default());
    let token = CancellationToken::new();
    assert!(
        p.search(&["invalid".into()], "query", "", "query", &token)
            .await
            .is_err()
    );
    assert!(matches!(
        p.search(&["youtube".into()], "unrelated", "", "unrelated", &token)
            .await,
        Err(Error::NoCandidate)
    ));
    assert!(matches!(
        p.search(&[], "query", "", "query", &token).await,
        Err(Error::NoCandidate)
    ));
    token.cancel();
    assert!(matches!(
        p.search(&["youtube".into()], "query", "", "query", &token)
            .await,
        Err(Error::Cancelled)
    ));
}

#[tokio::test]
async fn download_reports_exact_path_retry_boundaries_and_rejects_escaped_files() {
    let fixture = Fixture::new();
    let p = fixture.pipeline(Endpoints::default(), Reporter::default());
    let stage = fixture.root().join("stage");
    let token = CancellationToken::new();
    let script = fixture.bin.join("yt-dlp");
    let original = std::fs::read_to_string(&script).unwrap();
    std::fs::write(&script, "#!/bin/sh\nexit 0\n").unwrap();
    assert!(
        p.download("source", &stage, &token)
            .await
            .unwrap_err()
            .to_string()
            .contains("did not report")
    );
    std::fs::write(
        &script,
        "#!/bin/sh\nprintf '%s\\n' '__FETCH_PATH__\"absent.flac\"'\n",
    )
    .unwrap();
    assert!(
        p.download("source", &stage, &token)
            .await
            .unwrap_err()
            .to_string()
            .contains("missing output")
    );
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\nprintf '%s\\n' '__FETCH_PATH__{}'\n",
            serde_json::to_string(&fixture.audio.to_string_lossy()).unwrap()
        ),
    )
    .unwrap();
    assert!(
        p.download("source", &stage, &token)
            .await
            .unwrap_err()
            .to_string()
            .contains("escaped")
    );
    let attempts = fixture.root().join("attempts");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\nprintf 'attempt\\n' >> '{}'\nexit 1\n",
            attempts.display()
        ),
    )
    .unwrap();
    assert!(p.download("source", &stage, &token).await.is_err());
    assert_eq!(
        std::fs::read_to_string(attempts).unwrap().lines().count(),
        4
    );
    std::fs::write(&script, original).unwrap();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert!(matches!(
        p.download("source", &stage, &cancelled).await,
        Err(Error::Cancelled)
    ));
}

#[tokio::test]
async fn url_probe_failure_falls_back_and_interactive_requires_actual_terminal() {
    let fixture = Fixture::new();
    let p = fixture.pipeline(Endpoints::default(), Reporter::default());
    let script = fixture.bin.join("yt-dlp");
    let original = std::fs::read_to_string(&script).unwrap();
    std::fs::write(
        &script,
        original.replace(
            "set -eu\n",
            "set -eu\nif [ \"$1\" = '--dump-single-json' ]; then exit 1; fi\n",
        ),
    )
    .unwrap();
    let mut options = Options {
        out_dir: fixture.root().join("output"),
        sources: vec![],
        skip_verify: true,
        skip_metadata: true,
        interactive: false,
        agent: false,
        verbose: true,
        ..Default::default()
    };
    let result = p
        .acquire(
            "https://example.org/audio",
            &options,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    assert_eq!(
        result.path,
        options.out_dir.join("Artist - Song.flac").to_str().unwrap()
    );
    assert!(options.out_dir.join("Artist - Song.flac").exists());
    options.sources = vec!["youtube".into()];
    options.interactive = true;
    assert!(
        p.acquire("Artist - Song", &options, &CancellationToken::new())
            .await
            .unwrap_err()
            .to_string()
            .contains("requires a terminal")
    );
    assert!(
        p.probe_url("https://example.org/audio", &CancellationToken::new())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn verification_failure_keeps_master_and_still_completes() {
    let fixture = Fixture::new();
    let p = fixture.pipeline(Endpoints::default(), Reporter::default());
    std::fs::remove_file(fixture.bin.join("ffmpeg")).unwrap();
    std::os::unix::fs::symlink("/usr/bin/false", fixture.bin.join("ffmpeg")).unwrap();
    let options = Options {
        out_dir: fixture.root().join("output"),
        sources: vec!["youtube".into()],
        skip_verify: false,
        skip_metadata: true,
        confirm_fingerprint: false,
        interactive: false,
        agent: true,
        verbose: true,
        ..Default::default()
    };
    let result = p
        .acquire("Artist - Song", &options, &CancellationToken::new())
        .await
        .unwrap();
    assert_eq!(
        result.path,
        options.out_dir.join("Artist - Song.flac").to_str().unwrap()
    );
    assert!(options.out_dir.join("Artist - Song.flac").is_file());
    assert_eq!(result.bandwidth_hz, 0);
}

#[test]
fn cli_validates_progress_environment_before_dependencies_and_handles_sigterm() {
    use std::time::{Duration, Instant};
    let fixture = Fixture::new();
    let out = fixture
        .cli()
        .arg("query")
        .env("FETCH_TRACK_PROGRESS_TARGET", "fd://-1")
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("invalid progress target"));
    let script = fixture.bin.join("yt-dlp");
    let ready = fixture.root().join("ready");
    std::fs::write(script,format!("#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf '2026.10.01\\n'; exit 0; fi\nprintf 'ready' > '{}'\n/bin/sleep 30\n",ready.display())).unwrap();
    let child = fixture
        .cli()
        .args(["query", "--skip-verify", "--skip-metadata"])
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while !ready.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(ready.exists());
    unsafe {
        libc::kill(child.id() as i32, libc::SIGTERM);
    }
    let output = child.wait_with_output().unwrap();
    assert_eq!(output.status.code(), Some(130));
}

#[test]
fn cli_runs_the_satisfying_global_tool_and_the_managed_one_when_global_is_too_old() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let managed = fixture.root().join("data/fetch-track/bin");
    std::fs::create_dir_all(&managed).unwrap();
    let marker = fixture.root().join("used");
    let tracer = |copy: &str, version: &str| {
        format!(
            "#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf '{version}\\n'; exit 0; fi\nprintf '{copy}' > '{}'\nexit 1\n",
            marker.display()
        )
    };
    let install = |path: std::path::PathBuf, script: String| {
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    let acquire = |out_dir: &str| {
        fixture
            .cli()
            .args([
                "Artist - Song",
                "--skip-verify",
                "--skip-metadata",
                "--confirm-fingerprint=false",
                "--no-cache",
                "--out-dir",
                out_dir,
            ])
            .output()
            .unwrap()
    };
    install(managed.join("yt-dlp"), tracer("managed", "2026.10.01"));
    let out = acquire("first");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(!marker.exists(), "the satisfying global yt-dlp ran");
    let global = std::fs::read_to_string(fixture.bin.join("yt-dlp")).unwrap();
    install(managed.join("yt-dlp"), global);
    install(fixture.bin.join("yt-dlp"), tracer("global", "2020.01.01"));
    let out = acquire("second");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        !marker.exists(),
        "the managed yt-dlp ran instead of the outdated global one"
    );
}

#[test]
fn cli_streams_progress_to_the_unix_socket_named_by_the_shortcut() {
    let fixture = Fixture::new();
    // Relative paths keep the socket address within the platform's length limit:
    // tests run in the package directory and the CLI runs in the fixture root.
    let relative = fixture
        .root()
        .strip_prefix(env!("CARGO_MANIFEST_DIR"))
        .unwrap()
        .join("progress.sock");
    let listener = std::os::unix::net::UnixListener::bind(&relative).unwrap();
    let reader = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut text = String::new();
        std::io::Read::read_to_string(&mut stream, &mut text).unwrap();
        text
    });
    let out = fixture
        .cli()
        .args([
            "Artist - Song",
            "--skip-verify",
            "--skip-metadata",
            "--skip-fingerprint",
        ])
        .args(["--progress-socket", "progress.sock"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let events: Vec<Event> = reader
        .join()
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(events.last().unwrap().kind, "complete");
}

#[tokio::test]
async fn direct_url_downloads_explicit_url_and_preserves_probed_artist_metadata() {
    let fixture = Fixture::new();
    let seen_download = fixture.root().join("downloaded-url.txt");
    let source = fixture.audio.to_str().unwrap();
    let script = format!(
        "#!/bin/sh\nset -eu\nmode=download\npattern=''\nprevious=''\nlast=''\nfor argument in \"$@\"; do\n case \"$argument\" in\n --version) printf '2026.10.01\\n'; exit 0;;\n --dump-single-json) mode=probe;;\n --flat-playlist) mode=search;;\n esac\n if [ \"$previous\" = '-o' ]; then pattern=$argument; fi\n previous=$argument\n last=$argument\ndone\ncase \"$mode\" in\nprobe) printf '%s\\n' '{{\"title\":\"Silence\",\"uploader\":\"Hiroshi Yoshimura - Topic\",\"duration\":161,\"ext\":\"flac\"}}';;\nsearch) printf '%s\\n' '{{\"id\":\"WRONG\",\"title\":\"Silence (Extended Mix)\",\"duration\":420,\"webpage_url\":\"https://example.org/wrong\"}}';;\ndownload) printf '%s' \"$last\" > '{}'; directory=${{pattern%/*}}; target=\"$directory/Silence.flac\"; /bin/cp '{}' \"$target\"; printf '__FETCH_PATH__\"%s\"\\n' \"$target\";;\nesac\n",
        seen_download.display(),
        source
    );
    std::fs::write(fixture.bin.join("yt-dlp"), script).unwrap();
    let app = Router::new()
        .route(
            "/shazam",
            post(|| async {
                Json(json!({"track":{"title":"Silence (feat. Khalid)","subtitle":"Marshmello"}}))
            }),
        )
        .route(
            "/itunes",
            get(|| async {
                Json(json!({"results":[{"trackName":"Silence (feat. Khalid)","artistName":"Marshmello","collectionName":"Wrong Album","releaseDate":"2017-08-11T00:00:00Z"}]}))
            }),
        )
        .route(
            "/mb",
            get(|| async {
                Json(json!({"recordings":[{"title":"Yoshimura","artist-credit":[{"name":"Other"}]}]}))
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/", listener.local_addr().unwrap());
    let url = |p: &str| format!("{base}{p}").parse().unwrap();
    let endpoints = Endpoints {
        itunes: url("itunes"),
        musicbrainz: url("mb"),
        shazam: shazam_client::Endpoints {
            recognition: Some(url("shazam")),
            ..Default::default()
        },
        ..Default::default()
    };
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let p = fixture.pipeline(endpoints, Reporter::default());
    let options = Options {
        out_dir: fixture.root().join("output"),
        sources: vec!["youtube".into()],
        skip_verify: true,
        skip_metadata: false,
        interactive: false,
        agent: true,
        verbose: false,
        ..Default::default()
    };
    let input_url = "https://www.youtube.com/watch?v=GdHY9zr_Nn0";
    let result = p
        .acquire(input_url, &options, &CancellationToken::new())
        .await
        .unwrap();
    assert_eq!(std::fs::read_to_string(&seen_download).unwrap(), input_url);
    assert_eq!(result.artist, "Hiroshi Yoshimura");
    assert_eq!(result.title, "Silence");
    assert!(!result.path.contains("Marshmello"));
    server.abort();
}

#[test]
fn cli_json_modes_list_candidates_candidate_url_verify_and_dependencies() {
    let fixture = Fixture::new();
    let deps_out = fixture
        .cli()
        .args(["--json", "dependencies"])
        .output()
        .unwrap();
    assert!(
        deps_out.status.success(),
        "{}",
        String::from_utf8_lossy(&deps_out.stderr)
    );
    let deps_json: serde_json::Value = serde_json::from_slice(&deps_out.stdout).unwrap();
    assert_eq!(deps_json["status"], "ok");
    assert_eq!(deps_json["dependencies"].as_array().unwrap().len(), 3);
    assert_eq!(deps_json["dependencies"][0]["minVersion"], "2024.08.01");
    assert_eq!(
        deps_json["dependencies"][0]["detectedVersion"],
        "2026.10.01"
    );
    assert_eq!(deps_json["dependencies"][0]["installed"], true);

    let list_out = fixture
        .cli()
        .args(["--list-candidates", "Artist - Song"])
        .output()
        .unwrap();
    assert!(
        list_out.status.success(),
        "{}",
        String::from_utf8_lossy(&list_out.stderr)
    );
    let list_json: serde_json::Value = serde_json::from_slice(&list_out.stdout).unwrap();
    assert_eq!(list_json["status"], "candidates");
    assert_eq!(
        list_json["candidates"][0]["webpage_url"],
        "https://example.org/audio"
    );
    assert!(list_json["candidate_count"].as_u64().unwrap() >= 1);

    let verify_out = fixture
        .cli()
        .args([
            "--json",
            "verify",
            "--min-bandwidth-khz",
            "19",
            "--",
            fixture.audio.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(
        verify_out.status.success(),
        "{}",
        String::from_utf8_lossy(&verify_out.stderr)
    );
    let verify_json: serde_json::Value = serde_json::from_slice(&verify_out.stdout).unwrap();
    assert_eq!(verify_json["status"], "success");
    assert_eq!(verify_json["verification"]["meets_minimum"], true);
    assert_eq!(verify_json["verification"]["min_bandwidth_hz"], 19000);
    assert_eq!(verify_json["verification"]["codec"], "flac");

    let acq_out = fixture
        .cli()
        .args([
            "--json",
            "--out-dir",
            "output",
            "--skip-metadata",
            "--skip-fingerprint",
            "--job-id",
            "job-42",
            "--candidate-url",
            "https://example.org/audio",
            "Artist - Song",
        ])
        .output()
        .unwrap();
    assert!(
        acq_out.status.success(),
        "{}",
        String::from_utf8_lossy(&acq_out.stderr)
    );
    let acq_json: serde_json::Value = serde_json::from_slice(&acq_out.stdout).unwrap();
    assert_eq!(acq_json["status"], "success");
    assert_eq!(acq_json["verification"]["meets_minimum"], true);
}
