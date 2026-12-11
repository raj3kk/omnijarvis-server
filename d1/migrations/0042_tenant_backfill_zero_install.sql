-- OmniJarvis D1 migration 0042 — Hub v53 zero-install skills tenant backfill.
-- D1: omnijarvis-db (37a7ff24-9fd2-40f9-b122-82cdaea7e79d).
-- Before hub v53 no production code path ever inserted into tenants, so a
-- licence issued to a brand-new email paired into 404 tenant_not_found and
-- could never reach the skills catalog. Hub v53 lazily auto-provisions the
-- tenant at pairing init/auto (src/pairing.ts ensureTenantForLicence).
-- This migration backfills the same row for every active licence that
-- already exists without one, so existing licence holders are provisioned
-- even before their next pairing.
-- Rule mirrors the code path exactly: owner_email is the licence user_id
-- lowercased and trimmed, plan_tier starts at free, id is lic- plus 16 hex
-- chars. Only email-shaped owners are provisioned. Licences whose owner
-- already has a tenant (by owner_email or by tenant id) are skipped, and
-- ON CONFLICT(owner_email) DO NOTHING makes duplicate licences for one
-- email converge on a single tenant. Idempotent and safe to re-run.
-- Non-destructive: inserts into tenants only, updates and deletes nothing.
-- Note: no semicolon occurs inside any string literal or comment in this
-- file, so even a naive split would survive it, but the applier must
-- still strip comments first and split string-aware per the standing
-- D1 rule.
INSERT INTO tenants (id, owner_email, plan_tier, created_at)
SELECT 'lic-' || lower(hex(randomblob(8))), lower(trim(user_id)), 'free', CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM licences
WHERE status = 'active'
  AND trim(user_id) LIKE '%@%'
  AND NOT EXISTS (SELECT 1 FROM tenants WHERE tenants.owner_email = lower(trim(licences.user_id)))
  AND NOT EXISTS (SELECT 1 FROM tenants WHERE tenants.id = trim(licences.user_id))
ON CONFLICT(owner_email) DO NOTHING;
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0042_tenant_backfill_zero_install.sql', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
