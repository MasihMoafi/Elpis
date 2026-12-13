# Building and checking Elpis

The [workstation limits](../AGENTS.md#working-in-this-repository) also cover
benchmarks, model inference and other sustained work. If remote capacity
is unavailable, report which checks are blocked.

The [pre-push hook](../.githooks/pre-push)
can run changed tests. Set `ELPIS_SKIP_CHANGED_TESTS=1` for workstation
pushes and run the relevant checks remotely.

## Desktop renderer

The [desktop workflow](../.github/workflows/elpis-desktop.yml) builds and tests
the renderer. For a work branch, push to `build/**` or dispatch the workflow
for that branch. Wait for the run on the intended commit to succeed.

From `apps/elpis-desktop/`, run `node scripts/actions-build.mts` in a dedicated
checkout to fetch the renderer and bridge resources for `HEAD`. This replaces
`out/`. See [desktop verification](../apps/elpis-desktop/TESTING.md)
for test selection, artifact checks and installation.

## Desktop packages (AppImage and desktop .deb)

The [package workflow](../.github/workflows/desktop-packages.yml) builds on
Ubuntu 22.04 and checks startup and engine connection on 22.04 and 24.04.
The [compatibility check](../scripts/check-glibc.sh) enforces the glibc 2.35
ceiling. Run `gh workflow run desktop-packages.yml --ref <branch>` for a
branch check. Release tags follow the [shipping rules](SHIPPING_RULES.md#3-release-mechanics).

## Installing the engine

[The engine installer](../scripts/install-engine.sh) takes the built binaries
and this checkout’s provider bridge. It writes `source.json` and `rollback.sh`
in the version directory.

For a scripts-only change, `--binaries-from <installed version> --reason <text>`
reuses the selected version’s binaries and prompts. The manifest records
the binary and script revisions separately. The source version stays intact.
The installer rejects missing or mismatched binaries, reuse of the destination
as the source, and combining this option with `--with-frontend`. See the
[installer checks](../tests/install/install-engine.test.mts).

## Never format the whole repo

Format only the files you edited. Use `rustfmt` on those paths. Formatting
a whole crate can rewrite another contributor’s work.

## Checked verification selector

Run the [selector](../scripts/verify-elpis) from the repository root on a remote
Linux worker. Pick the smallest applicable scope. These examples select checks
for a changed file, the terminal interface or the full regular set.

```bash
scripts/verify-elpis --changed codex-rs/tui/src/app.rs
scripts/verify-elpis --surface tui
scripts/verify-elpis --surface full
```

The [manifest](../tools/verify-elpis/surfaces.toml) maps paths to commands.
The selector limits each Cargo invocation to two build jobs and two test
threads at reduced priority. It sets `CODEX_SKIP_BWRAP_BUILD=1` and shares
`codex-rs/target` across linked worktrees by default. To use another cache,
set `ELPIS_CARGO_TARGET_DIR` to an absolute, writable directory. The selector
can create the directory and never clears it.

The workspace formatting check uses `cargo fmt --all --check` and leaves
source files untouched. See [release checks](SHIPPING_RULES.md#3-release-mechanics)
for what remains before shipping.
