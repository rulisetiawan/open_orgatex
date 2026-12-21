import os
import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from .database import init_db, close_db, get_db_context
from .routes import auth, machines, machine_groups, programs, recipes, planning, logs, third_party_api, orgatex_exact_api, ftp, setpoints, iw_telemetry, formulas, da_bridge, process_planning, vnc, batch_history_da
from .services.event_broker import broker
from .services.intervention_service import InterventionService
from .services.db_sync_service import DBSyncService
from .services.background_ingestion_service import BackgroundIngestionService
from .services.da_bridge_service import BridgeConfig, DABridgeService

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: Initialize Database (PostgreSQL Only)
    try:
        init_db()
        from .models.schema_pg import Machine
        from .data.populate_pg import run as seed_machines

        with get_db_context() as db:
            count = db.query(Machine).count()
            if count == 0:
                print("Database machines table empty. Auto-populating factory machines...")
                seed_machines(db)
                print(f"Seeding completed. Total machines: {db.query(Machine).count()}")
    except Exception as e:
        print(f"Warning during DB initialization: {e}")

    # Startup Message Broker & Intervention Service
    try:
        await broker.start()
        InterventionService.register_listener()
    except Exception as be:
        print(f"Warning starting Event Broker: {be}")

    # Background Periodic Controller Log Ingestion Worker (Delegated to dedicated service: da-batch-worker)
    ingest_task = None
    if os.getenv("ENABLE_EMBEDDED_WORKER", "false").lower() in ("true", "1", "yes"):
        async def periodic_controller_ingestion():
            await asyncio.sleep(15)
            while True:
                try:
                    await asyncio.to_thread(BackgroundIngestionService.run_cycle)
                except Exception as e:
                    print(f"Warning in background controller ingestion: {e}")
                await asyncio.sleep(60)

        try:
            ingest_task = asyncio.create_task(periodic_controller_ingestion())
        except Exception as ie:
            print(f"Warning starting controller ingestion worker: {ie}")

    # Jembatan HTTP ke Dashboard DA (uji lokal). Hanya aktif bila DA_BRIDGE_ENABLED=true; di server,
    # data DA dikirim oleh jalur resmi EMQX -> da-db-writer.
    da_bridge_task = None
    bridge_cfg = BridgeConfig()
    if bridge_cfg.enabled:
        async def periodic_da_bridge():
            loop = asyncio.get_running_loop()
            while True:
                started = loop.time()
                result = await asyncio.to_thread(DABridgeService.run_once)
                if result.get("status") not in ("OK", "SEDANG_JALAN"):
                    detail = result.get("errors", [])[:3] or result.get("pesan", "")
                    print(f"[DA-BRIDGE] {result.get('status')}: {detail}")
                # Jadwal tetap: lama kiriman tidak menambah jeda (heartbeat DA basi setelah 30 detik).
                await asyncio.sleep(max(1.0, bridge_cfg.interval_sec - (loop.time() - started)))

        da_bridge_task = asyncio.create_task(periodic_da_bridge())
        print(f"[DA-BRIDGE] Aktif -> {bridge_cfg.base_url} setiap {bridge_cfg.interval_sec:.0f} detik")

    # Pencatat riwayat gagal FTP: membaca machine_ftp_status tiap 60 detik (hanya baca) dan
    # mencatat perubahan gagal/pulih ke file lokal backend/data/logs/ftp_failures.jsonl.
    ftp_log_task = None
    if os.getenv("FTP_FAILURE_LOG_ENABLED", "true").lower() in ("true", "1", "yes"):
        from .services import ftp_failure_log

        async def periodic_ftp_failure_log():
            await asyncio.sleep(5)
            while True:
                try:
                    await asyncio.to_thread(ftp_failure_log.record_once)
                except Exception as e:
                    print(f"Warning in FTP failure log: {e}")
                await asyncio.sleep(60)

        ftp_log_task = asyncio.create_task(periodic_ftp_failure_log())

    yield

    # Shutdown
    if ftp_log_task:
        ftp_log_task.cancel()
    if da_bridge_task:
        da_bridge_task.cancel()
    if ingest_task:
        ingest_task.cancel()

    try:
        await broker.stop()
    except Exception as e:
        print(f"Error stopping broker: {e}")

    try:
        close_db()
    except Exception as e:
        print(f"Error closing DB pools: {e}")

app = FastAPI(
    title="OpenOrgaTEX - SETEX 777 Industrial MES Backend",
    version="2.2.0",
    description="Python & React Replacement for OrgaTEX Textile Dyeing Automation (Read-Only Acquisition Mode with TimescaleDB)",
    lifespan=lifespan
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register Sub-Routers
app.include_router(auth.router)
app.include_router(machines.router)
app.include_router(machine_groups.router)
app.include_router(programs.router)
app.include_router(recipes.router)
app.include_router(planning.router)
app.include_router(process_planning.router)
app.include_router(logs.router)
app.include_router(third_party_api.router)
app.include_router(orgatex_exact_api.router)
app.include_router(ftp.router)
app.include_router(setpoints.router)
app.include_router(da_bridge.router)
app.include_router(iw_telemetry.router)
app.include_router(formulas.router)
app.include_router(vnc.router)
app.include_router(batch_history_da.router)

@app.get("/api/database/sync-status")
def get_db_sync_status():
    """Mengembalikan status koneksi PostgreSQL (SQLite lokal sudah dinonaktifkan)."""
    return DBSyncService.get_sync_status()

@app.post("/api/database/sync")
def trigger_db_sync():
    """Mode PostgreSQL-only aktif; tidak lagi melakukan sinkronisasi ke SQLite lokal."""
    return DBSyncService.sync_all()

@app.get("/api/health")
def health_check():
    return {
        "status": "online",
        "engine": "SETEX 777 Protocol Engine",
        "version": "2.2.0",
        "write_mode": "DISABLED (Read-Only Mode Active)",
        "database": "TimescaleDB (pt_smm_jetflow @ 192.168.100.30:5433)",
        "hypertable_chunk": "6 hours",
        "compression_policy": "1 day",
        "extensions": ["timescaledb", "dblink", "postgres_fdw"]
    }

# ==============================================================================
# SERVE FRONTEND (STATIC ASSETS & SPA ROUTING)
# Memungkinkan aplikasi berjalan penuh (Backend + Frontend) tanpa Docker / Nginx
# ==============================================================================
frontend_dist_candidates = [
    os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "frontend", "dist")),
    os.path.abspath(os.path.join(os.path.dirname(__file__), "frontend", "dist")),
    os.path.abspath("./open_orgatex/frontend/dist"),
    os.path.abspath("./frontend/dist")
]

frontend_dist = None
for candidate in frontend_dist_candidates:
    if os.path.isdir(candidate) and os.path.isfile(os.path.join(candidate, "index.html")):
        frontend_dist = candidate
        break

from fastapi.responses import FileResponse, HTMLResponse
from fastapi import HTTPException

if frontend_dist:
    print(f"[UI] Frontend Web Dashboard aktif dari: {frontend_dist}")
    from fastapi.staticfiles import StaticFiles

    assets_dir = os.path.join(frontend_dist, "assets")
    if os.path.isdir(assets_dir):
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/")
    async def serve_root():
        index_file = os.path.join(frontend_dist, "index.html")
        return FileResponse(index_file)

    @app.get("/{full_path:path}")
    async def serve_frontend_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint tidak ditemukan")
        
        target_file = os.path.join(frontend_dist, full_path)
        if full_path and os.path.isfile(target_file):
            return FileResponse(target_file)
        
        index_file = os.path.join(frontend_dist, "index.html")
        if os.path.isfile(index_file):
            return FileResponse(index_file)
        
        raise HTTPException(status_code=404, detail="Halaman tidak ditemukan")
else:
    print("[WARN] Folder 'frontend/dist' tidak ditemukan. Frontend SPA tidak aktif.")

    @app.get("/")
    async def serve_missing_frontend():
        return HTMLResponse(
            status_code=200,
            content="""
            <html>
            <head><title>OpenOrgaTEX - Frontend Setup</title></head>
            <body style="font-family:sans-serif; padding:40px; line-height:1.6; background:#1e1e2e; color:#cdd6f4;">
                <h2 style="color:#f38ba8;">⚠️ Folder 'frontend/dist' Belum Tersalin ke Mini PC</h2>
                <p>Backend API Python sudah <strong>BERHASIL AKTIF</strong>, namun file tampilan web belum ditemukan.</p>
                <div style="background:#313244; padding:15px; border-radius:8px; margin:20px 0;">
                    <p style="margin:0 0 10px 0;"><strong>Cara Mengatasinya:</strong></p>
                    <ol style="margin:0; padding-left:20px;">
                        <li>Di laptop Anda, buka folder: <code>DA-TEX\\open_orgatex\\frontend\\dist</code></li>
                        <li>Salin (copy) folder <strong>dist</strong> tersebut ke Flashdisk.</li>
                        <li>Di Mini PC, tempelkan (paste) folder tersebut ke: <code>D:\\SETEX\\open_orgatex\\frontend\\dist</code></li>
                        <li>Restart <code>JALANKAN_APLIKASI.bat</code>.</li>
                    </ol>
                </div>
                <p>Dokumentasi API tetap dapat diakses di: <a style="color:#89b4fa;" href="/docs">/docs</a> atau <a style="color:#89b4fa;" href="/api/health">/api/health</a></p>
            </body>
            </html>
            """
        )

if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PORT", "8788"))
    uvicorn.run("open_orgatex.backend.app:app", host="0.0.0.0", port=port, reload=True)
