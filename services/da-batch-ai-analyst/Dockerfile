# Stage 1: Build & Test
FROM rust:1.88-slim-bookworm AS builder

WORKDIR /app
COPY Cargo.toml ./
# Create dummy main to cache dependencies
RUN mkdir -p src && echo "fn main() {}" > src/main.rs && cargo build --release && rm -rf src

COPY src ./src
RUN touch src/main.rs && cargo test --release && cargo build --release

# Stage 2: Minimal Runtime
FROM debian:bookworm-slim

ENV TZ=Asia/Jakarta
WORKDIR /app

COPY --from=builder /app/target/release/da-batch-ai-analyst /usr/local/bin/da-batch-ai-analyst

ENTRYPOINT ["da-batch-ai-analyst"]
