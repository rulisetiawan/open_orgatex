# Build context MUST be services/ (docker build -f da-batch-ai-analyst/Dockerfile .)
FROM rust:1.88-slim-bookworm AS builder

WORKDIR /workspace
COPY Cargo.toml ./
COPY da-batch-core ./da-batch-core
COPY da-batch-ai-analyst ./da-batch-ai-analyst
COPY da-ai-assistant/Cargo.toml ./da-ai-assistant/Cargo.toml
RUN mkdir -p da-ai-assistant/src && echo "fn main() {}" > da-ai-assistant/src/main.rs

RUN cargo test --release -p da-batch-core -p da-batch-ai-analyst && \
    cargo build --release -p da-batch-ai-analyst

FROM debian:bookworm-slim

ENV TZ=Asia/Jakarta
WORKDIR /app

COPY --from=builder /workspace/target/release/da-batch-ai-analyst /usr/local/bin/da-batch-ai-analyst

ENTRYPOINT ["da-batch-ai-analyst"]
