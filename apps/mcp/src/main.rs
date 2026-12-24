use clap::Parser;
use openprint_mcp::McpOptions;
use std::path::PathBuf;

#[derive(Parser, Debug)]
#[command(name = "openprint-mcp", version, about = "OpenPrint MCP server (stdio or HTTP)")]
struct Args {
    #[arg(long)]
    config: Option<PathBuf>,
    #[arg(long)]
    emulator: bool,
    #[arg(long)]
    allow_print: bool,
    #[arg(long)]
    daemon_url: Option<String>,
    #[arg(long)]
    token: Option<String>,
    #[arg(long)]
    http: Option<u16>,
    #[arg(long, short = 'v')]
    verbose: bool,
}

#[tokio::main]
async fn main() {
    let args = Args::parse();
    if args.verbose {
        let _ = tracing_subscriber::fmt()
            .with_env_filter("debug")
            .with_writer(std::io::stderr)
            .try_init();
    }
    let options = McpOptions {
        config_path: args.config,
        emulator: args.emulator,
        allow_print: args.allow_print,
        daemon_url: args.daemon_url,
        token: args.token,
        http_port: args.http,
        verbose: args.verbose,
    };
    if let Err(e) = openprint_mcp::run(options).await {
        eprintln!("Error: {}", e);
        std::process::exit(1);
    }
}
