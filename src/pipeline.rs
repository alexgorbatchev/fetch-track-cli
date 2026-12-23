use crate::{
    CancellationToken, Error, Result,
    candidate::{self, Candidate},
    progress::{Artifact, EnvelopeReporter, Event, MetadataInfo},
    quality::{self, Quality, Structure},
};
use audio_metadata::{
    cache::Cache,
    identity::{artists_related, clean_artist, titles_related},
    metadata::{Metadata, Resolver},
    process::{Tools, args},
};
use futures::{StreamExt, stream::FuturesUnordered};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Probe {
    pub title: String,
    pub artist: String,
    pub duration: f64,
    pub format: String,
    pub date: String,
    pub comment: String,
    pub codec: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Verification {
    pub metadata: Probe,
    pub structure: Structure,
    pub quality: Quality,
    pub status: String,
    #[serde(default)]
    pub recommendations: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JsonVerification {
    pub duration_seconds: f64,
    pub codec: String,
    pub bitrate_bps: u32,
    pub bandwidth_hz: u32,
    pub bandwidth_rating: String,
    pub min_bandwidth_hz: u32,
    #[serde(skip_serializing_if = "is_zero_u32")]
    pub min_bitrate_bps: u32,
    pub meets_minimum: bool,
    pub low_quality_reasons: Vec<String>,
    pub peak_dbfs: f64,
    pub rms_dbfs: f64,
    pub gain_offset_db: f64,
    pub status: String,
}
fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}
impl From<&Verification> for JsonVerification {
    fn from(v: &Verification) -> Self {
        Self {
            duration_seconds: v.metadata.duration,
            codec: v.quality.codec.clone(),
            bitrate_bps: v.quality.bitrate_bps,
            bandwidth_hz: v.quality.bandwidth_hz,
            bandwidth_rating: v.quality.bandwidth_rating.clone(),
            min_bandwidth_hz: v.quality.min_bandwidth_hz,
            min_bitrate_bps: v.quality.min_bitrate_bps,
            meets_minimum: v.quality.meets_minimum,
            low_quality_reasons: v.quality.low_quality_reasons.clone(),
            peak_dbfs: v.quality.peak_dbfs,
            rms_dbfs: v.quality.rms_dbfs,
            gain_offset_db: v.quality.suggested_gain_db,
            status: v.status.clone(),
        }
    }
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct JsonMetadata {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub artist: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub album: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub year: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub cover_art_url: String,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct JsonExecutionResult {
    pub target: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub candidate_count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub candidates: Vec<Candidate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_candidate: Option<Candidate>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub output_file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verification: Option<JsonVerification>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<JsonMetadata>,
}
fn is_zero_usize(v: &usize) -> bool {
    *v == 0
}

#[derive(Clone, Debug)]
pub struct AcquireDetail {
    pub artifact: Artifact,
    pub candidates: Vec<Candidate>,
    pub selected_candidate: Option<Candidate>,
    pub verification: Option<Verification>,
    pub metadata: Option<Metadata>,
}

pub struct Options {
    pub out_dir: PathBuf,
    pub sources: Vec<String>,
    pub skip_verify: bool,
    pub skip_metadata: bool,
    pub interactive: bool,
    pub agent: bool,
    pub verbose: bool,
    pub min_bandwidth_hz: u32,
    pub list_candidates: bool,
    pub candidate_url: Option<String>,
    /// Reject query downloads recognized as another recording.
    pub confirm_fingerprint: bool,
    /// Prefix diagnostics with the time elapsed since this instant.
    pub debug_since: Option<Instant>,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            out_dir: PathBuf::from("."),
            sources: vec!["youtube".into(), "soundcloud".into()],
            skip_verify: false,
            skip_metadata: false,
            interactive: false,
            agent: false,
            verbose: false,
            min_bandwidth_hz: quality::DEFAULT_MIN_BANDWIDTH_HZ,
            list_candidates: false,
            candidate_url: None,
            confirm_fingerprint: true,
            debug_since: None,
        }
    }
}
pub struct Pipeline {
    pub tools: Tools,
    pub cache: Cache,
    pub resolver: Resolver,
    pub reporter: EnvelopeReporter,
    /// yt-dlp JavaScript runtime: `auto`, `none`, or an engine name.
    pub js_runtime: String,
}
fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_owned()
}
mod media;
mod sources;
impl Pipeline {
    pub async fn acquire(
        &self,
        input: &str,
        options: &Options,
        token: &CancellationToken,
    ) -> Result<Artifact> {
        Ok(self.acquire_detailed(input, options, token).await?.artifact)
    }
    pub async fn acquire_detailed(
        &self,
        input: &str,
        options: &Options,
        token: &CancellationToken,
    ) -> Result<AcquireDetail> {
        let human = crate::progress::HumanProgress::new(options.agent, options.diagnostics());
        self.phase("search", 2, options, &human, token).await?;
        let wanted = self.identify_input(input, options, token).await?;
        let candidates = self.candidates(&wanted, options, token).await?;
        if options.list_candidates {
            return Ok(AcquireDetail {
                artifact: Artifact::default(),
                candidates,
                selected_candidate: None,
                verification: None,
                metadata: None,
            });
        }
        for candidate in &candidates {
            let mut e = Event::new("candidate_found", "search");
            e.candidate = Some(candidate.into());
            self.reporter.emit(e, token).await?;
            options.diagnose(&format!(
                "candidate: {} [{} {:.0}s] score={}",
                candidate.title, candidate.source, candidate.duration, candidate.score
            ));
        }
        let mut selected_candidate = select(&candidates, &wanted, options)?;
        if let Some(selected) = &selected_candidate {
            let mut e = Event::new("candidate_selected", "search");
            e.candidate = Some(selected.into());
            self.reporter.emit(e, token).await?;
        }

        std::fs::create_dir_all(&options.out_dir)?;
        let tmp = Temporary::new(&options.out_dir)?;
        self.phase("download", 3, options, &human, token).await?;
        // Only a ranked choice may be replaced by the next best candidate.
        let replaceable = wanted.url.is_none() && !options.interactive;
        let mut attempts: Vec<Candidate> = selected_candidate.iter().cloned().collect();
        if replaceable {
            attempts.extend(
                candidates
                    .iter()
                    .filter(|c| selected_candidate.as_ref().is_none_or(|s| s.url != c.url))
                    .cloned(),
            );
        }
        if attempts.is_empty() {
            let url = wanted.url.clone().ok_or(Error::NoCandidate)?;
            attempts.push(Candidate {
                title: wanted.title.clone(),
                url,
                ..Default::default()
            });
        }
        let (staged, used) = self
            .download_first(&attempts, &wanted, tmp.path(), options, token)
            .await?;
        let target = used.url.clone();
        if selected_candidate.is_some() {
            selected_candidate = Some(used);
        }
        let downloaded = audio_metadata::tag::clean_output(&staged, &options.out_dir)?;

        let mut result = Artifact::default();
        let mut verification = None;
        if !options.skip_verify {
            self.phase("verify", 4, options, &human, token).await?;
            match self
                .verify_file_with_minimum(&downloaded, options.min_bandwidth_hz, token)
                .await
            {
                Ok(v) => {
                    result.duration_seconds = v.metadata.duration;
                    result.bandwidth_hz = v.quality.bandwidth_hz;
                    result.bandwidth_rating = v.quality.bandwidth_rating.clone();
                    result.suggested_gain_db = v.quality.suggested_gain_db;
                    result.status = v.status.clone();
                    result.codec = v.quality.codec.clone();
                    result.bitrate_bps = v.quality.bitrate_bps;
                    result.meets_minimum = Some(v.quality.meets_minimum);
                    result.low_quality_reasons = v.quality.low_quality_reasons.clone();
                    verification = Some(v);
                }
                Err(Error::Cancelled) => return Err(Error::Cancelled),
                Err(e) => options.warn(&format!("verification: {e}"))?,
            }
        }
        let mut metadata = None;
        let mut final_path = downloaded.clone();
        if !options.skip_metadata {
            self.phase("metadata", 5, options, &human, token).await?;
            let (found, path) = self
                .enrich(&downloaded, &wanted, &target, options, token)
                .await?;
            result.source = found.provider.clone();
            result.title = found.title.clone();
            result.artist = found.artist.clone();
            result.album = found.album.clone();
            result.release_year = found.release_year();
            final_path = path;
            metadata = Some(found);
        }
        result.path = plain_path(&final_path);
        let mut event = Event::new("complete", "complete");
        event.step = Some(5);
        event.total_steps = Some(5);
        event.message = "track acquisition complete".into();
        event.result = Some(result.clone());
        self.reporter.emit(event, token).await?;
        Ok(AcquireDetail {
            artifact: result,
            candidates,
            selected_candidate,
            verification,
            metadata,
        })
    }
    /// Reads the recording the caller asks for from a query or the URL's metadata.
    async fn identify_input(
        &self,
        input: &str,
        options: &Options,
        token: &CancellationToken,
    ) -> Result<Wanted> {
        let Some(url) = crate::source_url(input).map(|url| url.to_string()) else {
            let (artist, title) = crate::split_query(input);
            return Ok(Wanted {
                query: input.into(),
                artist: artist.into(),
                title: title.into(),
                url: None,
                direct: None,
            });
        };
        let mut wanted = Wanted {
            query: input.into(),
            artist: String::new(),
            title: String::new(),
            url: Some(url.clone()),
            direct: None,
        };
        match self.probe_url(&url, token).await {
            Ok(probe) => {
                let (artist, title) = crate::split_query(&probe.title);
                wanted.artist = clean_artist(if artist.is_empty() {
                    &probe.artist
                } else {
                    artist
                })
                .into();
                wanted.title = title.into();
                wanted.query = probe.title.clone();
                wanted.direct = Some(Candidate {
                    id: "direct_url".into(),
                    title: probe.title,
                    duration: probe.duration,
                    source: "direct_url".into(),
                    url,
                    ..Default::default()
                });
            }
            Err(Error::Cancelled) => return Err(Error::Cancelled),
            Err(e) => options.warn(&format!("URL metadata: {e}"))?,
        }
        Ok(wanted)
    }
    /// The ranked choices. A URL names its recording, so other uploads are
    /// searched for only when the caller chooses among candidates.
    async fn candidates(
        &self,
        wanted: &Wanted,
        options: &Options,
        token: &CancellationToken,
    ) -> Result<Vec<Candidate>> {
        let mut candidates: Vec<Candidate> = wanted.direct.iter().cloned().collect();
        let choosing =
            options.list_candidates || options.interactive || options.candidate_url.is_some();
        let searchable = wanted.url.is_none() || (choosing && wanted.direct.is_some());
        if searchable {
            match self
                .search(
                    &options.sources,
                    &wanted.query,
                    &wanted.artist,
                    &wanted.title,
                    token,
                )
                .await
            {
                Ok(found) => candidates.extend(found),
                Err(Error::Cancelled) => return Err(Error::Cancelled),
                Err(e) if wanted.url.is_none() => return Err(e),
                Err(e) => options.warn(&format!("search: {e}"))?,
            }
        }
        let mut candidates = candidate::rank(candidates, &wanted.artist, &wanted.title);
        if let Some(url) = options.candidate_url.as_deref().map(str::trim)
            && !url.is_empty()
            && !options.list_candidates
        {
            candidates.retain(|c| c.url == url);
            if candidates.is_empty() {
                return Err(Error::Invalid(format!(
                    "selected candidate is no longer available: {url}"
                )));
            }
        }
        Ok(candidates)
    }
    /// Downloads the first candidate that can be downloaded and, for queries,
    /// is not recognized as another recording.
    async fn download_first(
        &self,
        attempts: &[Candidate],
        wanted: &Wanted,
        staging: &Path,
        options: &Options,
        token: &CancellationToken,
    ) -> Result<(PathBuf, Candidate)> {
        let mut last = Error::NoCandidate;
        for (index, candidate) in attempts.iter().enumerate() {
            if index > 0 {
                options.diagnose(&format!(
                    "trying candidate {}: {} [{}]",
                    index + 1,
                    candidate.title,
                    candidate.source
                ));
            }
            let directory = staging.join(index.to_string());
            let path = match self.download(&candidate.url, &directory, token).await {
                Ok(path) => path,
                Err(Error::Cancelled) => return Err(Error::Cancelled),
                Err(e) => {
                    last = e;
                    continue;
                }
            };
            if options.confirm_fingerprint
                && wanted.url.is_none()
                && let Some(reason) = self.mismatch(&path, wanted, token).await?
            {
                options.warn(&reason)?;
                last = Error::Metadata(format!(
                    "acoustic fingerprint confirmation failed across candidates: {reason}"
                ));
                std::fs::remove_dir_all(&directory)?;
                continue;
            }
            return Ok((path, candidate.clone()));
        }
        Err(last)
    }
    /// Why recognition says the audio is another recording, if it does.
    async fn mismatch(
        &self,
        path: &Path,
        wanted: &Wanted,
        token: &CancellationToken,
    ) -> Result<Option<String>> {
        let found = self.resolver.identify(path, token, |_| true).await?;
        Ok(found
            .metadata
            .filter(|m| {
                !artists_related(&m.artist, &wanted.artist)
                    || !titles_related(&m.title, &wanted.title)
            })
            .map(|m| {
                format!(
                    "identified as \"{} - {}\" ({})",
                    m.artist, m.title, m.provider
                )
            }))
    }
    /// Resolves metadata and publishes the tagged file. A failed tag write
    /// keeps the downloaded master.
    async fn enrich(
        &self,
        downloaded: &Path,
        wanted: &Wanted,
        source_url: &str,
        options: &Options,
        token: &CancellationToken,
    ) -> Result<(Metadata, PathBuf)> {
        let raw = downloaded.file_stem().unwrap_or_default().to_string_lossy();
        let (stem_artist, stem_title) = crate::split_query(&raw);
        let artist = if wanted.artist.is_empty() {
            stem_artist
        } else {
            &wanted.artist
        };
        let title = if wanted.title.is_empty() || (wanted.url.is_none() && !stem_title.is_empty()) {
            stem_title
        } else {
            &wanted.title
        };
        let query = if artist.is_empty() || title.is_empty() {
            raw.to_string()
        } else {
            format!("{artist} {title}")
        };
        let mut metadata = self
            .resolver
            .resolve(downloaded, &query, artist, title, token)
            .await?;
        metadata.title = preserve_version(&wanted.query, &metadata.title);
        metadata.audio_source_url = source_url.into();
        metadata.fetched_at = chrono::Utc::now();
        options.diagnose(&format!(
            "metadata: {} | {} - {} | {}",
            metadata.provider, metadata.artist, metadata.title, metadata.release_date
        ));
        let mut event = Event::tagging("metadata_found", "identify", 0.0);
        event.metadata = Some(serde_json::to_value(MetadataInfo::from(&metadata))?);
        self.reporter.emit(event, token).await?;
        let mut art = None;
        if !metadata.cover_url.is_empty() {
            match self.resolver.artwork(&metadata.cover_url, token).await {
                Ok(bytes) => {
                    art = Some(bytes);
                    let event = Event::tagging("artwork_downloaded", "artwork", 0.5);
                    self.reporter.emit(event, token).await?;
                }
                Err(audio_metadata::Error::Cancelled) => return Err(Error::Cancelled),
                Err(e) => options.warn(&format!("artwork: {e}"))?,
            }
        }
        let tagged = match audio_metadata::tag::apply(
            downloaded,
            &metadata,
            &options.out_dir,
            art.as_deref(),
            token,
        ) {
            Ok(path) => path,
            Err(audio_metadata::Error::Cancelled) => return Err(Error::Cancelled),
            Err(e) => {
                options.warn(&format!("tagging: {e}"))?;
                return Ok((metadata, downloaded.to_owned()));
            }
        };
        if tagged != downloaded
            && let Err(e) = std::fs::remove_file(downloaded)
        {
            options.warn(&format!("removing the untagged download: {e}"))?;
        }
        let mut event = Event::tagging("tagged", "complete", 1.0);
        event.result = Some(Artifact {
            source: metadata.provider.clone(),
            path: plain_path(&tagged),
            title: metadata.title.clone(),
            artist: metadata.artist.clone(),
            album: metadata.album.clone(),
            release_year: metadata.release_year(),
            status: "ok".into(),
            ..Default::default()
        });
        self.reporter.emit(event, token).await?;
        Ok((metadata, tagged))
    }
    async fn phase(
        &self,
        phase: &str,
        step: u8,
        options: &Options,
        human: &crate::progress::HumanProgress,
        token: &CancellationToken,
    ) -> Result<()> {
        self.reporter.emit(Event::phase(phase, step), token).await?;
        human.phase(phase);
        options.diagnose(&format!("{phase}..."));
        Ok(())
    }
}

impl Options {
    fn diagnostics(&self) -> bool {
        self.verbose || self.debug_since.is_some()
    }
    fn elapsed(&self) -> String {
        self.debug_since
            .map(|start| format!("[{}ms] ", start.elapsed().as_millis()))
            .unwrap_or_default()
    }
    /// Prints a diagnostic in verbose and debug modes.
    pub fn diagnose(&self, message: &str) {
        if self.diagnostics() {
            eprintln!(
                "{}{}",
                self.elapsed(),
                cli_command_kit::display_message(message)
            );
        }
    }
    fn warn(&self, message: &str) -> Result<()> {
        use std::io::Write;
        writeln!(
            std::io::stderr(),
            "{}WARN: {}",
            self.elapsed(),
            cli_command_kit::display_message(message)
        )?;
        Ok(())
    }
}

/// The recording the caller asked for.
struct Wanted {
    query: String,
    artist: String,
    title: String,
    /// The URL given instead of a query.
    url: Option<String>,
    /// The URL as a candidate, when its metadata could be read.
    direct: Option<Candidate>,
}

/// The default choice: the given URL, or the best ranked candidate.
fn select(
    candidates: &[Candidate],
    wanted: &Wanted,
    options: &Options,
) -> Result<Option<Candidate>> {
    if candidates.is_empty() {
        return Ok(None);
    }
    let preferred = wanted
        .direct
        .as_ref()
        .and_then(|direct| candidates.iter().position(|c| c.url == direct.url))
        .unwrap_or(0);
    let index = if options.interactive && !options.agent {
        if !std::io::IsTerminal::is_terminal(&std::io::stdin()) {
            return Err(Error::Invalid(
                "interactive selection requires a terminal".into(),
            ));
        }
        let labels: Vec<_> = candidates
            .iter()
            .map(|c| {
                format!(
                    "{} [{} {:.0}s] score={}",
                    c.title, c.source, c.duration, c.score
                )
            })
            .collect();
        dialoguer::Select::new()
            .with_prompt("Select track")
            .items(&labels)
            .default(preferred)
            .interact_opt()
            .map_err(|e| Error::Invalid(e.to_string()))?
            .ok_or(Error::Cancelled)?
    } else {
        preferred
    };
    Ok(Some(candidates[index].clone()))
}

/// Keeps version tags such as Instrumental that a metadata service dropped.
pub fn preserve_version(source: &str, title: &str) -> String {
    static VERSION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)\b(instrumental|acapella|a cappella|vip|dub mix|dub|extended mix|club mix)\b",
        )
        .expect("valid version pattern")
    });
    let mut title = title.to_owned();
    for found in VERSION.find_iter(source) {
        let tag = found.as_str().to_lowercase();
        if title.is_empty() || title.to_lowercase().contains(&tag) {
            continue;
        }
        let label = if tag == "vip" {
            "VIP".to_owned()
        } else {
            tag.split(' ')
                .map(|word| word[..1].to_uppercase() + &word[1..])
                .collect::<Vec<_>>()
                .join(" ")
        };
        title = format!("{title} ({label})");
    }
    title
}

/// A path other programs can open: not home-folded, without a leading `./`.
fn plain_path(path: &Path) -> String {
    path.strip_prefix(".")
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

pub struct Temporary {
    directory: Option<tempfile::TempDir>,
    root: PathBuf,
    created_root: bool,
}
impl Temporary {
    pub fn new(parent: &Path) -> Result<Self> {
        let root = parent.join(".tmp");
        let created_root = match std::fs::create_dir(&root) {
            Ok(()) => true,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => false,
            Err(e) => return Err(e.into()),
        };
        let directory = tempfile::Builder::new()
            .prefix("fetch-track-")
            .tempdir_in(&root)?;
        Ok(Self {
            directory: Some(directory),
            root,
            created_root,
        })
    }
    pub fn path(&self) -> &Path {
        self.directory
            .as_ref()
            .expect("temporary directory alive")
            .path()
    }
}
impl Drop for Temporary {
    fn drop(&mut self) {
        drop(self.directory.take());
        if self.created_root {
            let _ = std::fs::remove_dir(&self.root);
        }
    }
}
