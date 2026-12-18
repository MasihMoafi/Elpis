-- Keep only a reference to the existing turn history, never tool payloads or error text.
ALTER TABLE thread_goals ADD COLUMN interrupted_turn_id TEXT;
