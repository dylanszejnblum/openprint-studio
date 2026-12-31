//! Virtual printer emulator. Explicitly simulated: decodes both wire protocols and
//! reconstructs the raster the device would have printed.

use crate::{DeviceInfo, Notification, Transport, TransportResult};
use parking_lot::Mutex;
use printer_protocol::*;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;

#[derive(Debug, Default)]
struct CatState {
    rows: Vec<Vec<u8>>,
    feed_rows: u32,
    session: bool,
    rx: Vec<u8>,
}

#[derive(Debug, Default)]
struct MxwState {
    rx: Vec<u8>,
    intensity: u8,
    expected_rows: u32,
    mode: u8,
    row_bytes: usize,
    data: Vec<u8>,
    printing: bool,
    rx_rows: u32,
}

#[derive(Debug)]
struct EmuState {
    protocol: Option<Protocol>,
    width_px: u32,
    stride: usize,
    cat: CatState,
    mxw: MxwState,
    printing: bool,
    bytes_received: u64,
    write_count: u64,
    paper_out: bool,
    disconnect_after: Option<usize>,
    fail_every: Option<usize>,
    paper_rows: u32,
}

impl EmuState {
    fn new() -> Self {
        EmuState {
            protocol: None,
            width_px: 384,
            stride: 48,
            cat: CatState::default(),
            mxw: MxwState::default(),
            printing: false,
            bytes_received: 0,
            write_count: 0,
            paper_out: false,
            disconnect_after: None,
            fail_every: None,
            paper_rows: 0,
        }
    }
}

pub struct EmulatorTransport {
    profile: Option<PrinterProfile>,
    connected: bool,
    device: Option<DeviceInfo>,
    tx: broadcast::Sender<Notification>,
    state: Arc<Mutex<EmuState>>,
    latency_ms: u64,
}

impl Default for EmulatorTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl EmulatorTransport {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(1024);
        EmulatorTransport {
            profile: None,
            connected: false,
            device: None,
            tx,
            state: Arc::new(Mutex::new(EmuState::new())),
            latency_ms: 0,
        }
    }

    pub fn set_latency_ms(&mut self, ms: u64) {
        self.latency_ms = ms;
    }

    pub fn reconstructed_bitmap(&self) -> Option<PackedBitmap> {
        let st = self.state.lock();
        match st.protocol {
            Some(Protocol::Cat5178) => {
                if st.cat.rows.is_empty() {
                    return None;
                }
                let stride = st.stride;
                let mut data = Vec::with_capacity(stride * st.cat.rows.len());
                for row in &st.cat.rows {
                    data.extend_from_slice(row);
                }
                Some(PackedBitmap { width: st.width_px, height: st.cat.rows.len() as u32, data })
            }
            Some(Protocol::Mxw01) => {
                if st.mxw.data.is_empty() {
                    return None;
                }
                let row_bytes = if st.mxw.row_bytes > 0 { st.mxw.row_bytes } else { st.stride };
                let rows = st.mxw.data.len() / row_bytes;
                if rows == 0 {
                    return None;
                }
                if st.mxw.mode == 2 {
                    // 4-bit gray: reconstruct a thresholded bitmap (black nibble > 7).
                    let stride = st.stride;
                    let mut data = vec![0u8; stride * rows];
                    for y in 0..rows {
                        for x in 0..st.width_px as usize {
                            let byte = st.mxw.data[y * row_bytes + x / 2];
                            let nib = if x % 2 == 0 { byte >> 4 } else { byte & 0x0f };
                            let black = nib >= 8;
                            if black {
                                data[y * stride + (x >> 3)] |= 1 << (7 - (x & 7));
                            }
                        }
                    }
                    Some(PackedBitmap { width: st.width_px, height: rows as u32, data })
                } else {
                    let stride = st.stride;
                    let mut data = vec![0u8; stride * rows];
                    for y in 0..rows {
                        for x in 0..stride {
                            data[y * stride + x] = reverse_bits(st.mxw.data[y * row_bytes + x]);
                        }
                    }
                    Some(PackedBitmap { width: st.width_px, height: rows as u32, data })
                }
            }
            None => None,
        }
    }

    /// Reconstructed grayscale view (downsampled from 4-bit gray when used, else from 1-bit).
    pub fn reconstructed_gray(&self) -> Option<printer_raster::GrayImage> {
        let st = self.state.lock();
        if st.protocol != Some(Protocol::Mxw01) || st.mxw.mode != 2 || st.mxw.data.is_empty() {
            return None;
        }
        let row_bytes = st.mxw.row_bytes;
        let rows = st.mxw.data.len() / row_bytes;
        let w = st.width_px as usize;
        let mut data = vec![255u8; w * rows];
        for y in 0..rows {
            for x in 0..w {
                let byte = st.mxw.data[y * row_bytes + x / 2];
                let nib = if x % 2 == 0 { byte >> 4 } else { byte & 0x0f };
                data[y * w + x] = 255u8.saturating_sub(nib * 17);
            }
        }
        Some(printer_raster::GrayImage { width: st.width_px, height: rows as u32, data })
    }

    pub fn is_printing(&self) -> bool {
        self.state.lock().printing
    }

    pub fn bytes_received(&self) -> u64 {
        self.state.lock().bytes_received
    }

    pub fn paper_rows(&self) -> u32 {
        self.state.lock().paper_rows
    }

    /// Approximate print progress in 0..=1 based on rows received versus expected.
    pub fn progress(&self) -> f64 {
        let st = self.state.lock();
        match st.protocol {
            Some(Protocol::Mxw01) if st.mxw.expected_rows > 0 => {
                let row_bytes = st.mxw.row_bytes.max(1);
                let rows = (st.mxw.data.len() / row_bytes) as f64;
                (rows / st.mxw.expected_rows as f64).clamp(0.0, 1.0)
            }
            Some(Protocol::Cat5178) if st.cat.session => 0.5,
            _ => 0.0,
        }
    }

    pub fn paper_length_mm(&self) -> f64 {
        let st = self.state.lock();
        let dpi = self.profile.as_ref().map(|p| p.dpi).unwrap_or(203);
        st.paper_rows as f64 * (25.4 / dpi as f64)
    }

    pub fn simulate_paper_out(&self, out: bool) {
        self.state.lock().paper_out = out;
    }

    pub fn simulate_disconnect_after(&self, bytes: Option<usize>) {
        self.state.lock().disconnect_after = bytes;
    }

    pub fn set_fail_every(&self, every: Option<usize>) {
        self.state.lock().fail_every = every;
    }

    fn emit(&self, channel: Channel, data: Vec<u8>) {
        let _ = self.tx.send(Notification { channel, data });
    }

    fn handle_cat_frame(&self, st: &mut EmuState, frame: ParsedFrame) -> Vec<Notification> {
        let mut notes = Vec::new();
        match frame.command {
            cat_cmd::STATE => {
                st.cat.session = !st.cat.session;
                if !st.cat.session {
                    st.printing = false;
                }
                notes.push(Notification {
                    channel: Channel::Control,
                    data: cat_frame(cat_cmd::STATE, &[0x00], 1),
                });
            }
            cat_cmd::DEVICE_INFO => {
                notes.push(Notification {
                    channel: Channel::Control,
                    data: cat_frame(cat_cmd::DEVICE_INFO, b"OpenPrint Emulator", 1),
                });
            }
            cat_cmd::RAW_ROW => {
                let row: Vec<u8> = frame.payload.iter().map(|b| reverse_bits(*b)).collect();
                let mut row = row;
                row.resize(st.stride, 0);
                st.cat.rows.push(row);
                st.printing = true;
                st.paper_rows = st.cat.rows.len() as u32 + st.cat.feed_rows;
            }
            cat_cmd::RLE_ROW => {
                if let Some(row) = decode_cat_rle_row(&frame.payload, st.width_px, st.stride) {
                    st.cat.rows.push(row);
                    st.printing = true;
                    st.paper_rows = st.cat.rows.len() as u32 + st.cat.feed_rows;
                }
            }
            cat_cmd::FEED => {
                let rows = u16_from_le(&frame.payload, 0) as u32;
                st.cat.feed_rows = st.cat.feed_rows.saturating_add(rows);
                st.paper_rows = st.cat.rows.len() as u32 + st.cat.feed_rows;
            }
            cat_cmd::STATUS => {}
            _ => {}
        }
        notes
    }

    fn handle_mxw_frame(&self, st: &mut EmuState, frame: ParsedFrame) -> Vec<Notification> {
        let mut notes = Vec::new();
        let mut reply = |command: u8, payload: &[u8]| {
            notes.push(Notification {
                channel: Channel::Control,
                data: mxw_reply_frame(command, payload, 0x01),
            });
        };
        match frame.command {
            mxw_cmd::INTENSITY => {
                st.mxw.intensity = frame.payload.first().copied().unwrap_or(0x5d);
            }
            mxw_cmd::STATUS => {
                let state: u8 = if st.mxw.printing { 1 } else { 0 };
                let (flag, err) = if st.paper_out { (1u8, 1u8) } else { (0u8, 0u8) };
                reply(mxw_cmd::STATUS, &[state, 0, 0, 78, 28, 0, flag, err]);
            }
            mxw_cmd::START => {
                let rows = u16_from_le(&frame.payload, 0) as u32;
                let mode = frame.payload.get(3).copied().unwrap_or(0);
                if st.paper_out {
                    reply(mxw_cmd::START, &[0x01]);
                } else {
                    st.mxw.expected_rows = rows;
                    st.mxw.mode = mode;
                    st.mxw.row_bytes = if mode == 2 { (st.width_px / 2) as usize } else { st.stride };
                    st.mxw.data.clear();
                    st.mxw.rx_rows = 0;
                    st.mxw.printing = true;
                    st.printing = true;
                    reply(mxw_cmd::START, &[0x00]);
                }
            }
            mxw_cmd::FLUSH => {
                if st.mxw.printing {
                    st.mxw.printing = false;
                    st.printing = false;
                    st.paper_rows = st.mxw.expected_rows;
                    let row_bytes = st.mxw.row_bytes;
                    st.mxw.rx_rows = (st.mxw.data.len() / row_bytes.max(1)) as u32;
                    reply(mxw_cmd::COMPLETE, &[]);
                }
            }
            mxw_cmd::CANCEL => {
                st.mxw.printing = false;
                st.printing = false;
            }
            mxw_cmd::BATTERY => {
                reply(mxw_cmd::BATTERY, &[78]);
            }
            mxw_cmd::TYPE => {
                reply(mxw_cmd::TYPE, &[0x01]);
            }
            mxw_cmd::VERSION => {
                reply(mxw_cmd::VERSION, b"OPENPRINT-EMU-1.0");
            }
            _ => {}
        }
        notes
    }

    fn process_bytes(&self, st: &mut EmuState, channel: Channel, data: &[u8]) -> Vec<Notification> {
        let protocol = st.protocol.unwrap_or(Protocol::Cat5178);
        if protocol == Protocol::Mxw01 && channel == Channel::Data {
            if st.mxw.printing {
                st.mxw.data.extend_from_slice(data);
                let row_bytes = st.mxw.row_bytes.max(1);
                st.mxw.rx_rows = (st.mxw.data.len() / row_bytes) as u32;
            }
            return Vec::new();
        }
        let buf = if protocol == Protocol::Mxw01 { &mut st.mxw.rx } else { &mut st.cat.rx };
        buf.extend_from_slice(data);
        let parsed = parse_frames(buf, protocol, protocol == Protocol::Cat5178);
        *buf = parsed.rest;
        let mut notes = Vec::new();
        for frame in parsed.frames {
            match protocol {
                Protocol::Cat5178 => notes.extend(self.handle_cat_frame(st, frame)),
                Protocol::Mxw01 => notes.extend(self.handle_mxw_frame(st, frame)),
            }
        }
        notes
    }
}

fn decode_cat_rle_row(payload: &[u8], width_px: u32, stride: usize) -> Option<Vec<u8>> {
    let mut row = vec![0u8; stride];
    let mut x = 0u32;
    for &byte in payload {
        let bit = (byte & 0x80) != 0;
        let len = (byte & 0x7f) as u32;
        if len == 0 {
            continue;
        }
        if bit {
            for _ in 0..len {
                if x >= width_px {
                    break;
                }
                row[(x as usize) >> 3] |= 1 << (7 - (x as usize & 7));
                x += 1;
            }
        } else {
            x += len;
        }
        if x >= width_px {
            break;
        }
    }
    Some(row)
}

#[async_trait::async_trait]
impl Transport for EmulatorTransport {
    fn kind(&self) -> &'static str {
        "emulator"
    }

    fn is_connected(&self) -> bool {
        self.connected
    }

    async fn scan(&self, _timeout_ms: u64) -> TransportResult<Vec<DeviceInfo>> {
        let mut uuids = vec![uuid_ae30(), uuid_af30()];
        if let Some(p) = &self.profile {
            uuids = p.service_uuids.clone();
        }
        Ok(vec![DeviceInfo {
            id: "emulator".into(),
            name: Some("OpenPrint Emulator (simulated)".into()),
            rssi: None,
            service_uuids: uuids,
            simulated: true,
        }])
    }

    async fn connect(
        &mut self,
        _selector: Option<&str>,
        profile: &PrinterProfile,
        _auto_resolve: bool,
    ) -> TransportResult<DeviceInfo> {
        self.profile = Some(profile.clone());
        self.connected = true;
        let mut st = self.state.lock();
        *st = EmuState::new();
        st.protocol = Some(profile.protocol);
        st.width_px = profile.width_px;
        st.stride = (profile.width_px as usize + 7) / 8;
        drop(st);
        let info = DeviceInfo {
            id: "emulator".into(),
            name: Some(format!("OpenPrint Emulator — {} (simulated)", profile.name)),
            rssi: None,
            service_uuids: profile.service_uuids.clone(),
            simulated: true,
        };
        self.device = Some(info.clone());
        Ok(info)
    }

    async fn disconnect(&mut self) -> TransportResult<()> {
        self.connected = false;
        self.state.lock().printing = false;
        Ok(())
    }

    async fn write(&mut self, channel: Channel, data: &[u8]) -> TransportResult<()> {
        if !self.connected {
            return Err("Emulator is not connected".into());
        }
        if self.latency_ms > 0 {
            tokio::time::sleep(Duration::from_millis(self.latency_ms)).await;
        }
        let notes = {
            let mut st = self.state.lock();
            st.write_count += 1;
            let count = st.write_count;
            if let Some(every) = st.fail_every {
                if every > 0 && count as usize % every == 0 {
                    return Err(format!("Simulated write failure on write {} (emulator)", count));
                }
            }
            if let Some(limit) = st.disconnect_after {
                if st.bytes_received.saturating_add(data.len() as u64) >= limit as u64 {
                    self.connected = false;
                    st.printing = false;
                    return Err("Simulated Bluetooth disconnect (emulator)".into());
                }
            }
            st.bytes_received += data.len() as u64;
            self.process_bytes(&mut st, channel, data)
        };
        for n in notes {
            self.emit(n.channel, n.data);
        }
        Ok(())
    }

    fn subscribe(&self) -> broadcast::Receiver<Notification> {
        self.tx.subscribe()
    }

    fn supports_notifications(&self) -> bool {
        true
    }

    fn device_info(&self) -> Option<DeviceInfo> {
        self.device.clone()
    }
}
