# Shipping Rules

Rules for anything that reaches a user's machine: the `elpis` binary, the installer,
and the `.deb`. Read them before a release, or before changing code that reads the
filesystem, the environment, or the network.

The governing question: **what does this do on a machine that is not Masih's?**

## 1. Nothing personal in the binary

- **No absolute paths from a developer's home layout** (`~/Desktop/p/...`,
  `/home/<name>/...`). Such a path scans a real directory on every user's system and
  silently admits what it finds into their context; `v0.1.0` shipped one
  (`elpis_context.rs`, fixed 2026-07-25).
- **Machine-specific locations are opt-in configuration**, never a default: an env var,
  `config.toml`, or a CLI flag. External skill libraries use `skills.extra_roots` in the
  user's Elpis configuration.
- Use the working directory or the [Elpis home](../codex-rs/config.md) for
  user state. Never assume a developer’s directory layout.
- The project's GitHub URL and authorship notes in comments are fine: they do not change
  what the program touches at runtime.

Before tagging, this must return only repo URLs:

```bash
grep -rn 'Desktop/\|/home/[a-z]' codex-rs --include='*.rs' | grep -v MasihMoafi
```

## 2. Verify on a machine that is not this one

A local `cargo build`, or a working local terminal, proves nothing about a fresh install.

- Install the published artifact in a clean container and run it.
- Check first launch with a fresh Elpis home, no Codex profile, no credentials and no network cache.
- Verify anything that downloads at runtime from an empty environment, where pinned
  versions and missing artifacts fail.

## 3. Release mechanics

- Update [the command-line package version](../codex-rs/cli/Cargo.toml) and
  [lockfile](../codex-rs/Cargo.lock) together. The
  [Linux workflow](../.github/workflows/embedded-elpis-linux.yml) checks the
  executable version and requires the tag to match `v<version>`.
- Run the authorized remote checks, build the release, install it in a clean
  environment and verify startup. Get Masih’s manual acceptance and permission
  before pushing a tag. Even a full [selector run](LOCAL_BUILD_RULES.md#checked-verification-selector)
  leaves those steps outstanding.
- The tag workflow creates a draft release with the terminal packages. The
  [desktop workflow](../.github/workflows/desktop-packages.yml) attaches the
  AppImage, update metadata, desktop Debian package and checksums. See
  [package compatibility](LOCAL_BUILD_RULES.md#desktop-packages-appimage-and-desktop-deb).
- Keep the previous release available while the files arrive. Check
  `gh release view <tag>` for both desktop packages, the update metadata,
  the terminal files and their checksums. Run
  `gh workflow run release-smoke.yml --ref <tag> -f tag=<tag>` on the draft.
  Once the download and startup checks pass, publish the complete draft
  with `gh release edit <tag> --draft=false --latest` and repeat the same
  checks to exercise the public installers.
- Check the published version and assets while signed out. A tag
  can exist after a failed run, and the two workflows can finish separately.
  Inspect the published files before retrying.

## 4. Dependency weight is a shipping decision

- Do not make users download a machine-learning runtime for a feature they may not use.
  Prefer an API call or an already-installed local service; keep local models opt-in.
- Import heavy dependencies lazily, inside the branch that needs them, never at module
  top level. A top-level `import torch` costs every user gigabytes even when their
  provider never touches it.
- Do not pin an exact version of a large dependency without a stated reason. An exact
  pin with no wheel for a newer Python breaks installs on newer distros.
- Optional features degrade to a clear message, never a crash or a stall.

## 5. Claims must match reality

For anything user-facing:

- The README's stated version must be the version `releases/latest` serves.
- Do not describe a feature as available if the shipped install path cannot reach it.
- Retrieval and speech dependency boundaries: [technical guide](GUIDE.md#confirmed-requirements).

## 6. Provider network environment

Settings → Configuration → Network sets the Codex connection for the desktop and terminal.
Automatic starts direct and allows eligible startup requests to retry using the system proxy.
Use system proxy applies the operating system’s proxy selection to account checks and chat
traffic. On Linux, Elpis reads GNOME manual proxy settings and bypass rules. Direct turns off
both system routing and startup proxy retries. Restart the shared Elpis runtime after a change.

The bridge clears inherited proxy variables and Node's environment-proxy switch for Codex children. The provider bridge retains its
inherited settings for Mother. Case, 12 Nov: ordinary chats and private helper engines
inherited the paid VPN. Check all launch paths with
the [native proxy tests](../tools/elpis-claude/test/native-proxy.test.mts) on a remote worker.

On a network with a broken IPv6 route, launch with `ELPIS_IPV4_ONLY=1` to keep
native HTTP and WebSocket connections on direct IPv4. It does not enable a proxy.
