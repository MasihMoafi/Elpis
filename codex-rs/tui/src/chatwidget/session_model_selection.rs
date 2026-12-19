//! Session-only model selections leave durable defaults untouched. Explicit Astra selections retain
//! their originating task and are checked against its effective model when the app applies them.

use super::*;
use crate::bottom_pane::SelectionSecondaryAction;
use crate::keymap::ListAction;
use crate::model_catalog::LUNA_RESERVE_MODEL;

/// A final Astra selection whose model transition must be checked while the app applies it.
#[derive(Debug)]
pub(crate) enum AstraModelPickerAction {
    UpdateModel,
    ApplyModelSelection {
        effort: Option<ReasoningEffortConfig>,
    },
    SelectSessionModel {
        effort: Option<ReasoningEffortConfig>,
        service_tier: Option<String>,
    },
}

impl AstraModelPickerAction {
    pub(super) fn into_picker_event(self, thread_id: Option<ThreadId>, model: String) -> AppEvent {
        match thread_id {
            Some(thread_id) => AppEvent::AstraSelectedFromModelPicker {
                thread_id,
                model,
                action: self,
            },
            None => self.into_app_event(model),
        }
    }

    pub(crate) fn into_app_event(self, model: String) -> AppEvent {
        match self {
            Self::UpdateModel => AppEvent::UpdateModel(model),
            Self::ApplyModelSelection { effort } => AppEvent::ApplyModelSelection { model, effort },
            Self::SelectSessionModel {
                effort,
                service_tier,
            } => AppEvent::SelectSessionModel {
                model,
                effort,
                service_tier,
            },
        }
    }
}

impl ChatWidget {
    pub(super) fn provider_requires_session_selection(&self) -> bool {
        !self.model_catalog.is_default_provider()
            || (self.model_catalog.provider().is_none()
                && self.thread_params_mode != crate::ThreadParamsMode::Cloud)
    }

    pub(super) fn select_session_model_action(
        &self,
        model: String,
        effort: Option<ReasoningEffortConfig>,
    ) -> SelectionAction {
        let thread_id = self.thread_id();
        let scoped = self.scope_model_picker_event();
        let warning = effort
            .as_ref()
            .and_then(|effort| self.ultra_reasoning_concurrency_warning(effort));
        let sparkle_thread = self.sparkle_thread_for_picker_action(&model);
        Box::new(move |tx| {
            if model == LUNA_RESERVE_MODEL {
                if let Some(thread_id) = thread_id {
                    tx.send(scoped(AppEvent::UpdateLunaReserveReasoning {
                        thread_id,
                        effort: effort.clone(),
                    }));
                }
            } else {
                tx.send(scoped(
                    AstraModelPickerAction::SelectSessionModel {
                        effort: effort.clone(),
                        service_tier: None,
                    }
                    .into_picker_event(sparkle_thread, model.clone()),
                ));
            }
            if let Some(warning) = warning.clone() {
                tx.send(scoped(AppEvent::InsertHistoryCell(Box::new(
                    history_cell::new_warning_event(warning),
                ))));
            }
        })
    }

    pub(super) fn default_model_selection_action(
        &self,
        model: String,
        effort: Option<ReasoningEffortConfig>,
        effort_only: bool,
    ) -> Option<SelectionSecondaryAction> {
        if model == LUNA_RESERVE_MODEL {
            return None;
        }
        let session = key_hint::plain(KeyCode::Char('s'));
        let session_only = self.provider_requires_session_selection()
            || effort == Some(ReasoningEffortConfig::Ultra);
        let key = if session_only {
            session
        } else {
            key_hint::plain(KeyCode::Char('d'))
        };
        let keymap = self.bottom_pane.list_keymap();
        let mut hints = Vec::new();
        if let Some(accept) = keymap.primary_hint(ListAction::Accept) {
            hints.extend([accept.into(), " this chat".dim()]);
        }
        if !session_only {
            hints.extend([" · ".dim(), key.into(), " save default".dim()]);
        }
        if let Some(cancel) = keymap.primary_hint(ListAction::Cancel) {
            hints.extend([" · ".dim(), cancel.into(), " back".dim()]);
        }
        let scoped = self.scope_model_picker_event();
        let cloud = self.thread_params_mode == crate::ThreadParamsMode::Cloud;
        let prompt = !cloud
            && self.should_prompt_plan_mode_reasoning_scope(&model, effort.clone());
        let sparkle_thread = self.sparkle_thread_for_picker_action(&model);
        let action: SelectionAction = if session_only {
            self.select_session_model_action(model, effort)
        } else {
            Box::new(move |tx| {
                if prompt {
                    tx.send(scoped(AppEvent::OpenPlanReasoningScopePrompt {
                        model: model.clone(),
                        effort: effort.clone(),
                    }));
                } else if effort_only && !cloud {
                    tx.send(scoped(
                        AstraModelPickerAction::UpdateModel
                            .into_picker_event(sparkle_thread, model.clone()),
                    ));
                    tx.send(scoped(AppEvent::UpdateReasoningEffort(effort.clone())));
                    tx.send(scoped(AppEvent::PersistEffortSelection(effort.clone())));
                } else {
                    tx.send(scoped(
                        AstraModelPickerAction::ApplyModelSelection {
                            effort: effort.clone(),
                        }
                        .into_picker_event(sparkle_thread, model.clone()),
                    ));
                }
            })
        };
        Some(SelectionSecondaryAction {
            key,
            primary_alias: Some(session),
            footer_hint: hints.into(),
            action,
        })
    }
}
