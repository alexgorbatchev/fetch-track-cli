mod edit;
use crate::{CancellationToken, Error, Result, metadata::Metadata};
use std::{
    io::Cursor,
    path::{Path, PathBuf},
};
use unicode_normalization::UnicodeNormalization;

pub fn clean_filename(raw: &str) -> String {
    let mut bracket = 0;
    let mut result = String::new();
    for c in raw.nfc() {
        match c {
            '[' => bracket += 1,
            ']' => bracket = (bracket - 1).max(0),
            _ if bracket > 0 => {}
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => result.push(' '),
            c if c.is_control() => {}
            _ => result.push(c),
        }
    }
    let result = result
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches([' ', '.'])
        .to_owned();
    if result.is_empty() {
        "Unknown Track".into()
    } else {
        result
    }
}

pub fn square_art(bytes: &[u8]) -> Result<Vec<u8>> {
    use image::{ImageReader, Limits, imageops::FilterType};
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| Error::Metadata(e.to_string()))?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(16000);
    limits.max_image_height = Some(16000);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|e| Error::Metadata(e.to_string()))?
        .resize_to_fill(1400, 1400, FilterType::Lanczos3);
    let mut out = Cursor::new(Vec::new());
    image
        .write_to(&mut out, image::ImageFormat::Jpeg)
        .map_err(|e| Error::Metadata(e.to_string()))?;
    Ok(out.into_inner())
}

/// A partial update: `None` keeps a field and an empty value clears it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TagUpdate {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub genre: Option<String>,
    pub date: Option<String>,
    pub comment: Option<String>,
    /// Encoded cover, embedded as it is, that replaces every embedded picture.
    pub artwork: Option<Vec<u8>>,
}

/// Atomically write a tagged copy, rejecting an unrelated existing destination.
pub fn write(
    source: &Path,
    target: &Path,
    update: &TagUpdate,
    token: &CancellationToken,
) -> Result<PathBuf> {
    crate::check_cancel(token)?;
    let out_dir = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    std::fs::create_dir_all(out_dir)?;
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| format!(".{ext}"))
        .unwrap_or_default();
    let same = source == target
        || (target.exists() && std::fs::canonicalize(source)? == std::fs::canonicalize(target)?);
    if target.exists() && !same {
        return Err(Error::Invalid(format!(
            "destination already exists: {}",
            target.display()
        )));
    }
    let mut staged = tempfile::Builder::new()
        .prefix(".audio-metadata-")
        .suffix(&ext)
        .tempfile_in(out_dir)?;
    let mut input = std::fs::File::open(source)?;
    use std::io::{Read, Write};
    let mut buffer = [0; 65536];
    loop {
        crate::check_cancel(token)?;
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        staged.write_all(&buffer[..count])?;
    }
    staged.flush()?;
    edit::edit(staged.path(), update)?;
    // A temporary file is private; the result keeps the source's permissions.
    staged
        .as_file()
        .set_permissions(input.metadata()?.permissions())?;
    staged.as_file().sync_all()?;
    crate::check_cancel(token)?;
    if same {
        staged.persist(target).map_err(|e| e.error)?;
    } else {
        staged.persist_noclobber(target).map_err(|e| e.error)?;
    }
    Ok(target.to_owned())
}

/// The destination's name, then numbered alternatives for when it is taken.
fn alternatives<'a>(
    out_dir: &'a Path,
    stem: &'a str,
    ext: &'a str,
) -> impl Iterator<Item = PathBuf> + 'a {
    const LIMIT: usize = 1000;
    std::iter::once(out_dir.join(format!("{stem}.{ext}")))
        .chain((1..LIMIT).map(move |n| out_dir.join(format!("{stem} ({n}).{ext}"))))
}
fn same_file(a: &Path, b: &Path) -> bool {
    a == b
        || matches!(
            (std::fs::canonicalize(a), std::fs::canonicalize(b)),
            (Ok(a), Ok(b)) if a == b
        )
}
fn no_free_name(out_dir: &Path, stem: &str) -> Error {
    Error::Invalid(format!(
        "no free name for {stem:?} in {}",
        out_dir.display()
    ))
}

/// Stage a complete tagged copy next to its destination, numbering its name when
/// another file has it. Source audio remains intact on failure.
pub fn apply(
    source: &Path,
    metadata: &Metadata,
    out_dir: &Path,
    art: Option<&[u8]>,
    token: &CancellationToken,
) -> Result<PathBuf> {
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .ok_or_else(|| Error::Invalid("audio file has no extension".into()))?;
    let stem = if metadata.artist.is_empty() {
        metadata.title.clone()
    } else {
        format!("{} - {}", metadata.artist, metadata.title)
    };
    let stem = clean_filename(&stem);
    let update = TagUpdate {
        title: Some(metadata.title.clone()),
        artist: Some(metadata.artist.clone()),
        album: (!metadata.album.is_empty()).then(|| metadata.album.clone()),
        genre: (!metadata.genre.is_empty()).then(|| metadata.genre.clone()),
        date: (!metadata.release_date.is_empty()).then(|| metadata.release_date.clone()),
        comment: Some(format!(
            "Source: {} | Metadata: {} | Fetched: {}",
            metadata.audio_source_url,
            metadata.provider,
            metadata.fetched_at.format("%Y-%m-%d")
        )),
        artwork: art.map(square_art).transpose()?,
    };
    for target in alternatives(out_dir, &stem, ext) {
        if target.exists() && !same_file(source, &target) {
            continue;
        }
        match write(source, &target, &update, token) {
            // Another process took the name after the check.
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            result => return result,
        }
    }
    Err(no_free_name(out_dir, &stem))
}

/// Publish a copy under its cleaned name, numbering the name when it is taken.
pub fn clean_output(source: &Path, out_dir: &Path) -> Result<PathBuf> {
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown Track");
    let ext = source
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("audio");
    let stem = clean_filename(stem);
    if source == out_dir.join(format!("{stem}.{ext}")) {
        return Ok(source.to_owned());
    }
    let mut staged = tempfile::NamedTempFile::new_in(out_dir)?;
    let mut input = std::fs::File::open(source)?;
    std::io::copy(&mut input, &mut staged)?;
    staged
        .as_file()
        .set_permissions(input.metadata()?.permissions())?;
    staged.as_file().sync_all()?;
    for target in alternatives(out_dir, &stem, ext) {
        match staged.persist_noclobber(&target) {
            Ok(_) => return Ok(target),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                staged = error.file;
            }
            Err(error) => return Err(error.error.into()),
        }
    }
    Err(no_free_name(out_dir, &stem))
}
