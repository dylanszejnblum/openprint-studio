//! Job encoding into transmission steps for both protocols.

use crate::frames::{
    cat_cmd, cat_frame, mxw_cmd, mxw_frame, reverse_bits, u16le, Protocol,
};
use crate::profiles::{dots_per_mm, PrinterProfile};
use serde::{Deserialize, Serialize};

/// 1-bit raster, row-major, MSB-first per byte, bit set = black dot.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PackedBitmap {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl PackedBitmap {
    pub fn stride(&self) -> usize {
        (self.width as usize + 7) / 8
    }

    pub fn pixel(&self, x: u32, y: u32) -> bool {
        if x >= self.width || y >= self.height {
            return false;
        }
        let stride = self.stride();
        let idx = y as usize * stride + (x as usize) / 8;
        let bit = 7 - (x as usize % 8);
        ((self.data.get(idx).copied().unwrap_or(0) >> bit) & 1) == 1
    }

    pub fn set_pixel(&mut self, x: u32, y: u32, black: bool) {
        if x >= self.width || y >= self.height {
            return;
        }
        let stride = self.stride();
        let idx = y as usize * stride + (x as usize) / 8;
        if idx >= self.data.len() {
            return;
        }
        let mask = 1u8 << (7 - (x as usize % 8));
        if black {
            self.data[idx] |= mask;
        } else {
            self.data[idx] &= !mask;
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum WaitValidation {
    Any,
    FirstByteZero,
}

impl WaitValidation {
    pub fn accepts(&self, payload: &[u8]) -> bool {
        match self {
            WaitValidation::Any => true,
            WaitValidation::FirstByteZero => payload.is_empty() || payload[0] == 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WaitCondition {
    pub command: u8,
    pub timeout_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub validate: Option<WaitValidation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

impl WaitCondition {
    pub fn accepts(&self, payload: &[u8]) -> bool {
        match &self.validate {
            Some(v) => v.accepts(payload),
            None => true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    Control,
    Data,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TransmissionStep {
    pub channel: Channel,
    /// Empty data = wait-only step.
    pub data: Vec<u8>,
    pub delay_after_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_for: Option<WaitCondition>,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct JobMetadata {
    pub raster_width: u32,
    pub raster_height: u32,
    pub padded_rows: u32,
    pub feed_rows: u32,
    pub paper_width_mm: f64,
    pub paper_length_mm: f64,
    pub black_pixels: u64,
    pub black_percent: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EncodedJob {
    pub profile_id: String,
    pub protocol: Protocol,
    pub width_px: u32,
    pub steps: Vec<TransmissionStep>,
    pub total_bytes: u64,
    pub data_bytes: u64,
    pub estimated_ms: u64,
    pub metadata: JobMetadata,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Gray4Raster {
    pub rows: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EncodeOptions {
    #[serde(default, alias = "energy")]
    pub energy: Option<u16>,
    #[serde(default)]
    pub speed: Option<u8>,
    #[serde(default, alias = "feedRows")]
    pub feed_rows: Option<u16>,
    #[serde(default)]
    pub rle: Option<bool>,
    #[serde(default, alias = "leadingBlankRows")]
    pub leading_blank_rows: Option<u32>,
    #[serde(default, alias = "trailingBlankRows")]
    pub trailing_blank_rows: Option<u32>,
    #[serde(default)]
    pub quality: Option<u8>,
    #[serde(default)]
    pub setup: Option<bool>,
    #[serde(default)]
    pub lattice: Option<bool>,
    #[serde(default)]
    pub density: Option<u8>,
    #[serde(default)]
    pub gray4: Option<Gray4Raster>,
    #[serde(default, alias = "noPadding")]
    pub no_padding: Option<bool>,
}

pub fn count_black_pixels(bitmap: &PackedBitmap) -> u64 {
    let stride = bitmap.stride();
    let mut black = 0u64;
    for y in 0..bitmap.height as usize {
        for x in 0..bitmap.width as usize {
            let byte = bitmap.data.get(y * stride + (x >> 3)).copied().unwrap_or(0);
            if (byte >> (7 - (x & 7))) & 1 == 1 {
                black += 1;
            }
        }
    }
    black
}

pub fn blank_row(stride: usize) -> Vec<u8> {
    vec![0u8; stride]
}

/// Cat protocol A2 raw row: leftmost pixel is bit 0, so each MSB-first byte is bit-reversed.
pub fn encode_cat_raw_row(row_msb_first: &[u8]) -> Vec<u8> {
    row_msb_first.iter().map(|b| reverse_bits(*b)).collect()
}

/// Cat protocol BF RLE row. Returns None when the run payload is larger than the raw row.
pub fn encode_cat_rle_row(row_msb_first: &[u8], width_px: u32) -> Option<Vec<u8>> {
    let max_payload = row_msb_first.len();
    let mut out = Vec::new();
    let get_bit = |x: u32| -> u8 {
        let idx = (x >> 3) as usize;
        let byte = row_msb_first.get(idx).copied().unwrap_or(0);
        (byte >> (7 - (x & 7))) & 1
    };
    let mut x = 0u32;
    while x < width_px {
        let bit = get_bit(x);
        let mut run = 1u32;
        while x + run < width_px && run < 127 {
            if get_bit(x + run) != bit {
                break;
            }
            run += 1;
        }
        out.push((if bit == 1 { 0x80 } else { 0x00 }) | (run as u8));
        if out.len() > max_payload {
            return None;
        }
        x += run;
    }
    Some(out)
}

pub struct EncodedCatRow {
    pub command: u8,
    pub payload: Vec<u8>,
    pub encoding: &'static str,
}

pub fn encode_cat_row(row_msb_first: &[u8], width_px: u32, allow_rle: bool) -> EncodedCatRow {
    if allow_rle {
        if let Some(rle) = encode_cat_rle_row(row_msb_first, width_px) {
            if rle.len() <= row_msb_first.len() {
                return EncodedCatRow {
                    command: cat_cmd::RLE_ROW,
                    payload: rle,
                    encoding: "rle",
                };
            }
        }
    }
    EncodedCatRow {
        command: cat_cmd::RAW_ROW,
        payload: encode_cat_raw_row(row_msb_first),
        encoding: "raw",
    }
}

fn assert_bitmap(bitmap: &PackedBitmap, width_px: u32) -> Result<Vec<&[u8]>, String> {
    if bitmap.width != width_px {
        return Err(format!(
            "Bitmap width {} does not match print head width {}",
            bitmap.width, width_px
        ));
    }
    let stride = bitmap.stride();
    let expected = stride * bitmap.height as usize;
    if bitmap.data.len() < expected {
        return Err(format!(
            "Bitmap data too short: expected {}, got {}",
            expected,
            bitmap.data.len()
        ));
    }
    Ok((0..bitmap.height as usize)
        .map(|y| &bitmap.data[y * stride..(y + 1) * stride])
        .collect())
}

fn cat_step(command: u8, payload: &[u8], label: &str, progress: Option<f32>, prefix: Option<&[u8]>) -> TransmissionStep {
    let frame = cat_frame(command, payload, 0);
    let mut data = Vec::with_capacity(frame.len() + prefix.map(|p| p.len()).unwrap_or(0));
    if let Some(p) = prefix {
        data.extend_from_slice(p);
    }
    data.extend_from_slice(&frame);
    TransmissionStep {
        channel: Channel::Control,
        data,
        delay_after_ms: 0,
        wait_for: None,
        label: label.to_string(),
        progress,
    }
}

pub fn encode_cat_job(
    bitmap: &PackedBitmap,
    profile: &PrinterProfile,
    options: &EncodeOptions,
) -> Result<EncodedJob, String> {
    let rows = assert_bitmap(bitmap, profile.width_px)?;
    let stride = (profile.width_px as usize + 7) / 8;
    let mut steps: Vec<TransmissionStep> = Vec::new();
    let energy = options.energy.or(profile.energy).unwrap_or(12000);
    let speed = options.speed.or(profile.speed).unwrap_or(30);
    let feed_speed = profile.feed_speed.unwrap_or(25);
    let feed_rows = options.feed_rows.or(profile.feed_rows).unwrap_or(96);
    let quality = options.quality.or(profile.quality).unwrap_or(0x33);
    let allow_rle = options.rle.or(profile.supports_rle).unwrap_or(true);
    let setup = options.setup.or(profile.include_setup).unwrap_or(false);
    let lattice = options.lattice.or(profile.include_lattice).unwrap_or(true);
    let leading = options.leading_blank_rows.or(profile.leading_blank_rows).unwrap_or(0);
    let trailing = options.trailing_blank_rows.or(profile.trailing_blank_rows).unwrap_or(0);
    let prefix: Option<[u8; 1]> = if profile.prefix_a3.unwrap_or(false) { Some([0x12]) } else { None };
    let mut first_a3 = true;

    let mut push_a3 = |steps: &mut Vec<TransmissionStep>, label: &str| {
        let pref: Option<&[u8]> = if first_a3 { prefix.as_ref().map(|p| p.as_slice()) } else { None };
        steps.push(cat_step(cat_cmd::STATE, &[0x00], label, None, pref));
        first_a3 = false;
    };

    if setup {
        steps.push(cat_step(cat_cmd::DEVICE_INFO, &[0x00], "Query device info", None, None));
        push_a3(&mut steps, "Query device state");
    }
    push_a3(&mut steps, "Start session");
    steps.push(cat_step(cat_cmd::QUALITY, &[quality], "Set quality", None, None));
    if lattice {
        steps.push(cat_step(
            cat_cmd::LATTICE,
            &[0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c],
            "Lattice start",
            None,
            None,
        ));
    }
    steps.push(cat_step(cat_cmd::ENERGY, &u16le(energy), &format!("Set energy {}", energy), None, None));
    steps.push(cat_step(cat_cmd::PRINT_MODE, &[0x00], "Image mode", None, None));
    steps.push(cat_step(cat_cmd::SPEED, &[speed], &format!("Print speed {}", speed), None, None));

    let total_rows = leading + bitmap.height + trailing;
    let blank = vec![0u8; stride];
    let push_blank = |steps: &mut Vec<TransmissionStep>, count: u32, label: &str| {
        for _ in 0..count {
            let enc = encode_cat_row(&blank, profile.width_px, allow_rle);
            steps.push(cat_step(enc.command, &enc.payload, label, None, None));
        }
    };
    push_blank(&mut steps, leading, "Leading blank row");

    for (y, row) in rows.iter().enumerate() {
        let enc = encode_cat_row(row, profile.width_px, allow_rle);
        let progress = 0.05 + (0.85 * (y as f32 + 1.0)) / (total_rows.max(1) as f32);
        steps.push(cat_step(enc.command, &enc.payload, &format!("Row {}/{}", y + 1, rows.len()), Some(progress), None));
    }
    push_blank(&mut steps, trailing, "Trailing blank row");

    steps.push(cat_step(cat_cmd::SPEED, &[feed_speed], &format!("Feed speed {}", feed_speed), None, None));
    let feed_commands = profile.feed_commands.unwrap_or(2);
    for _ in 0..feed_commands {
        steps.push(cat_step(cat_cmd::FEED, &u16le(feed_rows), &format!("Feed {} rows", feed_rows), Some(0.95), None));
    }
    if feed_commands > 1 {
        steps.push(cat_step(cat_cmd::SPEED, &[feed_speed], &format!("Feed speed {}", feed_speed), None, None));
    }
    if lattice {
        steps.push(cat_step(
            cat_cmd::LATTICE,
            &[0xaa, 0x55, 0x17, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x17],
            "Lattice end",
            None,
            None,
        ));
    }
    push_a3(&mut steps, "Query final state");
    if let Some(last) = steps.last_mut() {
        last.progress = Some(1.0);
    }

    let data_bytes = bitmap.height as u64 * stride as u64;
    let total_bytes: u64 = steps.iter().map(|s| s.data.len() as u64).sum();
    let black_pixels = count_black_pixels(bitmap);
    let mm_per_row = 25.4 / profile.dpi as f64;
    let metadata = JobMetadata {
        raster_width: bitmap.width,
        raster_height: bitmap.height,
        padded_rows: bitmap.height,
        feed_rows: feed_rows as u32,
        paper_width_mm: bitmap.width as f64 / dots_per_mm(profile),
        paper_length_mm: (total_rows as f64 + feed_rows as f64) * mm_per_row,
        black_pixels,
        black_percent: if bitmap.height > 0 {
            black_pixels as f64 / (bitmap.width as f64 * bitmap.height as f64) * 100.0
        } else {
            0.0
        },
        warnings: Vec::new(),
    };
    let estimated_ms = estimate_transmission_ms(total_bytes + data_bytes, metadata.padded_rows, profile);
    Ok(EncodedJob {
        profile_id: profile.id.clone(),
        protocol: profile.protocol,
        width_px: profile.width_px,
        steps,
        total_bytes,
        data_bytes,
        estimated_ms,
        metadata,
    })
}

pub fn encode_mxw01_job(
    bitmap: &PackedBitmap,
    profile: &PrinterProfile,
    options: &EncodeOptions,
) -> Result<EncodedJob, String> {
    let (rows_data, row_bytes, mode, source_rows): (Vec<u8>, usize, u8, u32);
    if let Some(gray4) = &options.gray4 {
        row_bytes = (profile.width_px / 2) as usize;
        let needed = row_bytes * gray4.rows as usize;
        if gray4.data.len() < needed {
            return Err("gray4 raster data too short".into());
        }
        rows_data = gray4.data[..needed].to_vec();
        mode = 2;
        source_rows = gray4.rows;
    } else {
        let rows = assert_bitmap(bitmap, profile.width_px)?;
        row_bytes = (profile.width_px / 8) as usize;
        source_rows = rows.len() as u32;
        let mut data = vec![0u8; row_bytes * rows.len()];
        for (y, row) in rows.iter().enumerate() {
            for (x, b) in row.iter().enumerate() {
                data[y * row_bytes + x] = reverse_bits(*b);
            }
        }
        rows_data = data;
        mode = 0;
    }

    let min_rows = if options.no_padding.unwrap_or(false) {
        0
    } else {
        profile.min_rows.unwrap_or(90)
    };
    let padded_rows = source_rows.max(min_rows);
    if padded_rows > 0xffff {
        return Err(format!("Too many rows for MXW01 start command: {}", padded_rows));
    }
    let mut full_raster = vec![0u8; row_bytes * padded_rows as usize];
    full_raster[..rows_data.len()].copy_from_slice(&rows_data);

    let density = options.density.or(profile.density).unwrap_or(0x5d);
    let mut steps = Vec::new();
    steps.push(TransmissionStep {
        channel: Channel::Control,
        data: mxw_frame(mxw_cmd::INTENSITY, &[density]),
        delay_after_ms: 50,
        wait_for: None,
        label: format!("Set intensity {}", density),
        progress: Some(0.01),
    });
    steps.push(TransmissionStep {
        channel: Channel::Control,
        data: mxw_frame(mxw_cmd::STATUS, &[0x00]),
        delay_after_ms: 0,
        wait_for: Some(WaitCondition {
            command: mxw_cmd::STATUS,
            timeout_ms: 5000,
            validate: None,
            description: Some("Status reply".into()),
        }),
        label: "Query status".into(),
        progress: Some(0.02),
    });
    let start_payload = [padded_rows as u8, (padded_rows >> 8) as u8, 0x30, mode];
    steps.push(TransmissionStep {
        channel: Channel::Control,
        data: mxw_frame(mxw_cmd::START, &start_payload),
        delay_after_ms: 0,
        wait_for: Some(WaitCondition {
            command: mxw_cmd::START,
            timeout_ms: 5000,
            validate: Some(WaitValidation::FirstByteZero),
            description: Some("Start print acknowledgment".into()),
        }),
        label: format!(
            "Start print ({} rows, {})",
            padded_rows,
            if mode == 2 { "4-bit gray" } else { "1-bit" }
        ),
        progress: Some(0.04),
    });

    let chunk_size = profile.chunk_size.max(1).min(row_bytes * 4).min(200);
    let total_chunks = (full_raster.len() + chunk_size - 1) / chunk_size;
    let mut offset = 0usize;
    let mut i = 0usize;
    while offset < full_raster.len() {
        let end = (offset + chunk_size).min(full_raster.len());
        steps.push(TransmissionStep {
            channel: Channel::Data,
            data: full_raster[offset..end].to_vec(),
            delay_after_ms: profile.write_delay_ms,
            wait_for: None,
            label: format!("Raster {}/{}", offset, full_raster.len()),
            progress: Some(0.04 + (0.9 * (i + 1) as f32) / total_chunks.max(1) as f32),
        });
        offset = end;
        i += 1;
    }
    steps.push(TransmissionStep {
        channel: Channel::Control,
        data: mxw_frame(mxw_cmd::FLUSH, &[0x00]),
        delay_after_ms: 50,
        wait_for: None,
        label: "Flush data".into(),
        progress: Some(0.95),
    });
    steps.push(TransmissionStep {
        channel: Channel::Control,
        data: Vec::new(),
        delay_after_ms: 0,
        wait_for: Some(WaitCondition {
            command: mxw_cmd::COMPLETE,
            timeout_ms: (20_000u64 + padded_rows as u64 * 50).min(600_000),
            validate: None,
            description: Some("Print complete".into()),
        }),
        label: "Wait for print complete".into(),
        progress: Some(1.0),
    });

    let black_pixels = if options.gray4.is_none() {
        count_black_pixels(bitmap)
    } else {
        0
    };
    let total_bytes: u64 = steps.iter().map(|s| s.data.len() as u64).sum();
    let metadata = JobMetadata {
        raster_width: profile.width_px,
        raster_height: if options.gray4.is_some() { source_rows } else { bitmap.height },
        padded_rows,
        feed_rows: 0,
        paper_width_mm: profile.width_px as f64 / dots_per_mm(profile),
        paper_length_mm: padded_rows as f64 * (25.4 / profile.dpi as f64),
        black_pixels,
        black_percent: if options.gray4.is_some() || bitmap.height == 0 {
            0.0
        } else {
            black_pixels as f64 / (bitmap.width as f64 * bitmap.height as f64) * 100.0
        },
        warnings: Vec::new(),
    };
    let estimated_ms = estimate_transmission_ms(total_bytes, padded_rows, profile);
    Ok(EncodedJob {
        profile_id: profile.id.clone(),
        protocol: profile.protocol,
        width_px: profile.width_px,
        steps,
        total_bytes,
        data_bytes: full_raster.len() as u64,
        estimated_ms,
        metadata,
    })
}

pub fn encode_job(
    bitmap: &PackedBitmap,
    profile: &PrinterProfile,
    options: &EncodeOptions,
) -> Result<EncodedJob, String> {
    match profile.protocol {
        Protocol::Mxw01 => encode_mxw01_job(bitmap, profile, options),
        Protocol::Cat5178 => encode_cat_job(bitmap, profile, options),
    }
}

pub fn estimate_transmission_ms(bytes: u64, rows: u32, profile: &PrinterProfile) -> u64 {
    let chunk = profile.chunk_size.max(1) as f64;
    let transfer_ms = match profile.protocol {
        Protocol::Mxw01 => (bytes as f64 / chunk) * profile.write_delay_ms as f64 + 250.0,
        Protocol::Cat5178 => (bytes as f64 / chunk) * profile.write_delay_ms as f64 + 100.0,
    };
    let mechanical_ms = rows as f64 * 25.0;
    (transfer_ms + mechanical_ms).round() as u64
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PaperEstimate {
    pub width_px: u32,
    pub rows: u32,
    pub paper_width_mm: f64,
    pub paper_length_mm: f64,
    pub bytes: u64,
    pub estimated_seconds: f64,
    pub black_percent: f64,
    pub high_density: bool,
    pub long_job: bool,
}

pub fn estimate_paper(
    bitmap: &PackedBitmap,
    profile: &PrinterProfile,
    options: &EncodeOptions,
) -> Result<PaperEstimate, String> {
    let job = encode_job(bitmap, profile, options)?;
    let rows = job.metadata.padded_rows + job.metadata.feed_rows;
    let mm_per_row = 25.4 / profile.dpi as f64;
    let paper_length = rows as f64 * mm_per_row;
    let round1 = |v: f64| (v * 10.0).round() / 10.0;
    Ok(PaperEstimate {
        width_px: bitmap.width,
        rows,
        paper_width_mm: round1(bitmap.width as f64 / dots_per_mm(profile)),
        paper_length_mm: round1(paper_length),
        bytes: job.total_bytes,
        estimated_seconds: (job.estimated_ms as f64 / 100.0).round() / 10.0,
        black_percent: round1(job.metadata.black_percent),
        high_density: job.metadata.black_percent > 35.0,
        long_job: paper_length > 500.0,
    })
}
