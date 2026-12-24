//! Local configuration file handling.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DaemonConfig {
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub remote_enabled: bool,
    #[serde(default = "default_remote_bind")]
    pub remote_bind: String,
    #[serde(default)]
    pub require_approval: bool,
}

impl Default for DaemonConfig {
    fn default() -> Self {
        DaemonConfig {
            port: default_port(),
            token: String::new(),
            remote_enabled: false,
            remote_bind: default_remote_bind(),
            require_approval: false,
        }
    }
}

fn default_port() -> u16 {
    8732
}
fn default_remote_bind() -> String {
    "0.0.0.0".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LimitsConfig {
    #[serde(default = "default_max_pages")]
    pub max_pages: u32,
    #[serde(default = "default_max_rows")]
    pub max_rows: u32,
    #[serde(default = "default_max_paper_mm")]
    pub max_paper_mm: f64,
    #[serde(default = "default_max_body_bytes")]
    pub max_body_bytes: usize,
    #[serde(default = "default_rate_limit")]
    pub rate_limit_per_min: u32,
}

impl Default for LimitsConfig {
    fn default() -> Self {
        LimitsConfig {
            max_pages: default_max_pages(),
            max_rows: default_max_rows(),
            max_paper_mm: default_max_paper_mm(),
            max_body_bytes: default_max_body_bytes(),
            rate_limit_per_min: default_rate_limit(),
        }
    }
}

fn default_max_pages() -> u32 { 50 }
fn default_max_rows() -> u32 { 4000 }
fn default_max_paper_mm() -> f64 { 3000.0 }
fn default_max_body_bytes() -> usize { 20 * 1024 * 1024 }
fn default_rate_limit() -> u32 { 120 }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct McpConfig {
    #[serde(default)]
    pub allow_print: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AutomationConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub rules: Vec<serde_json::Value>,
}

impl Default for AutomationConfig {
    fn default() -> Self {
        AutomationConfig { enabled: false, rules: Vec::new() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Config {
    #[serde(default = "default_profile")]
    pub default_profile: String,
    #[serde(default)]
    pub device_name: Option<String>,
    #[serde(default)]
    pub emulator: bool,
    #[serde(default)]
    pub daemon: DaemonConfig,
    #[serde(default)]
    pub limits: LimitsConfig,
    #[serde(default)]
    pub retain_content: bool,
    #[serde(default)]
    pub mcp: McpConfig,
    #[serde(default)]
    pub automation: AutomationConfig,
}

fn default_profile() -> String {
    "c9-mxw01".into()
}

impl Default for Config {
    fn default() -> Self {
        Config {
            default_profile: default_profile(),
            device_name: None,
            emulator: false,
            daemon: DaemonConfig::default(),
            limits: LimitsConfig::default(),
            retain_content: false,
            mcp: McpConfig::default(),
            automation: AutomationConfig::default(),
        }
    }
}

pub fn config_path() -> PathBuf {
    if let Ok(p) = std::env::var("OPENPRINT_CONFIG") {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                return PathBuf::from(appdata).join("openprint").join("config.json");
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            if !profile.trim().is_empty() {
                return PathBuf::from(profile).join(".config").join("openprint").join("config.json");
            }
        }
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".config").join("openprint").join("config.json")
}

pub fn generate_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

impl Config {
    pub fn load(path: Option<&Path>) -> Config {
        let p = path.map(|p| p.to_path_buf()).unwrap_or_else(config_path);
        let mut config: Config = match std::fs::read_to_string(&p) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
            Err(_) => Config::default(),
        };
        if config.daemon.token.is_empty() {
            config.daemon.token = generate_token();
        }
        config
    }

    pub fn save(&self, path: Option<&Path>) -> Result<(), String> {
        let p = path.map(|p| p.to_path_buf()).unwrap_or_else(config_path);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("Failed to create config dir: {}", e))?;
        }
        let text = serde_json::to_string_pretty(self).map_err(|e| format!("Failed to serialize config: {}", e))?;
        let tmp = p.with_extension("json.tmp");
        std::fs::write(&tmp, text).map_err(|e| format!("Failed to write config: {}", e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        }
        std::fs::rename(&tmp, &p).map_err(|e| format!("Failed to save config: {}", e))?;
        Ok(())
    }

    pub fn effective_token(&self) -> String {
        if self.daemon.token.is_empty() {
            generate_token()
        } else {
            self.daemon.token.clone()
        }
    }
}
