//! Acquisition behavior that callers of the machine interface rely on.
mod common;
use audio_metadata::metadata::Endpoints;
use axum::{
    Json, Router,
    routing::{get, post},
};
use cli_event_stream::Reporter;
use common::Fixture;
use fetch_track_cli::{
    CancellationToken,
    pipeline::{Options, preserve_version},
    progress::{EnvelopeReporter, Event},
};
use serde_json::{Value, json};
use tokio::io::AsyncReadExt;

async fn services(shazam: Value) -> (Endpoints, tokio::task::JoinHandle<()>) {
    let app = Router::new()
        .route("/shazam", post(move || async move { Json(shazam) }))
        .route(
            "/acoustid",
            post(|| async { Json(json!({"status":"error"})) }),
        )
        .route("/itunes", get(|| async { Json(json!({"results":[]})) }))
        .route("/mb", get(|| async { Json(json!({"recordings":[]})) }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/", listener.local_addr().unwrap());
    let url = |p: &str| format!("{base}{p}").parse().unwrap();
    let endpoints = Endpoints {
        itunes: url("itunes"),
        musicbrainz: url("mb"),
        acoustid: url("acoustid"),
        shazam: shazam_client::Endpoints {
            recognition: Some(url("shazam")),
            ..Default::default()
        },
        ..Default::default()
    };
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (endpoints, server)
}

/// A yt-dlp that finds two uploads; `broken` URLs fail to download.
fn two_uploads(fixture: &Fixture, broken: &str) {
    let script = r#"#!/bin/sh
set -eu
mode=download
pattern=''
previous=''
last=''
for argument in "$@"; do
 case "$argument" in
 --version) printf '2026.10.01\n'; exit 0;;
 --dump-single-json) mode=probe;;
 --flat-playlist) mode=search;;
 esac
 if [ "$previous" = '-o' ]; then pattern=$argument; fi
 previous=$argument
 last=$argument
done
case "$mode" in
probe) printf '%s\n' '{"title":"Artist - Song","uploader":"Artist - Topic","duration":161,"ext":"flac"}';;
search) case "$last" in bcsearch*) exit 1;; esac
 printf '%s\n' '{"id":"a","title":"Artist - Song (Extended Mix)","duration":420,"uploader":"Artist - Topic","webpage_url":"https://example.org/first"}' '{"id":"b","title":"Artist - Song","duration":300,"channel":"Someone","webpage_url":"https://example.org/second"}' '{"id":"c","title":"Artist - Song preview","duration":30,"policy":"SNIP","webpage_url":"https://example.org/preview"}';;
download) printf '%s\n' "$last" >> 'LOG'
 case "$last" in BROKEN) exit 1;; esac
 target="${pattern%/*}/Artist - Song.flac"
 /bin/cp 'AUDIO' "$target"
 printf '__FETCH_PATH__"%s"\n' "$target";;
esac
"#
    .replace("LOG", fixture.root().join("log").to_str().unwrap())
    .replace("BROKEN", broken)
    .replace("AUDIO", fixture.audio.to_str().unwrap());
    std::fs::write(fixture.bin.join("yt-dlp"), script).unwrap();
}
fn downloads(fixture: &Fixture) -> Vec<String> {
    std::fs::read_to_string(fixture.root().join("log"))
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}
fn options(fixture: &Fixture) -> Options {
    Options {
        out_dir: fixture.root().join("output"),
        sources: vec!["youtube".into()],
        skip_verify: true,
        skip_metadata: true,
        confirm_fingerprint: false,
        agent: true,
        ..Default::default()
    }
}

#[tokio::test]
async fn query_downloads_fall_back_to_the_next_candidate() {
    let fixture = Fixture::new();
    two_uploads(&fixture, "https://example.org/first");
    let p = fixture.pipeline(Endpoints::default(), Reporter::default());
    let detail = p
        .acquire_detailed(
            "Artist - Song",
            &options(&fixture),
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    assert_eq!(detail.candidates.len(), 2, "the preview is not a candidate");
    assert_eq!(detail.candidates[0].uploader, "Artist - Topic");
    assert!(
        detail.candidates[0]
            .score_reason
            .contains("official_topic_channel")
    );
    assert_eq!(
        detail.selected_candidate.unwrap().url,
        "https://example.org/second"
    );
    let attempts = downloads(&fixture);
    assert_eq!(attempts.len(), 5);
    assert_eq!(attempts[4], "https://example.org/second");

    two_uploads(&fixture, "*");
    let error = p
        .acquire_detailed(
            "Artist - Song",
            &options(&fixture),
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
    assert!(error.to_string().contains("yt-dlp"), "{error}");
}

#[tokio::test]
async fn fingerprint_confirmation_rejects_another_recording_for_queries_only() {
    let fixture = Fixture::new();
    two_uploads(&fixture, "none");
    let (endpoints, server) =
        services(json!({"track":{"title":"Unrelated","subtitle":"Nobody Else"}})).await;
    let p = fixture.pipeline(endpoints, Reporter::default());
    let confirmed = Options {
        confirm_fingerprint: true,
        ..options(&fixture)
    };
    let token = CancellationToken::new();
    let error = p
        .acquire_detailed("Artist - Song", &confirmed, &token)
        .await
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("fingerprint confirmation failed across candidates")
            && error.contains("Nobody Else - Unrelated"),
        "{error}"
    );
    assert_eq!(downloads(&fixture).len(), 2);
    assert!(
        std::fs::read_dir(&confirmed.out_dir)
            .unwrap()
            .next()
            .is_none()
    );
    p.acquire_detailed("https://example.org/direct", &confirmed, &token)
        .await
        .unwrap();
    assert_eq!(downloads(&fixture)[2], "https://example.org/direct");
    server.abort();
}

#[tokio::test]
async fn candidate_url_restricts_the_choice_and_urls_search_only_to_choose() {
    let fixture = Fixture::new();
    two_uploads(&fixture, "none");
    let p = fixture.pipeline(Endpoints::default(), Reporter::default());
    let token = CancellationToken::new();
    let chosen = |url: &str| Options {
        candidate_url: Some(url.into()),
        ..options(&fixture)
    };
    let detail = p
        .acquire_detailed(
            "Artist - Song",
            &chosen("https://example.org/second"),
            &token,
        )
        .await
        .unwrap();
    assert_eq!(detail.candidates.len(), 1);
    assert_eq!(downloads(&fixture), ["https://example.org/second"]);
    let error = p
        .acquire_detailed("Artist - Song", &chosen("https://example.org/gone"), &token)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("no longer available"), "{error}");
    let listing = Options {
        list_candidates: true,
        ..options(&fixture)
    };
    let detail = p
        .acquire_detailed("https://example.org/direct", &listing, &token)
        .await
        .unwrap();
    assert_eq!(detail.candidates.len(), 3);
    let detail = p
        .acquire_detailed("https://example.org/direct", &options(&fixture), &token)
        .await
        .unwrap();
    assert_eq!(detail.candidates.len(), 1);
    assert_eq!(detail.selected_candidate.unwrap().source, "direct_url");
}

#[tokio::test]
async fn failing_sources_do_not_hide_working_ones() {
    let fixture = Fixture::new();
    two_uploads(&fixture, "none");
    let p = fixture.pipeline(Endpoints::default(), Reporter::default());
    let token = CancellationToken::new();
    let both = ["bandcamp".to_owned(), "soundcloud".to_owned()];
    let found = p
        .search(&both, "Artist - Song", "Artist", "Song", &token)
        .await
        .unwrap();
    assert_eq!(found[0].source, "soundcloud");
    assert!(
        p.search(&both[..1], "Artist - Song", "Artist", "Song", &token)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn tagging_reports_its_steps_keeps_versions_and_one_output() {
    let fixture = Fixture::new();
    two_uploads(&fixture, "none");
    let (endpoints, server) = services(json!({"track":{"title":"Song","subtitle":"Artist"}})).await;
    let (writer, mut reader) = tokio::io::duplex(1 << 20);
    let p = fixture.pipeline(endpoints, Reporter::writer(writer));
    let tagged = Options {
        skip_metadata: false,
        confirm_fingerprint: true,
        ..options(&fixture)
    };
    let result = p
        .acquire(
            "Artist - Song (Instrumental)",
            &tagged,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    assert_eq!(result.title, "Song (Instrumental)");
    assert_eq!(result.source, "Shazam");
    let outputs: Vec<_> = std::fs::read_dir(&tagged.out_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(outputs, [std::path::PathBuf::from(&result.path)]);
    drop(p);
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes).await.unwrap();
    let events: Vec<Event> = bytes
        .split(|b| *b == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    let find = |kind: &str| events.iter().find(|e| e.kind == kind).unwrap();
    let found = find("metadata_found");
    assert_eq!(
        (found.phase.as_str(), found.subphase.as_str(), found.percent),
        ("metadata", "identify", Some(80.0))
    );
    assert_eq!(found.metadata.as_ref().unwrap()["artist"], "Artist");
    let done = find("tagged");
    assert_eq!(done.percent, Some(99.0));
    assert_eq!(done.result.as_ref().unwrap().path, result.path);
    assert!(
        events
            .iter()
            .filter(|e| e.phase == "download")
            .all(|e| (40.0..=60.0).contains(&e.percent.unwrap()))
    );
    server.abort();
}

#[tokio::test]
async fn failed_events_advance_nothing_and_phases_are_remembered() {
    let (writer, reader) = tokio::io::duplex(1 << 16);
    let reporter = EnvelopeReporter::new(Reporter::writer(writer), "job");
    let token = CancellationToken::new();
    assert_eq!(reporter.phase().await, "");
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert!(
        reporter
            .emit(Event::phase("download", 3), &cancelled)
            .await
            .is_err()
    );
    reporter
        .emit(Event::phase("search", 2), &token)
        .await
        .unwrap();
    assert_eq!(reporter.phase().await, "search");
    let mut odd = Event::new("progress", "search");
    odd.percent = Some(f64::NAN);
    reporter.emit(odd, &token).await.unwrap();
    let mut beyond = Event::phase("verify", 4);
    beyond.step = Some(9);
    reporter.emit(beyond, &token).await.unwrap();
    drop(reporter);
    let mut text = String::new();
    let mut reader = reader;
    reader.read_to_string(&mut text).await.unwrap();
    let events: Vec<Event> = text
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(
        events
            .iter()
            .map(|e| (e.sequence, e.percent))
            .collect::<Vec<_>>(),
        [(1, Some(20.0)), (2, Some(20.0)), (3, Some(20.0))]
    );
}

#[test]
fn versions_dropped_by_metadata_services_are_restored() {
    for (source, title, expected) in [
        ("A - Song (instrumental)", "Song", "Song (Instrumental)"),
        ("A - Song VIP", "Song", "Song (VIP)"),
        (
            "A - Song (Extended Mix)",
            "Song - Extended Mix",
            "Song - Extended Mix",
        ),
        ("A - Song (club mix)", "Song", "Song (Club Mix)"),
        ("A - Dubious", "Song", "Song"),
    ] {
        assert_eq!(preserve_version(source, title), expected);
    }
}

#[test]
fn machine_interface_reports_plain_paths_verdicts_and_failures() {
    let fixture = Fixture::new();
    let acquire = |arguments: &[&str]| {
        let mut command = fixture.cli();
        command
            .args(["--json", "--skip-metadata", "--confirm-fingerprint=false"])
            .args(arguments);
        command
    };
    // A home directory above the output must not be folded into the result.
    let out_dir = fixture.root().join("output");
    let out = acquire(&["--min-bandwidth-khz", "30", "--out-dir"])
        .arg(&out_dir)
        .args(["--", "Artist - Song"])
        .env("HOME", fixture.root())
        .output()
        .unwrap();
    let result: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert!(out.status.success(), "{result}");
    assert_eq!(
        result["status"], "success",
        "the verdict is part of the verification"
    );
    assert_eq!(result["verification"]["meets_minimum"], false);
    assert_eq!(result["verification"]["min_bandwidth_hz"], 30_000);
    assert_eq!(
        result["output_file"],
        out_dir.join("Artist - Song.flac").to_str().unwrap()
    );
    assert!(result.get("candidates").is_none());

    for (arguments, target) in [
        (
            vec!["--js-runtime", "none", "unrelated words"],
            "unrelated words",
        ),
        (vec!["verify", "missing.flac"], "missing.flac"),
        (vec![], ""),
        (vec!["verify"], ""),
        (
            vec!["--progress-target", "tcp://127.0.0.1:1", "Artist - Song"],
            "Artist - Song",
        ),
    ] {
        let out = acquire(&arguments).output().unwrap();
        assert_eq!(out.status.code(), Some(1), "{arguments:?}");
        let failure: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(failure["status"], "error");
        assert_eq!(failure["target"], target);
        assert!(!failure["error"].as_str().unwrap().is_empty());
    }
}

#[test]
fn human_and_agent_summaries_and_radio_edit_status() {
    let fixture = Fixture::new();
    let run = |agent: &str, arguments: &[&str]| {
        let out = fixture
            .cli()
            .env("AGENT", agent)
            .args(arguments)
            .output()
            .unwrap();
        (
            out.status.code(),
            String::from_utf8(out.stdout).unwrap(),
            String::from_utf8(out.stderr).unwrap(),
        )
    };
    let query = [
        "Artist - Song",
        "--skip-metadata",
        "--skip-fingerprint",
        "--debug",
        "--out-dir",
        "out",
    ];
    let (code, human, diagnostics) = run("0", &query);
    assert_eq!(code, Some(0), "{diagnostics}");
    for part in [
        "Selected: ",
        "Codec: flac",
        "Gain Offset: ",
        "Status: ",
        "DONE: out/Artist - Song.flac",
    ] {
        assert!(human.contains(part), "{part:?} missing from {human}");
    }
    assert!(diagnostics.contains("ms] download..."), "{diagnostics}");
    let (code, agent, _) = run("1", &query);
    assert_eq!(code, Some(0));
    for part in [
        "target: Artist - Song",
        "candidate: ",
        "dynamics: ",
        "output: out/Artist - Song (1).flac",
    ] {
        assert!(agent.contains(part), "{part:?} missing from {agent}");
    }
    let radio = fixture.root().join("Song (Radio Edit).flac");
    std::fs::copy(&fixture.audio, &radio).unwrap();
    let radio = radio.to_str().unwrap();
    let (code, human, _) = run("0", &["track", "verify", radio]);
    assert_eq!(code, Some(2));
    assert!(
        human.contains("RADIO EDIT: ") && human.contains("Sub / Kick: "),
        "{human}"
    );
    assert_eq!(run("1", &["verify", radio]).0, Some(0));
}

#[test]
fn dependency_failure_ends_the_progress_stream_and_one_file_builds_are_kept_on_failure() {
    let fixture = Fixture::new();
    let managed = fixture.root().join("data/fetch-track/bin");
    std::fs::create_dir_all(&managed).unwrap();
    std::fs::copy(fixture.bin.join("yt-dlp"), managed.join("yt-dlp")).unwrap();
    // The replacement cannot be downloaded through a closed proxy.
    let out = fixture
        .cli()
        .env("HTTPS_PROXY", "http://127.0.0.1:1")
        .env("https_proxy", "http://127.0.0.1:1")
        .args(["--auto-install", "track", "verify"])
        .arg(&fixture.audio)
        .output()
        .unwrap();
    let diagnostics = String::from_utf8(out.stderr).unwrap();
    assert!(out.status.success(), "{diagnostics}");
    assert!(
        diagnostics.contains("keeping the one-file yt-dlp build"),
        "{diagnostics}"
    );

    std::fs::remove_file(managed.join("yt-dlp")).unwrap();
    std::fs::remove_file(fixture.bin.join("yt-dlp")).unwrap();
    let out = fixture
        .cli()
        .args(["Artist - Song", "--progress-target", "stdout"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    let event: Event = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        (event.kind.as_str(), event.phase.as_str()),
        ("error", "dependencies")
    );
    let out = fixture
        .cli()
        .args(["--json", "dependencies"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    let report: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(report["status"], "error");
    assert_eq!(report["dependencies"][0]["installed"], false);
}
