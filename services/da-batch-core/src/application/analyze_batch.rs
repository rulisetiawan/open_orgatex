use crate::analysis::BatchAnalyzer;
use crate::domain::{BatchAnalysisContext, LlmResponse};
use crate::ports::{AnswerGenerator, BatchDataReader};
use anyhow::Result;
use std::sync::Arc;

pub struct AnalyzeBatchOutcome {
    pub analysis: BatchAnalysisContext,
    pub ai_summary: Option<LlmResponse>,
}

pub struct AnalyzeBatchUseCase {
    reader: Arc<dyn BatchDataReader>,
    analyzer: BatchAnalyzer,
    llm: Option<Arc<dyn AnswerGenerator>>,
}

impl AnalyzeBatchUseCase {
    pub fn new(
        reader: Arc<dyn BatchDataReader>,
        analyzer: BatchAnalyzer,
        llm: Option<Arc<dyn AnswerGenerator>>,
    ) -> Self {
        Self {
            reader,
            analyzer,
            llm,
        }
    }

    pub async fn execute(
        &self,
        batch_query: &str,
        asset_filter: Option<&str>,
        with_ai: bool,
    ) -> Result<AnalyzeBatchOutcome> {
        let raw = self
            .reader
            .fetch_batch_data(batch_query.trim(), asset_filter)
            .await?;

        if raw.is_empty() {
            anyhow::bail!(
                "Data untuk batch '{}' tidak ditemukan di pt_smm_scada maupun pt_smm_jetflow.",
                batch_query
            );
        }

        let analysis = self.analyzer.analyze(batch_query.trim(), &raw);

        let ai_summary = if with_ai {
            if let Some(ref generator) = self.llm {
                Some(generator.generate_batch_summary(&analysis).await?)
            } else {
                None
            }
        } else {
            None
        };

        Ok(AnalyzeBatchOutcome {
            analysis,
            ai_summary,
        })
    }
}
