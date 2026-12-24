use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;

fn exe() -> &'static str {
    env!("CARGO_BIN_EXE_openprint")
}

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(name)
}

fn temp_config() -> PathBuf {
    std::env::temp_dir().join(format!("openprint-cli-test-{}.json", uuid::Uuid::new_v4()))
}

fn run(args: &[&str]) -> (i32, String, String) {
    let output = Command::new(exe()).args(args).output().expect("run openprint");
    (
        output.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&output.stdout).to_string(),
        String::from_utf8_lossy(&output.stderr).to_string(),
    )
}

fn parse_json(stdout: &str) -> Value {
    serde_json::from_str(stdout).unwrap_or_else(|e| panic!("expected JSON: {} — stdout={}", e, stdout))
}

#[test]
fn render_fixture_to_png() {
    let config = temp_config();
    let out = std::env::temp_dir().join(format!("openprint-cli-render-{}.png", uuid::Uuid::new_v4()));
    let fixture_str = fixture("hello.txt").to_string_lossy().to_string();
    let out_str = out.to_string_lossy().to_string();
    let config_str = config.to_string_lossy().to_string();
    let (code, stdout, stderr) = run(&[
        "--config", &config_str, "render", &fixture_str, "--output", &out_str, "--json",
    ]);
    assert_eq!(code, 0, "stderr: {}\nstdout: {}", stderr, stdout);
    let v = parse_json(&stdout);
    assert_eq!(v["width_px"], 384);
    assert!(v["height_px"].as_u64().unwrap() > 0);
    let png = std::fs::read(&out).expect("png exists");
    assert_eq!(&png[..8], &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let _ = std::fs::remove_file(out);
}

#[test]
fn estimate_json() {
    let config = temp_config();
    let fixture_str = fixture("hello.txt").to_string_lossy().to_string();
    let config_str = config.to_string_lossy().to_string();
    let (code, stdout, stderr) = run(&[
        "--config", &config_str, "--emulator", "--json", "estimate", &fixture_str,
    ]);
    assert_eq!(code, 0, "stderr: {}", stderr);
    let v = parse_json(&stdout);
    assert_eq!(v["width_px"], 384);
    assert!(v["rows"].as_u64().unwrap() > 0);
    assert!(v["paper_length_mm"].as_f64().unwrap() > 0.0);
    assert!(v["bytes"].as_u64().unwrap() > 0);
    assert!(v["estimated_seconds"].as_f64().unwrap() > 0.0);
    assert!(v["black_percent"].as_f64().is_some());
}

#[test]
fn print_fixture_with_emulator() {
    let config = temp_config();
    let fixture_str = fixture("hello.txt").to_string_lossy().to_string();
    let config_str = config.to_string_lossy().to_string();
    let (code, stdout, stderr) = run(&[
        "--config", &config_str, "--emulator", "--json", "print", &fixture_str,
    ]);
    assert_eq!(code, 0, "stderr: {}\nstdout: {}", stderr, stdout);
    let v = parse_json(&stdout);
    assert!(v["id"].as_str().is_some());
    assert_eq!(v["status"], "completed");
    assert_eq!(v["result"]["simulated"], true);
    assert_eq!(v["result"]["physical_confirmation"], true);
    assert!(v["metadata"]["paper_length_mm"].as_f64().unwrap() > 0.0);
}

#[test]
fn random_maze_seed_is_deterministic() {
    let config = temp_config();
    let config_str = config.to_string_lossy().to_string();
    let args = [
        "--config", &config_str, "random", "--type", "maze", "--seed", "42", "--emulator", "--json",
    ];
    let (code, stdout, stderr) = run(&args);
    assert_eq!(code, 0, "stderr: {}\nstdout: {}", stderr, stdout);
    let v1 = parse_json(&stdout);
    assert_eq!(v1["kind"], "maze");
    assert_eq!(v1["seed"], 42);
    assert_eq!(v1["status"], "completed");
    assert_eq!(v1["result"]["simulated"], true);

    let (code, stdout, stderr) = run(&args);
    assert_eq!(code, 0, "stderr: {}", stderr);
    let v2 = parse_json(&stdout);
    assert_eq!(v1["total_bytes"], v2["total_bytes"]);
    assert_eq!(v1["metadata"], v2["metadata"]);
}

#[test]
fn qr_and_barcode_emulator_prints() {
    let config = temp_config();
    let config_str = config.to_string_lossy().to_string();
    let (code, stdout, stderr) = run(&[
        "--config", &config_str, "qr", "https://example.com", "--emulator", "--json",
    ]);
    assert_eq!(code, 0, "stderr: {}\nstdout: {}", stderr, stdout);
    let v = parse_json(&stdout);
    assert_eq!(v["content_type"], "qr");
    assert_eq!(v["status"], "completed");

    let (code, stdout, stderr) = run(&[
        "--config", &config_str, "barcode", "OPENPRINT", "--emulator", "--json",
    ]);
    assert_eq!(code, 0, "stderr: {}\nstdout: {}", stderr, stdout);
    let v = parse_json(&stdout);
    assert_eq!(v["content_type"], "barcode");
    assert_eq!(v["status"], "completed");
}

#[test]
fn preview_writes_default_named_png() {
    let config = temp_config();
    let config_str = config.to_string_lossy().to_string();
    let fixture_str = fixture("sample.md").to_string_lossy().to_string();
    let out = std::env::temp_dir().join(format!("openprint-preview-{}.png", uuid::Uuid::new_v4()));
    let out_str = out.to_string_lossy().to_string();
    let (code, stdout, stderr) = run(&[
        "--config", &config_str, "preview", &fixture_str, "--output", &out_str, "--json",
    ]);
    assert_eq!(code, 0, "stderr: {}\nstdout: {}", stderr, stdout);
    let v = parse_json(&stdout);
    assert_eq!(v["output"], out_str);
    let png = std::fs::read(&out).expect("preview png");
    assert_eq!(&png[..8], &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let _ = std::fs::remove_file(out);
}

#[test]
fn missing_file_exits_with_code_4() {
    let config = temp_config();
    let config_str = config.to_string_lossy().to_string();
    let out = std::env::temp_dir().join("openprint-should-not-exist.png");
    let (code, _stdout, stderr) = run(&[
        "--config", &config_str, "render", "fixtures/definitely-missing-file.txt", "--output", &out.to_string_lossy(),
    ]);
    assert_eq!(code, 4, "stderr: {}", stderr);
    assert!(!out.exists());
}

#[test]
fn help_works() {
    let (code, stdout, _stderr) = run(&["--help"]);
    assert_eq!(code, 0);
    assert!(stdout.contains("Usage:"));
    assert!(stdout.contains("estimate"));
    assert!(stdout.contains("random"));
    assert!(stdout.contains("serve"));
}

#[test]
fn not_connected_without_emulator_exits_3() {
    let config = temp_config();
    let config_str = config.to_string_lossy().to_string();
    let fixture_str = fixture("hello.txt").to_string_lossy().to_string();
    let (code, _stdout, stderr) = run(&[
        "--config", &config_str, "--json", "print", &fixture_str,
    ]);
    assert_eq!(code, 3, "stderr: {}", stderr);
    assert!(stderr.contains("not connected") || stderr.contains("No printer connected"), "stderr: {}", stderr);
}
