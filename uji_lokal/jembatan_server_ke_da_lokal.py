"""
Uji: baca database Orgatex di SERVER ASLI (hanya baca), kirim ke Dashboard DA LOKAL.

- Koneksi ke pt_smm_jetflow memakai default_transaction_read_only=on: PostgreSQL menolak
  setiap perintah tulis, jadi server tidak mungkin berubah dari script ini.
- init_db() Orgatex tidak dipanggil (fungsi itu membuat tabel dan menulis mesin DA01/M_95).
- Tujuan hanya DA lokal (default http://127.0.0.1:8789). Script menolak alamat DA lain
  kecuali DA_BASE_URL diubah secara sadar.

Variabel opsional: DA_BASE_URL, DA_INGEST_API_KEY, DA_BRIDGE_INTERVAL_SEC (15),
DA_BRIDGE_STALE_MIN (60), SERVER_DATABASE_URL (default: URL server di database.py).
"""

import os
import sys
import time
from datetime import datetime

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, ROOT)

os.environ.setdefault("DA_BASE_URL", "http://127.0.0.1:8789")
os.environ.setdefault("DA_INGEST_API_KEY", "uji-lokal")
os.environ.setdefault("DA_BRIDGE_INTERVAL_SEC", "15")
os.environ.setdefault("DA_BRIDGE_STALE_MIN", "60")
os.environ.setdefault(
    "DA_BRIDGE_STATE_FILE",
    os.path.join(ROOT, "open_orgatex", "backend", "data", "da_bridge_state.server_ke_da_lokal.json"),
)

from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from open_orgatex.backend import database  # noqa: E402
from open_orgatex.backend.services.da_bridge_service import BridgeConfig, DABridgeService  # noqa: E402


def main():
    cfg = BridgeConfig()
    if not cfg.request_url.startswith(("http://127.0.0.1", "http://localhost")):
        sys.exit(f"DA_BASE_URL {cfg.base_url} bukan DA lokal. Script uji ini hanya mengirim ke DA di laptop.")

    url = os.getenv("SERVER_DATABASE_URL") or database.default_pg_url
    engine = create_engine(url, pool_pre_ping=True, connect_args={
        "connect_timeout": 5,
        "options": "-c default_transaction_read_only=on",
    })
    with engine.connect() as conn:
        info = conn.execute(text("SELECT inet_server_addr()::text, inet_server_port(), current_database(), current_setting('default_transaction_read_only')")).fetchone()
    print(f"Sumber : {info[2]} @ {info[0]}:{info[1]} (read_only={info[3]})")
    print(f"Tujuan : {cfg.base_url}  | interval {cfg.interval_sec:.0f} dtk | data mesin dianggap segar <= {cfg.stale_minutes:.0f} menit")
    print("Ctrl+C untuk berhenti.\n")

    # Ganti sesi Orgatex dengan sesi read-only ini (tanpa init_db yang menulis ke server).
    database.engine = engine
    database.SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    while True:
        started = time.time()
        result = DABridgeService.run_once()
        sent = result.get("sent", {})
        errors = result.get("errors", [])
        print(f"{datetime.now():%H:%M:%S} {result.get('status')}: batch {sent.get('production_batches', 0)}, "
              f"run {sent.get('process_runs', 0)}, live {sent.get('live_values', 0)}, dilewati {result.get('skipped', 0)}"
              + (f" | error: {errors[:2]}" if errors else (f" | {result.get('pesan')}" if result.get("pesan") else "")))
        time.sleep(max(1.0, cfg.interval_sec - (time.time() - started)))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
