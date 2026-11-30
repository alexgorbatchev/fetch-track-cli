use super::*;

#[derive(Clone, Debug)]
struct AudioStream {
    codec: String,
    sample_rate: u32,
    bitrate_bps: u32,
}

fn parse_probe_i64(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_str()?.trim().parse::<i64>().ok())
}

/// The download's share of overall progress: step 3 of 5.
const DOWNLOAD_START: f64 = 40.0;
const DOWNLOAD_SPAN: f64 = 20.0;

impl Pipeline {
    /// yt-dlp arguments selecting the JavaScript runtime its extractors need.
    pub(super) fn js_runtime_args(&self) -> Vec<String> {
        let engine = match self.js_runtime.as_str() {
            "none" => return Vec::new(),
            "" | "auto" => {
                let found = ["deno", "node", "bun", "quickjs"]
                    .into_iter()
                    .find_map(|name| Some((name, self.tools.program(name).ok()?)));
                match found {
                    Some((name, path)) => format!("{name}:{}", path.display()),
                    None => return Vec::new(),
                }
            }
            name => match self.tools.program(name) {
                Ok(path) => format!("{name}:{}", path.display()),
                Err(_) => name.to_owned(),
            },
        };
        vec!["--js-runtimes".into(), engine]
    }
    pub async fn probe(&self, path: &Path, token: &CancellationToken) -> Result<Probe> {
        let info = audio_metadata::inspect::inspect(&self.tools, path, token).await?;
        Ok(Probe {
            title: if info.title.is_empty() {
                path.file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            } else {
                info.title
            },
            artist: info.artist,
            duration: info.duration_seconds,
            format: info.format,
            date: info.date,
            comment: info.comment,
            codec: info.codec,
        })
    }
    async fn probe_audio_stream(
        &self,
        path: &Path,
        duration_seconds: f64,
        token: &CancellationToken,
    ) -> Result<AudioStream> {
        let mut command: Vec<std::ffi::OsString> = args(&[
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name,sample_rate,time_base,bit_rate",
            "-of",
            "json",
        ])
        .into_iter()
        .map(Into::into)
        .collect();
        command.push(path.as_os_str().to_owned());
        let bytes = self
            .tools
            .run(
                "ffprobe",
                &command,
                1024 * 1024,
                Duration::from_secs(60),
                token,
            )
            .await?;
        let data: Value = serde_json::from_slice(&bytes)?;
        let first = data["streams"]
            .as_array()
            .and_then(|streams| streams.first())
            .ok_or_else(|| Error::Invalid("no audio stream with a sample rate".into()))?;
        let sample_rate = parse_probe_i64(&first["sample_rate"])
            .filter(|&r| r > 0)
            .ok_or_else(|| Error::Invalid("no audio stream with a sample rate".into()))?
            as u32;
        let codec = text(&first["codec_name"]);
        let time_base = text(&first["time_base"]);
        let mut bitrate_bps = parse_probe_i64(&first["bit_rate"])
            .filter(|&b| b > 0)
            .map_or(0, |b| b as u32);
        if quality::has_bitrate_floor(&codec) {
            let mut pkt_cmd: Vec<std::ffi::OsString> = args(&[
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "packet=size,duration",
                "-of",
                "compact=p=0",
            ])
            .into_iter()
            .map(Into::into)
            .collect();
            pkt_cmd.push(path.as_os_str().to_owned());
            let packets = self
                .tools
                .run(
                    "ffprobe",
                    &pkt_cmd,
                    32 * 1024 * 1024,
                    Duration::from_secs(60),
                    token,
                )
                .await?;
            bitrate_bps = quality::packet_bitrate(&packets, &time_base, duration_seconds);
        }
        Ok(AudioStream {
            codec,
            sample_rate,
            bitrate_bps,
        })
    }
    pub async fn download(
        &self,
        target: &str,
        directory: &Path,
        token: &CancellationToken,
    ) -> Result<PathBuf> {
        std::fs::create_dir_all(directory)?;
        let pattern = directory.join("%(title).180B.%(ext)s").into_os_string();
        let mut last = None;
        for extractor in [
            Some("youtube:player_client=ios,android,web"),
            Some("youtube:player_client=android_creator,web"),
            Some("youtube:player_client=mweb,web"),
            None,
        ] {
            let reported = Arc::new(Mutex::new(None));
            let captured = reported.clone();
            let mut command: Vec<std::ffi::OsString> = args(&[
                "--no-warnings",
                "--no-playlist",
                "--no-overwrites",
                "-f",
                "bestaudio/best",
                "--embed-metadata",
                "--progress",
                "--newline",
                "--progress-template",
                "download:__FETCH_PROGRESS__%(progress)j",
                "--print",
                "after_move:__FETCH_PATH__%(filepath)j",
                "-o",
            ])
            .into_iter()
            .map(Into::into)
            .collect();
            command.push(pattern.clone());
            command.extend(self.js_runtime_args().into_iter().map(Into::into));
            if let Some(extractor) = extractor {
                command.extend(["--extractor-args", extractor].map(std::ffi::OsString::from));
            }
            command.push(target.into());
            let reporter = self.reporter.clone();
            let result = self
                .tools
                .lines::<_, _, Error>(
                    "yt-dlp",
                    &command,
                    Duration::from_secs(300),
                    token,
                    move |line| {
                        let reporter = reporter.clone();
                        let captured = captured.clone();
                        async move {
                            if let Some(json) = line.strip_prefix("__FETCH_PATH__") {
                                let path: String = serde_json::from_str(json)?;
                                *captured.lock().expect("download result lock") =
                                    Some(PathBuf::from(path));
                            }
                            if let Some(json) = line.strip_prefix("__FETCH_PROGRESS__") {
                                let value: Value = serde_json::from_str(json)?;
                                let total = value["total_bytes"]
                                    .as_f64()
                                    .or_else(|| value["total_bytes_estimate"].as_f64());
                                let percent = total.filter(|v| *v > 0.0).and_then(|n| {
                                    value["downloaded_bytes"].as_f64().map(|v| {
                                        DOWNLOAD_START + (v / n).clamp(0.0, 1.0) * DOWNLOAD_SPAN
                                    })
                                });
                                let mut event = Event::new("progress", "download");
                                event.percent = percent;
                                event.message = text(&value["status"]);
                                reporter.emit(event, token).await?;
                            }
                            Ok(())
                        }
                    },
                )
                .await;
            match result {
                Ok(()) => {
                    let downloaded = reported
                        .lock()
                        .expect("download result lock")
                        .take()
                        .ok_or_else(|| {
                            Error::Process("yt-dlp did not report its output path".into())
                        })?;
                    let downloaded = if downloaded.is_absolute() {
                        downloaded
                    } else {
                        self.tools.cwd.join(downloaded)
                    };
                    if !downloaded.is_file() {
                        return Err(Error::Process(
                            "yt-dlp reported a missing output file".into(),
                        ));
                    }
                    let root = std::fs::canonicalize(directory)?;
                    if !std::fs::canonicalize(&downloaded)?.starts_with(root) {
                        return Err(Error::Process(
                            "yt-dlp output escaped the download directory".into(),
                        ));
                    }
                    let probe = self.probe(&downloaded, token).await?;
                    let ext = match probe.codec.as_str() {
                        "aac" | "alac" => "m4a",
                        "opus" => "opus",
                        "vorbis" => "ogg",
                        "mp3" => "mp3",
                        "flac" => "flac",
                        s if s.starts_with("pcm_") => "wav",
                        other => {
                            return Err(Error::Invalid(format!(
                                "unsupported native audio codec {other:?}"
                            )));
                        }
                    };
                    let output = directory
                        .join(downloaded.file_name().expect("downloaded filename"))
                        .with_extension(ext);
                    if output == downloaded {
                        return Ok(downloaded);
                    }
                    let mut command = ["-v", "error", "-n", "-i"]
                        .map(std::ffi::OsString::from)
                        .to_vec();
                    command.push(downloaded.as_os_str().to_owned());
                    command.extend(["-map", "0:a:0", "-c:a", "copy"].map(std::ffi::OsString::from));
                    command.push(output.as_os_str().to_owned());
                    self.tools
                        .run("ffmpeg", &command, 1024, Duration::from_secs(60), token)
                        .await?;
                    return Ok(output);
                }
                Err(Error::Cancelled) => return Err(Error::Cancelled),
                Err(e) => last = Some(e),
            }
        }
        Err(last.unwrap_or(Error::NoCandidate))
    }
    pub async fn verify_file_with_minimum(
        &self,
        path: &Path,
        min_bandwidth_hz: u32,
        token: &CancellationToken,
    ) -> Result<Verification> {
        let metadata = self.probe(path, token).await?;
        let stream = self
            .probe_audio_stream(path, metadata.duration, token)
            .await?;
        let sample_rate = stream.sample_rate.min(quality::MAX_ANALYSIS_RATE);
        let rate_text = sample_rate.to_string();
        let excerpt_text = quality::EXCERPT_SECONDS.to_string();
        let mut command: Vec<std::ffi::OsString> = args(&[
            "-hide_banner",
            "-v",
            "error",
            "-ss",
            if metadata.duration < quality::SHORT_TRACK_SECONDS {
                "0"
            } else {
                "30"
            },
            "-i",
        ])
        .into_iter()
        .map(Into::into)
        .collect();
        command.push(path.as_os_str().to_owned());
        command.extend(
            args(&[
                "-map",
                "0:a:0",
                "-t",
                &excerpt_text,
                "-f",
                "f32le",
                "-ac",
                "1",
                "-ar",
                &rate_text,
                "pipe:1",
            ])
            .into_iter()
            .map(std::ffi::OsString::from),
        );
        let max_bytes = quality::EXCERPT_SECONDS * sample_rate as usize * 4 + 65536;
        let bytes = self
            .tools
            .run(
                "ffmpeg",
                &command,
                max_bytes,
                Duration::from_secs(30),
                token,
            )
            .await?;
        if bytes.len() % 4 != 0 {
            return Err(Error::Invalid("truncated float PCM".into()));
        }
        let samples: Vec<_> = bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        let quality = quality::analyze_with_stream(
            &samples,
            sample_rate as usize,
            &stream.codec,
            stream.bitrate_bps,
            min_bandwidth_hz,
        )?;
        let structure = quality::structure(&metadata.title, metadata.duration);
        let mut recommendations = vec![if structure.radio_edit {
            "RADIO EDIT: This track is a radio edit.".into()
        } else {
            "MIX LENGTH: Track duration and mix structure are suitable for DJ mixing.".into()
        }];
        recommendations.extend(quality::quality_recommendations(&quality));
        let status = quality::fidelity_status(structure.radio_edit, &quality);
        Ok(Verification {
            metadata,
            structure,
            quality,
            status,
            recommendations,
        })
    }
    pub async fn verify_file(
        &self,
        path: &Path,
        token: &CancellationToken,
    ) -> Result<Verification> {
        self.verify_file_with_minimum(path, quality::DEFAULT_MIN_BANDWIDTH_HZ, token)
            .await
    }
    pub async fn verify_with_minimum(
        &self,
        target: &str,
        min_bandwidth_hz: u32,
        token: &CancellationToken,
    ) -> Result<Verification> {
        if let Some(url) = crate::source_url(target) {
            let tmp = Temporary::new(&self.tools.cwd)?;
            let file = self.download(url.as_str(), tmp.path(), token).await?;
            self.verify_file_with_minimum(&file, min_bandwidth_hz, token)
                .await
        } else {
            self.verify_file_with_minimum(Path::new(target), min_bandwidth_hz, token)
                .await
        }
    }
    pub async fn verify(&self, target: &str, token: &CancellationToken) -> Result<Verification> {
        self.verify_with_minimum(target, quality::DEFAULT_MIN_BANDWIDTH_HZ, token)
            .await
    }
}
