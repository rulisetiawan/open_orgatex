"""
Simulator mesin uji untuk lingkungan uji integrasi lokal (UJI_INTEGRASI_LOKAL.bat).

Meniru apa yang biasanya ditulis Orgatex saat membaca controller: status mesin
(current_batch, step, suhu, last_ping_time) dan log suhu per batch. Batch berganti
setiap BATCH_MENIT menit; batch yang selesai mendapat catatan pemakaian air.

Hanya mau tersambung ke PostgreSQL lokal localhost:5434, tidak pernah ke server asli.
"""

import os
import random
import sys
import time
from datetime import datetime

import psycopg2

HOST, PORT, DBNAME = "localhost", 5434, "pt_smm_jetflow"
MESIN = ["2A", "3A", "4A"]
BATCH_MENIT = float(os.getenv("SIMULASI_BATCH_MENIT", "5"))
JEDA_DETIK = 5
STEP_TOTAL = 40


def password() -> str:
    path = os.path.join(os.environ["LOCALAPPDATA"], "OrgatexDA-LocalDB", "postgres_password.txt")
    with open(path, encoding="ascii") as f:
        return f.read().strip()


def buat_batch(cur, mesin: str, urutan: int) -> str:
    ref = f"9{MESIN.index(mesin) + 1}{urutan:04d}"
    cur.execute(
        """INSERT INTO batch_headers (batch_ref_no, batch_no, machine_no, program_no, recipe_name, customer, article,
               color_name, fabric_weight_kg, liquor_ratio, total_water_l, status, position, created_at)
           VALUES (%s, %s, %s, 1, %s, 'PT UJI LOKAL', 'CM 30S', %s, 300, 8, 2400, 'RUNNING', 1, now())
           ON CONFLICT (batch_ref_no) DO NOTHING""",
        (ref, f"LOT-UJI-{ref}", mesin, f"UJI Program {mesin}", random.choice(["BIRU UJI", "MERAH UJI", "HIJAU UJI"])),
    )
    return ref


def main():
    conn = psycopg2.connect(host=HOST, port=PORT, dbname=DBNAME, user="postgres", password=password(), connect_timeout=5)
    conn.autocommit = True
    cur = conn.cursor()
    cur.execute("SELECT inet_server_port(), current_database()")
    port, db = cur.fetchone()
    if port != PORT or db != DBNAME:
        sys.exit(f"Bukan database uji lokal ({db}:{port}), berhenti.")

    keadaan = {}
    for i, mesin in enumerate(MESIN):
        urutan = int(time.time()) % 10000
        keadaan[mesin] = {"urutan": urutan, "batch": buat_batch(cur, mesin, urutan),
                          "mulai": time.time() - i * 60, "air": 0.0}

    print(f"Simulasi mesin uji {', '.join(MESIN)} di {HOST}:{PORT}/{DBNAME}. Batch berganti tiap {BATCH_MENIT:g} menit. Ctrl+C untuk berhenti.")
    while True:
        for mesin, k in keadaan.items():
            umur = time.time() - k["mulai"]
            fraksi = min(1.0, umur / (BATCH_MENIT * 60))
            if fraksi >= 1.0:
                cur.execute(
                    """INSERT INTO batch_consumptions (batch_ref_no, machine_no, recorded_at, water_liters, power_kwh, steam_kg, runtime_minutes)
                       VALUES (%s, %s, now(), %s, %s, %s, %s)""",
                    (k["batch"], mesin, round(k["air"], 1), round(BATCH_MENIT * 1.2, 1), round(k["air"] * 0.27, 1), BATCH_MENIT),
                )
                print(f"{datetime.now():%H:%M:%S} {mesin}: batch {k['batch']} selesai, air {k['air']:.1f} L")
                k["urutan"] += 1
                k["batch"] = buat_batch(cur, mesin, k["urutan"])
                k["mulai"], k["air"], fraksi = time.time(), 0.0, 0.0

            sv = 98.0 if fraksi > 0.3 else 60.0
            pv = round(min(sv, 30 + fraksi * 230) + random.uniform(-0.6, 0.6), 2)
            step = max(1, int(fraksi * STEP_TOTAL))
            k["air"] += random.uniform(25, 45)
            cur.execute(
                """UPDATE machines SET current_batch=%s, current_step=%s, current_temp=%s, status='RUNNING', last_ping_time=now()
                   WHERE machine_no=%s""",
                (k["batch"], step, pv, mesin),
            )
            cur.execute(
                """INSERT INTO datalog_cyclic_records (log_timestamp, machine_no, batch_ref_no, temp_pv, temp_sp, step_no)
                   VALUES ((now() AT TIME ZONE 'Asia/Jakarta'), %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                (mesin, k["batch"], pv, sv, step),
            )
        time.sleep(JEDA_DETIK)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
