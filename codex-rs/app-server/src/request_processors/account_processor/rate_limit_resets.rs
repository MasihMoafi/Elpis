use super::*;

const RATE_LIMIT_RESET_REQUEST_TIMEOUT: Duration = Duration::from_secs(/*secs*/ 10);
const RATE_LIMIT_RESET_DETAILS_REQUEST_TIMEOUT: Duration = Duration::from_secs(/*secs*/ 5);
#[cfg(debug_assertions)]
const RATE_LIMIT_RESET_REQUEST_TIMEOUT_ENV_VAR: &str =
    "CODEX_TEST_RATE_LIMIT_RESET_REQUEST_TIMEOUT_MS";

impl AccountRequestProcessor {
    /// Account endpoints belong to the selected ChatGPT workspace's backend, just like model
    /// requests. Using only the configured bootstrap host misses workspaces routed elsewhere.
    pub(super) async fn account_backend_client(
        &self,
        auth: &CodexAuth,
        http_client_factory: codex_http_client::HttpClientFactory,
    ) -> Result<BackendClient, JSONRPCErrorError> {
        let config = self.load_latest_config().await;
        let mut base_url = config.chatgpt_base_url.clone();
        let mut routing_override = None;
        if auth.is_chatgpt_auth() {
            let routing = self
                .auth_manager
                .workspace_routing(
                    auth,
                    codex_login::WorkspaceRoutingRequest {
                        provider_base_url: config.chatgpt_base_url.clone(),
                        chatgpt_base_url: config.chatgpt_base_url.clone(),
                        previously_routed: false,
                        session: None,
                    },
                )
                .await
                .map_err(|err| {
                    internal_error(format!("workspace routing discovery failed: {err}"))
                })?;
            if let Some(routing) = routing {
                base_url = routed_chatgpt_base_url(&base_url, &routing.backend_origin)?;
                routing_override = Some(routing.account_routing_override);
            }
        }
        let client = BackendClient::from_auth(base_url, auth, http_client_factory);
        Ok(match routing_override.as_deref() {
            Some(routing) => client.with_account_routing_override(routing),
            None => client,
        })
    }

    pub(super) async fn detailed_rate_limit_reset_credits(
        client: &BackendClient,
    ) -> Option<RateLimitResetCreditsSummary> {
        let details = match tokio::time::timeout(
            RATE_LIMIT_RESET_DETAILS_REQUEST_TIMEOUT,
            client.list_rate_limit_reset_credits(),
        )
        .await
        {
            Ok(Ok(details)) => details,
            Ok(Err(err)) => {
                tracing::warn!(
                    "failed to fetch rate limit reset credit details; falling back to the usage response: {err}"
                );
                return None;
            }
            Err(_) => {
                tracing::warn!(
                    "rate limit reset credit detail request timed out; falling back to the usage response"
                );
                return None;
            }
        };

        match rate_limit_reset_credits_from_backend(details) {
            Ok(summary) => Some(summary),
            Err(err) => {
                tracing::warn!(
                    "failed to parse rate limit reset credit details; falling back to the usage response: {err}"
                );
                None
            }
        }
    }

    pub(crate) async fn consume_account_rate_limit_reset_credit(
        &self,
        params: ConsumeAccountRateLimitResetCreditParams,
    ) -> Result<Option<ClientResponsePayload>, JSONRPCErrorError> {
        if params.idempotency_key.is_empty() {
            return Err(invalid_request("idempotencyKey must not be empty"));
        }
        if params.credit_id.as_deref().is_some_and(str::is_empty) {
            return Err(invalid_request("creditId must not be empty"));
        }

        let client = self.rate_limit_reset_backend_client().await?;
        let request_timeout = RATE_LIMIT_RESET_REQUEST_TIMEOUT;
        #[cfg(debug_assertions)]
        let request_timeout = std::env::var(RATE_LIMIT_RESET_REQUEST_TIMEOUT_ENV_VAR)
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .map(Duration::from_millis)
            .unwrap_or(request_timeout);
        let response = tokio::time::timeout(request_timeout, async {
            match params.credit_id.as_deref() {
                Some(credit_id) => {
                    client
                        .consume_rate_limit_reset_credit_by_id(&params.idempotency_key, credit_id)
                        .await
                }
                None => {
                    client
                        .consume_rate_limit_reset_credit(&params.idempotency_key)
                        .await
                }
            }
        })
        .await
        .map_err(|_| internal_error("rate limit reset consume timed out"))?
        .map_err(|err| internal_error(format!("failed to consume rate limit reset: {err}")))?;
        let outcome = match response.code {
            BackendConsumeRateLimitResetCreditCode::Reset => {
                ConsumeAccountRateLimitResetCreditOutcome::Reset
            }
            BackendConsumeRateLimitResetCreditCode::NothingToReset => {
                ConsumeAccountRateLimitResetCreditOutcome::NothingToReset
            }
            BackendConsumeRateLimitResetCreditCode::NoCredit => {
                ConsumeAccountRateLimitResetCreditOutcome::NoCredit
            }
            BackendConsumeRateLimitResetCreditCode::AlreadyRedeemed => {
                ConsumeAccountRateLimitResetCreditOutcome::AlreadyRedeemed
            }
        };
        Ok(Some(
            ConsumeAccountRateLimitResetCreditResponse { outcome }.into(),
        ))
    }

    async fn rate_limit_reset_backend_client(&self) -> Result<BackendClient, JSONRPCErrorError> {
        let Some((auth, http_client_factory)) =
            self.auth_manager.auth_with_http_client_factory().await
        else {
            return Err(invalid_request(
                "codex account authentication required for rate limit reset credits",
            ));
        };
        if !auth.uses_codex_backend() {
            return Err(invalid_request(
                "chatgpt authentication required for rate limit reset credits",
            ));
        }

        self.account_backend_client(&auth, http_client_factory)
            .await
    }
}

fn routed_chatgpt_base_url(
    base_url: &str,
    backend_origin: &str,
) -> Result<String, JSONRPCErrorError> {
    let mut url = url::Url::parse(base_url)
        .map_err(|err| internal_error(format!("invalid ChatGPT backend URL: {err}")))?;
    let backend = url::Url::parse(backend_origin)
        .map_err(|err| internal_error(format!("invalid workspace backend origin: {err}")))?;
    url.set_scheme(backend.scheme())
        .map_err(|()| internal_error("invalid workspace backend scheme"))?;
    url.set_host(backend.host_str())
        .map_err(|()| internal_error("invalid workspace backend host"))?;
    url.set_port(backend.port())
        .map_err(|()| internal_error("invalid workspace backend port"))?;
    Ok(url.into())
}

fn rate_limit_reset_credits_from_backend(
    details: BackendRateLimitResetCreditsDetails,
) -> Result<RateLimitResetCreditsSummary, String> {
    let credits = details
        .credits
        .into_iter()
        .map(rate_limit_reset_credit_from_backend)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(RateLimitResetCreditsSummary {
        available_count: details.available_count,
        credits: Some(credits),
    })
}

fn rate_limit_reset_credit_from_backend(
    credit: BackendRateLimitResetCreditDetails,
) -> Result<RateLimitResetCredit, String> {
    let reset_type = match credit.reset_type.as_str() {
        "codex_rate_limits" => RateLimitResetType::CodexRateLimits,
        _ => RateLimitResetType::Unknown,
    };
    let status = match credit.status.as_str() {
        "available" => RateLimitResetCreditStatus::Available,
        "redeeming" => RateLimitResetCreditStatus::Redeeming,
        "redeemed" => RateLimitResetCreditStatus::Redeemed,
        _ => RateLimitResetCreditStatus::Unknown,
    };
    let granted_at = rate_limit_reset_credit_timestamp(&credit.granted_at)
        .map_err(|err| format!("invalid granted_at for credit `{}`: {err}", credit.id))?;
    let expires_at = credit
        .expires_at
        .as_deref()
        .map(rate_limit_reset_credit_timestamp)
        .transpose()
        .map_err(|err| format!("invalid expires_at for credit `{}`: {err}", credit.id))?;

    Ok(RateLimitResetCredit {
        id: credit.id,
        reset_type,
        status,
        granted_at,
        expires_at,
        title: credit.title,
        description: credit.description,
    })
}

fn rate_limit_reset_credit_timestamp(timestamp: &str) -> Result<i64, String> {
    DateTime::parse_from_rfc3339(timestamp)
        .map(|timestamp| timestamp.timestamp())
        .map_err(|err| format!("failed to parse timestamp `{timestamp}`: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_routing_changes_only_the_chatgpt_backend_origin() {
        assert_eq!(
            routed_chatgpt_base_url(
                "https://chatgpt.com/backend-api/codex/responses",
                "https://gov.chatgpt.com",
            )
            .unwrap(),
            "https://gov.chatgpt.com/backend-api/codex/responses"
        );
        assert_eq!(
            routed_chatgpt_base_url(
                "https://chatgpt.com/backend-api/",
                "https://workspace.example:8443",
            )
            .unwrap(),
            "https://workspace.example:8443/backend-api/"
        );
    }
}
