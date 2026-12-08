use crate::domain::{RagDocSummary, RagHit};
use crate::ports::{KnowledgeManager, KnowledgeRetriever};
use anyhow::{Context, Result};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

#[derive(Debug, Clone)]
struct RagChunk {
    doc_name: String,
    section: String,
    content: String,
    tokens: Vec<String>,
    tf: HashMap<String, usize>,
}

#[derive(Debug, Default)]
struct RagIndex {
    chunks: Vec<RagChunk>,
    doc_freq: HashMap<String, usize>,
    avg_doc_len: f64,
}

pub struct Bm25RagStore {
    knowledge_dir: PathBuf,
    index: RwLock<RagIndex>,
}

impl Bm25RagStore {
    pub fn load_from_dir<P: AsRef<Path>>(dir: P) -> Result<Self> {
        let dir_path = dir.as_ref().to_path_buf();
        let idx = build_index(&dir_path)?;
        Ok(Self {
            knowledge_dir: dir_path,
            index: RwLock::new(idx),
        })
    }
}

impl KnowledgeRetriever for Bm25RagStore {
    fn search(&self, query: &str, top_k: usize) -> Vec<RagHit> {
        let Ok(guard) = self.index.read() else {
            return Vec::new();
        };
        if guard.chunks.is_empty() || top_k == 0 {
            return Vec::new();
        }

        let q_tokens = tokenize(query);
        if q_tokens.is_empty() {
            return Vec::new();
        }
        let q_lower = query.to_lowercase();

        let n = guard.chunks.len() as f64;
        let k1 = 1.5_f64;
        let b = 0.75_f64;
        let avg_len = guard.avg_doc_len.max(1.0);

        let mut scored: Vec<RagHit> = Vec::new();
        for chunk in &guard.chunks {
            let doc_len = chunk.tokens.len().max(1) as f64;
            let mut score = 0.0_f64;

            for term in &q_tokens {
                let tf = *chunk.tf.get(term).unwrap_or(&0) as f64;
                if tf <= 0.0 {
                    continue;
                }
                let df = *guard.doc_freq.get(term).unwrap_or(&0) as f64;
                let idf = ((n - df + 0.5) / (df + 0.5) + 1.0).ln();
                let denom = tf + k1 * (1.0 - b + b * (doc_len / avg_len));
                score += idf * ((tf * (k1 + 1.0)) / denom);
            }

            let sec_lower = chunk.section.to_lowercase();
            let content_lower = chunk.content.to_lowercase();
            for term in &q_tokens {
                if term.chars().all(|c| c.is_ascii_digit()) && content_lower.contains(term.as_str())
                {
                    score += 2.0;
                }
                if sec_lower.contains(term.as_str()) {
                    score += 0.6;
                }
            }
            if q_lower.len() >= 5 && content_lower.contains(&q_lower) {
                score += 2.5;
            }

            if score > 0.0 {
                scored.push(RagHit {
                    doc_name: chunk.doc_name.clone(),
                    section: chunk.section.clone(),
                    score: (score * 1000.0).round() / 1000.0,
                    content: chunk.content.clone(),
                });
            }
        }

        scored.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        scored.truncate(top_k);
        scored
    }
}

impl KnowledgeManager for Bm25RagStore {
    fn chunk_count(&self) -> usize {
        self.index.read().map(|g| g.chunks.len()).unwrap_or(0)
    }

    fn list_docs(&self) -> Vec<RagDocSummary> {
        let Ok(guard) = self.index.read() else {
            return Vec::new();
        };
        let mut counts: HashMap<String, usize> = HashMap::new();
        for c in &guard.chunks {
            *counts.entry(c.doc_name.clone()).or_insert(0) += 1;
        }
        let mut out: Vec<RagDocSummary> = counts
            .into_iter()
            .map(|(doc_name, chunk_count)| RagDocSummary {
                doc_name,
                chunk_count,
            })
            .collect();
        out.sort_by(|a, b| a.doc_name.cmp(&b.doc_name));
        out
    }

    fn reload(&self) -> Result<usize> {
        let idx = build_index(&self.knowledge_dir)?;
        let count = idx.chunks.len();
        let mut guard = self
            .index
            .write()
            .map_err(|_| anyhow::anyhow!("RAG RwLock poisoned"))?;
        *guard = idx;
        Ok(count)
    }
}

fn build_index(dir: &Path) -> Result<RagIndex> {
    if !dir.exists() {
        return Ok(RagIndex::default());
    }

    let mut files: Vec<PathBuf> = Vec::new();
    for entry in fs::read_dir(dir)
        .with_context(|| format!("Failed to read knowledge dir: {}", dir.display()))?
    {
        let entry = entry?;
        let path = entry.path();
        if path.is_file() {
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if ext == "md" || ext == "txt" {
                files.push(path);
            }
        }
    }
    files.sort();

    let mut chunks = Vec::new();
    let mut doc_freq: HashMap<String, usize> = HashMap::new();
    let mut total_tokens = 0usize;

    for file_path in files {
        let doc_name = file_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown.md")
            .to_string();
        let raw = fs::read_to_string(&file_path)
            .with_context(|| format!("Failed to read RAG document: {}", file_path.display()))?;

        for (section, content) in split_markdown_sections(&raw) {
            let trimmed = content.trim();
            if trimmed.is_empty() {
                continue;
            }
            let combined = format!("{}\n{}", section, trimmed);
            let tokens = tokenize(&combined);
            if tokens.is_empty() {
                continue;
            }

            let mut tf: HashMap<String, usize> = HashMap::new();
            let mut seen = HashSet::new();
            for t in &tokens {
                *tf.entry(t.clone()).or_insert(0) += 1;
                if seen.insert(t.clone()) {
                    *doc_freq.entry(t.clone()).or_insert(0) += 1;
                }
            }

            total_tokens += tokens.len();
            chunks.push(RagChunk {
                doc_name: doc_name.clone(),
                section,
                content: trimmed.to_string(),
                tokens,
                tf,
            });
        }
    }

    let avg_doc_len = if chunks.is_empty() {
        0.0
    } else {
        total_tokens as f64 / chunks.len() as f64
    };

    Ok(RagIndex {
        chunks,
        doc_freq,
        avg_doc_len,
    })
}

fn split_markdown_sections(raw: &str) -> Vec<(String, String)> {
    let mut sections = Vec::new();
    let mut current_title = "Umum".to_string();
    let mut current_body = String::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') {
            if !current_body.trim().is_empty() {
                sections.push((current_title.clone(), current_body.trim().to_string()));
                current_body.clear();
            }
            current_title = trimmed.trim_start_matches('#').trim().to_string();
        } else {
            current_body.push_str(line);
            current_body.push('\n');
        }
    }

    if !current_body.trim().is_empty() {
        sections.push((current_title, current_body.trim().to_string()));
    }

    sections
}

fn tokenize(text: &str) -> Vec<String> {
    let stopwords: HashSet<&'static str> = [
        "dan", "atau", "yang", "di", "ke", "dari", "untuk", "pada", "ini", "itu", "dengan",
        "adalah", "jika", "bila", "saat", "karena", "apa", "kenapa", "mengapa", "bagaimana",
        "berapa", "tolong", "cek", "analisa", "analisis", "the", "and", "for", "with", "of",
        "in", "to", "is", "are",
    ]
    .into_iter()
    .collect();

    let mut out = Vec::new();
    let mut buf = String::new();
    for ch in text.chars() {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            for lc in ch.to_lowercase() {
                buf.push(lc);
            }
        } else if !buf.is_empty() {
            if buf.len() >= 2 && !stopwords.contains(buf.as_str()) {
                out.push(std::mem::take(&mut buf));
            } else {
                buf.clear();
            }
        }
    }
    if !buf.is_empty() && buf.len() >= 2 && !stopwords.contains(buf.as_str()) {
        out.push(buf);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_markdown_preserves_headings() {
        let md = "# Judul\nIsi satu.\n## Sub\nIsi dua.";
        let parts = split_markdown_sections(md);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].0, "Judul");
        assert_eq!(parts[1].0, "Sub");
    }
}
