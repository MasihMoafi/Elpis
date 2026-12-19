//! Handles persistent thread-settings updates and serializes their persistence
//! with checkpoints written directly to storage.

use super::session::Session;
use super::session::SessionConfiguration;
use super::session::SessionSettingsCommit;
use super::session::SessionSettingsUpdate;
use super::step_settings::StepSettingsUpdate;
use crate::WithTurnExtensionData;
use crate::config::ConstraintResult;
use codex_history::RolloutItem;
use codex_protocol::capabilities::SelectedCapabilityRoot;
use codex_protocol::error::CodexErr;
use codex_protocol::error::Result as CodexResult;
use codex_protocol::protocol::Event;
use codex_protocol::protocol::EventMsg;
use codex_protocol::protocol::ThreadSettingsAppliedEvent;
use codex_protocol::protocol::ThreadSettingsOverrides;
use codex_protocol::protocol::ThreadSettingsSnapshot;
use codex_thread_store::ThreadStoreError;
use codex_thread_store::ThreadStoreResult;
use std::sync::Arc;
use tokio::sync::OwnedSemaphorePermit;
use tokio::sync::SemaphorePermit;

impl Session {
    /// Persist before publishing so a failed write cannot change the running catalog.
    pub(crate) async fn replace_dynamic_tools(
        &self,
        tools: Vec<codex_protocol::dynamic_tools::DynamicToolSpec>,
    ) -> CodexResult<()> {
        if self.tool_policy.dynamic_tools_only {
            return Err(CodexErr::UnsupportedOperation(
                "Dynamic tools are fixed by the startup tool policy.".into(),
            ));
        }
        let _settings_guard = acquire_persistence_lock(self).await;
        if let Some(live_thread) = self.live_thread() {
            let config = self.get_config().await;
            if !config.allow_persistent_dynamic_tool_updates {
                return Err(CodexErr::UnsupportedOperation(
                    "The host has disabled dynamic tool updates for persistent threads.".into(),
                ));
            }
            let persistence_error = |error: ThreadStoreError| match error {
                ThreadStoreError::Unsupported { .. } => {
                    CodexErr::UnsupportedOperation(error.to_string())
                }
                _ => CodexErr::Fatal(format!("failed to replace dynamic tools: {error}")),
            };
            live_thread
                .append_items(&[RolloutItem::DynamicToolsUpdated {
                    thread_id: self.thread_id(),
                    tools: tools.clone(),
                }])
                .await
                .map_err(persistence_error)?;
            live_thread.flush().await.map_err(persistence_error)?;
        }
        let tools = Arc::from(tools);
        let mut state = self.state.lock().await;
        state.persisted_dynamic_tools = Arc::clone(&tools);
        state.session_configuration.dynamic_tools = tools;
        Ok(())
    }

    /// Captures and flushes current settings under the shared persistence permit.
    pub(crate) async fn checkpoint_thread_settings(&self) -> ThreadStoreResult<()> {
        let _settings_guard = acquire_persistence_lock(self).await;
        if let Some(live_thread) = self.live_thread() {
            live_thread
                .append_items(&[RolloutItem::EventMsg(applied_event(self).await)])
                .await?;
            live_thread.flush().await?;
        }
        Ok(())
    }
}

/// Applies standalone thread settings. The caller holds the persistence permit through notification.
#[expect(
    clippy::await_holding_invalid_type,
    reason = "the active-turn guard makes continuation invalidation atomic with turn admission"
)]
pub(super) async fn update(
    session: &Session,
    overrides: impl Into<WithTurnExtensionData<ThreadSettingsOverrides>>,
    reply_requested: bool,
) -> ConstraintResult<SessionSettingsCommit> {
    let mut updates = prepare_update(overrides, &session.services.selected_capability_roots);
    updates.persist_effort = updates.step_settings.effort.is_some()
        || updates.step_settings.collaboration_mode.is_some();
    updates.host_acceptance_in_reply = reply_requested;
    let commit = commit_update(session, updates).await?;
    let active_turn = session.active_turn.lock().await;
    // A registered running task retains its lineage so it can be recovered after a daemon
    // restart. Reservations and finishing turns have no interrupted work to continue.
    if active_turn
        .as_ref()
        .is_none_or(|active_turn| active_turn.task.is_none())
    {
        session.state.lock().await.last_started_turn_id = None;
    }
    Ok(commit)
}

/// Elpis: commits settings, then gives accepted permission changes to the running turn so
/// its later steps use them. A rejected update changes nothing.
async fn commit_update(
    session: &Session,
    updates: SessionSettingsUpdate,
) -> ConstraintResult<SessionSettingsCommit> {
    let Some(commit) = commit_update_if(session, updates, |_, _| true).await? else {
        unreachable!("unconditional settings updates must commit");
    };
    Ok(commit)
}

/// Elpis: `commit_update` when `should_commit` accepts the current and proposed settings,
/// judged under the lock that publishes them.
async fn commit_update_if(
    session: &Session,
    updates: SessionSettingsUpdate,
    should_commit: impl FnOnce(&SessionConfiguration, &SessionConfiguration) -> bool + Send,
) -> ConstraintResult<Option<SessionSettingsCommit>> {
    let policy_changed = updates.step_settings.approval_policy.is_some();
    let reviewer_changed = updates.step_settings.approvals_reviewer.is_some();
    let profile_changed = updates.permission_profile.is_some() || updates.sandbox_policy.is_some();
    let Some(commit) = session.update_settings_if(updates, should_commit).await? else {
        return Ok(None);
    };
    if policy_changed || reviewer_changed || profile_changed {
        let active = session.active_turn.lock().await;
        if let Some(task) = active.as_ref().and_then(|active| active.task.as_ref()) {
            let turn = &task.turn_context;
            if reviewer_changed {
                // A later turn-settings update can replace this reviewer.
                let settings = turn.next_step_settings.load_full();
                turn.next_step_settings
                    .store(Arc::new(settings.with_approvals_reviewer(
                        commit.configuration.step_settings.approvals_reviewer,
                    )));
            }
            if policy_changed || profile_changed {
                let mut permissions = turn
                    .live_permissions
                    .load_full()
                    .as_deref()
                    .cloned()
                    .unwrap_or_default();
                if policy_changed {
                    permissions.approval_policy =
                        Some(commit.configuration.step_settings.approval_policy.value());
                }
                if profile_changed {
                    permissions.profile = Some(
                        commit
                            .configuration
                            .inferred_environment_config()
                            .permission_profile,
                    );
                }
                turn.live_permissions.store(Some(Arc::new(permissions)));
            }
        }
    }
    Ok(Some(commit))
}

impl Session {
    /// Elpis: takes a parent's reduced permissions when they remove authority this thread
    /// holds and add none, as an accepted update that also reaches its running turn.
    /// Returns whether this thread changed.
    pub(crate) async fn follow_parent_permission_reduction(
        &self,
        updates: SessionSettingsUpdate,
    ) -> ConstraintResult<bool> {
        let _settings_guard = acquire_persistence_lock(self).await;
        let Some(commit) = commit_update_if(
            self,
            updates,
            super::inherited_permissions::removes_authority,
        )
        .await?
        else {
            return Ok(false);
        };
        emit_applied(self, self.next_internal_sub_id(), commit.snapshot).await;
        Ok(true)
    }
}

/// Converts protocol overrides into the internal settings update shape.
pub(super) fn prepare_update(
    overrides: impl Into<WithTurnExtensionData<ThreadSettingsOverrides>>,
    roots: &[SelectedCapabilityRoot],
) -> SessionSettingsUpdate {
    let WithTurnExtensionData {
        request: overrides,
        turn_extension_init,
    } = overrides.into();
    let ThreadSettingsOverrides {
        request_country,
        environments: environment_requests,
        runtime_workspace_roots,
        profile_workspace_roots,
        approval_policy,
        approvals_reviewer,
        sandbox_policy,
        permission_profile,
        active_permission_profile,
        windows_sandbox_level,
        model,
        effort,
        summary,
        service_tier,
        collaboration_mode,
        personality,
        disabled_plugin_ids,
    } = overrides;
    SessionSettingsUpdate {
        turn_extension_init,
        step_settings: StepSettingsUpdate {
            request_country,
            model,
            effort,
            collaboration_mode,
            reasoning_summary: summary,
            service_tier,
            personality,
            approval_policy,
            approvals_reviewer,
        },
        environments: environment_requests.map(|requests| requests.select(roots)),
        runtime_workspace_roots,
        profile_workspace_roots,
        sandbox_policy,
        permission_profile,
        active_permission_profile,
        windows_sandbox_level,
        disabled_plugin_ids,
        ..Default::default()
    }
}

/// Orders checkpoint publication with settings and history writes that must survive replay.
pub(super) async fn acquire_persistence_lock(session: &Session) -> SemaphorePermit<'_> {
    session
        .thread_settings_persistence
        .acquire()
        .await
        .unwrap_or_else(|_| unreachable!("thread settings persistence semaphore is never closed"))
}

/// Keep checkpoint ordering when a history write outlives its caller.
pub(super) async fn acquire_owned_persistence_lock(session: &Session) -> OwnedSemaphorePermit {
    Arc::clone(&session.thread_settings_persistence)
        .acquire_owned()
        .await
        .unwrap_or_else(|_| unreachable!("thread settings persistence semaphore is never closed"))
}

/// Applies persistent settings and emits the resulting thread-owned snapshot.
pub(super) async fn apply_update(
    session: &Session,
    submission_id: String,
    updates: SessionSettingsUpdate,
) -> ConstraintResult<()> {
    let _settings_guard = acquire_persistence_lock(session).await;
    // Elpis: settings steered into a running turn also reach its later steps.
    let commit = commit_update(session, updates).await?;
    emit_applied(session, submission_id, commit.snapshot).await;
    Ok(())
}

/// Emits the snapshot published by one successful settings update.
pub(super) async fn emit_applied(
    session: &Session,
    submission_id: String,
    snapshot: ThreadSettingsSnapshot,
) {
    let msg = EventMsg::ThreadSettingsApplied(ThreadSettingsAppliedEvent {
        thread_id: Some(session.thread_id()),
        thread_settings: snapshot,
    });
    session
        .send_event_raw_without_materializing_rollout(Event {
            id: submission_id,
            msg,
        })
        .await;
}

/// Builds a current thread-owned snapshot for storage checkpoints.
pub(super) async fn applied_event(session: &Session) -> EventMsg {
    EventMsg::ThreadSettingsApplied(ThreadSettingsAppliedEvent {
        thread_id: Some(session.thread_id()),
        thread_settings: session.thread_settings_snapshot().await,
    })
}
