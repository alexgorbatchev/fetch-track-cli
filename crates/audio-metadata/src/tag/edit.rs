//! Native tag editing. Only the edited fields change: every other frame, comment
//! and atom stays, and an empty value removes its field.
use super::TagUpdate;
use crate::{Error, Result};
use lofty::{
    TextEncoding,
    aac::AacFile,
    config::{ParseOptions, WriteOptions},
    file::{AudioFile, FileType},
    flac::FlacFile,
    id3::v1::Id3v1Tag,
    id3::v2::{CommentFrame, Frame, FrameId, Id3v2Tag, TimestampFrame},
    iff::{
        aiff::{AiffFile, AiffTextChunks},
        wav::{RiffInfoList, WavFile},
    },
    mp4::{Atom, AtomData, AtomIdent, Ilst, Mp4File},
    mpeg::MpegFile,
    ogg::{OggPictureStorage, OpusFile, SpeexFile, VorbisFile, tag::VorbisComments},
    picture::{Picture, PictureType},
    probe::Probe,
    tag::{Accessor, Tag, TagType},
};
use std::{fs::File, io::Cursor, path::Path};

fn invalid(error: impl std::fmt::Display) -> Error {
    Error::Metadata(format!("writing tags: {error}"))
}

/// Edits the tags of the audio file at `path` in place.
pub(super) fn edit(path: &Path, edits: &TagUpdate) -> Result<()> {
    let kind = Probe::open(path)
        .map_err(invalid)?
        .guess_file_type()?
        .file_type()
        .ok_or_else(|| Error::Invalid("unsupported audio container".into()))?;
    let picture = edits
        .artwork
        .as_ref()
        .map(|bytes| {
            let mut picture = Picture::from_reader(&mut Cursor::new(bytes)).map_err(invalid)?;
            picture.set_pic_type(PictureType::CoverFront);
            Ok::<_, Error>(picture)
        })
        .transpose()?;
    let picture = picture.as_ref();
    let mut file = File::open(path)?;
    let options = ParseOptions::new();
    // Conversion splits TRACKNUMBER values such as `3/9`.
    let mut verbatim = options;
    verbatim.implicit_conversions(false);
    let mut save = WriteOptions::default();
    save.use_id3v23(true);
    let save = save.respect_read_only(false);
    macro_rules! read {
        ($kind:ty) => {
            read!($kind, options)
        };
        ($kind:ty, $options:expr) => {
            <$kind>::read_from(&mut file, $options).map_err(invalid)?
        };
    }
    macro_rules! vorbis {
        ($kind:ty) => {{
            let mut audio = read!($kind, verbatim);
            edit_vorbis(audio.vorbis_comments_mut(), edits, picture)?;
            audio.save_to_path(path, save).map_err(invalid)?;
        }};
    }
    match kind {
        FileType::Mpeg => {
            let mut audio = read!(MpegFile);
            let legacy = audio.remove_id3v1();
            let mut tag = match (audio.remove_id3v2(), &legacy) {
                (Some(tag), _) => tag,
                (None, Some(legacy)) => upgraded(legacy)?,
                (None, None) => Id3v2Tag::default(),
            };
            edit_id3(&mut tag, edits, picture)?;
            audio.set_id3v2(tag);
            if let Some(tag) = audio.ape_mut() {
                for (key, _) in
                    edits.named(["Title", "Artist", "Album", "Genre", "Year", "Comment"])
                {
                    tag.remove(key);
                }
            }
            audio.save_to_path(path, save).map_err(invalid)?;
            if legacy.is_some() {
                // A stale ID3v1 block would contradict the edited tag.
                TagType::Id3v1
                    .remove_from_path(path, save)
                    .map_err(invalid)?;
            }
        }
        FileType::Flac => {
            let mut audio = read!(FlacFile, verbatim);
            if let Some(tag) = audio.id3v2_mut() {
                edit_id3(tag, edits, None)?;
            }
            let mut tag = audio.remove_vorbis_comments().unwrap_or_default();
            edit_vorbis(&mut tag, edits, None)?;
            if let Some(picture) = picture {
                tag.remove_pictures();
                audio.remove_pictures();
                audio
                    .insert_picture(picture.clone(), None)
                    .map_err(invalid)?;
            }
            audio.set_vorbis_comments(tag);
            audio.save_to_path(path, save).map_err(invalid)?;
        }
        FileType::Vorbis => vorbis!(VorbisFile),
        FileType::Opus => vorbis!(OpusFile),
        FileType::Speex => vorbis!(SpeexFile),
        FileType::Mp4 => {
            let mut audio = read!(Mp4File);
            let mut tag = audio.remove_ilst().unwrap_or_default();
            edit_mp4(&mut tag, edits, picture);
            audio.set_ilst(tag);
            audio.save_to_path(path, save).map_err(invalid)?;
        }
        FileType::Wav => {
            let mut audio = read!(WavFile);
            let mut info = audio.remove_riff_info().unwrap_or_default();
            // Readers prefer ID3v2, so a new tag must hold the other values too.
            let tag = match audio.remove_id3v2() {
                None if picture.is_some() => {
                    let mut tag = Id3v2Tag::from(Tag::from(info.clone()));
                    if let Some(date) = info.get("ICRD") {
                        // A date ID3v2 cannot store stays in the list.
                        let _ = insert_date(&mut tag, date);
                    }
                    Some(tag)
                }
                tag => tag,
            };
            edit_riff(&mut info, edits);
            audio.set_riff_info(info);
            if let Some(mut tag) = tag {
                edit_id3(&mut tag, edits, picture)?;
                audio.set_id3v2(tag);
            }
            audio.save_to_path(path, save).map_err(invalid)?;
        }
        FileType::Aiff => {
            let mut audio = read!(AiffFile);
            let text = audio.text_chunks().cloned();
            let mut tag = match (audio.remove_id3v2(), text) {
                (Some(tag), _) => tag,
                (None, text) => text
                    .map(|text| Id3v2Tag::from(Tag::from(text)))
                    .unwrap_or_default(),
            };
            if let Some(text) = audio.text_chunks_mut() {
                edit_aiff(text, edits);
            }
            edit_id3(&mut tag, edits, picture)?;
            audio.set_id3v2(tag);
            audio.save_to_path(path, save).map_err(invalid)?;
        }
        FileType::Aac => {
            let mut audio = read!(AacFile);
            let mut tag = audio.remove_id3v2().unwrap_or_default();
            edit_id3(&mut tag, edits, picture)?;
            audio.set_id3v2(tag);
            audio.save_to_path(path, save).map_err(invalid)?;
        }
        _ => return Err(Error::Invalid("unsupported audio container".into())),
    }
    Ok(())
}

impl TagUpdate {
    /// The text edits with one format's name for each field, in field order.
    fn named<'a>(
        &'a self,
        names: [&'static str; 6],
    ) -> impl Iterator<Item = (&'static str, &'a str)> {
        names
            .into_iter()
            .zip([
                &self.title,
                &self.artist,
                &self.album,
                &self.genre,
                &self.date,
                &self.comment,
            ])
            .filter_map(|(name, value)| Some((name, value.as_deref()?)))
    }
}

/// The ID3v2 tag holding the values of an ID3v1 block, which it replaces.
fn upgraded(legacy: &Id3v1Tag) -> Result<Id3v2Tag> {
    let mut tag = Id3v2Tag::from(Tag::from(legacy.clone()));
    if let Some(year) = legacy.year.filter(|year| *year > 0) {
        insert_date(&mut tag, &format!("{year:04}"))?;
    }
    Ok(tag)
}
/// `set_date` stores text, which ID3v2.3 output does not convert.
fn insert_date(tag: &mut Id3v2Tag, date: &str) -> Result<()> {
    tag.insert(Frame::Timestamp(TimestampFrame::new(
        FrameId::Valid("TDRC".into()),
        TextEncoding::UTF8,
        date.parse().map_err(invalid)?,
    )));
    Ok(())
}

fn edit_id3(tag: &mut Id3v2Tag, edits: &TagUpdate, picture: Option<&Picture>) -> Result<()> {
    set_text(tag, edits);
    if let Some(value) = &edits.date {
        // ffmpeg stores the year as user text beside the date frame.
        tag.retain(|frame| {
            !matches!(frame.id().as_str(), "TDRC" | "TYER" | "TDAT") && !user_text(frame, "year")
        });
        if !value.is_empty() {
            insert_date(tag, value)?;
        }
    }
    if let Some(value) = &edits.comment {
        // ffmpeg stores comments as user text.
        tag.retain(|frame| {
            !matches!(frame, Frame::Comment(CommentFrame { description, .. }) if description.is_empty())
                && !user_text(frame, "comment")
        });
        if !value.is_empty() {
            tag.set_comment(value.clone());
        }
    }
    if let Some(picture) = picture {
        tag.retain(|frame| !matches!(frame, Frame::Picture(_)));
        tag.insert_picture(picture.clone());
    }
    Ok(())
}
fn user_text(frame: &Frame<'_>, name: &str) -> bool {
    matches!(frame, Frame::UserText(text) if text.description.eq_ignore_ascii_case(name))
}
/// Title, artist, album and genre, which every tag stores as one value.
fn set_text(tag: &mut impl Accessor, edits: &TagUpdate) {
    macro_rules! apply {
        ($field:ident, $set:ident, $remove:ident) => {
            match edits.$field.as_deref() {
                None => {}
                Some("") => tag.$remove(),
                Some(value) => tag.$set(value.to_owned()),
            }
        };
    }
    apply!(title, set_title, remove_title);
    apply!(artist, set_artist, remove_artist);
    apply!(album, set_album, remove_album);
    apply!(genre, set_genre, remove_genre);
}

fn edit_vorbis(
    tag: &mut VorbisComments,
    edits: &TagUpdate,
    picture: Option<&Picture>,
) -> Result<()> {
    for (key, value) in edits.named(["TITLE", "ARTIST", "ALBUM", "GENRE", "DATE", "COMMENT"]) {
        // ffmpeg stores comments as DESCRIPTION and a year beside the date.
        let twin = match key {
            "DATE" => "YEAR",
            "COMMENT" => "DESCRIPTION",
            _ => key,
        };
        // Lofty's native removal matches exact casing; Vorbis field names do not.
        let stored_keys: Vec<_> = tag
            .items()
            .filter(|(name, _)| name.eq_ignore_ascii_case(key) || name.eq_ignore_ascii_case(twin))
            .map(|(name, _)| name.to_owned())
            .collect();
        for name in stored_keys {
            tag.remove(&name).for_each(drop);
        }
        if !value.is_empty() {
            tag.push(key.into(), value.into());
        }
    }
    if let Some(picture) = picture {
        tag.remove_pictures();
        tag.insert_picture(picture.clone(), None).map_err(invalid)?;
    }
    Ok(())
}

fn edit_mp4(tag: &mut Ilst, edits: &TagUpdate, picture: Option<&Picture>) {
    set_text(tag, edits);
    for (ident, value) in [(*b"\xa9day", &edits.date), (*b"\xa9cmt", &edits.comment)] {
        let Some(value) = value else { continue };
        let ident = AtomIdent::Fourcc(ident);
        tag.remove(&ident).for_each(drop);
        if !value.is_empty() {
            tag.insert(Atom::new(ident, AtomData::UTF8(value.clone())));
        }
    }
    if let Some(picture) = picture {
        tag.remove_pictures();
        tag.insert_picture(picture.clone());
    }
}

fn edit_riff(tag: &mut RiffInfoList, edits: &TagUpdate) {
    for (key, value) in edits.named(["INAM", "IART", "IPRD", "IGNR", "ICRD", "ICMT"]) {
        tag.remove(key);
        if !value.is_empty() {
            tag.insert(key.into(), value.into());
        }
    }
}

/// The ID3v2 tag holds AIFF values; text chunks that were edited would contradict it.
fn edit_aiff(text: &mut AiffTextChunks, edits: &TagUpdate) {
    if edits.title.is_some() {
        text.name = None;
    }
    if edits.artist.is_some() {
        text.author = None;
    }
    if edits.comment.is_some() {
        text.annotations = None;
        text.comments = None;
    }
}
