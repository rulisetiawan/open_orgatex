mod formatter;

use anyhow::Result;
use clap::Parser;
use da_batch_core::analysis::BatchAnalyzer;
use da_batch_core::application::analyze_batch::AnalyzeBatchUseCase;
use da_batch_core::config::AppConfig;
use da_batch_core::infrastructure::ollama_client::OllamaClient;
use da_batch_core::infrastructure::postgres_repo::PostgresBatchRepository;
use da_batch_core::ports::{AnswerGenerator, BatchDataReader};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Parser, Debug)]
#[command(
    name = "da-batch-ai-analyst",
    about = "Read-only per-batch analyzer in Rust with local Ollama AI"
)]
struct Cli {
    #[arg(short, long)]
    batch: String,

    #[arg(short, long)]
    asset: Option<String>,

    #[arg(short, long)]
    config: Option<PathBuf>,

    #[arg(long, default_value_t = false)]
    no_ai: bool,

    #[arg(long, default_value_t = false)]
    json: bool,

    #[arg(long)]
    save: Option<Option<PathBuf>>,

    #[arg(long)]
    ollama_url: Option<String>,

    #[arg(long)]
    ollama_model: Option<String>,
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();

    let cfg_path = cli
        .config
        .or_else(|| std::env::var("CONFIG_PATH").ok().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("config.yaml"));

    let mut cfg = AppConfig::load(&cfg_path)?;

    if let Some(url) = cli.ollama_url.as_deref() {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            cfg.ollama.url = trimmed.to_string();
            cfg.ollama.urls.clear();
        }
    }
    if let Some(model) = cli.ollama_model.as_deref() {
        let trimmed = model.trim();
        if !trimmed.is_empty() {
            cfg.ollama.model = trimmed.to_string();
        }
    }

    eprintln!(
        "[1/4] Menghubungkan read-only ke PostgreSQL (pt_smm_scada & pt_smm_jetflow)..."
    );
    let repo: Arc<dyn BatchDataReader> = Arc::new(
        PostgresBatchRepository::connect_read_only(
            &cfg.database.scada_url,
            &cfg.database.jetflow_url,
        )
        .await?,
    );

    let llm: Option<Arc<dyn AnswerGenerator>> = if cli.no_ai {
        None
    } else {
        Some(Arc::new(OllamaClient::new(cfg.ollama.clone())))
    };

    let use_case = AnalyzeBatchUseCase::new(repo, BatchAnalyzer::default(), llm);

    eprintln!(
        "[2/4] Mengambil data & menganalisis batch '{}'...",
        cli.batch
    );
    let outcome = use_case
        .execute(cli.batch.trim(), cli.asset.as_deref(), !cli.no_ai)
        .await?;

    let mut report_output = if cli.json {
        if let Some(ai_res) = &outcome.ai_summary {
            let combined = serde_json::json!({
                "facts": outcome.analysis,
                "ai_summary": ai_res.content,
                "model": ai_res.model,
                "ollama_url": ai_res.url,
            });
            serde_json::to_string_pretty(&combined)?
        } else {
            serde_json::to_string_pretty(&outcome.analysis)?
        }
    } else {
        let mut s = formatter::format_cli_report(&outcome.analysis);
        if let Some(ai_res) = &outcome.ai_summary {
            s.push_str("\n\n============================================================\n");
            s.push_str(&format!(
                "KESIMPULAN AI LOKAL (Model: {} @ {})\n",
                ai_res.model, ai_res.url
            ));
            s.push_str("============================================================\n\n");
            s.push_str(&ai_res.content);
            s.push('\n');
        }
        s
    };

    if cli.no_ai {
        eprintln!("[4/4] Mode --no-ai aktif, melewati pemanggilan Ollama.");
    }

    println!("{}", report_output);

    if let Some(maybe_path) = cli.save {
        let out_path = match maybe_path {
            Some(p) => p,
            None => {
                let ext = if cli.json { "json" } else { "md" };
                let safe_batch = cli.batch.replace(['/', '\\', ' '], "_");
                PathBuf::from(format!("reports/batch_{}.{}", safe_batch, ext))
            }
        };
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&out_path, &report_output)?;
        eprintln!("Laporan disimpan ke: {}", out_path.display());
    }

    Ok(())
}
