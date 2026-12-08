use super::formatter::{format_batch_facts_compact, format_fallback_answer};
use crate::analysis::BatchAnalyzer;
use crate::domain::{RagHit, TranslatedIntent};
use crate::ports::{
    AnswerGenerator, BatchDataReader, IntentTranslator, KnowledgeRetriever, RecentBatchReader,
};
use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::mpsc;
use tracing::warn;

#[derive(Debug, Clone)]
pub struct ChatCommand {
    pub message: String,
    pub batch_no: Option<String>,
    pub asset_id: Option<String>,
    pub use_llm: bool,
}

#[derive(Debug, Clone)]
pub struct PipelineContext {
    pub intent: TranslatedIntent,
    pub facts_text: String,
    pub facts_json: Option<Value>,
    pub references: Vec<RagHit>,
}

#[derive(Debug, Serialize)]
pub struct TimingBreakdown {
    pub intent_ms: u128,
    pub db_and_rag_ms: u128,
    pub llm_ms: u128,
    pub total_ms: u128,
}

#[derive(Debug, Serialize)]
pub struct ChatOutcome {
    pub answer: String,
    pub intent: TranslatedIntent,
    pub facts_text: String,
    pub facts: Option<Value>,
    pub references: Vec<RagHit>,
    pub model: Option<String>,
    pub ollama_url: Option<String>,
    pub used_llm_fallback: bool,
    pub timing_ms: TimingBreakdown,
}

pub struct ChatService {
    batch_reader: Arc<dyn BatchDataReader>,
    recent_reader: Arc<dyn RecentBatchReader>,
    retriever: Arc<dyn KnowledgeRetriever>,
    translator: Arc<dyn IntentTranslator>,
    generator: Arc<dyn AnswerGenerator>,
    analyzer: BatchAnalyzer,
    rag_top_k: usize,
}

impl ChatService {
    pub fn new(
        batch_reader: Arc<dyn BatchDataReader>,
        recent_reader: Arc<dyn RecentBatchReader>,
        retriever: Arc<dyn KnowledgeRetriever>,
        translator: Arc<dyn IntentTranslator>,
        generator: Arc<dyn AnswerGenerator>,
        analyzer: BatchAnalyzer,
        rag_top_k: usize,
    ) -> Self {
        Self {
            batch_reader,
            recent_reader,
            retriever,
            translator,
            generator,
            analyzer,
            rag_top_k,
        }
    }

    pub async fn resolve_intent(&self, cmd: &ChatCommand) -> TranslatedIntent {
        let mut intent = self
            .translator
            .translate_intent(&cmd.message, cmd.use_llm)
            .await;

        if let Some(ref b) = cmd.batch_no {
            let trimmed = b.trim();
            if !trimmed.is_empty() {
                intent.intent = "analyze_batch".to_string();
                intent.batch_no = Some(trimmed.to_uppercase());
            }
        }
        if let Some(ref a) = cmd.asset_id {
            let trimmed = a.trim();
            if !trimmed.is_empty() {
                intent.asset_id = Some(trimmed.to_uppercase());
            }
        }
        intent
    }

    pub async fn gather_context(&self, intent: &TranslatedIntent) -> Result<PipelineContext> {
        let top_k = self.rag_top_k;
        let retriever = Arc::clone(&self.retriever);
        let query = intent.search_query.clone();

        let rag_fut = tokio::task::spawn_blocking(move || retriever.search(&query, top_k));

        if intent.intent == "analyze_batch" {
            if let Some(ref batch_no) = intent.batch_no {
                let db_fut = self
                    .batch_reader
                    .fetch_batch_data(batch_no.trim(), intent.asset_id.as_deref());
                let (raw_res, rag_res) = tokio::join!(db_fut, rag_fut);
                let raw = raw_res?;
                let mut hits = rag_res.unwrap_or_default();

                if raw.is_empty() {
                    return Ok(PipelineContext {
                        intent: intent.clone(),
                        facts_text: format!(
                            "Data untuk batch '{}' tidak ditemukan di database.",
                            batch_no
                        ),
                        facts_json: None,
                        references: hits,
                    });
                }

                let analysis = self.analyzer.analyze(batch_no.trim(), &raw);
                let facts_text = format_batch_facts_compact(&analysis);
                let facts_json = serde_json::to_value(&analysis).ok();

                let mut extra_terms = Vec::new();
                for p in &analysis.problematic_data {
                    extra_terms.push(p.category.clone());
                }
                for iv in &analysis.payload_json_summary.embedded_interventions {
                    if iv.contains("1916") {
                        extra_terms.push("alarm 1916 STEP_SKIP_FORWARD".to_string());
                    }
                }
                if !extra_terms.is_empty() {
                    let extra_hits = self.retriever.search(&extra_terms.join(" "), top_k);
                    merge_unique_hits(&mut hits, extra_hits, top_k);
                }

                return Ok(PipelineContext {
                    intent: intent.clone(),
                    facts_text,
                    facts_json,
                    references: hits,
                });
            }
        }

        if intent.intent == "recent_batches" {
            let db_fut = self
                .recent_reader
                .fetch_recent_batches(intent.asset_id.as_deref(), intent.limit.unwrap_or(10));
            let (rows_res, rag_res) = tokio::join!(db_fut, rag_fut);
            let rows = rows_res?;
            let hits = rag_res.unwrap_or_default();

            let mut text = format!("Daftar {} batch terbaru:\n", rows.len());
            for r in &rows {
                text.push_str(&format!(
                    "- {} | Mesin: {} | Recipe: {} | Status: {} | Progress: {:.1}%\n",
                    r.batch_no,
                    r.asset_id,
                    r.recipe_code.as_deref().unwrap_or("-"),
                    r.run_status.as_deref().unwrap_or("-"),
                    r.progress_percent.unwrap_or(0.0),
                ));
            }

            return Ok(PipelineContext {
                intent: intent.clone(),
                facts_text: text,
                facts_json: serde_json::to_value(&rows).ok(),
                references: hits,
            });
        }

        let hits = rag_fut.await.unwrap_or_default();
        Ok(PipelineContext {
            intent: intent.clone(),
            facts_text: "Tidak ada query database batch spesifik; menjawab berdasarkan dokumen SOP/RAG internal.".to_string(),
            facts_json: None,
            references: hits,
        })
    }

    pub async fn handle_chat(&self, cmd: ChatCommand) -> Result<ChatOutcome> {
        let total_start = Instant::now();

        let t_intent = Instant::now();
        let intent = self.resolve_intent(&cmd).await;
        let intent_ms = t_intent.elapsed().as_millis();

        let t_data = Instant::now();
        let ctx = self.gather_context(&intent).await?;
        let db_and_rag_ms = t_data.elapsed().as_millis();

        let t_llm = Instant::now();
        let mut model = None;
        let mut ollama_url = None;
        let mut used_llm_fallback = false;

        let answer = if cmd.use_llm {
            match self
                .generator
                .generate_chat_answer(&cmd.message, &ctx.facts_text, &ctx.references, None)
                .await
            {
                Ok(ans) => {
                    model = Some(ans.model);
                    ollama_url = Some(ans.url);
                    ans.content
                }
                Err(e) => {
                    warn!("LLM gagal/timeout, fallback ke fakta Rust + RAG: {}", e);
                    used_llm_fallback = true;
                    format_fallback_answer(&ctx.facts_text, &ctx.references)
                }
            }
        } else {
            format_fallback_answer(&ctx.facts_text, &ctx.references)
        };
        let llm_ms = t_llm.elapsed().as_millis();

        Ok(ChatOutcome {
            answer,
            intent: ctx.intent,
            facts_text: ctx.facts_text,
            facts: ctx.facts_json,
            references: ctx.references,
            model,
            ollama_url,
            used_llm_fallback,
            timing_ms: TimingBreakdown {
                intent_ms,
                db_and_rag_ms,
                llm_ms,
                total_ms: total_start.elapsed().as_millis(),
            },
        })
    }

    pub async fn synthesize_stream(
        &self,
        user_message: &str,
        ctx: &PipelineContext,
        token_tx: mpsc::Sender<String>,
    ) -> Result<(String, String)> {
        let ans = self
            .generator
            .generate_chat_answer(
                user_message,
                &ctx.facts_text,
                &ctx.references,
                Some(token_tx),
            )
            .await?;
        Ok((ans.model, ans.url))
    }
}

fn merge_unique_hits(base: &mut Vec<RagHit>, extra: Vec<RagHit>, max_len: usize) {
    let mut seen: HashSet<(String, String)> = base
        .iter()
        .map(|h| (h.doc_name.clone(), h.section.clone()))
        .collect();
    for h in extra {
        if seen.insert((h.doc_name.clone(), h.section.clone())) {
            base.push(h);
        }
    }
    base.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    base.truncate(max_len);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{
        BatchAnalysisContext, LlmEndpointInfo, LlmResponse, RawBatchData, RecentBatchRow,
        ScadaBatchProcessRun,
    };
    use async_trait::async_trait;

    struct MockBatchReader;
    #[async_trait]
    impl BatchDataReader for MockBatchReader {
        async fn fetch_batch_data(&self, batch: &str, _: Option<&str>) -> Result<RawBatchData> {
            Ok(RawBatchData {
                process_run: Some(ScadaBatchProcessRun {
                    asset_id: "JF-LE-09".to_string(),
                    batch_no: batch.to_string(),
                    batch_ref: None,
                    recipe_code: Some("TEST".to_string()),
                    run_status: Some("COMPLETED".to_string()),
                    started_at: None,
                    ended_at: None,
                    updated_at: None,
                    progress_percent: Some(100.0),
                    payload_json: None,
                }),
                ..Default::default()
            })
        }
    }

    struct MockRecentReader;
    #[async_trait]
    impl RecentBatchReader for MockRecentReader {
        async fn fetch_recent_batches(&self, _: Option<&str>, _: i64) -> Result<Vec<RecentBatchRow>> {
            Ok(vec![])
        }
    }

    struct MockRetriever;
    impl KnowledgeRetriever for MockRetriever {
        fn search(&self, _: &str, _: usize) -> Vec<RagHit> {
            vec![RagHit {
                doc_name: "sop.md".to_string(),
                section: "Alarm 1916".to_string(),
                score: 3.5,
                content: "Skip step manual oleh operator.".to_string(),
            }]
        }
    }

    struct MockTranslator;
    #[async_trait]
    impl IntentTranslator for MockTranslator {
        async fn translate_intent(&self, msg: &str, _: bool) -> TranslatedIntent {
            TranslatedIntent {
                intent: "analyze_batch".to_string(),
                batch_no: Some("PKX279".to_string()),
                asset_id: None,
                limit: None,
                search_query: msg.to_string(),
                used_llm: false,
            }
        }
    }

    struct MockGenerator;
    #[async_trait]
    impl AnswerGenerator for MockGenerator {
        async fn probe_endpoint(&self) -> Result<LlmEndpointInfo> {
            Ok(LlmEndpointInfo {
                url: "http://mock".to_string(),
                model: "mock-1b".to_string(),
            })
        }
        async fn generate_batch_summary(&self, _: &BatchAnalysisContext) -> Result<LlmResponse> {
            Ok(LlmResponse {
                content: "summary".to_string(),
                url: "http://mock".to_string(),
                model: "mock-1b".to_string(),
            })
        }
        async fn generate_chat_answer(
            &self,
            _: &str,
            facts: &str,
            refs: &[RagHit],
            _: Option<mpsc::Sender<String>>,
        ) -> Result<LlmResponse> {
            Ok(LlmResponse {
                content: format!("OK: {} refs, facts_len={}", refs.len(), facts.len()),
                url: "http://mock".to_string(),
                model: "mock-1b".to_string(),
            })
        }
    }

    #[tokio::test]
    async fn chat_service_works_with_mock_ports() {
        let svc = ChatService::new(
            Arc::new(MockBatchReader),
            Arc::new(MockRecentReader),
            Arc::new(MockRetriever),
            Arc::new(MockTranslator),
            Arc::new(MockGenerator),
            BatchAnalyzer::default(),
            4,
        );

        let out = svc
            .handle_chat(ChatCommand {
                message: "Cek PKX279".to_string(),
                batch_no: None,
                asset_id: None,
                use_llm: true,
            })
            .await
            .expect("mock chat should succeed");

        assert!(out.answer.starts_with("OK: 1 refs"));
        assert!(!out.used_llm_fallback);
        assert_eq!(out.model.as_deref(), Some("mock-1b"));
    }
}
