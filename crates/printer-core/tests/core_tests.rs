use base64::Engine;
use printer_core::automation::AutomationEngine;
use printer_core::{
    code128b_modules, detect_content_type, generate, import_template, list_templates, parse_page_selection,
    random_kind, render_barcode, render_composition, render_csv, render_docx, render_generated, render_html,
    render_image_bytes, render_json, render_markdown, render_pdf, render_qr, render_svg, render_template,
    render_text, strip_html, wrap_text, Config, ContentType, GenParams, JobStatus, PageSelection, PdfMode,
    PdfOptions, PrintJob, PrintQueue, PrinterService, RenderError, RenderInput, RenderOptions, SubmitOptions,
    Template, GENERATORS,
};
use printer_raster::{encode_png_gray, GrayImage};
use serde_json::json;
use std::io::Write;
use uuid::Uuid;

fn opts(width: u32) -> RenderOptions {
    let mut o = RenderOptions::default();
    o.width_px = width;
    o
}

#[test]
fn text_wrapping_respects_width_and_grows_height() {
    let short = render_text("hi", &opts(384)).unwrap();
    let long_text = "This is a long line that should definitely wrap across multiple lines on a 384 pixel wide printer.";
    let long = render_text(long_text, &opts(384)).unwrap();
    assert_eq!(short.bitmap.width, 384);
    assert_eq!(long.bitmap.width, 384);
    assert!(long.bitmap.height > short.bitmap.height);
    let wrapped = wrap_text(long_text, 20);
    assert!(wrapped.len() > 1);
    for line in &wrapped {
        assert!(line.chars().count() <= 20, "line too long: {}", line);
    }
    // Hard wrap long words
    let chunks = wrap_text("supercalifragilisticexpialidocious", 10);
    assert!(chunks.len() >= 3);
    assert!(chunks.iter().all(|c| c.chars().count() <= 10));
    // CRLF and tabs
    let rendered = render_text("a\r\n\tb", &opts(384)).unwrap();
    assert!(rendered.bitmap.height > 0);
    // max_rows truncation
    let mut limited = opts(384);
    limited.max_rows = Some(16);
    let clipped = render_text("one\ntwo\nthree\nfour\nfive", &limited).unwrap();
    assert!(clipped.bitmap.height <= 16);
}

#[test]
fn markdown_renders_headings_lists_and_code() {
    let md = "# Title\n\nIntro paragraph with **bold** and *italic*.\n\n- one\n- two\n\n1. first\n2. second\n\n```rust\nlet x = 1;\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n---\n\n> quote\n";
    let content = render_markdown(md, &opts(384)).unwrap();
    assert_eq!(content.bitmap.width, 384);
    assert!(content.bitmap.height > 80);
    assert_eq!(content.meta["format"], "markdown");
    assert!(content.text_preview.unwrap().contains("Title"));
}

#[test]
fn html_strip_and_render() {
    let html = "<html><head><title>My Title</title><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Hello &amp; welcome</h1><p>Text &lt;here&gt; &#169;</p><ul><li>One</li><li>Two</li></ul></body></html>";
    let stripped = strip_html(html);
    assert!(!stripped.contains("alert"));
    assert!(!stripped.contains("color:red"));
    assert!(stripped.contains("Hello & welcome"));
    assert!(stripped.contains("<here>"));
    assert!(stripped.contains("One"));
    let content = render_html(html, &opts(384)).unwrap();
    assert_eq!(content.meta["title"], "My Title");
    assert!(content.bitmap.height > 0);
}

#[test]
fn svg_renders_at_target_width() {
    let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="white"/><rect x="20" y="20" width="100" height="50" fill="black"/></svg>"#;
    let content = render_svg(svg, &opts(384)).unwrap();
    assert_eq!(content.bitmap.width, 384);
    assert_eq!(content.bitmap.height, 192);
    let black = content.bitmap.data.iter().filter(|&&b| b != 0).count();
    assert!(black > 0);
}

#[test]
fn image_renders_via_pipeline() {
    let mut gray = GrayImage::new(100, 50, 255).unwrap();
    for y in 10..40 {
        for x in 10..90 {
            gray.set_pixel(x, y, 0);
        }
    }
    let png = encode_png_gray(&gray).unwrap();
    let content = render_image_bytes(&png, &opts(384)).unwrap();
    assert_eq!(content.bitmap.width, 384);
    assert_eq!(content.bitmap.height, 192);
    assert!(content.bitmap.data.iter().any(|&b| b != 0));
}

#[test]
fn qr_and_barcode_render() {
    let qr = render_qr("https://example.com/openprint", &opts(384)).unwrap();
    assert_eq!(qr.bitmap.width, 384);
    assert!(qr.bitmap.height > 0);
    assert!(qr.bitmap.data.iter().any(|&b| b != 0));
    assert_eq!(qr.meta["format"], "qr");
    assert!(render_qr("", &opts(384)).is_err());

    let modules = code128b_modules("A").unwrap();
    assert_eq!(modules.len(), 46);
    assert!(modules[0]);
    assert!(code128b_modules("é").is_err());

    let bc = render_barcode("OPENPRINT 42", &opts(384)).unwrap();
    assert_eq!(bc.bitmap.width, 384);
    assert!(bc.bitmap.height > 80);
    assert!(bc.bitmap.data.iter().any(|&b| b != 0));
    assert_eq!(bc.meta["symbology"], "code128b");
}

#[test]
fn composition_renders_all_block_kinds() {
    let mut img = GrayImage::new(4, 4, 255).unwrap();
    img.data[0] = 0;
    let img_png = encode_png_gray(&img).unwrap();
    let img_b64 = base64::engine::general_purpose::STANDARD.encode(&img_png);
    let blocks = json!([
        {"type": "heading", "text": "Composition Test", "level": 1},
        {"type": "paragraph", "text": "Hello paragraph"},
        {"type": "markdown", "markdown": "- item one\n- item two"},
        {"type": "table", "columns": ["A", "B"], "rows": [["1", "2"], ["3", "4"]]},
        {"type": "chart", "values": [1, 3, 2, 5]},
        {"type": "qr", "content": "https://example.com"},
        {"type": "barcode", "content": "OPENPRINT"},
        {"type": "code", "content": "fn main() {}"},
        {"type": "terminal", "content": "$ echo hi\nhi"},
        {"type": "divider"},
        {"type": "checkbox", "label": "Done", "checked": true},
        {"type": "checklist", "items": [{"text": "One", "checked": false}, "Two"]},
        {"type": "signature", "name": "Jordan"},
        {"type": "datetime", "text": "2026-01-01 12:00"},
        {"type": "spacer", "height": 20},
        {"type": "html", "html": "<p>HTML <b>block</b></p>"},
        {"type": "equation", "content": "E = mc^2"},
        {"type": "image", "data_base64": img_b64, "width": 64},
    ]);
    let content = render_composition(&blocks, &opts(384)).unwrap();
    assert_eq!(content.bitmap.width, 384);
    assert!(content.bitmap.height > 300);
    assert!(content.bitmap.data.iter().any(|&b| b != 0));
    assert_eq!(content.meta["blocks"], blocks.as_array().unwrap().len());
    // pdf_excerpt is not supported in core
    let err = render_composition(&json!([{"type": "pdf_excerpt"}]), &opts(384)).unwrap_err();
    assert!(matches!(err, RenderError::Unsupported(_)));
}

#[test]
fn content_type_detection() {
    assert_eq!(detect_content_type("a.png", &[0x89, 0x50, 0x4e, 0x47, 0, 0]), ContentType::Png);
    assert_eq!(detect_content_type("a.jpg", &[0xff, 0xd8, 0xff, 0]), ContentType::Jpeg);
    assert_eq!(detect_content_type("a.pdf", b"%PDF-1.4"), ContentType::Pdf);
    assert_eq!(detect_content_type("a.svg", b"<svg xmlns=\"...\"></svg>"), ContentType::Svg);
    assert_eq!(detect_content_type("a.html", b"<!doctype html><html></html>"), ContentType::Html);
    assert_eq!(detect_content_type("a.md", b"# hi"), ContentType::Markdown);
    assert_eq!(detect_content_type("a.json", b"{\"a\":1}"), ContentType::Json);
    assert_eq!(detect_content_type("a.csv", b"a,b\n1,2"), ContentType::Csv);
    assert_eq!(detect_content_type("a.tsv", b"a\tb"), ContentType::Tsv);
    assert_eq!(detect_content_type("a.txt", b"plain"), ContentType::Text);
}

#[test]
fn csv_and_json_render() {
    let content = render_csv("name,value\nA,1\nB,2\n", &opts(384)).unwrap();
    assert_eq!(content.meta["format"], "csv");
    assert!(content.bitmap.height > 0);
    let content = render_json("{\"b\":2,\"a\":[1,2]}", &opts(384)).unwrap();
    assert_eq!(content.meta["format"], "json");
    let invalid = render_json("not json", &opts(384)).unwrap();
    assert!(invalid.bitmap.height > 0);
}

#[test]
fn docx_text_extraction() {
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut buf);
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("word/document.xml", options).unwrap();
        zip.write_all(
            br#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello DOCX</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p></w:body></w:document>"#,
        )
        .unwrap();
        zip.finish().unwrap();
    }
    let bytes = buf.into_inner();
    let content = render_docx(&bytes, &opts(384)).unwrap();
    assert_eq!(content.meta["format"], "docx");
    assert!(content.meta["chars"].as_u64().unwrap() > 10);
    let err = render_docx(b"not a zip", &opts(384)).unwrap_err();
    assert!(matches!(err, RenderError::InvalidInput(_)));
}

fn make_simple_pdf() -> Vec<u8> {
    use lopdf::{content::Content, content::Operation, dictionary, Document, Object, Stream};
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });
    let content = Content {
        operations: vec![
            Operation::new("BT", vec![]),
            Operation::new("Tf", vec![Object::Name(b"F1".to_vec()), 18.into()]),
            Operation::new("Td", vec![20.into(), 100.into()]),
            Operation::new("Tj", vec![Object::string_literal("Hello PDF World")]),
            Operation::new("ET", vec![]),
        ],
    };
    let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "MediaBox" => vec![0.into(), 0.into(), 300.into(), 200.into()],
        "Contents" => content_id,
        "Resources" => dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        },
    });
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
        }),
    );
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);
    let mut buf = Vec::new();
    doc.save_to(&mut buf).unwrap();
    buf
}

#[test]
fn pdf_reflow_original_and_page_validation() {
    let bytes = make_simple_pdf();
    let mut po = PdfOptions::default();
    po.render = opts(384);
    po.mode = PdfMode::Reflow;
    let content = render_pdf(&bytes, &po).unwrap();
    assert_eq!(content.meta["mode"], "reflow");
    assert_eq!(content.meta["total_pages"], 1);
    assert_eq!(content.bitmap.width, 384);
    assert!(content.bitmap.height > 0);

    // invalid page range
    let mut bad = po.clone();
    bad.pages = Some(PageSelection::new("2"));
    let err = render_pdf(&bytes, &bad).unwrap_err();
    assert!(matches!(err, RenderError::InvalidInput(_)));

    assert_eq!(parse_page_selection(Some("1-2,2"), 3).unwrap(), vec![1, 2]);
    assert!(parse_page_selection(Some("4"), 3).is_err());

    // original mode via pdftoppm (available on the build machine)
    let pdftoppm = ["/opt/homebrew/bin/pdftoppm", "/usr/local/bin/pdftoppm", "/usr/bin/pdftoppm"]
        .iter()
        .any(|p| std::path::Path::new(p).exists())
        || std::process::Command::new("pdftoppm").arg("-v").output().is_ok();
    if pdftoppm {
        let mut orig = PdfOptions::default();
        orig.render = opts(384);
        orig.mode = PdfMode::Original;
        let content = render_pdf(&bytes, &orig).unwrap();
        assert_eq!(content.bitmap.width, 384);
        assert!(content.bitmap.height > 0);
        assert!(content.bitmap.data.iter().any(|&b| b != 0));
    }

    // encrypted PDFs return PasswordRequired
    use lopdf::{dictionary, Document, Object};
    let mut doc = Document::load_mem(&bytes).unwrap();
    let enc_id = doc.add_object(dictionary! {
        "Filter" => "Standard",
        "V" => 1,
        "R" => 2,
        "Length" => 40,
    });
    doc.trailer.set("Encrypt", Object::Reference(enc_id));
    let mut enc = Vec::new();
    doc.save_to(&mut enc).unwrap();
    let res = render_pdf(&enc, &po);
    match res {
        Err(RenderError::PasswordRequired) => {}
        Err(other) => panic!("expected PasswordRequired, got {:?}", other),
        Ok(_) => panic!("expected PasswordRequired, got Ok"),
    }
}

#[test]
fn generators_are_deterministic_and_labeled() {
    for kind in GENERATORS {
        let params = GenParams { seed: 123, ..GenParams::default() };
        let a = generate(kind, params.clone()).unwrap_or_else(|e| panic!("kind {} failed: {}", kind, e));
        let b = generate(kind, params).unwrap();
        assert_eq!(
            serde_json::to_string(&a).unwrap(),
            serde_json::to_string(&b).unwrap(),
            "generator {} is not deterministic",
            kind
        );
    }
    assert_eq!(random_kind(42), random_kind(42));
    assert!(GENERATORS.contains(&random_kind(7)));
    assert!(generate("does-not-exist", GenParams::default()).is_err());

    let receipt = serde_json::to_string(&generate("receipt", GenParams { seed: 4, ..GenParams::default() }).unwrap()).unwrap();
    assert!(receipt.contains("FICTIONAL"));
    assert!(receipt.contains("SIMULATED"));
    let boarding = serde_json::to_string(&generate("boarding-pass", GenParams { seed: 4, ..GenParams::default() }).unwrap()).unwrap();
    assert!(boarding.contains("SPECIMEN"));
    assert!(boarding.contains("NOT VALID FOR TRAVEL"));
    let headline = serde_json::to_string(&generate("headline", GenParams { seed: 4, ..GenParams::default() }).unwrap()).unwrap();
    assert!(headline.contains("FICTIONAL"));
    assert!(headline.contains("SIMULATED"));
    let log = serde_json::to_string(&generate("system-log", GenParams { seed: 4, ..GenParams::default() }).unwrap()).unwrap();
    assert!(log.contains("SEMIBLANK") || log.contains("SIMULATED"));
    assert!(log.contains("FICTIONAL"));
    let terminal = serde_json::to_string(&generate("terminal-output", GenParams { seed: 4, ..GenParams::default() }).unwrap()).unwrap();
    assert!(terminal.contains("SIMULATED"));
    let qr = serde_json::to_string(&generate("qr", GenParams { seed: 4, ..GenParams::default() }).unwrap()).unwrap();
    assert!(qr.contains("SIMULATED"));
    assert!(qr.contains("https://example.invalid"));

    // Maze SVG renders
    let maze = generate("maze", GenParams { seed: 42, ..GenParams::default() }).unwrap();
    let rendered = render_generated(&maze, &opts(384)).unwrap();
    assert_eq!(rendered.bitmap.width, 384);
    assert!(rendered.bitmap.height > 0);
    assert!(rendered.bitmap.data.iter().any(|&b| b != 0));
}

#[test]
fn templates_library_and_import_validation() {
    let templates = list_templates();
    assert!(templates.len() >= 25, "only {} templates", templates.len());
    let categories: std::collections::HashSet<String> = templates.iter().map(|t| t.category.clone()).collect();
    for cat in ["Productivity", "Developer", "Personal", "Business", "Creative"] {
        assert!(categories.contains(cat), "missing category {}", cat);
    }
    assert!(printer_core::get_template("not-a-template").is_err());
    let content = render_template(
        "daily-planner",
        &json!({"title": "Monday", "date": "2026-01-05", "notes": "Focus"}),
        &opts(384),
    )
    .unwrap();
    assert_eq!(content.bitmap.width, 384);
    assert!(content.bitmap.height > 0);

    let valid = json!({
        "id": "custom-test",
        "name": "Custom Test",
        "category": "Personal",
        "description": "test",
        "blocks": [{"type": "heading", "text": "Hi"}, {"type": "paragraph", "text": "Body"}],
        "editable": true
    });
    let imported = import_template(&valid.to_string()).unwrap();
    assert_eq!(imported.id, "custom-test");
    let bad_kind = json!({
        "id": "bad", "name": "Bad", "blocks": [{"type": "evil", "text": "x"}]
    });
    assert!(import_template(&bad_kind.to_string()).is_err());
    let too_big = Template {
        id: "big".into(),
        name: "Big".into(),
        category: "".into(),
        description: "".into(),
        blocks: vec![json!({"type": "paragraph", "text": "x"}); 201],
        editable: true,
    };
    assert!(import_template(&serde_json::to_string(&too_big).unwrap()).is_err());
    assert!(import_template(&" ".repeat(1024 * 1024 + 1)).is_err());
}

#[test]
fn config_roundtrip_and_token_generation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let mut config = Config::load(Some(&path));
    assert_eq!(config.daemon.token.len(), 32);
    assert!(config.daemon.token.chars().all(|c| c.is_ascii_hexdigit()));
    assert_eq!(config.default_profile, "c9-mxw01");
    assert_eq!(config.limits.max_pages, 50);
    assert_eq!(config.limits.max_rows, 4000);
    config.default_profile = "gt01".into();
    config.emulator = true;
    config.save(Some(&path)).unwrap();
    let loaded = Config::load(Some(&path));
    assert_eq!(loaded.default_profile, "gt01");
    assert!(loaded.emulator);
    assert_eq!(loaded.daemon.token, config.daemon.token);

    // Corrupt config tolerates gracefully
    std::fs::write(&path, "{not valid json").unwrap();
    let fallback = Config::load(Some(&path));
    assert_eq!(fallback.default_profile, "c9-mxw01");
}

#[test]
fn queue_lifecycle_and_persistence() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("queue.json");
    let queue = PrintQueue::new(Some(path.clone()), false);
    let mut j1 = PrintJob::new("text", "one", None);
    j1.content = Some(json!({"text": "secret"}));
    let j1 = queue.enqueue(j1);
    assert!(j1.content.is_none(), "retain_content=false drops content");
    let j2 = queue.enqueue(PrintJob::new("text", "two", None));
    let j3 = queue.enqueue(PrintJob::new("text", "three", None));
    assert_eq!(queue.list().len(), 3);
    assert!(queue.get(&j2.id).is_some());
    assert!(queue.reorder(&[j3.id, j1.id]));
    let pending = queue.pending_ids();
    assert_eq!(pending[0], j3.id);
    assert_eq!(pending[1], j1.id);

    queue.update_progress(&j1.id, 0.5, 100);
    assert_eq!(queue.get(&j1.id).unwrap().progress, 0.5);
    queue.set_status(&j2.id, JobStatus::Transmitting);
    let cancelled = queue.cancel(&j1.id).unwrap();
    assert_eq!(cancelled.status, JobStatus::Cancelled);
    let j1b = queue.retry(&j1.id).unwrap();
    assert_eq!(j1b.status, JobStatus::Pending);
    let dup = queue.duplicate(&j1.id).unwrap();
    assert_ne!(dup.id, j1.id);
    assert_eq!(dup.status, JobStatus::Pending);
    assert_eq!(queue.cancel_all(), 4);
    assert_eq!(queue.history().len(), 4);

    // Persistence
    let reloaded = PrintQueue::new(Some(path.clone()), false);
    assert_eq!(reloaded.list().len(), 4);
    let _ = path;
}

#[tokio::test]
async fn service_emulator_print_completes_and_preview() {
    let mut config = Config::default();
    config.emulator = true;
    config.default_profile = "c9-mxw01".into();
    let service = PrinterService::new(config, None, None);
    let (job, _content) = service
        .submit_sync(
            RenderInput::Text("Service test".into()),
            SubmitOptions { render: opts(384), render_only: false },
        )
        .await
        .unwrap();
    assert_eq!(job.status, JobStatus::Completed);
    assert_eq!(job.result.as_ref().unwrap()["physical_confirmation"], true);
    assert_eq!(job.result.as_ref().unwrap()["simulated"], true);
    assert_eq!(job.progress, 1.0);
    assert!(job.bytes_transmitted > 0);

    let (content, png) = service
        .render_preview(RenderInput::Text("Preview text".into()), &opts(384))
        .await
        .unwrap();
    assert_eq!(content.bitmap.width, 384);
    assert_eq!(&png[..8], &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    let est = service
        .estimate_paper(RenderInput::Text("Estimate text".into()), &opts(384))
        .await
        .unwrap();
    assert!(est.estimate.rows >= 90);
    assert!(est.estimate.paper_length_mm > 0.0);

    let feed = service.feed(2).await.unwrap();
    assert_eq!(feed["fed_lines"], 2);

    let test_job = service.test_print().await.unwrap();
    let done = service
        .wait_for_job(&test_job.id, std::time::Duration::from_secs(10))
        .await
        .unwrap();
    assert_eq!(done.status, JobStatus::Completed);

    let info = service.info();
    assert_eq!(info["simulated"], true);
    let status = service.status();
    assert!(status.connected);
    assert!(status.simulated);
    let diag = service.diagnostics();
    assert!(diag["recent_packets"].as_array().is_some());
    let devices = service.scan(100).await.unwrap();
    assert!(devices.iter().any(|d| d.simulated));
}

#[tokio::test]
async fn service_cat_profile_ends_transmitted_without_confirmation() {
    let mut config = Config::default();
    config.emulator = true;
    config.default_profile = "gt01".into();
    let service = PrinterService::new(config, None, None);
    let (job, _) = service
        .submit_sync(
            RenderInput::Text("Cat protocol test".into()),
            SubmitOptions { render: opts(384), render_only: false },
        )
        .await
        .unwrap();
    assert_eq!(job.status, JobStatus::Transmitted);
    assert_eq!(job.result.as_ref().unwrap()["protocol"], "cat-51-78");
    assert_eq!(job.result.as_ref().unwrap()["physical_confirmation"], false);
}

#[tokio::test]
async fn service_limits_and_not_connected() {
    let mut config = Config::default();
    config.emulator = true;
    config.limits.max_rows = 10;
    let service = PrinterService::new(config, None, None);
    let err = service
        .submit(
            RenderInput::Text("This text is certainly more than 10 rows tall".into()),
            SubmitOptions { render: opts(384), render_only: false },
        )
        .await
        .unwrap_err();
    assert!(matches!(err, printer_core::ServiceError::LimitExceeded(_)) || matches!(err, printer_core::ServiceError::Render(_)));

    let mut config2 = Config::default();
    config2.emulator = true;
    config2.limits.max_paper_mm = 1.0;
    let service2 = PrinterService::new(config2, None, None);
    let err = service2
        .submit(
            RenderInput::Text("Too long for one millimetre".into()),
            SubmitOptions { render: opts(384), render_only: false },
        )
        .await
        .unwrap_err();
    assert!(matches!(err, printer_core::ServiceError::LimitExceeded(_)));

    let config3 = Config::default();
    assert!(!config3.emulator);
    let service3 = PrinterService::new(config3, None, None);
    let err = service3
        .submit(
            RenderInput::Text("No printer".into()),
            SubmitOptions { render: opts(384), render_only: false },
        )
        .await
        .unwrap_err();
    assert!(matches!(err, printer_core::ServiceError::NotConnected(_)));
}

#[tokio::test]
async fn service_pause_cancel_retry_duplicate() {
    let mut config = Config::default();
    config.emulator = true;
    let service = PrinterService::new(config, None, None);
    service.pause();
    let job = service
        .submit(
            RenderInput::Text("Pending job".into()),
            SubmitOptions { render: opts(384), render_only: false },
        )
        .await
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert_eq!(service.get_job(&job.id).unwrap().status, JobStatus::Pending);
    let cancelled = service.cancel(&job.id).unwrap();
    assert_eq!(cancelled.status, JobStatus::Cancelled);
    let retried = service.retry(&job.id).unwrap();
    assert_eq!(retried.status, JobStatus::Pending);
    let dup = service.duplicate(&job.id).unwrap();
    assert_eq!(dup.status, JobStatus::Pending);
    let n = service.cancel_all();
    assert!(n >= 2);
    service.resume();
    // render_only job reaches Ready and is not transmitted
    let (ready, _) = service
        .submit_with_content(
            RenderInput::Text("Render only".into()),
            SubmitOptions { render: opts(384), render_only: true },
        )
        .await
        .unwrap();
    assert_eq!(ready.status, JobStatus::Ready);
}

#[tokio::test]
async fn automation_manual_schedule_interval_file_watch() {
    let dir = tempfile::tempdir().unwrap();
    let watched = dir.path().join("watched.txt");
    std::fs::write(&watched, "hello").unwrap();
    let history_path = dir.path().join("history.json");

    let mut config = Config::default();
    config.emulator = true;
    config.automation.enabled = true;
    let now = chrono::Local::now();
    let hm = now.format("%H:%M").to_string();
    config.automation.rules = vec![
        json!({
            "id": "manual-print",
            "enabled": true,
            "trigger": {"type": "manual"},
            "action": {"type": "print_text", "params": {"text": "Automation manual"}}
        }),
        json!({
            "id": "scheduled",
            "enabled": true,
            "trigger": {"type": "schedule", "time": hm},
            "action": {"type": "print_text", "params": {"text": "Scheduled print"}},
            "max_runs": 5
        }),
        json!({
            "id": "interval-1",
            "enabled": true,
            "trigger": {"type": "interval", "secs": 60},
            "action": {"type": "render_preview", "params": {"text": "Interval preview"}}
        }),
        json!({
            "id": "watch-1",
            "enabled": true,
            "trigger": {"type": "file_watch", "path": watched.to_string_lossy(), "event": "modified"},
            "action": {"type": "render_preview", "params": {"text": "File changed"}}
        }),
    ];
    let service = PrinterService::new(config.clone(), None, None);
    let engine = AutomationEngine::new(service.clone(), &config, Some(history_path.clone()));

    let rec = engine.trigger_manual("manual-print").await.unwrap();
    assert_eq!(rec["success"], true);
    let job_id = rec["job_id"].as_str().unwrap();
    let done = service
        .wait_for_job(&Uuid::parse_str(job_id).unwrap(), std::time::Duration::from_secs(10))
        .await
        .unwrap();
    assert_eq!(done.status, JobStatus::Completed);

    // schedule fires once in the matching minute
    let fired = engine.tick(now).await;
    assert!(fired >= 1, "schedule rule should fire");
    let fired_again = engine.tick(now).await;
    assert_eq!(fired_again, 0);

    // interval: first tick establishes baseline, later tick fires
    let later = now + chrono::Duration::seconds(61);
    engine.tick(later).await;
    let fired_interval = engine.tick(later + chrono::Duration::seconds(61)).await;
    assert!(fired_interval >= 1);

    // file watch fires on first observation and on change
    assert_eq!(engine.watch_tick().await, 1);
    assert_eq!(engine.watch_tick().await, 0);
    std::fs::write(&watched, "hello changed content").unwrap();
    assert_eq!(engine.watch_tick().await, 1);

    let history = engine.history();
    assert!(history.len() >= 5);
    assert!(history_path.exists());
    // reload history from disk
    let reloaded = AutomationEngine::new(service, &config, Some(history_path));
    assert!(reloaded.history().len() >= 5);

    // Disabled engine refuses triggers
    let mut disabled_config = Config::default();
    disabled_config.emulator = true;
    disabled_config.automation.enabled = false;
    let service2 = PrinterService::new(disabled_config.clone(), None, None);
    let disabled = AutomationEngine::new(service2, &disabled_config, None);
    assert!(disabled.trigger_manual("manual-print").await.is_err());
    assert_eq!(disabled.tick(now).await, 0);
    assert_eq!(disabled.watch_tick().await, 0);
}

#[tokio::test]
async fn automation_paper_budget_max_runs_and_quiet_hours() {
    let mut config = Config::default();
    config.emulator = true;
    config.automation.enabled = true;
    config.automation.rules = vec![json!({
        "id": "budget",
        "enabled": true,
        "trigger": {"type": "manual"},
        "action": {"type": "render_preview", "params": {"text": "Preview"}},
        "max_runs": 1,
        "paper_budget_mm": 1000.0,
        "quiet_hours": {"start": "00:00", "end": "23:59"}
    })];
    let service = PrinterService::new(config.clone(), None, None);
    let engine = AutomationEngine::new(service, &config, None);
    // manual bypasses quiet hours
    let first = engine.trigger_manual("budget").await.unwrap();
    assert_eq!(first["success"], true);
    // second run blocked by max_runs
    let second = engine.trigger_manual("budget").await.unwrap();
    assert_eq!(second["success"], false);
    assert!(second["message"].as_str().unwrap().to_lowercase().contains("max_runs"));
}
