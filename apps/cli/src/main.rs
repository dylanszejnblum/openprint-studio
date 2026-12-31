use clap::{CommandFactory, Parser, Subcommand};
use printer_core::generators::{random_kind, GenParams};
use printer_core::{
    config_path, detect_content_type, strip_html, Config, ContentType, DitherAlgorithm, JobStatus,
    PageSelection, PdfMode, PdfOptions, PrinterService, RenderError, RenderInput, RenderOptions,
    ServiceError, SubmitOptions,
};
use printer_protocol::get_profile;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

#[derive(Parser, Debug)]
#[command(name = "openprint", version, about = "OpenPrint — local-first thermal printing CLI")]
struct Cli {
    /// Print machine-readable JSON to stdout (logs go to stderr).
    #[arg(long, global = true)]
    json: bool,
    /// Config file path (default: $OPENPRINT_CONFIG or ~/.config/openprint/config.json).
    #[arg(long, global = true)]
    config: Option<PathBuf>,
    /// Printer profile id (e.g. c9-mxw01, gt01, generic-cat).
    #[arg(long, global = true)]
    profile: Option<String>,
    /// Use the simulated virtual printer emulator.
    #[arg(long, global = true)]
    emulator: bool,
    /// Verbose logging to stderr.
    #[arg(long, short = 'v', global = true)]
    verbose: bool,
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug, Clone)]
enum Commands {
    /// Scan for nearby BLE printers (and the simulated emulator).
    Scan {
        #[arg(long, default_value_t = 2000)]
        timeout_ms: u64,
    },
    /// Connect to a printer by device selector and remember it.
    Connect {
        #[arg(long)]
        device: Option<String>,
    },
    /// Disconnect from the current printer.
    Disconnect,
    /// Show printer profile and capability information.
    Info,
    /// Show connection, status and recent job summary.
    Status,
    /// Show GATT/profile diagnostics and the recent packet log.
    Diagnostics,
    /// Print a built-in test/alignment page.
    Test,
    /// Feed blank paper (1 line = 24 dot rows = ~3 mm).
    Feed {
        #[arg(long, default_value_t = 5)]
        lines: u32,
    },
    /// Print a file, URL, or literal text.
    Print {
        input: Option<String>,
        #[arg(long)]
        stdin: bool,
        #[arg(long)]
        clipboard: bool,
        #[arg(long)]
        format: Option<String>,
        #[arg(long)]
        pages: Option<String>,
        #[arg(long)]
        mode: Option<String>,
        #[arg(long)]
        dither: Option<String>,
        #[arg(long)]
        threshold: Option<u8>,
        #[arg(long)]
        invert: bool,
        #[arg(long)]
        contrast: Option<f64>,
        #[arg(long)]
        width: Option<u32>,
        #[arg(long)]
        reader: bool,
        #[arg(long)]
        output: Option<PathBuf>,
        #[arg(long)]
        no_print: bool,
    },
    /// Print deterministic generated content.
    Random {
        #[arg(long = "type")]
        kind: Option<String>,
        #[arg(long)]
        seed: Option<u64>,
        #[arg(long)]
        width: Option<u32>,
        #[arg(long)]
        height: Option<u32>,
        #[arg(long)]
        complexity: Option<f64>,
        #[arg(long)]
        density: Option<f64>,
        #[arg(long)]
        style: Option<String>,
        #[arg(long)]
        count: Option<u32>,
        #[arg(long)]
        output: Option<PathBuf>,
        #[arg(long)]
        no_print: bool,
    },
    /// Print a QR code.
    Qr {
        text: String,
        #[arg(long)]
        width: Option<u32>,
        #[arg(long)]
        invert: bool,
        #[arg(long)]
        output: Option<PathBuf>,
        #[arg(long)]
        no_print: bool,
    },
    /// Print a Code 128B barcode (ASCII only).
    Barcode {
        text: String,
        #[arg(long)]
        width: Option<u32>,
        #[arg(long)]
        invert: bool,
        #[arg(long)]
        output: Option<PathBuf>,
        #[arg(long)]
        no_print: bool,
    },
    /// Render input to a preview PNG without printing.
    Preview {
        input: String,
        #[arg(long)]
        output: Option<PathBuf>,
        #[arg(long)]
        format: Option<String>,
        #[arg(long)]
        pages: Option<String>,
        #[arg(long)]
        mode: Option<String>,
        #[arg(long)]
        dither: Option<String>,
        #[arg(long)]
        threshold: Option<u8>,
        #[arg(long)]
        invert: bool,
        #[arg(long)]
        contrast: Option<f64>,
        #[arg(long)]
        width: Option<u32>,
        #[arg(long)]
        reader: bool,
    },
    /// Render input to a PNG (same pipeline as printing; does not print).
    Render {
        input: String,
        #[arg(long)]
        output: PathBuf,
        #[arg(long)]
        format: Option<String>,
        #[arg(long)]
        pages: Option<String>,
        #[arg(long)]
        mode: Option<String>,
        #[arg(long)]
        dither: Option<String>,
        #[arg(long)]
        threshold: Option<u8>,
        #[arg(long)]
        invert: bool,
        #[arg(long)]
        contrast: Option<f64>,
        #[arg(long)]
        width: Option<u32>,
        #[arg(long)]
        reader: bool,
    },
    /// Estimate paper usage, bytes and duration without printing.
    Estimate {
        input: String,
        #[arg(long)]
        format: Option<String>,
        #[arg(long)]
        pages: Option<String>,
        #[arg(long)]
        mode: Option<String>,
        #[arg(long)]
        dither: Option<String>,
        #[arg(long)]
        threshold: Option<u8>,
        #[arg(long)]
        invert: bool,
        #[arg(long)]
        contrast: Option<f64>,
        #[arg(long)]
        width: Option<u32>,
        #[arg(long)]
        reader: bool,
    },
    /// Run the local HTTP daemon in-process.
    Serve {
        #[arg(long, default_value_t = 8732)]
        port: u16,
        #[arg(long)]
        host: Option<String>,
        #[arg(long)]
        token: Option<String>,
        #[arg(long)]
        remote: bool,
    },
    /// Run the MCP server over stdio.
    Mcp {
        #[arg(long)]
        allow_print: bool,
        #[arg(long)]
        daemon_url: Option<String>,
    },
    /// Generate shell completion scripts.
    Completions {
        shell: clap_complete::Shell,
    },
}

#[derive(Debug)]
struct CliFailure {
    code: i32,
    message: String,
}

impl CliFailure {
    fn new(code: i32, message: impl Into<String>) -> Self {
        CliFailure { code, message: message.into() }
    }
}

fn service_err(e: ServiceError) -> CliFailure {
    let code = match &e {
        ServiceError::NotConnected(_) | ServiceError::Transport(_) => 3,
        ServiceError::Render(r) => match r {
            RenderError::NotFound(_) | RenderError::InvalidInput(_) | RenderError::Unsupported(_)
            | RenderError::PasswordRequired | RenderError::PdftoppmMissing | RenderError::LimitExceeded(_) => 4,
            RenderError::Network(_) | RenderError::SsrfBlocked(_) => 4,
            RenderError::Internal(_) => 1,
        },
        ServiceError::LimitExceeded(_) | ServiceError::InvalidInput(_) => 4,
        ServiceError::NotFound(_) => 4,
        ServiceError::Cancelled => 5,
        ServiceError::Internal(_) | ServiceError::Other(_) => 1,
    };
    CliFailure::new(code, e.to_string())
}

fn print_json(value: &impl serde::Serialize) {
    match serde_json::to_string_pretty(value) {
        Ok(s) => println!("{}", s),
        Err(e) => eprintln!("Failed to serialize JSON: {}", e),
    }
}

fn build_render_options(
    width: Option<u32>,
    dither: Option<&str>,
    threshold: Option<u8>,
    invert: bool,
    contrast: Option<f64>,
) -> Result<RenderOptions, CliFailure> {
    let mut opts = RenderOptions::default();
    if let Some(w) = width {
        if w == 0 || w > 4096 {
            return Err(CliFailure::new(2, "width must be between 1 and 4096"));
        }
        opts.width_px = w;
    }
    if let Some(d) = dither {
        opts.dither.algorithm = Some(DitherAlgorithm::from_id(d).map_err(|e| CliFailure::new(2, e))?);
    }
    if threshold.is_some() {
        opts.threshold = threshold;
    }
    opts.invert = invert;
    if let Some(c) = contrast {
        opts.contrast = Some(c);
    }
    Ok(opts)
}

fn parse_pdf_mode(mode: Option<&str>) -> Result<PdfMode, CliFailure> {
    match mode.map(|m| m.to_lowercase()).as_deref() {
        None | Some("original") => Ok(PdfMode::Original),
        Some("reflow") => Ok(PdfMode::Reflow),
        Some("poster") => Ok(PdfMode::Poster),
        Some("section") => Ok(PdfMode::Section),
        Some(other) => Err(CliFailure::new(2, format!("Unknown PDF mode '{}'; use original, reflow, poster or section", other))),
    }
}

fn build_pdf_options(
    opts: &RenderOptions,
    pages: Option<&str>,
    mode: Option<&str>,
) -> Result<PdfOptions, CliFailure> {
    Ok(PdfOptions {
        render: opts.clone(),
        pages: pages.map(PageSelection::new),
        mode: parse_pdf_mode(mode)?,
        ..PdfOptions::default()
    })
}

fn looks_like_path(s: &str) -> bool {
    if s.contains('/') || s.contains('\\') {
        return true;
    }
    if s.contains(char::is_whitespace) {
        return false;
    }
    if let Some(ext) = Path::new(s).extension().and_then(|e| e.to_str()) {
        return !ext.is_empty() && ext.len() <= 10 && ext.chars().all(|c| c.is_ascii_alphanumeric());
    }
    false
}

fn clipboard_bytes() -> Result<Vec<u8>, CliFailure> {
    let candidates: &[(&str, &[&str])] = if cfg!(target_os = "macos") {
        &[("pbpaste", &[])]
    } else {
        &[("wl-paste", &[]), ("xclip", &["-selection", "clipboard", "-o"]), ("xsel", &["--clipboard", "--output"])]
    };
    for (cmd, args) in candidates {
        if let Ok(output) = std::process::Command::new(cmd).args(*args).output() {
            if output.status.success() {
                return Ok(output.stdout);
            }
        }
    }
    Err(CliFailure::new(4, "Clipboard unavailable: install pbpaste (macOS), wl-paste or xclip"))
}

struct InputParts {
    input: Option<String>,
    stdin: bool,
    clipboard: bool,
    format: Option<String>,
    pages: Option<String>,
    mode: Option<String>,
    reader: bool,
}

async fn build_input(parts: &InputParts, opts: &RenderOptions) -> Result<RenderInput, CliFailure> {
    if parts.stdin && parts.input.is_some() {
        return Err(CliFailure::new(2, "Use either INPUT or --stdin, not both"));
    }
    if parts.stdin && parts.clipboard {
        return Err(CliFailure::new(2, "Use either --stdin or --clipboard, not both"));
    }
    if parts.clipboard {
        let bytes = clipboard_bytes()?;
        let hint = parts.format.clone();
        return Ok(RenderInput::File {
            bytes,
            filename: "clipboard.txt".into(),
            format: hint,
        });
    }
    if parts.stdin {
        let mut bytes = Vec::new();
        std::io::stdin().read_to_end(&mut bytes).map_err(|e| CliFailure::new(4, format!("Failed to read stdin: {}", e)))?;
        let ct = match parts.format.as_deref().and_then(ContentType::from_hint) {
            Some(c) => c,
            None => detect_content_type("stdin.txt", &bytes),
        };
        return input_from_bytes(bytes, "stdin.txt", ct, parts, opts);
    }
    let raw = parts
        .input
        .clone()
        .ok_or_else(|| CliFailure::new(2, "Provide an INPUT argument, --stdin or --clipboard"))?;
    if raw.starts_with("http://") || raw.starts_with("https://") {
        return Ok(RenderInput::Url(raw));
    }
    let path = Path::new(&raw);
    if path.exists() && path.is_file() {
        let bytes = std::fs::read(path).map_err(|e| CliFailure::new(4, format!("Failed to read {}: {}", raw, e)))?;
        let filename = path.file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
        let ct = match parts.format.as_deref().and_then(ContentType::from_hint) {
            Some(c) => c,
            None => detect_content_type(&filename, &bytes),
        };
        return input_from_bytes(bytes, &filename, ct, parts, opts);
    }
    if looks_like_path(&raw) {
        return Err(CliFailure::new(4, format!("File not found: {}", raw)));
    }
    if parts.reader {
        let text = raw;
        return Ok(RenderInput::Text(text));
    }
    match parts.format.as_deref().and_then(ContentType::from_hint) {
        Some(ContentType::Markdown) => Ok(RenderInput::Markdown(raw)),
        Some(ContentType::Html) => Ok(RenderInput::Html(raw)),
        _ => Ok(RenderInput::Text(raw)),
    }
}

fn input_from_bytes(
    bytes: Vec<u8>,
    filename: &str,
    ct: ContentType,
    parts: &InputParts,
    opts: &RenderOptions,
) -> Result<RenderInput, CliFailure> {
    if parts.reader && ct == ContentType::Html {
        let text = strip_html(&String::from_utf8_lossy(&bytes));
        return Ok(RenderInput::Text(text));
    }
    if ct == ContentType::Pdf {
        let pdf_options = build_pdf_options(opts, parts.pages.as_deref(), parts.mode.as_deref())?;
        return Ok(RenderInput::Pdf { bytes, options: pdf_options });
    }
    let format_hint = parts.format.clone().or_else(|| Some(ct.as_str().to_string()));
    Ok(RenderInput::File {
        bytes,
        filename: filename.to_string(),
        format: format_hint,
    })
}

fn write_png_atomic(path: &Path, png: &[u8]) -> Result<(), CliFailure> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| CliFailure::new(4, format!("Failed to create {}: {}", parent.display(), e)))?;
        }
    }
    let tmp = path.with_extension("png.tmp");
    std::fs::write(&tmp, png).map_err(|e| CliFailure::new(4, format!("Failed to write {}: {}", tmp.display(), e)))?;
    std::fs::rename(&tmp, path).map_err(|e| CliFailure::new(4, format!("Failed to write {}: {}", path.display(), e)))?;
    Ok(())
}

fn make_service(cli: &Cli) -> Result<(PrinterService, PathBuf), CliFailure> {
    let path = cli.config.clone().unwrap_or_else(config_path);
    let mut config = Config::load(Some(&path));
    if cli.emulator {
        config.emulator = true;
    }
    if let Some(profile) = &cli.profile {
        if get_profile(profile).is_err() {
            return Err(CliFailure::new(2, format!("Unknown printer profile: {}", profile)));
        }
        config.default_profile = profile.clone();
    }
    let service = PrinterService::new(config, Some(path.clone()), None);
    service.set_forced_profile(cli.profile.clone());
    Ok((service, path))
}

async fn run(cli: Cli) -> Result<(), CliFailure> {
    match cli.command.clone() {
        Commands::Completions { shell } => {
            let mut cmd = Cli::command();
            clap_complete::generate(shell, &mut cmd, "openprint", &mut std::io::stdout());
            Ok(())
        }
        Commands::Serve { port, host, token, remote } => {
            let config_path = cli.config.clone();
            let options = openprint_daemon::DaemonOptions {
                host,
                port: Some(port),
                config_path,
                emulator: cli.emulator,
                token,
                remote,
                verbose: cli.verbose,
            };
            openprint_daemon::run(options).await.map_err(|e| CliFailure::new(1, e.to_string()))
        }
        Commands::Mcp { allow_print, daemon_url } => {
            let options = openprint_mcp::McpOptions {
                config_path: cli.config.clone(),
                emulator: cli.emulator,
                allow_print,
                daemon_url,
                token: None,
                http_port: None,
                verbose: cli.verbose,
            };
            openprint_mcp::run_stdio(options).await.map_err(|e| CliFailure::new(1, e.to_string()))
        }
        Commands::Scan { timeout_ms } => {
            let (service, _) = make_service(&cli)?;
            let devices = service.scan(timeout_ms).await.map_err(service_err)?;
            if cli.json {
                print_json(&serde_json::json!({"devices": devices}));
            } else if devices.is_empty() {
                println!("No devices found.");
            } else {
                for d in &devices {
                    println!(
                        "{}  {}{}  services={}",
                        d.id,
                        d.name.clone().unwrap_or_else(|| "(unnamed)".into()),
                        if d.simulated { " [SIMULATED]" } else { "" },
                        d.service_uuids.len()
                    );
                }
            }
            Ok(())
        }
        Commands::Connect { device } => {
            let (service, _) = make_service(&cli)?;
            let info = service.connect(device.as_deref()).await.map_err(service_err)?;
            if cli.json {
                print_json(&serde_json::json!({"connected": true, "device": info}));
            } else {
                println!(
                    "Connected to {} ({}){}",
                    info.name.unwrap_or_else(|| info.id.clone()),
                    info.id,
                    if info.simulated { " [SIMULATED]" } else { "" }
                );
            }
            Ok(())
        }
        Commands::Disconnect => {
            let (service, _) = make_service(&cli)?;
            service.disconnect().await.map_err(service_err)?;
            if cli.json {
                print_json(&serde_json::json!({"connected": false}));
            } else {
                println!("Disconnected.");
            }
            Ok(())
        }
        Commands::Info => {
            let (service, _) = make_service(&cli)?;
            let info = service.info();
            if cli.json {
                print_json(&info);
            } else {
                println!("{}", serde_json::to_string_pretty(&info).unwrap_or_default());
            }
            Ok(())
        }
        Commands::Status => {
            let (service, _) = make_service(&cli)?;
            let status = service.status();
            if cli.json {
                print_json(&status);
            } else {
                println!("connected:        {}", status.connected);
                println!("simulated:        {}", status.simulated);
                println!("device:           {}", status.device_name.unwrap_or_else(|| "-".into()));
                println!("profile:          {} ({})", status.profile_id, status.protocol);
                println!("queue length:     {}", status.queue_length);
                println!("bytes sent:       {}", status.bytes_transmitted);
                println!("paused:           {}", status.paused);
            }
            Ok(())
        }
        Commands::Diagnostics => {
            let (service, _) = make_service(&cli)?;
            let diag = service.diagnostics();
            if cli.json {
                print_json(&diag);
            } else {
                println!("{}", serde_json::to_string_pretty(&diag).unwrap_or_default());
            }
            Ok(())
        }
        Commands::Feed { lines } => {
            let (service, _) = make_service(&cli)?;
            let result = service.feed(lines).await.map_err(service_err)?;
            if cli.json {
                print_json(&result);
            } else {
                println!("Fed {} line(s).", lines);
            }
            Ok(())
        }
        Commands::Test => {
            let (service, _) = make_service(&cli)?;
            let job = service.test_print().await.map_err(service_err)?;
            let job = service
                .wait_for_job(&job.id, std::time::Duration::from_secs(30))
                .await
                .unwrap_or(job);
            if job.status == JobStatus::Failed {
                return Err(CliFailure::new(5, job.error.unwrap_or_else(|| "Print job failed".into())));
            }
            if cli.json {
                print_json(&job);
            } else {
                println!("Test page: job {} ({})", job.id, job.status.as_str());
            }
            Ok(())
        }
        Commands::Print {
            input,
            stdin,
            clipboard,
            format,
            pages,
            mode,
            dither,
            threshold,
            invert,
            contrast,
            width,
            reader,
            output,
            no_print,
        } => {
            let opts = build_render_options(width, dither.as_deref(), threshold, invert, contrast)?;
            let parts = InputParts { input, stdin, clipboard, format, pages, mode, reader };
            let render_input = build_input(&parts, &opts).await?;
            let (service, _) = make_service(&cli)?;
            if no_print {
                let (content, _profile) = service.render_content(render_input, &opts).await.map_err(service_err)?;
                let mut result = serde_json::json!({
                    "rendered": true,
                    "width_px": content.width_px,
                    "height_px": content.height_px,
                    "text_preview": content.text_preview,
                    "meta": content.meta,
                });
                if let Some(out) = &output {
                    let png = printer_raster_encode(&content)?;
                    write_png_atomic(out, &png)?;
                    result["output"] = serde_json::json!(out.display().to_string());
                }
                if cli.json {
                    print_json(&result);
                } else {
                    println!("Rendered {}x{} px (not printed)", content.width_px, content.height_px);
                }
                return Ok(());
            }
            let (job, content) = service
                .submit_sync(render_input, SubmitOptions { render: opts, render_only: false })
                .await
                .map_err(service_err)?;
            if let Some(out) = &output {
                if let Some(content) = &content {
                    let png = printer_raster_encode(content)?;
                    write_png_atomic(out, &png)?;
                }
            }
            if job.status == JobStatus::Failed {
                return Err(CliFailure::new(5, job.error.unwrap_or_else(|| "Print job failed".into())));
            }
            if cli.json {
                print_json(&job);
            } else {
                println!(
                    "Job {} {} — {:.0} mm paper{}",
                    job.id,
                    job.status.as_str(),
                    job.metadata.paper_length_mm,
                    if job
                        .result
                        .as_ref()
                        .and_then(|r| r.get("simulated"))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                    {
                        " [SIMULATED]"
                    } else {
                        ""
                    }
                );
                for w in &job.metadata.warnings {
                    eprintln!("Warning: {}", w);
                }
            }
            Ok(())
        }
        Commands::Random {
            kind,
            seed,
            width,
            height,
            complexity,
            density,
            style,
            count,
            output,
            no_print,
        } => {
            let seed = seed.unwrap_or_else(|| rand_seed());
            let kind = kind.unwrap_or_else(|| random_kind(seed).to_string());
            let mut opts = RenderOptions::default();
            if let Some(w) = width {
                opts.width_px = w;
            }
            let params = GenParams {
                seed,
                width: width.unwrap_or(384),
                height: height.unwrap_or(384),
                complexity: complexity.unwrap_or(0.5),
                density: density.unwrap_or(0.5),
                style,
                count: count.unwrap_or(1),
                extra: serde_json::Value::Null,
            };
            let render_input = RenderInput::Random { kind: Some(kind.clone()), params };
            let (service, _) = make_service(&cli)?;
            if no_print {
                let (content, _) = service.render_content(render_input, &opts).await.map_err(service_err)?;
                let mut result = serde_json::json!({
                    "rendered": true,
                    "kind": kind,
                    "seed": seed,
                    "width_px": content.width_px,
                    "height_px": content.height_px,
                    "meta": content.meta,
                });
                if let Some(out) = &output {
                    let png = printer_raster_encode(&content)?;
                    write_png_atomic(out, &png)?;
                    result["output"] = serde_json::json!(out.display().to_string());
                }
                if cli.json {
                    print_json(&result);
                } else {
                    println!("Generated '{}' (seed {}): {}x{} px (not printed)", kind, seed, content.width_px, content.height_px);
                }
                return Ok(());
            }
            let (job, content) = service
                .submit_sync(render_input, SubmitOptions { render: opts, render_only: false })
                .await
                .map_err(service_err)?;
            if let Some(out) = &output {
                if let Some(content) = &content {
                    let png = printer_raster_encode(content)?;
                    write_png_atomic(out, &png)?;
                }
            }
            if job.status == JobStatus::Failed {
                return Err(CliFailure::new(5, job.error.unwrap_or_else(|| "Print job failed".into())));
            }
            if cli.json {
                let mut value = serde_json::to_value(&job).unwrap_or_else(|_| serde_json::json!({}));
                if let Some(obj) = value.as_object_mut() {
                    obj.insert("kind".into(), serde_json::json!(kind));
                    obj.insert("seed".into(), serde_json::json!(seed));
                }
                print_json(&value);
            } else {
                println!("Generated '{}' (seed {}): job {} {}", kind, seed, job.id, job.status.as_str());
            }
            Ok(())
        }
        Commands::Qr { text, width, invert, output, no_print } => {
            run_simple_input(
                &cli,
                RenderInput::Qr(text.clone()),
                width,
                invert,
                output,
                no_print,
                serde_json::json!({"text": text}),
            )
            .await
        }
        Commands::Barcode { text, width, invert, output, no_print } => {
            run_simple_input(
                &cli,
                RenderInput::Barcode(text.clone()),
                width,
                invert,
                output,
                no_print,
                serde_json::json!({"text": text}),
            )
            .await
        }
        Commands::Preview {
            input,
            output,
            format,
            pages,
            mode,
            dither,
            threshold,
            invert,
            contrast,
            width,
            reader,
        } => {
            let opts = build_render_options(width, dither.as_deref(), threshold, invert, contrast)?;
            let parts = InputParts { input: Some(input), stdin: false, clipboard: false, format, pages, mode, reader };
            let render_input = build_input(&parts, &opts).await?;
            let (service, _) = make_service(&cli)?;
            let (content, png) = service.render_preview(render_input, &opts).await.map_err(service_err)?;
            let out = output.unwrap_or_else(|| PathBuf::from("openprint-preview.png"));
            write_png_atomic(&out, &png)?;
            if cli.json {
                print_json(&serde_json::json!({
                    "output": out.display().to_string(),
                    "width_px": content.width_px,
                    "height_px": content.height_px,
                    "text_preview": content.text_preview,
                    "meta": content.meta,
                }));
            } else {
                println!("Wrote {} ({}x{} px)", out.display(), content.width_px, content.height_px);
            }
            Ok(())
        }
        Commands::Render {
            input,
            output,
            format,
            pages,
            mode,
            dither,
            threshold,
            invert,
            contrast,
            width,
            reader,
        } => {
            let opts = build_render_options(width, dither.as_deref(), threshold, invert, contrast)?;
            let parts = InputParts { input: Some(input), stdin: false, clipboard: false, format, pages, mode, reader };
            let render_input = build_input(&parts, &opts).await?;
            let (service, _) = make_service(&cli)?;
            let (content, _) = service.render_content(render_input, &opts).await.map_err(service_err)?;
            let png = printer_raster_encode(&content)?;
            write_png_atomic(&output, &png)?;
            if cli.json {
                print_json(&serde_json::json!({
                    "output": output.display().to_string(),
                    "width_px": content.width_px,
                    "height_px": content.height_px,
                    "bytes": png.len(),
                    "text_preview": content.text_preview,
                    "meta": content.meta,
                }));
            } else {
                println!("Wrote {} ({}x{} px, {} bytes)", output.display(), content.width_px, content.height_px, png.len());
            }
            Ok(())
        }
        Commands::Estimate {
            input,
            format,
            pages,
            mode,
            dither,
            threshold,
            invert,
            contrast,
            width,
            reader,
        } => {
            let opts = build_render_options(width, dither.as_deref(), threshold, invert, contrast)?;
            let parts = InputParts { input: Some(input), stdin: false, clipboard: false, format, pages, mode, reader };
            let render_input = build_input(&parts, &opts).await?;
            let (service, _) = make_service(&cli)?;
            let est = service.estimate_paper(render_input, &opts).await.map_err(service_err)?;
            if cli.json {
                print_json(&est);
            } else {
                println!("Profile:          {} ({})", est.profile_id, est.protocol);
                println!("Raster:           {}x{} px", est.estimate.width_px, est.height_px);
                println!("Paper width:      {:.1} mm", est.estimate.paper_width_mm);
                println!("Paper length:     {:.1} mm ({} rows)", est.estimate.paper_length_mm, est.estimate.rows);
                println!("Wire bytes:       {}", est.estimate.bytes);
                println!("Estimated time:   {:.1} s", est.estimate.estimated_seconds);
                println!("Black coverage:   {:.1}%", est.estimate.black_percent);
                if est.estimate.high_density {
                    println!("Warning: high ink density");
                }
                if est.estimate.long_job {
                    println!("Warning: long job");
                }
            }
            Ok(())
        }
    }
}

async fn run_simple_input(
    cli: &Cli,
    render_input: RenderInput,
    width: Option<u32>,
    invert: bool,
    output: Option<PathBuf>,
    no_print: bool,
    extra: serde_json::Value,
) -> Result<(), CliFailure> {
    let opts = build_render_options(width, None, None, invert, None)?;
    let (service, _) = make_service(cli)?;
    if no_print {
        let (content, _) = service.render_content(render_input, &opts).await.map_err(service_err)?;
        let mut result = serde_json::json!({
            "rendered": true,
            "width_px": content.width_px,
            "height_px": content.height_px,
            "meta": content.meta,
        });
        if let serde_json::Value::Object(extra_obj) = extra {
            if let Some(obj) = result.as_object_mut() {
                for (k, v) in extra_obj {
                    obj.insert(k, v);
                }
            }
        }
        if let Some(out) = &output {
            let png = printer_raster_encode(&content)?;
            write_png_atomic(out, &png)?;
            result["output"] = serde_json::json!(out.display().to_string());
        }
        if cli.json {
            print_json(&result);
        } else {
            println!("Rendered {}x{} px (not printed)", content.width_px, content.height_px);
        }
        return Ok(());
    }
    let (job, content) = service
        .submit_sync(render_input, SubmitOptions { render: opts, render_only: false })
        .await
        .map_err(service_err)?;
    if let Some(out) = &output {
        if let Some(content) = &content {
            let png = printer_raster_encode(content)?;
            write_png_atomic(out, &png)?;
        }
    }
    if job.status == JobStatus::Failed {
        return Err(CliFailure::new(5, job.error.unwrap_or_else(|| "Print job failed".into())));
    }
    if cli.json {
        print_json(&job);
    } else {
        println!("Job {} {} ({:.0} mm)", job.id, job.status.as_str(), job.metadata.paper_length_mm);
    }
    Ok(())
}

fn printer_raster_encode(content: &printer_core::RenderedContent) -> Result<Vec<u8>, CliFailure> {
    printer_raster::encode_png_bitmap(&content.bitmap).map_err(|e| CliFailure::new(1, e))
}

fn rand_seed() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(42)
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    let json_mode = cli.json;
    if cli.verbose {
        let _ = tracing_subscriber::fmt()
            .with_env_filter("debug")
            .with_writer(std::io::stderr)
            .try_init();
    }
    match run(cli).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("Error: {}", e.message);
            if json_mode {
                print_json(&serde_json::json!({"error": e.message, "code": e.code}));
            }
            ExitCode::from(e.code as u8)
        }
    }
}
