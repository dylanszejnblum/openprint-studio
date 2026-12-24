//! Frame encoding, CRC-8 and parsing for both printer families.
//!
//! Common 51 78 frame:
//!   51 78 | cmd | dir(00 request / 01 response) | len u16le | payload | crc8(payload) | FF
//! MXW01 22 21 frame:
//!   22 21 | cmd | 00 | len u16le | payload | crc8(payload) | FF
//!
//! CRC-8: polynomial 0x07, init 0x00, MSB-first, no reflection, no final XOR.

use serde::{Deserialize, Serialize};

pub const CAT_PREAMBLE: [u8; 2] = [0x51, 0x78];
pub const MXW_PREAMBLE: [u8; 2] = [0x22, 0x21];

const CRC_TABLE: [u8; 256] = {
    let mut table = [0u8; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u8;
        let mut bit = 0;
        while bit < 8 {
            c = if c & 0x80 != 0 { (c << 1) ^ 0x07 } else { c << 1 };
            bit += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
};

pub fn crc8(data: &[u8]) -> u8 {
    let mut crc = 0u8;
    for &b in data {
        crc = CRC_TABLE[(crc ^ b) as usize];
    }
    crc
}

pub fn reverse_bits(byte: u8) -> u8 {
    byte.reverse_bits()
}

pub fn u16le(value: u16) -> [u8; 2] {
    [(value & 0xff) as u8, ((value >> 8) & 0xff) as u8]
}

pub fn u16_from_le(data: &[u8], offset: usize) -> u16 {
    let lo = *data.get(offset).unwrap_or(&0) as u16;
    let hi = *data.get(offset + 1).unwrap_or(&0) as u16;
    lo | (hi << 8)
}

/// Encode one common-family frame. `direction` is 0 for host requests, 1 for printer responses.
pub fn cat_frame(command: u8, payload: &[u8], direction: u8) -> Vec<u8> {
    let mut out = Vec::with_capacity(6 + payload.len() + 2);
    out.extend_from_slice(&CAT_PREAMBLE);
    out.push(command);
    out.push(direction);
    out.extend_from_slice(&u16le(payload.len() as u16));
    out.extend_from_slice(payload);
    out.push(crc8(payload));
    out.push(0xff);
    out
}

/// Encode one MXW01-family frame. Outgoing frame size is payload_length + 8.
pub fn mxw_frame(command: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(6 + payload.len() + 2);
    out.extend_from_slice(&MXW_PREAMBLE);
    out.push(command);
    out.push(0x00);
    out.extend_from_slice(&u16le(payload.len() as u16));
    out.extend_from_slice(payload);
    out.push(crc8(payload));
    out.push(0xff);
    out
}

/// Reply variant used by the emulator; byte 3 is 01. Payloads follow the same layout.
pub fn mxw_reply_frame(command: u8, payload: &[u8], type_byte: u8) -> Vec<u8> {
    let mut frame = mxw_frame(command, payload);
    frame[3] = type_byte;
    frame
}

pub mod cat_cmd {
    pub const RETRACT: u8 = 0xa0;
    pub const FEED: u8 = 0xa1;
    pub const RAW_ROW: u8 = 0xa2;
    pub const STATE: u8 = 0xa3;
    pub const QUALITY: u8 = 0xa4;
    pub const LATTICE: u8 = 0xa6;
    pub const DEVICE_INFO: u8 = 0xa8;
    pub const UPDATE: u8 = 0xa9;
    pub const STATUS: u8 = 0xae;
    pub const ENERGY: u8 = 0xaf;
    pub const DEVICE_ID: u8 = 0xbb;
    pub const SPEED: u8 = 0xbd;
    pub const PRINT_MODE: u8 = 0xbe;
    pub const RLE_ROW: u8 = 0xbf;
}

pub mod mxw_cmd {
    pub const STATUS: u8 = 0xa1;
    pub const INTENSITY: u8 = 0xa2;
    pub const COUNT: u8 = 0xa7;
    pub const START: u8 = 0xa9;
    pub const COMPLETE: u8 = 0xaa;
    pub const BATTERY: u8 = 0xab;
    pub const CANCEL: u8 = 0xac;
    pub const FLUSH: u8 = 0xad;
    pub const TYPE: u8 = 0xb0;
    pub const VERSION: u8 = 0xb1;
}

pub fn cat_pause_frame() -> Vec<u8> {
    cat_frame(cat_cmd::STATUS, &[0x10], 1)
}

pub fn cat_resume_frame() -> Vec<u8> {
    cat_frame(cat_cmd::STATUS, &[0x00], 1)
}

/// Convenience constants as slices (use `cat_pause_frame()` for an owned Vec).
pub const CAT_PAUSE_FRAME_BYTES: [u8; 9] = [0x51, 0x78, 0xae, 0x01, 0x01, 0x00, 0x10, 0x70, 0xff];
pub const CAT_RESUME_FRAME_BYTES: [u8; 9] = [0x51, 0x78, 0xae, 0x01, 0x01, 0x00, 0x00, 0x00, 0xff];
pub const CAT_PAUSE_FRAME: [u8; 9] = CAT_PAUSE_FRAME_BYTES;
pub const CAT_RESUME_FRAME: [u8; 9] = CAT_RESUME_FRAME_BYTES;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Protocol {
    #[serde(rename = "cat-51-78")]
    Cat5178,
    #[serde(rename = "mxw01")]
    Mxw01,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedFrame {
    pub protocol: Protocol,
    pub command: u8,
    pub type_byte: u8,
    pub payload: Vec<u8>,
    pub crc: u8,
    pub crc_valid: bool,
    pub raw: Vec<u8>,
}

impl ParsedFrame {
    pub fn hex(&self) -> String {
        hex(&self.raw, " ")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ParseResult {
    pub frames: Vec<ParsedFrame>,
    pub rest: Vec<u8>,
    pub errors: Vec<String>,
}

/// Parse complete frames from a byte buffer.
pub fn parse_frames(input: &[u8], protocol: Protocol, validate_crc: bool) -> ParseResult {
    let validate_crc = validate_crc || protocol == Protocol::Cat5178;
    let preamble = match protocol {
        Protocol::Cat5178 => CAT_PREAMBLE,
        Protocol::Mxw01 => MXW_PREAMBLE,
    };
    let mut frames = Vec::new();
    let mut errors = Vec::new();
    let mut offset = 0usize;
    while offset < input.len() {
        let mut start: Option<usize> = None;
        let mut i = offset;
        while i + 1 < input.len() {
            if input[i] == preamble[0] && input[i + 1] == preamble[1] {
                start = Some(i);
                break;
            }
            i += 1;
        }
        let start = match start {
            Some(s) => s,
            None => {
                let keep = if input.last() == Some(&preamble[0]) {
                    vec![preamble[0]]
                } else {
                    Vec::new()
                };
                return ParseResult { frames, rest: keep, errors };
            }
        };
        if start > offset {
            errors.push(format!("discarded {} byte(s) before preamble", start - offset));
        }
        if input.len() - start < 6 {
            return ParseResult { frames, rest: input[start..].to_vec(), errors };
        }
        let len = (input[start + 4] as usize) | ((input[start + 5] as usize) << 8);
        let total = 6 + len + 2;
        if input.len() - start < total {
            return ParseResult { frames, rest: input[start..].to_vec(), errors };
        }
        let raw = &input[start..start + total];
        let payload = raw[6..6 + len].to_vec();
        let stored_crc = raw[6 + len];
        let crc_valid = crc8(&payload) == stored_crc;
        if raw[7 + len] != 0xff {
            errors.push(format!(
                "invalid terminator 0x{:02x} at offset {}",
                raw[7 + len],
                start + 7 + len
            ));
            offset = start + 2;
            continue;
        }
        if validate_crc && !crc_valid {
            errors.push(format!("CRC mismatch for command 0x{:02x}", raw[2]));
            offset = start + 2;
            continue;
        }
        frames.push(ParsedFrame {
            protocol,
            command: raw[2],
            type_byte: raw[3],
            payload,
            crc: stored_crc,
            crc_valid,
            raw: raw.to_vec(),
        });
        offset = start + total;
    }
    ParseResult { frames, rest: Vec::new(), errors }
}

pub fn is_flow_control(frame: &ParsedFrame) -> Option<&'static str> {
    if frame.protocol != Protocol::Cat5178 || frame.command != cat_cmd::STATUS {
        return None;
    }
    let flags = *frame.payload.first()?;
    if flags & 0x10 != 0 {
        return Some("pause");
    }
    if flags == 0 {
        return Some("resume");
    }
    None
}

pub fn hex(data: &[u8], separator: &str) -> String {
    data.iter()
        .map(|b| format!("{:02X}", b))
        .collect::<Vec<_>>()
        .join(separator)
}

pub fn bytes_equal(a: &[u8], b: &[u8]) -> bool {
    a == b
}

pub fn concat_bytes(chunks: &[&[u8]]) -> Vec<u8> {
    let mut out = Vec::with_capacity(chunks.iter().map(|c| c.len()).sum());
    for c in chunks {
        out.extend_from_slice(c);
    }
    out
}

pub fn describe_command(protocol: Protocol, command: u8) -> String {
    match protocol {
        Protocol::Mxw01 => match command {
            0xa1 => "Status query".into(),
            0xa2 => "Print intensity".into(),
            0xa7 => "Count query (tentative)".into(),
            0xa9 => "Start print".into(),
            0xaa => "Print complete".into(),
            0xab => "Battery query".into(),
            0xac => "Cancel print (tentative)".into(),
            0xad => "Flush data".into(),
            0xb0 => "Printer type query".into(),
            0xb1 => "Version query".into(),
            _ => format!("Unknown 0x{:02x}", command),
        },
        Protocol::Cat5178 => match command {
            0xa0 => "Retract paper".into(),
            0xa1 => "Feed paper".into(),
            0xa2 => "Raw bitmap row".into(),
            0xa3 => "State / start".into(),
            0xa4 => "Quality".into(),
            0xa6 => "Lattice start/end".into(),
            0xa8 => "Device info query".into(),
            0xa9 => "Update device".into(),
            0xae => "Status / flow control".into(),
            0xaf => "Thermal energy".into(),
            0xbb => "Device ID".into(),
            0xbd => "Motor speed".into(),
            0xbe => "Print mode".into(),
            0xbf => "RLE bitmap row".into(),
            _ => format!("Unknown 0x{:02x}", command),
        },
    }
}
