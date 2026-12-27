import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { acpErrorInfo } from "../acp-errors.mts";
import { createProviderCatalog } from "../bridge-provider-catalog.mts";
import { ClaudeAccounts } from "../claude-accounts.mts";

for (const [message, expected] of [
  ["Individual quota reached. Please upgrade your subscription. Resets in 17h3m6s.", "usageLimitExceeded"],
  ["You have hit your weekly limit.", "usageLimitExceeded"],
  ["usage limit", "usageLimitExceeded"],
  ["rate limit", "rateLimitExceeded"],
  ["Request failed (HTTP 429)", "rateLimitExceeded"],
]) test(`classifies subscription limit: ${message}`, () => {
  assert.equal(acpErrorInfo({ message }), expected);
});

test("uses structured ACP error kinds before message wording", () => {
  assert.equal(acpErrorInfo({ message: "Provider refused the turn", data: { errorKind: "usage_limit_reached" } }), "usageLimitExceeded");
  assert.equal(acpErrorInfo({ message: "Provider refused the turn", errorKind: "rate_limit_error" }), "rateLimitExceeded");
});

for (const message of [
  "The connection ended.",
  "Weekly report failed because the file is missing.",
  "Please review the weekly limit documentation.",
  "Please review the rate limit documentation.",
]) test(`does not classify an unrelated failure: ${message}`, () => {
  assert.equal(acpErrorInfo({ message }), null);
});

test("connection errors recover cleanly without exposing raw ACP wording while permanent errors stay clear", () => {
  const dir = path.join(os.tmpdir(), "elpis-acp-errors-test");
  const catalog = createProviderCatalog({
    HOME: dir,
    STATE_DIR: dir,
    CLAUDE: "claude",
    ADAPTER: "adapter",
    claudeAccounts: new ClaudeAccounts({ home: dir, dir }),
    log: () => {},
  });
  for (const raw of [
    "ACP adapter exited (code 1, signal null)",
    "acp closed",
    "Connection error.",
    "socket hang up",
    "API Error: ECONNRESET",
    "Request timed out",
  ]) {
    assert.equal(catalog.connectionDropped({ message: raw }), true, raw);
    const shown = catalog.acpErrorMessage({ message: raw });
    assert.match(shown ?? "", /^Connection lost\. Retrying/);
    assert.doesNotMatch(shown ?? "", /\bACP\b/);
  }
  for (const raw of [
    "You have hit your weekly limit.",
    "Request failed (HTTP 429)",
    "HTTP 401 unauthorized",
    "Claude (ACP) error: Invalid request payload",
  ]) {
    assert.equal(catalog.connectionDropped({ message: raw }), false, raw);
    const shown = catalog.acpErrorMessage({ message: raw });
    assert.doesNotMatch(shown ?? "", /\(ACP\) error:/);
  }
});
