use anyhow::{Context, Result};
use serde::Deserialize;
use std::fs;
use std::path::Path;

#[derive(Debug, Deserialize, Clone)]
pub struct AppConfig {
    #[serde(default)]
    pub server: ServerConfig,
    #[serde(default)]
    pub rag: RagConfig,
    pub database: DatabaseConfig,
    pub ollama: OllamaConfig,
}

#[derive(Debug, Deserialize, Clone)]
pub struct ServerConfig {
    #[serde(default = "default_host")]
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            host: default_host(),
            port: default_port(),
        }
    }
}

fn default_host() -> String {
    "0.0.0.0".to_string()
}

fn default_port() -> u16 {
    8095
}

#[derive(Debug, Deserialize, Clone)]
pub struct RagConfig {
    #[serde(default = "default_knowledge_dir")]
    pub knowledge_dir: String,
    #[serde(default = "default_top_k")]
    pub top_k: usize,
}

impl Default for RagConfig {
    fn default() -> Self {
        Self {
            knowledge_dir: default_knowledge_dir(),
            top_k: default_top_k(),
        }
    }
}

fn default_knowledge_dir() -> String {
    "./knowledge".to_string()
}

fn default_top_k() -> usize {
    4
}

#[derive(Debug, Deserialize, Clone)]
pub struct DatabaseConfig {
    pub scada_url: String,
    pub jetflow_url: String,
}

#[derive(Debug, Deserialize, Clone)]
pub struct OllamaConfig {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub urls: Vec<String>,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default = "default_timeout_sec")]
    pub timeout_sec: u64,
    #[serde(default = "default_probe_timeout_sec")]
    pub probe_timeout_sec: u64,
    #[serde(default = "default_keep_alive")]
    pub keep_alive: String,
    #[serde(default = "default_num_ctx")]
    pub num_ctx: u32,
    #[serde(default = "default_num_predict")]
    pub num_predict: i32,
}

fn default_model() -> String {
    "auto".to_string()
}

fn default_timeout_sec() -> u64 {
    180
}

fn default_probe_timeout_sec() -> u64 {
    2
}

fn default_keep_alive() -> String {
    "30m".to_string()
}

fn default_num_ctx() -> u32 {
    3072
}

fn default_num_predict() -> i32 {
    600
}

fn push_unique_url(candidates: &mut Vec<String>, raw: &str) {
    let trimmed = raw.trim().trim_end_matches('/');
    if !trimmed.is_empty() && !candidates.iter().any(|existing| existing == trimmed) {
        candidates.push(trimmed.to_string());
    }
}

impl OllamaConfig {
    pub fn candidate_urls(&self) -> Vec<String> {
        let mut candidates = Vec::new();
        push_unique_url(&mut candidates, &self.url);
        for u in &self.urls {
            push_unique_url(&mut candidates, u);
        }
        if candidates.is_empty() {
            push_unique_url(&mut candidates, "http://192.168.100.82:11434");
            push_unique_url(&mut candidates, "http://host.docker.internal:11434");
            push_unique_url(&mut candidates, "http://localhost:11434");
        }
        candidates
    }
}

impl AppConfig {
    pub fn load<P: AsRef<Path>>(path: P) -> Result<Self> {
        let raw = fs::read_to_string(path.as_ref())
            .with_context(|| format!("Failed to read config file: {}", path.as_ref().display()))?;
        let mut cfg: AppConfig =
            serde_yaml::from_str(&raw).context("Failed to parse config.yaml")?;

        if let Ok(v) = std::env::var("SERVER_PORT") {
            if let Ok(p) = v.trim().parse::<u16>() {
                cfg.server.port = p;
            }
        }
        if let Ok(v) = std::env::var("KNOWLEDGE_DIR") {
            if !v.trim().is_empty() {
                cfg.rag.knowledge_dir = v;
            }
        }
        if let Ok(v) = std::env::var("SCADA_DB_URL") {
            if !v.trim().is_empty() {
                cfg.database.scada_url = v;
            }
        }
        if let Ok(v) = std::env::var("JETFLOW_DB_URL") {
            if !v.trim().is_empty() {
                cfg.database.jetflow_url = v;
            }
        }
        if let Ok(v) = std::env::var("OLLAMA_URL") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                let parts: Vec<String> = trimmed
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                if let Some((first, rest)) = parts.split_first() {
                    cfg.ollama.url = first.clone();
                    cfg.ollama.urls = rest.to_vec();
                }
            }
        }
        if let Ok(v) = std::env::var("OLLAMA_MODEL") {
            if !v.trim().is_empty() {
                cfg.ollama.model = v;
            }
        }

        Ok(cfg)
    }
}
