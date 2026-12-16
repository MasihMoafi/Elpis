//! Elpis desktop focus applies to new local launches, including approval retries.
//! This limits inherited desktop access. It is not a process isolation boundary.

use crate::sandboxing::ExecServerEnvConfig;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Focus {
    pid: u32,
    thread_id: Option<String>,
}

pub(super) async fn apply_focus(
    home: &Path,
    thread_id: &str,
    env: &mut HashMap<String, String>,
    overrides: &mut HashMap<String, String>,
    mut server: Option<&mut ExecServerEnvConfig>,
) {
    let Ok(bytes) = tokio::fs::read(home.join("zen-focus.json")).await else {
        return;
    };
    let Ok(focus) = serde_json::from_slice::<Focus>(&bytes) else {
        return;
    };
    if focus.thread_id.as_deref() == Some(thread_id)
        || !tokio::fs::try_exists(format!("/proc/{}", focus.pid))
            .await
            .unwrap_or(false)
    {
        return;
    }

    // Removing keys would let the executor inherit them again. Wayland and
    // D-Bus also discover default sockets when no address is provided.
    for (key, value) in [
        ("DISPLAY", ""),
        ("WAYLAND_DISPLAY", "/dev/null"),
        ("WAYLAND_SOCKET", "-1"),
        ("DBUS_SESSION_BUS_ADDRESS", "unix:path=/dev/null"),
    ] {
        env.insert(key.into(), value.into());
        // Restore these values after a login shell replays its saved environment.
        overrides.insert(key.into(), value.into());
        if let Some(server) = server.as_deref_mut() {
            // The executor keys cached shell snapshots by policy. Keep background
            // captures separate so they cannot disable the next foreground launch.
            server.policy.r#set.insert(key.into(), value.into());
            server.local_policy_env.remove(key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::Shell;
    use crate::shell::ShellType;
    use crate::tools::runtimes::RuntimePathPrepends;
    use crate::tools::runtimes::maybe_wrap_shell_lc_with_snapshot;
    use core_test_support::PathBufExt;
    use pretty_assertions::assert_eq;
    use std::process::Command;

    fn focus(home: &Path, pid: u32, owner: Option<&str>) {
        std::fs::write(
            home.join("zen-focus.json"),
            serde_json::json!({"pid": pid, "threadId": owner}).to_string(),
        )
        .unwrap();
    }

    #[tokio::test]
    async fn execution_guards_zen_keeps_owner_and_ignores_stale_or_removed_focus() {
        let home = tempfile::tempdir().unwrap();
        let original = HashMap::from([("DISPLAY".to_string(), ":1".to_string())]);
        let mut env = original.clone();
        let mut overrides = HashMap::new();
        for owner in [Some(std::process::id()), Some(u32::MAX), None] {
            match owner {
                Some(pid) => focus(home.path(), pid, Some("active")),
                None => std::fs::remove_file(home.path().join("zen-focus.json")).unwrap(),
            }
            let thread = if owner == Some(std::process::id()) {
                "active"
            } else {
                "other"
            };
            apply_focus(home.path(), thread, &mut env, &mut overrides, None).await;
            assert_eq!(env, original);
            assert!(overrides.is_empty());
        }
    }

    #[tokio::test]
    async fn execution_guards_zen_background_survives_login_snapshot_and_allows_offscreen() {
        let home = tempfile::tempdir().unwrap();
        focus(home.path(), std::process::id(), Some("active"));
        let snapshot = home.path().join("snapshot.sh");
        std::fs::write(
            &snapshot,
            "export DISPLAY=:1 WAYLAND_DISPLAY=wayland-0 WAYLAND_SOCKET=3 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/bus",
        )
        .unwrap();
        let shell = Shell {
            shell_type: ShellType::Bash,
            shell_path: "/bin/bash".into(),
        };
        let mut env = HashMap::from([("QT_QPA_PLATFORM".into(), "offscreen".into())]);
        let mut overrides = HashMap::new();
        apply_focus(home.path(), "other", &mut env, &mut overrides, None).await;
        let command = maybe_wrap_shell_lc_with_snapshot(
            &[
                "/bin/bash".into(),
                "-lc".into(),
                r#"printf '%s|' "$DISPLAY" "$WAYLAND_DISPLAY" "$WAYLAND_SOCKET" "$DBUS_SESSION_BUS_ADDRESS" "$QT_QPA_PLATFORM"; DISPLAY=:99 sh -c 'printf %s "$DISPLAY"'"#.into(),
            ],
            &shell,
            Some(&snapshot.abs()),
            &overrides,
            &env,
            &RuntimePathPrepends::default(),
        );
        let output = Command::new(&command[0])
            .args(&command[1..])
            .envs(env)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            String::from_utf8_lossy(&output.stdout),
            "|/dev/null|-1|unix:path=/dev/null|offscreen|:99"
        );
    }

    #[tokio::test]
    async fn execution_guards_zen_without_owner_overrides_executor_snapshot_policy() {
        let home = tempfile::tempdir().unwrap();
        focus(home.path(), std::process::id(), None);
        let mut env = HashMap::from([("DISPLAY".to_string(), ":1".to_string())]);
        let mut server = ExecServerEnvConfig {
            policy: codex_exec_server::ExecEnvPolicy {
                inherit: codex_protocol::config_types::ShellEnvironmentPolicyInherit::Core,
                ignore_default_excludes: false,
                exclude: Vec::new(),
                r#set: env.clone(),
                include_only: Vec::new(),
            },
            local_policy_env: env.clone(),
        };
        apply_focus(
            home.path(),
            "other",
            &mut env,
            &mut HashMap::new(),
            Some(&mut server),
        )
        .await;
        assert_eq!(env["DISPLAY"], "");
        assert_eq!(server.policy.r#set, env);
        assert!(server.local_policy_env.is_empty());
    }
}
