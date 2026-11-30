use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
pub fn normalize(text: &str) -> String {
    text.to_lowercase()
        .replace('ё', "е")
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .nfc()
        .collect()
}

/// Words of at least three bytes, so a single CJK character counts as a word.
pub fn tokens(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.len() >= 3)
}

/// Whether `text` contains `wanted` or spells its characters in order.
pub fn matches_subsequence(wanted: &str, text: &str) -> bool {
    if text.contains(wanted) {
        return true;
    }
    let mut remaining = wanted.chars();
    let mut next = remaining.next();
    for c in text.chars() {
        if next == Some(c) {
            next = remaining.next();
        }
    }
    next.is_none()
}

/// An uploader name without the suffix of YouTube's generated artist channels.
pub fn clean_artist(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed
        .strip_suffix(" - Topic")
        .or_else(|| trimmed.strip_suffix(" - topic"))
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(trimmed)
}

const ARTIST_JOINERS: [&str; 6] = ["and", "the", "feat", "featuring", "with", "vs"];

/// Whether a recognized artist can be the expected one. Credits are written
/// differently between services, so sharing one name is enough; an unknown
/// artist on either side proves nothing.
pub fn artists_related(actual: &str, expected: &str) -> bool {
    let actual = normalize(clean_artist(actual));
    let expected = normalize(clean_artist(expected));
    if actual.is_empty()
        || expected.is_empty()
        || actual.contains(&expected)
        || expected.contains(&actual)
    {
        return true;
    }
    let names: Vec<&str> = tokens(&actual).collect();
    tokens(&expected).any(|name| !ARTIST_JOINERS.contains(&name) && names.contains(&name))
}

/// Whether a recognized title can be the expected one, ignoring bracketed
/// version descriptions and differences in wording.
pub fn titles_related(actual: &str, expected: &str) -> bool {
    let actual = normalize(actual.trim());
    let expected = normalize(expected.trim());
    let base = match expected.find(['(', '[']) {
        Some(index) if index > 0 => expected[..index].trim(),
        _ => expected.as_str(),
    };
    if actual.is_empty() || base.is_empty() {
        return true;
    }
    actual.contains(base)
        || base.contains(&actual)
        || expected.contains(&actual)
        || matches_subsequence(&expected, &actual)
        || tokens(base).any(|word| actual.contains(word))
}
