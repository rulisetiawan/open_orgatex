-- Migration: Remove per-row triggers on tag_latest / telemetry_sample
-- Target DB: pt_smm_scada (192.168.100.30:5433)
-- Run this ONLY when deploying the updated da-db-writer (with Kafka producer)
-- and after confirming no active consumer still depends on LISTEN tag_latest_changed.

BEGIN;

-- 1. Stop redundant per-row upsert from telemetry_sample -> tag_latest
-- (da-db-writer already performs deduplicated batch upsert to tag_latest directly)
DROP TRIGGER IF EXISTS trg_sync_tag_latest_from_telemetry ON public.telemetry_sample;

-- 2. Stop per-row sync_jetflow_asset_snapshot() trigger on tag_latest for JF-* assets
-- (da-db-writer already calls SELECT sync_jetflow_asset_snapshot($1) once per unique asset_id per batch)
-- Keeping non-JF-* assets intact in case they are ingested outside da-db-writer.
DROP TRIGGER IF EXISTS trg_auto_sync_asset_telemetry ON public.tag_latest;
CREATE TRIGGER trg_auto_sync_asset_telemetry
    AFTER INSERT OR UPDATE ON public.tag_latest
    FOR EACH ROW
    WHEN (NEW.asset_id !~~ 'JF-%')
    EXECUTE FUNCTION public.trg_sync_asset_telemetry();

-- 3. Stop pg_notify('tag_latest_changed', '') trigger
-- (da-db-writer now publishes batch change events to Kafka topic: scada.tag_latest.changed)
DROP TRIGGER IF EXISTS trg_notify_tag_latest_changed ON public.tag_latest;

COMMIT;

-- Verification query:
-- SELECT c.relname AS table_name, t.tgname AS trigger_name, pg_get_triggerdef(t.oid)
-- FROM pg_trigger t
-- JOIN pg_class c ON t.tgrelid = c.oid
-- WHERE NOT t.tgisinternal AND c.relname IN ('tag_latest', 'telemetry_sample')
-- ORDER BY c.relname, t.tgname;
