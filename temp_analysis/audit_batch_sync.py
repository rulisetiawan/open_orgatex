"""
Read-only audit script: checks all machines for batch sync mismatches between
pt_smm_scada (batch_process_run, asset_snapshot) and pt_smm_jetflow (machines).
"""

import os
from datetime import datetime, timezone, timedelta
import psycopg2

SCADA_URL = os.getenv("SCADA_DATABASE_URL", "postgresql://postgres:sensorSMM!@192.168.100.30:5433/pt_smm_scada")
JETFLOW_URL = os.getenv("DATABASE_URL", "postgresql://postgres:sensorSMM!@192.168.100.30:5433/pt_smm_jetflow")
WIB = timezone(timedelta(hours=7))


def parse_local_ts(val):
    if not val:
        return None
    s = str(val).strip()
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=WIB)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def main():
    sc = psycopg2.connect(SCADA_URL, connect_timeout=5)
    scur = sc.cursor()
    jf = psycopg2.connect(JETFLOW_URL, connect_timeout=5)
    jcur = jf.cursor()

    # 1. Multiple active runs (RUNNING / INCOMPLETE) on the same asset
    scur.execute("""
        SELECT asset_id, COUNT(*) AS cnt,
               ARRAY_AGG(batch_no || '(' || COALESCE(batch_ref, '-') || ':' || run_status || ')' ORDER BY updated_at DESC)
        FROM public.batch_process_run
        WHERE run_status IN ('RUNNING', 'INCOMPLETE')
        GROUP BY asset_id
        HAVING COUNT(*) > 1
        ORDER BY asset_id
    """)
    multi_active = scur.fetchall()

    print(f"=== 1. ASSET DENGAN >1 BATCH AKTIF (RUNNING/INCOMPLETE): {len(multi_active)} ===")
    for aid, cnt, items in multi_active:
        print(f"  {aid:<10} ({cnt}): {', '.join(items)}")

    # 2. Active runs where started_at differs > 5 min from program[0].started_at
    scur.execute("""
        SELECT asset_id, batch_ref, batch_no, run_status, started_at,
               payload_json->'program'->0->>'started_at' AS p0_start,
               payload_json->'batch_info'->>'started_at' AS bi_start
        FROM public.batch_process_run
        WHERE run_status IN ('RUNNING', 'INCOMPLETE')
        ORDER BY asset_id
    """)
    started_mismatch = []
    active_by_asset = {}
    for aid, bref, bno, status, started_at, p0_start, bi_start in scur.fetchall():
        active_by_asset[aid] = (bref, bno, status, started_at)
        p0_dt = parse_local_ts(p0_start)
        if started_at and p0_dt:
            diff_min = (p0_dt - started_at).total_seconds() / 60.0
            if abs(diff_min) > 5:
                started_mismatch.append((aid, bref, bno, status, started_at, p0_start, bi_start, diff_min))

    print(f"\n=== 2. STARTED_AT TIDAK COCOK DENGAN program[0].started_at (>5 mnt): {len(started_mismatch)} ===")
    for aid, bref, bno, status, s_at, p0, bi, diff in started_mismatch:
        print(f"  {aid:<10} {bref or '-':<7} {bno:<10} {status:<10} db={s_at.strftime('%Y-%m-%d %H:%M UTC')}  prg[0]={p0}  (selisih {diff:+.0f} mnt)")

    # 3. Mismatch between asset_snapshot.batch_no and active batch_process_run.batch_no
    scur.execute("""
        SELECT asset_id, machine_state, batch_no, connected, updated_at
        FROM public.asset_snapshot
        WHERE asset_id LIKE 'JF-%'
        ORDER BY asset_id
    """)
    snap_rows = scur.fetchall()
    snap_mismatch = []
    ftp_down = []
    now_utc = datetime.now(timezone.utc)
    for aid, state, snap_batch, connected, upd in snap_rows:
        st_l = (state or "").lower()
        age_min = (now_utc - upd).total_seconds() / 60.0 if upd else 9999
        if st_l == "ftp_unreachable" or not connected or age_min > 5:
            ftp_down.append((aid, state, snap_batch, connected, age_min))
        act = active_by_asset.get(aid)
        if act:
            _, act_bno, act_status, _ = act
            if snap_batch and act_bno and snap_batch != act_bno and st_l == "running":
                snap_mismatch.append((aid, snap_batch, act_bno, act_status))
        elif st_l == "running" and snap_batch:
            snap_mismatch.append((aid, snap_batch, "(no active run)", "-"))

    print(f"\n=== 3. BEDA BATCH ANTARA asset_snapshot VS batch_process_run: {len(snap_mismatch)} ===")
    for aid, sb, ab, ast in snap_mismatch:
        print(f"  {aid:<10} snapshot={sb:<10} run={ab:<15} status={ast}")

    # 4. Mismatch between pt_smm_jetflow.machines.current_batch and asset_snapshot.batch_no
    jcur.execute("""
        SELECT machine_no, orgatex_id, ip_address, status, current_batch, current_step, last_ping_time
        FROM public.machines
        WHERE is_active = TRUE
        ORDER BY machine_no
    """)
    jf_rows = jcur.fetchall()
    jf_by_id = {}
    print(f"\n=== 4. MESIN FTP_UNREACHABLE / OFFLINE / STALE (>5 mnt): {len(ftp_down)} ===")
    for aid, state, sb, conn, age in ftp_down:
        print(f"  {aid:<10} state={state:<16} batch={sb or '-':<10} connected={str(conn):<5} age={age:.1f} mnt")

    print(f"\n=== 5. RINGKASAN MESIN AKTIF JETFLOW: {len(jf_rows)} mesin ===")
    running_cnt = sum(1 for r in jf_rows if (r[3] or "").upper() == "RUNNING")
    unreach_cnt = sum(1 for r in jf_rows if (r[3] or "").upper() == "FTP_UNREACHABLE")
    print(f"  RUNNING: {running_cnt}, FTP_UNREACHABLE: {unreach_cnt}, Lainnya: {len(jf_rows) - running_cnt - unreach_cnt}")

    sc.close()
    jf.close()


if __name__ == "__main__":
    main()
