-- Migration: Ensure both batch_no and batch_ref_no exist on datalog_cyclic_records and datalog_iw_records
-- Database: pt_smm_jetflow

-- 1. datalog_cyclic_records: add batch_no alongside existing batch_ref_no
ALTER TABLE datalog_cyclic_records
    ADD COLUMN IF NOT EXISTS batch_no VARCHAR(50);

CREATE INDEX IF NOT EXISTS idx_cyclic_batch_no_time
    ON datalog_cyclic_records (batch_no, log_timestamp);

-- 2. datalog_iw_records: add batch_ref_no alongside existing batch_no
ALTER TABLE datalog_iw_records
    ADD COLUMN IF NOT EXISTS batch_ref_no VARCHAR(50);

CREATE INDEX IF NOT EXISTS idx_iw_batch_ref_time
    ON datalog_iw_records (batch_ref_no, time);

-- 3. Optional backfill from batch_headers where missing
UPDATE datalog_cyclic_records d
SET batch_no = bh.batch_no
FROM batch_headers bh
WHERE d.batch_ref_no = bh.batch_ref_no
  AND (d.batch_no IS NULL OR d.batch_no = '')
  AND bh.batch_no IS NOT NULL
  AND bh.batch_no <> '';

UPDATE datalog_iw_records w
SET batch_ref_no = bh.batch_ref_no
FROM batch_headers bh
WHERE w.batch_no = bh.batch_no
  AND (w.batch_ref_no IS NULL OR w.batch_ref_no = '')
  AND w.batch_no IS NOT NULL
  AND w.batch_no <> ''
  AND bh.batch_ref_no IS NOT NULL
  AND bh.batch_ref_no <> '';
