-- Intentionally independent of chat retention. No prompts, titles or raw identifiers.
CREATE TABLE response_usage (
    receipt BLOB PRIMARY KEY NOT NULL,
    completed_at INTEGER NOT NULL,
    agent INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    cached_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX response_usage_by_time ON response_usage(completed_at);
