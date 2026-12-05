use anyhow::{Context, Result};
use serde::Deserialize;
use std::fs;
use std::path::Path;

#[derive(Debug, Deserialize, Clone)]
pub struct AppConfig {
    pub database: DatabaseConfig,
    pub ollama: OllamaConfig,
}

#[derive(Debug, Deserialize, Clone)]
pub struct DatabaseConfig {
    pub scada_url: String,
    pub jetflow_url: String,
}

#[derive(Debug, Deserialize, Clone)]
pub struct OllamaConfig {
    pub url: String,
    pub model: String,
    #[serde(default = "default_timeout_sec")]
    pub timeout_sec: u64,
}

fn default_timeout_sec() -> u64 {
    120
}

impl AppConfig {
    pub fn load<P: AsRef<Path>>(path: P) -> Result<Self> {
        let raw = fs::read_to_string(path.as_ref())
            .with_context(|| format!("Failed to read config file: {}", path.as_ref().display()))?;
        let mut cfg: AppConfig =
            serde_yaml::from_str(&raw).context("Failed to parse config.yaml")?;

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
            if !v.trim().is_empty() {
                cfg.ollama.url = v;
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
