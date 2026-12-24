//! Status parsing for both protocol families.

use crate::frames::{cat_cmd, hex, mxw_cmd, ParsedFrame, Protocol};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct PrinterStatus {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature_c: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paper_out: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_open: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overheat: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub low_power: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
}

fn mxw_error_text(code: u8) -> String {
    match code {
        0x01 | 0x09 => "Out of paper".into(),
        0x04 => "Print head overheat".into(),
        0x08 => "Low battery".into(),
        _ => format!("Unknown error 0x{:02x}", code),
    }
}

pub fn parse_cat_status_flags(flags: u8) -> PrinterStatus {
    PrinterStatus {
        paper_out: Some(flags & 0x01 != 0),
        cover_open: Some(flags & 0x02 != 0),
        overheat: Some(flags & 0x04 != 0),
        low_power: Some(flags & 0x08 != 0),
        paused: Some(flags & 0x10 != 0),
        busy: Some(flags & 0x80 != 0),
        raw: Some(format!("flags=0x{:02x}", flags)),
        ..Default::default()
    }
}

pub fn parse_mxw01_status_payload(payload: &[u8]) -> PrinterStatus {
    let mut status = PrinterStatus {
        state: if !payload.is_empty() {
            Some(match payload[0] {
                0 => "ready".into(),
                1 => "printing".into(),
                2 => "feeding".into(),
                3 => "ejecting".into(),
                other => format!("state {}", other),
            })
        } else {
            None
        },
        raw: Some(hex(payload, " ")),
        ..Default::default()
    };
    if payload.len() > 3 {
        status.battery_percent = Some(payload[3]);
    }
    if payload.len() > 4 {
        status.temperature_c = Some(payload[4]);
    }
    if payload.len() > 6 {
        let error_code = if payload[6] != 0 && payload.len() > 7 { payload[7] } else { 0 };
        status.error_code = Some(error_code);
        status.error = if error_code != 0 {
            Some(mxw_error_text(error_code))
        } else {
            None
        };
        let err = status.error.clone().unwrap_or_default().to_lowercase();
        status.paper_out = Some(err.contains("paper"));
        status.overheat = Some(err.contains("overheat"));
        status.low_power = Some(err.contains("battery"));
    }
    status
}

pub fn is_cat_status_frame(frame: &ParsedFrame) -> bool {
    frame.protocol == Protocol::Cat5178
        && frame.command == cat_cmd::STATUS
        && !frame.payload.is_empty()
}

pub fn is_mxw01_status_frame(frame: &ParsedFrame) -> bool {
    frame.protocol == Protocol::Mxw01 && frame.command == mxw_cmd::STATUS
}

pub fn merge_status(prev: &PrinterStatus, next: &PrinterStatus) -> PrinterStatus {
    let mut out = prev.clone();
    macro_rules! merge {
        ($($field:ident),*) => {
            $(if next.$field.is_some() { out.$field = next.$field.clone(); })*
        };
    }
    merge!(
        battery_percent,
        temperature_c,
        paper_out,
        cover_open,
        overheat,
        low_power,
        paused,
        busy,
        state,
        error_code,
        error,
        raw
    );
    out
}
