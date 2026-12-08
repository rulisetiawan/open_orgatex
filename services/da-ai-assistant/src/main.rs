mod api;

use api::routes::{build_router, ApiState};
use da_batch_core::analysis::BatchAnalyzer;
use da_batch_core::application::chat_service::ChatService;
use da_batch_core::config::AppConfig;
use da_batch_core::infrastructure::bm25_rag::Bm25RagStore;
use da_batch_core::infrastructure::ollama_client::OllamaClient;
use da_batch_core::infrastructure::postgres_repo::PostgresBatchRepository;
use da_batch_core::ports::{
    AnswerGenerator, BatchDataReader, IntentTranslator, KnowledgeManager, KnowledgeRetriever,
    RecentBatchReader,
};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tracing::info;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "da_ai_assistant=info,da_batch_core=info,tower_http=info".into()),
        )
        .init();

    let cfg_path = std::env::var("CONFIG_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("config.yaml"));
    let cfg = AppConfig::load(&cfg_path)?;

    info!("Connecting read-only to PostgreSQL (scada & jetflow) in parallel...");
    let repo = Arc::new(
        PostgresBatchRepository::connect_read_only(
            &cfg.database.scada_url,
            &cfg.database.jetflow_url,
        )
        .await?,
    );

    info!("Loading RAG knowledge base from '{}'...", cfg.rag.knowledge_dir);
    let rag_store = Arc::new(Bm25RagStore::load_from_dir(&cfg.rag.knowledge_dir)?);
    info!("RAG loaded: {} chunks ready.", rag_store.chunk_count());

    let ollama = Arc::new(OllamaClient::new(cfg.ollama.clone()));

    let batch_reader: Arc<dyn BatchDataReader> = repo.clone();
    let recent_reader: Arc<dyn RecentBatchReader> = repo.clone();
    let retriever: Arc<dyn KnowledgeRetriever> = rag_store.clone();
    let rag_manager: Arc<dyn KnowledgeManager> = rag_store;
    let translator: Arc<dyn IntentTranslator> = ollama.clone();
    let generator: Arc<dyn AnswerGenerator> = ollama;

    let chat_service = Arc::new(ChatService::new(
        batch_reader,
        recent_reader,
        retriever,
        translator,
        generator,
        BatchAnalyzer::default(),
        cfg.rag.top_k,
    ));

    let addr: SocketAddr = format!("{}:{}", cfg.server.host, cfg.server.port).parse()?;
    let state = Arc::new(ApiState {
        repo,
        rag: rag_manager,
        llm: chat_service_generator_ref(cfg.ollama.clone()),
        chat_service,
        default_top_k: cfg.rag.top_k,
    });

    let app = build_router(state);
    info!("da-ai-assistant listening on http://{}", addr);
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

fn chat_service_generator_ref(cfg: da_batch_core::config::OllamaConfig) -> Arc<dyn AnswerGenerator> {
    Arc::new(OllamaClient::new(cfg))
}
