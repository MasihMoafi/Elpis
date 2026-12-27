//! Elpis slash commands on top of the upstream `SlashCommand` enum.
//!
//! The variants live in the upstream enum (enum order is popup order), but everything Elpis
//! decides about them lives here: the descriptions, the dispatch flags and the dispatch itself.
//! Upstream files reach this module through one-line seams marked `Elpis:`.
//!
//! `/yolo`, `/agent`, `/add`, `/context`, `/memory-model`, `/prune`, `/smart-prune` and
//! `/pruner-model` work in this build (the pruning commands live in `elpis_prune_commands.rs`). `/force-prune` needs the rest of the Elpis context engine: it is
//! listed with its v0.3.0 description and, when run, says plainly that it arrives in a later
//! Elpis build. It sends nothing to the model or the app server.
//!
//! `/memory-model` saves `background_model` / `background_provider`
//! (`crate::elpis_background_model`), which provide Smart Prune's fallback model.
//!
//! Numeric `/compact` arguments are one-shot thresholds in thousands of used tokens.
//! An explicit percent keeps the persistent remaining-context setting. Free text guides
//! an immediate summary.
//!
//! Bare `/usage` is v0.3.0's session card for every login, opened as an overlay Escape closes.
//! Upstream's account menu (analytics and usage-limit resets) moves to `/usage account`; the
//! `daily`, `weekly` and `cumulative` views are unchanged.

use ratatui::style::Stylize;

use super::ChatWidget;
use super::user_messages::QueueDrain;
use crate::app_event::AppEvent;
use crate::app_event::RateLimitRefreshOrigin;
use crate::bottom_pane::SelectionItem;
use crate::bottom_pane::SelectionViewParams;
use crate::bottom_pane::popup_consts::picker_hint_line_for_keymap;
use crate::elpis_app_event::ElpisAppEvent;
use crate::elpis_background_model::BackgroundModelChoice;
use crate::legacy_core::pressure_compaction::PressureCompaction;
use crate::slash_command::SlashCommand;
use ratatui::text::Line;
use ratatui::widgets::Paragraph;
use ratatui::widgets::Wrap;

/// Or-pattern of every Elpis-owned `SlashCommand` variant, for the exhaustive upstream matches.
macro_rules! elpis_slash_commands {
    () => {
        $crate::slash_command::SlashCommand::Effort
            | $crate::slash_command::SlashCommand::PrunerModel
            | $crate::slash_command::SlashCommand::MemoryModel
            | $crate::slash_command::SlashCommand::Yolo
            | $crate::slash_command::SlashCommand::Prune
            | $crate::slash_command::SlashCommand::SmartPrune
            | $crate::slash_command::SlashCommand::ForcePrune
            | $crate::slash_command::SlashCommand::Agent
            | $crate::slash_command::SlashCommand::Add
            | $crate::slash_command::SlashCommand::Context
            | $crate::slash_command::SlashCommand::Dashboard
            | $crate::slash_command::SlashCommand::Rag
            | $crate::slash_command::SlashCommand::Personal
    };
}
pub(crate) use elpis_slash_commands;

/// The v0.3.0 popup descriptions.
pub(crate) fn description(cmd: SlashCommand) -> &'static str {
    match cmd {
        SlashCommand::Personal => {
            "view your working preferences, or /personal dismiss to hide the tip"
        }
        SlashCommand::Effort => "change how hard the model thinks: /effort [low|medium|high|…]",
        SlashCommand::PrunerModel => {
            "view or set the model that prunes context; follows /memory-model when unset: /pruner-model <id|default>"
        }
        SlashCommand::MemoryModel => {
            "set Smart Prune's fallback model; memory uses the responding agent: /memory-model <id|provider:id|default>"
        }
        SlashCommand::Yolo => "save Full Access as the default for future chats",
        SlashCommand::Prune => "turn Smart Prune on for subsequent turns",
        SlashCommand::SmartPrune => "toggle Smart Prune, set on/off, or open log",
        SlashCommand::ForcePrune => {
            "force a prune down to a target of remaining context: /force-prune <1-100>"
        }
        SlashCommand::Agent => "switch the active agent thread",
        SlashCommand::Add => "add a file to the Context Ledger: /add <path>",
        SlashCommand::Context => {
            "show context usage as a grid, by category, with checkpoints and system files"
        }
        SlashCommand::Rag => "use the configured RAG MCP server or manage it with /rag <request>",
        SlashCommand::Dashboard => {
            "open this chat's dashboard in the browser: every request, tool call, timing and cache hit"
        }
        _ => unreachable!("not an Elpis slash command: /{}", cmd.command()),
    }
}

/// Keep the two units visible before the user chooses an argument.
pub(crate) const COMPACT_DESCRIPTION: &str =
    "compact now, once at 200k tokens, or save 30% remaining";

/// v0.3.0's `/usage` description, plus the `account` view that keeps upstream's menu.
pub(crate) const USAGE_DESCRIPTION: &str =
    "inspect this session, or add account/daily/weekly/cumulative for account activity";

/// `/usage account`: upstream's account menu, which bare `/usage` no longer opens.
pub(super) const USAGE_ACCOUNT_ARG: &str = "account";

pub(super) enum CompactArgument {
    Now,
    At(i64),
    Cancel,
    Pressure,
    Invalid,
}

impl CompactArgument {
    pub(super) fn parse(value: &str) -> Self {
        let value = value.trim();
        if value.eq_ignore_ascii_case("cancel") {
            return Self::Cancel;
        }
        if let Some(percent) = value.strip_suffix('%')
            && percent.parse::<f64>().is_ok()
        {
            return Self::Pressure;
        }
        let number = value.strip_suffix(['k', 'K']).unwrap_or(value);
        if !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()) {
            return number
                .parse::<i64>()
                .ok()
                .and_then(|n| n.checked_mul(1000))
                .filter(|&n| n > 0)
                .map_or(Self::Invalid, Self::At);
        }
        // A mistyped number must never start a summary as if it were guidance.
        if number.trim().parse::<f64>().is_ok()
            || (value.bytes().any(|b| b.is_ascii_digit())
                && value.chars().all(|c| {
                    c.is_ascii_digit() || matches!(c, ' ' | '.' | ',' | '+' | '-' | '%' | 'k' | 'K')
                }))
        {
            return Self::Invalid;
        }
        Self::Now
    }
}

/// Upstream commands v0.3.0 kept out of the `/` popup. Typing them still works, so none
/// of them may be feature-gated upstream (gated ones go in [`hidden`]).
pub(crate) fn unlisted(cmd: SlashCommand) -> bool {
    matches!(
        cmd,
        // Commands Codex added after v0.3.0, kept typeable (Masih asked for v0.3.0's list).
        SlashCommand::Agents
            | SlashCommand::Archive
            | SlashCommand::Delete
            | SlashCommand::Cd
            | SlashCommand::Daemon
            | SlashCommand::Export
            | SlashCommand::Presets
            | SlashCommand::Pwd
            | SlashCommand::Rc
            | SlashCommand::Recap
            | SlashCommand::Tui
            | SlashCommand::Warnings
            // Commands v0.3.0 kept out of the popup.
            | SlashCommand::AutoReview
            | SlashCommand::Btw
            | SlashCommand::DebugConfig
            | SlashCommand::Import
            | SlashCommand::Logout
            | SlashCommand::Mention
            | SlashCommand::Ps
            | SlashCommand::Raw
            | SlashCommand::Side
            | SlashCommand::Statusline
            | SlashCommand::Stop
            | SlashCommand::Title
            | SlashCommand::Vim
    )
}

/// Upstream commands v0.3.0 had removed or never offered. They are neither listed nor typed.
pub(crate) fn hidden(cmd: SlashCommand) -> bool {
    matches!(
        cmd,
        // `/app` is not here: on Linux it opens the chat in the Elpis desktop app (app/history_ui.rs).
        SlashCommand::Daybreak
            | SlashCommand::Apps
            | SlashCommand::ElevateSandbox
            | SlashCommand::Exit
            | SlashCommand::Feedback
            | SlashCommand::Memories
            | SlashCommand::MemoryDrop
            | SlashCommand::MemoryUpdate
            | SlashCommand::Pets
            | SlashCommand::Plugins
            | SlashCommand::Rollout
            | SlashCommand::Status
            | SlashCommand::TestApproval
    )
}

pub(crate) fn supports_inline_args(cmd: SlashCommand) -> bool {
    matches!(
        cmd,
        SlashCommand::Effort
            | SlashCommand::PrunerModel
            | SlashCommand::MemoryModel
            | SlashCommand::SmartPrune
            | SlashCommand::ForcePrune
            | SlashCommand::Add
            | SlashCommand::Compact
            | SlashCommand::Rag
            | SlashCommand::Personal
    )
}

pub(crate) fn available_in_side_conversation(cmd: SlashCommand) -> bool {
    matches!(cmd, SlashCommand::Context)
}

pub(super) fn rag_command_message(args: &str) -> String {
    let prompt = include_str!("../../../core/src/prompts/rag.md").trim_end();
    format!("{prompt} {args}")
}

pub(crate) fn available_during_task(cmd: SlashCommand) -> bool {
    matches!(
        cmd,
        SlashCommand::Effort
            | SlashCommand::PrunerModel
            | SlashCommand::MemoryModel
            | SlashCommand::Yolo
            | SlashCommand::Agent
            | SlashCommand::Context
            | SlashCommand::Dashboard
            | SlashCommand::Personal
    )
}

/// Whether a command queued behind a turn lets the next queued input run after it.
///
/// `/yolo` waits for the permission change, `/prune` and `/smart-prune` for the Smart Prune
/// switch, and `/agent` opens a picker, as in v0.3.0. The commands that only print "not in
/// this build yet" let the queue continue.
pub(super) fn queued_drain(cmd: SlashCommand) -> QueueDrain {
    match cmd {
        SlashCommand::Yolo
        | SlashCommand::Agent
        | SlashCommand::Add
        | SlashCommand::Prune
        | SlashCommand::SmartPrune => QueueDrain::Stop,
        _ => QueueDrain::Continue,
    }
}

impl ChatWidget {
    pub(super) fn dispatch_compact_with_args(&mut self, args: &str) {
        match CompactArgument::parse(args) {
            CompactArgument::Now => return self.start_compaction(Some(args.to_string())),
            CompactArgument::At(tokens) => {
                self.input_queue.compact_at_tokens = Some(tokens);
                if !self.maybe_start_scheduled_compaction() {
                    self.add_info_message(
                        format!(
                            "This chat will compact once at {}k tokens. Use /compact cancel to cancel.",
                            tokens / 1000
                        ),
                        None,
                    );
                }
                return;
            }
            CompactArgument::Cancel => {
                let message = if self.input_queue.compact_at_tokens.take().is_some() {
                    "Context threshold cancelled."
                } else {
                    "No context threshold set."
                };
                self.add_info_message(message.to_string(), None);
                return;
            }
            CompactArgument::Invalid => {
                self.add_error_message(
                    "Use a positive whole number in thousands, such as /compact 200k.".into(),
                );
                return;
            }
            CompactArgument::Pressure => {}
        }
        let result = PressureCompaction::parse(args).and_then(|settings| {
            settings.save(self.config.codex_home.as_path())?;
            Ok(settings.remaining_percent.unwrap_or_default())
        });
        match result {
            Ok(percent) => self.add_info_message(
                format!(
                    "Pressure compaction saved: {percent}% remaining. Checked before each turn. /compact alone compacts now."
                ),
                /*hint*/ None,
            ),
            Err(error) => {
                self.add_error_message(format!("Compaction setting was not changed: {error}"))
            }
        }
    }

    /// The session report opens for every login and refreshes the active provider's quota.
    pub(super) fn open_usage_card(&mut self) {
        let quota_request = self.rate_limit_source().map(|_| uuid::Uuid::new_v4());
        self.show_status(quota_request);
        if let Some(request_id) = quota_request {
            self.app_event_tx.send(AppEvent::RefreshRateLimits {
                origin: RateLimitRefreshOrigin::StatusCommand { request_id },
            });
        }
    }

    /// Run an Elpis slash command, bare or with inline arguments.
    pub(super) fn dispatch_elpis_command(&mut self, cmd: SlashCommand) {
        match cmd {
            SlashCommand::Personal => self.open_personal_skill(),
            SlashCommand::Rag => self.submit_user_message(rag_command_message("").into()),
            SlashCommand::Yolo => {
                self.app_event_tx
                    .send(AppEvent::Elpis(ElpisAppEvent::EnableYolo));
                self.defer_input_until_settings_applied();
            }
            SlashCommand::Agent => {
                self.app_event_tx.send(AppEvent::OpenAgentPicker);
            }
            SlashCommand::Add => {
                self.add_error_message(super::elpis_ledger_glue::ADD_CONTEXT_USAGE.to_string());
            }
            SlashCommand::Prune | SlashCommand::SmartPrune | SlashCommand::PrunerModel => {
                self.dispatch_prune_command(cmd)
            }
            SlashCommand::Effort => self.open_effort_popup(),
            SlashCommand::Context => self.request_fresh_context_usage_report(),
            SlashCommand::Dashboard => {
                self.app_event_tx
                    .send(AppEvent::Elpis(ElpisAppEvent::OpenTrajectory));
            }
            SlashCommand::MemoryModel => self.open_background_model_popup(),
            _ => {
                self.add_info_message(
                    format!(
                        "/{} is not in this Elpis build yet. It arrives in a later Elpis build.",
                        cmd.command()
                    ),
                    /*hint*/ None,
                );
            }
        }
    }

    pub(super) fn open_personal_skill(&mut self) {
        match codex_skills::personal::open(self.config.codex_home.as_path()) {
            Ok((path, content)) => {
                self.refresh_skills_for_current_cwd(/*force_reload*/ true);
                self.add_info_message(
                    format!("{}\n\n{content}", path.display()),
                    Some("Edit this SKILL.md in your editor, or tell Elpis your working preferences.".to_string()),
                );
            }
            Err(error) => self.add_error_message(format!("Could not open /personal: {error}")),
        }
    }

    /// `/memory-model <id|provider:id|default>`, as in v0.3.0.
    pub(super) fn dispatch_memory_model_with_args(&mut self, args: &str) {
        match BackgroundModelChoice::parse(args, &self.config) {
            Ok(choice) => self.save_background_model(choice),
            Err(error) => {
                self.add_error_message(format!("Background model was not changed: {error}"))
            }
        }
    }

    /// Bare `/memory-model`: the built-in default and this provider's models, as in v0.3.0.
    fn open_background_model_popup(&mut self) {
        let current = self.config.background_model.clone();
        // The catalog is the session provider's, so a listed model clears
        // `background_provider` and follows the session's provider.
        let mut choices = vec![(
            None,
            "Built-in default".to_string(),
            "Name sessions with the default model on the session's provider".to_string(),
        )];
        choices.extend(
            self.model_catalog()
                .try_list_models()
                .unwrap_or_default()
                .into_iter()
                .filter(|preset| preset.show_in_picker)
                .map(|preset| (Some(preset.model.clone()), preset.model, preset.description)),
        );
        let items = choices
            .into_iter()
            .map(|(model, name, description)| {
                let choice = BackgroundModelChoice {
                    model,
                    provider: Some(None),
                };
                SelectionItem {
                    name,
                    description: Some(description),
                    is_current: current == choice.model,
                    actions: vec![Box::new(move |tx| {
                        tx.send(AppEvent::Elpis(ElpisAppEvent::SaveBackgroundModel(
                            choice.clone(),
                        )));
                    })],
                    dismiss_on_select: true,
                    ..Default::default()
                }
            })
            .collect();
        self.show_selection_view(SelectionViewParams {
            header: Box::new(
                Paragraph::new(vec![
                    Line::from("Background model".bold()),
                    Line::from(
                        format!(
                            "Names sessions; memory uses the responding agent. Now: {}. Any other model: /memory-model <id|provider:id|default>",
                            crate::elpis_background_model::describe(&self.config)
                        )
                        .dim(),
                    ),
                ])
                .wrap(Wrap { trim: false }),
            ),
            footer_hint: Some(picker_hint_line_for_keymap(&self.bottom_pane.list_keymap())),
            items,
            ..SelectionViewParams::picker()
        });
        self.request_redraw();
    }

    fn save_background_model(&mut self, choice: BackgroundModelChoice) {
        self.app_event_tx
            .send(AppEvent::Elpis(ElpisAppEvent::SaveBackgroundModel(choice)));
    }

    /// Uses a saved `/memory-model` choice in this chat.
    pub(crate) fn apply_background_model(&mut self, choice: &BackgroundModelChoice) {
        choice.apply_to(&mut self.config);
    }
}
