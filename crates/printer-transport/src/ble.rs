//! Physical BLE transport via btleplug (GATT AE30/AF30, write AE01/AE03, notify AE02).

use crate::{DeviceInfo, Notification, Transport, TransportResult};
use btleplug::api::{
    Central, CharPropFlags, Characteristic, Manager as _, Peripheral as _, ScanFilter, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral};
use printer_protocol::{resolve_profile, Channel, PrinterProfile};
use std::time::Duration;
use tokio::sync::broadcast;
use uuid::Uuid;

pub struct BleTransport {
    profile: Option<PrinterProfile>,
    device: Option<DeviceInfo>,
    peripheral: Option<Peripheral>,
    connected: bool,
    tx: broadcast::Sender<Notification>,
    notify_task: Option<tokio::task::JoinHandle<()>>,
}

impl Default for BleTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl BleTransport {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(1024);
        BleTransport {
            profile: None,
            device: None,
            peripheral: None,
            connected: false,
            tx,
            notify_task: None,
        }
    }

    async fn adapter() -> TransportResult<(Manager, Adapter)> {
        let manager = Manager::new().await.map_err(|e| {
            format!(
                "Bluetooth is unavailable: {}. Check that Bluetooth is turned on and OpenPrint has Bluetooth permission.",
                e
            )
        })?;
        let adapters = manager.adapters().await.map_err(|e| {
            format!("Failed to list Bluetooth adapters (is Bluetooth powered on?): {}", e)
        })?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| "No Bluetooth adapter found. Enable Bluetooth and retry.".to_string())?;
        Ok((manager, adapter))
    }

    fn parse_uuid(s: &str) -> Option<Uuid> {
        Uuid::parse_str(s).ok()
    }

    fn peripheral_info(p: &Peripheral, props: Option<&btleplug::api::PeripheralProperties>) -> DeviceInfo {
        DeviceInfo {
            id: format!("{:?}", p.id()),
            name: props.and_then(|pr| pr.local_name.clone()),
            rssi: props.and_then(|pr| pr.rssi),
            service_uuids: props
                .map(|pr| pr.services.iter().map(|u| u.to_string()).collect())
                .unwrap_or_default(),
            simulated: false,
        }
    }

    fn find_char(p: &Peripheral, uuid: &str) -> Option<Characteristic> {
        let target = Self::parse_uuid(uuid)?;
        p.characteristics().into_iter().find(|c| c.uuid == target)
    }
}

#[async_trait::async_trait]
impl Transport for BleTransport {
    fn kind(&self) -> &'static str {
        "ble"
    }

    fn is_connected(&self) -> bool {
        self.connected
    }

    async fn scan(&self, timeout_ms: u64) -> TransportResult<Vec<DeviceInfo>> {
        let (_manager, adapter) = Self::adapter().await?;
        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|e| format!("Failed to start BLE scan (is Bluetooth powered on?): {}", e))?;
        tokio::time::sleep(Duration::from_millis(timeout_ms.clamp(500, 10_000))).await;
        let peripherals = adapter
            .peripherals()
            .await
            .map_err(|e| format!("Failed to enumerate BLE peripherals: {}", e))?;
        let _ = adapter.stop_scan().await;
        let mut out = Vec::new();
        for p in peripherals {
            let props = p.properties().await.ok().flatten();
            out.push(Self::peripheral_info(&p, props.as_ref()));
        }
        Ok(out)
    }

    async fn connect(
        &mut self,
        selector: Option<&str>,
        profile: &PrinterProfile,
        auto_resolve: bool,
    ) -> TransportResult<DeviceInfo> {
        let (_manager, adapter) = Self::adapter().await?;
        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|e| format!("Failed to start BLE scan: {}", e))?;
        tokio::time::sleep(Duration::from_millis(2000)).await;
        let peripherals = adapter
            .peripherals()
            .await
            .map_err(|e| format!("Failed to enumerate BLE peripherals: {}", e))?;
        let _ = adapter.stop_scan().await;
        if peripherals.is_empty() {
            return Err("No BLE devices found. Make sure the printer is powered on and nearby.".into());
        }
        let mut chosen: Option<(Peripheral, DeviceInfo, PrinterProfile)> = None;
        let mut first: Option<(Peripheral, DeviceInfo)> = None;
        for p in peripherals {
            let props = p.properties().await.ok().flatten();
            let info = Self::peripheral_info(&p, props.as_ref());
            if first.is_none() {
                first = Some((p.clone(), info.clone()));
            }
            let services: Vec<String> = info.service_uuids.clone();
            let resolved = resolve_profile(info.name.as_deref(), &services);
            let name_matches = selector
                .map(|s| {
                    info.id.contains(s)
                        || info.name.as_deref().map(|n| n.to_lowercase().contains(&s.to_lowercase())).unwrap_or(false)
                })
                .unwrap_or(false);
            let profile_match = !resolved.name_patterns.is_empty() && {
                let upper = info.name.as_deref().unwrap_or("").to_uppercase();
                resolved.name_patterns.iter().any(|pat| upper.starts_with(&pat.to_uppercase()))
            };
            let service_match = info.service_uuids.iter().any(|u| {
                let l = u.to_lowercase();
                l == printer_protocol::uuid_ae30() || l == printer_protocol::uuid_af30()
            });
            if name_matches || (selector.is_none() && (profile_match || service_match)) {
                let chosen_profile = if auto_resolve { resolved } else { profile.clone() };
                chosen = Some((p, info, chosen_profile));
                break;
            }
        }
        let (peripheral, info, chosen_profile) = match chosen {
            Some(v) => v,
            None => {
                if let Some(sel) = selector {
                    return Err(format!("BLE device '{}' not found. Run `openprint scan` to list nearby devices.", sel));
                }
                let (p, info) = first.unwrap();
                (p, info, profile.clone())
            }
        };
        peripheral
            .connect()
            .await
            .map_err(|e| format!("Failed to connect to BLE device {:?}: {}", info.name, e))?;
        peripheral
            .discover_services()
            .await
            .map_err(|e| format!("Failed to discover GATT services: {}", e))?;
        let notify_char = Self::find_char(&peripheral, &chosen_profile.notify_uuid).ok_or_else(|| {
            format!(
                "Notify characteristic {} not found on device. Try another profile or run diagnostics.",
                chosen_profile.notify_uuid
            )
        })?;
        let write_char = Self::find_char(&peripheral, &chosen_profile.write_uuid).ok_or_else(|| {
            format!("Write characteristic {} not found on device.", chosen_profile.write_uuid)
        })?;
        if chosen_profile.protocol == printer_protocol::Protocol::Mxw01 {
            if let Some(data_uuid) = &chosen_profile.data_uuid {
                if Self::find_char(&peripheral, data_uuid).is_none() {
                    return Err(format!("Data characteristic {} not found on device.", data_uuid));
                }
            }
        }
        let _ = write_char.properties.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE);
        peripheral
            .subscribe(&notify_char)
            .await
            .map_err(|e| format!("Failed to subscribe to notifications: {}", e))?;
        let mut stream = peripheral
            .notifications()
            .await
            .map_err(|e| format!("Failed to open notification stream: {}", e))?;
        let tx = self.tx.clone();
        let task = tokio::spawn(async move {
            use futures::StreamExt;
            while let Some(n) = stream.next().await {
                let channel = Channel::Control;
                let _ = tx.send(Notification { channel, data: n.value });
            }
        });
        self.profile = Some(chosen_profile);
        self.device = Some(info.clone());
        self.peripheral = Some(peripheral);
        self.connected = true;
        self.notify_task = Some(task);
        Ok(info)
    }

    async fn disconnect(&mut self) -> TransportResult<()> {
        self.connected = false;
        if let Some(task) = self.notify_task.take() {
            task.abort();
        }
        if let Some(p) = self.peripheral.take() {
            let _ = p.disconnect().await;
        }
        Ok(())
    }

    async fn write(&mut self, channel: Channel, data: &[u8]) -> TransportResult<()> {
        if !self.connected {
            return Err("BLE device is not connected".into());
        }
        let profile = self.profile.clone().ok_or_else(|| "No profile set for BLE connection".to_string())?;
        let peripheral = self.peripheral.clone().ok_or_else(|| "No BLE peripheral".to_string())?;
        let uuid = if channel == Channel::Data {
            profile.data_uuid.clone().unwrap_or_else(|| profile.write_uuid.clone())
        } else {
            profile.write_uuid.clone()
        };
        let characteristic = Self::find_char(&peripheral, &uuid)
            .ok_or_else(|| format!("Characteristic {} not found", uuid))?;
        let chunk_size = profile.chunk_size.max(1);
        for chunk in data.chunks(chunk_size) {
            peripheral
                .write(&characteristic, chunk, WriteType::WithoutResponse)
                .await
                .map_err(|e| format!("BLE write failed: {}", e))?;
            if profile.write_delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(profile.write_delay_ms)).await;
            }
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

    fn active_profile(&self) -> Option<PrinterProfile> {
        self.profile.clone()
    }
}
