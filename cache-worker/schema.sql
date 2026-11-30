-- D1 Free schema for strict 0 EUR circuit-breaker accounting
-- Apply with: npx wrangler d1 execute amdatawrap-cache-stats --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS global_stats (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    total_bytes INTEGER NOT NULL DEFAULT 0,
    total_objects INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO global_stats (id, total_bytes, total_objects) VALUES (1, 0, 0);

CREATE TABLE IF NOT EXISTS monthly_writes (
    year_month TEXT PRIMARY KEY,
    write_count INTEGER NOT NULL DEFAULT 0
);
