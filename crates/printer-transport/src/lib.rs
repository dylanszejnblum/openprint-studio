//! Transport abstraction: virtual emulator, scriptable mock and BLE (btleplug).

pub mod emulator;
pub mod mock;
#[cfg(feature = "ble")]
pub mod ble;

pub use emulator::EmulatorTransport;
pub use mock::MockTransport;

use printer_protocol::{Channel, PrinterProfile};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DeviceInfo {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rssi: Option<i16>,
    #[serde(default)]
    pub service_uuids: Vec<String>,
    pub simulated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notification {
    pub channel: Channel,
    pub data: Vec<u8>,
}

pub type TransportResult<T> = Result<T, String>;

#[async_trait::async_trait]
pub trait Transport: Send + Sync {
    fn kind(&self) -> &'static str;
    fn is_connected(&self) -> bool;
    async fn scan(&self, timeout_ms: u64) -> TransportResult<Vec<DeviceInfo>>;
    /// Connect to a device. When `auto_resolve` is true, transports that can inspect the
    /// connected device (BLE advertised name / GATT services) resolve the printer profile
    /// themselves; otherwise `profile` is used verbatim.
    async fn connect(
        &mut self,
        selector: Option<&str>,
        profile: &PrinterProfile,
        auto_resolve: bool,
    ) -> TransportResult<DeviceInfo>;
    async fn disconnect(&mut self) -> TransportResult<()>;
    async fn write(&mut self, channel: Channel, data: &[u8]) -> TransportResult<()>;
    fn subscribe(&self) -> broadcast::Receiver<Notification>;
    fn supports_notifications(&self) -> bool;
    fn device_info(&self) -> Option<DeviceInfo>;
    /// Profile actually selected during the last connect (e.g. BLE auto-resolution from the
    /// advertised device name). `None` means the caller's profile is authoritative.
    fn active_profile(&self) -> Option<PrinterProfile> {
        None
    }

    async fn read_notification(&mut self, timeout_ms: u64) -> TransportResult<Option<Notification>> {
        let mut rx = self.subscribe();
        match tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), rx.recv()).await {
            Ok(Ok(n)) => Ok(Some(n)),
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => Ok(None),
            Ok(Err(broadcast::error::RecvError::Closed)) => Err("Transport notification channel closed".into()),
            Err(_) => Ok(None),
        }
    }
}

/// Create the default transport for a configuration. Emulator when `emulator` is true.
pub fn create_transport(emulator: bool) -> Box<dyn Transport> {
    if emulator {
        Box::new(EmulatorTransport::new())
    } else {
        #[cfg(feature = "ble")]
        {
            Box::new(ble::BleTransport::new())
        }
        #[cfg(not(feature = "ble"))]
        {
            Box::new(EmulatorTransport::new())
        }
    }
}
