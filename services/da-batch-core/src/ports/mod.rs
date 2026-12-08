use crate::domain::{
    BatchAnalysisContext, LlmEndpointInfo, LlmResponse, ProblematicComparison, RagDocSummary,
    RagHit, RawBatchData, RecentBatchRow, TranslatedIntent,
};
use anyhow::Result;
use async_trait::async_trait;
use tokio::sync::mpsc;

/// ISP: Reader khusus untuk mengambil data mentah satu batch.
#[async_trait]
pub trait BatchDataReader: Send + Sync {
    async fn fetch_batch_data(
        &self,
        batch_query: &str,
        asset_filter: Option<&str>,
    ) -> Result<RawBatchData>;
}

/// ISP: Reader khusus untuk daftar batch terbaru / status mesin.
#[async_trait]
pub trait RecentBatchReader: Send + Sync {
    async fn fetch_recent_batches(
        &self,
        asset_filter: Option<&str>,
        limit: i64,
    ) -> Result<Vec<RecentBatchRow>>;
}

/// ISP: Reader khusus pencarian RAG.
pub trait KnowledgeRetriever: Send + Sync {
    fn search(&self, query: &str, top_k: usize) -> Vec<RagHit>;
}

/// ISP: Manajemen dokumen RAG (list, count, reload).
pub trait KnowledgeManager: KnowledgeRetriever {
    fn chunk_count(&self) -> usize;
    fn list_docs(&self) -> Vec<RagDocSummary>;
    fn reload(&self) -> Result<usize>;
}

/// ISP: Penerjemah pesan natural-language user menjadi intent terstruktur.
#[async_trait]
pub trait IntentTranslator: Send + Sync {
    async fn translate_intent(&self, message: &str, allow_llm: bool) -> TranslatedIntent;
}

/// ISP: Generator jawaban naratif dari fakta Rust & referensi RAG.
#[async_trait]
pub trait AnswerGenerator: Send + Sync {
    async fn probe_endpoint(&self) -> Result<LlmEndpointInfo>;

    async fn generate_batch_summary(&self, ctx: &BatchAnalysisContext) -> Result<LlmResponse>;

    async fn generate_chat_answer(
        &self,
        user_message: &str,
        facts_summary: &str,
        rag_hits: &[RagHit],
        token_tx: Option<mpsc::Sender<String>>,
    ) -> Result<LlmResponse>;
}

/// OCP: Rule evaluasi anomali yang dapat diperluas tanpa memodifikasi inti analyzer.
pub trait AnomalyRule: Send + Sync {
    fn evaluate(
        &self,
        raw: &RawBatchData,
        ctx: &BatchAnalysisContext,
    ) -> Option<ProblematicComparison>;
}
