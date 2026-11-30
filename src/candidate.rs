use audio_metadata::identity::{matches_subsequence, normalize, tokens};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::LazyLock};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Candidate {
    #[serde(default)]
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub source: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub uploader: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub channel: String,
    #[serde(default, rename = "webpage_url", alias = "url")]
    pub url: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub score: i32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub score_reason: String,
}
fn is_zero(value: &i32) -> bool {
    *value == 0
}

static REMIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:[\(\[\-]\s*)([a-z0-9\s&._-]+?)\s+(?:remix|mix|edit|dub|flip|vip|rework|bootleg)\s*[\)\]]?",
    )
    .expect("valid remix pattern")
});
static ARTIST_SEPARATOR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[&,/+]|\sx\s").expect("valid artist separator"));

const NEGATIVE_KEYWORDS: [&str; 27] = [
    "cover",
    "tutorial",
    "how to play",
    "reaction",
    "reacting to",
    "lesson",
    "slowed + reverb",
    "slowed and reverb",
    "slowed & reverb",
    "nightcore",
    "8d audio",
    "1 hour loop",
    "10 hours",
    "bass boosted",
    "clean version",
    "censored",
    "karaoke",
    "instrumental remake",
    "acapella cover",
    "live at",
    "live from",
    "concert",
    "drum cover",
    "guitar cover",
    "piano cover",
    "synthesia",
    "review",
];
const RECORD_LABELS: [&str; 25] = [
    "defected",
    "armada",
    "spinnin",
    "anjunabeats",
    "anjunadeep",
    "drumcode",
    "afterlife",
    "ministry of sound",
    "ultra records",
    "ultra music",
    "take notes",
    "nu moda",
    "spin twist",
    "blue tunes",
    "affairs",
    "warner",
    "sony music",
    "universal music",
    "mau5trap",
    "crosstown rebels",
    "diynamic",
    "toolroom",
    "cr2 records",
    "kontor",
    "black hole recordings",
];
const EXTENDED_VERSIONS: [&str; 7] = [
    "extended",
    "original mix",
    "club mix",
    "dub mix",
    "12 inch",
    "12\"",
    "full version",
];
const RADIO_VERSIONS: [&str; 3] = ["radio edit", "short edit", "single edit"];
const OFFICIAL_BADGES: [&str; 4] = [
    "[official audio]",
    "(official audio)",
    "[official video]",
    "(official video)",
];

fn strip_versions(title: &str, versions: &[&str]) -> String {
    versions
        .iter()
        .fold(title.to_lowercase(), |text, version| {
            text.replace(version, "")
        })
        .trim()
        .to_owned()
}
/// The title without radio-edit markers, for search queries.
pub fn clean_title(title: &str) -> String {
    strip_versions(
        title,
        &["(radio edit)", "(edit)", "(short mix)", "(single version)"],
    )
}
/// The remixer a title names, excluding generic version descriptions.
fn remixer(title: &str) -> Option<String> {
    let lower = title.to_lowercase();
    let name = REMIX.captures(&lower)?.get(1)?.as_str().trim().to_owned();
    let generic = [
        "",
        "original",
        "extended",
        "club",
        "radio",
        "short",
        "vip",
        "dub",
        "instrumental",
    ];
    (!generic.contains(&name.as_str())).then_some(name)
}
/// Whether a search result plausibly names the wanted title: it contains it,
/// spells it as a subsequence, or shares one of its words.
pub fn plausible(title: &str, candidate: &str) -> bool {
    let wanted = normalize(title);
    let text = normalize(candidate);
    wanted.is_empty()
        || matches_subsequence(&wanted, &text)
        || tokens(&wanted).any(|word| text.contains(word))
}

fn deduplicate(candidates: Vec<Candidate>) -> Vec<Candidate> {
    let mut urls = HashSet::new();
    let mut ids = HashSet::new();
    let mut keys = HashSet::new();
    let mut result = Vec::new();
    for c in candidates {
        let source = c.source.to_lowercase();
        let url = c.url.trim().to_owned();
        let id = (source.clone(), c.id.clone());
        let key = (
            source,
            normalize(&c.uploader),
            normalize(&c.title),
            c.duration as i64,
        );
        if (!url.is_empty() && urls.contains(&url))
            || (!c.id.is_empty() && ids.contains(&id))
            || keys.contains(&key)
        {
            continue;
        }
        if !url.is_empty() {
            urls.insert(url);
        }
        if !c.id.is_empty() {
            ids.insert(id);
        }
        keys.insert(key);
        result.push(c);
    }
    result
}

/// The identity and intent one ranking scores candidates against.
struct Wanted {
    artist: String,
    artists: Vec<String>,
    title: String,
    base_title: String,
    remixer: Option<String>,
    extended: bool,
    radio: bool,
}
impl Wanted {
    fn new(artist: &str, title: &str) -> Self {
        let lower = title.to_lowercase();
        let cleaned = strip_versions(
            title,
            &[
                "(radio edit)",
                "(edit)",
                "(short mix)",
                "(single version)",
                "(original mix)",
            ],
        );
        let base = match cleaned.find(['(', '[']) {
            Some(index) if index > 0 => cleaned[..index].trim(),
            _ => cleaned.as_str(),
        };
        let artist = normalize(artist.trim());
        let artists = ARTIST_SEPARATOR
            .split(&artist)
            .map(|part| {
                let part = part.trim();
                part.strip_prefix("feat.")
                    .or_else(|| part.strip_prefix("ft."))
                    .unwrap_or(part)
                    .trim()
                    .to_owned()
            })
            .filter(|part| !part.is_empty())
            .collect();
        Self {
            artists,
            base_title: normalize(base),
            title: normalize(&cleaned),
            remixer: remixer(&lower),
            extended: lower.contains("extended"),
            radio: lower.contains("radio"),
            artist,
        }
    }
    fn score(&self, candidate: &Candidate) -> (i32, String) {
        let mut score = 0;
        let mut reasons = Vec::new();
        let mut add = |points: i32, reason: String| {
            score += points;
            reasons.push(reason);
        };
        let lower = candidate.title.to_lowercase();
        let text = normalize(&candidate.title);
        let publisher = normalize(&format!("{} {}", candidate.uploader, candidate.channel));
        if let Some(keyword) = NEGATIVE_KEYWORDS.iter().find(|k| lower.contains(**k)) {
            add(-300, format!("penalty_negative_kw({keyword})"));
        }
        if !self.base_title.is_empty() && text.contains(&self.base_title) {
            add(100, "base_title_match".into());
        } else if !self.title.is_empty() && matches_subsequence(&self.title, &text) {
            add(60, "title_fuzzy_match".into());
        } else {
            let matched = tokens(&self.base_title)
                .filter(|word| text.contains(word))
                .count() as i32;
            if matched > 0 {
                add(50 * matched, format!("partial_title_tokens({matched})"));
            } else {
                add(-300, "title_mismatch".into());
            }
        }
        let matched = self
            .artists
            .iter()
            .filter(|name| text.contains(*name) || publisher.contains(*name))
            .count();
        if matched > 0 && matched == self.artists.len() {
            add(100, "all_artists_match".into());
        } else if matched > 0 {
            add(
                50 * matched as i32,
                format!("partial_artist_match({matched}/{})", self.artists.len()),
            );
        }
        if !self.artist.is_empty()
            && !self.title.is_empty()
            && (text == format!("{} - {}", self.artist, self.title) || text == self.title)
        {
            add(60, "exact_full_match".into());
        }
        self.score_version(&text, &lower, &mut add);
        let is_topic = |name: &str| name.ends_with("- Topic");
        if is_topic(&candidate.uploader) || is_topic(&candidate.channel) {
            add(50, "official_topic_channel".into());
        } else if let Some(label) = RECORD_LABELS.iter().find(|l| publisher.contains(**l)) {
            add(40, format!("known_label({label})"));
        }
        if OFFICIAL_BADGES.iter().any(|badge| lower.contains(badge)) {
            add(30, "official_badge".into());
        }
        self.score_duration(candidate.duration, &mut add);
        (score, reasons.join(", "))
    }
    fn score_version(&self, text: &str, lower: &str, add: &mut impl FnMut(i32, String)) {
        let found = remixer(lower);
        match (&self.remixer, &found) {
            (Some(wanted), _) if text.contains(wanted.as_str()) => {
                add(150, format!("target_remix_match({wanted})"));
            }
            (Some(_), Some(other)) => add(-250, format!("different_remix_penalty({other})")),
            (Some(_), None) => add(-100, "missing_target_remix".into()),
            (None, Some(other)) if !self.artist.contains(other.as_str()) => {
                add(-100, format!("unrequested_remix({other})"));
            }
            (None, _) => {}
        }
        if self.extended {
            if lower.contains("extended") || lower.contains("club mix") {
                add(80, "extended_intent_match".into());
            }
            if lower.contains("radio") || lower.contains("short edit") {
                add(-150, "radio_penalty_on_extended_intent".into());
            }
        } else if self.radio {
            if lower.contains("radio") || lower.contains("edit") {
                add(80, "radio_intent_match".into());
            }
        } else {
            if let Some(version) = EXTENDED_VERSIONS.iter().find(|v| lower.contains(**v)) {
                add(50, format!("dj_version_bonus({version})"));
            }
            if RADIO_VERSIONS.iter().any(|v| lower.contains(v)) {
                add(-30, "radio_penalty".into());
            }
        }
    }
    fn score_duration(&self, seconds: f64, add: &mut impl FnMut(i32, String)) {
        if seconds < 90.0 {
            add(-400, "duration_teaser_disqualify(-400)".into());
        } else if seconds < 180.0 && self.radio {
            add(30, "duration_short_radio(+30)".into());
        } else if seconds < 180.0 {
            add(-50, "duration_short_penalty(-50)".into());
        } else if seconds < 270.0 {
            add(40, "duration_standard_single(+40)".into());
        } else if seconds <= 540.0 {
            let bonus = 120 + (seconds / 10.0) as i32;
            add(bonus, format!("duration_extended_sweetspot(+{bonus})"));
        } else if seconds <= 900.0 {
            let bonus = 60 + (seconds / 15.0) as i32;
            add(bonus, format!("duration_long_club(+{bonus})"));
        } else {
            add(-400, "duration_full_set_disqualify(-400)".into());
        }
    }
}

/// Removes duplicates and orders candidates best first.
pub fn rank(candidates: Vec<Candidate>, artist: &str, title: &str) -> Vec<Candidate> {
    let wanted = Wanted::new(artist, title);
    let mut result = deduplicate(candidates);
    for candidate in &mut result {
        (candidate.score, candidate.score_reason) = wanted.score(candidate);
    }
    result.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.source.cmp(&b.source))
            .then_with(|| a.url.cmp(&b.url))
    });
    result
}
