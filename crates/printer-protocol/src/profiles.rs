//! Printer profiles, data-only capability descriptions.

use crate::frames::Protocol;
use serde::{Deserialize, Serialize};

pub const UUID_BASE: &str = "-0000-1000-8000-00805f9b34fb";

pub fn short_uuid(short: &str) -> String {
    format!("0000{}{}", short.to_lowercase(), UUID_BASE)
}

pub fn uuid_ae30() -> String { short_uuid("ae30") }
pub fn uuid_af30() -> String { short_uuid("af30") }
pub fn uuid_ae3a() -> String { short_uuid("ae3a") }
pub fn uuid_ae01() -> String { short_uuid("ae01") }
pub fn uuid_ae02() -> String { short_uuid("ae02") }
pub fn uuid_ae03() -> String { short_uuid("ae03") }

pub const DEFAULT_PROFILE_ID: &str = "c9-mxw01";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PrinterProfile {
    pub id: String,
    pub name: String,
    pub protocol: Protocol,
    pub width_px: u32,
    pub dpi: u32,
    pub service_uuids: Vec<String>,
    pub write_uuid: String,
    pub notify_uuid: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_uuid: Option<String>,
    pub chunk_size: usize,
    pub write_delay_ms: u64,
    pub flow_control: bool,
    pub name_patterns: Vec<String>,
    pub evidence: String,
    pub notes: String,

    // cat-51-78 options
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub energy: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feed_speed: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feed_rows: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feed_commands: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_rle: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix_a3: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_setup: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_lattice: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leading_blank_rows: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trailing_blank_rows: Option<u32>,

    // mxw01 options
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub density: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_rows: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_gray4: Option<bool>,
}

fn cat_profile(id: &str, name: &str, notes: &str, patterns: &[&str], overrides: impl FnOnce(&mut PrinterProfile)) -> PrinterProfile {
    let mut p = PrinterProfile {
        id: id.to_string(),
        name: name.to_string(),
        protocol: Protocol::Cat5178,
        width_px: 384,
        dpi: 203,
        service_uuids: vec![uuid_ae30(), uuid_af30()],
        write_uuid: uuid_ae01(),
        notify_uuid: uuid_ae02(),
        data_uuid: None,
        chunk_size: 20,
        write_delay_ms: 20,
        flow_control: true,
        name_patterns: patterns.iter().map(|s| s.to_string()).collect(),
        evidence: "documented".to_string(),
        notes: notes.to_string(),
        energy: Some(12000),
        speed: Some(0x1e),
        feed_speed: Some(0x19),
        feed_rows: Some(96),
        feed_commands: Some(2),
        quality: Some(0x33),
        supports_rle: Some(true),
        prefix_a3: None,
        include_setup: Some(false),
        include_lattice: Some(true),
        leading_blank_rows: Some(0),
        trailing_blank_rows: Some(0),
        density: None,
        min_rows: None,
        supports_gray4: None,
    };
    overrides(&mut p);
    p
}

pub fn profiles() -> Vec<PrinterProfile> {
    vec![
        PrinterProfile {
            id: "c9-mxw01".into(),
            name: "C9 / MXW01 (Fun Print)".into(),
            protocol: Protocol::Mxw01,
            width_px: 384,
            dpi: 203,
            service_uuids: vec![uuid_ae30(), uuid_af30()],
            write_uuid: uuid_ae01(),
            notify_uuid: uuid_ae02(),
            data_uuid: Some(uuid_ae03()),
            chunk_size: 48,
            write_delay_ms: 15,
            flow_control: false,
            name_patterns: vec!["MXW01".into(), "C9".into(), "FUNPRINT".into(), "FUN PRINT".into()],
            evidence: "documented".into(),
            notes: "MXW01/C9 family (Fun Print app). Frame preamble 22 21; control frames on AE01, raw raster on AE03. Advertises AF30, exposes AE30. 90-row minimum raster (tentative from reference implementations).".into(),
            energy: None,
            speed: None,
            feed_speed: None,
            feed_rows: None,
            feed_commands: None,
            quality: None,
            supports_rle: None,
            prefix_a3: None,
            include_setup: None,
            include_lattice: None,
            leading_blank_rows: None,
            trailing_blank_rows: None,
            density: Some(0x5d),
            min_rows: Some(90),
            supports_gray4: Some(true),
        },
        cat_profile(
            "gb01", "GB01",
            "Common 51 78 family. Raw A2 rows. Energy and pacing vary by unit.",
            &["GB01"],
            |p| { p.chunk_size = 63; p.write_delay_ms = 6; },
        ),
        cat_profile(
            "gb02", "GB02",
            "Common 51 78 family. Feed/energy commands may have no effect on some units.",
            &["GB02"],
            |p| { p.chunk_size = 83; p.write_delay_ms = 6; p.feed_commands = Some(1); },
        ),
        cat_profile(
            "gb03", "GB03",
            "Tiny variant. Initial 0x12 prefix on the first A3 is model-dependent.",
            &["GB03"],
            |p| { p.chunk_size = 83; p.write_delay_ms = 6; p.supports_rle = Some(true); p.prefix_a3 = Some(true); },
        ),
        cat_profile(
            "gt01", "GT01",
            "Captured GT01 sequence: A3, A4 quality, A6 start, AF 12000, BE 00, BD speed, rows, BD feed speed, A1 x2, A6 end, A3. One capture used ATT MTU 123 and 120-byte writes.",
            &["GT01"],
            |p| {
                p.chunk_size = 120;
                p.write_delay_ms = 4;
                p.leading_blank_rows = Some(1);
                p.trailing_blank_rows = Some(1);
                p.evidence = "community-tested".into();
            },
        ),
        cat_profile(
            "mx10", "MX10 / MX05 family",
            "Basic 51 78, V5G, or V5X depending on firmware. MX10 tested by the community with 200-byte writes and 20 ms delay; 63 bytes is used as a conservative default.",
            &["MX05", "MX06", "MX08", "MX09", "MX10", "MX11", "YT01", "PD01", "MXTP"],
            |p| { p.chunk_size = 63; p.write_delay_ms = 20; },
        ),
        cat_profile(
            "generic-cat", "Generic 51 78 thermal printer",
            "Conservative fallback for unknown 51 78 devices: 20-byte writes (ATT default MTU 23), 20 ms delay, RLE disabled for safety.",
            &[],
            |p| { p.supports_rle = Some(false); },
        ),
    ]
}

pub fn get_profile(id: &str) -> Result<PrinterProfile, String> {
    profiles()
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("Unknown printer profile: {}", id))
}

pub fn resolve_profile(name: Option<&str>, service_uuids: &[String]) -> PrinterProfile {
    let upper = name.unwrap_or("").trim().to_uppercase();
    if !upper.is_empty() {
        let mut best: Option<(PrinterProfile, usize)> = None;
        for p in profiles() {
            for pattern in &p.name_patterns {
                let pat = pattern.to_uppercase();
                if upper.starts_with(&pat) {
                    let better = match &best {
                        Some((_, len)) => pat.len() > *len,
                        None => true,
                    };
                    if better {
                        best = Some((p.clone(), pat.len()));
                    }
                }
            }
        }
        if let Some((p, _)) = best {
            return p;
        }
    }
    let ae30 = uuid_ae30();
    let af30 = uuid_af30();
    let _has_service = service_uuids
        .iter()
        .any(|u| u.eq_ignore_ascii_case(&ae30) || u.eq_ignore_ascii_case(&af30));
    get_profile("generic-cat").unwrap()
}

pub fn dots_per_mm(profile: &PrinterProfile) -> f64 {
    profile.dpi as f64 / 25.4
}

pub fn profile_matches_uuid(profile: &PrinterProfile, uuid: &str) -> bool {
    let u = uuid.to_lowercase();
    profile.service_uuids.iter().any(|s| s.to_lowercase() == u)
        || profile.write_uuid.eq_ignore_ascii_case(&u)
        || profile.notify_uuid.eq_ignore_ascii_case(&u)
        || profile
            .data_uuid
            .as_ref()
            .map(|d| d.eq_ignore_ascii_case(&u))
            .unwrap_or(false)
}
