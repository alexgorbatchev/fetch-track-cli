use crate::{
    CancellationToken, Error, Result,
    pipeline::{
        AcquireDetail, JsonExecutionResult, JsonMetadata, JsonVerification, Options, Pipeline,
        Verification,
    },
    progress::{EnvelopeReporter, Event},
    quality,
};
use audio_metadata::{
    cache::Cache,
    metadata::{Endpoints, Resolver},
    process::Tools,
};
use clap::{Arg, ArgAction, ArgMatches, Command};
use cli_command_kit::{HelpOptions, Mode};
use cli_event_stream::{Reporter, Target};
use serde::Serialize;
use std::{
    io::{IsTerminal, Write},
    path::PathBuf,
    sync::Arc,
};

pub fn help_options() -> HelpOptions {
    HelpOptions {
        skill: Some(
            cli_command_kit::SkillSource::new("alexgorbatchev/fetch-track-cli", "main")
                .expect("the fixed skill source names a GitHub repository"),
        ),
        ..Default::default()
    }
}
fn boolean(name: &'static str, help: &'static str) -> Arg {
    Arg::new(name)
        .long(name)
        .help(help)
        .action(ArgAction::SetTrue)
}
fn min_bandwidth_arg() -> Arg {
    Arg::new("min-bandwidth-khz")
        .long("min-bandwidth-khz")
        .default_value("19.0")
        .value_name("KHZ")
        .value_parser(parse_min_bandwidth_khz)
        .help("Minimum audio bandwidth in kHz (Opus also needs 145 kbps average at 19 kHz+)")
}
fn verify_subcommand() -> Command {
    Command::new("verify")
        .about("Inspect a file or URL for mix structure and audio quality")
        .arg(min_bandwidth_arg())
        .arg(Arg::new("target").value_name("TARGET").num_args(0..))
}
pub fn command(mode: Mode) -> Result<Command> {
    let root = Command::new("fetch-track")
        .about("Find, download, verify, and tag native audio tracks")
        .disable_version_flag(true)
        .arg(boolean("version", "Print the raw version").global(true))
        .arg(boolean("json", "Output machine-readable JSON to stdout").global(true))
        .arg(
            boolean("verbose", "Show detailed progress")
                .short('v')
                .global(true),
        )
        .arg(boolean("debug", "Show detailed progress with elapsed milliseconds").global(true))
        .arg(Arg::new("query").value_name("QUERY").num_args(0..))
        .arg(
            Arg::new("out-dir")
                .long("out-dir")
                .short('o')
                .default_value(".")
                .value_name("DIRECTORY")
                .help("Save tracks in this directory"),
        )
        .arg(
            Arg::new("sources")
                .long("sources")
                .short('s')
                .default_value("youtube,soundcloud")
                .value_name("SOURCES")
                .value_parser(parse_sources)
                .help("Comma-separated search sources: youtube,soundcloud,bandcamp"),
        )
        .arg(boolean("skip-verify", "Skip audio spectrum inspection"))
        .arg(
            boolean("skip-metadata", "Skip metadata lookup and tagging")
                .visible_alias("no-metadata"),
        )
        .arg(boolean("interactive", "Choose among search candidates").short('i'))
        .arg(boolean("no-cache", "Bypass cached search and metadata"))
        .arg(boolean(
            "list-candidates",
            "List ranked candidates as JSON without downloading",
        ))
        .arg(
            Arg::new("candidate-url")
                .long("candidate-url")
                .value_name("URL")
                .help("Download only this previously listed candidate URL"),
        )
        .arg(min_bandwidth_arg())
        .arg(
            Arg::new("confirm-fingerprint")
                .long("confirm-fingerprint")
                .value_name("BOOL")
                .num_args(0..=1)
                .require_equals(true)
                .default_value("true")
                .default_missing_value("true")
                .value_parser(clap::value_parser!(bool))
                .help("Reject query downloads recognized as another recording"),
        )
        .arg(boolean("skip-fingerprint", "Skip fingerprint confirmation").hide(true))
        .arg(
            Arg::new("js-runtime")
                .long("js-runtime")
                .default_value("auto")
                .value_name("RUNTIME")
                .value_parser(["auto", "deno", "node", "bun", "quickjs", "none"])
                .help("JavaScript runtime for yt-dlp"),
        )
        .arg(
            boolean(
                "auto-install",
                "Install missing external tools without prompting",
            )
            .global(true),
        )
        .arg(
            Arg::new("progress-target")
                .long("progress-target")
                .value_name("URI")
                .help("Stream NDJSON to unix://, tcp://, fd://, stdout, or stderr")
                .value_parser(parse_target),
        )
        .arg(
            Arg::new("progress-socket")
                .long("progress-socket")
                .value_name("PATH")
                .help("Shortcut for --progress-target with a Unix socket path")
                .value_parser(parse_socket),
        )
        .arg(
            Arg::new("job-id")
                .long("job-id")
                .value_name("ID")
                .help("Job ID included in progress events"),
        )
        .subcommand(
            Command::new("track")
                .about("Inspect audio tracks")
                .subcommand_required(true)
                .subcommand(verify_subcommand()),
        )
        .subcommand(verify_subcommand().hide(true))
        .subcommand(
            Command::new("dependencies")
                .alias("deps")
                .about("Manage required external tools")
                .subcommand(Command::new("check").about("Check installed and required versions"))
                .subcommand(
                    Command::new("install")
                        .aliases(["add", "get"])
                        .about("Install named or missing tools")
                        .arg(
                            Arg::new("names")
                                .value_name("DEPENDENCY")
                                .num_args(0..)
                                .value_parser(["yt-dlp", "ffmpeg", "ffprobe"]),
                        ),
                )
                .subcommand(
                    Command::new("update")
                        .alias("upgrade")
                        .about("Update named tools or all tools")
                        .arg(
                            Arg::new("names")
                                .value_name("DEPENDENCY")
                                .num_args(0..)
                                .value_parser(["yt-dlp", "ffmpeg", "ffprobe"]),
                        ),
                ),
        )
        .subcommand(
            Command::new("self")
                .about("Manage this executable")
                .subcommand_required(true)
                .subcommand(Command::new("update").about("Install a published release")),
        )
        .subcommand(
            Command::new("upgrade")
                .aliases(["self-update", "update-self"])
                .hide(true)
                .about("Install a published release"),
        );
    cli_command_kit::setup(root, mode, &help_options()).map_err(|e| Error::Invalid(e.to_string()))
}
fn parse_sources(raw: &str) -> std::result::Result<String, String> {
    if raw
        .split(',')
        .all(|s| matches!(s.trim(), "youtube" | "soundcloud" | "bandcamp"))
    {
        Ok(raw.into())
    } else {
        Err("sources must contain youtube, soundcloud and/or bandcamp".into())
    }
}
fn parse_target(raw: &str) -> std::result::Result<String, String> {
    Target::parse(raw)
        .map(|_| raw.to_owned())
        .map_err(|e| e.to_string())
}
/// A bare path names a Unix socket; target URIs keep their transport.
fn parse_socket(raw: &str) -> std::result::Result<String, String> {
    let target = if raw.contains("://") {
        raw.to_owned()
    } else {
        format!("unix://{raw}")
    };
    parse_target(&target)
}
fn parse_min_bandwidth_khz(raw: &str) -> std::result::Result<f64, String> {
    let val: f64 = raw
        .trim()
        .parse()
        .map_err(|_| format!("invalid bandwidth value {raw:?}"))?;
    if !val.is_finite() || val < 0.0 {
        return Err("min-bandwidth-khz must be zero (the default) or a positive number".into());
    }
    Ok(val)
}

pub fn dependency_manager() -> Result<cli_deps::Manager> {
    let bin = cli_deps::managed_bin_dir("fetch-track")?;
    let runner = Arc::new(cli_deps::ProcessRunner {
        path: Some(cli_deps::managed_path(
            &bin,
            std::env::var_os("PATH").as_deref(),
        )?),
        ..Default::default()
    });
    let mut yt = cli_deps::Dependency::new("yt-dlp", "2024.08.01");
    yt.install_url = "https://github.com/yt-dlp/yt-dlp#installation".into();
    yt.installer = Some(Arc::new(cli_deps::YtDlpInstaller {
        client: cli_deps::ReleaseClient::github()?,
    }));
    let mut ffmpeg = cli_deps::Dependency::new("ffmpeg", "4.4");
    ffmpeg.install_url = "https://ffmpeg.org/download.html".into();
    ffmpeg.version_args = vec!["-version".into()];
    ffmpeg.installer = Some(Arc::new(cli_deps::PackageInstaller {
        package: "ffmpeg".into(),
        runner: runner.clone(),
    }));
    let mut ffprobe = cli_deps::Dependency::new("ffprobe", "4.4");
    ffprobe.install_url = ffmpeg.install_url.clone();
    ffprobe.version_args = ffmpeg.version_args.clone();
    ffprobe.installer = ffmpeg.installer.clone();
    ffprobe.parse_version = Some(Arc::new(|_, output| {
        cli_deps::default_version_parser("ffmpeg", &output.replacen("ffprobe", "ffmpeg", 1))
    }));
    Ok(cli_deps::Manager::new(cli_deps::Config {
        app_name: "fetch-track".into(),
        dependencies: vec![yt, ffmpeg, ffprobe],
        runner: Some(runner),
        // Selecting the child PATH verifies versions again within the same run.
        cache: Some(Arc::new(cli_deps::MemoryCache::default())),
        ..Default::default()
    })?)
}

pub async fn ensure(
    manager: &cli_deps::Manager,
    auto: bool,
    mode: Mode,
    token: &CancellationToken,
) -> Result<()> {
    let reports = manager.verify(token).await?;
    let failed: Vec<_> = reports.iter().filter(|r| !r.satisfied).collect();
    if failed.is_empty() {
        if auto && has_one_file_yt_dlp(manager) {
            replace_one_file_yt_dlp(manager, token).await?;
        }
        return Ok(());
    }
    if auto {
        manager.install_unsatisfied(token).await?.into_result()?;
        return Ok(());
    }
    if mode == Mode::Human && std::io::stdin().is_terminal() {
        let accepted = dialoguer::Confirm::new()
            .with_prompt("Install missing or outdated audio tools?")
            .default(true)
            .interact()
            .map_err(|e| Error::Invalid(e.to_string()))?;
        if accepted {
            manager.install_unsatisfied(token).await?.into_result()?;
            return Ok(());
        }
    }
    Err(Error::Invalid(format!(
        "required dependencies: {}. Run fetch-track dependencies install or pass --auto-install",
        failed
            .iter()
            .map(|r| format!(
                "{} (installed {}, required {} or newer)",
                r.name,
                if r.detected_version.is_empty() {
                    "missing"
                } else {
                    &r.detected_version
                },
                r.min_version
            ))
            .collect::<Vec<_>>()
            .join(", ")
    )))
}

const YT_DLP: &str = "yt-dlp";

/// Whether the managed yt-dlp is the one-file build, which unpacks about 70 MB
/// into the system temporary directory on every run. The unpacked build's entry
/// is a link, or a directory in older installs.
fn has_one_file_yt_dlp(manager: &cli_deps::Manager) -> bool {
    [YT_DLP.to_owned(), format!("{YT_DLP}.exe")]
        .iter()
        .any(|name| {
            std::fs::symlink_metadata(manager.bin_dir().join(name)).is_ok_and(|m| m.is_file())
        })
}
/// The one-file build works, so a failed replacement is only a warning.
async fn replace_one_file_yt_dlp(
    manager: &cli_deps::Manager,
    token: &CancellationToken,
) -> Result<()> {
    match manager.install(YT_DLP, token).await {
        Ok(()) => Ok(()),
        Err(cli_deps::Error::Cancelled) => Err(Error::Cancelled),
        Err(e) => Ok(writeln!(
            std::io::stderr(),
            "WARN: keeping the one-file yt-dlp build: {}",
            cli_command_kit::display_message(&e.to_string())
        )?),
    }
}

#[derive(Serialize)]
struct DependencyJsonResult {
    status: String,
    dependencies: Vec<cli_deps::DependencyReport>,
    changed: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    error: String,
}

#[derive(Serialize)]
struct UpgradeJsonResult {
    status: String,
    version: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    error: String,
}

fn write_json<T: Serialize>(value: &T) -> Result<()> {
    let mut out = std::io::stdout();
    serde_json::to_writer(&mut out, value)?;
    writeln!(out)?;
    Ok(())
}

pub async fn execute(matches: &ArgMatches, mode: Mode, token: &CancellationToken) -> Result<()> {
    if matches.get_flag("version") {
        return Ok(writeln!(
            std::io::stdout(),
            "{}",
            env!("CARGO_PKG_VERSION")
        )?);
    }
    let root = command(mode)?;
    let mut output = std::io::stdout();
    if cli_command_kit::write_completion(&root, matches, &mut output)?
        || cli_command_kit::write_skill(&root, matches, &help_options(), &mut output)?
    {
        return Ok(());
    }
    let json_output = matches.get_flag("json");
    if matches.subcommand_name() == Some("self") || matches.subcommand_name() == Some("upgrade") {
        let current = env!("CARGO_PKG_VERSION");
        let outcome = crate::update::from_env()?
            .update_running(current, token)
            .await;
        if json_output {
            match outcome {
                Ok(cli_deps::Update::Current(v)) => {
                    write_json(&UpgradeJsonResult {
                        status: "current".into(),
                        version: v,
                        error: String::new(),
                    })?;
                    return Ok(());
                }
                Ok(cli_deps::Update::Installed(v)) => {
                    write_json(&UpgradeJsonResult {
                        status: "ok".into(),
                        version: v,
                        error: String::new(),
                    })?;
                    return Ok(());
                }
                Err(error) => {
                    write_json(&UpgradeJsonResult {
                        status: "error".into(),
                        version: current.into(),
                        error: error.to_string(),
                    })?;
                    return Err(error.into());
                }
            }
        }
        let update = outcome?;
        println!(
            "OK: {}",
            match update {
                cli_deps::Update::Current(v) => format!("already current ({v})"),
                cli_deps::Update::Installed(v) => format!("updated to {v}"),
            }
        );
        return Ok(());
    }
    let list_candidates = matches
        .try_get_one::<bool>("list-candidates")
        .ok()
        .flatten()
        .copied()
        .unwrap_or(false);
    let machine = json_output || list_candidates;
    let wanted = match matches.subcommand() {
        None => Some(joined(matches, "query")),
        Some(("verify", sub)) => Some(joined(sub, "target")),
        Some(("track", sub)) => sub.subcommand().map(|(_, sub)| joined(sub, "target")),
        _ => None,
    };
    if wanted.as_deref() == Some("") {
        if !machine && matches.subcommand().is_none() {
            command(mode)?.print_help()?;
            return Ok(());
        }
        return report_failure(machine, "", Error::Invalid("target is required".into()));
    }
    let target = matches
        .get_one::<String>("progress-target")
        .cloned()
        .or_else(|| matches.get_one::<String>("progress-socket").cloned())
        .or_else(|| {
            std::env::var("FETCH_TRACK_PROGRESS_TARGET")
                .ok()
                .filter(|s| !s.is_empty())
        });
    let target = target.as_deref().map(Target::parse).transpose()?;
    let manager = dependency_manager()?;
    if let Some(("dependencies", sub)) = matches.subcommand() {
        return execute_dependencies(&manager, sub, json_output, token).await;
    }
    let wanted = wanted.unwrap_or_default();
    if let Some(sub) = match matches.subcommand() {
        Some(("track", sub)) => sub.subcommand().map(|(_, sub)| sub),
        Some(("verify", sub)) => Some(sub),
        _ => None,
    } {
        let result = execute_verify(matches, sub, &wanted, mode, &manager, token).await;
        return result.or_else(|error| match error {
            Error::RadioEdit => Err(error),
            error => report_failure(json_output, &wanted, error),
        });
    }
    let connected = match &target {
        Some(target) => Reporter::connect(target, token).await,
        None => Ok(Reporter::default()),
    };
    let reporter = match connected {
        Ok(reporter) => EnvelopeReporter::new(
            reporter,
            matches
                .get_one::<String>("job-id")
                .cloned()
                .unwrap_or_default(),
        ),
        Err(error) => return report_failure(machine, &wanted, error.into()),
    };
    let result = execute_acquire(
        matches,
        &wanted,
        mode,
        machine,
        target == Some(Target::Stdout),
        &manager,
        &reporter,
        token,
    )
    .await;
    if let Err(error) = result {
        let phase = reporter.phase().await;
        let mut event = Event::new(
            "error",
            if phase.is_empty() {
                "dependencies"
            } else {
                &phase
            },
        );
        event.error = cli_command_kit::display_message(&error.to_string());
        // Progress consumers need the terminal event of a cancelled run too.
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            reporter.emit(event, &CancellationToken::new()),
        )
        .await;
        return report_failure(machine, &wanted, error);
    }
    Ok(())
}

fn joined(matches: &ArgMatches, name: &str) -> String {
    matches
        .get_many::<String>(name)
        .map(|words| words.cloned().collect::<Vec<_>>().join(" "))
        .unwrap_or_default()
}
/// Prints the machine failure result when one is expected, then fails.
fn report_failure(machine: bool, target: &str, error: Error) -> Result<()> {
    if machine {
        write_json(&JsonExecutionResult {
            target: target.into(),
            status: "error".into(),
            error: error.to_string(),
            ..Default::default()
        })?;
    }
    Err(error)
}

pub async fn execute_dependencies(
    manager: &cli_deps::Manager,
    sub: &ArgMatches,
    json_output: bool,
    token: &CancellationToken,
) -> Result<()> {
    let mut changed = Vec::new();
    let mut op_error: Option<Error> = None;
    match sub.subcommand() {
        None | Some(("check", _)) => {}
        Some((verb, args)) => {
            let names = args
                .get_many::<String>("names")
                .map(|v| v.cloned().collect::<Vec<_>>())
                .unwrap_or_default();
            if names.is_empty() {
                let res = if verb == "install" {
                    manager.install_unsatisfied(token).await
                } else {
                    manager.update_all(token).await
                };
                match res {
                    Ok(outcome) => {
                        changed.extend(outcome.completed.clone());
                        if let Err(err) = outcome.into_result() {
                            op_error = Some(err.into());
                        } else if verb == "install"
                            && !changed.iter().any(|name| name == YT_DLP)
                            && has_one_file_yt_dlp(manager)
                        {
                            match manager.install(YT_DLP, token).await {
                                Ok(()) => changed.push(YT_DLP.into()),
                                Err(err) => op_error = Some(err.into()),
                            }
                        }
                    }
                    Err(err) => op_error = Some(err.into()),
                }
            } else {
                for name in names {
                    let res = if verb == "install" {
                        manager.install(&name, token).await
                    } else {
                        manager.update(&name, token).await
                    };
                    match res {
                        Ok(()) => changed.push(name),
                        Err(err) => {
                            if op_error.is_none() {
                                op_error = Some(err.into());
                            }
                        }
                    }
                }
            }
            if !json_output {
                if let Some(err) = op_error {
                    return Err(err);
                }
                println!("OK: dependencies {verb} complete");
                return Ok(());
            }
        }
    }
    let reports = manager.verify(token).await?;
    let unsatisfied = reports.iter().any(|r| !r.satisfied);
    let failure =
        unsatisfied.then(|| Error::Invalid("required dependencies are missing or outdated".into()));
    let failure = op_error.or(failure);
    if json_output {
        write_json(&DependencyJsonResult {
            status: if failure.is_some() { "error" } else { "ok" }.into(),
            dependencies: reports,
            changed,
            error: failure
                .as_ref()
                .map(ToString::to_string)
                .unwrap_or_default(),
        })?;
        return failure.map_or(Ok(()), Err);
    }
    for report in &reports {
        let state = if report.satisfied {
            "OK"
        } else if report.installed {
            "FAIL"
        } else {
            "MISSING"
        };
        println!(
            "{}: {state} (version {}, min {})",
            report.name,
            if report.detected_version.is_empty() {
                "unknown"
            } else {
                &report.detected_version
            },
            report.min_version
        );
    }
    failure.map_or(Ok(()), Err)
}

async fn pipeline(
    matches: &ArgMatches,
    manager: &cli_deps::Manager,
    reporter: EnvelopeReporter,
    token: &CancellationToken,
) -> Result<Pipeline> {
    let tools = Tools::new(manager.child_path(token).await?, std::env::current_dir()?);
    let no_cache = matches.subcommand().is_none() && matches.get_flag("no-cache");
    let cache = Cache::new(
        dirs::cache_dir()
            .ok_or_else(|| Error::Invalid("cannot resolve cache directory".into()))?
            .join("fetch-track"),
        !no_cache,
    );
    let resolver = Resolver::new(
        tools.clone(),
        cache.clone(),
        Endpoints::default(),
        &format!(
            "fetch-track/{} (https://github.com/alexgorbatchev/fetch-track-cli)",
            env!("CARGO_PKG_VERSION")
        ),
    )?;
    Ok(Pipeline {
        tools,
        cache,
        resolver,
        reporter,
        js_runtime: matches
            .get_one::<String>("js-runtime")
            .cloned()
            .unwrap_or_default(),
    })
}

async fn execute_verify(
    matches: &ArgMatches,
    sub: &ArgMatches,
    target: &str,
    mode: Mode,
    manager: &cli_deps::Manager,
    token: &CancellationToken,
) -> Result<()> {
    let json_output = matches.get_flag("json");
    ensure(
        manager,
        matches.get_flag("auto-install"),
        if json_output { Mode::Agent } else { mode },
        token,
    )
    .await?;
    let pipeline = pipeline(matches, manager, EnvelopeReporter::default(), token).await?;
    let human = crate::progress::HumanProgress::new(
        mode == Mode::Agent || json_output,
        matches.get_flag("verbose") || matches.get_flag("debug"),
    );
    human.phase("Verifying audio");
    let verified = pipeline
        .verify_with_minimum(target, min_bandwidth_hz(sub), token)
        .await;
    drop(human);
    let report = verified?;
    if json_output {
        return write_json(&JsonExecutionResult {
            target: target.into(),
            status: "success".into(),
            verification: Some(JsonVerification::from(&report)),
            ..Default::default()
        });
    }
    if mode == Mode::Agent {
        println!(
            "target: {}\ntitle: {}",
            cli_command_kit::display_message(target),
            cli_command_kit::display_message(&report.metadata.title)
        );
        print!("{}", agent_quality(&report));
        for recommendation in &report.recommendations {
            println!("rec: {recommendation}");
        }
        return Ok(());
    }
    println!(
        "Title: {}",
        cli_command_kit::display_message(&report.metadata.title)
    );
    print!("{}", human_quality(&report));
    println!(
        "Sub / Kick: {:.2} dBFS / {:.2} dBFS\n{}\n\nRecommendations:",
        report.quality.sub_bass_dbfs, report.quality.kick_bass_dbfs, report.status
    );
    for recommendation in &report.recommendations {
        println!("  {recommendation}");
    }
    if report.structure.radio_edit {
        return Err(Error::RadioEdit);
    }
    Ok(())
}

fn min_bandwidth_hz(matches: &ArgMatches) -> u32 {
    quality::bandwidth_hz_from_khz(
        matches
            .get_one::<f64>("min-bandwidth-khz")
            .copied()
            .unwrap_or_default(),
    )
}
fn format_duration(seconds: f64) -> String {
    let seconds = seconds as u64;
    format!("{}:{:02}", seconds / 60, seconds % 60)
}
fn format_gain(gain: f64) -> String {
    let sign = if gain > 0.0 { "+" } else { "" };
    format!("{sign}{gain:.1} dB")
}
fn agent_quality(v: &Verification) -> String {
    format!(
        "duration: {} ({})\nbandwidth: {:.1} kHz ({})\ncodec: {}\ndynamics: peak={:.2} dBFS rms={:.2} dBFS gain={}\nstatus: {}\n",
        format_duration(v.metadata.duration),
        v.structure.description,
        v.quality.bandwidth_khz(),
        v.quality.bandwidth_rating,
        v.quality.codec_summary(),
        v.quality.peak_dbfs,
        v.quality.rms_dbfs,
        format_gain(v.quality.suggested_gain_db),
        v.status
    )
}
fn human_quality(v: &Verification) -> String {
    format!(
        "Duration: {} ({})\nBandwidth: {} ({:.1} kHz)\nCodec: {}\nPeak / RMS: {:.2} dBFS / {:.2} dBFS\nGain Offset: {}\n",
        format_duration(v.metadata.duration),
        v.structure.description,
        v.quality.bandwidth_rating,
        v.quality.bandwidth_khz(),
        v.quality.codec_summary(),
        v.quality.peak_dbfs,
        v.quality.rms_dbfs,
        format_gain(v.quality.suggested_gain_db)
    )
}
/// The acquisition summary printed on standard output.
fn summary(target: &str, detail: &AcquireDetail, mode: Mode) -> String {
    use std::fmt::Write;
    let path = cli_command_kit::display_message(&detail.artifact.path);
    let mut text = String::new();
    let selected = detail.selected_candidate.as_ref();
    let metadata = detail.metadata.as_ref();
    let identity = |m: &audio_metadata::metadata::Metadata| {
        format!(
            "\"{} - {}\" ({}, {}) [{}]",
            m.artist,
            m.title,
            m.album,
            m.release_year(),
            m.provider
        )
    };
    // Writing to a String cannot fail.
    if mode == Mode::Agent {
        let _ = writeln!(text, "target: {}", cli_command_kit::display_message(target));
        if let Some(c) = selected {
            let _ = writeln!(text, "candidate: {} [{}] ({})", c.title, c.source, c.url);
        }
        if let Some(v) = &detail.verification {
            text.push_str(&agent_quality(v));
        }
        if let Some(m) = metadata {
            let _ = writeln!(text, "metadata: {}", identity(m));
        }
        let _ = writeln!(text, "output: {path}");
    } else {
        if let Some(c) = selected {
            let _ = writeln!(text, "Selected: \"{}\" [{}]", c.title, c.source);
        }
        if let Some(v) = &detail.verification {
            text.push_str(&human_quality(v));
            let _ = writeln!(
                text,
                "Status: {}",
                v.status.strip_prefix("STATUS: ").unwrap_or(&v.status)
            );
        }
        if let Some(m) = metadata {
            let _ = writeln!(text, "Matched: {}", identity(m));
        }
        let _ = writeln!(text, "DONE: {path}");
    }
    text
}

#[expect(
    clippy::too_many_arguments,
    reason = "each is an independent input of one CLI run"
)]
async fn execute_acquire(
    matches: &ArgMatches,
    query: &str,
    mode: Mode,
    machine: bool,
    progress_on_stdout: bool,
    manager: &cli_deps::Manager,
    reporter: &EnvelopeReporter,
    token: &CancellationToken,
) -> Result<()> {
    let list_candidates = matches.get_flag("list-candidates");
    let options = Options {
        out_dir: PathBuf::from(
            matches
                .get_one::<String>("out-dir")
                .expect("default directory"),
        ),
        sources: matches
            .get_one::<String>("sources")
            .expect("default sources")
            .split(',')
            .map(|s| s.trim().to_owned())
            .collect(),
        skip_verify: matches.get_flag("skip-verify"),
        skip_metadata: matches.get_flag("skip-metadata"),
        interactive: matches.get_flag("interactive"),
        agent: mode == Mode::Agent || machine,
        verbose: matches.get_flag("verbose"),
        min_bandwidth_hz: min_bandwidth_hz(matches),
        list_candidates,
        candidate_url: matches.get_one::<String>("candidate-url").cloned(),
        confirm_fingerprint: matches
            .get_one::<bool>("confirm-fingerprint")
            .copied()
            .unwrap_or(true)
            && !matches.get_flag("skip-fingerprint"),
        debug_since: matches.get_flag("debug").then(std::time::Instant::now),
    };
    options.diagnose("verifying dependencies...");
    ensure(
        manager,
        matches.get_flag("auto-install"),
        if machine { Mode::Agent } else { mode },
        token,
    )
    .await?;
    let pipeline = pipeline(matches, manager, reporter.clone(), token).await?;
    let detail = pipeline.acquire_detailed(query, &options, token).await?;
    if list_candidates {
        return write_json(&JsonExecutionResult {
            target: query.into(),
            status: "candidates".into(),
            candidate_count: detail.candidates.len(),
            candidates: detail.candidates,
            ..Default::default()
        });
    }
    if machine {
        return write_json(&JsonExecutionResult {
            target: query.into(),
            status: "success".into(),
            candidate_count: detail.candidates.len(),
            selected_candidate: detail.selected_candidate,
            output_file: detail.artifact.path,
            verification: detail.verification.as_ref().map(JsonVerification::from),
            metadata: detail.metadata.map(|m| JsonMetadata {
                year: m.release_year(),
                title: m.title,
                artist: m.artist,
                album: m.album,
                source: m.provider,
                cover_art_url: m.cover_url,
            }),
            ..Default::default()
        });
    }
    if !progress_on_stdout {
        print!("{}", summary(query, &detail, mode));
    }
    Ok(())
}
pub fn exit_code(error: &Error) -> u8 {
    match error {
        Error::Cancelled | Error::Dependency(cli_deps::Error::Cancelled) => 130,
        Error::RadioEdit => 2,
        _ => 1,
    }
}
