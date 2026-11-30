use crate::{Error, Result};
use rustfft::{FftPlanner, num_complex::Complex};
use serde::{Deserialize, Serialize};

pub const TARGET_RMS_DB: f64 = -12.0;
pub const DEFAULT_MIN_BANDWIDTH_HZ: u32 = 19_000;
pub const REDUCED_BANDWIDTH_HZ: u32 = 16_000;
pub const OPUS_MIN_BITRATE_BPS: u32 = 145_000;
pub const OPUS_FLOOR_FROM_MINIMUM_HZ: u32 = 19_000;
pub const MAX_ANALYSIS_RATE: u32 = 48_000;
pub const EXCERPT_SECONDS: usize = 60;
pub const DYNAMICS_SECONDS: usize = 30;
pub const SHORT_TRACK_SECONDS: f64 = 35.0;

pub const REASON_BANDWIDTH_BELOW_MINIMUM: &str = "bandwidth_below_minimum";
pub const REASON_BITRATE_BELOW_MINIMUM: &str = "bitrate_below_minimum";

const SPECTRUM_FRAME_SIZE: usize = 8192;
const SPECTRUM_HOP: usize = SPECTRUM_FRAME_SIZE / 2;
const CUTOFF_BAND_HZ: usize = 50;
const CUTOFF_DROP_DB: f64 = 25.0;
const STOPBAND_FLOOR_DB: f64 = 70.0;
const DYNAMIC_RANGE_DB: f64 = 120.0;
const CUTOFF_SMOOTHING_BANDS: usize = 9;
const BANDWIDTH_STEP_HZ: u32 = 100;
const REFERENCE_TOP_HZ: f64 = 22_000.0;
const SILENT_POWER: f64 = 1e-30;

#[derive(Clone, Copy, Debug)]
struct BitrateFloor {
    label: &'static str,
    from_minimum_hz: u32,
    min_bitrate_bps: u32,
}

fn bitrate_floor(codec: &str) -> Option<BitrateFloor> {
    match codec {
        "opus" => Some(BitrateFloor {
            label: "Opus",
            from_minimum_hz: OPUS_FLOOR_FROM_MINIMUM_HZ,
            min_bitrate_bps: OPUS_MIN_BITRATE_BPS,
        }),
        _ => None,
    }
}

pub fn has_bitrate_floor(codec: &str) -> bool {
    bitrate_floor(codec).is_some()
}

pub fn bandwidth_hz_from_khz(khz: f64) -> u32 {
    if !khz.is_finite() || khz <= 0.0 {
        DEFAULT_MIN_BANDWIDTH_HZ
    } else {
        (khz * 1000.0).round() as u32
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Quality {
    #[serde(default)]
    pub codec: String,
    #[serde(default)]
    pub bitrate_bps: u32,
    pub bandwidth_hz: u32,
    pub bandwidth_rating: String,
    #[serde(default)]
    pub min_bandwidth_hz: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub min_bitrate_bps: u32,
    #[serde(default)]
    pub meets_minimum: bool,
    #[serde(default)]
    pub low_quality_reasons: Vec<String>,
    pub peak_dbfs: f64,
    pub rms_dbfs: f64,
    pub clipping_warning: bool,
    pub low_bandwidth_warning: bool,
    pub sub_bass_dbfs: f64,
    pub kick_bass_dbfs: f64,
    pub suggested_gain_db: f64,
}

fn is_zero(v: &u32) -> bool {
    *v == 0
}

impl Quality {
    pub fn bandwidth_khz(&self) -> f64 {
        f64::from(self.bandwidth_hz) / 1000.0
    }
    pub fn bitrate_kbps(&self) -> f64 {
        f64::from(self.bitrate_bps / 100) / 10.0
    }
    pub fn codec_summary(&self) -> String {
        let codec = if self.codec.is_empty() {
            "unknown"
        } else {
            &self.codec
        };
        if self.bitrate_bps == 0 {
            format!("{codec}, bitrate unmeasured")
        } else {
            format!("{codec} {:.1} kbps", self.bitrate_kbps())
        }
    }
}

fn blackman_harris(n: usize) -> Vec<f64> {
    (0..n)
        .map(|i| {
            let x = std::f64::consts::TAU * i as f64 / n as f64;
            0.35875 - 0.48829 * x.cos() + 0.14128 * (2.0 * x).cos() - 0.01168 * (3.0 * x).cos()
        })
        .collect()
}

fn averaged_power_spectrum(samples: &[f32]) -> Vec<f64> {
    let mut planner = FftPlanner::<f64>::new();
    let fft = planner.plan_fft_forward(SPECTRUM_FRAME_SIZE);
    let window = blackman_harris(samples.len().min(SPECTRUM_FRAME_SIZE));
    let mut power = vec![0.0; SPECTRUM_FRAME_SIZE / 2 + 1];
    let mut buffer = vec![Complex::new(0.0, 0.0); SPECTRUM_FRAME_SIZE];
    let mut frames = 0usize;
    let last_start = samples.len().saturating_sub(SPECTRUM_FRAME_SIZE);
    let mut start = 0;
    while start <= last_start {
        buffer.fill(Complex::new(0.0, 0.0));
        for (i, w) in window.iter().enumerate() {
            buffer[i] = Complex::new(f64::from(samples[start + i]) * *w, 0.0);
        }
        fft.process(&mut buffer);
        for (p, c) in power.iter_mut().zip(buffer.iter()) {
            *p += c.norm_sqr();
        }
        frames += 1;
        if samples.len() <= SPECTRUM_FRAME_SIZE {
            break;
        }
        start += SPECTRUM_HOP;
    }
    if frames > 0 {
        for p in &mut power {
            *p /= frames as f64;
        }
    }
    power
}

fn band_levels_db(power: &[f64], sample_rate: usize) -> Vec<f64> {
    let bin_hz = sample_rate as f64 / SPECTRUM_FRAME_SIZE as f64;
    let bands = (sample_rate as f64 / 2.0 / CUTOFF_BAND_HZ as f64) as usize;
    let mut sums = vec![0.0; bands];
    let mut counts = vec![0usize; bands];
    for (k, &p) in power.iter().enumerate() {
        let b = (k as f64 * bin_hz / CUTOFF_BAND_HZ as f64) as usize;
        if b >= bands {
            break;
        }
        sums[b] += p;
        counts[b] += 1;
    }
    (0..bands)
        .map(|b| 10.0 * (sums[b] / counts[b].max(1) as f64 + SILENT_POWER).log10())
        .collect()
}

fn median(values: &[f64]) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    sorted[sorted.len() / 2]
}

fn median_band_level(levels: &[f64], low_hz: f64, high_hz: f64) -> f64 {
    let low = ((low_hz / CUTOFF_BAND_HZ as f64) as usize).min(levels.len() - 1);
    let high = ((high_hz / CUTOFF_BAND_HZ as f64) as usize)
        .max(low + 1)
        .min(levels.len());
    median(&levels[low..high])
}

fn median_filter(levels: &[f64], width: usize) -> Vec<f64> {
    let half = width / 2;
    (0..levels.len())
        .map(|i| {
            let start = i.saturating_sub(half);
            let end = (i + half + 1).min(levels.len());
            median(&levels[start..end])
        })
        .collect()
}

/// Estimates the high-frequency spectral cliff in 100 Hz steps.
/// Digital silence reports 0 Hz.
pub fn estimate_bandwidth_hz(samples: &[f32], sample_rate: usize) -> u32 {
    let nyquist = sample_rate as f64 / 2.0;
    let levels = band_levels_db(&averaged_power_spectrum(samples), sample_rate);
    if levels.is_empty() {
        return 0;
    }
    let silent_level_db = 10.0 * SILENT_POWER.log10();
    let loudest = levels.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if loudest <= silent_level_db {
        return 0;
    }
    let top = nyquist.min(REFERENCE_TOP_HZ);
    let reference = median_band_level(&levels, top * 10.0 / 22.0, top * 14.0 / 22.0);
    let program = median_band_level(&levels, top * 1.0 / 22.0, top * 4.0 / 22.0);
    let threshold = (reference - CUTOFF_DROP_DB)
        .max(program - STOPBAND_FLOOR_DB)
        .max(loudest - DYNAMIC_RANGE_DB);
    let smoothed = median_filter(&levels, CUTOFF_SMOOTHING_BANDS);
    let mut edge = 0usize;
    for (b, &level) in smoothed.iter().enumerate().rev() {
        if level >= threshold {
            edge = (b + 1) * CUTOFF_BAND_HZ;
            break;
        }
    }
    let reported =
        ((edge as f64 / f64::from(BANDWIDTH_STEP_HZ)).round() as u32) * BANDWIDTH_STEP_HZ;
    let max_step = (nyquist as u32 / BANDWIDTH_STEP_HZ) * BANDWIDTH_STEP_HZ;
    reported.min(max_step)
}

pub fn compute_goertzel_db(samples: &[f32], freq_hz: f64, sample_rate: f64) -> f64 {
    if samples.is_empty() {
        return -120.0;
    }
    let coeff = 2.0 * (std::f64::consts::TAU * freq_hz / sample_rate).cos();
    let mut prev = 0.0;
    let mut prev2 = 0.0;
    for &s in samples {
        let next = f64::from(s) + coeff * prev - prev2;
        prev2 = prev;
        prev = next;
    }
    let power = prev * prev + prev2 * prev2 - coeff * prev * prev2;
    let magnitude = power.max(0.0).sqrt() / samples.len() as f64;
    20.0 * (magnitude + 1e-9).log10()
}

pub fn evaluate_quality(report: &mut Quality, min_bandwidth_hz: u32) {
    let min_hz = if min_bandwidth_hz == 0 {
        DEFAULT_MIN_BANDWIDTH_HZ
    } else {
        min_bandwidth_hz
    };
    report.min_bandwidth_hz = min_hz;
    report.low_bandwidth_warning = report.bandwidth_hz < min_hz;
    report.bandwidth_rating = if report.bandwidth_hz >= DEFAULT_MIN_BANDWIDTH_HZ {
        "High Fidelity (>=19 kHz)"
    } else if report.bandwidth_hz >= REDUCED_BANDWIDTH_HZ {
        "Reduced Bandwidth (16-19 kHz)"
    } else {
        "Low Quality / Transcoded (<16 kHz)"
    }
    .into();
    report.min_bitrate_bps = bitrate_floor(&report.codec)
        .filter(|floor| min_hz >= floor.from_minimum_hz)
        .map_or(0, |floor| floor.min_bitrate_bps);
    let mut reasons = Vec::new();
    if report.low_bandwidth_warning {
        reasons.push(REASON_BANDWIDTH_BELOW_MINIMUM.into());
    }
    if report.bitrate_bps < report.min_bitrate_bps {
        reasons.push(REASON_BITRATE_BELOW_MINIMUM.into());
    }
    report.meets_minimum = reasons.is_empty();
    report.low_quality_reasons = reasons;
}

pub fn analyze_with_stream(
    samples: &[f32],
    rate: usize,
    codec: &str,
    bitrate_bps: u32,
    min_bandwidth_hz: u32,
) -> Result<Quality> {
    if samples.len() < 4 || rate < 2 || samples.iter().any(|v| !v.is_finite()) {
        return Err(Error::Invalid("invalid or empty PCM samples".into()));
    }
    let dyn_slice = &samples[..samples.len().min(DYNAMICS_SECONDS * rate)];
    let mut max_abs = 0.0f64;
    let mut sum_sq = 0.0f64;
    for &s in dyn_slice {
        let v = f64::from(s);
        max_abs = max_abs.max(v.abs());
        sum_sq += v * v;
    }
    let peak_dbfs = 20.0 * (max_abs + 1e-9).log10();
    let rms_dbfs = 20.0 * ((sum_sq / dyn_slice.len() as f64).sqrt() + 1e-9).log10();
    let sub_bass_dbfs = compute_goertzel_db(dyn_slice, 45.0, rate as f64);
    let kick_bass_dbfs = compute_goertzel_db(dyn_slice, 90.0, rate as f64);
    let bandwidth_hz = estimate_bandwidth_hz(samples, rate);
    let mut report = Quality {
        codec: codec.to_owned(),
        bitrate_bps,
        bandwidth_hz,
        peak_dbfs: (peak_dbfs * 100.0).round() / 100.0,
        rms_dbfs: (rms_dbfs * 100.0).round() / 100.0,
        clipping_warning: peak_dbfs >= -0.1,
        sub_bass_dbfs: (sub_bass_dbfs * 100.0).round() / 100.0,
        kick_bass_dbfs: (kick_bass_dbfs * 100.0).round() / 100.0,
        suggested_gain_db: ((TARGET_RMS_DB - rms_dbfs) * 10.0).round() / 10.0,
        ..Default::default()
    };
    evaluate_quality(&mut report, min_bandwidth_hz);
    Ok(report)
}

pub fn analyze(samples: &[f32], rate: usize) -> Result<Quality> {
    analyze_with_stream(samples, rate, "", 0, DEFAULT_MIN_BANDWIDTH_HZ)
}

fn bitrate_shortfall(report: &Quality) -> String {
    let label = bitrate_floor(&report.codec).map_or(report.codec.as_str(), |f| f.label);
    let floor_kbps = report.min_bitrate_bps / 1000;
    if report.bitrate_bps == 0 {
        format!("{label} average bitrate could not be measured; it needs {floor_kbps} kbps")
    } else {
        format!(
            "{label} average bitrate {:.1} kbps is below {floor_kbps} kbps",
            report.bitrate_kbps()
        )
    }
}

pub fn quality_recommendations(report: &Quality) -> Vec<String> {
    let mut recs = Vec::new();
    if report.low_bandwidth_warning {
        recs.push(format!(
            "LOW BANDWIDTH: Frequency cutoff ({} Hz) below minimum threshold ({} Hz).",
            report.bandwidth_hz, report.min_bandwidth_hz
        ));
    } else if report.meets_minimum {
        recs.push(format!(
            "AUDIO BANDWIDTH: Clean frequency response ({}).",
            report.bandwidth_rating
        ));
    } else {
        recs.push(format!(
            "AUDIO BANDWIDTH: Frequency cutoff {:.1} kHz reaches the {:.1} kHz minimum; see LOW BITRATE.",
            report.bandwidth_khz(),
            f64::from(report.min_bandwidth_hz) / 1000.0
        ));
    }
    if report
        .low_quality_reasons
        .iter()
        .any(|r| r == REASON_BITRATE_BELOW_MINIMUM)
    {
        let label = bitrate_floor(&report.codec).map_or(report.codec.as_str(), |f| f.label);
        recs.push(format!(
            "LOW BITRATE: {} at a {:.1} kHz minimum. {label} frequency cutoffs do not reflect bitrate.",
            bitrate_shortfall(report),
            f64::from(report.min_bandwidth_hz) / 1000.0
        ));
    }
    recs
}

pub fn fidelity_status(radio_edit: bool, report: &Quality) -> String {
    let reasons: Vec<String> = report
        .low_quality_reasons
        .iter()
        .filter_map(|r| match r.as_str() {
            REASON_BANDWIDTH_BELOW_MINIMUM => Some(format!(
                "frequency cutoff {:.1} kHz is below the {:.1} kHz minimum",
                report.bandwidth_khz(),
                f64::from(report.min_bandwidth_hz) / 1000.0
            )),
            REASON_BITRATE_BELOW_MINIMUM => Some(bitrate_shortfall(report)),
            _ => None,
        })
        .collect();
    let reason_text = reasons.join("; ");
    if radio_edit && !report.meets_minimum {
        return format!("STATUS: Low audio quality detected ({reason_text}) and is a radio edit.");
    }
    if radio_edit {
        return "STATUS: Downloaded track is a radio edit.".into();
    }
    if !report.meets_minimum {
        return format!("STATUS: Low audio quality detected ({reason_text}).");
    }
    let mut default_bar = report.clone();
    evaluate_quality(&mut default_bar, DEFAULT_MIN_BANDWIDTH_HZ);
    if !default_bar.meets_minimum {
        return "STATUS: Standard fidelity audio suitable for mixing.".into();
    }
    "STATUS: High fidelity audio suitable for mixing.".into()
}

pub fn parse_time_base(time_base: &str) -> Option<(i64, i64)> {
    let (n, d) = time_base.split_once('/')?;
    let num: i64 = n.trim().parse().ok()?;
    let den: i64 = d.trim().parse().ok()?;
    (num > 0 && den > 0).then_some((num, den))
}

pub fn packet_bitrate(data: &[u8], time_base: &str, fallback_seconds: f64) -> u32 {
    let mut total_bytes = 0i64;
    let mut ticks = 0i64;
    let mut packets = 0usize;
    let mut timed = true;
    for raw_line in data.split(|&b| b == b'\n') {
        let line = std::str::from_utf8(raw_line).unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        packets += 1;
        let mut duration = 0i64;
        for item in line.split('|') {
            if let Some((key, value)) = item.split_once('=')
                && let Ok(n) = value.trim().parse::<i64>()
            {
                match key.trim() {
                    "size" => total_bytes += n,
                    "duration" => duration = n,
                    _ => {}
                }
            }
        }
        if duration <= 0 {
            timed = false;
        } else {
            ticks += duration;
        }
    }
    let seconds = if let Some((num, den)) = parse_time_base(time_base)
        && timed
        && packets > 0
    {
        ticks as f64 * num as f64 / den as f64
    } else {
        fallback_seconds
    };
    if total_bytes <= 0 || !seconds.is_finite() || seconds <= 0.0 {
        return 0;
    }
    ((total_bytes as f64 * 8.0) / seconds).round() as u32
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Structure {
    pub radio_edit: bool,
    pub extended: bool,
    pub description: String,
    pub keywords: Vec<String>,
    pub intro_beats: bool,
    pub outro_beats: bool,
}
pub fn structure(title: &str, duration: f64) -> Structure {
    let title = title.to_lowercase();
    let radio: Vec<_> = [
        "radio edit",
        "short edit",
        "radio version",
        "single edit",
        "short version",
        "tiktok edit",
    ]
    .into_iter()
    .filter(|s| title.contains(s))
    .collect();
    let extended: Vec<_> = [
        "original mix",
        "extended mix",
        "club mix",
        "dub mix",
        "extended version",
        "12 inch",
        "vip mix",
    ]
    .into_iter()
    .filter(|s| title.contains(s))
    .collect();
    let description = if !radio.is_empty() {
        "Radio Edit"
    } else if !extended.is_empty() {
        "Original / Extended DJ Mix"
    } else if duration <= 240.0 {
        "Short Track (<= 4.0 mins)"
    } else if duration >= 300.0 {
        "Full Length Track (> 5.0 mins)"
    } else {
        "Standard Track (4.0 - 5.0 mins)"
    };
    Structure {
        radio_edit: !radio.is_empty(),
        extended: !extended.is_empty() || (duration >= 300.0 && radio.is_empty()),
        description: description.into(),
        keywords: radio
            .into_iter()
            .chain(extended)
            .map(str::to_owned)
            .collect(),
        intro_beats: duration > 210.0,
        outro_beats: duration > 210.0,
    }
}
