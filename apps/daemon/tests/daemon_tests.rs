use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use base64::Engine;
use openprint_daemon::{app, AppState};
use printer_core::Config;
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

fn test_state(token: &str) -> Arc<AppState> {
    let mut config = Config::default();
    config.emulator = true;
    config.daemon.token = token.to_string();
    config.limits.rate_limit_per_min = 100_000;
    Arc::new(AppState::new(config, None, None, None, Some(token.to_string())))
}

async fn call(
    app: &Router,
    method: Method,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, axum::http::HeaderMap, String) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {}", t));
    }
    let request = match body {
        Some(b) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::to_vec(&b).unwrap()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, headers, String::from_utf8_lossy(&bytes).to_string())
}

fn json_body(s: &str) -> Value {
    serde_json::from_str(s).unwrap_or_else(|e| panic!("invalid JSON: {} body={}", e, s))
}

#[tokio::test]
async fn health_is_unauthenticated() {
    let state = test_state("secret-token");
    let app = app(state);
    let (status, _, body) = call(&app, Method::GET, "/health", None, None).await;
    assert_eq!(status, StatusCode::OK);
    let v = json_body(&body);
    assert_eq!(v["status"], "ok");
}

#[tokio::test]
async fn protected_route_requires_auth() {
    let state = test_state("secret-token");
    let app = app(state);
    let (status, _, body) = call(&app, Method::GET, "/v1/printer/status", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json_body(&body)["error"], "unauthorized");

    let (status, _, _) = call(&app, Method::GET, "/v1/printer/status", Some("wrong"), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _, body) = call(&app, Method::GET, "/v1/printer/status", Some("secret-token"), None).await;
    assert_eq!(status, StatusCode::OK);
    let v = json_body(&body);
    assert_eq!(v["connected"], true);
    assert_eq!(v["simulated"], true);

    // X-OpenPrint-Token header is also accepted.
    let request = Request::builder()
        .method(Method::GET)
        .uri("/v1/printer/info")
        .header("x-openprint-token", "secret-token")
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn emulator_print_text_job_completes() {
    let state = test_state("t");
    let app = app(state);
    let (status, _, body) = call(
        &app,
        Method::POST,
        "/v1/print/text",
        Some("t"),
        Some(json!({"text": "Hello daemon"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let v = json_body(&body);
    let job_id = v["job"]["id"].as_str().unwrap().to_string();
    let mut final_job = Value::Null;
    for _ in 0..1000 {
        let (status, _, body) = call(&app, Method::GET, &format!("/v1/jobs/{}", job_id), Some("t"), None).await;
        assert_eq!(status, StatusCode::OK);
        let v = json_body(&body);
        if v["job"]["status"] == "completed" || v["job"]["status"] == "failed" {
            final_job = v["job"].clone();
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(final_job["status"], "completed", "job did not complete: {}", final_job);
    assert_eq!(final_job["result"]["physical_confirmation"], true);
    assert_eq!(final_job["result"]["simulated"], true);
    assert_eq!(final_job["progress"], 1.0);
    assert!(final_job["bytes_transmitted"].as_u64().unwrap() > 0);
}

#[tokio::test]
async fn estimate_render_and_preview() {
    let state = test_state("t");
    let app = app(state);
    let (status, _, body) = call(
        &app,
        Method::POST,
        "/v1/estimate",
        Some("t"),
        Some(json!({"text": "Estimate me"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let v = json_body(&body);
    assert_eq!(v["width_px"], 384);
    assert!(v["paper_length_mm"].as_f64().unwrap() > 0.0);
    assert!(v["bytes"].as_u64().unwrap() > 0);
    assert!(v["rows"].as_u64().unwrap() > 0);

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/v1/render",
        Some("t"),
        Some(json!({"text": "Render me to PNG"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let v = json_body(&body);
    let png_b64 = v["png_base64"].as_str().unwrap();
    let png = base64::engine::general_purpose::STANDARD.decode(png_b64).unwrap();
    assert_eq!(&png[..8], &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert!(v["job_id"].as_str().is_some());
    assert!(v["metadata"]["raster_width"].as_u64().is_some());

    let (status, headers, body_bytes) = {
        let request = Request::builder()
            .method(Method::POST)
            .uri("/v1/preview")
            .header(header::AUTHORIZATION, "Bearer t")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::to_vec(&json!({"text": "Preview"})).unwrap()))
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, headers, bytes.to_vec())
    };
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get(header::CONTENT_TYPE).unwrap(), "image/png");
    assert_eq!(&body_bytes[..8], &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let _ = body_bytes;
}

#[tokio::test]
async fn ssrf_urls_are_rejected() {
    let state = test_state("t");
    let app = app(state);
    for url in [
        "http://127.0.0.1:8732/health",
        "http://localhost/admin",
        "http://169.254.169.254/latest/meta-data/",
        "file:///etc/passwd",
        "http://10.0.0.1/",
        "http://[::1]/",
        "ftp://example.com/file",
    ] {
        let (status, _, body) = call(
            &app,
            Method::POST,
            "/v1/print/url",
            Some("t"),
            Some(json!({"url": url})),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "URL {} returned {} {}", url, status, body);
        let v = json_body(&body);
        assert_eq!(v["error"], "ssrf_blocked", "URL {} body {}", url, body);
    }
    let (_, _, body) = call(&app, Method::GET, "/v1/jobs", Some("t"), None).await;
    let v = json_body(&body);
    assert_eq!(v["jobs"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn jobs_list_cancel_pending_and_cancel_all() {
    let state = test_state("t");
    let app = app(state);
    // Pause the queue so the job stays pending.
    let (status, _, _) = call(&app, Method::POST, "/v1/queue/pause", Some("t"), None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, body) = call(
        &app,
        Method::POST,
        "/v1/print/text",
        Some("t"),
        Some(json!({"text": "Pending job"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let job_id = json_body(&body)["job"]["id"].as_str().unwrap().to_string();
    let (_, _, body) = call(&app, Method::GET, "/v1/jobs", Some("t"), None).await;
    let jobs = json_body(&body);
    assert_eq!(jobs["jobs"].as_array().unwrap().len(), 1);
    assert_eq!(jobs["jobs"][0]["status"], "pending");

    let (status, _, body) = call(&app, Method::DELETE, &format!("/v1/jobs/{}", job_id), Some("t"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["job"]["status"], "cancelled");

    // Submit another and cancel-all.
    let (_, _, body) = call(
        &app,
        Method::POST,
        "/v1/print/text",
        Some("t"),
        Some(json!({"text": "Another pending job"})),
    )
    .await;
    let _ = json_body(&body);
    let (status, _, body) = call(&app, Method::POST, "/v1/jobs/cancel-all", Some("t"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["cancelled"], 1);
    call(&app, Method::POST, "/v1/queue/resume", Some("t"), None).await;
}

#[tokio::test]
async fn openapi_document_lists_routes() {
    let state = test_state("t");
    let app = app(state);
    let (status, _, body) = call(&app, Method::GET, "/openapi.json", None, None).await;
    assert_eq!(status, StatusCode::OK);
    let spec = json_body(&body);
    assert_eq!(spec["openapi"], "3.0.3");
    let paths = spec["paths"].as_object().unwrap();
    for key in [
        "/health",
        "/v1/devices",
        "/v1/printer/status",
        "/v1/print/text",
        "/v1/print/pdf",
        "/v1/print/url",
        "/v1/render",
        "/v1/estimate",
        "/v1/jobs",
        "/v1/jobs/{id}",
        "/v1/events",
        "/v1/ws",
        "/v1/automations",
        "/v1/webhooks/{id}",
    ] {
        assert!(paths.contains_key(key), "OpenAPI missing path {}", key);
    }
    assert!(spec["components"]["securitySchemes"]["bearerAuth"].is_object());
}

#[tokio::test]
async fn cors_allows_localhost_and_blocks_evil_origin() {
    let state = test_state("t");
    let app = app(state);
    let evil = Request::builder()
        .method(Method::GET)
        .uri("/health")
        .header(header::ORIGIN, "http://evil.example")
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(evil).await.unwrap();
    assert!(response.headers().get("access-control-allow-origin").is_none());

    let local = Request::builder()
        .method(Method::GET)
        .uri("/health")
        .header(header::ORIGIN, "http://localhost:3000")
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(local).await.unwrap();
    assert_eq!(
        response.headers().get("access-control-allow-origin").map(|v| v.to_str().unwrap()),
        Some("http://localhost:3000")
    );
}

#[tokio::test]
async fn multipart_and_json_uploads() {
    let state = test_state("t");
    let app = app(state);
    // JSON base64 SVG upload via /v1/print/svg (plain JSON) and /v1/print/file.
    let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="black"/></svg>"#;
    let (status, _, body) = call(
        &app,
        Method::POST,
        "/v1/print/svg",
        Some("t"),
        Some(json!({"svg": svg})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{}", body);

    let b64 = base64::engine::general_purpose::STANDARD.encode(svg.as_bytes());
    let (status, _, body) = call(
        &app,
        Method::POST,
        "/v1/print/file",
        Some("t"),
        Some(json!({"filename": "image.svg", "data_base64": b64})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{}", body);
    let job_id = json_body(&body)["job"]["id"].as_str().unwrap().to_string();
    // wait for completion
    let mut done = false;
    let mut last = Value::Null;
    for _ in 0..1000 {
        let (_, _, b) = call(&app, Method::GET, &format!("/v1/jobs/{}", job_id), Some("t"), None).await;
        last = json_body(&b);
        if last["job"]["status"] == "completed" {
            done = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(done, "last job: {}", last);
}

#[tokio::test]
async fn automation_endpoints() {
    let mut config = Config::default();
    config.emulator = true;
    config.daemon.token = "t".into();
    config.limits.rate_limit_per_min = 100_000;
    config.automation.enabled = true;
    config.automation.rules = vec![json!({
        "id": "manual-1",
        "enabled": true,
        "trigger": {"type": "manual"},
        "action": {"type": "print_text", "params": {"text": "Automation print"}}
    })];
    let state = Arc::new(AppState::new(config, None, None, None, Some("t".into())));
    let app = app(state);
    let (status, _, body) = call(&app, Method::GET, "/v1/automations", Some("t"), None).await;
    assert_eq!(status, StatusCode::OK);
    let v = json_body(&body);
    assert_eq!(v["enabled"], true);
    assert_eq!(v["rules"].as_array().unwrap().len(), 1);

    let (status, _, body) = call(&app, Method::POST, "/v1/automations/manual-1/trigger", Some("t"), None).await;
    assert_eq!(status, StatusCode::OK, "{}", body);
    let rec = json_body(&body);
    assert_eq!(rec["success"], true);
    assert!(rec["job_id"].as_str().is_some());

    let (status, _, body) = call(&app, Method::GET, "/v1/automations/history", Some("t"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["history"].as_array().unwrap().len(), 1);
}
