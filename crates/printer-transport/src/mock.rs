//! Scriptable in-memory transport for tests.

use crate::{DeviceInfo, Notification, Transport, TransportResult};
use parking_lot::Mutex;
use printer_protocol::{uuid_ae30, Channel, PrinterProfile};
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedWrite {
    pub channel: Channel,
    pub data: Vec<u8>,
}

#[derive(Debug, Default)]
struct MockState {
    connected: bool,
    profile: Option<PrinterProfile>,
    device: Option<DeviceInfo>,
    writes: Vec<RecordedWrite>,
    pending: VecDeque<Notification>,
}

pub struct MockTransport {
    state: Arc<Mutex<MockState>>,
    tx: broadcast::Sender<Notification>,
}

impl Default for MockTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl MockTransport {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(256);
        MockTransport { state: Arc::new(Mutex::new(MockState::default())), tx }
    }

    pub fn writes(&self) -> Vec<RecordedWrite> {
        self.state.lock().writes.clone()
    }

    pub fn clear_writes(&self) {
        self.state.lock().writes.clear();
    }

    pub fn push_notification(&self, channel: Channel, data: Vec<u8>) {
        let notification = Notification { channel, data };
        self.state.lock().pending.push_back(notification.clone());
        let _ = self.tx.send(notification);
    }

    pub fn pending_len(&self) -> usize {
        self.state.lock().pending.len()
    }

    pub fn set_connected(&self, connected: bool) {
        self.state.lock().connected = connected;
    }
}

#[async_trait::async_trait]
impl Transport for MockTransport {
    fn kind(&self) -> &'static str {
        "mock"
    }

    fn is_connected(&self) -> bool {
        self.state.lock().connected
    }

    async fn scan(&self, _timeout_ms: u64) -> TransportResult<Vec<DeviceInfo>> {
        Ok(vec![DeviceInfo {
            id: "mock".into(),
            name: Some("Mock Transport".into()),
            rssi: Some(-50),
            service_uuids: vec![uuid_ae30()],
            simulated: true,
        }])
    }

    async fn connect(
        &mut self,
        selector: Option<&str>,
        profile: &PrinterProfile,
        _auto_resolve: bool,
    ) -> TransportResult<DeviceInfo> {
        let info = DeviceInfo {
            id: selector.unwrap_or("mock").to_string(),
            name: Some("Mock Transport".into()),
            rssi: Some(-50),
            service_uuids: profile.service_uuids.clone(),
            simulated: true,
        };
        let mut st = self.state.lock();
        st.connected = true;
        st.profile = Some(profile.clone());
        st.device = Some(info.clone());
        Ok(info)
    }

    async fn disconnect(&mut self) -> TransportResult<()> {
        self.state.lock().connected = false;
        Ok(())
    }

    async fn write(&mut self, channel: Channel, data: &[u8]) -> TransportResult<()> {
        let mut st = self.state.lock();
        if !st.connected {
            return Err("Mock transport is not connected".into());
        }
        st.writes.push(RecordedWrite { channel, data: data.to_vec() });
        Ok(())
    }

    async fn read_notification(&mut self, timeout_ms: u64) -> TransportResult<Option<Notification>> {
        {
            let mut st = self.state.lock();
            if let Some(n) = st.pending.pop_front() {
                return Ok(Some(n));
            }
        }
        let mut rx = self.subscribe();
        match tokio::time::timeout(Duration::from_millis(timeout_ms), rx.recv()).await {
            Ok(Ok(n)) => Ok(Some(n)),
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => Ok(None),
            Ok(Err(broadcast::error::RecvError::Closed)) => Err("Mock notification channel closed".into()),
            Err(_) => Ok(None),
        }
    }

    fn subscribe(&self) -> broadcast::Receiver<Notification> {
        self.tx.subscribe()
    }

    fn supports_notifications(&self) -> bool {
        true
    }

    fn device_info(&self) -> Option<DeviceInfo> {
        self.state.lock().device.clone()
    }
}
