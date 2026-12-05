use crate::analyzer::BatchAnalysisContext;
use crate::config::OllamaConfig;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Serialize)]
struct OllamaChatRequest {
    model: String,
    messages: Vec<OllamaMessage>,
    stream: bool,
    options: OllamaOptions,
}

#[derive(Debug, Serialize, Deserialize)]
struct OllamaMessage {
    role: String,
    content: String,
}

#[derive(Debug, Serialize)]
struct OllamaOptions {
    temperature: f32,
}

#[derive(Debug, Deserialize)]
struct OllamaChatResponse {
    message: OllamaMessage,
}

pub async fn summarize_with_ollama(
    cfg: &OllamaConfig,
    ctx: &BatchAnalysisContext,
) -> Result<String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(cfg.timeout_sec))
        .build()
        .context("Failed to build HTTP client for Ollama")?;

    let context_json =
        serde_json::to_string_pretty(ctx).context("Failed to serialize BatchAnalysisContext")?;

    let system_prompt = r#"Anda adalah engineer proses pencelupan kain (mesin Jetflow / SETEX).
Tugas Anda menyimpulkan data JSON untuk SATU batch pencelupan kain dalam Bahasa Indonesia.

ATURAN KETAT:
1. Ini adalah proses PENCELUPAN KAIN (suhu °C, air Liter, steam kg, listrik kWh) — BUKAN kelembaban. Dilarang menyebut "kelembaban".
2. JANGAN mengarang angka. Salin angka persis dari JSON. Jika nilai null atau 0, katakan data belum tersedia.
3. Jika `diff_percent` air > 15% (misal +254%), nyatakan dengan tegas bahwa konsumsi air BOROS / MELEBIHI TARGET, bukan "mencapai target".
4. Jika ada item di `problematic_data`, wajib jelaskan masalah tersebut.
5. Di bagian "Analisis Perbedaan Waktu & Penyebabnya", wajib sebutkan step apa saja yang di-skip (dari `embedded_interventions`) serta step yang paling molor (dari `top_step_overruns`).
6. Format output wajib 5 bagian singkat:
   ### 1. Ringkasan Batch & `payload_json`
   ### 2. Perbandingan Setpoint vs Actual (Suhu)
   ### 3. Analisis Perbedaan Waktu & Penyebabnya
   ### 4. Kesimpulan Konsumsi Air
   ### 5. Perbandingan Data Bermasalah & Rekomendasi"#;

    let user_prompt = format!(
        "Analisis batch `{}` berdasarkan data JSON berikut:\n\n```json\n{}\n```",
        ctx.batch_query, context_json
    );

    let req_body = OllamaChatRequest {
        model: cfg.model.clone(),
        messages: vec![
            OllamaMessage {
                role: "system".to_string(),
                content: system_prompt.to_string(),
            },
            OllamaMessage {
                role: "user".to_string(),
                content: user_prompt,
            },
        ],
        stream: false,
        options: OllamaOptions { temperature: 0.1 },
    };

    let endpoint = format!("{}/api/chat", cfg.url.trim_end_matches('/'));
    let resp = client
        .post(&endpoint)
        .json(&req_body)
        .send()
        .await
        .with_context(|| {
            format!(
                "Gagal menghubungi Ollama di {}. Pastikan Ollama berjalan di host.",
                endpoint
            )
        })?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        anyhow::bail!("Ollama API error ({}): {}", status, body);
    }

    let parsed: OllamaChatResponse = resp
        .json()
        .await
        .context("Failed to parse Ollama JSON response")?;

    Ok(parsed.message.content)
}
