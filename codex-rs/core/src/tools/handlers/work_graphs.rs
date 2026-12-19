use crate::agent::api::AgentInput;
use crate::agent::api::SpawnRequest;
use crate::agent::child_config::build_agent_spawn_config;
use crate::agent::child_config::validate_spawn_agent_reasoning_effort;
use crate::agent::control::LocalAgentControl;
use crate::agent::status::is_final;
use crate::agent::types::SpawnAgentOptions;
use crate::config::Config;
use crate::config::PermissionProfileSnapshot;
use crate::environment_selection::EnvironmentConfigOrigin;
use crate::environment_selection::TurnEnvironmentSnapshot;
use crate::environment_selection::TurnEnvironmentState;
use crate::environment_selection::retarget_selection;
use crate::function_tool::FunctionCallError;
use crate::session::session::Session;
use crate::session::step_context::StepContext;
use crate::session::turn_context::TurnContext;
use crate::tools::context::FunctionToolOutput;
use crate::tools::context::ToolInvocation;
use crate::tools::context::ToolPayload;
use crate::tools::context::boxed_tool_output;
use crate::tools::handlers::parse_arguments;
use crate::tools::handlers::work_graphs_spec::create_report_agent_work_task_tool;
use crate::tools::handlers::work_graphs_spec::create_run_agent_work_graph_tool;
use crate::tools::registry::CoreToolRuntime;
use crate::tools::registry::ToolExecutor;
use anyhow::anyhow;
use anyhow::bail;
use codex_protocol::ThreadId;
use codex_protocol::error::CodexErrorDetails;
use codex_protocol::intersect_effective_permission_profiles;
use codex_protocol::models::ManagedFileSystemPermissions;
use codex_protocol::models::PermissionProfile;
use codex_protocol::openai_models::CatalogModel;
use codex_protocol::openai_models::ModelOrigin;
use codex_protocol::openai_models::ReasoningEffort;
use codex_protocol::permissions::FileSystemAccessMode;
use codex_protocol::permissions::FileSystemPath;
use codex_protocol::permissions::FileSystemSandboxEntry;
use codex_protocol::permissions::FileSystemSandboxKind;
use codex_protocol::permissions::FileSystemSandboxPolicyContext;
use codex_protocol::permissions::FileSystemSpecialPath;
use codex_protocol::protocol::EnvironmentConfigState;
use codex_protocol::protocol::MultiAgentVersion;
use codex_protocol::protocol::SessionSource;
use codex_protocol::protocol::SubAgentSource;
use codex_protocol::protocol::TurnEnvironmentSelection;
use codex_tools::ToolName;
use codex_tools::ToolSpec;
use codex_user_input::ResolvedUserInput;
use codex_utils_absolute_path::AbsolutePathBuf;
use codex_utils_path_uri::PathUri;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::AsyncReadExt;
use tokio::time::Duration;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use worktrees::WorktreeIsolation;

const DEFAULT_WORK_GRAPH_CONCURRENCY: usize = 4;
const MAX_WORK_GRAPH_CONCURRENCY: usize = 32;
const DEFAULT_TASK_RUNTIME: Duration = Duration::from_secs(60 * 30);
const STATUS_POLL_INTERVAL: Duration = Duration::from_millis(250);
const MAX_WORK_GRAPH_TASKS: usize = 256;

#[derive(Debug, Deserialize)]
struct RunAgentWorkGraphArgs {
    name: String,
    tasks: Vec<WorkTaskArgs>,
    max_concurrency: Option<usize>,
    max_runtime_seconds: Option<u64>,
    #[serde(default)]
    isolation: Option<WorkGraphIsolation>,
}

/// Elpis: `worktree` gives each implement/fix task its own git worktree, merged after the run.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum WorkGraphIsolation {
    Worktree,
}

#[derive(Debug, Deserialize)]
struct WorkTaskArgs {
    id: String,
    kind: codex_state::WorkGraphTaskKind,
    title: String,
    instruction: String,
    provider: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    depends_on: Vec<String>,
    #[serde(default)]
    write_scopes: Vec<String>,
    #[serde(default)]
    acceptance_criteria: Vec<String>,
    environment_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ReportAgentWorkTaskArgs {
    graph_id: String,
    task_id: String,
    outcome: String,
    summary: String,
    #[serde(default)]
    changed_files: Vec<String>,
    #[serde(default)]
    checks: Vec<String>,
    #[serde(default)]
    evidence: Vec<String>,
    #[serde(default)]
    risks: Vec<String>,
    edge_cases_considered: Vec<String>,
    open_questions: Vec<String>,
    what_i_did_not_check: Vec<String>,
    failure_reason: Option<String>,
}

#[derive(Debug, Serialize)]
struct WorkGraphToolResult {
    graph_id: String,
    name: String,
    status: String,
    max_concurrency: usize,
    tasks: Vec<WorkGraphTaskToolResult>,
    event_count: usize,
    error: Option<String>,
    worktree_report: Option<String>,
}

#[derive(Debug, Serialize)]
struct WorkGraphTaskToolResult {
    id: String,
    kind: String,
    status: String,
    assigned_thread_id: Option<String>,
    workspace_path: Option<String>,
    attempt_count: i64,
    result: Option<Value>,
    evidence: Vec<String>,
    failure_reason: Option<String>,
}

#[derive(Debug, Serialize)]
struct ReportToolResult {
    accepted: bool,
    reason: Option<String>,
}

#[derive(Debug, Clone)]
struct RunnerOptions {
    max_concurrency: usize,
    max_runtime: Duration,
    task_configs: HashMap<String, Config>,
    environments: Vec<TurnEnvironmentSelection>,
    isolation: Option<Arc<WorktreeIsolation>>,
}

#[derive(Debug, Clone)]
struct ActiveTask {
    task_id: String,
    started_at: Instant,
}

/// Elpis seam for `spec_plan::add_collaboration_tools`. With `enable_fanout` on, a work-graph
/// worker gets only `report_agent_work_task` (returns `true`: it spawns nothing), and a
/// coordinator with subagents on gets `run_agent_work_graph`.
pub(crate) fn register_tools(
    turn_context: &TurnContext,
    collab_tools_enabled: bool,
    registry: &mut crate::tools::registry::ToolRegistry,
) -> bool {
    if !turn_context
        .config
        .features
        .get()
        .enabled(codex_features::Feature::SpawnCsv)
    {
        return false;
    }
    if is_work_graph_worker_source(&turn_context.session_source) {
        registry.add(ReportAgentWorkTaskHandler);
        return true;
    }
    if collab_tools_enabled {
        registry.add(RunAgentWorkGraphHandler);
    }
    false
}

fn is_work_graph_worker_source(session_source: &SessionSource) -> bool {
    matches!(
        session_source,
        SessionSource::SubAgent(SubAgentSource::Other(label)) if label.starts_with("work_graph:")
    )
}

pub struct RunAgentWorkGraphHandler;

impl ToolExecutor<ToolInvocation> for RunAgentWorkGraphHandler {
    fn tool_name(&self) -> ToolName {
        ToolName::plain("run_agent_work_graph")
    }

    fn spec(&self) -> ToolSpec {
        create_run_agent_work_graph_tool()
    }

    fn handle(&self, invocation: ToolInvocation) -> codex_tools::ToolExecutorFuture<'_> {
        Box::pin(run_work_graph_call(invocation))
    }
}

impl CoreToolRuntime for RunAgentWorkGraphHandler {
    fn matches_kind(&self, payload: &ToolPayload) -> bool {
        matches!(payload, ToolPayload::Function { .. })
    }
}

pub struct ReportAgentWorkTaskHandler;

impl ToolExecutor<ToolInvocation> for ReportAgentWorkTaskHandler {
    fn tool_name(&self) -> ToolName {
        ToolName::plain("report_agent_work_task")
    }

    fn spec(&self) -> ToolSpec {
        create_report_agent_work_task_tool()
    }

    fn handle(&self, invocation: ToolInvocation) -> codex_tools::ToolExecutorFuture<'_> {
        Box::pin(report_work_task_call(invocation))
    }
}

impl CoreToolRuntime for ReportAgentWorkTaskHandler {
    fn matches_kind(&self, payload: &ToolPayload) -> bool {
        matches!(payload, ToolPayload::Function { .. })
    }
}

async fn run_work_graph_call(
    invocation: ToolInvocation,
) -> Result<Box<dyn crate::tools::context::ToolOutput>, FunctionCallError> {
    let ToolInvocation {
        session,
        step_context,
        cancellation_token,
        payload,
        ..
    } = invocation;
    let arguments = function_arguments(payload, "work graph runner")?;
    run_work_graph(session, step_context, cancellation_token, arguments)
        .await
        .map(boxed_tool_output)
}

async fn report_work_task_call(
    invocation: ToolInvocation,
) -> Result<Box<dyn crate::tools::context::ToolOutput>, FunctionCallError> {
    let ToolInvocation {
        session, payload, ..
    } = invocation;
    let arguments = function_arguments(payload, "work graph reporter")?;
    report_work_task(session, arguments)
        .await
        .map(boxed_tool_output)
}

fn function_arguments(
    payload: ToolPayload,
    handler_name: &str,
) -> Result<String, FunctionCallError> {
    match payload {
        ToolPayload::Function { arguments } => Ok(arguments),
        _ => Err(FunctionCallError::RespondToModel(format!(
            "{handler_name} received unsupported payload"
        ))),
    }
}

async fn run_work_graph(
    session: Arc<Session>,
    step_context: Arc<StepContext>,
    cancellation_token: CancellationToken,
    arguments: String,
) -> Result<FunctionToolOutput, FunctionCallError> {
    let prepared = prepare_work_graph(&session, &step_context, &arguments).await?;
    run_prepared_work_graph(session, step_context, cancellation_token, prepared).await
}

pub(crate) struct PreparedWorkGraph {
    pub(crate) graph_id: String,
    options: RunnerOptions,
    db: Arc<codex_state::StateRuntime>,
    cleanup: AbortedGraphCleanup,
}

pub(crate) async fn prepare_work_graph(
    session: &Arc<Session>,
    step_context: &Arc<StepContext>,
    arguments: &str,
) -> Result<PreparedWorkGraph, FunctionCallError> {
    let args: RunAgentWorkGraphArgs = parse_arguments(arguments)?;
    validate_runner_args(&args)?;
    let db = required_state_db(session)?;
    let mut options = build_runner_options(session, step_context, &args).await?;
    let selections = options.environments.clone();
    let default_environment = selections.first().ok_or_else(|| {
        FunctionCallError::RespondToModel(
            "run_agent_work_graph requires at least one selected environment".to_string(),
        )
    })?;

    let graph_id = Uuid::new_v4().to_string();
    if args.isolation == Some(WorkGraphIsolation::Worktree) {
        options.isolation = plan_worktree_isolation(
            graph_id.as_str(),
            &args,
            selections.as_slice(),
            default_environment,
            &step_context.turn.config,
        )?
        .map(Arc::new);
    }
    let tasks = args
        .tasks
        .iter()
        .enumerate()
        .map(|(ordinal, task)| {
            let environment = resolve_task_environment(
                selections.as_slice(),
                default_environment,
                task.environment_id.as_deref(),
            )?;
            Ok(codex_state::WorkGraphTaskCreateParams {
                task_id: task.id.clone(),
                ordinal: i64::try_from(ordinal).map_err(|_| {
                    FunctionCallError::RespondToModel("too many work graph tasks".to_string())
                })?,
                title: task.title.clone(),
                instruction: task.instruction.clone(),
                provider: Some(options.task_configs[&task.id].model_provider_id.clone()),
                model: options.task_configs[&task.id].model.clone(),
                kind: task.kind,
                dependencies: task.depends_on.clone(),
                write_scopes: normalize_scopes(task.write_scopes.as_slice())?,
                acceptance_criteria: task.acceptance_criteria.clone(),
                environment_id: Some(environment.environment_id.clone()),
                workspace_path: Some(
                    options
                        .isolation
                        .as_ref()
                        .and_then(|isolation| isolation.task_cwd(task.id.as_str()))
                        .map_or_else(
                            || native_workspace_path(&environment.cwd),
                            |cwd| cwd.as_path().display().to_string(),
                        ),
                ),
            })
        })
        .collect::<Result<Vec<_>, FunctionCallError>>()?;

    // Invalid requests must not supersede a previously persisted graph.
    codex_state::validate_work_graph_tasks(&tasks)
        .map_err(|err| FunctionCallError::RespondToModel(format!("invalid work graph: {err}")))?;

    db.fail_unfinished_work_graphs_for_root(
        session.thread_id.to_string().as_str(),
        "superseded by a new work graph run after coordinator interruption",
    )
    .await
    .map_err(storage_error)?;

    db.create_work_graph(
        &codex_state::WorkGraphCreateParams {
            id: graph_id.clone(),
            root_thread_id: session.thread_id.to_string(),
            name: args.name.clone(),
            max_concurrency: options.max_concurrency,
        },
        tasks.as_slice(),
    )
    .await
    .map_err(|err| FunctionCallError::RespondToModel(format!("invalid work graph: {err}")))?;
    let cleanup = AbortedGraphCleanup {
        session: Arc::clone(session),
        db: Arc::clone(&db),
        graph_id: graph_id.clone(),
        isolation: options.isolation.clone(),
        armed: true,
    };
    db.mark_work_graph_running(graph_id.as_str())
        .await
        .map_err(storage_error)?;
    Ok(PreparedWorkGraph {
        graph_id,
        options,
        db,
        cleanup,
    })
}

pub(crate) async fn run_prepared_work_graph(
    session: Arc<Session>,
    step_context: Arc<StepContext>,
    cancellation_token: CancellationToken,
    prepared: PreparedWorkGraph,
) -> Result<FunctionToolOutput, FunctionCallError> {
    let PreparedWorkGraph {
        graph_id,
        options,
        db,
        cleanup: mut abort_guard,
    } = prepared;
    let scheduled = run_scheduler(
        Arc::clone(&session),
        Arc::clone(&step_context),
        Arc::clone(&db),
        graph_id.as_str(),
        &options,
        &cancellation_token,
    )
    .await;
    abort_guard.armed = false;
    if let Err(err) = scheduled {
        let message = format!("work graph scheduler failed: {err}");
        let graph_error = release_worktrees(
            db.as_ref(),
            graph_id.as_str(),
            options.isolation.as_deref(),
            message.as_str(),
        )
        .await;
        if let Ok(tasks) = db.list_work_graph_tasks(graph_id.as_str()).await {
            for task in tasks {
                if !task.status.is_final() {
                    let _ = db
                        .mark_work_graph_task_failed(
                            graph_id.as_str(),
                            task.task_id.as_str(),
                            message.as_str(),
                        )
                        .await;
                }
            }
        }
        let _ = db
            .finish_work_graph(
                graph_id.as_str(),
                codex_state::WorkGraphStatus::Failed,
                Some(graph_error.as_str()),
            )
            .await;
    }

    render_graph_result(db, graph_id.as_str()).await
}

async fn report_work_task(
    session: Arc<Session>,
    arguments: String,
) -> Result<FunctionToolOutput, FunctionCallError> {
    let args: ReportAgentWorkTaskArgs = parse_arguments(arguments.as_str())?;
    let db = required_state_db(&session)?;
    let tasks = db
        .list_work_graph_tasks(args.graph_id.as_str())
        .await
        .map_err(storage_error)?;
    let Some(task) = tasks.iter().find(|task| task.task_id == args.task_id) else {
        return tool_json(&ReportToolResult {
            accepted: false,
            reason: Some("unknown graph or task id".to_string()),
        });
    };
    if args.summary.trim().is_empty() {
        return tool_json(&ReportToolResult {
            accepted: false,
            reason: Some("work graph reports require a non-empty summary".to_string()),
        });
    }

    let invalid_files =
        changed_files_outside_scopes(args.changed_files.as_slice(), task.write_scopes.as_slice())?;
    if !invalid_files.is_empty() {
        return tool_json(&ReportToolResult {
            accepted: false,
            reason: Some(format!(
                "changed files outside declared write scopes: {}",
                invalid_files.join(", ")
            )),
        });
    }
    let mut undeclared_changed_files = BTreeSet::new();
    if task.kind.is_writable() {
        let baseline = task.baseline.as_ref().ok_or_else(|| {
            FunctionCallError::Fatal(format!(
                "writable task `{}` has no engine-owned baseline",
                task.task_id
            ))
        })?;
        let current = snapshot_task_scopes(task).await.map_err(|err| {
            FunctionCallError::Fatal(format!(
                "failed to measure changed files for task `{}`: {err}",
                task.task_id
            ))
        })?;
        let actual = changed_paths(baseline, &current)?;
        let outside_scopes = changed_files_outside_scopes(
            &actual.iter().cloned().collect::<Vec<_>>(),
            &task.write_scopes,
        )?;
        if !outside_scopes.is_empty() {
            return tool_json(&ReportToolResult {
                accepted: false,
                reason: Some(format!(
                    "measured changed files outside declared write scopes: {}",
                    outside_scopes.join(", ")
                )),
            });
        }
        let declared = args
            .changed_files
            .iter()
            .map(|path| normalize_repo_path(path))
            .collect::<Result<BTreeSet<_>, _>>()?;
        if !declared.is_subset(&actual) {
            return tool_json(&ReportToolResult {
                accepted: false,
                reason: Some(format!(
                    "declared changed files include paths without measured changes; measured: [{}], declared: [{}]",
                    actual.iter().cloned().collect::<Vec<_>>().join(", "),
                    declared.iter().cloned().collect::<Vec<_>>().join(", ")
                )),
            });
        }
        undeclared_changed_files = actual.difference(&declared).cloned().collect();
    }

    let result = serde_json::json!({
        "summary": args.summary,
        "changed_files": args.changed_files,
        "undeclared_changed_files": undeclared_changed_files,
        "checks": args.checks,
        "risks": args.risks,
        "edge_cases_considered": args.edge_cases_considered,
        "open_questions": args.open_questions,
        "what_i_did_not_check": args.what_i_did_not_check,
    });
    let thread_id = session.thread_id.to_string();
    let accepted = match args.outcome.as_str() {
        "succeeded" => {
            if task.kind.is_writable() && args.changed_files.is_empty() {
                return tool_json(&ReportToolResult {
                    accepted: false,
                    reason: Some(
                        "successful implement and fix reports require at least one attributable changed file"
                            .to_string(),
                    ),
                });
            }
            if args.evidence.is_empty()
                || args.evidence.iter().any(|item| item.trim().is_empty())
                || args.checks.is_empty()
                || args.checks.iter().any(|item| item.trim().is_empty())
            {
                return tool_json(&ReportToolResult {
                    accepted: false,
                    reason: Some(
                        "successful work graph reports require non-empty checks and evidence"
                            .to_string(),
                    ),
                });
            }
            db.report_work_graph_task_success(
                args.graph_id.as_str(),
                args.task_id.as_str(),
                thread_id.as_str(),
                &codex_state::WorkGraphTaskReport {
                    result,
                    evidence: args.evidence,
                },
            )
            .await
            .map_err(storage_error)?
        }
        "failed" => {
            let reason = args
                .failure_reason
                .as_deref()
                .filter(|reason| !reason.trim().is_empty())
                .ok_or_else(|| {
                    FunctionCallError::RespondToModel(
                        "failed work graph reports require failure_reason".to_string(),
                    )
                })?;
            db.report_work_graph_task_failure(
                args.graph_id.as_str(),
                args.task_id.as_str(),
                thread_id.as_str(),
                reason,
                Some(&result),
            )
            .await
            .map_err(storage_error)?
        }
        other => {
            return Err(FunctionCallError::RespondToModel(format!(
                "outcome must be `succeeded` or `failed`, got `{other}`"
            )));
        }
    };

    tool_json(&ReportToolResult {
        accepted,
        reason: (!accepted)
            .then(|| "report was not sent by the currently assigned worker".to_string()),
    })
}

fn validate_runner_args(args: &RunAgentWorkGraphArgs) -> Result<(), FunctionCallError> {
    if args.name.trim().is_empty() {
        return Err(FunctionCallError::RespondToModel(
            "work graph name must be non-empty".to_string(),
        ));
    }
    if args.tasks.is_empty() {
        return Err(FunctionCallError::RespondToModel(
            "work graph must contain at least one task".to_string(),
        ));
    }
    if args.tasks.len() > MAX_WORK_GRAPH_TASKS {
        return Err(FunctionCallError::RespondToModel(format!(
            "work graph has {} tasks; maximum is {MAX_WORK_GRAPH_TASKS}",
            args.tasks.len()
        )));
    }
    for task in &args.tasks {
        if task.kind.is_writable()
            && !args.tasks.iter().any(|candidate| {
                candidate.kind == codex_state::WorkGraphTaskKind::Verify
                    && candidate.depends_on.contains(&task.id)
                    && candidate.environment_id == task.environment_id
            })
        {
            return Err(FunctionCallError::RespondToModel(format!(
                "writable task `{}` requires an independent verification task in the same environment",
                task.id
            )));
        }
    }
    if args.max_concurrency == Some(0) {
        return Err(FunctionCallError::RespondToModel(
            "max_concurrency must be at least 1".to_string(),
        ));
    }
    if args.max_runtime_seconds == Some(0) {
        return Err(FunctionCallError::RespondToModel(
            "max_runtime_seconds must be at least 1".to_string(),
        ));
    }
    Ok(())
}

fn resolve_task_spawn_config(
    base: &Config,
    provider: Option<&str>,
    model: Option<&str>,
) -> anyhow::Result<Config> {
    if provider.is_some() && model.is_none() {
        bail!("an explicit provider requires an explicit model");
    }
    let provider_id = provider.unwrap_or(base.model_provider_id.as_str());
    if provider_id.is_empty()
        || provider_id.len() > 128
        || !provider_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
        || matches!(
            provider_id.to_ascii_lowercase().as_str(),
            "claude" | "agy" | "antigravity"
        )
    {
        bail!("unsupported native work graph provider `{provider_id}`");
    }
    if let Some(required) = base
        .config_layer_stack
        .requirements()
        .model_provider
        .as_ref()
        && required.value != provider_id
    {
        bail!(
            "managed policy requires model provider `{}`",
            required.value
        );
    }
    let model = model
        .or(base.model.as_deref())
        .ok_or_else(|| anyhow!("work graph task has no effective model"))?;
    if model.is_empty()
        || model.len() > 256
        || model.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        bail!("work graph model must be a nonempty model ID without whitespace");
    }
    let lower_model = model.to_ascii_lowercase();
    if ["claude/", "agy/", "antigravity/"]
        .iter()
        .any(|prefix| lower_model.starts_with(prefix))
    {
        bail!("subscription models cannot run as native work graph workers");
    }
    let mut config = base.clone();
    if provider.is_some() {
        config.model_provider = base
            .model_providers
            .get(provider_id)
            .ok_or_else(|| anyhow!("unknown native work graph provider `{provider_id}`"))?
            .clone();
    }
    config.model_provider_id = provider_id.to_string();
    config.model = Some(model.to_string());
    Ok(config)
}

/// Validate the requested effort against the task's model. As for agent roles, the provider
/// decides when the model has no catalog entry and its metadata was synthesized.
fn apply_task_reasoning_effort(
    config: &mut Config,
    requested: Option<&ReasoningEffort>,
    model_info: &CatalogModel,
) -> Result<(), String> {
    let Some(requested) = requested else {
        return Ok(());
    };
    if model_info.origin != ModelOrigin::Synthetic {
        let model = config.model.as_deref().unwrap_or(model_info.slug.as_str());
        validate_spawn_agent_reasoning_effort(
            model,
            &model_info.supported_reasoning_levels,
            requested,
        )?;
    }
    config.model_reasoning_effort = Some(requested.clone());
    Ok(())
}

async fn build_runner_options(
    session: &Arc<Session>,
    step_context: &StepContext,
    args: &RunAgentWorkGraphArgs,
) -> Result<RunnerOptions, FunctionCallError> {
    let turn = &step_context.turn;
    if !turn
        .config
        .features
        .get()
        .enabled(codex_features::Feature::SpawnCsv)
    {
        return Err(FunctionCallError::RespondToModel(
            "work graphs are disabled; enable the enable_fanout feature before running a workflow"
                .to_string(),
        ));
    }
    if turn.multi_agent_version == MultiAgentVersion::Disabled {
        return Err(FunctionCallError::RespondToModel(
            "multi-agent runtime is disabled; this session cannot run a work graph".to_string(),
        ));
    }
    let agent_limit = turn
        .config
        .effective_agent_max_threads(turn.multi_agent_version);
    if agent_limit == Some(0) {
        return Err(FunctionCallError::RespondToModel(
            "agent thread limit is zero; this session cannot run a work graph".to_string(),
        ));
    }
    let requested = args
        .max_concurrency
        .unwrap_or(DEFAULT_WORK_GRAPH_CONCURRENCY)
        .clamp(1, MAX_WORK_GRAPH_CONCURRENCY);
    let max_concurrency = agent_limit.map_or(requested, |limit| requested.min(limit.max(1)));
    let base_instructions = session.get_base_instructions().await;
    let spawn_config = build_agent_spawn_config(
        &base_instructions,
        step_context,
        &step_context.inherited_permissions(),
    )
    .map_err(FunctionCallError::RespondToModel)?;
    let mut task_configs = HashMap::new();
    for task in &args.tasks {
        let refuse = |error: String| {
            FunctionCallError::RespondToModel(format!("task `{}`: {error}", task.id))
        };
        let mut config = resolve_task_spawn_config(
            &spawn_config,
            task.provider.as_deref(),
            task.model.as_deref(),
        )
        .map_err(|error| refuse(error.to_string()))?;
        if task.reasoning_effort.is_some() {
            let model = config.model.clone().unwrap_or_default();
            let model_info = session
                .services
                .models_manager
                .get_model_info(model.as_str(), &config.to_models_manager_config())
                .await;
            apply_task_reasoning_effort(&mut config, task.reasoning_effort.as_ref(), &model_info)
                .map_err(refuse)?;
        }
        task_configs.insert(task.id.clone(), config);
    }

    Ok(RunnerOptions {
        max_concurrency,
        max_runtime: args
            .max_runtime_seconds
            .map(Duration::from_secs)
            .unwrap_or(DEFAULT_TASK_RUNTIME),
        task_configs,
        environments: step_context
            .inherited_environments
            .refresh_readiness()
            .to_selections(),
        isolation: None,
    })
}

/// Elpis: plans the worktrees of an isolated run in the repository of its writers' environment.
fn plan_worktree_isolation(
    graph_id: &str,
    args: &RunAgentWorkGraphArgs,
    selections: &[TurnEnvironmentSelection],
    default_environment: &TurnEnvironmentSelection,
    config: &Config,
) -> Result<Option<WorktreeIsolation>, FunctionCallError> {
    let Some(writer) = args.tasks.iter().find(|task| task.kind.is_writable()) else {
        return Ok(None);
    };
    let environment = resolve_task_environment(
        selections,
        default_environment,
        writer.environment_id.as_deref(),
    )?;
    let refuse =
        |err: String| FunctionCallError::RespondToModel(format!("worktree isolation: {err}"));
    let cwd = environment
        .cwd
        .to_abs_path()
        .map_err(|err| refuse(format!("the environment is not a local folder: {err}")))?;
    WorktreeIsolation::plan(
        graph_id,
        cwd.as_path(),
        configured_worktree_root(config).as_deref(),
        args.tasks.as_slice(),
    )
    .map_err(|err| refuse(err.to_string()))
}

/// The desktop's `desktop.git-worktree-root`, when set to an absolute folder.
fn configured_worktree_root(config: &Config) -> Option<PathBuf> {
    let merged = config.config_layer_stack.effective_config();
    let root = merged
        .get("desktop")?
        .get("git-worktree-root")?
        .as_str()?
        .trim();
    let root = PathBuf::from(root);
    root.is_absolute().then_some(root)
}

async fn run_scheduler(
    session: Arc<Session>,
    step_context: Arc<StepContext>,
    db: Arc<codex_state::StateRuntime>,
    graph_id: &str,
    options: &RunnerOptions,
    cancellation_token: &CancellationToken,
) -> anyhow::Result<()> {
    let turn = Arc::clone(&step_context.turn);
    let mut active = HashMap::<ThreadId, ActiveTask>::new();
    loop {
        if cancellation_token.is_cancelled() {
            cancel_running_graph(
                Arc::clone(&session),
                Arc::clone(&db),
                graph_id,
                &mut active,
                options.isolation.as_deref(),
            )
            .await?;
            return Ok(());
        }
        let mut tasks = db.list_work_graph_tasks(graph_id).await?;
        block_tasks_with_failed_dependencies(db.as_ref(), graph_id, tasks.as_slice()).await?;

        reap_terminal_and_stale_tasks(
            Arc::clone(&session),
            Arc::clone(&db),
            graph_id,
            &mut active,
            options.max_runtime,
        )
        .await?;
        tasks = db.list_work_graph_tasks(graph_id).await?;
        if let Some(isolation) = &options.isolation {
            isolation.commit_verified_writers(tasks.as_slice())?;
        }

        if tasks.iter().all(|task| task.status.is_final()) && active.is_empty() {
            let failed = tasks.iter().any(|task| {
                matches!(
                    task.status,
                    codex_state::WorkGraphTaskStatus::Failed
                        | codex_state::WorkGraphTaskStatus::Blocked
                        | codex_state::WorkGraphTaskStatus::Cancelled
                )
            });
            let message = "one or more work graph tasks failed or were blocked";
            let error = match (&options.isolation, failed) {
                (_, true) => Some(
                    release_worktrees(db.as_ref(), graph_id, options.isolation.as_deref(), message)
                        .await,
                ),
                (None, false) => None,
                (Some(isolation), false) => {
                    let merged = isolation.merge_into_root(tasks.as_slice());
                    let (Ok(report) | Err(report)) = &merged;
                    record_worktree_report(db.as_ref(), graph_id, report).await?;
                    merged.err()
                }
            };
            match error {
                Some(error) => {
                    db.finish_work_graph(
                        graph_id,
                        codex_state::WorkGraphStatus::Failed,
                        Some(error.as_str()),
                    )
                    .await?
                }
                None => {
                    db.finish_work_graph(graph_id, codex_state::WorkGraphStatus::Succeeded, None)
                        .await?
                }
            };
            return Ok(());
        }

        let slots = options.max_concurrency.saturating_sub(active.len());
        let ready = select_ready_tasks(tasks.as_slice(), slots);
        let mut progressed = false;
        for task in ready {
            if let Some(isolation) = &options.isolation
                && task.kind.is_writable()
                && let Err(reason) = isolation.create_writer_worktree(&task, tasks.as_slice())
            {
                db.mark_work_graph_task_failed(graph_id, task.task_id.as_str(), reason.as_str())
                    .await?;
                progressed = true;
                continue;
            }
            // Elpis: an isolated task's environment moves to its worktree.
            let worktree_cwd = options
                .isolation
                .as_ref()
                .and_then(|isolation| isolation.task_cwd(task.task_id.as_str()))
                .map(|cwd| PathUri::from_abs_path(&cwd));
            // Elpis: a worker started later in the run takes the permissions accepted now.
            let current_step = session
                .with_current_permissions(Arc::clone(&step_context))
                .await;
            let setup = async {
                let prompt = build_worker_prompt(&task, tasks.as_slice())?;
                let mut environments = task_environment_selection(
                    options.environments.as_slice(),
                    task.environment_id.as_deref(),
                )?;
                if let Some(cwd) = &worktree_cwd {
                    retarget_selection(&mut environments[0], cwd);
                }
                let task_config = options
                    .task_configs
                    .get(&task.task_id)
                    .ok_or_else(|| anyhow!("task has no validated provider configuration"))?;
                if task.provider.as_deref() != Some(task_config.model_provider_id.as_str())
                    || task.model != task_config.model
                {
                    bail!(
                        "persisted task provider/model does not match its validated configuration"
                    );
                }
                let mut base_config =
                    resolve_task_spawn_config(task_config, None, task.model.as_deref())?;
                let current_step = current_step
                    .map_err(|err| anyhow::anyhow!("permissions are invalid: {err}"))?;
                current_step
                    .inherited_permissions()
                    .apply_to(&mut base_config)
                    .map_err(anyhow::Error::msg)?;
                let spawn_config = scoped_spawn_config(&base_config, &task, &environments[0])?;
                let bindings = scoped_worker_bindings(
                    &current_step.inherited_environments,
                    &environments[0].environment_id,
                    worktree_cwd.as_ref(),
                    spawn_config.permissions.effective_permission_profile(),
                )?;
                let baseline = if task.kind.is_writable() {
                    Some(snapshot_task_scopes(&task).await?)
                } else {
                    None
                };
                Ok::<_, anyhow::Error>((prompt, bindings, spawn_config, baseline))
            }
            .await;
            let (prompt, bindings, spawn_config, baseline) = match setup {
                Ok(setup) => setup,
                Err(err) => {
                    db.mark_work_graph_task_failed(
                        graph_id,
                        task.task_id.as_str(),
                        format!("worker setup failed: {err}").as_str(),
                    )
                    .await?;
                    progressed = true;
                    continue;
                }
            };
            let spawned = session
                .services
                .agent_control
                .spawn(SpawnRequest {
                    caller: session.thread_id,
                    config: spawn_config,
                    input: AgentInput::UserInput(vec![ResolvedUserInput::text(prompt)]),
                    source: SessionSource::SubAgent(SubAgentSource::Other(format!(
                        "work_graph:{graph_id}:{}",
                        task.task_id
                    ))),
                    options: SpawnAgentOptions {
                        request_country: step_context.settings.request_country().clone(),
                        parent_thread_id: Some(session.thread_id),
                        parent_turn_id: Some(turn.sub_id.clone()),
                        root_turn_id: turn.turn_metadata_state.root_turn_id(),
                        turn_trigger: turn.turn_metadata_state.current_turn_trigger(),
                        inherited_client_metadata: turn
                            .turn_metadata_state
                            .client_metadata_for_child(),
                        environments: Some(bindings),
                        disabled_plugin_ids: Some(turn.disabled_plugin_ids.clone()),
                        ..Default::default()
                    },
                })
                .await;
            let thread_id = match spawned {
                Ok((agent, _)) => agent.thread_id,
                Err(err)
                    if matches!(err.details(), CodexErrorDetails::AgentLimitReached { .. }) =>
                {
                    break;
                }
                Err(err) => {
                    db.mark_work_graph_task_failed(
                        graph_id,
                        task.task_id.as_str(),
                        format!("failed to spawn worker: {err}").as_str(),
                    )
                    .await?;
                    progressed = true;
                    continue;
                }
            };
            let assigned = db
                .mark_work_graph_task_running_with_thread(
                    graph_id,
                    task.task_id.as_str(),
                    thread_id.to_string().as_str(),
                    baseline.as_ref(),
                )
                .await;
            match assigned {
                Ok(true) => {}
                Ok(false) => {
                    let _ = local_control(&session).shutdown_live_agent(thread_id).await;
                    continue;
                }
                Err(err) => {
                    let _ = local_control(&session).shutdown_live_agent(thread_id).await;
                    return Err(err);
                }
            };
            active.insert(
                thread_id,
                ActiveTask {
                    task_id: task.task_id,
                    started_at: Instant::now(),
                },
            );
            progressed = true;
        }

        if !progressed {
            wait_for_status_change(cancellation_token).await;
        }
    }
}

async fn cancel_running_graph(
    session: Arc<Session>,
    db: Arc<codex_state::StateRuntime>,
    graph_id: &str,
    active: &mut HashMap<ThreadId, ActiveTask>,
    isolation: Option<&WorktreeIsolation>,
) -> anyhow::Result<()> {
    for thread_id in active.keys().copied() {
        let _ = local_control(&session).shutdown_live_agent(thread_id).await;
    }
    active.clear();
    for task in db.list_work_graph_tasks(graph_id).await? {
        if !task.status.is_final() {
            db.mark_work_graph_task_cancelled(
                graph_id,
                task.task_id.as_str(),
                "coordinator turn was cancelled",
            )
            .await?;
        }
    }
    let message = release_worktrees(
        db.as_ref(),
        graph_id,
        isolation,
        "coordinator turn was cancelled",
    )
    .await;
    db.finish_work_graph(
        graph_id,
        codex_state::WorkGraphStatus::Cancelled,
        Some(message.as_str()),
    )
    .await?;
    Ok(())
}

/// Elpis: a stopped isolated run keeps every worktree holding work, and says where.
async fn release_worktrees(
    db: &codex_state::StateRuntime,
    graph_id: &str,
    isolation: Option<&WorktreeIsolation>,
    message: &str,
) -> String {
    let Some(isolation) = isolation else {
        return message.to_string();
    };
    let report = isolation.release_after_stop();
    if let Err(err) = record_worktree_report(db, graph_id, report.as_str()).await {
        tracing::warn!("failed to record the worktree report of work graph {graph_id}: {err}");
    }
    format!("{message}. {report}")
}

async fn record_worktree_report(
    db: &codex_state::StateRuntime,
    graph_id: &str,
    report: &str,
) -> anyhow::Result<()> {
    db.record_work_graph_event(
        graph_id,
        None,
        codex_state::WORKTREE_REPORT_EVENT,
        &serde_json::json!({ "text": report }),
    )
    .await
}

async fn block_tasks_with_failed_dependencies(
    db: &codex_state::StateRuntime,
    graph_id: &str,
    tasks: &[codex_state::WorkGraphTask],
) -> anyhow::Result<()> {
    let statuses: BTreeMap<&str, codex_state::WorkGraphTaskStatus> = tasks
        .iter()
        .map(|task| (task.task_id.as_str(), task.status))
        .collect();
    for task in tasks
        .iter()
        .filter(|task| task.status == codex_state::WorkGraphTaskStatus::Pending)
    {
        let failed_dependency = task.dependencies.iter().find(|dependency| {
            statuses.get(dependency.as_str()).is_some_and(|status| {
                matches!(
                    status,
                    codex_state::WorkGraphTaskStatus::Failed
                        | codex_state::WorkGraphTaskStatus::Blocked
                        | codex_state::WorkGraphTaskStatus::Cancelled
                )
            })
        });
        if let Some(dependency) = failed_dependency {
            db.mark_work_graph_task_blocked(
                graph_id,
                task.task_id.as_str(),
                format!("prerequisite `{dependency}` did not succeed").as_str(),
            )
            .await?;
        }
    }
    Ok(())
}

fn select_ready_tasks(
    tasks: &[codex_state::WorkGraphTask],
    limit: usize,
) -> Vec<codex_state::WorkGraphTask> {
    if limit == 0 {
        return Vec::new();
    }
    let statuses: BTreeMap<&str, codex_state::WorkGraphTaskStatus> = tasks
        .iter()
        .map(|task| (task.task_id.as_str(), task.status))
        .collect();
    let mut occupied: Vec<&codex_state::WorkGraphTask> = tasks
        .iter()
        .filter(|task| task.status == codex_state::WorkGraphTaskStatus::Running)
        .collect();
    let mut selected = Vec::new();
    for task in tasks
        .iter()
        .filter(|task| task.status == codex_state::WorkGraphTaskStatus::Pending)
    {
        let dependencies_succeeded = task.dependencies.iter().all(|dependency| {
            statuses.get(dependency.as_str()) == Some(&codex_state::WorkGraphTaskStatus::Succeeded)
        });
        if !dependencies_succeeded
            || occupied
                .iter()
                .any(|active| tasks_have_write_conflict(task, active))
        {
            continue;
        }
        selected.push(task.clone());
        occupied.push(task);
        if selected.len() == limit {
            break;
        }
    }
    selected
}

fn tasks_have_write_conflict(
    first: &codex_state::WorkGraphTask,
    second: &codex_state::WorkGraphTask,
) -> bool {
    if first.environment_id != second.environment_id
        || first.workspace_path != second.workspace_path
    {
        return false;
    }
    !first.write_scopes.is_empty() && !second.write_scopes.is_empty()
}

async fn reap_terminal_and_stale_tasks(
    session: Arc<Session>,
    db: Arc<codex_state::StateRuntime>,
    graph_id: &str,
    active: &mut HashMap<ThreadId, ActiveTask>,
    max_runtime: Duration,
) -> anyhow::Result<()> {
    let tasks = db.list_work_graph_tasks(graph_id).await?;
    let by_id: BTreeMap<&str, &codex_state::WorkGraphTask> = tasks
        .iter()
        .map(|task| (task.task_id.as_str(), task))
        .collect();
    let mut remove = Vec::new();
    for (thread_id, active_task) in active.iter() {
        let Some(task) = by_id.get(active_task.task_id.as_str()) else {
            remove.push(*thread_id);
            continue;
        };
        if task.status.is_final() {
            remove.push(*thread_id);
            continue;
        }
        if active_task.started_at.elapsed() >= max_runtime {
            db.mark_work_graph_task_failed(
                graph_id,
                active_task.task_id.as_str(),
                format!("worker exceeded max runtime of {max_runtime:?}").as_str(),
            )
            .await?;
            remove.push(*thread_id);
            continue;
        }
        let status = local_control(&session).get_status(*thread_id).await;
        if is_final(&status) {
            db.mark_work_graph_task_failed(
                graph_id,
                active_task.task_id.as_str(),
                "worker finished without an accepted report_agent_work_task call",
            )
            .await?;
            remove.push(*thread_id);
        }
    }
    for thread_id in remove {
        let _ = local_control(&session).shutdown_live_agent(thread_id).await;
        active.remove(&thread_id);
    }
    Ok(())
}

/// Workers report through the database, so the scheduler polls rather than subscribing.
async fn wait_for_status_change(cancellation_token: &CancellationToken) {
    tokio::select! {
        _ = tokio::time::sleep(STATUS_POLL_INTERVAL) => {}
        _ = cancellation_token.cancelled() => {}
    }
}

fn build_worker_prompt(
    task: &codex_state::WorkGraphTask,
    all_tasks: &[codex_state::WorkGraphTask],
) -> anyhow::Result<String> {
    let dependency_evidence: Vec<Value> = task
        .dependencies
        .iter()
        .filter_map(|dependency| {
            all_tasks
                .iter()
                .find(|candidate| &candidate.task_id == dependency)
        })
        .map(|dependency| {
            serde_json::json!({
                "task_id": dependency.task_id,
                "result": dependency.result,
                "evidence": dependency.evidence,
            })
        })
        .collect();
    let dependencies_json = serde_json::to_string_pretty(&dependency_evidence)?;
    let scopes = if task.write_scopes.is_empty() {
        "READ-ONLY: do not modify files.".to_string()
    } else {
        task.write_scopes
            .iter()
            .map(|scope| format!("- {scope}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let criteria = if task.acceptance_criteria.is_empty() {
        "- Return concrete evidence for the requested behavior.".to_string()
    } else {
        task.acceptance_criteria
            .iter()
            .map(|criterion| format!("- {criterion}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    Ok(format!(
        "You are a bounded worker in a deterministic Elpis work graph.\n\
Graph ID: {graph_id}\n\
Task ID: {task_id}\n\
Task kind: {task_kind}\n\
Title: {title}\n\
Workspace: {workspace}\n\n\
Instruction:\n{instruction}\n\n\
Allowed write scopes:\n{scopes}\n\n\
Acceptance criteria:\n{criteria}\n\n\
Accepted prerequisite results:\n{dependencies_json}\n\n\
Authority limits:\n\
- Do not create, delete, reorder, or otherwise mutate the work graph.\n\
- Do not merge, rebase, push, or alter another task's branch/worktree.\n\
- Do not modify files outside the declared write scopes.\n\
- Do not delegate or spawn another agent.\n\
- Stop after one terminal report.\n\n\
Before stopping, call `report_agent_work_task` exactly once with graph_id `{graph_id}`, task_id `{task_id}`, outcome `succeeded` or `failed`, a concise summary, repository-relative changed_files, checks, concrete evidence, risks, edge_cases_considered, open_questions, what_i_did_not_check, and failure_reason when failed. A writable success without changed files, a success without evidence, or a report with out-of-scope files is rejected.",
        graph_id = task.graph_id,
        task_id = task.task_id,
        task_kind = task.kind.as_str(),
        title = task.title,
        workspace = task
            .workspace_path
            .as_deref()
            .unwrap_or("selected environment"),
        instruction = task.instruction,
    ))
}

fn task_environment_selection(
    selections: &[TurnEnvironmentSelection],
    environment_id: Option<&str>,
) -> anyhow::Result<Vec<TurnEnvironmentSelection>> {
    let selected = environment_id.map_or_else(
        || selections.first(),
        |environment_id| {
            selections
                .iter()
                .find(|selection| selection.environment_id == environment_id)
        },
    );
    selected
        .cloned()
        .map(|selection| vec![selection])
        .ok_or_else(|| anyhow::anyhow!("selected work graph environment is no longer available"))
}

/// Thread-owned executors use the worker configuration. An owner-supplied configuration
/// travels with its attachment and would otherwise override the graph's write limits.
fn scoped_worker_bindings(
    inherited: &TurnEnvironmentSnapshot,
    environment_id: &str,
    worktree_cwd: Option<&PathUri>,
    requested: PermissionProfile,
) -> anyhow::Result<TurnEnvironmentSnapshot> {
    let inherited = inherited.refresh_readiness();
    let owner = inherited.resolve_env(Some(environment_id))?;
    let mut bindings = match worktree_cwd {
        Some(cwd) => inherited.narrowed_to_worktree(environment_id, cwd),
        None => inherited.narrowed_to(environment_id),
    };
    if owner.config_origin == EnvironmentConfigOrigin::Thread {
        return Ok(bindings);
    }

    // Resolve the owner's roots before retargeting. Moving a worker into a worktree
    // must not turn a grant for the original directory into a grant for the new one.
    let authority = owner.permission_profile_with_workspace_roots();
    let [TurnEnvironmentState::Ready(worker)] = bindings.environments.as_mut_slice() else {
        bail!("worker environment `{environment_id}` is not ready");
    };
    let bounded = if authority == requested {
        requested
    } else {
        if owner.environment().is_remote() {
            bail!("cannot safely intersect permissions for remote environment `{environment_id}`");
        }
        let cwd = worker.cwd().to_abs_path()?;
        intersect_effective_permission_profiles(&authority, &requested, cwd.as_path())?
    };
    let EnvironmentConfigState::Ready(config) = &mut worker.selection.config else {
        bail!("worker environment `{environment_id}` has no resolved configuration");
    };
    config.permission_profile = PermissionProfileSnapshot::legacy(bounded);
    Ok(bindings)
}

fn scoped_spawn_config(
    base: &Config,
    task: &codex_state::WorkGraphTask,
    environment: &TurnEnvironmentSelection,
) -> anyhow::Result<Config> {
    let cwd = environment.cwd.to_abs_path().map_err(|err| {
        anyhow::anyhow!(
            "task `{}` cannot enforce write scopes in a non-native environment: {err}",
            task.task_id
        )
    })?;
    validate_scope_resolution(&cwd, task.write_scopes.as_slice())?;
    let permission_profile = scoped_permission_profile(
        &cwd,
        task.write_scopes.as_slice(),
        base.permissions.permission_profile(),
    )?;
    let mut config = base.clone();
    config
        .permissions
        .set_permission_profile(permission_profile)
        .map_err(|err| {
            anyhow::anyhow!(
                "task `{}` cannot safely narrow the active permission profile: {err}",
                task.task_id
            )
        })?;
    config.permissions.set_workspace_roots(vec![cwd]);
    Ok(config)
}

fn scoped_permission_profile(
    cwd: &AbsolutePathBuf,
    write_scopes: &[String],
    parent: &PermissionProfile,
) -> anyhow::Result<PermissionProfile> {
    let (mut entries, glob_scan_max_depth) = match parent {
        PermissionProfile::Managed { file_system, .. } => {
            let policy = file_system.to_sandbox_policy();
            let cwd_uri = PathUri::from_abs_path(cwd);
            let context = FileSystemSandboxPolicyContext {
                cwd: &cwd_uri,
                workspace_roots: std::slice::from_ref(&cwd_uri),
                user_home_dir: None,
                temporary_directories: None,
            };
            for scope in write_scopes {
                let path = PathUri::from_abs_path(&cwd.join(scope));
                if !policy.can_write_path(&path, &context) {
                    return Err(anyhow::anyhow!(
                        "declared write scope `{scope}` exceeds the parent permission profile"
                    ));
                }
            }
            let entries = if policy.kind == FileSystemSandboxKind::Unrestricted {
                root_read_entries()
            } else {
                policy
                    .entries
                    .into_iter()
                    .map(|mut entry| {
                        if entry.access.can_write() {
                            entry.access = FileSystemAccessMode::Read;
                        }
                        entry
                    })
                    .collect()
            };
            (
                entries,
                policy
                    .glob_scan_max_depth
                    .and_then(std::num::NonZeroUsize::new),
            )
        }
        PermissionProfile::Disabled | PermissionProfile::External { .. } => {
            (root_read_entries(), None)
        }
    };
    entries.extend(write_scopes.iter().map(|scope| FileSystemSandboxEntry {
        path: FileSystemPath::Path {
            path: cwd.join(scope).into(),
        },
        access: FileSystemAccessMode::Write,
        missing_path_behavior: None,
    }));
    Ok(PermissionProfile::Managed {
        file_system: ManagedFileSystemPermissions::Restricted {
            entries,
            glob_scan_max_depth,
        },
        network: codex_protocol::permissions::NetworkSandboxPolicy::Restricted,
    })
}

fn root_read_entries() -> Vec<FileSystemSandboxEntry> {
    vec![FileSystemSandboxEntry {
        path: FileSystemPath::Special {
            value: FileSystemSpecialPath::Root,
        },
        access: FileSystemAccessMode::Read,
        missing_path_behavior: None,
    }]
}

fn validate_scope_resolution(cwd: &AbsolutePathBuf, write_scopes: &[String]) -> anyhow::Result<()> {
    let canonical_cwd = std::fs::canonicalize(cwd.as_path())?;
    for scope in write_scopes {
        let mut probe = cwd.join(scope).as_path().to_path_buf();
        while !probe.exists() {
            if !probe.pop() {
                return Err(anyhow::anyhow!(
                    "cannot resolve declared write scope `{scope}`"
                ));
            }
        }
        let resolved = std::fs::canonicalize(probe)?;
        if !resolved.starts_with(canonical_cwd.as_path()) {
            return Err(anyhow::anyhow!(
                "declared write scope `{scope}` resolves outside the selected workspace"
            ));
        }
        if !cwd.join(scope).as_path().is_dir() {
            return Err(anyhow::anyhow!(
                "declared write scope `{scope}` must be an existing directory"
            ));
        }
    }
    Ok(())
}

fn resolve_task_environment<'a>(
    selections: &'a [TurnEnvironmentSelection],
    default_environment: &'a TurnEnvironmentSelection,
    environment_id: Option<&str>,
) -> Result<&'a TurnEnvironmentSelection, FunctionCallError> {
    environment_id.map_or(Ok(default_environment), |environment_id| {
        selections
            .iter()
            .find(|selection| selection.environment_id == environment_id)
            .ok_or_else(|| {
                FunctionCallError::RespondToModel(format!(
                    "unknown work graph environment_id `{environment_id}`"
                ))
            })
    })
}

/// The workspace a task's scopes are measured in.
fn native_workspace_path(cwd: &PathUri) -> String {
    cwd.to_abs_path().map_or_else(
        |_| cwd.to_string(),
        |path| path.as_path().display().to_string(),
    )
}

fn normalize_scopes(scopes: &[String]) -> Result<Vec<String>, FunctionCallError> {
    scopes
        .iter()
        .map(|scope| normalize_repo_path(scope))
        .collect()
}

fn changed_files_outside_scopes(
    changed_files: &[String],
    scopes: &[String],
) -> Result<Vec<String>, FunctionCallError> {
    let changed_files = changed_files
        .iter()
        .map(|file| normalize_repo_path(file))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(changed_files
        .into_iter()
        .filter(|file| !scopes.iter().any(|scope| path_prefix(scope, file)))
        .collect())
}

// Measure the complete workspace, but never hash a home folder's caches and
// datasets indefinitely before its first worker can start. Exceeding a limit
// refuses the task; a partial baseline must never authorize a writer.
struct SnapshotBudget {
    deadline: Instant,
    entries_left: usize,
    bytes_left: u64,
}

impl SnapshotBudget {
    fn new() -> Self {
        Self {
            deadline: Instant::now() + Duration::from_secs(5),
            entries_left: 100_000,
            bytes_left: 256 * 1024 * 1024,
        }
    }

    fn check_time(&self) -> anyhow::Result<()> {
        if Instant::now() >= self.deadline {
            bail!("workspace snapshot exceeded five seconds; select a smaller project workspace");
        }
        Ok(())
    }

    fn visit(&mut self) -> anyhow::Result<()> {
        self.check_time()?;
        self.entries_left = self.entries_left.checked_sub(1).ok_or_else(|| {
            anyhow!("workspace snapshot has too many entries; select a smaller project workspace")
        })?;
        Ok(())
    }

    fn read_bytes(&mut self, count: u64) -> anyhow::Result<()> {
        self.check_time()?;
        self.bytes_left = self.bytes_left.checked_sub(count).ok_or_else(|| {
            anyhow!("workspace snapshot exceeds 256 MiB; select a smaller project workspace")
        })?;
        Ok(())
    }
}

async fn snapshot_task_scopes(task: &codex_state::WorkGraphTask) -> anyhow::Result<Value> {
    let workspace = task
        .workspace_path
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("task has no native workspace path"))?;
    let root = Path::new(workspace);
    let mut files = BTreeMap::<String, String>::new();
    let mut budget = SnapshotBudget::new();
    // Measure the workspace, including paths outside the scopes. Git enumerates
    // tracked and untracked files without ignored output or repository metadata.
    let child = tokio::process::Command::new("git")
        .args([
            "-c",
            "core.fsmonitor=false",
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            ".",
        ])
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let (status, paths) = snapshot_command_output(child, budget.deadline, 16 * 1024 * 1024).await?;
    if status.success() {
        for path in paths
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
        {
            let path = std::str::from_utf8(path)?;
            snapshot_path(root, &root.join(path), &mut files, &mut budget, 0)?;
        }
    } else if root.ancestors().any(|path| path.join(".git").exists()) {
        bail!("failed to enumerate workspace files with Git ({status})");
    } else {
        snapshot_path(root, root, &mut files, &mut budget, 0)?;
    }
    budget.check_time()?;
    Ok(serde_json::to_value(files)?)
}

async fn snapshot_command_output(
    mut child: tokio::process::Child,
    deadline: Instant,
    max_output: usize,
) -> anyhow::Result<(std::process::ExitStatus, Vec<u8>)> {
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow!("missing Git stdout"))?;
    let result = tokio::time::timeout_at(deadline, async {
        let mut paths = Vec::new();
        stdout
            .take(max_output as u64 + 1)
            .read_to_end(&mut paths)
            .await?;
        if paths.len() > max_output {
            bail!(
                "workspace file list exceeds {max_output} bytes; select a smaller project workspace"
            );
        }
        let status = child.wait().await?;
        Ok::<_, anyhow::Error>((status, paths))
    })
    .await
    .unwrap_or_else(|_| {
        Err(anyhow!(
            "workspace Git enumeration exceeded five seconds; select a smaller project workspace"
        ))
    });
    if result.is_err() {
        // Explicitly reap on failure; kill_on_drop also covers caller cancellation.
        let _ = child.kill().await;
    }
    result
}

fn snapshot_path(
    root: &Path,
    path: &Path,
    files: &mut BTreeMap<String, String>,
    budget: &mut SnapshotBudget,
    depth: usize,
) -> anyhow::Result<()> {
    budget.visit()?;
    if depth > 64 {
        bail!("workspace directory nesting exceeds 64 levels; select a smaller project workspace");
    }
    if path.file_name().is_some_and(|name| name == ".git") {
        return Ok(());
    }
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    if metadata.is_dir() {
        for entry in std::fs::read_dir(path)? {
            snapshot_path(root, &entry?.path(), files, budget, depth + 1)?;
        }
        return Ok(());
    }
    if !metadata.is_file() && !metadata.file_type().is_symlink() {
        return Ok(());
    }
    let relative = path
        .strip_prefix(root)?
        .to_str()
        .ok_or_else(|| anyhow::anyhow!("workspace path is not valid UTF-8"))?
        .replace('\\', "/");
    let digest = if metadata.file_type().is_symlink() {
        Sha256::digest(std::fs::read_link(path)?.to_string_lossy().as_bytes()).to_vec()
    } else {
        // Reject large files before reading; account actual reads too, so a
        // file growing during the snapshot cannot evade the total bound.
        if metadata.len() > budget.bytes_left {
            bail!("workspace snapshot exceeds 256 MiB; select a smaller project workspace");
        }
        let mut hasher = Sha256::new();
        let mut file = std::fs::File::open(path)?;
        let mut buffer = [0_u8; 8 * 1024];
        loop {
            let count = file.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            budget.read_bytes(count as u64)?;
            hasher.update(&buffer[..count]);
        }
        hasher.finalize().to_vec()
    };
    files.insert(
        relative,
        digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>(),
    );
    Ok(())
}

fn changed_paths(baseline: &Value, current: &Value) -> Result<BTreeSet<String>, FunctionCallError> {
    let baseline: BTreeMap<String, String> =
        serde_json::from_value(baseline.clone()).map_err(|err| {
            FunctionCallError::Fatal(format!("invalid persisted work graph baseline: {err}"))
        })?;
    let current: BTreeMap<String, String> =
        serde_json::from_value(current.clone()).map_err(|err| {
            FunctionCallError::Fatal(format!("invalid current work graph snapshot: {err}"))
        })?;
    Ok(baseline
        .keys()
        .chain(current.keys())
        .filter(|path| baseline.get(*path) != current.get(*path))
        .cloned()
        .collect())
}

fn normalize_repo_path(path: &str) -> Result<String, FunctionCallError> {
    let normalized = path.trim().trim_end_matches('/');
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.contains('\\')
        || normalized.contains(':')
        || normalized == ".git"
        || normalized.starts_with(".git/")
        || normalized == "."
        || normalized == ".."
        || normalized
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == ".." || part == ".git")
    {
        return Err(FunctionCallError::RespondToModel(format!(
            "invalid repository-relative path `{path}`"
        )));
    }
    Ok(normalized.to_string())
}

fn path_prefix(prefix: &str, path: &str) -> bool {
    prefix == path
        || path
            .strip_prefix(prefix)
            .is_some_and(|remainder| remainder.starts_with('/'))
}

async fn render_graph_result(
    db: Arc<codex_state::StateRuntime>,
    graph_id: &str,
) -> Result<FunctionToolOutput, FunctionCallError> {
    let graph = db
        .get_work_graph(graph_id)
        .await
        .map_err(storage_error)?
        .ok_or_else(|| FunctionCallError::Fatal("work graph disappeared".to_string()))?;
    let tasks = db
        .list_work_graph_tasks(graph_id)
        .await
        .map_err(storage_error)?;
    let events = db
        .list_work_graph_events(graph_id)
        .await
        .map_err(storage_error)?;
    tool_json(&WorkGraphToolResult {
        graph_id: graph.id,
        name: graph.name,
        status: graph.status.as_str().to_string(),
        max_concurrency: graph.max_concurrency,
        tasks: tasks
            .into_iter()
            .map(|task| WorkGraphTaskToolResult {
                id: task.task_id,
                kind: task.kind.as_str().to_string(),
                status: task.status.as_str().to_string(),
                assigned_thread_id: task.assigned_thread_id,
                workspace_path: task.workspace_path,
                attempt_count: task.attempt_count,
                result: task.result,
                evidence: task.evidence,
                failure_reason: task.failure_reason,
            })
            .collect(),
        event_count: events.len(),
        error: graph.last_error,
        worktree_report: codex_state::latest_worktree_report(&events),
    })
}

fn local_control(session: &Session) -> LocalAgentControl {
    session
        .services
        .local_agent_runtime
        .control(session.session_id())
}

/// Stops a graph's workers and records the graph as cancelled when the coordinator's tool call
/// is dropped before the scheduler finishes (Codex aborts a running tool on Esc).
struct AbortedGraphCleanup {
    session: Arc<Session>,
    db: Arc<codex_state::StateRuntime>,
    graph_id: String,
    isolation: Option<Arc<WorktreeIsolation>>,
    armed: bool,
}

impl Drop for AbortedGraphCleanup {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let session = Arc::clone(&self.session);
        let db = Arc::clone(&self.db);
        let graph_id = self.graph_id.clone();
        let isolation = self.isolation.clone();
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        runtime.spawn(async move {
            let Ok(tasks) = db.list_work_graph_tasks(graph_id.as_str()).await else {
                return;
            };
            let control = local_control(&session);
            for task in tasks.iter().filter(|task| !task.status.is_final()) {
                if let Some(thread_id) = task
                    .assigned_thread_id
                    .as_deref()
                    .and_then(|id| ThreadId::from_string(id).ok())
                {
                    let _ = control.shutdown_live_agent(thread_id).await;
                }
                let _ = db
                    .mark_work_graph_task_cancelled(
                        graph_id.as_str(),
                        task.task_id.as_str(),
                        "coordinator turn was cancelled",
                    )
                    .await;
            }
            let message = release_worktrees(
                db.as_ref(),
                graph_id.as_str(),
                isolation.as_deref(),
                "coordinator turn was cancelled",
            )
            .await;
            let _ = db
                .finish_work_graph(
                    graph_id.as_str(),
                    codex_state::WorkGraphStatus::Cancelled,
                    Some(message.as_str()),
                )
                .await;
        });
    }
}

fn required_state_db(
    session: &Arc<Session>,
) -> Result<Arc<codex_state::StateRuntime>, FunctionCallError> {
    session.state_db().ok_or_else(|| {
        FunctionCallError::Fatal("sqlite state db is unavailable for this session".to_string())
    })
}

fn storage_error(err: impl std::fmt::Display) -> FunctionCallError {
    FunctionCallError::RespondToModel(format!("work graph storage error: {err}"))
}

fn tool_json(value: &impl Serialize) -> Result<FunctionToolOutput, FunctionCallError> {
    serde_json::to_string(value)
        .map(|content| FunctionToolOutput::from_text(content, Some(true)))
        .map_err(|err| {
            FunctionCallError::Fatal(format!("failed to serialize work graph result: {err}"))
        })
}

#[path = "work_graph_worktrees.rs"]
mod worktrees;

#[cfg(test)]
#[path = "work_graphs_tests.rs"]
mod tests;
