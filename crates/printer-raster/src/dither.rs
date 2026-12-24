//! Dithering algorithms matching the TypeScript reference bit-for-bit.

use crate::gray::GrayImage;
use printer_protocol::{Gray4Raster, PackedBitmap};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DitherAlgorithm {
    Threshold,
    Adaptive,
    FloydSteinberg,
    Atkinson,
    Bayer,
    JarvisJudiceNinke,
    Stucki,
}

impl Default for DitherAlgorithm {
    fn default() -> Self {
        DitherAlgorithm::Atkinson
    }
}

impl DitherAlgorithm {
    pub fn from_id(id: &str) -> Result<Self, String> {
        match id.to_lowercase().replace('_', "-").as_str() {
            "threshold" => Ok(Self::Threshold),
            "adaptive" => Ok(Self::Adaptive),
            "floyd-steinberg" => Ok(Self::FloydSteinberg),
            "atkinson" => Ok(Self::Atkinson),
            "bayer" => Ok(Self::Bayer),
            "jarvis-judice-ninke" => Ok(Self::JarvisJudiceNinke),
            "stucki" => Ok(Self::Stucki),
            other => Err(format!("Unknown dithering algorithm: {}", other)),
        }
    }

    pub fn id(&self) -> &'static str {
        match self {
            Self::Threshold => "threshold",
            Self::Adaptive => "adaptive",
            Self::FloydSteinberg => "floyd-steinberg",
            Self::Atkinson => "atkinson",
            Self::Bayer => "bayer",
            Self::JarvisJudiceNinke => "jarvis-judice-ninke",
            Self::Stucki => "stucki",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DitherOptions {
    #[serde(default)]
    pub algorithm: Option<DitherAlgorithm>,
    /// Base threshold 0..255 (default 128).
    #[serde(default)]
    pub threshold: Option<u8>,
    /// Diffusion / ordered dithering strength 0..1 (default 1).
    #[serde(default)]
    pub intensity: Option<f64>,
    /// Adaptive threshold window in pixels (default 15).
    #[serde(default, alias = "windowSize")]
    pub window_size: Option<u32>,
    /// Adaptive threshold bias in 0..255 (default 8).
    #[serde(default, alias = "adaptiveOffset")]
    pub adaptive_offset: Option<f64>,
    /// Snake traversal for error diffusion (default true).
    #[serde(default)]
    pub serpentine: Option<bool>,
}

impl Default for DitherOptions {
    fn default() -> Self {
        DitherOptions {
            algorithm: None,
            threshold: None,
            intensity: None,
            window_size: None,
            adaptive_offset: None,
            serpentine: None,
        }
    }
}

struct KernelTap {
    dx: i32,
    dy: i32,
    weight: f64,
}

fn kernel_for(algorithm: DitherAlgorithm) -> Result<&'static [KernelTap], String> {
    const FS: &[KernelTap] = &[
        KernelTap { dx: 1, dy: 0, weight: 7.0 / 16.0 },
        KernelTap { dx: -1, dy: 1, weight: 3.0 / 16.0 },
        KernelTap { dx: 0, dy: 1, weight: 5.0 / 16.0 },
        KernelTap { dx: 1, dy: 1, weight: 1.0 / 16.0 },
    ];
    const ATKINSON: &[KernelTap] = &[
        KernelTap { dx: 1, dy: 0, weight: 1.0 / 8.0 },
        KernelTap { dx: 2, dy: 0, weight: 1.0 / 8.0 },
        KernelTap { dx: -1, dy: 1, weight: 1.0 / 8.0 },
        KernelTap { dx: 0, dy: 1, weight: 1.0 / 8.0 },
        KernelTap { dx: 1, dy: 1, weight: 1.0 / 8.0 },
        KernelTap { dx: 0, dy: 2, weight: 1.0 / 8.0 },
    ];
    const JJN: &[KernelTap] = &[
        KernelTap { dx: 1, dy: 0, weight: 7.0 / 48.0 },
        KernelTap { dx: 2, dy: 0, weight: 5.0 / 48.0 },
        KernelTap { dx: -2, dy: 1, weight: 3.0 / 48.0 },
        KernelTap { dx: -1, dy: 1, weight: 5.0 / 48.0 },
        KernelTap { dx: 0, dy: 1, weight: 7.0 / 48.0 },
        KernelTap { dx: 1, dy: 1, weight: 5.0 / 48.0 },
        KernelTap { dx: 2, dy: 1, weight: 3.0 / 48.0 },
        KernelTap { dx: -2, dy: 2, weight: 1.0 / 48.0 },
        KernelTap { dx: -1, dy: 2, weight: 3.0 / 48.0 },
        KernelTap { dx: 0, dy: 2, weight: 5.0 / 48.0 },
        KernelTap { dx: 1, dy: 2, weight: 3.0 / 48.0 },
        KernelTap { dx: 2, dy: 2, weight: 1.0 / 48.0 },
    ];
    const STUCKI: &[KernelTap] = &[
        KernelTap { dx: 1, dy: 0, weight: 8.0 / 42.0 },
        KernelTap { dx: 2, dy: 0, weight: 4.0 / 42.0 },
        KernelTap { dx: -2, dy: 1, weight: 2.0 / 42.0 },
        KernelTap { dx: -1, dy: 1, weight: 4.0 / 42.0 },
        KernelTap { dx: 0, dy: 1, weight: 8.0 / 42.0 },
        KernelTap { dx: 1, dy: 1, weight: 4.0 / 42.0 },
        KernelTap { dx: 2, dy: 1, weight: 2.0 / 42.0 },
        KernelTap { dx: -2, dy: 2, weight: 1.0 / 42.0 },
        KernelTap { dx: -1, dy: 2, weight: 2.0 / 42.0 },
        KernelTap { dx: 0, dy: 2, weight: 4.0 / 42.0 },
        KernelTap { dx: 1, dy: 2, weight: 2.0 / 42.0 },
        KernelTap { dx: 2, dy: 2, weight: 1.0 / 42.0 },
    ];
    match algorithm {
        DitherAlgorithm::FloydSteinberg => Ok(FS),
        DitherAlgorithm::Atkinson => Ok(ATKINSON),
        DitherAlgorithm::JarvisJudiceNinke => Ok(JJN),
        DitherAlgorithm::Stucki => Ok(STUCKI),
        _ => Err(format!("No diffusion kernel for {:?}", algorithm)),
    }
}

const BAYER8_RAW: [[u8; 8]; 8] = [
    [0, 32, 8, 40, 2, 34, 10, 42],
    [48, 16, 56, 24, 50, 18, 58, 26],
    [12, 44, 4, 36, 14, 46, 6, 38],
    [60, 28, 52, 20, 62, 30, 54, 22],
    [3, 35, 11, 43, 1, 33, 9, 41],
    [51, 19, 59, 27, 49, 17, 57, 25],
    [15, 47, 7, 39, 13, 45, 5, 37],
    [63, 31, 55, 23, 61, 29, 53, 21],
];

#[inline]
fn pack_bit_row(out: &mut [u8], row_offset: usize, x: usize, black: bool) {
    if black {
        out[row_offset + (x >> 3)] |= 1 << (7 - (x & 7));
    }
}

pub fn dither(image: &GrayImage, options: &DitherOptions) -> Result<PackedBitmap, String> {
    let algorithm = options.algorithm.unwrap_or_default();
    let threshold = options.threshold.unwrap_or(128) as f64;
    let intensity = options.intensity.unwrap_or(1.0).clamp(0.0, 1.0);
    let width = image.width as usize;
    let height = image.height as usize;
    let stride = (width + 7) / 8;
    let mut out = vec![0u8; stride * height];
    let data = &image.data;

    if algorithm == DitherAlgorithm::Threshold {
        for y in 0..height {
            let row_offset = y * stride;
            for x in 0..width {
                pack_bit_row(&mut out, row_offset, x, (data[y * width + x] as f64) < threshold);
            }
        }
        return Ok(PackedBitmap { width: image.width, height: image.height, data: out });
    }

    if algorithm == DitherAlgorithm::Adaptive {
        let w = options.window_size.unwrap_or(15).max(1) as usize;
        let half = (w / 2) as i32;
        let offset = options.adaptive_offset.unwrap_or(8.0);
        let iw = width + 1;
        let mut integral = vec![0f64; (width + 1) * (height + 1)];
        for y in 0..height {
            let mut row_sum = 0f64;
            for x in 0..width {
                row_sum += data[y * width + x] as f64;
                integral[(y + 1) * iw + (x + 1)] = integral[y * iw + (x + 1)] + row_sum;
            }
        }
        for y in 0..height {
            let row_offset = y * stride;
            let y0 = (y as i32 - half).max(0) as usize;
            let y1 = (y as i32 + half).min(height as i32 - 1) as usize;
            for x in 0..width {
                let x0 = (x as i32 - half).max(0) as usize;
                let x1 = (x as i32 + half).min(width as i32 - 1) as usize;
                let count = ((x1 - x0 + 1) * (y1 - y0 + 1)) as f64;
                let sum = integral[(y1 + 1) * iw + (x1 + 1)]
                    - integral[y0 * iw + (x1 + 1)]
                    - integral[(y1 + 1) * iw + x0]
                    + integral[y0 * iw + x0];
                let mean = sum / count;
                let local_threshold = mean - offset + (threshold - 128.0) * 0.5;
                pack_bit_row(&mut out, row_offset, x, (data[y * width + x] as f64) < local_threshold);
            }
        }
        return Ok(PackedBitmap { width: image.width, height: image.height, data: out });
    }

    if algorithm == DitherAlgorithm::Bayer {
        for y in 0..height {
            let row_offset = y * stride;
            for x in 0..width {
                let v = data[y * width + x] as f64;
                let m = (BAYER8_RAW[y & 7][x & 7] as f64 + 0.5) / 64.0;
                let t = threshold + (m - 0.5) * 255.0 * intensity;
                pack_bit_row(&mut out, row_offset, x, v < t);
            }
        }
        return Ok(PackedBitmap { width: image.width, height: image.height, data: out });
    }

    let kernel = kernel_for(algorithm)?;
    let mut work: Vec<f32> = data.iter().map(|&v| v as f32).collect();
    let serpentine = options.serpentine.unwrap_or(true);
    let bias = threshold - 128.0;
    for y in 0..height {
        let reverse = serpentine && (y & 1) == 1;
        let row_offset = y * stride;
        for step in 0..width {
            let x = if reverse { width - 1 - step } else { step };
            let idx = y * width + x;
            let old = work[idx] as f64 + bias;
            let new_value = if old < 128.0 { 0.0 } else { 255.0 };
            pack_bit_row(&mut out, row_offset, x, new_value == 0.0);
            let error = (old - new_value) * intensity;
            if error == 0.0 {
                continue;
            }
            for tap in kernel {
                let tx = if reverse { x as i32 - tap.dx } else { x as i32 + tap.dx };
                let ty = y as i32 + tap.dy;
                if tx < 0 || tx >= width as i32 || ty < 0 || ty >= height as i32 {
                    continue;
                }
                work[ty as usize * width + tx as usize] += (error * tap.weight) as f32;
            }
        }
    }
    Ok(PackedBitmap { width: image.width, height: image.height, data: out })
}

/// 1-bit bitmap back to a preview GrayImage (black=0, white=255).
pub fn bitmap_to_preview_gray(bitmap: &PackedBitmap) -> GrayImage {
    crate::gray::bitmap_to_gray(bitmap, 255, 0)
}

/// MXW01 4-bit grayscale raster packer (same as gray::pack_gray4).
pub fn pack_gray4_raster(image: &GrayImage) -> Result<Gray4Raster, String> {
    crate::gray::pack_gray4(image)
}
