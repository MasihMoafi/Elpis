//! Elpis: a loopback proxy that runs Smart Prune on Claude Code's requests.
//!
//! `elpis claude` starts this proxy and points Claude Code at it with `ANTHROPIC_BASE_URL`.
//! The proxy forwards each request and its headers, which include the login of the user,
//! and it returns each response stream unchanged. It changes a `POST /v1/messages` body
//! only as `prune` describes. Each error sends the source unchanged.

mod prune;
mod session;

use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::body::Bytes;
use axum::extract::DefaultBodyLimit;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::http::Method;
use axum::http::StatusCode;
use axum::http::Uri;
use axum::http::header;
use axum::response::IntoResponse;
use axum::response::Response;
use codex_core::AdmissionDecision;
use codex_core::OptimizerReply;
use codex_core::StandaloneOptimizer;
use codex_core::admit_compact_text;
use codex_core::log_redaction::redact_secrets;
use codex_core::parse_decision_manifest;
use futures::FutureExt;
use futures::future::BoxFuture;
use serde_json::Value;
use sha2::Digest;
use sha2::Sha256;
use tokio::sync::Mutex;

use crate::prune::Candidate;
use crate::prune::Decisions;
use crate::session::Outcome;
use crate::session::SessionStats;

/// Anthropic's API origin, the default upstream.
pub const ANTHROPIC_ORIGIN: &str = "https://api.anthropic.com";

/// The model that decides how to compact each tool result.
pub trait Optimizer: Send + Sync + 'static {
    fn decide(&self, input: String) -> BoxFuture<'_, anyhow::Result<OptimizerReply>>;
}

impl Optimizer for StandaloneOptimizer {
    fn decide(&self, input: String) -> BoxFuture<'_, anyhow::Result<OptimizerReply>> {
        StandaloneOptimizer::decide(self, input).boxed()
    }
}

pub struct ProxyOptions {
    /// The origin that receives each forwarded request, for example [`ANTHROPIC_ORIGIN`].
    pub upstream: String,
    /// The directory of admission records. The proxy loads the decisions from it at start.
    pub log_dir: PathBuf,
    /// When false, the proxy forwards each body byte for byte.
    pub prune: bool,
}

struct Routes {
    default: Arc<ProxyState>,
    chats: std::sync::Mutex<HashMap<String, Arc<ProxyState>>>,
}

pub struct ProxyHandle {
    origin: String,
    routes: Arc<Routes>,
}

impl ProxyHandle {
    /// The loopback origin to put in `ANTHROPIC_BASE_URL`.
    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// Only the bridge control pipe can mint a route. The model's HTTP request
    /// cannot choose a thread ID, and the private prefix never goes upstream.
    pub fn open_chat(
        &self,
        thread: uuid::Uuid,
        on_saved: impl Fn(&Value) + Send + Sync + 'static,
    ) -> io::Result<(String, String)> {
        let base = &self.routes.default;
        let dir = base.log_dir.join("threads").join(thread.to_string());
        let scope = uuid::Uuid::now_v7().to_string();
        let scoped = Arc::new(ProxyState {
            client: base.client.clone(),
            upstream: base.upstream.clone(),
            prune: base.prune,
            decisions: Mutex::new(load_decisions(&dir)),
            log_dir: dir,
            thread_id: Some(thread),
            on_saved: Some(Arc::new(on_saved)),
            optimizer: Arc::clone(&base.optimizer),
            stats: std::sync::Mutex::new(SessionStats::new()),
        });
        self.routes
            .chats
            .lock()
            .map_err(|_| io::Error::other("scope registry unavailable"))?
            .insert(scope.clone(), scoped);
        Ok((format!("{}/chat/{scope}", self.origin), scope))
    }

    pub fn close_chat(&self, scope: &str) {
        if let Ok(mut chats) = self.routes.chats.lock() {
            chats.remove(scope);
        }
    }

    /// The live page of this session.
    pub fn page_url(&self) -> String {
        format!("{}{}", self.origin, session::PAGE_PATH)
    }
}

type SavedNotice = Arc<dyn Fn(&Value) + Send + Sync>;

struct ProxyState {
    thread_id: Option<uuid::Uuid>,
    on_saved: Option<SavedNotice>,
    client: reqwest::Client,
    upstream: String,
    prune: bool,
    log_dir: PathBuf,
    optimizer: Arc<dyn Optimizer>,
    /// Decisions by `tool_use_id`. The lock also makes sure that one block gets one decision.
    decisions: Mutex<Decisions>,
    /// The counts that the session page shows. The lock is never held across an await.
    stats: std::sync::Mutex<SessionStats>,
}

/// Binds a loopback port and serves the proxy until the process exits.
pub async fn start(
    options: ProxyOptions,
    optimizer: Arc<dyn Optimizer>,
) -> io::Result<ProxyHandle> {
    let decisions = load_decisions(&options.log_dir);
    let client = reqwest::Client::builder()
        .build()
        .map_err(io::Error::other)?;
    let state = Arc::new(ProxyState {
        thread_id: None,
        on_saved: None,
        client,
        upstream: options.upstream.trim_end_matches('/').to_string(),
        prune: options.prune,
        log_dir: options.log_dir,
        optimizer,
        decisions: Mutex::new(decisions),
        stats: std::sync::Mutex::new(SessionStats::new()),
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let origin = format!("http://{}", listener.local_addr()?);
    let routes = Arc::new(Routes {
        default: state,
        chats: std::sync::Mutex::new(HashMap::new()),
    });
    let router = Router::new()
        .fallback(forward)
        .layer(DefaultBodyLimit::disable())
        .with_state(Arc::clone(&routes));
    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, router).await {
            tracing::error!("elpis claude proxy stopped: {error}");
        }
    });
    Ok(ProxyHandle { origin, routes })
}

async fn forward(
    State(routes): State<Arc<Routes>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let raw = uri.path_and_query().map_or("/", |path| path.as_str());
    let (state, path) = if let Some(scoped) = raw.strip_prefix("/chat/") {
        let Some((key, path)) = scoped.split_once('/') else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let Some(path) = path.strip_prefix("v1/") else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let state = routes
            .chats
            .lock()
            .ok()
            .and_then(|chats| chats.get(key).cloned());
        let Some(state) = state else {
            return StatusCode::NOT_FOUND.into_response();
        };
        (state, format!("/v1/{path}"))
    } else {
        (Arc::clone(&routes.default), raw.to_owned())
    };
    if method == Method::GET
        && (uri.path() == session::PAGE_PATH || uri.path().starts_with("/elpis/"))
    {
        let Ok(stats) = state.stats.lock() else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        return session::route(uri.path(), &stats, state.prune, &state.log_dir);
    }
    let messages = method == Method::POST && path.split('?').next() == Some("/v1/messages");
    if messages
        && let Ok(parsed) = serde_json::from_slice::<Value>(&body)
        && let Ok(mut stats) = state.stats.lock()
    {
        stats.note_request(prune::tool_results(&parsed));
    }
    let body = if state.prune && messages {
        prune_body(&state, body).await
    } else {
        body
    };
    let mut request = state
        .client
        .request(method, format!("{}{path}", state.upstream))
        .body(body);
    for (name, value) in &headers {
        // The client sets the length and the host. The upstream sends an identity
        // encoding, so the proxy never sees a compressed body.
        if !matches!(
            *name,
            header::HOST
                | header::CONTENT_LENGTH
                | header::CONNECTION
                | header::TRANSFER_ENCODING
                | header::ACCEPT_ENCODING
        ) {
            request = request.header(name, value);
        }
    }
    let upstream = match request.send().await {
        Ok(upstream) => upstream,
        Err(error) => {
            tracing::warn!("elpis claude proxy could not reach the upstream: {error}");
            return (StatusCode::BAD_GATEWAY, "Elpis proxy: upstream unreachable").into_response();
        }
    };
    let mut response = Response::builder().status(upstream.status());
    for (name, value) in upstream.headers() {
        if !matches!(
            *name,
            header::CONTENT_LENGTH | header::CONNECTION | header::TRANSFER_ENCODING
        ) {
            response = response.header(name, value);
        }
    }
    response
        .body(Body::from_stream(upstream.bytes_stream()))
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

/// Returns the body to forward. Each failure returns the source bytes.
#[allow(
    clippy::await_holding_invalid_type,
    reason = "the lock serializes optimizer calls so two requests never pay to decide the same candidates"
)]
async fn prune_body(state: &ProxyState, source: Bytes) -> Bytes {
    let Ok(mut body) = serde_json::from_slice::<Value>(&source) else {
        return source;
    };
    let mut decisions = state.decisions.lock().await;
    let pending = prune::candidates(&body, &decisions);
    if !pending.is_empty() {
        let decided = decide(state, &body, &pending).await;
        decisions.extend(decided);
    }
    if !prune::apply_decisions(&mut body, &decisions) {
        return source;
    }
    match serde_json::to_vec(&body) {
        Ok(bytes) => Bytes::from(bytes),
        Err(_) => source,
    }
}

/// Asks the optimizer about the candidates and records the attempt. Each candidate gets
/// a decision. On failure, that decision is to keep the source, and the record tells why.
async fn decide(state: &ProxyState, body: &Value, pending: &[Candidate]) -> Decisions {
    let input = prune::admission_input(body, pending);
    let admission_id = uuid::Uuid::now_v7().to_string();
    let (status, error, reply, manifest) = match state.optimizer.decide(input.clone()).await {
        Err(error) => ("optimizer_error", Some(format!("{error:#}")), None, None),
        Ok(reply) => {
            let ids = pending
                .iter()
                .map(|candidate| candidate.tool_use_id.as_str())
                .collect::<Vec<_>>();
            match parse_decision_manifest(&reply.raw_response, &ids) {
                Some(manifest) => ("decided", None, Some(reply), Some(manifest)),
                None => (
                    "malformed_reply",
                    Some("the reply did not match the decision manifest".to_string()),
                    Some(reply),
                    None,
                ),
            }
        }
    };
    let mut decided = Decisions::new();
    let mut items = Vec::new();
    let mut checked = Vec::new();
    let manifest = manifest.map(|manifest| manifest.into_iter().map(Some).collect::<Vec<_>>());
    let decisions = manifest.unwrap_or_else(|| vec![None; pending.len()]);
    for (candidate, decision) in pending.iter().zip(decisions) {
        let source_sha256 = format!("{:x}", Sha256::digest(candidate.source.as_bytes()));
        let admitted = match decision {
            Some(AdmissionDecision::Compact { content, .. }) => admit_compact_text(
                &candidate.source,
                &content,
                &candidate.tool_use_id,
                &admission_id,
                &source_sha256,
                None,
            ),
            Some(AdmissionDecision::Unchanged { .. }) | None => None,
        };
        items.push(serde_json::json!({
            "tool_use_id": candidate.tool_use_id,
            "source_sha256": source_sha256,
            "source_tokens": candidate.source_tokens,
            "admitted_tokens": admitted.as_ref().map(|admitted| admitted.admitted_tokens),
            "saved_tokens": admitted.as_ref().map_or(0, |admitted| admitted.saved_tokens),
            "admitted": admitted.as_ref().map(|admitted| admitted.text.as_str()),
        }));
        let outcome = match (&error, &admitted) {
            (Some(_), _) => Outcome::Error,
            (None, Some(_)) => Outcome::Compacted,
            (None, None) => Outcome::Kept,
        };
        let sent_tokens = admitted
            .as_ref()
            .map_or(candidate.source_tokens, |admitted| admitted.admitted_tokens);
        checked.push((outcome, candidate.source_tokens, sent_tokens));
        decided.insert(
            candidate.tool_use_id.clone(),
            admitted.map(|admitted| admitted.text),
        );
    }
    if let Some(error) = &error {
        tracing::warn!("Smart Prune kept the source: {}", redact_secrets(error));
    }
    let record = serde_json::json!({
        "admission_id": admission_id,
        "thread_id": state.thread_id.map(|id| id.to_string()),
        "status": status,
        "error": error,
        "model_slug": reply.as_ref().map(|reply| reply.model_slug.as_str()),
        "input": input,
        "raw_response": reply.as_ref().map(|reply| reply.raw_response.as_str()),
        "items": items,
    });
    // An admission without a durable record would change a block that nobody can audit.
    let written = write_record(&state.log_dir, &admission_id, &record);
    if written.is_ok()
        && let Some(notify) = &state.on_saved
    {
        for item in &items {
            if item["admitted"].is_string() {
                notify(&serde_json::json!({
                    "admission": admission_id, "call": item["tool_use_id"],
                    "source": item["source_tokens"], "retained": item["admitted_tokens"]
                }));
            }
        }
    }
    if let Ok(mut stats) = state.stats.lock() {
        let model = reply.as_ref().map(|reply| reply.model_slug.as_str());
        for (outcome, source_tokens, sent_tokens) in checked {
            // Without a record, the source goes out unchanged.
            let (outcome, sent_tokens) = if written.is_ok() {
                (outcome, sent_tokens)
            } else {
                (Outcome::Error, source_tokens)
            };
            stats.note_checked(model, outcome, source_tokens, sent_tokens);
        }
    }
    if let Err(error) = written {
        tracing::warn!(
            "Smart Prune record failed; sending the source: {}",
            redact_secrets(&error.to_string())
        );
        return pending
            .iter()
            .map(|candidate| (candidate.tool_use_id.clone(), None))
            .collect();
    }
    decided
}

fn write_record(log_dir: &Path, admission_id: &str, record: &Value) -> io::Result<()> {
    std::fs::create_dir_all(log_dir)?;
    let path = log_dir.join(format!("{admission_id}.json"));
    let temp = log_dir.join(format!(".{admission_id}.json.tmp"));
    std::fs::write(
        &temp,
        redact_secrets(&serde_json::to_string_pretty(record).map_err(io::Error::other)?),
    )?;
    std::fs::rename(temp, path)
}

/// The decisions in each record of `log_dir`. An unreadable record is skipped: its blocks
/// then go out unchanged, which is safe.
fn load_decisions(log_dir: &Path) -> Decisions {
    let Ok(entries) = std::fs::read_dir(log_dir) else {
        return HashMap::new();
    };
    let mut decisions = Decisions::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
            continue;
        }
        let Some(record) = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            continue;
        };
        for item in record
            .get("items")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(id) = item.get("tool_use_id").and_then(Value::as_str) else {
                continue;
            };
            let admitted = item
                .get("admitted")
                .and_then(Value::as_str)
                .map(str::to_string);
            // A redacted audit cannot reconstruct a model-visible secret. Reconsider
            // this result from its real source on the next request after a restart.
            if admitted
                .as_ref()
                .is_some_and(|text| text.contains("[redacted:"))
            {
                continue;
            }
            decisions.insert(id.to_string(), admitted);
        }
    }
    decisions
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
