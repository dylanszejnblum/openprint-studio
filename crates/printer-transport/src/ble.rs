//! Physical BLE transport via btleplug (GATT AE30/AF30, write AE01/AE03, notify AE02).

use crate::{DeviceInfo, Notification, Transport, TransportResult};
use btleplug::api::{
    Central, CharPropFlags, Characteristic, Manager as _, Peripheral as _, ScanFilter, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral};
use printer_protocol::{resolve_profile, Channel, PrinterProfile, Protocol};
use std::time::Duration;
use tokio::sync::broadcast;
use uuid::Uuid;

/// How long connect() keeps scanning for the selected (or a supported) printer.
const CONNECT_SCAN_TIMEOUT: Duration = Duration::from_secs(8);
/// Full connect + GATT discovery attempts. Windows often fails the first GATT connection
/// after a scan (stale cache / device waking), so retries are required there.
const CONNECT_ATTEMPTS: usize = 3;
const DISCOVER_ATTEMPTS: usize = 3;
const SUBSCRIBE_ATTEMPTS: usize = 3;

pub struct BleTransport {
    profile: Option<PrinterProfile>,
    device: Option<DeviceInfo>,
    peripheral: Option<Peripheral>,
    connected: bool,
    write_type: WriteType,
    tx: broadcast::Sender<Notification>,
    notify_task: Option<tokio::task::JoinHandle<()>>,
}

impl Default for BleTransport {
    fn default() -> Self {
        Self::new()
    }
}

fn platform_hint() -> &'static str {
    #[cfg(windows)]
    {
        " On Windows: open Settings → Bluetooth & devices, make sure Bluetooth is on, pair the printer (Add device → Bluetooth) if it still fails, and keep the printer awake (many units sleep after idle)."
    }
    #[cfg(target_os = "macos")]
    {
        " On macOS: allow Bluetooth for OpenPrint Studio in System Settings → Privacy & Security → Bluetooth, and keep the printer awake."
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        " On Linux: make sure BlueZ is running and the user can access the Bluetooth adapter."
    }
    #[cfg(not(any(windows, unix)))]
    {
        ""
    }
}

/// Extract a 6-byte Bluetooth address (colon or dash separated hex) from a string.
fn extract_mac(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i + 17 <= bytes.len() {
        if !s.is_char_boundary(i + 17) {
            i += 1;
            continue;
        }
        let cand = &s[i..i + 17];
        let is_mac = cand.as_bytes().iter().enumerate().all(|(idx, b)| {
            if idx % 3 == 2 {
                matches!(*b, b':' | b'-')
            } else {
                (*b as char).is_ascii_hexdigit()
            }
        });
        if is_mac {
            let normalized: String = cand
                .chars()
                .filter(|c| c.is_ascii_hexdigit())
                .map(|c| c.to_ascii_uppercase())
                .collect();
            return Some(normalized);
        }
        i += 1;
    }
    None
}

fn selector_matches_device(selector: &str, id: &str, name: Option<&str>) -> bool {
    let sel = selector.trim();
    if sel.is_empty() {
        return false;
    }
    let sel_lower = sel.to_lowercase();
    if id.eq_ignore_ascii_case(sel) || id.to_lowercase().contains(&sel_lower) {
        return true;
    }
    if let Some(n) = name {
        let trimmed = n.trim();
        if trimmed.eq_ignore_ascii_case(sel) || trimmed.to_lowercase().contains(&sel_lower) {
            return true;
        }
    }
    if let Some(sel_mac) = extract_mac(sel) {
        if let Some(id_mac) = extract_mac(id) {
            if sel_mac == id_mac {
                return true;
            }
        }
    }
    let compact: String = sel
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if compact.len() == 12 {
        if let Some(id_mac) = extract_mac(id) {
            if compact == id_mac {
                return true;
            }
        }
        if let Some(name) = name {
            if extract_mac(name).as_deref() == Some(compact.as_str()) {
                return true;
            }
        }
    }
    false
}

fn is_printer_candidate(name: Option<&str>, service_uuids: &[String]) -> bool {
    if service_uuids.iter().any(|u| {
        let l = u.to_lowercase();
        l == printer_protocol::uuid_ae30() || l == printer_protocol::uuid_af30()
    }) {
        return true;
    }
    let Some(name) = name.map(str::trim).filter(|n| !n.is_empty()) else {
        return false;
    };
    if resolve_profile(Some(name), &[]).id != "generic-cat" {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    [
        "print", "thermal", "mini", "pocket", "mxw", "c9", "gt0", "gb0", "sc0", "mx1", "mx0",
        "yt0", "pd0", "phomemo", "paperang",
    ]
    .iter()
    .any(|hint| lower.contains(hint))
}

impl BleTransport {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(1024);
        BleTransport {
            profile: None,
            device: None,
            peripheral: None,
            connected: false,
            write_type: WriteType::WithoutResponse,
            tx,
            notify_task: None,
        }
    }

    async fn adapter() -> TransportResult<(Manager, Adapter)> {
        let manager = Manager::new().await.map_err(|e| {
            format!(
                "Bluetooth is unavailable: {}. Check that Bluetooth is turned on and OpenPrint has Bluetooth permission.{}",
                e,
                platform_hint()
            )
        })?;
        let adapters = manager.adapters().await.map_err(|e| {
            format!("Failed to list Bluetooth adapters (is Bluetooth powered on?): {}", e)
        })?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| {
                format!(
                    "No Bluetooth adapter found. Enable Bluetooth and retry.{}",
                    platform_hint()
                )
            })?;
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

/// Scan until the requested selector is found, or until a supported printer shows up when no
/// selector was given. Waiting across the whole window (instead of taking a single snapshot after
/// 2 s) is what makes connecting reliable on Windows, where discovery is slower than on macOS.
async fn scan_for_target(
    adapter: &Adapter,
    selector: Option<&str>,
    profile: &PrinterProfile,
    auto_resolve: bool,
) -> TransportResult<Option<(Peripheral, DeviceInfo, PrinterProfile)>> {
    let selector = selector.map(str::trim).filter(|s| !s.is_empty());
    if let Err(first) = adapter.start_scan(ScanFilter::default()).await {
        let _ = adapter.stop_scan().await;
        tokio::time::sleep(Duration::from_millis(250)).await;
        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|e| {
                format!(
                    "Failed to start BLE scan: {} ({}). Check that Bluetooth is on and allowed for OpenPrint Studio.{}",
                    e, first, platform_hint()
                )
            })?;
    }
    let deadline = tokio::time::Instant::now() + CONNECT_SCAN_TIMEOUT;
    let mut result: Option<(Peripheral, DeviceInfo, PrinterProfile)> = None;
    loop {
        let peripherals = match adapter.peripherals().await {
            Ok(p) => p,
            Err(e) => {
                let _ = adapter.stop_scan().await;
                return Err(format!("Failed to enumerate BLE peripherals: {}", e));
            }
        };
        if let Some(sel) = selector {
            for p in &peripherals {
                let props = p.properties().await.ok().flatten();
                let info = BleTransport::peripheral_info(p, props.as_ref());
                if selector_matches_device(sel, &info.id, info.name.as_deref()) {
                    let resolved = resolve_profile(info.name.as_deref(), &info.service_uuids);
                    let chosen = if auto_resolve { resolved } else { profile.clone() };
                    result = Some((p.clone(), info, chosen));
                    break;
                }
            }
        } else {
            let mut best: Option<(Peripheral, DeviceInfo, PrinterProfile, i16)> = None;
            for p in &peripherals {
                let props = p.properties().await.ok().flatten();
                let info = BleTransport::peripheral_info(p, props.as_ref());
                if !is_printer_candidate(info.name.as_deref(), &info.service_uuids) {
                    continue;
                }
                let rssi = info.rssi.unwrap_or(i16::MIN);
                let better = best.as_ref().map(|(_, _, _, b)| rssi > *b).unwrap_or(true);
                if better {
                    let resolved = resolve_profile(info.name.as_deref(), &info.service_uuids);
                    let chosen = if auto_resolve { resolved } else { profile.clone() };
                    best = Some((p.clone(), info, chosen, rssi));
                }
            }
            if let Some((p, info, chosen, _)) = best {
                result = Some((p, info, chosen));
            }
        }
        if result.is_some() || tokio::time::Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let _ = adapter.stop_scan().await;
    Ok(result)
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
            .map_err(|e| {
                format!(
                    "Failed to start BLE scan (is Bluetooth powered on?): {}{}",
                    e,
                    platform_hint()
                )
            })?;
        tokio::time::sleep(Duration::from_millis(timeout_ms.clamp(500, 20_000))).await;
        let peripherals = adapter.peripherals().await;
        let _ = adapter.stop_scan().await;
        let peripherals =
            peripherals.map_err(|e| format!("Failed to enumerate BLE peripherals: {}", e))?;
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
        let Some((peripheral, info, chosen_profile)) =
            scan_for_target(&adapter, selector, profile, auto_resolve).await?
        else {
            return Err(match selector.map(str::trim).filter(|s| !s.is_empty()) {
                Some(sel) => format!(
                    "BLE device '{}' not found after {}s. Make sure the printer is powered on and awake, not connected to a phone app, and within range.{}",
                    sel,
                    CONNECT_SCAN_TIMEOUT.as_secs(),
                    platform_hint()
                ),
                None => format!(
                    "No supported BLE printer found after {}s. Power the printer on and keep it nearby.{}",
                    CONNECT_SCAN_TIMEOUT.as_secs(),
                    platform_hint()
                ),
            });
        };

        let mut last_error = String::new();
        for attempt in 1..=CONNECT_ATTEMPTS {
            if let Err(e) = peripheral.connect().await {
                last_error = format!(
                    "Failed to connect to BLE device {:?}: {}{}",
                    info.name,
                    e,
                    platform_hint()
                );
                if attempt < CONNECT_ATTEMPTS {
                    let _ = peripheral.disconnect().await;
                    tokio::time::sleep(Duration::from_millis(400 * attempt as u64)).await;
                    continue;
                }
                return Err(last_error);
            }

            // Windows can expose GATT services/characteristics late (stale cache on the first
            // attempt), so retry discovery before giving up on this connection.
            let mut chars: Option<(Characteristic, Characteristic)> = None;
            for disc_attempt in 1..=DISCOVER_ATTEMPTS {
                match peripheral.discover_services().await {
                    Ok(()) => {
                        let notify_char = Self::find_char(&peripheral, &chosen_profile.notify_uuid);
                        let write_char = Self::find_char(&peripheral, &chosen_profile.write_uuid);
                        let data_ok = match (chosen_profile.protocol, &chosen_profile.data_uuid) {
                            (Protocol::Mxw01, Some(data_uuid)) => {
                                Self::find_char(&peripheral, data_uuid).is_some()
                            }
                            _ => true,
                        };
                        if write_char.is_none() {
                            last_error = format!(
                                "Write characteristic {} not found on device. The device may not speak the '{}' profile ({}). Try another profile or run diagnostics.{}",
                                chosen_profile.write_uuid, chosen_profile.id, chosen_profile.name, platform_hint()
                            );
                        } else if notify_char.is_none() {
                            last_error = format!(
                                "Notify characteristic {} not found on device. Try another profile or run diagnostics.{}",
                                chosen_profile.notify_uuid, platform_hint()
                            );
                        } else if !data_ok {
                            last_error = format!(
                                "Data characteristic {} not found on device for profile '{}' ({}).{}",
                                chosen_profile.data_uuid.as_deref().unwrap_or("?"),
                                chosen_profile.id,
                                chosen_profile.name,
                                platform_hint()
                            );
                        } else {
                            chars = Some((notify_char.unwrap(), write_char.unwrap()));
                            break;
                        }
                    }
                    Err(e) => {
                        last_error = format!(
                            "Failed to discover GATT services: {}{}",
                            e,
                            platform_hint()
                        );
                    }
                }
                if disc_attempt < DISCOVER_ATTEMPTS {
                    tokio::time::sleep(Duration::from_millis(350)).await;
                }
            }

            let Some((notify_char, write_char)) = chars else {
                let _ = peripheral.disconnect().await;
                if attempt < CONNECT_ATTEMPTS {
                    tokio::time::sleep(Duration::from_millis(450)).await;
                    continue;
                }
                return Err(last_error);
            };

            // Pick a write mode the characteristic actually supports. Always sending
            // WriteWithoutResponse fails on Windows for characteristics that only declare Write.
            let write_type = if write_char
                .properties
                .contains(CharPropFlags::WRITE_WITHOUT_RESPONSE)
            {
                WriteType::WithoutResponse
            } else if write_char.properties.contains(CharPropFlags::WRITE) {
                WriteType::WithResponse
            } else {
                let _ = peripheral.disconnect().await;
                return Err(format!(
                    "Characteristic {} is not writable (properties: {:?}).{}",
                    write_char.uuid,
                    write_char.properties,
                    platform_hint()
                ));
            };

            // Open the notification stream before enabling notifications so early status frames
            // are not dropped.
            let mut stream = match peripheral.notifications().await {
                Ok(stream) => stream,
                Err(e) => {
                    let _ = peripheral.disconnect().await;
                    return Err(format!(
                        "Failed to open notification stream: {}{}",
                        e,
                        platform_hint()
                    ));
                }
            };
            let mut sub_error = String::new();
            let mut subscribed = false;
            for sub_attempt in 1..=SUBSCRIBE_ATTEMPTS {
                match peripheral.subscribe(&notify_char).await {
                    Ok(()) => {
                        subscribed = true;
                        break;
                    }
                    Err(e) => {
                        sub_error = format!(
                            "Failed to subscribe to notifications: {}{}",
                            e,
                            platform_hint()
                        );
                        if sub_attempt < SUBSCRIBE_ATTEMPTS {
                            tokio::time::sleep(Duration::from_millis(250)).await;
                        }
                    }
                }
            }
            if !subscribed {
                let _ = peripheral.disconnect().await;
                return Err(sub_error);
            }

            let tx = self.tx.clone();
            let task = tokio::spawn(async move {
                use futures::StreamExt;
                while let Some(n) = stream.next().await {
                    let channel = Channel::Control;
                    let _ = tx.send(Notification { channel, data: n.value });
                }
            });
            self.write_type = write_type;
            self.profile = Some(chosen_profile);
            self.device = Some(info.clone());
            self.peripheral = Some(peripheral);
            self.connected = true;
            self.notify_task = Some(task);
            return Ok(info);
        }
        Err(last_error)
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
                .write(&characteristic, chunk, self.write_type)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selector_matches_name_id_and_mac() {
        let id = "PeripheralId(3b14134b-4bab-43d7-9b6a-5bf98664fddd)";
        assert!(selector_matches_device("SC03h-0FCE", id, Some("SC03h-0FCE")));
        assert!(selector_matches_device("sc03h", id, Some("SC03h-0FCE")));
        assert!(!selector_matches_device("GT01", id, Some("SC03h-0FCE")));

        let win_id = "Address(CE:0F:9E:C8:D3:E0)";
        assert!(selector_matches_device("CE:0F:9E:C8:D3:E0", win_id, None));
        assert!(selector_matches_device("ce:0f:9e:c8:d3:e0", win_id, None));
        assert!(selector_matches_device("CE0F9EC8D3E0", win_id, None));
        assert!(!selector_matches_device("CE:0F:9E:C8:D3:E1", win_id, None));
        assert_eq!(extract_mac(win_id).as_deref(), Some("CE0F9EC8D3E0"));
    }

    #[test]
    fn identifies_printer_candidates() {
        let af30 = vec![printer_protocol::uuid_af30()];
        assert!(is_printer_candidate(Some("SC03h-0FCE"), &[]));
        assert!(is_printer_candidate(Some("GT01"), &[]));
        assert!(is_printer_candidate(Some("MXW01-ABCD"), &[]));
        assert!(is_printer_candidate(None, &af30));
        assert!(is_printer_candidate(Some("Unnamed"), &af30));
        assert!(!is_printer_candidate(Some("Dylan's AirPods Pro"), &[]));
        assert!(!is_printer_candidate(
            Some("Bedroom display"),
            &[printer_protocol::short_uuid("fea0")]
        ));
        assert!(!is_printer_candidate(None, &[]));
    }
}
