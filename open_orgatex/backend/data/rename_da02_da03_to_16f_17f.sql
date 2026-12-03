-- Idempotent migration to rename machine codes DA02 -> 16F and DA03 -> 17F
-- Target database: pt_smm_jetflow (public schema)

BEGIN;

-- 1. Ensure 16F and 17F exist in machines (copied from DA02 / DA03 if present)
INSERT INTO public.machines (
    machine_no, display_name, ip_address, tcp_port, ftp_port,
    controller_type, os_family, group_name, capacity_kg,
    default_liquor_ratio, tanks_count, share_folder_path,
    polling_interval_sec, is_active, status, current_batch,
    current_step, current_temp, last_ping_time, created_at,
    orgatex_id, scan_ftp
)
SELECT
    CASE machine_no WHEN 'DA02' THEN '16F' WHEN 'DA03' THEN '17F' END,
    CASE machine_no
        WHEN 'DA02' THEN REPLACE(display_name, 'DA02', '16F')
        WHEN 'DA03' THEN REPLACE(display_name, 'DA03', '17F')
    END,
    ip_address, tcp_port, ftp_port,
    controller_type, os_family, group_name, capacity_kg,
    default_liquor_ratio, tanks_count, share_folder_path,
    polling_interval_sec, is_active, status, current_batch,
    current_step, current_temp, last_ping_time, created_at,
    orgatex_id, scan_ftp
FROM public.machines
WHERE machine_no IN ('DA02', 'DA03')
ON CONFLICT (machine_no) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    ip_address = EXCLUDED.ip_address,
    group_name = EXCLUDED.group_name;

-- 2. Update referencing tables
UPDATE public.batch_consumptions
SET machine_no = CASE machine_no WHEN 'DA02' THEN '16F' WHEN 'DA03' THEN '17F' END
WHERE machine_no IN ('DA02', 'DA03');

UPDATE public.batch_headers
SET machine_no = CASE machine_no WHEN 'DA02' THEN '16F' WHEN 'DA03' THEN '17F' END
WHERE machine_no IN ('DA02', 'DA03');

UPDATE public.formula_machines
SET machine_no = CASE machine_no WHEN 'DA02' THEN '16F' WHEN 'DA03' THEN '17F' END
WHERE machine_no IN ('DA02', 'DA03');

UPDATE public.machine_config
SET machine_no = CASE machine_no WHEN 'DA02' THEN '16F' WHEN 'DA03' THEN '17F' END
WHERE machine_no IN ('DA02', 'DA03');

UPDATE public.machine_ftp_status
SET machine_no = CASE machine_no WHEN 'DA02' THEN '16F' WHEN 'DA03' THEN '17F' END
WHERE machine_no IN ('DA02', 'DA03');

UPDATE public.machine_queues
SET machine_no = CASE machine_no WHEN 'DA02' THEN '16F' WHEN 'DA03' THEN '17F' END
WHERE machine_no IN ('DA02', 'DA03');

UPDATE public.program_components
SET machine_code = CASE machine_code WHEN 'DA02' THEN '16F' WHEN 'DA03' THEN '17F' END
WHERE machine_code IN ('DA02', 'DA03');

-- 3. Update IW tag mapping (machine_id, asset_id, tag_name)
UPDATE public.cfg_machine_iw_tag_mapping
SET
    machine_id = '16F',
    asset_id = 'JF-LF-16',
    tag_name = REPLACE(REPLACE(tag_name, 'SMM.JF-LB-DA02.', 'SMM.JF-LF-16.'), 'SMM.JF-LB-DONPRO.', 'SMM.JF-LF-16.')
WHERE machine_id = 'DA02';

UPDATE public.cfg_machine_iw_tag_mapping
SET
    machine_id = '17F',
    asset_id = 'JF-LF-17',
    tag_name = REPLACE(REPLACE(tag_name, 'SMM.JF-LB-DA03.', 'SMM.JF-LF-17.'), 'SMM.JF-LB-DONPRO.', 'SMM.JF-LF-17.')
WHERE machine_id = 'DA03';

-- 4. Remove old DA02 / DA03 machine records
DELETE FROM public.machines WHERE machine_no IN ('DA02', 'DA03');

COMMIT;
