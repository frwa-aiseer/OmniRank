#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
pbin="${PG_BIN:-/opt/homebrew/opt/postgresql@16/bin}"
tmp="$(mktemp -d)"
cleanup(){ "$pbin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$tmp"; }
trap cleanup EXIT
"$pbin/initdb" -D "$tmp/data" -A trust >/dev/null
# Unix socket only in dedicated ephemeral directory: never connect to any existing database.
"$pbin/pg_ctl" -D "$tmp/data" -o "-h '' -k $tmp -p 58471" -l "$tmp/postgres.log" -w start >/dev/null
psql=("$pbin/psql" -X -h "$tmp" -p 58471 -d postgres -v ON_ERROR_STOP=1)
"${psql[@]}" -q -f scripts/tests/social-draft-review-fixture.sql
# Exact base table definitions and initial social grants/RLS from existing migrations.
python3 - <<'PY' > "$tmp/base.sql"
from pathlib import Path
for file, start, end in [
('20261113000016_wordpress_publishing_schema.sql','CREATE TABLE IF NOT EXISTS public.integrations (','CREATE INDEX IF NOT EXISTS idx_integrations_brand'),
('20261128000019_unified_workflow_v3.sql','CREATE TABLE IF NOT EXISTS public.social_content_outputs (','-- ============================================================================\n-- 7. GROWTH BRAIN')
]:
    s=Path('supabase/migrations',file).read_text(); a=s.index(start); b=s.index(end,a); print(s[a:b])
PY
"${psql[@]}" -q -f "$tmp/base.sql"
"${psql[@]}" -q -f supabase/migrations/20261227000027_social_draft_review_guard.sql
"${psql[@]}" -q -f scripts/tests/social-draft-review-assertions.sql
"${psql[@]}" -q -f supabase/migrations/20261227004814_social_dispatch_ledger.sql
"${psql[@]}" -q -f scripts/tests/social-dispatch-ledger-assertions.sql
echo "PASS: isolated PostgreSQL draft review and dispatch ledger acceptance."
