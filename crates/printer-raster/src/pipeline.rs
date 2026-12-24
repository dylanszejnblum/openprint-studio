//! Shared enhancement -> dither pipeline.

use crate::dither::{dither, DitherOptions};
use crate::gray::GrayImage;
use crate::ops::{
    adjust_brightness, adjust_contrast, adjust_exposure, adjust_gamma, auto_contrast, invert, resize_gray,
    sharpen, trim_whitespace,
};
use printer_protocol::PackedBitmap;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RasterSettings {
    /// Target width in dots; image is resized preserving aspect ratio.
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub brightness: Option<f64>,
    #[serde(default)]
    pub contrast: Option<f64>,
    #[serde(default)]
    pub gamma: Option<f64>,
    #[serde(default)]
    pub exposure: Option<f64>,
    #[serde(default)]
    pub sharpness: Option<f64>,
    #[serde(default, alias = "autoContrast")]
    pub auto_contrast: Option<bool>,
    #[serde(default)]
    pub invert: Option<bool>,
    #[serde(default)]
    pub trim: Option<bool>,
    #[serde(flatten)]
    pub dither: DitherOptions,
}

impl Default for RasterSettings {
    fn default() -> Self {
        RasterSettings {
            width: None,
            brightness: None,
            contrast: None,
            gamma: None,
            exposure: None,
            sharpness: None,
            auto_contrast: None,
            invert: None,
            trim: None,
            dither: DitherOptions::default(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct RasterResult {
    pub gray: GrayImage,
    pub bitmap: PackedBitmap,
}

/// The returned bitmap is exactly what the protocol encoder transmits.
pub fn process_gray_image(source: &GrayImage, settings: &RasterSettings) -> Result<RasterResult, String> {
    let mut gray = source.clone();
    if let Some(width) = settings.width {
        if width > 0 && width != gray.width {
            let height = (((gray.height as u64) * (width as u64)) / gray.width as u64).max(1) as u32;
            gray = resize_gray(&gray, width, height, crate::ops::ResampleMode::Bilinear)?;
        }
    }
    if settings.trim.unwrap_or(false) {
        gray = trim_whitespace(&gray, 0, 250);
    }
    if settings.auto_contrast.unwrap_or(false) {
        gray = auto_contrast(&gray, 0.005);
    }
    if let Some(b) = settings.brightness {
        if b != 0.0 {
            gray = adjust_brightness(&gray, b);
        }
    }
    if let Some(c) = settings.contrast {
        if c != 1.0 {
            gray = adjust_contrast(&gray, c);
        }
    }
    if let Some(g) = settings.gamma {
        if g != 1.0 {
            gray = adjust_gamma(&gray, g)?;
        }
    }
    if let Some(e) = settings.exposure {
        if e != 0.0 {
            gray = adjust_exposure(&gray, e);
        }
    }
    if let Some(s) = settings.sharpness {
        if s != 0.0 {
            gray = sharpen(&gray, s);
        }
    }
    if settings.invert.unwrap_or(false) {
        gray = invert(&gray);
    }
    let bitmap = dither(&gray, &settings.dither)?;
    Ok(RasterResult { gray, bitmap })
}
