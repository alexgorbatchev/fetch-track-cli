//! Audio recognition, bounded subprocesses and atomic native tag editing.
pub mod cache;
pub mod identity;
pub mod inspect;
pub mod metadata;
pub mod process;
pub mod tag;

pub use tokio_util::sync::CancellationToken;
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("cancelled")]
    Cancelled,
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Process(String),
    #[error("{0}")]
    Metadata(String),
    /// A provider answered and does not know the recording.
    #[error("{0}")]
    NoMatch(String),
    /// A provider refuses this application, so trying again cannot help.
    #[error("{0}")]
    Refused(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Http(#[from] reqwest::Error),
}
impl Error {
    /// Whether a provider lookup ended without an answer that trying again
    /// could supply.
    pub fn is_unanswered(&self) -> bool {
        !matches!(self, Self::NoMatch(_) | Self::Refused(_))
    }
}
pub type Result<T> = std::result::Result<T, Error>;

pub fn check_cancel(token: &CancellationToken) -> Result<()> {
    if token.is_cancelled() {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}
