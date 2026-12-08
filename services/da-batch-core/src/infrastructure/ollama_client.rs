use crate::config::OllamaConfig;
use crate::domain::{
    BatchAnalysisContext, LlmEndpointInfo, LlmResponse, RagHit, TranslatedIntent,
};
use crate::ports::{AnswerGenerator, IntentTranslator};
use anyhow::{Context, Result};
use async_trait::async_trait;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::mpsc;

pub struct OllamaClient {
    cfg: OllamaConfig,
}

impl OllamaClient {
    pub fn new(cfg: OllamaConfig) -> Self {
        Self { cfg }
    }
}

#[derive(Debug, Serialize)]
struct OllamaChatRequest {
    model: String,
    messages: Vec<OllamaMessage>,
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    format: Option<String>,
    keep_alive: String,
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
    num_ctx: u32,
    num_predict: i32,
}

#[derive(Debug, Deserialize)]
struct OllamaChatResponse {
    #[serde(default)]
    message: Option<OllamaMessage>,
    #[serde(default)]
    done: bool,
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

pub fn select_model(preferred: &str, available: &[String]) -> Option<String> {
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

async fn probe_single_endpoint(
    client: reqwest::Client,
    base_url: String,
    preferred_model: String,
) -> std::result::Result<LlmEndpointInfo, String> {
    let tags_url = format!("{}/api/tags", base_url.trim_end_matches('/'));
    match client.get(&tags_url).send().await {
        Ok(resp) if resp.status().is_success() => match resp.json::<OllamaTagsResponse>().await {
            Ok(tags) => {
                let available: Vec<String> = tags.models.into_iter().map(|m| m.name).collect();
                if let Some(model) = select_model(&preferred_model, &available) {
                    Ok(LlmEndpointInfo {
                        url: base_url,
                        model,
                    })
                } else {
                    Err(format!("{} (daftar model /api/tags kosong)", base_url))
                }
            }
            Err(e) => Err(format!("{} (gagal parse /api/tags: {})", base_url, e)),
        },
        Ok(resp) => Err(format!("{} (HTTP {})", base_url, resp.status())),
        Err(e) => Err(format!("{} ({})", base_url, e)),
    }
}

async fn resolve_endpoint(cfg: &OllamaConfig) -> Result<LlmEndpointInfo> {
    let candidates = cfg.candidate_urls();
    let probe_timeout = Duration::from_secs(cfg.probe_timeout_sec.max(1));
    let probe_client = reqwest::Client::builder()
        .timeout(probe_timeout)
        .build()
        .context("Failed to build HTTP probe client for Ollama")?;

    let mut set = tokio::task::JoinSet::new();
    for (idx, base_url) in candidates.into_iter().enumerate() {
        let client = probe_client.clone();
        let pref = cfg.model.clone();
        set.spawn(async move { (idx, probe_single_endpoint(client, base_url, pref).await) });
    }

    let mut results = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok(item) = joined {
            results.push(item);
        }
    }
    results.sort_by_key(|(idx, _)| *idx);

    let mut errors = Vec::new();
    for (_, res) in results {
        match res {
            Ok(ep) => return Ok(ep),
            Err(err) => errors.push(err),
        }
    }

    anyhow::bail!(
        "Tidak ada server Ollama yang dapat dijangkau: {}",
        errors.join("; ")
    )
}

fn asset_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b(JF-[A-Z0-9]+-[A-Z0-9]+)\b").expect("valid asset regex"))
}

fn batch_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\bbatch\s+([A-Z0-9_-]{4,16})\b|\b([A-Z]{2,4}[0-9]{2,6})\b")
            .expect("valid batch regex")
    })
}

pub fn parse_intent_fast_path(message: &str) -> Option<TranslatedIntent> {
    let upper = message.to_uppercase();
    let asset_id = asset_regex()
        .captures(&upper)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());

    let batch_no = batch_regex().captures(message).and_then(|c| {
        c.get(1)
            .or_else(|| c.get(2))
            .map(|m| m.as_str().to_uppercase())
    });

    if let Some(batch) = batch_no {
        return Some(TranslatedIntent {
            intent: "analyze_batch".to_string(),
            batch_no: Some(batch),
            asset_id,
            limit: None,
            search_query: message.to_string(),
            used_llm: false,
        });
    }

    let lower = message.to_lowercase();
    if lower.contains("terbaru")
        || lower.contains("terakhir")
        || lower.contains("recent")
        || lower.contains("daftar batch")
        || lower.contains("list batch")
        || (asset_id.is_some() && (lower.contains("status") || lower.contains("mesin")))
    {
        return Some(TranslatedIntent {
            intent: "recent_batches".to_string(),
            batch_no: None,
            asset_id,
            limit: Some(10),
            search_query: message.to_string(),
            used_llm: false,
        });
    }

    if lower.contains("sop")
        || lower.contains("alarm")
        || lower.contains("apa itu")
        || lower.contains("arti")
        || lower.contains("batas")
        || lower.contains("standar")
    {
        return Some(TranslatedIntent {
            intent: "rag_only".to_string(),
            batch_no: None,
            asset_id,
            limit: None,
            search_query: message.to_string(),
            used_llm: false,
        });
    }

    None
}

#[derive(Debug, Deserialize)]
struct LlmIntentRaw {
    #[serde(default = "default_intent_str")]
    intent: String,
    #[serde(default)]
    batch_no: Option<String>,
    #[serde(default)]
    asset_id: Option<String>,
    #[serde(default)]
    limit: Option<i64>,
    #[serde(default)]
    search_query: Option<String>,
}

fn default_intent_str() -> String {
    "rag_only".to_string()
}

#[async_trait]
impl IntentTranslator for OllamaClient {
    async fn translate_intent(&self, message: &str, allow_llm: bool) -> TranslatedIntent {
        if let Some(fast) = parse_intent_fast_path(message) {
            return fast;
        }
        if !allow_llm {
            return TranslatedIntent {
                intent: "rag_only".to_string(),
                batch_no: None,
                asset_id: None,
                limit: None,
                search_query: message.to_string(),
                used_llm: false,
            };
        }

        match self.translate_via_ollama(message).await {
            Ok(parsed) => parsed,
            Err(_) => TranslatedIntent {
                intent: "rag_only".to_string(),
                batch_no: None,
                asset_id: None,
                limit: None,
                search_query: message.to_string(),
                used_llm: false,
            },
        }
    }
}

impl OllamaClient {
    async fn translate_via_ollama(&self, message: &str) -> Result<TranslatedIntent> {
        let ep = resolve_endpoint(&self.cfg).await?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(self.cfg.timeout_sec.min(45)))
            .build()?;

        let sys = r#"Anda penerjemah pertanyaan user dashboard mesin pencelupan kain (Jetflow/SETEX) ke JSON.
Jawab HANYA JSON valid dengan schema:
{"intent":"analyze_batch|recent_batches|rag_only","batch_no":string|null,"asset_id":string|null,"limit":number|null,"search_query":string}
Aturan:
- Jika user menyebut nomor batch tertentu -> intent "analyze_batch", isi batch_no.
- Jika user minta daftar batch terbaru / status mesin -> intent "recent_batches".
- Jika user tanya SOP, arti alarm, aturan umum tanpa batch -> intent "rag_only".
- search_query berisi kata kunci inti untuk mencari dokumen SOP/RAG."#;

        let req_body = OllamaChatRequest {
            model: ep.model,
            messages: vec![
                OllamaMessage {
                    role: "system".to_string(),
                    content: sys.to_string(),
                },
                OllamaMessage {
                    role: "user".to_string(),
                    content: message.to_string(),
                },
            ],
            stream: false,
            format: Some("json".to_string()),
            keep_alive: self.cfg.keep_alive.clone(),
            options: OllamaOptions {
                temperature: 0.0,
                num_ctx: 1536,
                num_predict: 160,
            },
        };

        let endpoint = format!("{}/api/chat", ep.url.trim_end_matches('/'));
        let resp = client.post(&endpoint).json(&req_body).send().await?;
        if !resp.status().is_success() {
            anyhow::bail!("Ollama intent error HTTP {}", resp.status());
        }
        let parsed: OllamaChatResponse = resp.json().await?;
        let raw_json = parsed
            .message
            .map(|m| m.content)
            .unwrap_or_else(|| "{}".to_string());
        let intent_raw: LlmIntentRaw = serde_json::from_str(&raw_json).unwrap_or(LlmIntentRaw {
            intent: "rag_only".to_string(),
            batch_no: None,
            asset_id: None,
            limit: None,
            search_query: Some(message.to_string()),
        });

        Ok(TranslatedIntent {
            intent: intent_raw.intent,
            batch_no: intent_raw.batch_no.filter(|s| !s.trim().is_empty()),
            asset_id: intent_raw.asset_id.filter(|s| !s.trim().is_empty()),
            limit: intent_raw.limit,
            search_query: intent_raw
                .search_query
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| message.to_string()),
            used_llm: true,
        })
    }

    async fn stream_chat(
        &self,
        messages: Vec<OllamaMessage>,
        token_tx: Option<mpsc::Sender<String>>,
    ) -> Result<LlmResponse> {
        let ep = resolve_endpoint(&self.cfg).await?;
        let chunk_timeout = Duration::from_secs(self.cfg.timeout_sec.max(30));
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(self.cfg.probe_timeout_sec.max(5)))
            .build()
            .context("Failed to build HTTP client for Ollama")?;

        let req_body = OllamaChatRequest {
            model: ep.model.clone(),
            messages,
            stream: true,
            format: None,
            keep_alive: self.cfg.keep_alive.clone(),
            options: OllamaOptions {
                temperature: 0.1,
                num_ctx: self.cfg.num_ctx,
                num_predict: self.cfg.num_predict,
            },
        };

        let endpoint = format!("{}/api/chat", ep.url.trim_end_matches('/'));
        let mut resp = tokio::time::timeout(
            chunk_timeout,
            client.post(&endpoint).json(&req_body).send(),
        )
        .await
        .map_err(|_| anyhow::anyhow!("Timeout menunggu respons awal Ollama di {}", endpoint))?
        .with_context(|| format!("Gagal menghubungi Ollama di {}", endpoint))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            anyhow::bail!("Ollama API error ({}): {}", status, body);
        }

        let mut content = String::new();
        let mut line_buf = String::new();

        loop {
            let next_chunk = tokio::time::timeout(chunk_timeout, resp.chunk())
                .await
                .map_err(|_| anyhow::anyhow!("Timeout saat menerima stream token dari {}", endpoint))?
                .context("Gagal membaca stream chunk dari Ollama")?;

            let Some(chunk) = next_chunk else {
                break;
            };

            line_buf.push_str(&String::from_utf8_lossy(&chunk));

            while let Some(pos) = line_buf.find('\n') {
                let line = line_buf[..pos].trim().to_string();
                line_buf.drain(..=pos);
                if line.is_empty() {
                    continue;
                }
                if let Ok(parsed) = serde_json::from_str::<OllamaChatResponse>(&line) {
                    if let Some(msg) = parsed.message {
                        if !msg.content.is_empty() {
                            content.push_str(&msg.content);
                            if let Some(ref tx) = token_tx {
                                let _ = tx.send(msg.content).await;
                            }
                        }
                    }
                    if parsed.done {
                        return Ok(LlmResponse {
                            content,
                            url: ep.url,
                            model: ep.model,
                        });
                    }
                }
            }
        }

        let trailing = line_buf.trim();
        if !trailing.is_empty() {
            if let Ok(parsed) = serde_json::from_str::<OllamaChatResponse>(trailing) {
                if let Some(msg) = parsed.message {
                    if !msg.content.is_empty() {
                        content.push_str(&msg.content);
                        if let Some(ref tx) = token_tx {
                            let _ = tx.send(msg.content).await;
                        }
                    }
                }
            }
        }

        Ok(LlmResponse {
            content,
            url: ep.url,
            model: ep.model,
        })
    }
}

#[async_trait]
impl AnswerGenerator for OllamaClient {
    async fn probe_endpoint(&self) -> Result<LlmEndpointInfo> {
        resolve_endpoint(&self.cfg).await
    }

    async fn generate_batch_summary(&self, ctx: &BatchAnalysisContext) -> Result<LlmResponse> {
        let context_json =
            serde_json::to_string(ctx).context("Failed to serialize BatchAnalysisContext")?;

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

        self.stream_chat(
            vec![
                OllamaMessage {
                    role: "system".to_string(),
                    content: system_prompt.to_string(),
                },
                OllamaMessage {
                    role: "user".to_string(),
                    content: user_prompt,
                },
            ],
            None,
        )
        .await
    }

    async fn generate_chat_answer(
        &self,
        user_message: &str,
        facts_summary: &str,
        rag_hits: &[RagHit],
        token_tx: Option<mpsc::Sender<String>>,
    ) -> Result<LlmResponse> {
        let mut rag_block = String::new();
        if rag_hits.is_empty() {
            rag_block.push_str("Tidak ada dokumen referensi RAG yang cocok.");
        } else {
            for (i, hit) in rag_hits.iter().enumerate() {
                rag_block.push_str(&format!(
                    "[Ref {} | {} - {}]\n{}\n\n",
                    i + 1,
                    hit.doc_name,
                    hit.section,
                    hit.content
                ));
            }
        }

        let system_prompt = r#"Anda asisten dashboard pabrik pencelupan kain (mesin Jetflow / SETEX).
Tugas Anda menjawab pertanyaan user dalam Bahasa Indonesia yang jelas dan ringkas berdasarkan:
1) FAKTA NUMERIK hasil hitungan Rust dari database (100% akurat).
2) REFERENSI SOP / RAG internal pabrik.

ATURAN KETAT:
- DILARANG mengarang atau menghitung ulang angka. Salin angka persis dari FAKTA NUMERIK.
- Jika data tidak tersedia, katakan belum tersedia.
- Gunakan REFERENSI SOP/RAG untuk menjelaskan penyebab teknis dan rekomendasi tindakan, dan sebutkan sumber referensinya jika relevan.
- Jangan menyebut "kelembaban" (ini proses pencelupan kain: suhu °C, air Liter, steam kg, listrik kWh)."#;

        let user_prompt = format!(
            "PERTANYAAN USER:\n{}\n\nFAKTA NUMERIK (HASIL RUST):\n{}\n\nREFERENSI SOP / RAG:\n{}",
            user_message, facts_summary, rag_block
        );

        self.stream_chat(
            vec![
                OllamaMessage {
                    role: "system".to_string(),
                    content: system_prompt.to_string(),
                },
                OllamaMessage {
                    role: "user".to_string(),
                    content: user_prompt,
                },
            ],
            token_tx,
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn select_model_prefers_exact_match() {
        let available = vec!["qwen2.5:7b".to_string(), "llama3.2:3b".to_string()];
        assert_eq!(
            select_model("llama3.2:3b", &available).as_deref(),
            Some("llama3.2:3b")
        );
    }

    #[test]
    fn fast_path_extracts_batch_and_asset() {
        let parsed = parse_intent_fast_path("Kenapa batch PKX279 di mesin JF-LE-09 airnya boros?")
            .expect("should match fast path");
        assert_eq!(parsed.intent, "analyze_batch");
        assert_eq!(parsed.batch_no.as_deref(), Some("PKX279"));
        assert_eq!(parsed.asset_id.as_deref(), Some("JF-LE-09"));
    }
}
