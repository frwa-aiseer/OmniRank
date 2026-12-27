#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
pbin="${PG_BIN:-/opt/homebrew/opt/postgresql@16/bin}"
tmp="$(mktemp -d)"
cleanup(){ "$pbin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$tmp"; }
trap cleanup EXIT
"$pbin/initdb" -D "$tmp/data" -A trust >/dev/null
"$pbin/pg_ctl" -D "$tmp/data" -o "-h '' -k $tmp -p 58472" -l "$tmp/postgres.log" -w start >/dev/null
psql=("$pbin/psql" -X -h "$tmp" -p 58472 -d postgres -v ON_ERROR_STOP=1)
"${psql[@]}" -q -f scripts/tests/social-draft-review-fixture.sql
python3 - <<'PY' > "$tmp/base.sql"
from pathlib import Path
for file,start,end in [
('20261128000019_unified_workflow_v3.sql','CREATE TABLE IF NOT EXISTS public.idea_discovery_configs (','CREATE TABLE IF NOT EXISTS public.idea_feedback ('),
('20261128000020_v3_security_and_lifecycle_hardening.sql','CREATE OR REPLACE FUNCTION public.fn_enforce_v3_tenant_integrity()','DO $$\nDECLARE\n  tbl TEXT;')]:
    s=Path('supabase/migrations',file).read_text();a=s.index(start);print(s[a:s.index(end,a)])
print("CREATE TRIGGER trg_v3_tenant_integrity BEFORE INSERT OR UPDATE ON public.idea_discovery_configs FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_v3_tenant_integrity();")
PY
"${psql[@]}" -q -f "$tmp/base.sql"
"${psql[@]}" -q -f supabase/migrations/20261227011729_brand_discovery_routing.sql
"${psql[@]}" -q -f scripts/tests/brand-discovery-routing-assertions.sql
echo "PASS: isolated PostgreSQL brand discovery routing acceptance."
