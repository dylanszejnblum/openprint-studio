use printer_raster::*;
use printer_protocol::PackedBitmap;

fn solid(width: u32, height: u32, value: u8) -> GrayImage {
    GrayImage::new(width, height, value).unwrap()
}

fn gradient(width: u32, height: u32) -> GrayImage {
    let mut img = GrayImage::new(width, height, 255).unwrap();
    for y in 0..height {
        for x in 0..width {
            let v = ((x as f64 / (width - 1) as f64) * 255.0).round() as u8;
            img.set_pixel(x, y, v);
        }
    }
    img
}

fn pixel_at(bitmap: &PackedBitmap, x: u32, y: u32) -> u8 {
    let stride = bitmap.stride();
    (bitmap.data[y as usize * stride + (x as usize >> 3)] >> (7 - (x % 8))) & 1
}

fn opts(algorithm: DitherAlgorithm, threshold: Option<u8>) -> DitherOptions {
    DitherOptions { algorithm: Some(algorithm), threshold, ..Default::default() }
}

#[test]
fn conversions_composite_alpha_and_luminance() {
    let rgba = [255u8, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255];
    let gray = from_rgba(&rgba, 4, 1).unwrap();
    assert_eq!(gray.data[0], 76);
    assert_eq!(gray.data[1], 255);
    assert_eq!(gray.data[2], 0);
    assert_eq!(gray.data[3], 255);
}

#[test]
fn packs_msb_first_bits() {
    let mut img = solid(10, 1, 255);
    img.data[0] = 0;
    img.data[9] = 0;
    let bmp = to_bitmap(&img, 128);
    assert_eq!(bmp.data.len(), 2);
    assert_eq!(pixel_at(&bmp, 0, 0), 1);
    assert_eq!(pixel_at(&bmp, 1, 0), 0);
    assert_eq!(pixel_at(&bmp, 9, 0), 1);
    assert_eq!(bmp.data[0], 0b10000000);
    assert_eq!(bmp.data[1], 0b01000000);
}

#[test]
fn bitmap_gray_roundtrip_and_coverage() {
    let mut img = solid(8, 2, 255);
    img.data[0] = 0;
    img.data[9] = 0;
    let bmp = to_bitmap(&img, 128);
    let back = bitmap_to_gray(&bmp, 255, 0);
    assert_eq!(back.data[0], 0);
    assert_eq!(back.data[1], 255);
    assert_eq!(back.data[9], 0);
    assert!((count_black(&bmp).percent - 12.5).abs() < 1e-9);
}

#[test]
fn preview_rgba_scale() {
    let bmp = to_bitmap(&solid(2, 1, 0), 128);
    let rgba = bitmap_to_rgba(&bmp, 2);
    assert_eq!(rgba.len(), 4 * 2 * 4);
    assert!(rgba[0] < 50);
}

#[test]
fn packs_gray4_high_nibble_left() {
    let mut img = GrayImage::new(2, 1, 255).unwrap();
    img.data[1] = 0;
    let packed = pack_gray4(&img).unwrap();
    assert_eq!(packed.rows, 1);
    assert_eq!(packed.data[0], 0x0f);
}

#[test]
fn adjustments_and_invert() {
    let img = solid(1, 1, 100);
    assert!(adjust_brightness(&img, 0.2).data[0] > 100);
    assert!(adjust_contrast(&img, 2.0).data[0] < 100);
    assert!(adjust_gamma(&img, 2.0).unwrap().data[0] > 100);
    assert!(adjust_exposure(&img, 1.0).data[0] > 100);
    assert_eq!(img.data[0], 100);
    assert_eq!(invert(&solid(1, 1, 10)).data[0], 245);
    let mut low = solid(4, 1, 100);
    low.data[1] = 150;
    let stretched = auto_contrast(&low, 0.0);
    assert_eq!(stretched.data[0], 0);
    assert_eq!(stretched.data[1], 255);
}

#[test]
fn resize_nearest_and_scale() {
    let img = gradient(4, 2);
    let scaled = scale_to_width(&img, 8, ResampleMode::Bilinear).unwrap();
    assert_eq!(scaled.width, 8);
    assert_eq!(scaled.height, 4);
    let nearest = resize_gray(&img, 2, 1, ResampleMode::Nearest).unwrap();
    assert_eq!(nearest.data[0], 85);
}

#[test]
fn crop_trim_rotate_flip() {
    let mut img = solid(4, 4, 255);
    img.data[5] = 0;
    assert_eq!(crop_gray(&img, 1, 1, 2, 2).data[0], 0);
    let trimmed = trim_whitespace(&img, 0, 250);
    assert_eq!(trimmed.width, 1);
    assert_eq!(trimmed.height, 1);
    assert_eq!(trimmed.data[0], 0);

    let mut marker = solid(3, 2, 255);
    marker.data[0] = 0;
    let rotated = rotate_gray(&marker, 90).unwrap();
    assert_eq!(rotated.width, 2);
    assert_eq!(rotated.height, 3);
    assert_eq!(rotated.data[1], 0);
    assert_eq!(rotate_gray(&rotated, 270).unwrap().data[0], 0);
    assert_eq!(flip_horizontal(&marker).data[2], 0);
    let vflip = flip_vertical(&marker);
    assert_eq!(vflip.data[vflip.width as usize * (vflip.height as usize - 1)], 0);
}

#[test]
fn sharpen_and_edge_detect() {
    let mut img = GrayImage::new(4, 4, 255).unwrap();
    for y in 0..4 {
        img.data[y * 4] = 0;
        img.data[y * 4 + 1] = 0;
    }
    let sharpened = sharpen(&img, 1.0);
    assert_eq!(sharpened.data[4 + 1], 0);
    assert_eq!(sharpened.data[4 + 2], 255);
    let edges = edge_detect(&img);
    assert!(edges.data[4 + 1] < 255);
    assert_eq!(edges.data[0], 255);
}

#[test]
fn fixed_threshold_deterministic() {
    let img = gradient(16, 1);
    let bmp = dither(&img, &opts(DitherAlgorithm::Threshold, Some(128))).unwrap();
    for x in 0..16 {
        let expected = if img.data[x as usize] < 128 { 1 } else { 0 };
        assert_eq!(pixel_at(&bmp, x, 0), expected);
    }
}

#[test]
fn adaptive_handles_uneven_lighting() {
    let mut img = solid(32, 8, 220);
    for y in 0..8 {
        for x in 0..16 {
            img.data[y * 32 + x] = 60;
        }
    }
    img.data[2 * 32 + 5] = 0;
    img.data[2 * 32 + 25] = 0;
    let mut o = opts(DitherAlgorithm::Adaptive, None);
    o.window_size = Some(7);
    o.adaptive_offset = Some(6.0);
    let bmp = dither(&img, &o).unwrap();
    assert_eq!(pixel_at(&bmp, 25, 2), 1);
}

#[test]
fn diffusion_and_bayer_conserve_density() {
    let img = solid(64, 64, 128);
    for algorithm in [
        DitherAlgorithm::FloydSteinberg,
        DitherAlgorithm::Atkinson,
        DitherAlgorithm::Bayer,
        DitherAlgorithm::JarvisJudiceNinke,
        DitherAlgorithm::Stucki,
    ] {
        let bmp = dither(&img, &opts(algorithm, Some(128))).unwrap();
        let percent = count_black(&bmp).percent;
        assert!(percent > 30.0 && percent < 70.0, "{:?}: {}", algorithm, percent);
    }
}

#[test]
fn all_algorithms_deterministic() {
    let img = gradient(48, 24);
    for algorithm in [
        DitherAlgorithm::Threshold,
        DitherAlgorithm::Adaptive,
        DitherAlgorithm::Bayer,
        DitherAlgorithm::FloydSteinberg,
        DitherAlgorithm::Atkinson,
        DitherAlgorithm::JarvisJudiceNinke,
        DitherAlgorithm::Stucki,
    ] {
        let a = dither(&img, &opts(algorithm, None)).unwrap();
        let b = dither(&img, &opts(algorithm, None)).unwrap();
        assert_eq!(a.data, b.data);
    }
}

#[test]
fn bayer_intensity_zero_equals_threshold() {
    let img = gradient(32, 4);
    let mut ordered_opts = opts(DitherAlgorithm::Bayer, Some(128));
    ordered_opts.intensity = Some(0.0);
    let ordered = dither(&img, &ordered_opts).unwrap();
    let fixed = dither(&img, &opts(DitherAlgorithm::Threshold, Some(128))).unwrap();
    assert_eq!(ordered.data, fixed.data);
}

#[test]
fn threshold_bias_darkens_diffusion() {
    let img = solid(32, 32, 160);
    let normal = dither(&img, &opts(DitherAlgorithm::FloydSteinberg, Some(128))).unwrap();
    let light = dither(&img, &opts(DitherAlgorithm::FloydSteinberg, Some(200))).unwrap();
    assert!(count_black(&light).percent < count_black(&normal).percent);
}

#[test]
fn pipeline_runs_at_printer_width() {
    let img = gradient(200, 100);
    let settings = RasterSettings {
        width: Some(384),
        auto_contrast: Some(true),
        contrast: Some(1.2),
        dither: DitherOptions { algorithm: Some(DitherAlgorithm::Atkinson), ..Default::default() },
        ..Default::default()
    };
    let result = process_gray_image(&img, &settings).unwrap();
    assert_eq!(result.gray.width, 384);
    assert_eq!(result.gray.height, 192);
    assert_eq!(result.bitmap.width, 384);
    assert_eq!(result.bitmap.height, 192);
}

#[test]
fn png_roundtrip() {
    let img = gradient(36, 20);
    let png = encode_png_gray(&img).unwrap();
    let decoded = load_image_bytes(&png).unwrap();
    assert_eq!(decoded.width, 36);
    assert_eq!(decoded.height, 20);
    let bmp = to_bitmap(&img, 128);
    let png2 = encode_png_bitmap(&bmp).unwrap();
    let decoded2 = load_image_bytes(&png2).unwrap();
    assert_eq!(decoded2.width, 36);
    assert_eq!(decoded2.height, 20);
}
