use printer_protocol::*;
use printer_transport::*;

fn bitmap384(height: u32, pixels: &[(u32, u32)]) -> PackedBitmap {
    let stride = 48usize;
    let mut data = vec![0u8; stride * height as usize];
    for &(x, y) in pixels {
        data[y as usize * stride + (x as usize >> 3)] |= 1 << (7 - (x % 8));
    }
    PackedBitmap { width: 384, height, data }
}

async fn run_job(emu: &mut EmulatorTransport, job: &EncodedJob, profile: &PrinterProfile) {
    for step in &job.steps {
        if step.is_empty() {
            continue;
        }
        for chunk in step.data.chunks(20) {
            emu.write(step.channel, chunk).await.expect("emulator write");
        }
        if let Some(wait) = &step.wait_for {
            // Drain notifications until we see the awaited command.
            let mut found = false;
            for _ in 0..16 {
                match emu.read_notification(100).await.unwrap() {
                    Some(n) => {
                        let parsed = parse_frames(&n.data, profile.protocol, profile.protocol == Protocol::Cat5178);
                        if parsed.frames.iter().any(|f| f.command == wait.command && wait.accepts(&f.payload)) {
                            found = true;
                            break;
                        }
                    }
                    None => break,
                }
            }
            assert!(found, "expected wait notification for {} on {:?}", wait.command, profile.protocol);
        }
    }
}

trait StepExt {
    fn is_empty(&self) -> bool;
}
impl StepExt for TransmissionStep {
    fn is_empty(&self) -> bool {
        self.data.is_empty()
    }
}

#[tokio::test]
async fn emulator_cat_roundtrip_reconstructs_bitmap() {
    let profile = get_profile("gb01").unwrap();
    let bmp = bitmap384(5, &[(0, 0), (383, 4), (100, 2), (101, 2), (200, 3)]);
    let mut opts = EncodeOptions::default();
    opts.rle = Some(true);
    let job = encode_cat_job(&bmp, &profile, &opts).unwrap();
    let mut emu = EmulatorTransport::new();
    let info = emu.connect(None, &profile, true).await.unwrap();
    assert!(info.simulated);
    assert_eq!(emu.kind(), "emulator");
    run_job(&mut emu, &job, &profile).await;
    let recon = emu.reconstructed_bitmap().expect("bitmap");
    assert_eq!(recon.width, 384);
    assert_eq!(recon.height, 5);
    assert_eq!(recon.data, bmp.data);
    assert_eq!(emu.bytes_received(), job.total_bytes);
    // feed rows are tracked separately
    assert!(!emu.is_printing());
}

#[tokio::test]
async fn emulator_mxw01_roundtrip_reconstructs() {
    let profile = get_profile("c9-mxw01").unwrap();
    let bmp = bitmap384(3, &[(0, 0), (383, 2), (42, 1)]);
    let job = encode_mxw01_job(&bmp, &profile, &EncodeOptions::default()).unwrap();
    let mut emu = EmulatorTransport::new();
    let info = emu.connect(None, &profile, true).await.unwrap();
    assert!(info.simulated);
    let mut rx = emu.subscribe();
    for step in &job.steps {
        if step.data.is_empty() {
            continue;
        }
        for chunk in step.data.chunks(20) {
            emu.write(step.channel, chunk).await.unwrap();
        }
        if let Some(wait) = &step.wait_for {
            let mut ok = false;
            loop {
                let n = tokio::time::timeout(std::time::Duration::from_millis(500), rx.recv())
                    .await
                    .expect("notification timeout")
                    .expect("channel");
                let parsed = parse_frames(&n.data, Protocol::Mxw01, false);
                if let Some(f) = parsed.frames.first() {
                    if f.command == wait.command && wait.accepts(&f.payload) {
                        ok = true;
                        break;
                    }
                }
            }
            assert!(ok, "wait condition for {:?}", wait);
        }
    }
    let recon = emu.reconstructed_bitmap().expect("bitmap");
    assert_eq!(recon.width, 384);
    assert_eq!(recon.height, 90);
    assert_eq!(&recon.data[..48 * 3], &bmp.data[..48 * 3]);
    assert!(recon.data[48 * 3..].iter().all(|&b| b == 0));
    assert_eq!(emu.paper_rows(), 90);
    assert!(!emu.is_printing());
}

#[tokio::test]
async fn emulator_handles_mxw01_status_and_ack() {
    let profile = get_profile("c9-mxw01").unwrap();
    let mut emu = EmulatorTransport::new();
    emu.connect(None, &profile, true).await.unwrap();
    let mut rx = emu.subscribe();
    emu.write(Channel::Control, &mxw_frame(mxw_cmd::STATUS, &[0x00])).await.unwrap();
    let n = tokio::time::timeout(std::time::Duration::from_millis(500), rx.recv()).await.unwrap().unwrap();
    let parsed = parse_frames(&n.data, Protocol::Mxw01, false);
    let f = &parsed.frames[0];
    assert_eq!(f.command, mxw_cmd::STATUS);
    let status = parse_mxw01_status_payload(&f.payload);
    assert_eq!(status.state.as_deref(), Some("ready"));
    assert_eq!(status.battery_percent, Some(78));

    let start = mxw_frame(mxw_cmd::START, &[0x02, 0x00, 0x30, 0x00]);
    emu.write(Channel::Control, &start).await.unwrap();
    let n = tokio::time::timeout(std::time::Duration::from_millis(500), rx.recv()).await.unwrap().unwrap();
    let f = &parse_frames(&n.data, Protocol::Mxw01, false).frames[0];
    assert_eq!(f.command, mxw_cmd::START);
    assert_eq!(f.payload, vec![0]);
    assert!(emu.is_printing());
}

#[tokio::test]
async fn emulator_paper_out_refuses_start() {
    let profile = get_profile("c9-mxw01").unwrap();
    let mut emu = EmulatorTransport::new();
    emu.connect(None, &profile, true).await.unwrap();
    emu.simulate_paper_out(true);
    let mut rx = emu.subscribe();
    emu.write(Channel::Control, &mxw_frame(mxw_cmd::STATUS, &[0x00])).await.unwrap();
    let n = tokio::time::timeout(std::time::Duration::from_millis(500), rx.recv()).await.unwrap().unwrap();
    let f = &parse_frames(&n.data, Protocol::Mxw01, false).frames[0];
    let status = parse_mxw01_status_payload(&f.payload);
    assert_eq!(status.paper_out, Some(true));
    let start = mxw_frame(mxw_cmd::START, &[0x02, 0x00, 0x30, 0x00]);
    emu.write(Channel::Control, &start).await.unwrap();
    let n = tokio::time::timeout(std::time::Duration::from_millis(500), rx.recv()).await.unwrap().unwrap();
    let f = &parse_frames(&n.data, Protocol::Mxw01, false).frames[0];
    assert_eq!(f.payload, vec![1]);
    assert!(!emu.is_printing());
}

#[tokio::test]
async fn emulator_simulated_failures_and_disconnect() {
    let profile = get_profile("gb01").unwrap();
    let mut emu = EmulatorTransport::new();
    emu.connect(None, &profile, true).await.unwrap();
    emu.set_fail_every(Some(1));
    let err = emu.write(Channel::Control, &cat_frame(cat_cmd::STATE, &[0], 0)).await.unwrap_err();
    assert!(err.contains("Simulated write failure"));
    emu.set_fail_every(None);
    emu.simulate_disconnect_after(Some(5));
    let err = emu.write(Channel::Control, &vec![0u8; 10]).await.unwrap_err();
    assert!(err.contains("disconnect"));
    assert!(!emu.is_connected());
    let err = emu.write(Channel::Control, &[0]).await.unwrap_err();
    assert!(err.contains("not connected"));
}

#[tokio::test]
async fn mock_transport_records_writes_and_flow_control() {
    let profile = get_profile("gt01").unwrap();
    let mut mock = MockTransport::new();
    let frame = cat_pause_frame();
    mock.push_notification(Channel::Control, frame.clone());
    mock.push_notification(Channel::Control, cat_resume_frame());
    let n1 = mock.read_notification(200).await.unwrap().unwrap();
    assert_eq!(n1.data, frame);
    let parsed1 = parse_frames(&n1.data, Protocol::Cat5178, true);
    assert_eq!(is_flow_control(&parsed1.frames[0]), Some("pause"));
    let n2 = mock.read_notification(200).await.unwrap().unwrap();
    let parsed = parse_frames(&n2.data, Protocol::Cat5178, true);
    assert_eq!(is_flow_control(&parsed.frames[0]), Some("resume"));
    // Broadcast subscription also delivers notifications.
    let mut rx = mock.subscribe();
    mock.push_notification(Channel::Control, frame.clone());
    let broadcast = tokio::time::timeout(std::time::Duration::from_millis(200), rx.recv()).await.unwrap().unwrap();
    assert_eq!(broadcast.data, frame);
    mock.read_notification(1).await.unwrap();

    let err = mock.write(Channel::Control, &[1, 2, 3]).await.unwrap_err();
    assert!(err.contains("not connected"));
    mock.connect(None, &profile, true).await.unwrap();
    mock.write(Channel::Control, &[1, 2, 3]).await.unwrap();
    mock.write(Channel::Data, &[4, 5]).await.unwrap();
    let writes = mock.writes();
    assert_eq!(writes.len(), 2);
    assert_eq!(writes[0].data, vec![1, 2, 3]);
    assert_eq!(writes[1].channel, Channel::Data);
    assert!(mock.supports_notifications());
    assert_eq!(mock.kind(), "mock");
}

#[tokio::test]
async fn emulator_supports_scan_and_reconstructed_gray4() {
    let profile = get_profile("c9-mxw01").unwrap();
    let mut emu = EmulatorTransport::new();
    let devices = emu.scan(100).await.unwrap();
    assert_eq!(devices.len(), 1);
    assert!(devices[0].simulated);
    emu.connect(Some("emulator"), &profile, true).await.unwrap();
    // 4-bit gray mode 2, 2 rows padded to 90 rows.
    let rows = 2u16;
    let start = mxw_frame(mxw_cmd::START, &[rows as u8, (rows >> 8) as u8, 0x30, 0x02]);
    emu.write(Channel::Control, &start).await.unwrap();
    let mut gray = vec![0u8; 192 * 90];
    gray[0] = 0xf0;
    gray[1] = 0x0f;
    for chunk in gray.chunks(192) {
        emu.write(Channel::Data, chunk).await.unwrap();
    }
    emu.write(Channel::Control, &mxw_frame(mxw_cmd::FLUSH, &[0])).await.unwrap();
    let g = emu.reconstructed_gray().expect("gray");
    assert_eq!(g.width, 384);
    assert_eq!(g.height, 90);
    assert_eq!(g.data[0], 0);
    assert_eq!(g.data[1], 255);
    assert_eq!(g.data[2], 255);
    assert_eq!(g.data[3], 0);
}
