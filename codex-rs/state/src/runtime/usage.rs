use super::StateRuntime;
use codex_protocol::protocol::TokenUsage;

impl StateRuntime {
    /// Receipts deduplicate completion retries without retaining conversation identifiers.
    pub async fn record_response_usage(
        &self,
        receipt: &[u8],
        agent: bool,
        usage: &TokenUsage,
    ) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO response_usage
             (receipt, completed_at, agent, input_tokens, cached_tokens, output_tokens)
             VALUES (?, unixepoch(), ?, ?, ?, ?) ON CONFLICT(receipt) DO NOTHING",
        )
        .bind(receipt)
        .bind(agent)
        .bind(usage.input_tokens)
        .bind(usage.cached_input_tokens)
        .bind(usage.output_tokens)
        .execute(self.pool.as_ref())
        .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::test_support::unique_temp_dir;
    use codex_utils_absolute_path::test_support::PathExt;
    use pretty_assertions::assert_eq;

    #[tokio::test]
    async fn response_usage_survives_without_thread_and_counts_retries_once() -> anyhow::Result<()>
    {
        let runtime = StateRuntime::init(
            crate::SqliteConfig::new_for_testing(unique_temp_dir().as_path().abs()),
            "test-provider".to_string(),
        )
        .await?;
        let usage = TokenUsage {
            input_tokens: 100,
            cached_input_tokens: 70,
            output_tokens: 12,
            reasoning_output_tokens: 5,
            total_tokens: 112,
            ..Default::default()
        };
        for (key, agent) in [(1_u8, false), (1, false), (2, true)] {
            runtime.record_response_usage(&[key], agent, &usage).await?;
        }
        let totals: (i64, i64, i64, i64) = sqlx::query_as(
            "SELECT SUM(input_tokens), SUM(cached_tokens), SUM(output_tokens), SUM(agent)
             FROM response_usage",
        )
        .fetch_one(runtime.pool.as_ref())
        .await?;
        assert_eq!(totals, (200, 140, 24, 1));
        Ok(())
    }
}
