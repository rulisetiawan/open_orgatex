use axum::{
    extract::State,
    http::StatusCode,
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post},
    Json, Router,
};
use da_batch_core::application::chat_service::{ChatCommand, ChatOutcome, ChatService};
use da_batch_core::application::formatter::format_fallback_answer;
use da_batch_core::infrastructure::postgres_repo::PostgresBatchRepository;
use da_batch_core::ports::{AnswerGenerator, KnowledgeManager};
use serde::Deserialize;
use serde_json::Value;
use std::convert::Infallible;
use std::sync::Arc;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tower_http::cors::{Any, CorsLayer};
use tracing::error;

pub struct ApiState {
    pub repo: Arc<PostgresBatchRepository>,
    pub rag: Arc<dyn KnowledgeManager>,
    pub llm: Arc<dyn AnswerGenerator>,
    pub chat_service: Arc<ChatService>,
    pub default_top_k: usize,
}

#[derive(Debug, Deserialize)]
pub struct ChatRequest {
    pub message: String,
    #[serde(default)]
    pub batch_no: Option<String>,
    #[serde(default)]
    pub asset_id: Option<String>,
    #[serde(default = "default_true")]
    pub use_llm: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct RagSearchRequest {
    pub query: String,
    #[serde(default)]
    pub top_k: Option<usize>,
}

pub fn build_router(state: Arc<ApiState>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .route("/health", get(health_handler))
        .route("/api/v1/chat", post(chat_handler))
        .route("/api/v1/chat/stream", post(chat_stream_handler))
        .route("/api/v1/rag/docs", get(rag_docs_handler))
        .route("/api/v1/rag/search", post(rag_search_handler))
        .route("/api/v1/rag/reload", post(rag_reload_handler))
        .layer(cors)
        .with_state(state)
}

async fn health_handler(State(state): State<Arc<ApiState>>) -> Json<Value> {
    let ((scada_ok, jetflow_ok), ollama_ep) =
        tokio::join!(state.repo.health_check(), state.llm.probe_endpoint());

    let (ollama_ok, ollama_url, ollama_model) = match ollama_ep {
        Ok(ep) => (true, Some(ep.url), Some(ep.model)),
        Err(_) => (false, None, None),
    };

    Json(serde_json::json!({
        "status": if scada_ok && jetflow_ok { "ok" } else { "degraded" },
        "databases": {
            "pt_smm_scada": scada_ok,
            "pt_smm_jetflow": jetflow_ok,
        },
        "rag_chunks": state.rag.chunk_count(),
        "ollama": {
            "reachable": ollama_ok,
            "url": ollama_url,
            "model": ollama_model,
        }
    }))
}

async fn rag_docs_handler(State(state): State<Arc<ApiState>>) -> Json<Value> {
    Json(serde_json::json!({
        "total_chunks": state.rag.chunk_count(),
        "docs": state.rag.list_docs(),
    }))
}

async fn rag_search_handler(
    State(state): State<Arc<ApiState>>,
    Json(req): Json<RagSearchRequest>,
) -> Json<Value> {
    let top_k = req.top_k.unwrap_or(state.default_top_k).clamp(1, 10);
    let hits = state.rag.search(&req.query, top_k);
    Json(serde_json::json!({
        "query": req.query,
        "hits": hits,
    }))
}

async fn rag_reload_handler(
    State(state): State<Arc<ApiState>>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let count = state
        .rag
        .reload()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({
        "reloaded": true,
        "total_chunks": count,
        "docs": state.rag.list_docs(),
    })))
}

async fn chat_handler(
    State(state): State<Arc<ApiState>>,
    Json(req): Json<ChatRequest>,
) -> Result<Json<ChatOutcome>, (StatusCode, String)> {
    let outcome = state
        .chat_service
        .handle_chat(ChatCommand {
            message: req.message,
            batch_no: req.batch_no,
            asset_id: req.asset_id,
            use_llm: req.use_llm,
        })
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(outcome))
}

async fn chat_stream_handler(
    State(state): State<Arc<ApiState>>,
    Json(req): Json<ChatRequest>,
) -> Sse<ReceiverStream<Result<Event, Infallible>>> {
    let (tx, rx) = mpsc::channel::<Result<Event, Infallible>>(64);

    tokio::spawn(async move {
        let cmd = ChatCommand {
            message: req.message.clone(),
            batch_no: req.batch_no,
            asset_id: req.asset_id,
            use_llm: req.use_llm,
        };

        let intent = state.chat_service.resolve_intent(&cmd).await;
        let _ = tx
            .send(Ok(Event::default()
                .event("intent")
                .data(serde_json::to_string(&intent).unwrap_or_default())))
            .await;

        let ctx = match state.chat_service.gather_context(&intent).await {
            Ok(c) => c,
            Err(e) => {
                error!("Pipeline error: {}", e);
                let _ = tx
                    .send(Ok(Event::default().event("error").data(e.to_string())))
                    .await;
                return;
            }
        };

        let meta = serde_json::json!({
            "facts_text": ctx.facts_text,
            "facts": ctx.facts_json,
            "references": ctx.references,
        });
        let _ = tx
            .send(Ok(Event::default().event("context").data(meta.to_string())))
            .await;

        if !req.use_llm {
            let fallback = format_fallback_answer(&ctx.facts_text, &ctx.references);
            let _ = tx
                .send(Ok(Event::default().event("token").data(fallback)))
                .await;
            let _ = tx.send(Ok(Event::default().event("done").data("ok"))).await;
            return;
        }

        let (tok_tx, mut tok_rx) = mpsc::channel::<String>(64);
        let sse_tx = tx.clone();
        let forward_task = tokio::spawn(async move {
            while let Some(tok) = tok_rx.recv().await {
                if sse_tx
                    .send(Ok(Event::default().event("token").data(tok)))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        });

        match state
            .chat_service
            .synthesize_stream(&req.message, &ctx, tok_tx)
            .await
        {
            Ok((model, url)) => {
                let _ = forward_task.await;
                let done_meta = serde_json::json!({
                    "model": model,
                    "ollama_url": url,
                });
                let _ = tx
                    .send(Ok(Event::default().event("done").data(done_meta.to_string())))
                    .await;
            }
            Err(e) => {
                let _ = forward_task.await;
                let fallback = format_fallback_answer(&ctx.facts_text, &ctx.references);
                let _ = tx
                    .send(Ok(Event::default().event("token").data(fallback)))
                    .await;
                let _ = tx
                    .send(Ok(Event::default()
                        .event("done")
                        .data(format!("{{\"fallback\":true,\"error\":{:?}}}", e.to_string()))))
                    .await;
            }
        }
    });

    Sse::new(ReceiverStream::new(rx)).keep_alive(KeepAlive::default())
}
