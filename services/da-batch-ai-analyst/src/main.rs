mod analyzer;
mod config;
mod db;
mod llm;

use anyhow::Result;
use clap::Parser;
use std::fs;
use std::path::PathBuf;

#[derive(Parser, Debug)]
#[command(
    name = "da-batch-ai-analyst",
    about = "Read-only per-batch analyzer in Rust with local Ollama AI"
)]
struct Cli {
    /// Nomor batch (batch_no atau batch_ref_no) yang ingin dianalisis
    #[arg(short, long)]
    batch: String,

    /// Filter opsional asset_id (misal: JF-LB-01)
    #[arg(short, long)]
    asset: Option<String>,

    /// Path ke file config.yaml
    #[arg(short, long)]
    config: Option<PathBuf>,

    /// Hanya tampilkan hasil hitungan Rust tanpa memanggil AI lokal (Ollama)
    #[arg(long, default_value_t = false)]
    no_ai: bool,

    /// Tampilkan output dalam format JSON terstruktur
    #[arg(long, default_value_t = false)]
    json: bool,

    /// Simpan laporan ke folder reports/ (atau path tertentu)
    #[arg(long)]
    save: Option<Option<PathBuf>>,

    /// Override URL server Ollama (misal: http://192.168.100.82:11434)
    #[arg(long)]
    ollama_url: Option<String>,

    /// Override model Ollama (atau "auto" untuk pilih otomatis dari /api/tags)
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

    let mut cfg = config::AppConfig::load(&cfg_path)?;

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
    let scada_pool = db::connect_read_only(&cfg.database.scada_url, "pt_smm_scada").await?;
    let jetflow_pool = db::connect_read_only(&cfg.database.jetflow_url, "pt_smm_jetflow").await?;

    eprintln!("[2/4] Mengambil data mentah untuk batch '{}'...", cli.batch);
    let raw = db::fetch_batch_data(
        &scada_pool,
        &jetflow_pool,
        cli.batch.trim(),
        cli.asset.as_deref(),
    )
    .await?;

    if raw.process_run.is_none()
        && raw.telemetry_samples.is_empty()
        && raw.cyclic_records.is_empty()
        && raw.iw_records.is_empty()
        && raw.consumptions.is_empty()
        && raw.header.is_none()
    {
        anyhow::bail!(
            "Data untuk batch '{}' tidak ditemukan di pt_smm_scada maupun pt_smm_jetflow.",
            cli.batch
        );
    }

    eprintln!("[3/4] Menghitung metrik SP vs PV, selisih waktu, air, dan anomali...");
    let analysis = analyzer::analyze_batch(cli.batch.trim(), &raw);

    let mut report_output = String::new();

    if cli.json {
        report_output.push_str(&serde_json::to_string_pretty(&analysis)?);
    } else {
        report_output.push_str(&format_rust_facts(&analysis));
    }

    if !cli.no_ai {
        eprintln!(
            "[4/4] Memilih server Ollama secara dinamis (kandidat: {})...",
            cfg.ollama.candidate_urls().join(", ")
        );
        let ai_res = llm::summarize_with_ollama(&cfg.ollama, &analysis).await?;
        if !cli.json {
            report_output.push_str("\n\n============================================================\n");
            report_output.push_str(&format!(
                "KESIMPULAN AI LOKAL (Model: {} @ {})\n",
                ai_res.model, ai_res.url
            ));
            report_output.push_str("============================================================\n\n");
            report_output.push_str(&ai_res.content);
            report_output.push('\n');
        } else {
            let combined = serde_json::json!({
                "facts": analysis,
                "ai_summary": ai_res.content,
                "model": ai_res.model,
                "ollama_url": ai_res.url,
            });
            report_output = serde_json::to_string_pretty(&combined)?;
        }
    } else {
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

fn opt_f64(v: Option<f64>, unit: &str) -> String {
    match v {
        Some(x) => format!("{:.2}{}", x, unit),
        None => "-".to_string(),
    }
}

fn format_rust_facts(ctx: &analyzer::BatchAnalysisContext) -> String {
    let mut s = String::new();
    s.push_str("============================================================\n");
    s.push_str(&format!("ANALISIS BATCH: {}\n", ctx.batch_query));
    s.push_str("============================================================\n");
    s.push_str(&format!(
        "Asset / Mesin : {} | Status: {} | Progress: {}\n",
        ctx.metadata.asset_id.as_deref().unwrap_or("-"),
        ctx.metadata.run_status.as_deref().unwrap_or("-"),
        opt_f64(ctx.metadata.progress_percent, "%"),
    ));
    s.push_str(&format!(
        "Recipe        : {} | Customer: {} | Fabric: {}\n",
        ctx.metadata.recipe_code.as_deref().unwrap_or("-"),
        ctx.metadata.customer.as_deref().unwrap_or("-"),
        ctx.metadata.fabric_type.as_deref().unwrap_or("-"),
    ));
    s.push_str(&format!(
        "Payload JSON  : total_steps={:?}, current_step={:?}, repeats={}, interventions={}, overrides={}\n",
        ctx.payload_json_summary.total_steps,
        ctx.payload_json_summary.current_step,
        ctx.payload_json_summary.total_step_repeats,
        ctx.payload_json_summary.intervention_count,
        ctx.payload_json_summary.setpoint_overrides_count,
    ));
    s.push_str(&format!(
        "\n--- Setpoint vs Actual (Sumber: {}) ---\n",
        ctx.setpoint_vs_actual.data_source
    ));
    s.push_str(&format!(
        "Titik Kurva   : {} | Avg SP: {} | Avg PV: {}\n",
        ctx.setpoint_vs_actual.total_cyclic_points,
        opt_f64(ctx.setpoint_vs_actual.avg_temp_sp_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.avg_temp_pv_c, " °C"),
    ));
    s.push_str(&format!(
        "Deviasi Suhu  : Avg |PV-SP|={} | Max={} | Overshoot={} | Undershoot={}\n",
        opt_f64(ctx.setpoint_vs_actual.avg_abs_deviation_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_abs_deviation_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_overshoot_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_undershoot_c, " °C"),
    ));
    s.push_str(&format!(
        "Di Luar Tol   : {} titik ({}) | Selisih Sensor T1-T2: {}\n",
        ctx.setpoint_vs_actual.out_of_tolerance_points,
        opt_f64(ctx.setpoint_vs_actual.out_of_tolerance_percent, "%"),
        opt_f64(ctx.setpoint_vs_actual.avg_sensor_diff_t1_t2_c, " °C"),
    ));
    s.push_str("\n--- Perbedaan Waktu & Penyebab ---\n");
    s.push_str(&format!(
        "Durasi Aktual : Kurva={} | SCADA Run={} | Runtime={}\n",
        opt_f64(ctx.time_analysis.actual_curve_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.scada_run_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.consumption_runtime_min, " mnt"),
    ));
    s.push_str(&format!(
        "Est. Resep    : {} | Selisih (Aktual - Resep): {}\n",
        opt_f64(ctx.time_analysis.estimated_recipe_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.time_diff_actual_vs_recipe_min, " mnt"),
    ));
    s.push_str(&format!(
        "Intervensi    : {} | Alarm: {} (total durasi {:.2} mnt)\n",
        ctx.time_analysis.total_interventions,
        ctx.time_analysis.total_alarms,
        ctx.time_analysis.total_alarm_duration_min,
    ));
    if !ctx.payload_json_summary.embedded_interventions.is_empty() {
        for iv in &ctx.payload_json_summary.embedded_interventions {
            s.push_str(&format!("  * {}\n", iv));
        }
    }
    if !ctx.time_analysis.top_step_overruns.is_empty() {
        s.push_str("Step Molor    :\n");
        for ov in &ctx.time_analysis.top_step_overruns {
            let cmt = ov
                .comment
                .as_deref()
                .map(|c| format!(" [{}]", c))
                .unwrap_or_default();
            s.push_str(&format!(
                "  * Step {} ({}{}): rencana {:.0} mnt -> aktual {:.0} mnt (+{:.0} mnt)\n",
                ov.step_no, ov.step_name, cmt, ov.planned_min, ov.actual_min, ov.diff_min
            ));
        }
    }
    s.push_str("\n--- Konsumsi Air & Utilitas ---\n");
    s.push_str(&format!(
        "Air Aktual    : DB={} | Payload Summary={} | Flowmeter (COUNTER_PV)={} | Tank Fill (QUANTITY_L_PV)={}\n",
        opt_f64(ctx.water_consumption.actual_water_db_liters, " L"),
        opt_f64(ctx.water_consumption.actual_water_payload_liters, " L"),
        opt_f64(ctx.water_consumption.actual_water_flowmeter_liters, " L"),
        opt_f64(ctx.water_consumption.main_tank_fill_total_liters, " L"),
    ));
    s.push_str(&format!(
        "Target Air    : Resep (Sum Step)={} | Header (1x Bath)={} | Teoritis (Berat*LR)={} | Selisih={} ({})\n",
        opt_f64(ctx.water_consumption.target_water_recipe_steps_liters, " L"),
        opt_f64(ctx.water_consumption.target_water_header_liters, " L"),
        opt_f64(ctx.water_consumption.theoretical_water_from_lr_liters, " L"),
        opt_f64(ctx.water_consumption.diff_liters, " L"),
        opt_f64(ctx.water_consumption.diff_percent, "%"),
    ));
    s.push_str(&format!(
        "Air/kg Kain   : {} | Listrik: {} | Steam: {}\n",
        opt_f64(ctx.water_consumption.water_per_kg_fabric, " L/kg"),
        opt_f64(ctx.water_consumption.power_kwh, " kWh"),
        opt_f64(ctx.water_consumption.steam_kg, " kg"),
    ));
    s.push_str("\n--- Data Bermasalah ---\n");
    if ctx.problematic_data.is_empty() {
        s.push_str("Tidak ada anomali signifikan terdeteksi.\n");
    } else {
        for (i, p) in ctx.problematic_data.iter().enumerate() {
            s.push_str(&format!(
                "{}. [{}][{}] {} (Target: {} | Aktual: {})\n",
                i + 1,
                p.severity,
                p.category,
                p.description,
                p.expected_or_baseline,
                p.actual_observed
            ));
        }
    }
    s
}
