-- Upstream response cache. k = "<kind>:<lowercased key>", v = JSON, exp = ms epoch.
CREATE TABLE IF NOT EXISTS cache (
  k   TEXT PRIMARY KEY,
  v   TEXT NOT NULL,
  exp INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cache_exp ON cache (exp);
