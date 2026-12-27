//! Evals for the provider-aware `/model` picker ("Choose a mind"): the provider header,
//! "Change provider…", "Add API key…", the provider list, browsing a provider and saving a key.
//!
//! Each behaviour has a positive case and a negative case.

use super::*;
use crate::chatwidget::ElpisProviderEvent;
use crate::chatwidget::elpis_providers::ElpisSecret;
use crate::elpis_app_event::ElpisAppEvent;
use codex_model_provider_info::GatewayWire;
use codex_model_provider_info::ModelProviderInfo;
use pretty_assertions::assert_eq;

const VENDOR: &str = "fixture-vendor";
const UNSET_KEY: &str = "ELPIS_TUI_TEST_KEY_THAT_IS_NEVER_SET";

/// A keyless Anthropic-protocol provider in a fresh home, so no saved key or real variable
/// can leak into the test.
fn add_keyless_vendor(chat: &mut ChatWidget, home: &Path) {
    let mut provider = ModelProviderInfo {
        name: "Fixture Vendor".to_string(),
        base_url: Some("https://vendor.example/v1".to_string()),
        env_key: Some(UNSET_KEY.to_string()),
        ..ModelProviderInfo::default()
    };
    codex_model_provider_info::route_through_gateway(
        VENDOR,
        GatewayWire::AnthropicMessages,
        &mut provider,
    )
    .expect("routed");
    chat.config
        .model_providers
        .insert(VENDOR.to_string(), provider);
    chat.config.codex_home = home.to_path_buf().abs();
}

fn fixture_preset() -> ModelPreset {
    let model: codex_protocol::openai_models::ModelInfo =
        serde_json::from_value(serde_json::json!({
            "slug": "fixture-model",
            "display_name": "Fixture Model",
            "description": "≈200k context",
            "supported_reasoning_levels": [],
            "shell_type": "shell_command",
            "visibility": "list",
            "supported_in_api": true,
            "priority": 0,
            "availability_nux": null,
            "upgrade": null,
            "model_messages": {"instructions_template": "base instructions"},
            "support_verbosity": false,
            "default_verbosity": null,
            "apply_patch_tool_type": "freeform",
            "truncation_policy": {"mode": "bytes", "limit": 10_000},
            "experimental_supported_tools": [],
        }))
        .expect("valid model");
    model.into()
}

fn provider_events(
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<AppEvent>,
) -> Vec<ElpisProviderEvent> {
    std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|event| match event {
            AppEvent::Elpis(ElpisAppEvent::Provider(event)) => Some(event),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn the_model_picker_names_its_provider_and_offers_a_change_of_provider() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;

    chat.open_all_models_popup();
    let popup = render_bottom_popup(&chat, /*width*/ 120);

    assert!(popup.contains("Choose a mind and effort"), "{popup}");
    assert!(popup.contains("Provider: OpenAI (openai)"), "{popup}");
    assert!(popup.contains("Protocol: OpenAI Responses"), "{popup}");
    assert!(popup.contains("Credential: your OpenAI sign-in"), "{popup}");
    // The provider rows open the list, as in v0.3.0. The list keeps the current model in
    // view, so from an old model near the end, Up reaches them.
    let mut popup = popup;
    for _ in 0..12 {
        if popup.contains("Change provider…") {
            break;
        }
        chat.handle_key_event(KeyEvent::new(KeyCode::Up, KeyModifiers::NONE));
        popup = render_bottom_popup(&chat, /*width*/ 120);
    }
    assert!(popup.contains("Change provider…"), "{popup}");
    // Use the catalogue default, not the historical model pinned by transcript fixtures.
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    let default = chat
        .model_catalog
        .models()
        .iter()
        .find(|model| model.is_default && model.show_in_picker)
        .expect("catalogue default")
        .model
        .clone();
    chat.set_model(&default);
    chat.open_all_models_popup();
    let first = render_bottom_popup(&chat, /*width*/ 120);
    assert!(first.contains("Change provider…"), "{first}");
    // The OpenAI sign-in is not an API key typed here.
    assert!(!popup.contains("Add API key…"), "{popup}");
    assert!(!popup.contains("Select Model"), "{popup}");
}

#[tokio::test]
async fn a_gateway_provider_without_a_key_says_so_and_offers_to_add_one() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let home = tempfile::tempdir().expect("tempdir");
    add_keyless_vendor(&mut chat, home.path());

    chat.open_elpis_provider_models(VENDOR.to_string(), Ok(vec![fixture_preset()]));
    let popup = render_bottom_popup(&chat, /*width*/ 120);

    assert!(
        popup.contains("Provider: Fixture Vendor (fixture-vendor)"),
        "{popup}"
    );
    assert!(
        popup.contains("Route: Elpis gateway → https://vendor.example/v1"),
        "{popup}"
    );
    assert!(popup.contains("Protocol: Anthropic Messages"), "{popup}");
    assert!(
        popup.contains(&format!(
            "Credential: missing · set {UNSET_KEY} or add a key"
        )),
        "{popup}"
    );
    assert!(popup.contains("Add API key…"), "{popup}");
    assert!(popup.contains("Fixture Model"), "{popup}");
    assert!(
        popup.contains("Picking a model continues this conversation on this provider."),
        "{popup}"
    );
}

#[tokio::test]
async fn picking_a_browsed_model_asks_to_switch_to_its_provider() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let home = tempfile::tempdir().expect("tempdir");
    add_keyless_vendor(&mut chat, home.path());
    chat.open_elpis_provider_models(VENDOR.to_string(), Ok(vec![fixture_preset()]));
    provider_events(&mut rx);

    for ch in "fixture model".chars() {
        chat.handle_key_event(KeyEvent::from(KeyCode::Char(ch)));
    }
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));

    let events = provider_events(&mut rx);
    assert!(
        matches!(
            events.as_slice(),
            [ElpisProviderEvent::Switch { provider_id, model }]
                if provider_id == VENDOR && model == "fixture-model"
        ),
        "{events:?}"
    );
}

#[tokio::test]
async fn a_listing_error_is_shown_instead_of_models() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let home = tempfile::tempdir().expect("tempdir");
    add_keyless_vendor(&mut chat, home.path());

    chat.open_elpis_provider_models(VENDOR.to_string(), Err("vendor unreachable".to_string()));
    let popup = render_bottom_popup(&chat, /*width*/ 120);

    assert!(
        popup.contains("Could not list its models: vendor unreachable"),
        "{popup}"
    );
    assert!(!popup.contains("Fixture Model"), "{popup}");
    assert!(popup.contains("Change provider…"), "{popup}");
}

/// The provider names a rendered provider list shows, in order: the lines between its search
/// field and its key hints.
fn provider_rows(popup: &str) -> Vec<String> {
    popup
        .lines()
        .skip_while(|line| line.trim() != "Search providers or models")
        .skip(1)
        .map(|line| line.trim_start_matches(['›', ' ']))
        .filter(|row| !row.is_empty())
        .take_while(|row| !row.starts_with("enter "))
        .map(|row| {
            let name = row.split("  ").next().unwrap_or(row);
            name.trim_end_matches(" (current)").trim().to_string()
        })
        .collect()
}

/// Positive: the provider list is OpenAI, the Claude subscription, the Anthropic API key,
/// Antigravity and OpenRouter, in that order. Negative: the providers that do not answer here
/// (Gemini API key, Ollama, LM Studio, Bedrock) are not listed. Configured vendors are listed.
#[tokio::test]
async fn the_provider_list_is_openai_claude_anthropic_antigravity_openrouter() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let home = tempfile::tempdir().expect("tempdir");
    add_keyless_vendor(&mut chat, home.path());
    add_claude_subscription_model(&mut chat);
    add_antigravity_model(&mut chat);

    chat.open_elpis_provider_popup();
    let popup = render_bottom_popup(&chat, /*width*/ 120);

    assert_eq!(
        provider_rows(&popup),
        vec![
            "OpenAI",
            "Claude subscription",
            "Anthropic Claude",
            "Antigravity",
            "OpenRouter",
            "Fixture Vendor",
        ],
        "{popup}"
    );
}

#[tokio::test]
async fn configured_provider_is_searchable_with_its_saved_key_without_becoming_active() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let home = tempfile::tempdir().expect("tempdir");
    add_keyless_vendor(&mut chat, home.path());
    codex_elpis_gateway::save_provider_key(home.path(), VENDOR, "sk-fixture-private")
        .expect("save key");

    chat.open_elpis_provider_popup();
    for ch in VENDOR.chars() {
        chat.handle_key_event(KeyEvent::from(KeyCode::Char(ch)));
    }
    let popup = render_bottom_popup(&chat, /*width*/ 80);
    assert!(popup.contains("Fixture Vendor"), "{popup}");
    assert!(popup.contains("key saved in this Elpis home"), "{popup}");
    assert!(!popup.contains("sk-fixture-private"), "{popup}");
    assert!(!popup.contains("Anthropic Claude"), "{popup}");
    assert_eq!(chat.config.model_provider_id, "openai");
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    assert!(matches!(
        provider_events(&mut rx).as_slice(),
        [ElpisProviderEvent::Browse { provider_id }] if provider_id == VENDOR
    ));

    chat.config.model_provider_id = VENDOR.to_string();
    chat.open_elpis_provider_popup();
    let popup = render_bottom_popup(&chat, /*width*/ 120);
    assert_eq!(
        provider_rows(&popup)
            .iter()
            .filter(|name| *name == "Fixture Vendor")
            .count(),
        1
    );
}

/// Positive: a chat running on a provider the list leaves out still finds it there, selected.
/// Negative: without such a chat, it is not listed (`the_provider_list_is_openai_claude_anthropic_antigravity_openrouter`).
#[tokio::test]
async fn a_left_out_provider_is_listed_while_the_chat_runs_on_it() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.config.model_provider_id = codex_model_provider_info::OLLAMA_OSS_PROVIDER_ID.to_string();

    chat.open_elpis_provider_popup();
    let popup = render_bottom_popup(&chat, /*width*/ 120);

    assert_eq!(
        provider_rows(&popup),
        vec!["OpenAI", "Anthropic Claude", "OpenRouter", "Ollama (local)"],
        "{popup}"
    );
    let selected = popup
        .lines()
        .find(|line| line.trim_start().starts_with('›'))
        .unwrap_or_default();
    assert!(selected.contains("Ollama (local)"), "{popup}");
}

#[tokio::test]
async fn a_saved_key_lands_in_the_home_and_the_provider_is_listed_again() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let home = tempfile::tempdir().expect("tempdir");
    add_keyless_vendor(&mut chat, home.path());

    chat.save_elpis_provider_key(VENDOR.to_string(), ElpisSecret("sk-fixture".to_string()));

    let stored = std::fs::read_to_string(codex_elpis_gateway::provider_keys_path(home.path()))
        .expect("key file");
    assert!(
        stored.contains("\"fixture-vendor\": \"sk-fixture\""),
        "{stored}"
    );
    assert!(matches!(
        provider_events(&mut rx).as_slice(),
        [ElpisProviderEvent::Browse { provider_id }] if provider_id == VENDOR
    ));
    // With a key saved, the picker no longer asks for one.
    chat.open_elpis_provider_models(VENDOR.to_string(), Ok(vec![fixture_preset()]));
    let popup = render_bottom_popup(&chat, /*width*/ 120);
    assert!(!popup.contains("Add API key…"), "{popup}");
    assert!(
        popup.contains("Credential: key saved in this Elpis home"),
        "{popup}"
    );
}

#[tokio::test]
async fn a_key_that_cannot_be_a_header_is_refused_and_nothing_is_listed() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let home = tempfile::tempdir().expect("tempdir");
    add_keyless_vendor(&mut chat, home.path());

    chat.save_elpis_provider_key(VENDOR.to_string(), ElpisSecret("has space".to_string()));

    assert!(!codex_elpis_gateway::provider_keys_path(home.path()).exists());
    assert_eq!(provider_events(&mut rx).len(), 0);
}

#[tokio::test]
async fn no_provider_is_listed_from_a_bundled_catalog() {
    // OpenAI and other direct providers are listed live by the app server (`model/list` with
    // `modelProvider`); the gateway loader refuses them rather than offering a bundled list.
    for (provider_id, provider) in [
        (
            "openai",
            ModelProviderInfo::create_openai_provider(/*base_url*/ None),
        ),
        (
            "ollama",
            codex_model_provider_info::create_oss_provider_with_base_url(
                "http://localhost:11434/v1",
                codex_model_provider_info::WireApi::Responses,
            ),
        ),
    ] {
        let error = crate::chatwidget::load_elpis_provider_models(
            std::env::temp_dir(),
            provider_id.to_string(),
            provider,
        )
        .await
        .expect_err("not a gateway provider");
        assert!(error.contains("the engine lists its models"), "{error}");
    }
}

const CLAUDE_MODEL: &str = "claude/opus";
const CLAUDE_NAME: &str = "Opus 5.5 (Claude subscription)";

fn add_bridged_model(chat: &mut ChatWidget, model: ModelPreset) {
    let mut models = chat.model_catalog.models().to_vec();
    models.insert(0, model);
    Arc::make_mut(&mut chat.model_catalog).set_models(models);
}

fn status_text(chat: &mut ChatWidget) -> String {
    chat.show_status(/*quota_request*/ None);
    let text = chat
        .active_status
        .upgrade()
        .expect("usage report")
        .copy_text();
    chat.dismiss_status_view();
    text
}

/// Adds a Claude subscription model to the app server's list, as the Claude bridge does.
fn add_claude_subscription_model(chat: &mut ChatWidget) {
    let mut claude = get_available_model(chat, "gpt-5.5");
    claude.id = CLAUDE_MODEL.to_string();
    claude.model = CLAUDE_MODEL.to_string();
    claude.display_name = CLAUDE_NAME.to_string();
    claude.description = "Claude Code on your Pro/Max plan".to_string();
    claude.is_default = false;
    claude.supported_reasoning_efforts = Vec::new();
    add_bridged_model(chat, claude);
}

/// The names of the rows a rendered model list shows, in order: the lines between its search
/// field and its key hints.
fn row_names(popup: &str) -> Vec<String> {
    popup
        .lines()
        .skip_while(|line| line.trim() != "Search models")
        .skip(1)
        .map(|line| line.trim_start_matches(['›', ' ']))
        .filter(|row| !row.is_empty() && !matches!(*row, "↑" | "↓"))
        .take_while(|row| !row.starts_with("enter "))
        .map(|row| row.split("  ").next().unwrap_or(row).trim().to_string())
        .collect()
}

/// Positive: OpenAI's list, from the app server's list, shows OpenAI's own models, and so does
/// the full list. Negative: the Claude subscription and Antigravity models the app server's list
/// carries are in neither; they are under their own providers.
#[tokio::test]
async fn a_provider_lists_only_its_own_models() {
    // On the default model the lists open at their top, where other providers' rows went.
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    let gpt = get_available_model(&chat, chat.current_model()).display_name;
    add_claude_subscription_model(&mut chat);
    add_antigravity_model(&mut chat);

    let listed = chat.model_catalog.try_list_models().expect("models");
    chat.open_elpis_provider_models("openai".to_string(), Ok(listed));
    let openai = render_bottom_popup(&chat, /*width*/ 120);
    chat.open_all_models_popup();
    let all_models = render_bottom_popup(&chat, /*width*/ 120);

    for popup in [openai, all_models] {
        assert!(popup.contains(&gpt), "{popup}");
        assert!(!popup.contains(CLAUDE_NAME), "{popup}");
        assert!(!popup.contains(AGY_NAME), "{popup}");
    }
}

/// Negative: without a Claude subscription model in the model list, the provider list offers no
/// Claude subscription. Positive: `the_antigravity_row_appears_only_with_antigravity_models`.
#[tokio::test]
async fn claude_subscription_rows_appear_only_with_the_claude_bridge() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    chat.open_elpis_provider_popup();
    let providers = render_bottom_popup(&chat, /*width*/ 120);
    assert!(!providers.contains("Claude subscription"), "{providers}");
}

/// Positive: with a Claude subscription model in the list, the provider list offers the Claude
/// subscription, which lists only its models and says how it answers. Negative: without one,
/// the provider list has no such row (`claude_subscription_rows_appear_only_with_the_claude_bridge`).
#[tokio::test]
async fn the_provider_list_offers_the_claude_subscription_with_its_models_alone() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    add_claude_subscription_model(&mut chat);

    chat.open_elpis_provider_popup();
    let popup = render_bottom_popup(&chat, /*width*/ 120);
    assert!(popup.contains("Claude subscription"), "{popup}");
    assert!(popup.contains("your Claude sign-in"), "{popup}");
    provider_events(&mut rx);
    for ch in "subscription".chars() {
        chat.handle_key_event(KeyEvent::from(KeyCode::Char(ch)));
    }
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let events = provider_events(&mut rx);
    assert!(
        matches!(
            events.as_slice(),
            [ElpisProviderEvent::Browse { provider_id }]
                if provider_id == crate::chatwidget::CLAUDE_SUBSCRIPTION_PROVIDER_ID
        ),
        "{events:?}"
    );

    // The App lists it from the model list it already has.
    chat.open_elpis_provider_models(
        crate::chatwidget::CLAUDE_SUBSCRIPTION_PROVIDER_ID.to_string(),
        Ok(Vec::new()),
    );
    let popup = render_bottom_popup(&chat, /*width*/ 120);
    assert_eq!(
        row_names(&popup),
        vec!["Change provider…", CLAUDE_NAME],
        "{popup}"
    );
    assert!(popup.contains("Provider: Claude subscription"), "{popup}");
    assert!(popup.contains("Credential: your Claude sign-in"), "{popup}");
}

#[tokio::test]
async fn the_model_command_starts_at_the_provider_list_on_the_current_provider() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    // Before startup completes, /model keeps its old behaviour and opens no provider list.
    chat.dispatch_command(SlashCommand::Model);
    let before = render_bottom_popup(&chat, /*width*/ 120);
    assert!(!before.contains("Choose a provider"), "{before}");

    chat.thread_id = Some(ThreadId::new());
    chat.dispatch_command(SlashCommand::Model);
    let popup = render_bottom_popup(&chat, /*width*/ 120);

    assert!(popup.contains("Choose a provider"), "{popup}");
    let selected = popup
        .lines()
        .find(|line| line.trim_start().starts_with('›'))
        .unwrap_or_default();
    assert!(
        selected.contains("OpenAI"),
        "current provider not selected:\n{popup}"
    );
    // The long model list does not open first.
    assert!(!popup.contains("Choose a mind and effort"), "{popup}");
}

const AGY_PROVIDER: &str = "antigravity";
const AGY_MODEL: &str = "agy/gemini-3.8-flash-high";
const AGY_NAME: &str = "Gemini 3.8 Flash (High) (Antigravity)";

#[tokio::test]
async fn openai_api_credits_picker_requires_a_bridged_model_and_identifies_its_route() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    const PROVIDER: &str = "openai-credits";
    const MODEL: &str = "openai-credits/gpt-6.2-sol";
    const NAME: &str = "OpenAI API credits";

    chat.open_elpis_provider_popup();
    let providers = render_bottom_popup(&chat, /*width*/ 120);
    assert!(!providers.contains(NAME), "{providers}");

    let mut credits = get_available_model(&chat, "gpt-5.5");
    credits.id = MODEL.to_string();
    credits.model = MODEL.to_string();
    credits.display_name = "GPT-6.2 Sol".to_string();
    credits.is_default = false;
    add_bridged_model(&mut chat, credits);
    chat.open_elpis_provider_popup();
    let providers = render_bottom_popup(&chat, /*width*/ 120);
    assert!(providers.contains(NAME), "{providers}");

    chat.open_elpis_provider_models(PROVIDER.to_string(), Ok(Vec::new()));
    let popup = render_bottom_popup(&chat, /*width*/ 120);
    assert_eq!(
        row_names(&popup),
        vec!["Change provider…", "GPT-6.2 Sol"],
        "{popup}"
    );
    assert!(popup.contains("Elpis using the OpenAI API"), "{popup}");
    std::iter::from_fn(|| rx.try_recv().ok()).for_each(drop);
    for ch in "sol".chars() {
        chat.handle_key_event(KeyEvent::from(KeyCode::Char(ch)));
    }
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let preset = assert_matches!(
        rx.try_recv(),
        Ok(AppEvent::OpenReasoningPopup { model }) => model
    );
    assert_eq!(preset.model, MODEL);
    assert_eq!(chat.config.model_provider_id, "openai");
    chat.set_model(MODEL);
    chat.thread_id = Some(ThreadId::new());
    let status = status_text(&mut chat);
    assert!(
        status
            .lines()
            .any(|line| line.contains("Model provider") && line.contains(NAME)),
        "{status}"
    );
}

/// Adds an Antigravity model to the app server's list, as the bridge does.
fn add_antigravity_model(chat: &mut ChatWidget) {
    let mut agy = get_available_model(chat, "gpt-5.5");
    agy.id = AGY_MODEL.to_string();
    agy.model = AGY_MODEL.to_string();
    agy.display_name = AGY_NAME.to_string();
    agy.description = "Gemini through your Antigravity sign-in".to_string();
    agy.is_default = false;
    agy.supported_reasoning_efforts = Vec::new();
    add_bridged_model(chat, agy);
}

/// Positive: with an `agy/` model in the list, the provider list offers Antigravity beside the
/// Claude subscription. Negative: with only Claude subscription models, it offers no Antigravity.
#[tokio::test]
async fn the_antigravity_row_appears_only_with_antigravity_models() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    add_claude_subscription_model(&mut chat);
    chat.open_elpis_provider_popup();
    let providers = render_bottom_popup(&chat, /*width*/ 120);
    assert!(providers.contains("Claude subscription"), "{providers}");
    assert!(!providers.contains("Antigravity"), "{providers}");

    add_antigravity_model(&mut chat);
    chat.open_elpis_provider_popup();
    let providers = render_bottom_popup(&chat, /*width*/ 120);
    assert!(providers.contains("Claude subscription"), "{providers}");
    assert!(providers.contains("Antigravity"), "{providers}");
    assert!(
        providers.contains("your Antigravity sign-in"),
        "{providers}"
    );
}

/// Positive: picking Antigravity in the provider list browses it, and its list holds only the
/// `agy/` models. Negative: the Claude subscription model and the configured provider's own
/// models are not in it.
#[tokio::test]
async fn picking_antigravity_lists_only_antigravity_models() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    add_claude_subscription_model(&mut chat);
    add_antigravity_model(&mut chat);

    chat.open_elpis_provider_popup();
    provider_events(&mut rx);
    for ch in "antigravity".chars() {
        chat.handle_key_event(KeyEvent::from(KeyCode::Char(ch)));
    }
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let events = provider_events(&mut rx);
    assert!(
        matches!(
            events.as_slice(),
            [ElpisProviderEvent::Browse { provider_id }] if provider_id == AGY_PROVIDER
        ),
        "{events:?}"
    );

    // The App lists it from the model list it already has.
    chat.open_elpis_provider_models(AGY_PROVIDER.to_string(), Ok(Vec::new()));
    let popup = render_bottom_popup(&chat, /*width*/ 120);
    assert_eq!(
        row_names(&popup),
        vec!["Change provider…", AGY_NAME],
        "{popup}"
    );
    assert!(
        popup.contains("Provider: Antigravity (antigravity)"),
        "{popup}"
    );
    assert!(
        popup.contains("Credential: your Antigravity sign-in"),
        "{popup}"
    );
}

/// Positive: picking an Antigravity model changes the model as a Claude subscription row does,
/// switches no provider, and the status card and the provider list then name Antigravity.
/// Negative: before the pick, none of them does.
#[tokio::test]
async fn picking_an_antigravity_model_selects_it_with_provider_antigravity() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    chat.thread_id = Some(ThreadId::new());
    add_claude_subscription_model(&mut chat);
    add_antigravity_model(&mut chat);
    let before = status_text(&mut chat);
    assert!(!before.contains("Antigravity"), "{before}");

    chat.open_elpis_provider_models(AGY_PROVIDER.to_string(), Ok(Vec::new()));
    std::iter::from_fn(|| rx.try_recv().ok()).for_each(drop);
    for ch in "gemini".chars() {
        chat.handle_key_event(KeyEvent::from(KeyCode::Char(ch)));
    }
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let events: Vec<AppEvent> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
    assert!(
        events
            .iter()
            .any(|event| matches!(event, AppEvent::SelectSessionModel { model, .. } if model == AGY_MODEL)),
        "{events:?}"
    );
    assert!(
        !events
            .iter()
            .any(|event| matches!(event, AppEvent::Elpis(ElpisAppEvent::Provider(_)))),
        "a provider event was sent: {events:?}"
    );
    assert_eq!(chat.config.model_provider_id, "openai");

    // The App applies the model change.
    chat.set_model(AGY_MODEL);
    let after = status_text(&mut chat);
    let provider_line = after
        .lines()
        .find(|line| line.contains("Model provider"))
        .unwrap_or_default();
    assert!(provider_line.contains("Antigravity"), "{after}");
    chat.open_elpis_provider_popup();
    let providers = render_bottom_popup(&chat, /*width*/ 120);
    let selected = providers
        .lines()
        .find(|line| line.trim_start().starts_with('›'))
        .unwrap_or_default();
    assert!(selected.contains("Antigravity"), "{providers}");
}

/// Codex parity: on the conversation's own provider, picking a model with several effort levels
/// opens Codex's effort list instead of switching at the default effort.
#[tokio::test]
async fn picking_a_model_on_the_current_provider_opens_its_effort_levels() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    let current = get_available_model(&chat, chat.current_model());
    assert!(
        current.supported_reasoning_efforts.len() > 1,
        "fixture needs effort levels"
    );
    let listed = chat.model_catalog.try_list_models().expect("models");
    chat.open_elpis_provider_models("openai".to_string(), Ok(listed));
    while rx.try_recv().is_ok() {}

    for ch in current.model.chars() {
        chat.handle_key_event(KeyEvent::from(KeyCode::Char(ch)));
    }
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));

    let events: Vec<AppEvent> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
    assert!(
        events.iter().any(|event| matches!(event,
            AppEvent::OpenReasoningPopup { model } if model.model == current.model)),
        "picking the model did not open its effort levels: {events:?}"
    );
    assert!(
        !events.iter().any(|event| matches!(
            event,
            AppEvent::Elpis(ElpisAppEvent::Provider(ElpisProviderEvent::Switch { .. }))
        )),
        "the model was switched at its default effort: {events:?}"
    );
}

/// After a switch to another provider, a model with several effort levels offers them.
#[tokio::test]
async fn a_switched_model_with_effort_levels_offers_them() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    let current = get_available_model(&chat, chat.current_model());
    assert!(
        current.supported_reasoning_efforts.len() > 1,
        "fixture needs effort levels"
    );

    chat.offer_effort_levels();

    let popup = render_bottom_popup(&chat, /*width*/ 120);
    assert!(popup.contains(&current.display_name), "{popup}");
    assert!(popup.to_lowercase().contains("medium"), "{popup}");
}

/// Negative: a model with no effort levels opens nothing and says nothing.
#[tokio::test]
async fn a_switched_model_without_effort_levels_offers_nothing() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("fixture-model")).await;
    chat.offer_effort_levels();

    assert!(!chat.bottom_pane.has_active_view());
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn a_claude_subscription_model_shows_claude_as_its_provider() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;
    chat.config.model_provider_id = "openrouter".to_string();
    chat.thread_id = Some(ThreadId::new());

    chat.set_model("claude/opus");
    assert_eq!(chat.displayed_chat_provider(), "Claude subscription");
    assert_eq!(
        chat.status_line_value_for_item(crate::bottom_pane::StatusLineItem::Provider),
        Some("provider: Claude subscription".to_string())
    );
    assert!(
        status_text(&mut chat).contains("Claude subscription"),
        "{}",
        status_text(&mut chat)
    );
    // The configured provider still drives /model and the key checks.
    assert_eq!(chat.config.model_provider_id, "openrouter");

    chat.set_model("apodex/x");
    assert_eq!(chat.displayed_chat_provider(), "openrouter");
    assert_eq!(
        chat.status_line_value_for_item(crate::bottom_pane::StatusLineItem::Provider),
        Some("provider: openrouter".to_string())
    );
    let text = status_text(&mut chat);
    assert!(!text.contains("Claude subscription"), "{text}");
    assert!(text.contains("openrouter"), "{text}");
}

#[tokio::test]
async fn provider_picker_keeps_known_options_through_delay_failure_and_cancel() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.thread_id = Some(ThreadId::new());
    let home = tempfile::tempdir().unwrap();
    add_keyless_vendor(&mut chat, home.path());
    let cold = chat.begin_elpis_models_loading(VENDOR);
    chat.finish_elpis_models_loading(cold, VENDOR.to_string(), Ok(vec![fixture_preset()]));
    chat.handle_key_event(KeyCode::Esc.into());
    let warm = chat.begin_elpis_models_loading(VENDOR);
    let popup = render_bottom_popup(&chat, 120);
    assert!(
        popup.contains("Fixture Model") && popup.contains("Refreshing models"),
        "{popup}"
    );
    chat.finish_elpis_models_loading(warm, VENDOR.to_string(), Err("offline".into()));
    let popup = render_bottom_popup(&chat, 120);
    assert!(
        popup.contains("Fixture Model")
            && popup.contains("Retry refresh")
            && popup.contains("offline"),
        "{popup}"
    );
    chat.handle_key_event(KeyCode::Esc.into());
    let pending = chat.begin_elpis_models_loading(VENDOR);
    chat.handle_key_event(KeyCode::Esc.into());
    chat.finish_elpis_models_loading(pending, VENDOR.to_string(), Ok(Vec::new()));
    assert!(!render_bottom_popup(&chat, 120).contains("Choose a mind"));
    chat.invalidate_provider_picker_cache();
    chat.begin_elpis_models_loading(VENDOR);
    assert!(!render_bottom_popup(&chat, 120).contains("Fixture Model"));
}

#[tokio::test]
async fn first_subscription_browse_can_select_a_known_model_before_the_network_replies() {
    let (mut chat, mut rx, _ops) = make_chatwidget_manual(Some("native")).await;
    let mut known = fixture_preset();
    known.model = "claude/fixture".into();
    known.display_name = "Known subscription model".into();
    let mut other = known.clone();
    other.model = "agy/other".into();
    other.display_name = "Other subscription model".into();
    chat.replace_model_catalog(vec![known, other]);

    let provider = crate::chatwidget::elpis_providers::CLAUDE_SUBSCRIPTION_PROVIDER_ID;
    let pending = chat.begin_elpis_models_loading(provider);
    let shown = render_bottom_popup(&chat, 120);
    assert!(shown.contains("Known subscription model"), "{shown}");
    assert!(!shown.contains("Other subscription model"), "{shown}");
    for ch in "Known subscription".chars() {
        chat.handle_key_event(KeyCode::Char(ch).into());
    }
    chat.handle_key_event(KeyCode::Enter.into());
    assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(|ev| matches!(
        ev, AppEvent::SelectSessionModel { model, .. } if model == "claude/fixture"
    )));
    chat.finish_elpis_models_loading(pending, provider.to_string(), Err("offline".into()));
    assert!(!render_bottom_popup(&chat, 120).contains("Choose a mind"));

    chat.invalidate_provider_picker_cache();
    chat.begin_elpis_models_loading(provider);
    let shown = render_bottom_popup(&chat, 120);
    assert!(!shown.contains("Known subscription model"), "{shown}");
    assert!(shown.contains("Loading models"), "{shown}");
}

#[tokio::test]
async fn model_search_switches_directly_and_offers_replacement_without_revealing_keys() {
    let (mut chat, mut rx, _ops) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.thread_id = Some(ThreadId::new());
    let home = tempfile::tempdir().unwrap();
    add_keyless_vendor(&mut chat, home.path());
    codex_elpis_gateway::save_provider_key(home.path(), VENDOR, "fixture-secret").unwrap();
    chat.provider_picker_cache.insert(
        VENDOR.into(),
        (uuid::Uuid::new_v4(), vec![fixture_preset()]),
    );
    chat.open_model_command_popup();
    for c in "fixture-model".chars() {
        chat.handle_key_event(KeyCode::Char(c).into());
    }
    let popup = render_bottom_popup(&chat, 120);
    assert!(
        popup.contains("Fixture Model") && popup.contains("Fixture Vendor"),
        "{popup}"
    );
    chat.handle_key_event(KeyCode::Enter.into());
    assert!(provider_events(&mut rx).iter().any(|e| matches!(e,
        ElpisProviderEvent::Switch { provider_id, model }
        if provider_id == VENDOR && model == "fixture-model"
    )));
    chat.open_elpis_provider_models(VENDOR.into(), Ok(vec![fixture_preset()]));
    let popup = render_bottom_popup(&chat, 120);
    assert!(popup.contains("Change API key…"), "{popup}");
    assert!(!popup.contains("fixture-secret"));
}
