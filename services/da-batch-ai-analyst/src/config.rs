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
}

fn default_model() -> String {
    "auto".to_string()
}

fn default_timeout_sec() -> u64 {
    120
}

fn default_probe_timeout_sec() -> u64 {
    2
}

fn push_unique_url(candidates: &mut Vec<String>, raw: &str) {
    let trimmed = raw.trim().trim_end_matches('/');
    if !trimmed.is_empty() && !candidates.iter().any(|existing| existing == trimmed) {
        candidates.push(trimmed.to_string());
    }
}

impl OllamaConfig {
    /// Mengembalikan daftar URL kandidat Ollama secara berurutan tanpa duplikat.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidate_urls_dedup_and_preserves_order() {
        let cfg = OllamaConfig {
            url: "http://192.168.100.82:11434/".to_string(),
            urls: vec![
                "http://192.168.100.82:11434".to_string(),
                "http://host.docker.internal:11434".to_string(),
                "http://localhost:11434/".to_string(),
            ],
            model: "llama3.2:3b".to_string(),
            timeout_sec: 300,
            probe_timeout_sec: 2,
        };
        assert_eq!(
            cfg.candidate_urls(),
            vec![
                "http://192.168.100.82:11434",
                "http://host.docker.internal:11434",
                "http://localhost:11434",
            ]
        );
    }

    #[test]
    fn candidate_urls_defaults_when_empty() {
        let cfg = OllamaConfig {
            url: "".to_string(),
            urls: vec![],
            model: "auto".to_string(),
            timeout_sec: 120,
            probe_timeout_sec: 2,
        };
        assert_eq!(
            cfg.candidate_urls(),
            vec![
                "http://192.168.100.82:11434",
                "http://host.docker.internal:11434",
                "http://localhost:11434",
            ]
        );
    }
}
