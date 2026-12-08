//! Project only bridge-scoped admissions. Older shared records cannot prove chat ownership.
use std::path::Path;

use anyhow::Context;
use anyhow::Result;
use serde_json::Value;

use super::GlobalLogError;
use super::PruneLogItem;
use super::PruneLogRecord;
use super::confined_read;
use super::removal_description;
use super::tool_description;

fn canonical_uuid(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

pub(super) fn read(dir: &Path, id: &str, owner: Option<&str>) -> Result<PruneLogRecord> {
    let (thread, admission) = id
        .strip_prefix("claude_")
        .and_then(|v| v.split_once('_'))
        .context("invalid Claude audit ID")?;
    anyhow::ensure!(
        canonical_uuid(thread) && canonical_uuid(admission) && owner.is_none_or(|o| o == thread),
        GlobalLogError::InvalidScope
    );
    let path = Path::new("claude-proxy/threads")
        .join(thread)
        .join(format!("{admission}.json"));
    let record: Value = serde_json::from_slice(&confined_read(dir, &path, true)?)?;
    anyhow::ensure!(
        record["thread_id"].as_str() == Some(thread)
            && record["admission_id"].as_str() == Some(admission),
        GlobalLogError::InvalidScope
    );
    let input: Value = serde_json::from_str(
        record["input"]
            .as_str()
            .context("missing Claude optimizer input")?,
    )?;
    let sources = input["items"]
        .as_array()
        .context("missing Claude tool results")?;
    let mut items = Vec::new();
    for row in record["items"]
        .as_array()
        .context("missing Claude decisions")?
    {
        let call = row["tool_use_id"].as_str().context("missing tool ID")?;
        let source = sources
            .iter()
            .find(|s| s["call_id"].as_str() == Some(call))
            .context("missing source")?;
        let original = source["source_output"]
            .as_str()
            .context("missing source text")?
            .to_owned();
        let compact = row["admitted"].as_str().map(str::to_owned);
        let source_tokens = usize::try_from(
            row["source_tokens"]
                .as_u64()
                .context("missing source count")?,
        )?;
        items.push(PruneLogItem {
            call_id: call.to_string(),
            description: tool_description(source.get("invocation")),
            kept: None,
            source_tokens,
            admitted_tokens: row["admitted_tokens"]
                .as_u64()
                .map(usize::try_from)
                .transpose()?
                .unwrap_or(source_tokens),
            decision: compact
                .as_ref()
                .map(|text| removal_description(&original, text))
                .unwrap_or_else(|| "Original retained".to_owned()),
            original,
            compact,
        });
    }
    // Proxy admission IDs are UUIDv7; their first 48 bits are Unix milliseconds.
    let ms = i64::from_str_radix(&admission.replace('-', "")[..12], 16)?;
    let timestamp = chrono::DateTime::from_timestamp_millis(ms)
        .context("invalid admission timestamp")?
        .with_timezone(&chrono::Local)
        .format("%Y-%m-%d %H:%M:%S %:z")
        .to_string();
    Ok(PruneLogRecord {
        attempt_id: id.to_owned(),
        thread_id: thread.to_owned(),
        timestamp,
        chat_title: "Claude chat".to_owned(),
        turn_id: String::new(),
        turn_number: None,
        model: record["model_slug"]
            .as_str()
            .unwrap_or("unknown")
            .to_owned(),
        reasoning_effort: String::new(),
        items,
        note: Some("Claude proxy admission. Saved evidence redacts secrets.".to_owned()),
        admission_evidence_missing: false,
    })
}

pub(super) fn list(dir: &Path, thread: &str) -> Result<(Vec<PruneLogRecord>, usize)> {
    if !canonical_uuid(thread) {
        return Ok((vec![], 0));
    }
    let path = dir.join("claude-proxy/threads").join(thread);
    let entries = match std::fs::read_dir(path) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((vec![], 0)),
        Err(e) => return Err(e.into()),
    };
    let mut records = Vec::new();
    let mut skipped = 0;
    for entry in entries {
        let path = entry?.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Some(a) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        match read(dir, &format!("claude_{thread}_{a}"), Some(thread)) {
            Ok(r) => records.push(r),
            Err(_) => skipped += 1,
        }
    }
    records.sort_by(|a, b| a.attempt_id.cmp(&b.attempt_id));
    Ok((records, skipped))
}
