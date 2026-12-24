//! OpenPrint Studio desktop shell.
//!
//! Starts the local OpenPrint daemon inside the app process, then opens the bundled web UI with
//! the daemon URL and bearer token injected as `window.__OPENPRINT_DAEMON__`. The daemon owns the
//! native Bluetooth LE transport, so the desktop app needs no browser Bluetooth chooser.

use openprint_daemon::DaemonOptions;
use printer_core::{config_path, Config};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::time::Duration;

fn credentials_work(port: u16, token: &str) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let request = format!(
        "GET /v1/printer/status HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = [0u8; 64];
    match stream.read(&mut response) {
        Ok(n) => {
            let head = String::from_utf8_lossy(&response[..n]);
            head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
        }
        Err(_) => false,
    }
}

/// Choose the configured daemon port when free, reuse a compatible OpenPrint daemon already
/// listening on it (for example `openprint serve`), or fall back to a free loopback port.
fn resolve_daemon_endpoint(preferred_port: u16, token: &str) -> (u16, bool) {
    if TcpListener::bind(("127.0.0.1", preferred_port)).is_ok() {
        return (preferred_port, false);
    }
    if credentials_work(preferred_port, token) {
        return (preferred_port, true);
    }
    match TcpListener::bind(("127.0.0.1", 0)).and_then(|listener| listener.local_addr()) {
        Ok(addr) => (addr.port(), false),
        Err(_) => (preferred_port, false),
    }
}

fn wait_for_daemon(port: u16) {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    for _ in 0..100 {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let path = config_path();
            let config = Config::load(Some(&path));
            let token = config.effective_token();
            let (port, reused) = resolve_daemon_endpoint(config.daemon.port, &token);
            let url = format!("http://127.0.0.1:{port}");

            if !reused {
                let daemon_config_path = path.clone();
                let daemon_token = token.clone();
                tauri::async_runtime::spawn(async move {
                    let options = DaemonOptions {
                        host: Some("127.0.0.1".into()),
                        port: Some(port),
                        config_path: Some(daemon_config_path),
                        emulator: false,
                        token: Some(daemon_token),
                        remote: false,
                        verbose: false,
                    };
                    if let Err(error) = openprint_daemon::run(options).await {
                        eprintln!("OpenPrint daemon failed to start: {error}");
                    }
                });
                wait_for_daemon(port);
            }

            let injected = serde_json::json!({ "url": url, "token": token });
            let script = format!("window.__OPENPRINT_DAEMON__ = {injected};");
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
                .title("OpenPrint Studio")
                .inner_size(1280.0, 860.0)
                .min_inner_size(900.0, 600.0)
                .initialization_script(&script)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running OpenPrint Studio");
}
