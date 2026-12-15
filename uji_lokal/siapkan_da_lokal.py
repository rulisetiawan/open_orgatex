"""
Menyiapkan Dashboard DA LOKAL (pt_smm_scada di localhost:5434) untuk menerima data Orgatex dari server:

- menghapus batch/run uji dari simulator (nomor batch 90xxxx-93xxxx, source ORGATEX),
- menghapus nilai tag Jetflow lama dari jembatan dan mengosongkan snapshot Jetflow,
- menandai semua asset Jetflow sebagai LIVE (DA menyembunyikan data asset DUMMY).

Hanya mau berjalan terhadap database lokal port 5434. DA perlu di-restart agar tanda LIVE terbaca.
"""

import os
import sys

import psycopg2


def main():
    pw_path = os.path.join(os.environ["LOCALAPPDATA"], "OrgatexDA-LocalDB", "postgres_password.txt")
    with open(pw_path, encoding="ascii") as f:
        password = f.read().strip()
    conn = psycopg2.connect(host="localhost", port=5434, dbname="pt_smm_scada", user="postgres", password=password, connect_timeout=5)
    cur = conn.cursor()
    cur.execute("SELECT inet_server_port(), current_database()")
    port, db = cur.fetchone()
    if port != 5434 or db != "pt_smm_scada":
        sys.exit(f"Bukan database DA lokal ({db}:{port}), berhenti.")

    uji = "source_system = 'ORGATEX' AND batch_no ~ '^9[0-3][0-9]{4}$'"
    cur.execute(f"DELETE FROM batch_process_run WHERE {uji}")
    runs = cur.rowcount
    cur.execute(f"DELETE FROM production_batch WHERE {uji} AND NOT EXISTS (SELECT 1 FROM batch_process_run r WHERE r.batch_no = production_batch.batch_no)")
    batches = cur.rowcount
    cur.execute("DELETE FROM tag_latest WHERE asset_id LIKE 'JF-%' AND gateway_id = 'ORGATEX-BRIDGE'")
    tags = cur.rowcount
    cur.execute("""UPDATE asset_snapshot SET machine_state = 'idle', batch_no = chr(8212), progress_percent = 0,
                   values_json = '{}'::jsonb, updated_at = clock_timestamp()
                   WHERE asset_id LIKE 'JF-%' AND machine_state NOT IN ('maintenance', 'damaged')""")
    snaps = cur.rowcount
    cur.execute("UPDATE asset SET data_source = 'LIVE' WHERE asset_id LIKE 'JF-%' AND data_source <> 'LIVE'")
    live = cur.rowcount
    conn.commit()
    print(f"DA lokal disiapkan: hapus {runs} run uji, {batches} batch uji, {tags} tag lama; reset {snaps} snapshot Jetflow; {live} asset Jetflow -> LIVE.")


if __name__ == "__main__":
    main()
