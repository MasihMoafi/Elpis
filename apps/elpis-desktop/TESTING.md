# Desktop verification

## Definition of done

Masih, 24 Oct: "make sure all the issues are fixed not just addressed and also end-2-end tested, unit-tested, all sort of tests … especially all features". The rules come from *AI-Native Software Engineering* ch. 8 and *Clean Code* ch. 9. An item is done only when all hold:

1. **The end-to-end test bites.** A test drives the real packaged app and the real engine as he would (clicks, keys, restarts) and checks what he sees. It fails on the build before the fix and passes after; both runs are recorded. A test written with the fix and never seen failing proves nothing ("tests are theater" when one agent writes code and tests).
2. **Unit tests for the logic, property tests for its rules.** Every changed function has unit tests that assert behaviour, not lines walked or source text. Logic with a rule that must hold for any input (paging and ordering, list and tree building, journal and resume, archive then unarchive) gets property-based tests over many inputs and the edges: empty, one, boundary, Unicode.
3. **F.I.R.S.T.** Tests are fast, independent (one failure never cascades), repeatable (wait for states, never for luck; a busy machine must not fail them), self-validating (pass or fail, no log reading) and written first.
4. **The whole gate is green.** `npx tsc --noEmit -p .`, `npm test` (fast, bridge, desktop and every UI file) and every opt-in runtime test the change touches, run on the integrated commit before any install.

For [interaction feedback](SPEC.md#interaction-feedback), identify the installed revision and check a delayed action, a failed save and two choices completed out of order. Record the visible state before and after reopening. Distinguish sample responses from live service results.

## The gate

`test-inventory.json` owns every app test exactly once: **fast** (helpers and component contracts), **bridge**, **desktop** (main/preload contracts), **ui** (browser journeys) or **opt-in** (native/engine). The gate scans app sources, including legacy files importing `node:test`; unassigned, duplicate and missing files fail before any test runs. Add new tests to the inventory.

**`npm test`** runs the complete ordinary gate serially: build bridge resources → fast → bridge → desktop → renderer → every UI file, with a 180 s limit per file. Resources are prepared before any selected tier. The UI files need `out/` to be the build of exactly HEAD: on his laptop that is GitHub's, put there by `node scripts/actions-build.mts`, and the gate refuses the UI tier without it; it never builds there ([build rules](../../docs/LOCAL_BUILD_RULES.md)). Only on GitHub does the gate build the renderer itself. Set `ELPIS_PLAYWRIGHT_PACKAGE` when Playwright is outside local dependencies and `ELPIS_CHROMIUM` for a system browser. Tier runs use a throwaway `ELPIS_HOME`. Dependencies must already exist; the gate never installs anything. `npm run test:inventory` checks ownership; `npm run test:fast`, `test:bridge`, `test:desktop` and `test:ui` select a tier from the same inventory.

Each run prints `/tmp/elpis-test-gate-*/summary.json` and keeps per-file TAP and build logs there. `wallMs` includes shared-lock waits and build time; `testMs` sums Node test durations without them. A focused browser test: `flock /tmp/elpis-desktop-ui.lock node --test --test-timeout=180000 --test-reporter=tap tests/<file>`, output redirected to a TAP file.

Focused checks: `npm run test:drafts` (drafts); `tests/project-journey.runtime.mts` checks the actual desktop and installed runtime with isolated inference on a remote worker.

Opt-ins stay explicit; never run the whole tier blindly. `ELPIS_TEST_ENGINE=/absolute/elpis-next node --test tests/composer-engine.test.mts` uses an isolated engine without inference. Native window tests (`code-opens-electron`, `session-windows-electron`) need a private display: `ELPIS_PRIVATE_DISPLAY=1 xvfb-run -a flock /tmp/elpis-desktop-ui.lock node --test tests/<file>.test.cjs`. Other runtime scripts document their arguments and profile isolation in their headers; some make subscription turns. Keep `ELPIS_HOME` isolated and read the script before running it.

## Artifact gate and install

GitHub's desktop workflow tests the exact exported renderer before uploading it. The artifact gate keeps the UI tests and helpers from its committed baseline, plus the saved-workspace round-trip test, and also runs candidate additions and changed tests. The baseline reconstructs the deployed workspace reader, including both project-chat and Session Manager keys; it does not declare every existing feature accepted. Removing or weakening a candidate test cannot remove the retained regression. Each file must run named cases with no failures, skips, cancellations or todos. A timeout blocks the artifact.

The receipt binds the source commit, baseline, test plan, results and renderer bytes. The workflow uploads it with the renderer and the generated `bridge/resources` as the `renderer` artifact, kept 5 days. `node scripts/install-desktop.mts NAME` installs HEAD from that artifact, with no local build: it takes the newest successful "Elpis desktop" run of exactly HEAD and refuses when there is none, when it is still running or failed, or when the artifact's `.commit` is another commit. It verifies the receipt again on both the downloaded and the packaged renderer, checks packaged production sources and generated app identity against the original commit, and rechecks the clean source before changing the selector. `--local-out` installs a build of HEAD already fetched into `out/` instead. Use this installer and verifier for every candidate; an older branch's installer lacks these checks. Follow the [desktop build rules](../../docs/LOCAL_BUILD_RULES.md). Keep the deployed source repairs when assembling a candidate, and let Masih verify one visible change before advancing the retained baseline.

## Request diagnostics

Bridge failure responses carry `code`, `requestId` (also `X-Request-Id`) and, when present, a numeric `runtimeCode`. Error notices show the code and ID through `lib/api.ts`. HTTP 5xx diagnostics go to `<ELPIS_HOME>/logs/desktop-requests.jsonl` (0600): timestamp, ID, fixed method/area/cause categories, status and codes only. No bodies, headers, query strings, paths, error messages or stacks enter the log. Writes serialize per bridge; the file resets at 1 MiB (at most about 1 MiB plus one record). If file logging fails, the same sanitized record goes to stderr. This limits forensic detail and retention on purpose; unknown-delivery messages keep their wording and no request is retried automatically.
