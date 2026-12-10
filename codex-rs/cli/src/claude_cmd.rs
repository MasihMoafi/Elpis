//! Elpis: `elpis claude` starts Claude Code behind the Smart Prune proxy.
//!
//! Claude Code keeps its own login. The proxy forwards that login unchanged and runs
//! Smart Prune with the optimizer that `/pruner-model` selects.

use std::sync::Arc;

use anyhow::Context;
use codex_core::StandaloneOptimizer;
use codex_core::config::Config;
use codex_elpis_claude_proxy::ANTHROPIC_ORIGIN;
use codex_elpis_claude_proxy::ProxyOptions;

#[derive(Debug, clap::Parser)]
pub struct ClaudeCommand {
    /// Forward each request unchanged. Use it to compare costs with pruning off.
    #[arg(long)]
    pub no_prune: bool,

    /// Do not open the session page in the browser. Elpis still prints its link.
    #[arg(long)]
    pub no_browser: bool,

    /// Run only the proxy: print its address on stdout and serve until stdin closes. The Claude
    /// bridge points the Claude chats in Elpis that have Smart Prune on at it.
    #[arg(long, hide = true)]
    pub serve: bool,

    /// Arguments for `claude`.
    #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
    pub args: Vec<String>,
}

impl ClaudeCommand {
    pub async fn run(self, overrides: Vec<(String, toml::Value)>) -> anyhow::Result<()> {
        let config = Arc::new(
            Config::load_with_cli_overrides(overrides)
                .await
                .context("failed to load configuration")?,
        );
        let auth_manager = crate::plugin_cmd::load_cli_auth_manager(&config).await?;
        let optimizer = Arc::new(StandaloneOptimizer::new(Arc::clone(&config), auth_manager));
        let proxy = codex_elpis_claude_proxy::start(
            ProxyOptions {
                upstream: ANTHROPIC_ORIGIN.to_string(),
                log_dir: config
                    .codex_home
                    .join("logs")
                    .join("claude-proxy")
                    .to_path_buf(),
                prune: !self.no_prune,
            },
            optimizer,
        )
        .await
        .context("failed to start the Smart Prune proxy")?;
        if self.serve {
            println!("{}", proxy.origin());
            // Serve until the bridge that started this closes stdin (or exits).
            use tokio::io::AsyncBufReadExt;
            let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
            while let Some(line) = lines.next_line().await? {
                let Ok(msg) = serde_json::from_str::<serde_json::Value>(&line) else {
                    continue;
                };
                if let Some(scope) = msg["close"].as_str() {
                    proxy.close_chat(scope);
                } else if let Some(thread) = msg["open"].as_str().and_then(|id| id.parse().ok()) {
                    let result = proxy.open_chat(thread, move |notice| {
                        println!("{}", serde_json::json!({"thread": thread, "saved": notice}));
                    });
                    match result {
                        Ok((url, scope)) => println!(
                            "{}",
                            serde_json::json!({"id": msg["id"], "url": url, "scope": scope})
                        ),
                        Err(_) => println!(
                            "{}",
                            serde_json::json!({"id": msg["id"], "error": "scope unavailable"})
                        ),
                    }
                }
            }
            return Ok(());
        }
        let page = proxy.page_url();
        eprintln!("Elpis · Smart Prune for this Claude Code session: {page}");
        if !self.no_browser
            && let Err(error) = webbrowser::open(&page)
        {
            eprintln!("Elpis · could not open the browser: {error}");
        }
        // Claude Code handles Ctrl-C itself. Elpis must stay alive, or the proxy stops.
        tokio::spawn(async { while tokio::signal::ctrl_c().await.is_ok() {} });
        // `prepare_elpis_environment` already put the loopback hosts in NO_PROXY.
        let status = tokio::process::Command::new("claude")
            .args(&self.args)
            .env("ANTHROPIC_BASE_URL", proxy.origin())
            .status()
            .await
            .context("failed to start `claude`. Is Claude Code installed?")?;
        std::process::exit(status.code().unwrap_or(1));
    }
}
