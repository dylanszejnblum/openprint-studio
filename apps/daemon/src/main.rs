use clap::Parser;
use openprint_daemon::DaemonOptions;
use std::path::PathBuf;

#[derive(Parser, Debug)]
#[command(name = "openprint-daemon", version, about = "OpenPrint local HTTP daemon")]
struct Args {
    #[arg(long)]
    port: Option<u16>,
    #[arg(long)]
    host: Option<String>,
    #[arg(long)]
    config: Option<PathBuf>,
    #[arg(long)]
    emulator: bool,
    #[arg(long)]
    token: Option<String>,
    #[arg(long)]
    remote: bool,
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
    let options = DaemonOptions {
        host: args.host,
        port: args.port,
        config_path: args.config,
        emulator: args.emulator,
        token: args.token,
        remote: args.remote,
        verbose: args.verbose,
    };
    if let Err(e) = openprint_daemon::run(options).await {
        eprintln!("Error: {}", e);
        std::process::exit(1);
    }
}
