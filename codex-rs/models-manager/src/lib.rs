pub mod cache;
mod catalog;
pub mod collaboration_mode_presets;
pub(crate) mod config;
mod elpis_identity;
mod lookup;
pub mod manager;
pub mod model_info;
pub mod model_presets;
mod originator;
pub mod test_support;

pub use catalog::CatalogModel;
pub use catalog::ModelOrigin;
pub use codex_protocol::auth::AuthMode;
pub use config::ModelsManagerConfig;
pub use lookup::CatalogLookupPurpose;
pub use originator::ModelCatalogOriginator;

/// An opt-in local preference for older Astra sessions, including resumed turns.
/// Match only the native model identifiers. Provider-qualified models are distinct.
pub fn preferred_model(model: &str) -> &str {
    if matches!(model, "gpt-6.2-astra" | "gpt-6-astra")
        && std::env::var("ELPIS_ASTRA_63").as_deref() == Ok("1")
    {
        "gpt-6.3-astra"
    } else {
        model
    }
}

/// Load the bundled model catalog shipped with `codex-models-manager`.
pub fn bundled_models_response()
-> std::result::Result<codex_protocol::openai_models::ModelsResponse, serde_json::Error> {
    serde_json::from_str(include_str!("../models.json"))
}

/// Convert the client version string to a whole version string (e.g. "1.2.3-alpha.4" -> "1.2.3").
pub fn client_version_to_whole() -> String {
    format!(
        "{}.{}.{}",
        env!("CARGO_PKG_VERSION_MAJOR"),
        env!("CARGO_PKG_VERSION_MINOR"),
        env!("CARGO_PKG_VERSION_PATCH")
    )
}
