//! Elpis: the provider-aware `/model` picker ("Choose a mind") from v0.3.0.
//!
//! Every model picker names the provider the thread runs on, how Elpis reaches it, its wire
//! protocol and where its key comes from, and offers "Change provider…" and, while the provider
//! has no key, "Add API key…". The app server lists models only for the provider the process
//! started with, so a provider browsed here, or switched to, lists its own models through the
//! Elpis gateway library.

use std::sync::PoisonError;
use std::sync::RwLock;

use super::*;
use crate::elpis_app_event::ElpisAppEvent;
use codex_elpis_gateway::KeySource;
use codex_model_provider_info::ModelProviderInfo;

pub(super) const ELPIS_PROVIDER_SELECTION_VIEW_ID: &str = "elpis-provider-selection";
pub(super) const ELPIS_PROVIDER_MODELS_VIEW_ID: &str = "elpis-provider-models";
/// Held open while a provider's models load, so the popup stack is never empty between the
/// provider list closing and the model list opening.
pub(super) const ELPIS_PROVIDER_LOADING_VIEW_ID: &str = "elpis-provider-loading";

/// The pickers' id for the Claude subscription.
pub(crate) const CLAUDE_SUBSCRIPTION_PROVIDER_ID: &str = "claude-subscription";
pub(super) const ANTIGRAVITY_PROVIDER_ID: &str = "antigravity";
pub(crate) const OPENAI_CREDITS_PROVIDER_ID: &str = "openai-credits";

/// The providers the pickers offer first, in this order. Configured vendors
/// follow; other built-ins (Gemini, Ollama, LM Studio, Bedrock) appear only while active.
const LISTED_PROVIDERS: [&str; 6] = [
    codex_model_provider_info::OPENAI_PROVIDER_ID,
    OPENAI_CREDITS_PROVIDER_ID,
    CLAUDE_SUBSCRIPTION_PROVIDER_ID,
    codex_model_provider_info::ANTHROPIC_PROVIDER_ID,
    ANTIGRAVITY_PROVIDER_ID,
    codex_model_provider_info::OPENROUTER_PROVIDER_ID,
];

/// A subscription the Elpis bridge (`tools/elpis-claude/acp-bridge.mts`) serves: the bridge adds
/// the models whose ids start with its prefix to the model list and answers their turns through
/// the subscription's own agent, whatever provider is configured. It names no configured
/// provider: choosing one of its models changes the model, never the provider, and its models
/// answer chat turns only.
pub(crate) struct BridgedProvider {
    model_prefix: &'static str,
    /// The pickers' id.
    pub(crate) id: &'static str,
    /// How Elpis names it as a provider.
    pub(crate) name: &'static str,
    /// What it takes for it to answer, as the picker says it.
    credential: &'static str,
    /// How Elpis reaches it, as the picker says it.
    route: &'static str,
    /// Its model list's subtitle while it lists models.
    answers: &'static str,
    /// Its entry in the bridge's account record (`elpis-claude/accounts.json`).
    account_key: &'static str,
    /// The start of the limit ids the bridge streams for it (`account/rateLimits/updated`).
    limit_id_prefix: &'static str,
}

static BRIDGED_PROVIDERS: [BridgedProvider; 3] = [
    BridgedProvider {
        model_prefix: "claude/",
        id: CLAUDE_SUBSCRIPTION_PROVIDER_ID,
        name: "Claude subscription",
        credential: "your Claude sign-in",
        route: "Claude Code, through the Elpis Claude bridge",
        answers: "Claude Code answers; this conversation and its provider stay.",
        account_key: "claude",
        limit_id_prefix: "claude",
    },
    BridgedProvider {
        model_prefix: "agy/",
        id: ANTIGRAVITY_PROVIDER_ID,
        name: "Antigravity",
        credential: "your Antigravity sign-in",
        route: "the Antigravity CLI (agy), through the Elpis Claude bridge",
        answers: "Antigravity answers; this conversation and its provider stay.",
        account_key: "agy",
        limit_id_prefix: "antigravity",
    },
    BridgedProvider {
        model_prefix: "openai-credits/",
        id: OPENAI_CREDITS_PROVIDER_ID,
        name: "OpenAI API credits",
        credential: "your OpenAI API key",
        route: "Elpis using the OpenAI API",
        answers: "Elpis uses the OpenAI API to answer.",
        account_key: OPENAI_CREDITS_PROVIDER_ID,
        limit_id_prefix: OPENAI_CREDITS_PROVIDER_ID,
    },
];

impl BridgedProvider {
    fn lists(&self, preset: &ModelPreset) -> bool {
        preset.show_in_picker && preset.model.starts_with(self.model_prefix)
    }

    /// Its models in a model list; none without the bridge.
    pub(crate) fn presets(&self, catalog: &[ModelPreset]) -> Vec<ModelPreset> {
        catalog
            .iter()
            .filter(|preset| self.lists(preset))
            .cloned()
            .collect()
    }
}

/// The bridged subscription with this picker id.
pub(crate) fn bridged_provider(provider_id: &str) -> Option<&'static BridgedProvider> {
    BRIDGED_PROVIDERS
        .iter()
        .find(|bridged| bridged.id == provider_id)
}

/// The bridged subscription that serves `model`, if one does.
pub(crate) fn bridged_provider_of_model(model: &str) -> Option<&'static BridgedProvider> {
    BRIDGED_PROVIDERS
        .iter()
        .find(|bridged| model.starts_with(bridged.model_prefix))
}

/// The account a Claude or Antigravity chat answers on, as the bridge recorded it in Elpis's
/// home; `None` for any other model.
pub(crate) fn subscription_account(
    codex_home: &std::path::Path,
    model: &str,
) -> Option<crate::status::StatusAccountDisplay> {
    let bridged = bridged_provider_of_model(model)?;
    let record = std::fs::read_to_string(codex_home.join("elpis-claude").join("accounts.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
    let entry = record
        .as_ref()
        .and_then(|record| record.get(bridged.account_key));
    let field = |name: &str| {
        entry
            .and_then(|entry| entry.get(name))
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
    };
    Some(crate::status::StatusAccountDisplay::Subscription {
        name: bridged.name.to_string(),
        email: field("email"),
        plan: field("plan"),
    })
}

impl BridgedProvider {
    /// Whether a usage limit belongs to this subscription.
    pub(crate) fn owns_limit(&self, limit_id: &str) -> bool {
        limit_id.starts_with(self.limit_id_prefix)
    }
}

/// Whether a usage limit is a bridged subscription's (Claude, Antigravity), not the ChatGPT plan's.
pub(crate) fn is_bridged_limit(limit_id: &str) -> bool {
    BRIDGED_PROVIDERS
        .iter()
        .any(|bridged| bridged.owns_limit(limit_id))
}

pub(crate) fn is_bridged_model(model: &str) -> bool {
    bridged_provider_of_model(model).is_some()
}

/// The provider whose models the app server lists: the one the process started with.
static CATALOG_PROVIDER: RwLock<Option<String>> = RwLock::new(None);

/// Records the provider the app server started with. Called once before the app runs.
pub(crate) fn set_elpis_catalog_provider(provider_id: &str) {
    *CATALOG_PROVIDER
        .write()
        .unwrap_or_else(PoisonError::into_inner) = Some(provider_id.to_string());
}

pub(crate) fn elpis_catalog_provider() -> Option<String> {
    CATALOG_PROVIDER
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// A pasted API key. Its debug form never shows the key.
pub(crate) struct ElpisSecret(pub(crate) String);

impl std::fmt::Debug for ElpisSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ElpisSecret(••••)")
    }
}

/// Picker actions that need the app: listing a provider's models, saving a key, switching.
#[derive(Debug)]
pub(crate) enum ElpisProviderEvent {
    /// Open the provider list ("Change provider…").
    OpenProviders,
    SearchCatalog {
        provider_id: String,
        request_id: uuid::Uuid,
    },
    /// List a provider's models.
    Browse { provider_id: String },
    /// Fetch a provider's list for effort lookups; `offer` opens the current model's levels
    /// when it arrives (after a switch to that provider).
    PrefetchPresets { provider_id: String, offer: bool },
    /// The list `PrefetchPresets` asked for.
    PresetsLoaded {
        provider_id: String,
        result: Result<Vec<ModelPreset>, String>,
        offer: bool,
    },
    /// A provider's models arrived.
    ModelsLoaded {
        provider_id: String,
        /// The id [`ChatWidget::begin_elpis_models_loading`] returned for this lookup.
        request_id: uuid::Uuid,
        result: Result<Vec<ModelPreset>, String>,
    },
    /// Ask for a provider's key ("Add API key…").
    OpenKeyPrompt { provider_id: String },
    /// Save a pasted key into the Elpis home.
    SaveKey {
        provider_id: String,
        key: ElpisSecret,
    },
    /// Continue this conversation on `provider_id` with `model`.
    Switch { provider_id: String, model: String },
}

fn send(tx: &AppEventSender, event: ElpisProviderEvent) {
    tx.send(AppEvent::Elpis(ElpisAppEvent::Provider(event)));
}

/// Where the owner mints a key for a built-in provider.
fn api_key_url(provider_id: &str) -> Option<&'static str> {
    match provider_id {
        codex_model_provider_info::ANTHROPIC_PROVIDER_ID => {
            Some("https://console.anthropic.com/settings/keys")
        }
        codex_model_provider_info::GOOGLE_GEMINI_PROVIDER_ID => {
            Some("https://aistudio.google.com/apikey")
        }
        codex_model_provider_info::OPENROUTER_PROVIDER_ID => Some("https://openrouter.ai/keys"),
        _ => None,
    }
}

/// Lists a gateway provider's models for the picker by asking its vendor now. Every other
/// provider is listed live by the app server (`model/list`), never from a bundled list.
pub(crate) async fn load_elpis_provider_models(
    home: PathBuf,
    provider_id: String,
    provider: ModelProviderInfo,
) -> Result<Vec<ModelPreset>, String> {
    let Some(catalog) = codex_elpis_gateway::provider_models(&home, &provider).await else {
        return Err(format!(
            "`{provider_id}` is not served by the Elpis gateway; the engine lists its models"
        ));
    };
    let catalog = catalog?;
    let mut models = catalog.models;
    models.sort_by_key(|model| model.priority);
    let mut presets: Vec<ModelPreset> = models.into_iter().map(Into::into).collect();
    ModelPreset::mark_default_by_picker_visibility(&mut presets);
    Ok(presets)
}

/// How the pickers name a provider.
pub(crate) fn elpis_provider_display_name(
    provider_id: &str,
    provider: Option<&ModelProviderInfo>,
) -> String {
    if let Some(bridged) = bridged_provider(provider_id) {
        return bridged.name.to_string();
    }
    // Codex names both local servers "gpt-oss"; name them apart.
    match provider_id {
        codex_model_provider_info::OLLAMA_OSS_PROVIDER_ID => return "Ollama (local)".to_string(),
        codex_model_provider_info::LMSTUDIO_OSS_PROVIDER_ID => {
            return "LM Studio (local)".to_string();
        }
        _ => {}
    }
    provider
        .map(|provider| provider.name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| provider_id.to_string())
}

/// [`LISTED_PROVIDERS`] in order, including subscriptions whose models `catalog` carries;
/// then configured vendors by id and any other active built-in, each exactly once.
fn elpis_chat_model_providers(
    providers: &std::collections::HashMap<String, ModelProviderInfo>,
    active: &str,
    catalog: &[ModelPreset],
) -> Vec<(String, String)> {
    let builtins =
        codex_model_provider_info::built_in_model_providers(/*openai_base_url*/ None);
    let mut configured: Vec<&str> = providers
        .keys()
        .map(String::as_str)
        .filter(|id| !LISTED_PROVIDERS.contains(id) && !builtins.contains_key(*id))
        .collect();
    configured.sort_unstable();
    let listed_ids = LISTED_PROVIDERS
        .iter()
        .copied()
        .chain(configured.iter().copied())
        .chain(
            (!LISTED_PROVIDERS.contains(&active) && !configured.contains(&active))
                .then_some(active),
        );
    listed_ids
        .filter_map(|id| match bridged_provider(id) {
            Some(bridged) => catalog
                .iter()
                .any(|preset| bridged.lists(preset))
                .then(|| (id.to_string(), bridged.name.to_string())),
            None => providers.get(id).map(|provider| {
                (
                    id.to_string(),
                    elpis_provider_display_name(id, Some(provider)),
                )
            }),
        })
        .collect()
}

impl ChatWidget {
    pub(crate) fn edit_provider_draft(&mut self, key: KeyEvent) {
        self.bottom_pane.edit_provider_draft(key);
    }

    /// The provider a person sees for the chat model. A bridged subscription's model (Claude
    /// subscription, Antigravity) is served by the bridge, so it shows as that subscription;
    /// `config.model_provider_id` stays the configured provider because `/model` and the key
    /// checks read it.
    pub(crate) fn displayed_chat_provider(&self) -> &str {
        match bridged_provider_of_model(self.current_model()) {
            Some(bridged) => bridged.name,
            None => self.config.model_provider_id.as_str(),
        }
    }

    fn elpis_provider(&self, provider_id: &str) -> Option<&ModelProviderInfo> {
        self.config.model_providers.get(provider_id)
    }

    fn elpis_provider_name(&self, provider_id: &str) -> String {
        elpis_provider_display_name(provider_id, self.elpis_provider(provider_id))
    }

    fn elpis_key_source(&self, provider_id: &str) -> Option<KeySource> {
        let provider = self.elpis_provider(provider_id)?;
        codex_elpis_gateway::provider_key_source(self.config.codex_home.as_path(), provider)
    }

    pub(super) fn elpis_needs_key(&self, provider_id: &str) -> bool {
        self.elpis_key_source(provider_id) == Some(KeySource::Missing)
    }

    /// What it takes for this provider to answer, as the picker says it.
    fn elpis_credential_label(&self, provider_id: &str) -> String {
        if let Some(bridged) = bridged_provider(provider_id) {
            return bridged.credential.to_string();
        }
        let env_key = self
            .elpis_provider(provider_id)
            .and_then(codex_model_provider_info::gateway_route)
            .and_then(|route| route.env_key);
        match self.elpis_key_source(provider_id) {
            Some(KeySource::Configured) => "key in config.toml".to_string(),
            Some(KeySource::Saved) => "key saved in this Elpis home".to_string(),
            Some(KeySource::Environment) => {
                format!("environment variable {}", env_key.unwrap_or_default())
            }
            Some(KeySource::NotRequired) => "none required".to_string(),
            Some(KeySource::Missing) => match env_key {
                Some(env_key) => format!("missing · set {env_key} or add a key"),
                None => "missing · add a key".to_string(),
            },
            None => match self.elpis_provider(provider_id) {
                Some(provider) if provider.aws.is_some() => "your AWS credentials".to_string(),
                Some(provider) if provider.requires_openai_auth => {
                    "your OpenAI sign-in".to_string()
                }
                _ => "none required".to_string(),
            },
        }
    }

    /// Provider, route, protocol and credential of the provider a picker lists.
    pub(super) fn elpis_provider_header_lines(&self, provider_id: &str) -> Vec<Line<'static>> {
        let name = self.elpis_provider_name(provider_id);
        let gateway_route = self
            .elpis_provider(provider_id)
            .and_then(codex_model_provider_info::gateway_route);
        let (route, protocol) = match (gateway_route, bridged_provider(provider_id)) {
            (None, Some(bridged)) => (
                bridged.route.to_string(),
                "Agent Client Protocol (ACP)".to_string(),
            ),
            (Some(route), _) => (
                format!("Elpis gateway → {}", route.upstream_base_url),
                route.wire.display_name().to_string(),
            ),
            (None, None) => (
                self.elpis_provider(provider_id)
                    .and_then(|provider| provider.base_url.clone())
                    .unwrap_or_else(|| "the provider's default endpoint".to_string()),
                "OpenAI Responses".to_string(),
            ),
        };
        let credential = self.elpis_credential_label(provider_id);
        vec![
            Line::from(format!("Provider: {name} ({provider_id})").dim()),
            Line::from(format!("Route: {route}").dim()),
            Line::from(format!("Protocol: {protocol}").dim()),
            Line::from(format!("Credential: {credential}").dim()),
        ]
    }

    /// Provider navigation and editable credentials for the current route.
    pub(super) fn elpis_picker_rows(&self, provider_id: &str) -> Vec<(String, SelectionItem)> {
        let mut rows = vec![(
            "elpis:change-provider".to_string(),
            SelectionItem {
                name: "Change provider…".to_string(),
                description: Some(format!(
                    "Currently {}",
                    self.elpis_provider_name(provider_id)
                )),
                actions: vec![Box::new(|tx| send(tx, ElpisProviderEvent::OpenProviders))],
                dismiss_on_select: true,
                ..Default::default()
            },
        )];
        if let Some(source @ (KeySource::Missing | KeySource::Environment | KeySource::Saved)) =
            self.elpis_key_source(provider_id)
        {
            let label = if source == KeySource::Missing {
                "Add API key…"
            } else {
                "Change API key…"
            };
            let description = match api_key_url(provider_id) {
                Some(url) => format!("Paste it here · get one at {url}"),
                None => "Paste it here; it is saved in this Elpis home".to_string(),
            };
            let provider_for_action = provider_id.to_string();
            rows.push((
                "elpis:add-api-key".to_string(),
                SelectionItem {
                    name: label.to_string(),
                    search_value: Some(format!("{label} {provider_id}")),
                    description: Some(description),
                    actions: vec![Box::new(move |tx| {
                        send(
                            tx,
                            ElpisProviderEvent::OpenKeyPrompt {
                                provider_id: provider_for_action.clone(),
                            },
                        );
                    })],
                    dismiss_on_select: true,
                    ..Default::default()
                },
            ));
        }
        if let Some(row) = self.claude_accounts_picker_row(provider_id) {
            rows.push(("elpis:claude-accounts".to_string(), row));
        }
        rows
    }

    /// For `/model` on a thread whose provider the app server does not list: list that
    /// provider's models here instead. Returns whether it did.
    pub(super) fn elpis_open_model_popup_for_other_provider(&self) -> bool {
        let provider_id = self.config.model_provider_id.clone();
        if elpis_catalog_provider().is_none_or(|catalog| catalog == provider_id) {
            return false;
        }
        send(
            &self.app_event_tx,
            ElpisProviderEvent::Browse { provider_id },
        );
        true
    }

    /// Every configured provider, each with what it needs to answer, and each bridged
    /// subscription while the model list carries its models.
    pub(crate) fn open_elpis_provider_popup(&mut self) {
        self.provider_popup_request_id = None;
        self.model_catalog_error = None;
        self.fetch_claude_accounts();
        self.show_elpis_provider_popup();
    }

    pub(super) fn refresh_elpis_provider_popup(&mut self) {
        if self.bottom_pane.has_view(ELPIS_PROVIDER_SELECTION_VIEW_ID) {
            self.show_elpis_provider_popup();
        }
    }

    /// Bridged subscriptions belong to the startup server, even when a chat
    /// is using a different provider's scoped catalog.
    fn startup_provider_models(&self) -> &[ModelPreset] {
        if self.model_catalog.is_default_provider() {
            self.model_catalog.models()
        } else {
            self.model_catalog.models_for(&elpis_catalog_provider())
        }
    }

    fn searchable_providers(&self) -> Vec<(String, String)> {
        elpis_chat_model_providers(
            &self.config.model_providers,
            &self.config.model_provider_id,
            self.startup_provider_models(),
        )
    }

    pub(crate) fn provider_popup_request_is_current(&self, request_id: uuid::Uuid) -> bool {
        self.provider_popup_request_id == Some(request_id)
            && !self.model_catalog.provider_may_have_changed()
    }

    pub(super) fn refresh_model_search(&mut self) {
        let request_id = uuid::Uuid::new_v4();
        self.provider_popup_request_id = Some(request_id);
        for (provider_id, _) in self.searchable_providers() {
            if bridged_provider(&provider_id).is_none() && !self.elpis_needs_key(&provider_id) {
                send(
                    &self.app_event_tx,
                    ElpisProviderEvent::SearchCatalog {
                        provider_id,
                        request_id,
                    },
                );
            }
        }
    }

    fn show_elpis_provider_popup(&mut self) {
        // A bridged subscription's model answers instead of the configured provider.
        let active = match bridged_provider_of_model(self.current_model()) {
            Some(bridged) => bridged.id.to_string(),
            None => self.config.model_provider_id.clone(),
        };
        let providers = self.searchable_providers();
        let mut items: Vec<SelectionItem> = providers
            .iter()
            .cloned()
            .map(|(id, name)| {
                let provider_for_action = id.clone();
                SelectionItem {
                    description: Some(self.elpis_credential_label(&id)),
                    search_value: Some(format!("{name} {id}")),
                    is_current: id == active,
                    name,
                    actions: vec![Box::new(move |tx| {
                        send(
                            tx,
                            ElpisProviderEvent::Browse {
                                provider_id: provider_for_action.clone(),
                            },
                        );
                    })],
                    dismiss_on_select: true,
                    ..Default::default()
                }
            })
            .collect();
        // While the Claude subscription answers, its accounts are one step away.
        if let Some(row) = self.claude_accounts_picker_row(&active) {
            items.push(row);
        }
        for (id, name) in providers {
            if let Some((_, mut key)) = self
                .elpis_picker_rows(&id)
                .into_iter()
                .find(|(action, _)| action == "elpis:add-api-key")
            {
                key.name = format!("{name} · {}", key.name);
                key.description = Some(self.elpis_credential_label(&id));
                key.search_only = true;
                items.push(key);
            }
            if self.elpis_needs_key(&id) {
                continue;
            }
            let subscription = bridged_provider(&id).is_some();
            for preset in self.cached_picker_models(&id).unwrap_or_default() {
                if !preset.show_in_picker || subscription != is_bridged_model(&preset.model) {
                    continue;
                }
                let mut row = self.provider_model_item(&id, preset);
                row.description = Some(name.clone());
                row.search_only = true;
                items.push(row);
            }
        }
        let selected_index = self
            .bottom_pane
            .selected_index_for_present_view(ELPIS_PROVIDER_SELECTION_VIEW_ID);
        let initial_selected_idx =
            selected_index.or_else(|| items.iter().position(|item| item.is_current));
        let params = SelectionViewParams {
            view_id: Some(ELPIS_PROVIDER_SELECTION_VIEW_ID),
            title: Some("Choose a provider or search all models".to_string()),
            subtitle: Some(self.model_catalog_error.clone().unwrap_or_else(|| {
                "Type a model name to switch directly, or type key to manage credentials.".into()
            })),
            items,
            is_searchable: true,
            search_placeholder: Some("Search providers or models".to_string()),
            initial_selected_idx,
            ..SelectionViewParams::picker()
        };
        if self.bottom_pane.has_view(ELPIS_PROVIDER_SELECTION_VIEW_ID) {
            self.bottom_pane
                .replace_model_picker_if_present(ELPIS_PROVIDER_SELECTION_VIEW_ID, params);
        } else {
            self.bottom_pane.show_selection_view(params);
        }
    }

    pub(super) fn invalidate_provider_picker_cache(&mut self) {
        self.provider_picker_cache.clear();
        self.provider_presets.clear();
        self.picker_can_use_startup_catalog = false;
        self.provider_popup_request_id = None;
        self.bottom_pane
            .dismiss_view_by_id(ELPIS_PROVIDER_MODELS_VIEW_ID);
        self.bottom_pane
            .dismiss_view_by_id(ELPIS_PROVIDER_LOADING_VIEW_ID);
    }

    fn cached_picker_models(&self, provider: &str) -> Option<Vec<ModelPreset>> {
        if let Some((_, models)) = self.provider_picker_cache.get(provider) {
            return Some(models.clone());
        }
        if !self.picker_can_use_startup_catalog {
            return None;
        }
        // The same server catalog that made a subscription visible already contains its
        // selectable rows. Never borrow another provider's rows, or reuse them after sign-in changes.
        let catalog = self.startup_provider_models();
        if let Some(bridged) = bridged_provider(provider) {
            let rows = bridged.presets(catalog);
            return (!rows.is_empty()).then_some(rows);
        }
        (elpis_catalog_provider().as_deref() == Some(provider)
            && catalog
                .iter()
                .any(|m| m.show_in_picker && !is_bridged_model(&m.model)))
        .then(|| catalog.to_vec())
    }

    /// Reuse only results from this opening of the provider picker. Earlier lists
    /// can still populate a loading view, but must be refreshed after a new search.
    pub(crate) fn open_fresh_provider_models(&mut self, provider_id: &str) -> bool {
        let Some((request_id, models)) = self.provider_picker_cache.get(provider_id) else {
            return false;
        };
        if !self.provider_popup_request_is_current(*request_id) {
            return false;
        }
        let models = models.clone();
        self.provider_popup_request_id = None;
        self.open_elpis_provider_models(provider_id.to_string(), Ok(models));
        true
    }

    /// Shows a "loading" picker while the App lists `provider_id`'s models, and returns the id
    /// its reply must carry. The picker keeps the popup stack occupied, so input queued behind
    /// `/model` waits until a model is picked or the picker is cancelled, instead of leaving for
    /// the old model between the provider list closing and the model list opening.
    pub(crate) fn begin_elpis_models_loading(&mut self, provider_id: &str) -> uuid::Uuid {
        self.bottom_pane
            .dismiss_view_by_id(ELPIS_PROVIDER_LOADING_VIEW_ID);
        let request_id = uuid::Uuid::new_v4();
        // The provider browser must not supersede account discovery, which can
        // have queued input waiting for its result.
        self.provider_popup_request_id = Some(request_id);
        self.model_catalog_error = None;
        if let Some(models) = self.cached_picker_models(provider_id) {
            self.show_provider_model_rows(
                provider_id.to_string(),
                Ok(models),
                Some("Refreshing models…".into()),
            );
            return request_id;
        }
        self.bottom_pane.show_selection_view(SelectionViewParams {
            view_id: Some(ELPIS_PROVIDER_LOADING_VIEW_ID),
            title: Some("Choose a mind".to_string()),
            subtitle: Some(format!(
                "Loading {} models…",
                self.elpis_provider_name(provider_id)
            )),
            items: vec![SelectionItem {
                name: "Loading models…".to_string(),
                is_disabled: true,
                ..Default::default()
            }],
            ..SelectionViewParams::picker()
        });
        request_id
    }

    /// The reply to [`Self::begin_elpis_models_loading`]: the model list replaces the loading
    /// picker. A reply is dropped when its lookup was superseded, or when the loading picker was
    /// cancelled or covered, so it never reopens a popup the owner has left.
    pub(crate) fn finish_elpis_models_loading(
        &mut self,
        request_id: uuid::Uuid,
        provider_id: String,
        result: Result<Vec<ModelPreset>, String>,
    ) {
        if !self.provider_popup_request_is_current(request_id) {
            return;
        }
        if self.bottom_pane.active_view_id() == Some(ELPIS_PROVIDER_SELECTION_VIEW_ID) {
            match result {
                Ok(models) => {
                    self.provider_picker_cache
                        .insert(provider_id, (request_id, models));
                    self.refresh_elpis_provider_popup();
                }
                Err(error) => {
                    self.model_catalog_error = Some(format!("{provider_id}: {error}"));
                    self.refresh_elpis_provider_popup();
                }
            }
            return;
        }
        self.provider_popup_request_id = None;
        if let Ok(models) = &result {
            self.provider_picker_cache
                .insert(provider_id.clone(), (request_id, models.clone()));
        }
        let loading = self
            .bottom_pane
            .dismiss_active_view_if_id(ELPIS_PROVIDER_LOADING_VIEW_ID);
        if !loading && self.bottom_pane.active_view_id() != Some(ELPIS_PROVIDER_MODELS_VIEW_ID) {
            return;
        }
        if let Err(error) = &result
            && let Some(models) = self.cached_picker_models(&provider_id)
        {
            self.show_provider_model_rows(
                provider_id,
                Ok(models),
                Some(format!(
                    "Refresh failed: {error}. Showing last known models."
                )),
            );
        } else {
            self.open_elpis_provider_models(provider_id, result);
        }
    }

    /// A provider's own models. Picking a provider's model on another provider continues this
    /// conversation there; picking a bridged subscription's model (see [`bridged_provider`])
    /// works as in the main list and keeps the provider.
    pub(crate) fn open_elpis_provider_models(
        &mut self,
        provider_id: String,
        result: Result<Vec<ModelPreset>, String>,
    ) {
        self.show_provider_model_rows(provider_id, result, None);
    }

    fn provider_model_item(&self, provider: &str, preset: ModelPreset) -> SelectionItem {
        if provider == self.config.model_provider_id || bridged_provider(provider).is_some() {
            return self.catalog_model_item(preset);
        }
        let provider_id = provider.to_string();
        let model = preset.model;
        let scoped = self.scope_model_picker_event();
        SelectionItem {
            search_value: Some(format!("{} {model}", preset.display_name)),
            name: preset.display_name,
            description: (!preset.description.is_empty()).then_some(preset.description),
            actions: vec![Box::new(move |tx| {
                tx.send(scoped(AppEvent::Elpis(ElpisAppEvent::Provider(
                    ElpisProviderEvent::Switch {
                        provider_id: provider_id.clone(),
                        model: model.clone(),
                    },
                ))));
            })],
            dismiss_on_select: true,
            ..Default::default()
        }
    }

    fn show_provider_model_rows(
        &mut self,
        provider_id: String,
        result: Result<Vec<ModelPreset>, String>,
        notice: Option<String>,
    ) {
        let is_active = provider_id == self.config.model_provider_id;
        let current_model = self.current_model().to_string();
        let bridged = bridged_provider(&provider_id);
        let bridged_rows: Vec<SelectionItem> = bridged
            .map(|bridged| match &result {
                Ok(models) if !models.is_empty() => bridged.presets(models),
                _ if self.picker_can_use_startup_catalog => {
                    bridged.presets(self.startup_provider_models())
                }
                _ => Vec::new(),
            })
            .unwrap_or_default()
            .into_iter()
            .map(|preset| self.catalog_model_item(preset))
            .collect();
        let mut items: Vec<SelectionItem> = Vec::new();
        let failed = result.is_err();
        let (presets, subtitle) = match (result, bridged) {
            (Ok(_), Some(bridged)) => {
                let subtitle = if bridged_rows.is_empty() {
                    format!("No {} models are listed right now.", bridged.name)
                } else {
                    bridged.answers.to_string()
                };
                (Vec::new(), subtitle)
            }
            (Ok(presets), None) => {
                // The app server's list carries the bridged subscriptions' models; they are
                // listed under their own providers.
                let presets: Vec<ModelPreset> = presets
                    .into_iter()
                    .filter(|preset| preset.show_in_picker && !is_bridged_model(&preset.model))
                    .collect();
                let subtitle = if presets.is_empty() {
                    "This provider lists no models right now.".to_string()
                } else if is_active {
                    "Pick a model for this conversation.".to_string()
                } else {
                    "Picking a model continues this conversation on this provider.".to_string()
                };
                (presets, subtitle)
            }
            (Err(error), _) => (Vec::new(), format!("Could not list its models: {error}")),
        };
        // The current model stays selected even when the live list no longer carries it.
        let owns_current_model = match bridged {
            Some(bridged) => bridged_provider_of_model(&current_model)
                .is_some_and(|owner| owner.id == bridged.id),
            None => is_active && !is_bridged_model(&current_model),
        };
        let current_row = (owns_current_model
            && !current_model.is_empty()
            && !presets.iter().any(|preset| preset.model == current_model)
            && !bridged_rows.iter().any(|row| row.is_current))
        .then(|| SelectionItem {
            name: self.model_display_name().to_string(),
            description: Some(format!(
                "{current_model} · current model, not in the latest list"
            )),
            search_value: Some(current_model.clone()),
            is_current: true,
            dismiss_on_select: true,
            ..Default::default()
        });
        items.extend(
            presets
                .into_iter()
                .map(|preset| self.provider_model_item(&provider_id, preset)),
        );
        items.extend(current_row);
        let elpis_rows = self.elpis_picker_rows(&provider_id);
        // Without a current model, the first model starts highlighted.
        let first_model = elpis_rows.len();
        items.splice(0..0, bridged_rows);
        items.splice(0..0, elpis_rows.into_iter().map(|(_, item)| item));
        let refresh_failed = failed
            || notice
                .as_deref()
                .is_some_and(|text| text.starts_with("Refresh failed:"));
        if refresh_failed {
            let provider = provider_id.clone();
            items.push(SelectionItem {
                name: "Retry refresh".into(),
                search_value: Some("Retry refresh".into()),
                actions: vec![Box::new(move |tx| {
                    send(
                        tx,
                        ElpisProviderEvent::Browse {
                            provider_id: provider.clone(),
                        },
                    )
                })],
                dismiss_on_select: true,
                ..Default::default()
            });
        }
        let subtitle = notice.unwrap_or(subtitle);
        let mut header = vec![
            Line::from("Choose a mind".bold()),
            Line::from(if failed {
                subtitle.red()
            } else {
                subtitle.dim()
            }),
        ];
        header.extend(self.elpis_provider_header_lines(&provider_id));
        // Searchable, since a provider such as OpenRouter lists hundreds of models; the current
        // model starts highlighted.
        let initial_selected_idx = items
            .iter()
            .position(|item| item.is_current)
            .or((items.len() > first_model).then_some(first_model));
        let params = SelectionViewParams {
            view_id: Some(ELPIS_PROVIDER_MODELS_VIEW_ID),
            items,
            header: Box::new(Paragraph::new(header).wrap(Wrap { trim: false })),
            is_searchable: true,
            search_placeholder: Some("Search models".to_string()),
            initial_selected_idx,
            ..SelectionViewParams::picker()
        };
        if self.bottom_pane.active_view_id() == Some(ELPIS_PROVIDER_MODELS_VIEW_ID) {
            self.bottom_pane
                .refresh_selection_preserving_row(ELPIS_PROVIDER_MODELS_VIEW_ID, params);
        } else {
            self.bottom_pane.show_selection_view(params);
        }
    }

    /// Ask for a provider's key in the terminal, shown as bullets while it is typed.
    pub(crate) fn open_elpis_api_key_prompt(&mut self, provider_id: String) {
        let name = self.elpis_provider_name(&provider_id);
        if self.elpis_key_source(&provider_id).is_none() {
            self.add_info_message(
                format!("{name} does not take an API key here."),
                /*hint*/ None,
            );
            return;
        }
        let context = match api_key_url(&provider_id) {
            Some(url) => format!("Get a key at {url} · saved in this Elpis home, for you alone"),
            None => "Saved in this Elpis home, readable by you alone".to_string(),
        };
        let tx = self.app_event_tx.clone();
        let view = CustomPromptView::new(
            format!("{name} API key"),
            "Paste the key and press Enter".to_string(),
            /*initial_text*/ String::new(),
            Some(context),
            Box::new(move |key: String| {
                send(
                    &tx,
                    ElpisProviderEvent::SaveKey {
                        provider_id: provider_id.clone(),
                        key: ElpisSecret(key),
                    },
                );
            }),
        )
        .masked();
        self.bottom_pane.show_view(Box::new(view));
    }

    /// Store a pasted key, then list the provider's models with it.
    pub(crate) fn save_elpis_provider_key(&mut self, provider_id: String, key: ElpisSecret) {
        let name = self.elpis_provider_name(&provider_id);
        match codex_elpis_gateway::save_provider_key(
            self.config.codex_home.as_path(),
            &provider_id,
            &key.0,
        ) {
            Ok(()) => {
                self.invalidate_provider_picker_cache();
                self.add_info_message(
                    format!("{name} key saved."),
                    Some(
                        "Stored in this Elpis home, readable by you alone. It is used before the \
                         environment variable."
                            .to_string(),
                    ),
                );
                send(
                    &self.app_event_tx,
                    ElpisProviderEvent::Browse { provider_id },
                );
            }
            Err(error) => {
                self.add_error_message(format!("Could not save the {name} key: {error}"));
            }
        }
    }
}
