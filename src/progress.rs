use crate::candidate::Candidate;
use chrono::{DateTime, Utc};
use cli_event_stream::{CancellationToken, Reporter};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Mutex;

pub struct HumanProgress(Option<indicatif::ProgressBar>);
impl HumanProgress {
    pub fn new(agent: bool, verbose: bool) -> Self {
        let bar = (!agent && !verbose).then(|| {
            let bar = indicatif::ProgressBar::new_spinner();
            bar.set_style(
                indicatif::ProgressStyle::with_template("{spinner} {msg}")
                    .expect("valid progress template")
                    .tick_strings(&["-", "\\", "|", "/"]),
            );
            bar.enable_steady_tick(std::time::Duration::from_millis(100));
            bar
        });
        Self(bar)
    }
    pub fn phase(&self, message: &str) {
        if let Some(bar) = &self.0 {
            bar.set_message(message.to_owned());
        }
    }
}
impl Drop for HumanProgress {
    fn drop(&mut self) {
        if let Some(bar) = &self.0 {
            bar.finish_and_clear();
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Artifact {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub artist: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub album: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub release_year: String,
    #[serde(default)]
    pub duration_seconds: f64,
    #[serde(default)]
    pub bandwidth_hz: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bandwidth_rating: String,
    #[serde(default)]
    pub suggested_gain_db: f64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub status: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub codec: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub bitrate_bps: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meets_minimum: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub low_quality_reasons: Vec<String>,
}

/// Resolved metadata as carried by `metadata_found`.
#[derive(Clone, Debug, Serialize)]
pub struct MetadataInfo {
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub album: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub genre: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub release_date: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub release_year: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub cover_art_url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub source: String,
}
impl From<&audio_metadata::metadata::Metadata> for MetadataInfo {
    fn from(m: &audio_metadata::metadata::Metadata) -> Self {
        Self {
            title: m.title.clone(),
            artist: m.artist.clone(),
            album: m.album.clone(),
            genre: m.genre.clone(),
            release_date: m.release_date.clone(),
            release_year: m.release_year(),
            cover_art_url: m.cover_url.clone(),
            source: m.provider.clone(),
        }
    }
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CandidateInfo {
    pub id: String,
    pub title: String,
    pub source: String,
    pub duration_seconds: f64,
    pub score: i32,
    pub url: String,
}
impl From<&Candidate> for CandidateInfo {
    fn from(c: &Candidate) -> Self {
        Self {
            id: c.id.clone(),
            title: c.title.clone(),
            source: c.source.clone(),
            duration_seconds: c.duration,
            score: c.score,
            url: c.url.clone(),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Event {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub job_id: String,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub sequence: u64,
    pub timestamp: DateTime<Utc>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub phase: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub subphase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_steps: Option<u8>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub candidate: Option<CandidateInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Artifact>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

impl Event {
    pub fn new(kind: &str, phase: &str) -> Self {
        Self {
            job_id: String::new(),
            sequence: 0,
            timestamp: Utc::now(),
            kind: kind.into(),
            phase: phase.into(),
            subphase: String::new(),
            step: None,
            total_steps: None,
            message: String::new(),
            percent: None,
            candidate: None,
            metadata: None,
            result: None,
            error: String::new(),
        }
    }
    pub fn phase(phase: &str, step: u8) -> Self {
        let mut e = Self::new("phase_start", phase);
        e.step = Some(step);
        e.total_steps = Some(5);
        e.message = match phase {
            "search" => "searching sources",
            "download" => "downloading audio stream",
            "verify" => "running audio quality & spectrum inspection",
            "metadata" => "enriching metadata & cover art",
            _ => "",
        }
        .into();
        e
    }
    /// An event of the tagging work inside the metadata phase, `fraction` of
    /// the way through it.
    pub fn tagging(kind: &str, subphase: &str, fraction: f64) -> Self {
        // Reserve final completion for the acquisition's own complete event.
        const START: f64 = 80.0;
        const END: f64 = 99.0;
        let mut e = Self::new(kind, "metadata");
        e.subphase = subphase.into();
        e.step = Some(5);
        e.total_steps = Some(5);
        e.percent = Some(START + fraction.clamp(0.0, 1.0) * (END - START));
        e
    }
}

#[derive(Default)]
struct EnvelopeState {
    job_id: String,
    sequence: u64,
    percent: f64,
    phase: String,
}

#[derive(Clone, Default)]
pub struct EnvelopeReporter {
    inner: Reporter,
    state: Arc<Mutex<EnvelopeState>>,
}

impl EnvelopeReporter {
    pub fn new(inner: Reporter, job_id: impl Into<String>) -> Self {
        Self {
            inner,
            state: Arc::new(Mutex::new(EnvelopeState {
                job_id: job_id.into(),
                sequence: 0,
                ..Default::default()
            })),
        }
    }
    /// The phase started last, or empty before the first one.
    pub async fn phase(&self) -> String {
        self.state.lock().await.phase.clone()
    }
    /// Emits in sequence order; an event that fails to send advances nothing.
    pub async fn emit(&self, mut event: Event, token: &CancellationToken) -> crate::Result<()> {
        let mut state = self.state.lock().await;
        if state.job_id.is_empty() {
            state.job_id = uuid::Uuid::new_v4().simple().to_string();
        }
        event.job_id = state.job_id.clone();
        event.sequence = state.sequence + 1;
        let percent = completion(&event, state.percent);
        event.percent = Some(percent);
        let phase = (event.kind == "phase_start").then(|| event.phase.clone());
        self.inner.emit(event, token).await?;
        state.sequence += 1;
        state.percent = percent;
        if let Some(phase) = phase {
            state.phase = phase;
        }
        Ok(())
    }
}

/// Overall completion measures pipeline milestones and never decreases.
fn completion(event: &Event, reached: f64) -> f64 {
    const COMPLETE: f64 = 100.0;
    if event.kind == "complete" {
        return COMPLETE;
    }
    let mut percent = event.percent.filter(|p| p.is_finite()).unwrap_or(reached);
    if event.kind == "phase_start"
        && let (Some(step), Some(total)) = (event.step, event.total_steps)
        && step > 0
        && step <= total
    {
        percent = percent.max(COMPLETE * f64::from(step - 1) / f64::from(total));
    }
    percent.clamp(reached, COMPLETE)
}
