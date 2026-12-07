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

#[derive(Debug, Deserialize)]
struct OllamaTagsResponse {
    #[serde(default)]
    models: Vec<OllamaTagModel>,
}

#[derive(Debug, Deserialize)]
struct OllamaTagModel {
    name: String,
}

#[derive(Debug, Clone)]
pub struct OllamaSummaryResult {
    pub content: String,
    pub url: String,
    pub model: String,
}

fn select_model(preferred: &str, available: &[String]) -> Option<String> {
    if available.is_empty() {
        return None;
    }

    let pref = preferred.trim();
    if pref.is_empty() || pref.eq_ignore_ascii_case("auto") {
        return Some(available[0].clone());
    }

    if let Some(exact) = available.iter().find(|m| m.as_str() == pref) {
        return Some(exact.clone());
    }

    if !pref.contains(':') {
        let with_latest = format!("{}:latest", pref);
        if let Some(matched) = available.iter().find(|m| m.as_str() == with_latest) {
            return Some(matched.clone());
        }
    }

    Some(available[0].clone())
}

async fn resolve_ollama_endpoint(cfg: &OllamaConfig) -> Result<(String, String)> {
    let candidates = cfg.candidate_urls();
    let probe_timeout = Duration::from_secs(cfg.probe_timeout_sec.max(1));
    let probe_client = reqwest::Client::builder()
        .timeout(probe_timeout)
        .build()
        .context("Failed to build HTTP probe client for Ollama")?;

    let mut errors = Vec::new();

    for base_url in &candidates {
        let tags_url = format!("{}/api/tags", base_url.trim_end_matches('/'));
        match probe_client.get(&tags_url).send().await {
            Ok(resp) if resp.status().is_success() => {
                match resp.json::<OllamaTagsResponse>().await {
                    Ok(tags) => {
                        let available: Vec<String> =
                            tags.models.into_iter().map(|m| m.name).collect();
                        if let Some(chosen_model) = select_model(&cfg.model, &available) {
                            if !cfg.model.trim().is_empty()
                                && !cfg.model.trim().eq_ignore_ascii_case("auto")
                                && chosen_model != cfg.model.trim()
                            {
                                eprintln!(
                                    "[4/4] Model '{}' tidak ditemukan di {}, beralih ke '{}' (tersedia: {}).",
                                    cfg.model.trim(),
                                    base_url,
                                    chosen_model,
                                    available.join(", ")
                                );
                            }
                            return Ok((base_url.clone(), chosen_model));
                        } else {
                            errors.push(format!(
                                "{} (terhubung, tetapi daftar model /api/tags kosong)",
                                base_url
                            ));
                        }
                    }
                    Err(e) => {
                        errors.push(format!("{} (gagal parse /api/tags: {})", base_url, e));
                    }
                }
            }
            Ok(resp) => {
                errors.push(format!("{} (HTTP {})", base_url, resp.status()));
            }
            Err(e) => {
                errors.push(format!("{} ({})", base_url, e));
            }
        }
    }

    anyhow::bail!(
        "Tidak ada server Ollama yang dapat dijangkau. Kandidat yang dicoba: {}",
        errors.join("; ")
    )
}

pub async fn summarize_with_ollama(
    cfg: &OllamaConfig,
    ctx: &BatchAnalysisContext,
) -> Result<OllamaSummaryResult> {
    let (resolved_url, resolved_model) = resolve_ollama_endpoint(cfg).await?;
    eprintln!(
        "[4/4] Menggunakan Ollama di {} (model: {})...",
        resolved_url, resolved_model
    );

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
        model: resolved_model.clone(),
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

    let endpoint = format!("{}/api/chat", resolved_url.trim_end_matches('/'));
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

    Ok(OllamaSummaryResult {
        content: parsed.message.content,
        url: resolved_url,
        model: resolved_model,
    })
}

#[cfg(test)]
mod tests {
    use super::select_model;

    #[test]
    fn select_model_prefers_exact_match() {
        let available = vec!["qwen2.5:7b".to_string(), "llama3.2:3b".to_string()];
        assert_eq!(
            select_model("llama3.2:3b", &available).as_deref(),
            Some("llama3.2:3b")
        );
    }

    #[test]
    fn select_model_falls_back_to_first_available() {
        let available = vec!["qwen2.5:7b".to_string(), "llama3.1:8b".to_string()];
        assert_eq!(
            select_model("llama3.2:3b", &available).as_deref(),
            Some("qwen2.5:7b")
        );
        assert_eq!(
            select_model("auto", &available).as_deref(),
            Some("qwen2.5:7b")
        );
    }

    #[test]
    fn select_model_returns_none_when_empty() {
        assert_eq!(select_model("llama3.2:3b", &[]), None);
    }
}
