//! Tag edits in every supported container.
#![cfg(unix)]
use audio_metadata::{
    CancellationToken, Error, Result,
    inspect::{Inspection, inspect},
    process::Tools,
    tag::{self, TagUpdate},
};
use std::{path::Path, process::Command};

fn temp() -> tempfile::TempDir {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join(".tmp");
    std::fs::create_dir_all(&root).unwrap();
    tempfile::tempdir_in(root).unwrap()
}
fn tools() -> Tools {
    Tools::new(
        std::env::var_os("PATH").unwrap(),
        std::env::current_dir().unwrap(),
    )
}
/// The tags one file carries before a test edits it.
const TAGS: [(&str, &str); 9] = [
    ("title", "Undertow"),
    ("artist", "Fenwick Rao"),
    ("album", "Fold Sessions"),
    ("date", "2024-05-06"),
    ("genre", "House"),
    ("comment", "Opener"),
    ("publisher", "Fold"),
    ("energy_x", "7"),
    ("track", "3/9"),
];
fn audio(path: &Path, tags: &[(&str, &str)]) {
    let mut command = Command::new("ffmpeg");
    command.args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=1"]);
    for (key, value) in tags {
        command.arg("-metadata").arg(format!("{key}={value}"));
    }
    match path.extension().and_then(|v| v.to_str()) {
        Some("mp3" | "MP3") => command.args(["-id3v2_version", "3", "-write_id3v1", "1"]),
        Some("aiff") => command.args(["-write_id3v2", "1"]),
        _ => &mut command,
    };
    assert!(command.arg("-y").arg(path).status().unwrap().success());
}
async fn read(path: &Path) -> Inspection {
    inspect(&tools(), path, &CancellationToken::new())
        .await
        .unwrap()
}
fn packets(path: &Path) -> Vec<u8> {
    Command::new("ffmpeg")
        .args(["-v", "error", "-nostdin", "-i"])
        .arg(path)
        .args(["-map", "0:a:0", "-c", "copy", "-f", "hash", "-"])
        .output()
        .unwrap()
        .stdout
}
/// Every value ffprobe reports for a tag, whichever name or block stores it.
fn stored(path: &Path, name: &str) -> Vec<String> {
    let output = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format_tags:stream_tags"])
        .args(["-of", "default=nw=1"])
        .arg(path)
        .output()
        .unwrap();
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.strip_prefix("TAG:")?.split_once('='))
        .filter(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.to_owned())
        .collect()
}
fn edit(path: &Path, edits: &TagUpdate) -> Result<()> {
    tag::write(path, path, edits, &CancellationToken::new()).map(drop)
}
fn set(value: &str) -> Option<String> {
    Some(value.to_owned())
}

#[tokio::test]
async fn edits_change_only_their_fields_in_every_container() {
    let tmp = temp();
    for extension in ["mp3", "flac", "m4a", "ogg", "opus", "wav", "aiff"] {
        let path = tmp.path().join(format!("track.{extension}"));
        audio(&path, &TAGS);
        let (before, sound) = (read(&path).await, packets(&path));
        edit(
            &path,
            &TagUpdate {
                title: set("Undertow (Extended)"),
                ..Default::default()
            },
        )
        .unwrap();
        let mut expected = before.tags.clone();
        expected.insert("title".into(), "Undertow (Extended)".into());
        assert_eq!(read(&path).await.tags, expected, "{extension}");

        edit(
            &path,
            &TagUpdate {
                date: set("2020-03-04"),
                genre: set("Techno"),
                comment: set("Closer"),
                ..Default::default()
            },
        )
        .unwrap();
        let after = read(&path).await;
        assert_eq!(
            (
                after.date.as_str(),
                after.genre.as_str(),
                after.artist.as_str()
            ),
            ("2020-03-04", "Techno", "Fenwick Rao"),
            "{extension}"
        );
        for (name, value) in [("comment", "Closer"), ("title", "Undertow (Extended)")] {
            let values = stored(&path, name);
            assert!(
                !values.is_empty() && values.iter().all(|v| v == value),
                "{extension} {name} {values:?}"
            );
        }
        assert_eq!(packets(&path), sound, "{extension}");

        let cleared = TagUpdate {
            title: set(""),
            artist: set(""),
            album: set(""),
            genre: set(""),
            date: set(""),
            comment: set(""),
            ..Default::default()
        };
        edit(&path, &cleared).unwrap();
        for name in ["title", "artist", "album", "genre", "date", "comment"] {
            assert!(stored(&path, name).is_empty(), "{extension} {name}");
        }
        assert_eq!(
            after.tags.get("publisher"),
            read(&path).await.tags.get("publisher"),
            "{extension}"
        );
        assert_eq!(packets(&path), sound, "{extension}");
    }
}

#[tokio::test]
async fn a_new_cover_replaces_every_picture() {
    let tmp = temp();
    let cover = |value: u8| {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(30, 30, image::Rgb([value; 3])))
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        audio_metadata::tag::square_art(&bytes.into_inner()).unwrap()
    };
    let covers = [cover(10), cover(200)];
    for extension in ["mp3", "flac", "m4a", "ogg", "opus", "wav", "aiff"] {
        let path = tmp.path().join(format!("track.{extension}"));
        audio(&path, &TAGS);
        for cover in &covers {
            edit(
                &path,
                &TagUpdate {
                    artwork: Some(cover.clone()),
                    ..Default::default()
                },
            )
            .unwrap();
        }
        let info = read(&path).await;
        assert_eq!((info.artwork_width, info.artwork_height), (1400, 1400));
        assert_eq!(info.title, "Undertow", "{extension}");
        use lofty::file::TaggedFileExt;
        let file = lofty::read_from_path(&path).unwrap();
        let pictures: Vec<_> = file.tags().iter().flat_map(|tag| tag.pictures()).collect();
        assert_eq!(pictures.len(), 1, "{extension}");
        assert_eq!(pictures[0].data(), covers[1], "{extension}");
    }
}

#[tokio::test]
async fn edits_read_old_tag_blocks_and_refuse_what_they_cannot_write() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = temp();
    // An MP3 with only a trailing ID3v1 block keeps its other values.
    let path = tmp.path().join("tagged.mp3");
    audio(&path, &TAGS);
    let legacy = tmp.path().join("legacy.mp3");
    let mut command = Command::new("ffmpeg");
    command.args(["-v", "error", "-i"]).arg(&path);
    command.args(["-map_metadata", "-1", "-c", "copy", "-id3v2_version", "0"]);
    assert!(command.arg(&legacy).status().unwrap().success());
    let mut block = b"TAG".to_vec();
    for (value, width) in [
        ("Undertow", 30),
        ("Fenwick Rao", 30),
        ("", 30),
        ("2024", 4),
        ("", 31),
    ] {
        block.extend(value.bytes().chain(std::iter::repeat(0)).take(width));
    }
    let bytes = [std::fs::read(&legacy).unwrap(), block].concat();
    std::fs::write(&legacy, bytes).unwrap();
    std::fs::set_permissions(&legacy, std::fs::Permissions::from_mode(0o640)).unwrap();
    let title = TagUpdate {
        title: set("New"),
        ..Default::default()
    };
    edit(&legacy, &title).unwrap();
    let info = read(&legacy).await;
    assert_eq!(
        (
            info.title.as_str(),
            info.artist.as_str(),
            info.date.as_str()
        ),
        ("New", "Fenwick Rao", "2024")
    );
    let bytes = std::fs::read(&legacy).unwrap();
    assert_ne!(&bytes[bytes.len() - 128..bytes.len() - 125], b"TAG");
    assert_eq!(
        std::fs::metadata(&legacy).unwrap().permissions().mode() & 0o777,
        0o640
    );

    // New tag blocks hold the values of the older ones they take precedence over.
    for extension in ["wav", "aiff"] {
        let path = tmp.path().join(format!("old.{extension}"));
        let mut command = Command::new("ffmpeg");
        command.args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=1"]);
        command.args([
            "-metadata",
            "title=Undertow",
            "-metadata",
            "artist=Fenwick Rao",
        ]);
        command.args([
            "-metadata",
            "date=2024-05-06",
            "-metadata",
            "comment=Opener",
        ]);
        assert!(command.arg(&path).status().unwrap().success());
        let mut cover = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image::RgbImage::new(8, 8))
            .write_to(&mut cover, image::ImageFormat::Png)
            .unwrap();
        let edits = TagUpdate {
            artwork: Some(cover.into_inner()),
            ..title.clone()
        };
        edit(&path, &edits).unwrap();
        use lofty::{file::TaggedFileExt, tag::Accessor};
        let file = lofty::read_from_path(&path).unwrap();
        let tag = file.tag(lofty::tag::TagType::Id3v2).unwrap();
        assert_eq!(tag.title().as_deref(), Some("New"), "{extension}");
        // ffmpeg writes only titles and comments as AIFF text.
        let (artist, date) = if extension == "wav" {
            (Some("Fenwick Rao"), Some("2024-05-06".to_owned()))
        } else {
            (None, None)
        };
        assert_eq!(tag.artist().as_deref(), artist, "{extension}");
        assert_eq!(tag.date().map(|v| v.to_string()), date, "{extension}");
        assert_eq!(tag.comment().as_deref(), Some("Opener"), "{extension}");
    }

    let adts = tmp.path().join("track.aac");
    audio(&adts, &[]);
    edit(&adts, &title).unwrap();

    for (name, content) in [("a.wma", &b"not audio"[..]), ("a.xyz", b"")] {
        let path = tmp.path().join(name);
        std::fs::write(&path, content).unwrap();
        assert!(edit(&path, &title).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), content);
    }
    let bad_date = TagUpdate {
        date: set("unknown"),
        ..Default::default()
    };
    assert!(edit(&path, &bad_date).is_err());
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert!(matches!(
        tag::write(&path, &path, &title, &cancelled),
        Err(Error::Cancelled)
    ));
    assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 7);
}

#[test]
fn published_files_keep_the_permissions_of_their_source() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = temp();
    let source = tmp.path().join("Artist - Song [id].flac");
    audio(&source, &TAGS);
    std::fs::set_permissions(&source, std::fs::Permissions::from_mode(0o644)).unwrap();
    let clean = tag::clean_output(&source, tmp.path()).unwrap();
    let metadata = audio_metadata::metadata::Metadata {
        title: "Song".into(),
        artist: "Other".into(),
        ..Default::default()
    };
    let token = CancellationToken::new();
    let tagged = tag::apply(&source, &metadata, tmp.path(), None, &token).unwrap();
    for path in [clean, tagged] {
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o644, "{}", path.display());
    }
}
