//! Grayscale image representation and conversions.

use printer_protocol::{Gray4Raster, PackedBitmap};

/// 8-bit grayscale image, row-major, length = width * height. 0 = black, 255 = white.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrayImage {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl GrayImage {
    pub fn new(width: u32, height: u32, fill: u8) -> Result<Self, String> {
        if width > 100_000 || height > 100_000 {
            return Err(format!("Invalid gray image dimensions {}x{}", width, height));
        }
        Ok(GrayImage { width, height, data: vec![fill; width as usize * height as usize] })
    }

    pub fn pixel(&self, x: u32, y: u32) -> u8 {
        if x >= self.width || y >= self.height {
            return 255;
        }
        self.data[y as usize * self.width as usize + x as usize]
    }

    pub fn set_pixel(&mut self, x: u32, y: u32, value: u8) {
        if x < self.width && y < self.height {
            self.data[y as usize * self.width as usize + x as usize] = value;
        }
    }
}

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

/// Convert RGBA bytes to grayscale, compositing transparent pixels over white paper.
pub fn from_rgba(rgba: &[u8], width: u32, height: u32) -> Result<GrayImage, String> {
    let n = width as usize * height as usize;
    if rgba.len() < n * 4 {
        return Err("RGBA buffer smaller than width * height * 4".into());
    }
    let mut data = vec![0u8; n];
    for i in 0..n {
        let p = i * 4;
        let a = rgba[p + 3] as f64 / 255.0;
        let r = rgba[p] as f64 * a + 255.0 * (1.0 - a);
        let g = rgba[p + 1] as f64 * a + 255.0 * (1.0 - a);
        let b = rgba[p + 2] as f64 * a + 255.0 * (1.0 - a);
        data[i] = clamp_u8(0.299 * r + 0.587 * g + 0.114 * b);
    }
    Ok(GrayImage { width, height, data })
}

pub fn to_rgba(image: &GrayImage) -> Vec<u8> {
    let mut out = vec![0u8; image.data.len() * 4];
    for (i, &v) in image.data.iter().enumerate() {
        let p = i * 4;
        out[p] = v;
        out[p + 1] = v;
        out[p + 2] = v;
        out[p + 3] = 255;
    }
    out
}

/// Pack a grayscale image into a 1-bit bitmap using a fixed threshold. Bit set = black.
pub fn to_bitmap(image: &GrayImage, threshold: u8) -> PackedBitmap {
    let stride = (image.width as usize + 7) / 8;
    let mut data = vec![0u8; stride * image.height as usize];
    for y in 0..image.height as usize {
        let row = y * stride;
        let src = y * image.width as usize;
        for x in 0..image.width as usize {
            if image.data[src + x] < threshold {
                data[row + (x >> 3)] |= 1 << (7 - (x & 7));
            }
        }
    }
    PackedBitmap { width: image.width, height: image.height, data }
}

pub fn bitmap_to_gray(bitmap: &PackedBitmap, white: u8, black: u8) -> GrayImage {
    let mut out = GrayImage { width: bitmap.width, height: bitmap.height, data: vec![white; bitmap.width as usize * bitmap.height as usize] };
    let stride = bitmap.stride();
    for y in 0..bitmap.height as usize {
        for x in 0..bitmap.width as usize {
            let byte = bitmap.data.get(y * stride + (x >> 3)).copied().unwrap_or(0);
            if (byte >> (7 - (x & 7))) & 1 == 1 {
                out.data[y * bitmap.width as usize + x] = black;
            }
        }
    }
    out
}

/// Render a 1-bit bitmap as RGBA at an integer scale (nearest neighbour). 1 = ink.
pub fn bitmap_to_rgba(bitmap: &PackedBitmap, scale: u32) -> Vec<u8> {
    bitmap_to_rgba_colors(bitmap, scale, [17, 17, 17], [250, 248, 242])
}

pub fn bitmap_to_rgba_colors(bitmap: &PackedBitmap, scale: u32, ink: [u8; 3], paper: [u8; 3]) -> Vec<u8> {
    let scale = scale.max(1) as usize;
    let out_w = bitmap.width as usize * scale;
    let out_h = bitmap.height as usize * scale;
    let mut out = vec![0u8; out_w * out_h * 4];
    let stride = bitmap.stride();
    for y in 0..out_h {
        let sy = y / scale;
        for x in 0..out_w {
            let sx = x / scale;
            let byte = bitmap.data.get(sy * stride + (sx >> 3)).copied().unwrap_or(0);
            let black = (byte >> (7 - (sx & 7))) & 1 == 1;
            let c = if black { ink } else { paper };
            let p = (y * out_w + x) * 4;
            out[p] = c[0];
            out[p + 1] = c[1];
            out[p + 2] = c[2];
            out[p + 3] = 255;
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct BitCount {
    pub black: u64,
    pub total: u64,
    pub percent: f64,
}

pub fn count_black(bitmap: &PackedBitmap) -> BitCount {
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
    let total = bitmap.width as u64 * bitmap.height as u64;
    BitCount { black, total, percent: if total > 0 { black as f64 / total as f64 * 100.0 } else { 0.0 } }
}

/// MXW01 4-bit grayscale raster: high nibble = left pixel, 15 = black, 0 = white.
pub fn pack_gray4(image: &GrayImage) -> Result<Gray4Raster, String> {
    if image.width % 2 != 0 {
        return Err("4-bit grayscale raster requires an even width".into());
    }
    let row_bytes = (image.width / 2) as usize;
    let mut data = vec![0u8; row_bytes * image.height as usize];
    for y in 0..image.height as usize {
        for x in (0..image.width as usize).step_by(2) {
            let a = (255 - image.data[y * image.width as usize + x]) >> 4;
            let b = (255 - image.data[y * image.width as usize + x + 1]) >> 4;
            data[y * row_bytes + x / 2] = (a << 4) | b;
        }
    }
    Ok(Gray4Raster { rows: image.height, data })
}

/// Crop or pad a bitmap to width_px, anchored horizontally at the left (white padding).
pub fn pad_bitmap(bitmap: &PackedBitmap, width_px: u32, min_height: u32) -> PackedBitmap {
    let src_stride = bitmap.stride();
    let dst_stride = (width_px as usize + 7) / 8;
    let height = bitmap.height.max(min_height);
    let mut out = vec![0u8; dst_stride * height as usize];
    for y in 0..bitmap.height as usize {
        for x in 0..bitmap.width.min(width_px) as usize {
            let bit = (bitmap.data.get(y * src_stride + (x >> 3)).copied().unwrap_or(0) >> (7 - (x & 7))) & 1;
            if bit == 1 {
                out[y * dst_stride + (x >> 3)] |= 1 << (7 - (x & 7));
            }
        }
    }
    PackedBitmap { width: width_px, height, data: out }
}

/// Decode image bytes (PNG/JPEG/GIF/WebP/BMP/TIFF) to grayscale. GIF uses the first frame.
pub fn load_image_bytes(bytes: &[u8]) -> Result<GrayImage, String> {
    let img = image::load_from_memory(bytes).map_err(|e| format!("Failed to decode image: {}", e))?;
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    from_rgba(rgba.as_raw(), w, h)
}

pub fn encode_png_gray(image: &GrayImage) -> Result<Vec<u8>, String> {
    let buf = image::GrayImage::from_raw(image.width, image.height, image.data.clone())
        .ok_or_else(|| "Failed to build grayscale PNG buffer".to_string())?;
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageLuma8(buf)
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|e| format!("PNG encode failed: {}", e))?;
    Ok(out.into_inner())
}

pub fn encode_png_bitmap(bitmap: &PackedBitmap) -> Result<Vec<u8>, String> {
    let rgba = bitmap_to_rgba(bitmap, 1);
    let buf = image::RgbaImage::from_raw(bitmap.width, bitmap.height, rgba)
        .ok_or_else(|| "Failed to build PNG buffer".to_string())?;
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(buf)
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|e| format!("PNG encode failed: {}", e))?;
    Ok(out.into_inner())
}
