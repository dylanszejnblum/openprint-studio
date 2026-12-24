//! Grayscale image operations matching the TypeScript reference semantics.

use crate::gray::GrayImage;

#[inline]
fn clamp_u8(v: f64) -> u8 {
    if v.is_nan() {
        return 0;
    }
    let r = v.round();
    if r <= 0.0 {
        0
    } else if r >= 255.0 {
        255
    } else {
        r as u8
    }
}

fn map_pixels(image: &GrayImage, f: impl Fn(f64) -> f64) -> GrayImage {
    GrayImage {
        width: image.width,
        height: image.height,
        data: image.data.iter().map(|&v| clamp_u8(f(v as f64))).collect(),
    }
}

/// brightness delta in [-1, 1].
pub fn adjust_brightness(image: &GrayImage, delta: f64) -> GrayImage {
    let d = delta * 255.0;
    map_pixels(image, |v| v + d)
}

/// contrast factor, 1 = unchanged.
pub fn adjust_contrast(image: &GrayImage, factor: f64) -> GrayImage {
    map_pixels(image, |v| (v - 128.0) * factor + 128.0)
}

/// gamma > 1 brightens midtones, < 1 darkens.
pub fn adjust_gamma(image: &GrayImage, gamma: f64) -> Result<GrayImage, String> {
    if !(gamma > 0.0) {
        return Err("gamma must be positive".into());
    }
    let mut lut = [0u8; 256];
    for i in 0..256 {
        lut[i] = clamp_u8(255.0 * (i as f64 / 255.0).powf(1.0 / gamma));
    }
    Ok(GrayImage {
        width: image.width,
        height: image.height,
        data: image.data.iter().map(|&v| lut[v as usize]).collect(),
    })
}

/// exposure in stops: positive brightens.
pub fn adjust_exposure(image: &GrayImage, stops: f64) -> GrayImage {
    let factor = 2f64.powf(stops);
    map_pixels(image, |v| v * factor)
}

pub fn invert(image: &GrayImage) -> GrayImage {
    map_pixels(image, |v| 255.0 - v)
}

/// Stretch histogram levels using percentiles.
pub fn auto_contrast(image: &GrayImage, cutoff: f64) -> GrayImage {
    let mut hist = [0u64; 256];
    for &v in &image.data {
        hist[v as usize] += 1;
    }
    let total = image.data.len() as f64;
    if total == 0.0 {
        return image.clone();
    }
    let low_target = total * cutoff;
    let high_target = total * (1.0 - cutoff);
    let mut acc = 0.0f64;
    let mut low = 0usize;
    for v in 0..256 {
        acc += hist[v] as f64;
        if acc >= low_target && hist[v] > 0 {
            low = v;
            break;
        }
    }
    acc = 0.0;
    let mut high = 255usize;
    for v in 0..256 {
        acc += hist[v] as f64;
        if acc >= high_target && hist[v] > 0 {
            high = v;
            break;
        }
    }
    if high <= low {
        return image.clone();
    }
    let scale = 255.0 / (high - low) as f64;
    let mut lut = [0u8; 256];
    for v in 0..256 {
        lut[v] = clamp_u8((v as f64 - low as f64) * scale);
    }
    GrayImage {
        width: image.width,
        height: image.height,
        data: image.data.iter().map(|&v| lut[v as usize]).collect(),
    }
}

/// Simple 3x3 box blur.
pub fn blur(image: &GrayImage, passes: u32) -> GrayImage {
    let w = image.width as usize;
    let h = image.height as usize;
    let mut src = image.data.clone();
    let mut dst = vec![0u8; src.len()];
    for _ in 0..passes {
        for y in 0..h {
            for x in 0..w {
                let mut sum = 0u32;
                let mut count = 0u32;
                for dy in -1i32..=1 {
                    let yy = y as i32 + dy;
                    if yy < 0 || yy >= h as i32 {
                        continue;
                    }
                    for dx in -1i32..=1 {
                        let xx = x as i32 + dx;
                        if xx < 0 || xx >= w as i32 {
                            continue;
                        }
                        sum += src[yy as usize * w + xx as usize] as u32;
                        count += 1;
                    }
                }
                dst[y * w + x] = clamp_u8(sum as f64 / count as f64);
            }
        }
        std::mem::swap(&mut src, &mut dst);
    }
    GrayImage { width: image.width, height: image.height, data: src }
}

/// Unsharp mask style sharpening.
pub fn sharpen(image: &GrayImage, amount: f64) -> GrayImage {
    if amount == 0.0 {
        return image.clone();
    }
    let blurred = blur(image, 1);
    let data = image
        .data
        .iter()
        .zip(blurred.data.iter())
        .map(|(&a, &b)| clamp_u8(a as f64 + amount * (a as f64 - b as f64)))
        .collect();
    GrayImage { width: image.width, height: image.height, data }
}

/// Sobel edge magnitude (inverted: edges dark).
pub fn edge_detect(image: &GrayImage) -> GrayImage {
    let w = image.width as usize;
    let h = image.height as usize;
    let mut out = vec![255u8; w * h];
    for y in 0..h {
        for x in 0..w {
            if x == 0 || y == 0 || x == w - 1 || y == h - 1 {
                out[y * w + x] = 255;
                continue;
            }
            let at = |xx: usize, yy: usize| image.data[yy * w + xx] as f64;
            let gx = -at(x - 1, y - 1) - 2.0 * at(x - 1, y) - at(x - 1, y + 1)
                + at(x + 1, y - 1) + 2.0 * at(x + 1, y) + at(x + 1, y + 1);
            let gy = -at(x - 1, y - 1) - 2.0 * at(x, y - 1) - at(x + 1, y - 1)
                + at(x - 1, y + 1) + 2.0 * at(x, y + 1) + at(x + 1, y + 1);
            let magnitude = (gx * gx + gy * gy).sqrt();
            out[y * w + x] = clamp_u8(255.0 - magnitude.min(255.0));
        }
    }
    GrayImage { width: image.width, height: image.height, data: out }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResampleMode {
    Bilinear,
    Nearest,
    Box,
}

impl Default for ResampleMode {
    fn default() -> Self {
        ResampleMode::Bilinear
    }
}

pub fn resize_gray(image: &GrayImage, width: u32, height: u32, mode: ResampleMode) -> Result<GrayImage, String> {
    if width < 1 || height < 1 {
        return Err(format!("Invalid resize target {}x{}", width, height));
    }
    if image.width == width && image.height == height {
        return Ok(image.clone());
    }
    let sx = image.width as f64 / width as f64;
    let sy = image.height as f64 / height as f64;
    let mut out = GrayImage::new(width, height, 255)?;
    let iw = image.width as usize;
    let ih = image.height as usize;

    if mode == ResampleMode::Nearest {
        for y in 0..height as usize {
            let src_y = (((y as f64 + 0.5) * sy).floor() as usize).min(ih - 1);
            for x in 0..width as usize {
                let src_x = (((x as f64 + 0.5) * sx).floor() as usize).min(iw - 1);
                out.data[y * width as usize + x] = image.data[src_y * iw + src_x];
            }
        }
        return Ok(out);
    }

    if mode == ResampleMode::Box && sx >= 1.0 && sy >= 1.0 {
        for y in 0..height as usize {
            let y0 = (y as f64 * sy).floor() as usize;
            let y1 = (((y as f64 + 1.0) * sy).floor() as usize).max(y0 + 1);
            for x in 0..width as usize {
                let x0 = (x as f64 * sx).floor() as usize;
                let x1 = (((x as f64 + 1.0) * sx).floor() as usize).max(x0 + 1);
                let mut sum = 0u64;
                let mut count = 0u64;
                for yy in y0..y1.min(ih) {
                    for xx in x0..x1.min(iw) {
                        sum += image.data[yy * iw + xx] as u64;
                        count += 1;
                    }
                }
                out.data[y * width as usize + x] = if count > 0 { clamp_u8(sum as f64 / count as f64) } else { 255 };
            }
        }
        return Ok(out);
    }

    for y in 0..height as usize {
        let fy = ((y as f64 + 0.5) * sy - 0.5).clamp(0.0, (ih - 1) as f64);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(ih - 1);
        let wy = fy - y0 as f64;
        for x in 0..width as usize {
            let fx = ((x as f64 + 0.5) * sx - 0.5).clamp(0.0, (iw - 1) as f64);
            let x0 = fx.floor() as usize;
            let x1 = (x0 + 1).min(iw - 1);
            let wx = fx - x0 as f64;
            let p00 = image.data[y0 * iw + x0] as f64;
            let p10 = image.data[y0 * iw + x1] as f64;
            let p01 = image.data[y1 * iw + x0] as f64;
            let p11 = image.data[y1 * iw + x1] as f64;
            let top = p00 * (1.0 - wx) + p10 * wx;
            let bottom = p01 * (1.0 - wx) + p11 * wx;
            out.data[y * width as usize + x] = clamp_u8(top * (1.0 - wy) + bottom * wy);
        }
    }
    Ok(out)
}

pub fn scale_to_width(image: &GrayImage, width: u32, mode: ResampleMode) -> Result<GrayImage, String> {
    if width == 0 || image.width == 0 {
        return Err("Cannot scale to width 0".into());
    }
    let height = (((image.height as u64) * (width as u64)) / image.width as u64).max(1) as u32;
    resize_gray(image, width, height, mode)
}

pub fn crop_gray(image: &GrayImage, x: i32, y: i32, width: u32, height: u32) -> GrayImage {
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let max_w = (image.width as usize).saturating_sub(x0);
    let max_h = (image.height as usize).saturating_sub(y0);
    let w = (width as usize).max(1).min(max_w.max(1));
    let h = (height as usize).max(1).min(max_h.max(1));
    let mut out = GrayImage::new(w as u32, h as u32, 255).unwrap();
    let iw = image.width as usize;
    for yy in 0..h.min(max_h) {
        for xx in 0..w.min(max_w) {
            out.data[yy * w + xx] = image.data[(y0 + yy) * iw + x0 + xx];
        }
    }
    out
}

/// Remove uniform white borders.
pub fn trim_whitespace(image: &GrayImage, padding: u32, threshold: u8) -> GrayImage {
    let w = image.width as usize;
    let h = image.height as usize;
    let mut min_x = w;
    let mut min_y = h;
    let mut max_x: i64 = -1;
    let mut max_y: i64 = -1;
    for y in 0..h {
        for x in 0..w {
            if image.data[y * w + x] < threshold {
                if x < min_x { min_x = x; }
                if x as i64 > max_x { max_x = x as i64; }
                if y < min_y { min_y = y; }
                if y as i64 > max_y { max_y = y as i64; }
            }
        }
    }
    if max_x < 0 {
        return image.clone();
    }
    let pad = padding as i64;
    let x = (min_x as i64 - pad).max(0) as u32;
    let y = (min_y as i64 - pad).max(0) as u32;
    let w2 = ((max_x + 1 + pad).min(w as i64) as u32).saturating_sub(x).max(1);
    let h2 = ((max_y + 1 + pad).min(h as i64) as u32).saturating_sub(y).max(1);
    crop_gray(image, x as i32, y as i32, w2, h2)
}

/// Rotate clockwise by 0/90/180/270 degrees.
pub fn rotate_gray(image: &GrayImage, degrees: i32) -> Result<GrayImage, String> {
    let deg = ((degrees % 360) + 360) % 360;
    let (w, h) = (image.width as usize, image.height as usize);
    match deg {
        0 => Ok(image.clone()),
        180 => Ok(GrayImage {
            width: image.width,
            height: image.height,
            data: image.data.iter().rev().copied().collect(),
        }),
        90 => {
            let mut out = GrayImage::new(image.height, image.width, 255)?;
            for y in 0..h {
                for x in 0..w {
                    out.data[x * h + (h - 1 - y)] = image.data[y * w + x];
                }
            }
            Ok(out)
        }
        270 => {
            let mut out = GrayImage::new(image.height, image.width, 255)?;
            for y in 0..h {
                for x in 0..w {
                    out.data[(w - 1 - x) * h + y] = image.data[y * w + x];
                }
            }
            Ok(out)
        }
        _ => Err("Rotation must be a multiple of 90 degrees".into()),
    }
}

pub fn flip_horizontal(image: &GrayImage) -> GrayImage {
    let w = image.width as usize;
    let h = image.height as usize;
    let mut out = GrayImage::new(image.width, image.height, 255).unwrap();
    for y in 0..h {
        for x in 0..w {
            out.data[y * w + x] = image.data[y * w + (w - 1 - x)];
        }
    }
    out
}

pub fn flip_vertical(image: &GrayImage) -> GrayImage {
    let w = image.width as usize;
    let h = image.height as usize;
    let mut out = GrayImage::new(image.width, image.height, 255).unwrap();
    for y in 0..h {
        let src = (h - 1 - y) * w;
        let dst = y * w;
        out.data[dst..dst + w].copy_from_slice(&image.data[src..src + w]);
    }
    out
}

/// Stack images vertically on a white canvas of the given width.
pub fn compose_vertical(images: &[GrayImage], width: u32, gap: u32, background: u8) -> Result<GrayImage, String> {
    let usable: Result<Vec<GrayImage>, String> = images
        .iter()
        .map(|img| {
            if img.width == width {
                Ok(img.clone())
            } else {
                scale_to_width(img, width, ResampleMode::Box)
            }
        })
        .collect();
    let usable = usable?;
    let mut height: u64 = usable.iter().map(|i| i.height as u64).sum::<u64>()
        + usable.len().saturating_sub(1) as u64 * gap as u64;
    if height == 0 {
        height = 1;
    }
    let mut out = GrayImage::new(width, height as u32, background)?;
    let mut y = 0usize;
    for img in &usable {
        for yy in 0..img.height as usize {
            let dst = (y + yy) * width as usize;
            out.data[dst..dst + img.width as usize].copy_from_slice(&img.data[yy * img.width as usize..(yy + 1) * img.width as usize]);
        }
        y += img.height as usize + gap as usize;
    }
    Ok(out)
}

/// Reduce to a limited palette using nearest level.
pub fn posterize(image: &GrayImage, levels: u32) -> GrayImage {
    let n = levels.clamp(2, 256) as f64;
    map_pixels(image, |v| (((v / 255.0) * (n - 1.0)).round() / (n - 1.0)) * 255.0)
}
