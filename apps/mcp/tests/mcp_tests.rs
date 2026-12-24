use base64::Engine;
use openprint_mcp::{tool_definitions, McpOptions, McpServer};
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

fn make_server(allow_print: bool) -> McpServer {
    let dir = std::env::temp_dir().join(format!("openprint-mcp-test-{}", uuid::Uuid::new_v4()));
    let config_path = dir.join("config.json");
    McpServer::new(&McpOptions {
        config_path: Some(config_path),
        emulator: true,
        allow_print,
        daemon_url: None,
        token: None,
        http_port: None,
        verbose: false,
    })
    .expect("server")
}

fn parse_content_text(result: &Value) -> Value {
    let text = result["content"][0]["text"].as_str().expect("text content");
    serde_json::from_str(text).unwrap_or_else(|e| panic!("content is not JSON: {} ({})", text, e))
}

async fn call(server: &McpServer, name: &str, arguments: Value) -> Value {
    let response = server
        .handle_value(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments}
        }))
        .await
        .expect("response");
    response["result"].clone()
}

#[tokio::test]
async fn initialize_response() {
    let server = make_server(false);
    let response = server
        .handle_value(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}
        }))
        .await
        .expect("response");
    assert_eq!(response["jsonrpc"], "2.0");
    assert_eq!(response["id"], 1);
    assert_eq!(response["result"]["protocolVersion"], "2024-11-05");
    assert_eq!(response["result"]["serverInfo"]["name"], "openprint");
    assert!(response["result"]["capabilities"]["tools"].is_object());

    // notifications/initialized must not produce a response
    let none = server
        .handle_value(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
        .await;
    assert!(none.is_none());

    let pong = server
        .handle_value(json!({"jsonrpc": "2.0", "id": "p", "method": "ping"}))
        .await
        .expect("ping response");
    assert_eq!(pong["result"], json!({}));
}

#[tokio::test]
async fn tools_list_contains_all_twenty_tools() {
    let server = make_server(false);
    let response = server
        .handle_value(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}))
        .await
        .expect("response");
    let tools = response["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    let expected = [
        "discover_printers",
        "connect_printer",
        "printer_status",
        "printer_info",
        "print_text",
        "print_image",
        "print_pdf",
        "print_file",
        "print_markdown",
        "print_html",
        "print_svg",
        "print_url",
        "print_qr",
        "print_barcode",
        "print_random",
        "print_composition",
        "render_preview",
        "estimate_paper",
        "list_print_jobs",
        "cancel_print_job",
    ];
    assert_eq!(names.len(), 20);
    for tool in expected {
        assert!(names.contains(&tool), "missing tool {}", tool);
    }
    assert_eq!(tool_definitions().len(), 20);
    for tool in tools {
        assert!(tool["description"].is_string());
        assert_eq!(tool["inputSchema"]["type"], "object");
    }
}

#[tokio::test]
async fn render_preview_returns_png_base64() {
    let server = make_server(false);
    let result = call(&server, "render_preview", json!({"text": "Hello MCP preview"})).await;
    assert_ne!(result["isError"], true, "result: {}", result);
    let payload = parse_content_text(&result);
    let png_b64 = payload["png_base64"].as_str().expect("png_base64");
    let png = base64::engine::general_purpose::STANDARD.decode(png_b64).unwrap();
    assert_eq!(&png[..8], &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert_eq!(payload["width_px"], 384);
    assert!(payload["height_px"].as_u64().unwrap() > 0);
}

#[tokio::test]
async fn estimate_paper_returns_estimate() {
    let server = make_server(false);
    let result = call(&server, "estimate_paper", json!({"text": "Estimate this text"})).await;
    assert_ne!(result["isError"], true, "result: {}", result);
    let payload = parse_content_text(&result);
    assert_eq!(payload["width_px"], 384);
    assert!(payload["rows"].as_u64().unwrap() >= 90);
    assert!(payload["paper_length_mm"].as_f64().unwrap() > 0.0);
    assert!(payload["bytes"].as_u64().unwrap() > 0);
    assert!(payload["estimated_seconds"].as_f64().unwrap() > 0.0);
    assert!(payload["black_percent"].as_f64().is_some());
}

#[tokio::test]
async fn print_tools_are_gated_without_allow_print() {
    let server = make_server(false);
    let result = call(&server, "print_text", json!({"text": "Should not print"})).await;
    assert_eq!(result["isError"], true);
    let text = result["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("--allow-print"), "message: {}", text);
    assert!(text.contains("OPENPRINT_MCP_ALLOW_PRINT"), "message: {}", text);

    // Non-printing tools remain available.
    let status = call(&server, "printer_status", json!({})).await;
    assert_ne!(status["isError"], true, "status: {}", status);
    let jobs = call(&server, "list_print_jobs", json!({})).await;
    assert_ne!(jobs["isError"], true, "jobs: {}", jobs);
    let jobs_payload = parse_content_text(&jobs);
    assert_eq!(jobs_payload["jobs"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn print_text_with_allow_print_and_emulator_creates_job() {
    let server = make_server(true);
    let result = call(&server, "print_text", json!({"text": "Hello from MCP"})).await;
    assert_ne!(result["isError"], true, "result: {}", result);
    let payload = parse_content_text(&result);
    let job_id = payload["job"]["id"].as_str().expect("job id").to_string();
    assert_eq!(payload["job"]["printer_id"], "c9-mxw01");

    // Poll list_print_jobs until the emulator finishes the job.
    let mut finished = false;
    for _ in 0..400 {
        let jobs = call(&server, "list_print_jobs", json!({})).await;
        let payload = parse_content_text(&jobs);
        if let Some(job) = payload["jobs"].as_array().unwrap().iter().find(|j| j["id"] == job_id) {
            if job["status"] == "completed" || job["status"] == "transmitted" {
                assert_eq!(job["result"]["simulated"], true);
                assert_eq!(job["result"]["physical_confirmation"], true);
                finished = true;
                break;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(finished, "job did not finish");
}

#[tokio::test]
async fn cancel_print_job_unknown_returns_error() {
    let server = make_server(false);
    let result = call(
        &server,
        "cancel_print_job",
        json!({"job_id": "00000000-0000-0000-0000-000000000000"}),
    )
    .await;
    assert_eq!(result["isError"], true);
}

#[test]
fn stdio_transport_handles_initialize_and_tools_list() {
    let exe = env!("CARGO_BIN_EXE_openprint-mcp");
    let config_path = std::env::temp_dir().join(format!("openprint-mcp-stdio-{}.json", uuid::Uuid::new_v4()));
    let mut child = Command::new(exe)
        .arg("--emulator")
        .arg("--config")
        .arg(&config_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn openprint-mcp");
    {
        let stdin = child.stdin.as_mut().unwrap();
        writeln!(
            stdin,
            "{}",
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05"}})
        )
        .unwrap();
        writeln!(stdin, "{}", json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).unwrap();
        writeln!(stdin, "{}", json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})).unwrap();
    }
    drop(child.stdin.take());
    let output = child.wait_with_output().expect("wait");
    assert!(output.status.success(), "stderr: {}", String::from_utf8_lossy(&output.stderr));
    let stdout = String::from_utf8_lossy(&output.stdout);
    let lines: Vec<Value> = stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("json line"))
        .collect();
    assert_eq!(lines.len(), 2, "stdout: {}", stdout);
    assert_eq!(lines[0]["id"], 1);
    assert_eq!(lines[0]["result"]["serverInfo"]["name"], "openprint");
    assert_eq!(lines[1]["id"], 2);
    assert_eq!(lines[1]["result"]["tools"].as_array().unwrap().len(), 20);
}
