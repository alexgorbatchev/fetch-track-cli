use super::*;
impl Pipeline {
    pub async fn probe_url(&self, url: &str, token: &CancellationToken) -> Result<Probe> {
        if let Some(probe) = self.cache.get("url_meta", url)? {
            return Ok(probe);
        }
        let mut command = args(&[
            "--dump-single-json",
            "--no-playlist",
            "--no-warnings",
            "--quiet",
        ]);
        command.extend(self.js_runtime_args());
        command.push(url.into());
        let bytes = self
            .tools
            .run(
                "yt-dlp",
                &command,
                4 * 1024 * 1024,
                Duration::from_secs(30),
                token,
            )
            .await?;
        let data: Value = serde_json::from_slice(&bytes)?;
        let probe = Probe {
            title: text(&data["title"]),
            artist: if text(&data["artist"]).is_empty() {
                text(&data["uploader"])
            } else {
                text(&data["artist"])
            },
            duration: data["duration"].as_f64().unwrap_or(0.0),
            format: text(&data["ext"]),
            ..Default::default()
        };
        self.cache
            .put("url_meta", url, &probe, Duration::from_secs(86400))?;
        Ok(probe)
    }
    /// Runs every query against one source. Queries that fail are skipped
    /// unless all of them do.
    async fn search_one(
        &self,
        source: &str,
        queries: &[String],
        title: &str,
        token: &CancellationToken,
    ) -> Result<Vec<Candidate>> {
        let prefix = match source {
            "youtube" => "ytsearch8",
            "soundcloud" => "scsearch8",
            "bandcamp" => "bcsearch8",
            _ => {
                return Err(Error::Invalid(format!(
                    "unsupported search source {source:?}"
                )));
            }
        };
        let key = format!("{source}:{}", queries.join("\n"));
        if let Some(candidates) = self.cache.get("searches", &key)? {
            return Ok(candidates);
        }
        let mut candidates = Vec::new();
        let mut failure = None;
        let mut answered = false;
        for query in queries {
            let mut command = args(&["--flat-playlist", "--dump-json", "--no-warnings", "--quiet"]);
            command.extend(self.js_runtime_args());
            command.push(format!("{prefix}:{query}"));
            let found = self
                .tools
                .run(
                    "yt-dlp",
                    &command,
                    8 * 1024 * 1024,
                    Duration::from_secs(25),
                    token,
                )
                .await
                .map_err(Error::from)
                .and_then(|bytes| parse_results(&bytes, source, title));
            match found {
                Ok(found) => {
                    answered = true;
                    candidates.extend(found);
                }
                Err(Error::Cancelled) => return Err(Error::Cancelled),
                Err(error) => failure = Some(error),
            }
        }
        match failure {
            Some(error) if !answered => return Err(error),
            // A partial answer must not hide the missing results for hours.
            Some(_) => {}
            None => self
                .cache
                .put("searches", &key, &candidates, Duration::from_secs(43200))?,
        }
        Ok(candidates)
    }
    /// Searches the sources concurrently and returns ranked candidates.
    pub async fn search(
        &self,
        sources: &[String],
        query: &str,
        artist: &str,
        title: &str,
        token: &CancellationToken,
    ) -> Result<Vec<Candidate>> {
        let title = candidate::clean_title(title);
        let queries = expand_queries(query, artist, &title);
        let mut jobs = FuturesUnordered::new();
        for source in sources {
            jobs.push(self.search_one(source, &queries, &title, token));
        }
        let mut candidates = Vec::new();
        let mut failures = Vec::new();
        while let Some(result) = jobs.next().await {
            match result {
                Ok(found) => candidates.extend(found),
                Err(Error::Cancelled) => return Err(Error::Cancelled),
                Err(e) => failures.push(e.to_string()),
            }
        }
        if !candidates.is_empty() {
            Ok(candidate::rank(candidates, artist, &title))
        } else if failures.is_empty() {
            Err(Error::NoCandidate)
        } else {
            Err(Error::Process(failures.join("; ")))
        }
    }
}

/// Phrases one search from several angles, without repeats.
fn expand_queries(query: &str, artist: &str, title: &str) -> Vec<String> {
    let mut queries: Vec<String> = Vec::new();
    let mut add = |text: String| {
        let text = text.trim().to_owned();
        if !text.is_empty()
            && !queries
                .iter()
                .any(|q| q.to_lowercase() == text.to_lowercase())
        {
            queries.push(text);
        }
    };
    if !artist.is_empty() && !title.is_empty() {
        add(format!("{artist} {title}"));
        if !title.contains("extended") {
            add(format!("{artist} {title} extended"));
        }
        add(format!("{artist} {title} official audio"));
    }
    add(query.to_owned());
    queries
}

fn parse_results(bytes: &[u8], source: &str, title: &str) -> Result<Vec<Candidate>> {
    const LONGEST_SECONDS: f64 = 3600.0;
    let mut candidates = Vec::new();
    for line in bytes.split(|b| *b == b'\n').filter(|line| !line.is_empty()) {
        let data: Value = serde_json::from_slice(line)?;
        let duration = data["duration"].as_f64().unwrap_or(0.0);
        let name = text(&data["title"]);
        // SoundCloud serves 30-second previews of subscription tracks.
        let preview = text(&data["policy"]).eq_ignore_ascii_case("SNIP")
            || text(&data["monetization_model"]).eq_ignore_ascii_case("SUB_HIGH_TIER");
        if name.is_empty()
            || preview
            || duration <= 0.0
            || duration > LONGEST_SECONDS
            || !candidate::plausible(title, &name)
        {
            continue;
        }
        let id = text(&data["id"]);
        let mut url = text(&data["webpage_url"]);
        if url.is_empty() {
            url = text(&data["url"]);
        }
        if url.is_empty() && !id.is_empty() {
            url = if source == "youtube" {
                format!("https://www.youtube.com/watch?v={id}")
            } else {
                id.clone()
            };
        }
        if !url.is_empty() {
            candidates.push(Candidate {
                id,
                title: name,
                duration,
                source: source.into(),
                uploader: text(&data["uploader"]),
                channel: text(&data["channel"]),
                url,
                ..Default::default()
            });
        }
    }
    Ok(candidates)
}
