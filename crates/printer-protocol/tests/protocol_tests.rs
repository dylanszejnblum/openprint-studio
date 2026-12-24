use printer_protocol::*;

fn bitmap384(height: u32, set_pixels: &[(u32, u32)]) -> PackedBitmap {
    let stride = 48usize;
    let mut data = vec![0u8; stride * height as usize];
    for &(x, y) in set_pixels {
        data[y as usize * stride + (x as usize >> 3)] |= 1 << (7 - (x % 8));
    }
    PackedBitmap { width: 384, height, data }
}

fn pixel_at(bmp: &PackedBitmap, x: u32, y: u32) -> u8 {
    let stride = bmp.stride();
    (bmp.data[y as usize * stride + (x as usize >> 3)] >> (7 - (x % 8))) & 1
}

#[test]
fn crc8_documented_vectors() {
    assert_eq!(crc8(&[0x00]), 0x00);
    assert_eq!(crc8(&[0x01]), 0x07);
    assert_eq!(crc8(&[0x32]), 0x9e);
    assert_eq!(crc8(&[0x30, 0x00]), 0xf9);
}

#[test]
fn crc8_frame_remainder() {
    let frame = cat_frame(cat_cmd::QUALITY, &[0x32], 0);
    assert_eq!(frame[frame.len() - 2], 0x9e);
    assert_eq!(crc8(&frame[6..frame.len() - 1]), 0);
}

#[test]
fn reverse_bits_vectors() {
    assert_eq!(reverse_bits(0b10000001), 0b10000001);
    assert_eq!(reverse_bits(0b00000001), 0b10000000);
    assert_eq!(reverse_bits(0x5d), 0xba);
}

#[test]
fn gt01_frames_byte_for_byte() {
    assert_eq!(hex(&cat_frame(cat_cmd::STATE, &[0x00], 0), " "), "51 78 A3 00 01 00 00 00 FF");
    assert_eq!(hex(&cat_frame(cat_cmd::QUALITY, &[0x33], 0), " "), "51 78 A4 00 01 00 33 99 FF");
    assert_eq!(
        hex(&cat_frame(cat_cmd::LATTICE, &[0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c], 0), " "),
        "51 78 A6 00 0B 00 AA 55 17 38 44 5F 5F 5F 44 38 2C A1 FF"
    );
    assert_eq!(
        hex(&cat_frame(cat_cmd::LATTICE, &[0xaa, 0x55, 0x17, 0, 0, 0, 0, 0, 0, 0, 0x17], 0), " "),
        "51 78 A6 00 0B 00 AA 55 17 00 00 00 00 00 00 00 17 11 FF"
    );
    assert_eq!(hex(&cat_frame(cat_cmd::ENERGY, &[0xe0, 0x2e], 0), " "), "51 78 AF 00 02 00 E0 2E 89 FF");
    assert_eq!(hex(&cat_frame(cat_cmd::PRINT_MODE, &[0x00], 0), " "), "51 78 BE 00 01 00 00 00 FF");
    assert_eq!(hex(&cat_frame(cat_cmd::SPEED, &[0x1e], 0), " "), "51 78 BD 00 01 00 1E 5A FF");
    assert_eq!(hex(&cat_frame(cat_cmd::SPEED, &[0x19], 0), " "), "51 78 BD 00 01 00 19 4F FF");
    assert_eq!(hex(&cat_frame(cat_cmd::FEED, &[0x30, 0x00], 0), " "), "51 78 A1 00 02 00 30 00 F9 FF");
    assert_eq!(hex(&cat_frame(cat_cmd::DEVICE_INFO, &[0x00], 0), " "), "51 78 A8 00 01 00 00 00 FF");
    assert_eq!(hex(&cat_frame(cat_cmd::DEVICE_ID, &[0x01], 0), " "), "51 78 BB 00 01 00 01 07 FF");
}

#[test]
fn pause_resume_frames() {
    assert_eq!(hex(&cat_pause_frame(), " "), "51 78 AE 01 01 00 10 70 FF");
    assert_eq!(hex(&cat_resume_frame(), " "), "51 78 AE 01 01 00 00 00 FF");
    assert_eq!(cat_pause_frame(), CAT_PAUSE_FRAME_BYTES.to_vec());
    assert_eq!(cat_resume_frame(), CAT_RESUME_FRAME_BYTES.to_vec());
}

#[test]
fn mxw01_frames() {
    let frame = mxw_frame(mxw_cmd::INTENSITY, &[0x5d]);
    assert_eq!(frame.len(), 9);
    assert_eq!(hex(&frame[..6], " "), "22 21 A2 00 01 00");
    assert_eq!(frame[6], 0x5d);
    assert_eq!(frame[7], crc8(&[0x5d]));
    assert_eq!(frame[8], 0xff);
    let start = mxw_frame(mxw_cmd::START, &[0x5a, 0x00, 0x30, 0x00]);
    assert_eq!(hex(&start[..10], " "), "22 21 A9 00 04 00 5A 00 30 00");
}

#[test]
fn parse_concat_frames_validates_crc() {
    let mut bytes = cat_frame(cat_cmd::DEVICE_INFO, &[0x00], 0);
    bytes.extend(cat_frame(cat_cmd::STATE, &[0x00], 0));
    let res = parse_frames(&bytes, Protocol::Cat5178, true);
    assert!(res.errors.is_empty());
    assert!(res.rest.is_empty());
    assert_eq!(res.frames.iter().map(|f| f.command).collect::<Vec<_>>(), vec![0xa8, 0xa3]);
    assert!(res.frames.iter().all(|f| f.crc_valid));
}

#[test]
fn parse_split_frames_keeps_rest() {
    let frame = cat_frame(cat_cmd::STATUS, &[0x10], 1);
    let first = parse_frames(&frame[..5], Protocol::Cat5178, true);
    assert!(first.frames.is_empty());
    assert_eq!(first.rest.len(), 5);
    let mut joined = first.rest.clone();
    joined.extend_from_slice(&frame[5..]);
    let second = parse_frames(&joined, Protocol::Cat5178, true);
    assert_eq!(second.frames.len(), 1);
    assert_eq!(second.frames[0].payload[0], 0x10);
}

#[test]
fn parse_corrupt_crc_resynchronises() {
    let good = cat_frame(cat_cmd::STATE, &[0x00], 0);
    let mut bad = good.clone();
    bad[6] ^= 0xff;
    let mut joined = bad;
    joined.extend_from_slice(&good);
    let res = parse_frames(&joined, Protocol::Cat5178, true);
    assert!(res.errors.iter().any(|e| e.contains("CRC mismatch")));
    assert_eq!(res.frames.len(), 1);
    assert!(res.frames[0].crc_valid);
}

#[test]
fn parse_mxw01_incoming_ignores_crc() {
    let mut frame = mxw_frame(mxw_cmd::STATUS, &[0x00, 0, 0, 0x55, 0x25, 0, 0]);
    frame[3] = 0x01;
    let res = parse_frames(&frame, Protocol::Mxw01, false);
    assert_eq!(res.frames.len(), 1);
    assert_eq!(res.frames[0].command, mxw_cmd::STATUS);
    assert_eq!(res.frames[0].type_byte, 0x01);
    // default validation for mxw01 also ignores crc
    let res2 = parse_frames(&frame, Protocol::Mxw01, false);
    assert_eq!(res2.frames.len(), 1);
}

#[test]
fn flow_control_parsing() {
    let pause = parse_frames(&cat_pause_frame(), Protocol::Cat5178, true);
    assert_eq!(is_flow_control(&pause.frames[0]), Some("pause"));
    let resume = parse_frames(&cat_resume_frame(), Protocol::Cat5178, true);
    assert_eq!(is_flow_control(&resume.frames[0]), Some("resume"));
}

#[test]
fn cat_row_encoding() {
    let mut row = vec![0u8; 48];
    row[0] = 0b10000000;
    let enc = encode_cat_row(&row, 384, false);
    assert_eq!(enc.command, 0xa2);
    assert_eq!(enc.payload[0], 0b00000001);

    let blank = vec![0u8; 48];
    assert_eq!(hex(&encode_cat_rle_row(&blank, 384).unwrap(), " "), "7F 7F 7F 03");

    let mut alternating = vec![0u8; 48];
    alternating.fill(0b10101010);
    let enc = encode_cat_row(&alternating, 384, true);
    assert_eq!(enc.command, 0xa2);
    assert_eq!(enc.payload.len(), 48);

    let mut single = vec![0u8; 48];
    single[0] = 0x80;
    assert_eq!(hex(&encode_cat_rle_row(&single, 384).unwrap(), " "), "81 7F 7F 7F 02");
}

#[test]
fn cat_job_structure() {
    let profile = get_profile("gt01").unwrap();
    let bmp = bitmap384(2, &[(0, 0), (383, 1)]);
    let mut opts = EncodeOptions::default();
    opts.rle = Some(false);
    opts.leading_blank_rows = Some(0);
    opts.trailing_blank_rows = Some(0);
    let job = encode_cat_job(&bmp, &profile, &opts).unwrap();
    let parsed: Vec<ParsedFrame> = job
        .steps
        .iter()
        .map(|s| {
            if s.data.first() == Some(&0x12) {
                parse_frames(&s.data[1..], Protocol::Cat5178, true).frames[0].clone()
            } else {
                parse_frames(&s.data, Protocol::Cat5178, true).frames[0].clone()
            }
        })
        .collect();
    let commands: Vec<u8> = parsed.iter().map(|f| f.command).collect();
    assert_eq!(commands[0], 0xa3);
    assert!(commands.contains(&0xa4));
    assert!(commands.contains(&0xaf));
    assert!(commands.contains(&0xbe));
    assert_eq!(commands.iter().filter(|&&c| c == 0xa2).count(), 2);
    assert_eq!(commands.iter().filter(|&&c| c == 0xa6).count(), 2);
    assert_eq!(*commands.last().unwrap(), 0xa3);
    let rows: Vec<&ParsedFrame> = parsed.iter().filter(|f| f.command == 0xa2).collect();
    assert_eq!(rows[0].payload[0], 0x01);
    assert_eq!(rows[0].payload[47], 0x00);
    assert_eq!(rows[1].payload[47], 0x80);
    assert_eq!(job.metadata.raster_height, 2);
    assert_eq!(job.metadata.feed_rows, 96);
    assert!((job.metadata.paper_width_mm - 48.0).abs() < 1.0);
}

#[test]
fn prefixed_a3_only_first_frame() {
    let profile = get_profile("gb03").unwrap();
    let job = encode_cat_job(&bitmap384(1, &[]), &profile, &EncodeOptions::default()).unwrap();
    assert_eq!(hex(&job.steps[0].data[..4], " "), "12 51 78 A3");
    let last = &job.steps.last().unwrap().data;
    assert_eq!(hex(&last[..3], " "), "51 78 A3");
}

#[test]
fn mxw01_job_padding_and_layout() {
    let profile = get_profile("c9-mxw01").unwrap();
    let bmp = bitmap384(2, &[(0, 0)]);
    let job = encode_mxw01_job(&bmp, &profile, &EncodeOptions::default()).unwrap();
    assert_eq!(job.metadata.padded_rows, 90);
    assert_eq!(job.metadata.raster_height, 2);
    let start_step = job.steps.iter().find(|s| s.label.starts_with("Start")).unwrap();
    let start = parse_frames(&start_step.data, Protocol::Mxw01, false).frames[0].clone();
    assert_eq!(start.command, 0xa9);
    assert_eq!(hex(&start.payload, " "), "5A 00 30 00");
    let data_steps: Vec<_> = job.steps.iter().filter(|s| s.channel == Channel::Data).collect();
    let sum: usize = data_steps.iter().map(|s| s.data.len()).sum();
    assert_eq!(sum, 90 * 48);
    assert_eq!(data_steps[0].data[0], 0x01);
    assert!(data_steps.last().unwrap().data.iter().all(|&b| b == 0));
    let flush_step = job.steps.iter().find(|s| s.label == "Flush data").unwrap();
    let flush = parse_frames(&flush_step.data, Protocol::Mxw01, false).frames[0].clone();
    assert_eq!(flush.command, 0xad);
    let wait = job.steps.last().unwrap();
    assert!(wait.data.is_empty());
    assert_eq!(wait.wait_for.as_ref().unwrap().command, 0xaa);
}

#[test]
fn mxw01_no_padding_for_tall_rasters() {
    let profile = get_profile("c9-mxw01").unwrap();
    let job = encode_mxw01_job(&bitmap384(100, &[]), &profile, &EncodeOptions::default()).unwrap();
    assert_eq!(job.metadata.padded_rows, 100);
}

#[test]
fn mxw01_gray4() {
    let profile = get_profile("c9-mxw01").unwrap();
    let mut opts = EncodeOptions::default();
    opts.gray4 = Some(Gray4Raster { rows: 2, data: vec![0x8f; 192 * 2] });
    let job = encode_mxw01_job(&bitmap384(1, &[]), &profile, &opts).unwrap();
    let start_step = job.steps.iter().find(|s| s.label.starts_with("Start")).unwrap();
    let start = parse_frames(&start_step.data, Protocol::Mxw01, false).frames[0].clone();
    assert_eq!(hex(&start.payload, " "), "5A 00 30 02");
    assert_eq!(job.data_bytes, 90 * 192);
}

#[test]
fn encode_job_dispatches_by_protocol() {
    let bmp = bitmap384(1, &[]);
    assert_eq!(encode_job(&bmp, &get_profile("c9-mxw01").unwrap(), &EncodeOptions::default()).unwrap().protocol, Protocol::Mxw01);
    assert_eq!(encode_job(&bmp, &get_profile("gt01").unwrap(), &EncodeOptions::default()).unwrap().protocol, Protocol::Cat5178);
}

#[test]
fn profiles_resolution() {
    assert_eq!(resolve_profile(Some("MXW01-1234"), &[]).id, "c9-mxw01");
    assert_eq!(resolve_profile(Some("GT01"), &[]).id, "gt01");
    assert_eq!(resolve_profile(Some("GB03"), &[]).id, "gb03");
    assert_eq!(resolve_profile(Some("MXTP-100"), &[]).id, "mx10");
    assert_eq!(
        resolve_profile(Some("SomethingElse"), &["0000ae30-0000-1000-8000-00805f9b34fb".into()]).id,
        "generic-cat"
    );
    assert!(get_profile("nope").is_err());
    assert_eq!(profiles().len(), 7);
}

#[test]
fn status_parsers() {
    let s = parse_cat_status_flags(0x10);
    assert_eq!(s.paused, Some(true));
    assert_eq!(s.paper_out, Some(false));
    assert_eq!(parse_cat_status_flags(0x01).paper_out, Some(true));

    let payload = [0u8, 0, 0, 87, 31, 0, 0, 0];
    let st = parse_mxw01_status_payload(&payload);
    assert_eq!(st.state.as_deref(), Some("ready"));
    assert_eq!(st.battery_percent, Some(87));
    assert_eq!(st.temperature_c, Some(31));
    assert_eq!(st.error, None);

    let err = parse_mxw01_status_payload(&[0, 0, 0, 55, 45, 0, 1, 0x04]);
    assert_eq!(err.overheat, Some(true));
    assert!(err.error.unwrap().to_lowercase().contains("overheat"));

    let short = parse_mxw01_status_payload(&[0]);
    assert_eq!(short.battery_percent, None);
}

#[test]
fn paper_estimation() {
    let est = estimate_paper(&bitmap384(160, &[]), &get_profile("c9-mxw01").unwrap(), &EncodeOptions::default()).unwrap();
    assert_eq!(est.width_px, 384);
    assert!((est.paper_width_mm - 48.0).abs() < 0.5);
    assert!(est.rows >= 90);
    assert!(est.paper_length_mm > 0.0);
    assert!(est.bytes > 0);
    assert!(est.estimated_seconds > 0.0);
}

#[test]
fn bitmap_helpers() {
    let mut bmp = bitmap384(1, &[]);
    assert_eq!(pixel_at(&bmp, 10, 0), 0);
    bmp.set_pixel(10, 0, true);
    assert_eq!(pixel_at(&bmp, 10, 0), 1);
    assert_eq!(count_black_pixels(&bmp), 1);
}
