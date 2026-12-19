//! Fetch picker models without blocking the event loop and keep new-thread defaults in sync.
//!
//! Elpis: every model picker lists the engine's catalog live (`model/list` with `refresh`), so a
//! model added while Elpis runs appears the next time a picker opens, and a failed fetch is
//! reported instead of an old list.

use super::AppServerSession;
use super::ThreadParamsMode;
use super::model_preset_from_api_model;
use crate::app_event::AppEvent;
use crate::app_event_sender::AppEventSender;
use crate::chatwidget::ElpisProviderEvent;
use crate::elpis_app_event::ElpisAppEvent;
use crate::model_catalog::ModelCatalog;
use codex_app_server_client::AppServerRequestHandle;
use codex_app_server_client::TypedRequestError;
use codex_app_server_protocol::ClientRequest;
use codex_app_server_protocol::ModelListParams;
use codex_app_server_protocol::ModelListResponse;
use codex_app_server_protocol::RequestId;
use codex_protocol::openai_models::ModelPreset;
use uuid::Uuid;

/// The live catalog of `model_provider` (default: the provider the app server started with).
pub(crate) async fn list_live_models(
    request_handle: AppServerRequestHandle,
    model_provider: Option<String>,
) -> Result<Vec<ModelPreset>, String> {
    // One picker refresh can ask several providers concurrently. Each wire call needs its own ID.
    let request_id = Uuid::new_v4();
    list(
        request_handle,
        RequestId::String(format!("model-list-{request_id}")),
        model_provider,
        /*refresh*/ true,
    )
    .await
    .map_err(|err| err.to_string())
}

/// Bound the interactive wait independently of the provider's transport retries.
pub(crate) async fn picker_deadline<T>(
    request: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::time::timeout(std::time::Duration::from_secs(8), request)
        .await
        .map_err(|_| "provider did not respond in 8 seconds".to_string())?
}

#[derive(Default)]
pub(super) struct StartupModels {
    pub(super) provider: Option<String>,
    pub(super) models: Vec<ModelPreset>,
}

pub(super) async fn startup_list(
    mode: ThreadParamsMode,
    handle: AppServerRequestHandle,
    request_id: RequestId,
    server_version: Option<&str>,
    launch_provider: Option<String>,
) -> Result<StartupModels, TypedRequestError> {
    if mode == ThreadParamsMode::Cloud {
        // Cloud supplies the model on activation. Discover choices after activation.
        return Ok(StartupModels::default());
    }
    // Bind the list to the ID from this bootstrap, even if the default changes mid-request.
    let explicit = launch_provider.is_some();
    if let Some(provider) = startup_catalog_provider(&handle, server_version, launch_provider).await
    {
        match list(
            handle.clone(),
            request_id.clone(),
            Some(provider.clone()),
            /*refresh*/ false,
        )
        .await
        {
            Ok(models) => {
                return Ok(StartupModels {
                    provider: Some(provider),
                    models,
                });
            }
            Err(TypedRequestError::Server { source, .. }) if source.code == -32602 => {}
            Err(err) => return Err(err),
        }
    }
    // An unscoped catalog may belong to a different provider. OSS launches
    // already carry a model, so they can start without catalog metadata.
    if explicit {
        return Ok(StartupModels::default());
    }
    let models = list(
        handle,
        request_id,
        /*model_provider*/ None,
        /*refresh*/ false,
    )
    .await?;
    Ok(StartupModels {
        provider: None,
        models,
    })
}

async fn startup_catalog_provider(
    handle: &AppServerRequestHandle,
    server_version: Option<&str>,
    launch_provider: Option<String>,
) -> Option<String> {
    // Older remote servers (including local daemons) silently ignore modelProvider.
    // Even 0.168 supports modelProvider/list without supporting the selector.
    let version = semver::Version::parse(server_version?).ok()?;
    if version < semver::Version::new(0, 169, 0) {
        return None;
    }
    if launch_provider.is_some() {
        return launch_provider;
    }
    let page = tokio::time::timeout(
        std::time::Duration::from_secs(/*secs*/ 2),
        crate::app::provider::rpc::list_providers(handle),
    )
    .await
    .ok()?
    .ok()?;
    Some(page.default_provider_id)
}

impl AppServerSession {
    pub(crate) fn persistent_available_for_new_chat(
        &self,
        config: &super::Config,
        provider: &str,
        model: Option<&str>,
        catalog: Option<&crate::model_catalog::ModelCatalog>,
    ) -> bool {
        if self.thread_params_mode == ThreadParamsMode::Cloud
            || self.catalog_override.as_deref() != config.model_catalog.as_ref()
        {
            return false;
        }
        // The session only tracks the bootstrap provider. The picker also caches
        // models for other providers visited on this backend.
        let (models, default_model) = if self.catalog_provider.as_deref() == Some(provider) {
            (
                self.available_models.as_slice(),
                self.default_model.as_deref(),
            )
        } else if let Some(catalog) = catalog
            && catalog.backend == Some(self.backend_id())
        {
            let models = catalog.models_for(&Some(provider.to_owned()));
            let default = models.iter().find(|m| m.is_default).or(models.first());
            (models, default.map(|m| m.model.as_str()))
        } else {
            return false;
        };
        crate::model_catalog::migrate_goals_for_new_chat(models, model.or(default_model))
    }

    pub(crate) fn set_available_models(&mut self, models: Vec<ModelPreset>) {
        self.default_model = models
            .iter()
            .find(|model| model.is_default)
            .or(models.first())
            .map(|model| model.model.clone());
        self.available_models = models;
    }

    pub(crate) fn fetch_models(
        &mut self,
        request_id: Uuid,
        catalog: &ModelCatalog,
        timeout: Option<std::time::Duration>,
        app_event_tx: AppEventSender,
    ) {
        let provider = catalog.provider();
        // Account updates invalidate the session's new-chat defaults. During a routing
        // refresh only the selected provider's cache survives, and it may not be ours.
        if self.available_models.is_empty()
            && provider.is_some()
            && provider == self.catalog_provider.as_deref()
            && catalog.backend == Some(self.backend_id())
            && !catalog.models().is_empty()
            && !catalog.provider_may_have_changed()
        {
            self.set_available_models(catalog.models().to_vec());
        }
        if self.has_daemon_provider_override() && provider.is_none() {
            app_event_tx.send(AppEvent::ModelsLoaded {
                request_id,
                result: Ok(Vec::new()),
            });
            return;
        }
        let cloud = self.thread_params_mode == ThreadParamsMode::Cloud;
        let models = list(
            self.request_handle(),
            RequestId::String(format!("model-list-{request_id}")),
            provider.filter(|_| !cloud).map(str::to_owned),
            /*refresh*/ true,
        );
        tokio::spawn(async move {
            let result = async {
                match models.await {
                    // Older Cloud servers do not expose model discovery.
                    Err(TypedRequestError::Server { source, .. })
                        if cloud && source.code == -32601 =>
                    {
                        Ok(Vec::new())
                    }
                    result => result.map_err(|err| err.to_string()),
                }
            };
            let result = match timeout {
                Some(timeout) => tokio::time::timeout(timeout, result)
                    .await
                    .unwrap_or_else(|_| Err("Model discovery timed out".into())),
                None => picker_deadline(result).await,
            };
            app_event_tx.send(AppEvent::ModelsLoaded { request_id, result });
        });
    }

    /// Lists `provider_id`'s models for the provider-aware picker. `model_provider` is `None` when
    /// the app server's own provider lists them (it is `provider_id`, or a bridged subscription).
    pub(crate) fn fetch_provider_models(
        &self,
        provider_id: String,
        model_provider: Option<String>,
        request_id: Uuid,
        app_event_tx: AppEventSender,
    ) {
        let request_handle = self.request_handle();
        tokio::spawn(async move {
            let result = picker_deadline(list_live_models(request_handle, model_provider)).await;
            app_event_tx.send(AppEvent::Elpis(ElpisAppEvent::Provider(
                ElpisProviderEvent::ModelsLoaded {
                    provider_id,
                    request_id,
                    result,
                },
            )));
        });
    }
}

async fn list(
    request_handle: AppServerRequestHandle,
    request_id: RequestId,
    model_provider: Option<String>,
    refresh: bool,
) -> Result<Vec<ModelPreset>, TypedRequestError> {
    let response: ModelListResponse = request_handle
        .request_typed(ClientRequest::ModelList {
            request_id,
            params: ModelListParams {
                cursor: None,
                limit: None,
                include_hidden: Some(true),
                model_provider,
                refresh: refresh.then_some(true),
            },
        })
        .await?;
    Ok(response
        .data
        .into_iter()
        .map(model_preset_from_api_model)
        .collect())
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
