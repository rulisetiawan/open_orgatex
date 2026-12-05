-- Migration: Ensure deduplication index on pt_smm_scada.telemetry_sample
-- Database: pt_smm_scada

-- Prevent duplicate samples when batch_curve (PR<batch>.LOG) is re-polled
CREATE UNIQUE INDEX IF NOT EXISTS uq_telemetry_sample_asset_tag_ts
    ON telemetry_sample (asset_id, tag_code, source_ts);
