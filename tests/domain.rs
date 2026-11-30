use audio_metadata::identity::normalize;
use fetch_track_cli::{
    candidate::{Candidate, rank},
    quality::{
        self, DEFAULT_MIN_BANDWIDTH_HZ, OPUS_MIN_BITRATE_BPS, Quality,
        REASON_BANDWIDTH_BELOW_MINIMUM, REASON_BITRATE_BELOW_MINIMUM, analyze, analyze_with_stream,
        bandwidth_hz_from_khz, estimate_bandwidth_hz, evaluate_quality, fidelity_status,
        packet_bitrate, quality_recommendations,
    },
    source_url,
};
use rustfft::{FftPlanner, num_complex::Complex};

fn synthesize_pink_noise(sample_rate: usize, n: usize, cutoff_hz: Option<f64>) -> Vec<f32> {
    let mut state: u64 = 0x1234_5678_9abc_def0;
    let mut next_f64 = || {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((state >> 11) as f64) / ((1u64 << 53) as f64)
    };
    let mut spectrum = vec![Complex::new(0.0f64, 0.0); n];
    for k in 1..=(n / 2) {
        let hz = k as f64 * sample_rate as f64 / n as f64;
        let gain = cutoff_hz.map_or(1.0, |c| if hz < c { 1.0 } else { 0.0 });
        let amp = gain / hz.sqrt();
        let phase = next_f64() * std::f64::consts::TAU;
        let c = Complex::new(amp * phase.cos(), amp * phase.sin());
        spectrum[k] = c;
        if k < n / 2 {
            spectrum[n - k] = c.conj();
        }
    }
    spectrum[n / 2].im = 0.0;
    let mut planner = FftPlanner::<f64>::new();
    let ifft = planner.plan_fft_inverse(n);
    ifft.process(&mut spectrum);
    let peak = spectrum
        .iter()
        .map(|c| c.re.abs())
        .fold(0.0f64, f64::max)
        .max(1e-9);
    spectrum
        .into_iter()
        .map(|c| (c.re * 0.5 / peak) as f32)
        .collect()
}

#[test]
fn ranking_prefers_extended_and_preserves_case_sensitive_ids() {
    let candidates = vec![
        Candidate {
            id: "ABC".into(),
            title: "Björk - Jóga (Radio Edit)".into(),
            duration: 180.0,
            source: "youtube".into(),
            url: "https://youtu.be/ABC".into(),
            ..Default::default()
        },
        Candidate {
            id: "abc".into(),
            title: "Bjork - Joga (Extended Mix)".into(),
            duration: 420.0,
            source: "youtube".into(),
            url: "https://youtu.be/abc".into(),
            ..Default::default()
        },
    ];
    let ranked = rank(candidates, "Björk", "Jóga");
    assert_eq!(ranked.len(), 2);
    assert_eq!(ranked[0].id, "abc");
    assert_eq!(normalize("Ёж Björk"), "еж bjork");
    assert!(source_url("youtube.com/watch?v=ABC").is_some());
    assert!(source_url("notes-youtube.com.txt").is_none());
    assert!(source_url("https://youtube.com.attacker.invalid/x").is_some());
}

#[test]
fn ranking_follows_the_requested_version_and_publisher() {
    let best = |artist: &str, title: &str, choices: &[(&str, f64, &str)]| {
        let candidates = choices
            .iter()
            .enumerate()
            .map(|(index, (title, duration, uploader))| Candidate {
                id: index.to_string(),
                title: (*title).into(),
                duration: *duration,
                uploader: (*uploader).into(),
                source: "youtube".into(),
                url: format!("https://example.org/{index}"),
                ..Default::default()
            })
            .collect();
        rank(candidates, artist, title)[0].title.clone()
    };
    for (artist, title, choices, expected) in [
        (
            "Artist",
            "Song (Solomun Remix)",
            vec![
                ("Artist - Song (Other Remix)", 420.0, ""),
                ("Artist - Song", 420.0, ""),
                ("Artist - Song (Solomun Remix)", 200.0, ""),
            ],
            "Artist - Song (Solomun Remix)",
        ),
        (
            "Artist",
            "Song",
            vec![
                ("Artist - Song (Other Remix)", 420.0, ""),
                ("Artist - Song", 420.0, ""),
            ],
            "Artist - Song",
        ),
        (
            "Artist",
            "Song (Extended Mix)",
            vec![
                ("Artist - Song (Radio Edit)", 420.0, ""),
                ("Artist - Song (Extended Mix)", 420.0, ""),
            ],
            "Artist - Song (Extended Mix)",
        ),
        (
            "Artist",
            "Song (Radio Edit)",
            vec![
                ("Artist - Song", 170.0, ""),
                ("Artist - Song (Radio Edit)", 170.0, ""),
            ],
            "Artist - Song (Radio Edit)",
        ),
        (
            "Artist",
            "Song",
            vec![
                ("Artist - Song karaoke", 420.0, ""),
                ("Artist - Song", 1200.0, ""),
                ("Artist - Song.", 200.0, "Drumcode"),
            ],
            "Artist - Song.",
        ),
        (
            "Max Styler & Ad-Apt",
            "Song",
            vec![
                ("Max Styler - Song", 420.0, ""),
                ("Song (Official Audio)", 420.0, "Ad-Apt, Max Styler"),
            ],
            "Song (Official Audio)",
        ),
    ] {
        assert_eq!(
            best(artist, title, &choices),
            expected,
            "{artist} - {title}"
        );
    }
}

#[test]
fn spectrum_calibration_ladder_tone_immunity_and_silence() {
    let rate = 44_100;
    let n = 1 << 17;
    let mut previous = 0;
    for cutoff in [16_500.0, 17_500.0, 18_700.0, 19_400.0, 20_100.0] {
        let samples = synthesize_pink_noise(rate, n, Some(cutoff));
        let got = estimate_bandwidth_hz(&samples, rate);
        assert!(
            (f64::from(got) - cutoff).abs() <= 200.0,
            "cutoff {cutoff}: got {got}"
        );
        assert!(got > previous, "cutoff {cutoff}: {got} <= {previous}");
        previous = got;
    }
    let full = synthesize_pink_noise(rate, n, None);
    let got_full = estimate_bandwidth_hz(&full, rate);
    assert_eq!(got_full, 22_000);

    // Narrow high-frequency tone above a 16.5 kHz cliff cannot move the cliff.
    let mut with_tone = synthesize_pink_noise(rate, n, Some(16_500.0));
    for (i, sample) in with_tone.iter_mut().enumerate() {
        let angle = std::f64::consts::TAU * 19_500.0 * i as f64 / rate as f64;
        *sample += (0.25 * angle.sin()) as f32;
    }
    let toned = estimate_bandwidth_hz(&with_tone, rate);
    assert!(
        (f64::from(toned) - 16_500.0).abs() <= 200.0,
        "tone moved cliff to {toned}"
    );

    let silence = analyze(&vec![0.0; 48_000], 48_000).unwrap();
    assert_eq!(silence.bandwidth_hz, 0);
    assert!(!silence.meets_minimum);
    assert_eq!(
        silence.bandwidth_rating,
        "Low Quality / Transcoded (<16 kHz)"
    );
    assert!(analyze(&[f32::NAN; 16], 48_000).is_err());
    assert!(analyze(&[1.0], 48_000).is_err());
    assert!(analyze(&[], 48_000).is_err());
    assert!(analyze(&[0.5; 16], 0).is_err());
}

#[test]
fn opus_bitrate_floor_packet_bitrate_and_verdict_alignment() {
    assert_eq!(bandwidth_hz_from_khz(16.345), 16_345);
    assert_eq!(bandwidth_hz_from_khz(0.0), DEFAULT_MIN_BANDWIDTH_HZ);

    let packets = b"size=1000|duration=960\nsize=1000|duration=960\n";
    // 2000 bytes over 1920/48000 = 0.04s -> 400_000 bps
    assert_eq!(packet_bitrate(packets, "1/48000", 1.0), 400_000);
    // Fallback to duration when packet duration is missing
    assert_eq!(
        packet_bitrate(b"size=1000|duration=N/A\n", "1/48000", 1.0),
        8_000
    );
    assert_eq!(packet_bitrate(b"", "1/48000", 1.0), 0);

    // Opus at 20.2 kHz and 128 kbps fails the 145 kbps floor at 19 kHz minimum.
    let mut low_opus = Quality {
        codec: "opus".into(),
        bitrate_bps: 128_000,
        bandwidth_hz: 20_200,
        ..Default::default()
    };
    evaluate_quality(&mut low_opus, 19_000);
    assert_eq!(low_opus.min_bitrate_bps, OPUS_MIN_BITRATE_BPS);
    assert!(!low_opus.meets_minimum);
    assert_eq!(
        low_opus.low_quality_reasons,
        vec![REASON_BITRATE_BELOW_MINIMUM]
    );
    let recs = quality_recommendations(&low_opus);
    assert!(recs.iter().any(|r| r.contains("see LOW BITRATE")));
    assert!(recs.iter().any(|r| r.contains("LOW BITRATE:")));
    assert!(fidelity_status(false, &low_opus).contains("Low audio quality detected"));
    assert!(fidelity_status(true, &low_opus).contains("and is a radio edit"));

    // Opus at 128 kbps meets an 18 kHz minimum, but reports Standard fidelity (below default 19 kHz bar).
    let mut standard_opus = low_opus.clone();
    evaluate_quality(&mut standard_opus, 18_000);
    assert!(standard_opus.meets_minimum);
    assert_eq!(
        fidelity_status(false, &standard_opus),
        "STATUS: Standard fidelity audio suitable for mixing."
    );

    // Opus at 150 kbps meets 19 kHz and reports High fidelity.
    let mut good_opus = Quality {
        codec: "opus".into(),
        bitrate_bps: 150_000,
        bandwidth_hz: 20_200,
        ..Default::default()
    };
    evaluate_quality(&mut good_opus, 19_000);
    assert!(good_opus.meets_minimum);
    assert_eq!(
        fidelity_status(false, &good_opus),
        "STATUS: High fidelity audio suitable for mixing."
    );
    assert_eq!(good_opus.codec_summary(), "opus 150.0 kbps");

    // Unmeasured Opus bitrate at 19 kHz also fails the floor with clear message.
    let mut unmeasured_opus = Quality {
        codec: "opus".into(),
        bitrate_bps: 0,
        bandwidth_hz: 20_200,
        ..Default::default()
    };
    evaluate_quality(&mut unmeasured_opus, 19_000);
    assert!(!unmeasured_opus.meets_minimum);
    assert_eq!(unmeasured_opus.codec_summary(), "opus, bitrate unmeasured");
    assert!(fidelity_status(false, &unmeasured_opus).contains("could not be measured"));

    // Low bandwidth MP3 fails bandwidth criterion.
    let mut low_mp3 = Quality {
        codec: "mp3".into(),
        bitrate_bps: 128_000,
        bandwidth_hz: 16_500,
        ..Default::default()
    };
    evaluate_quality(&mut low_mp3, 19_000);
    assert!(!low_mp3.meets_minimum);
    assert_eq!(
        low_mp3.low_quality_reasons,
        vec![REASON_BANDWIDTH_BELOW_MINIMUM]
    );
    assert!(quality_recommendations(&low_mp3)[0].contains("LOW BANDWIDTH"));
}

#[test]
fn ranking_deduplicates_stably_without_poisoning_later_identities() {
    let candidate = |id: &str, url: &str, title: &str, duration: f64| Candidate {
        id: id.into(),
        url: url.into(),
        title: title.into(),
        duration,
        source: "youtube".into(),
        ..Default::default()
    };
    let data = vec![
        candidate("one", "url1", "Song", 420.0),
        candidate("two", "url1", "Other", 421.0),
        candidate("two", "url2", "Song variant", 422.0),
        candidate("three", "url3", "Song", 420.0),
        candidate("four", "url4", "S o n g", 170.0),
        candidate("five", "url5", "Unrelated", 80.0),
        candidate("six", "url6", "Song short", 130.0),
        candidate("seven", "url7", "Song long", 800.0),
    ];
    let ranked = rank(data, "", "Song");
    assert_eq!(ranked.len(), 6);
    assert!(ranked.iter().any(|c| c.id == "two" && c.url == "url2"));
    assert!(ranked.iter().all(|c| c.id != "three"));
    assert!(ranked.iter().find(|c| c.id == "four").unwrap().score > 0);
    assert!(!audio_metadata::identity::matches_subsequence("xyz", "abc"));
    assert!(source_url("/local/file").is_none());

    let wide_samples = synthesize_pink_noise(48_000, 1 << 17, Some(20_500.0));
    let wide = analyze_with_stream(&wide_samples, 48_000, "flac", 900_000, 19_000).unwrap();
    assert_eq!(wide.bandwidth_rating, "High Fidelity (>=19 kHz)");
    assert!(wide.meets_minimum);
    let reduced_samples = synthesize_pink_noise(48_000, 1 << 17, Some(17_500.0));
    let reduced = analyze_with_stream(&reduced_samples, 48_000, "aac", 128_000, 19_000).unwrap();
    assert_eq!(reduced.bandwidth_rating, "Reduced Bandwidth (16-19 kHz)");
    assert!(!reduced.meets_minimum);

    assert!(quality::structure("Extended Mix", 190.0).extended);
    assert_eq!(
        quality::structure("Song", 270.0).description,
        "Standard Track (4.0 - 5.0 mins)"
    );
    assert!(quality::structure("Song", 350.0).extended);
}
