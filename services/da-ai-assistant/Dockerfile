# Build context MUST be services/ (docker build -f da-ai-assistant/Dockerfile .)
FROM rust:1.88-slim-bookworm AS builder

WORKDIR /workspace
COPY Cargo.toml ./
COPY da-batch-core ./da-batch-core
COPY da-ai-assistant ./da-ai-assistant
COPY da-batch-ai-analyst/Cargo.toml ./da-batch-ai-analyst/Cargo.toml
RUN mkdir -p da-batch-ai-analyst/src && echo "fn main() {}" > da-batch-ai-analyst/src/main.rs

RUN cargo test --release -p da-batch-core -p da-ai-assistant && \
    cargo build --release -p da-ai-assistant

FROM debian:bookworm-slim

ENV TZ=Asia/Jakarta
WORKDIR /app

COPY --from=builder /workspace/target/release/da-ai-assistant /usr/local/bin/da-ai-assistant
COPY da-ai-assistant/knowledge ./knowledge

EXPOSE 8095
ENTRYPOINT ["da-ai-assistant"]
