# da-ai-assistant

Service API Rust (Axum) untuk **Chat Assistant Dashboard** dengan:
- **RAG Engine internal (BM25) di Rust** dari folder `knowledge/*.md` (tanpa Vector DB terpisah).
- **Eksekusi Paralel** (`tokio::try_join!` & `tokio::join!`) untuk koneksi PostgreSQL (`pt_smm_scada` + `pt_smm_jetflow`), query batch, dan pencarian RAG.
- **LLM hanya sebagai penerjemah & narator**: semua hitungan numerik dan deteksi anomali dilakukan 100% di Rust. Mendukung fallback otomatis ke fakta Rust + RAG jika Ollama offline/lambat.

## Endpoint API (Default Port `8095`)
- `GET /health` — Cek status DB, jumlah chunk RAG, dan koneksi Ollama.
- `POST /api/v1/chat` — Chat assistant (JSON response).
  ```json
  { "message": "Kenapa batch PKX279 airnya boros?", "use_llm": true }
  ```
- `POST /api/v1/chat/stream` — Chat assistant dengan SSE streaming (`event: intent`, `event: context`, `event: token`, `event: done`).
- `GET /api/v1/rag/docs` — Daftar dokumen Markdown RAG yang termuat.
- `POST /api/v1/rag/search` — Uji pencarian RAG tanpa memanggil LLM.
- `POST /api/v1/rag/reload` — Muat ulang file `knowledge/*.md` tanpa restart container.

## Menjalankan via Docker
```bash
docker compose -f docker-compose.server.yml up -d --build
```
