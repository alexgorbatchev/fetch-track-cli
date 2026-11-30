use audio_metadata::identity::{artists_related, clean_artist, titles_related};

#[test]
fn recognized_identities_match_differently_written_credits_only() {
    assert_eq!(
        clean_artist(" Hiroshi Yoshimura - Topic "),
        "Hiroshi Yoshimura"
    );
    assert_eq!(clean_artist(" - Topic"), "- Topic");
    for (actual, expected, related) in [
        ("Max Styler, Ad-Apt", "Max Styler & Ad-Apt", true),
        ("Bj\u{f6}rk", "bjork", true),
        ("Artist feat. Guest", "Artist - Topic", true),
        ("", "Artist", true),
        ("Artist", "", true),
        ("Marshmello", "Hiroshi Yoshimura", false),
        ("The Other", "The Artist", false),
    ] {
        assert_eq!(
            artists_related(actual, expected),
            related,
            "{actual} / {expected}"
        );
    }
    for (actual, expected, related) in [
        ("Space X", "boris brejcha space x", true),
        ("Song (Remastered)", "Song (Extended Mix)", true),
        ("Song", "", true),
        ("Gravity Waves", "Waves of Sound [Live]", true),
        ("Unrelated", "Song (Extended Mix)", false),
    ] {
        assert_eq!(
            titles_related(actual, expected),
            related,
            "{actual} / {expected}"
        );
    }
}
