@echo off
chcp 65001 >nul
title OpenOrgaTEX - Laptop + Server Asli
cd /d "%~dp0"

:: Orgatex berjalan di laptop tetapi membaca database asli pt_smm_jetflow (192.168.100.30:5433).
:: Sinkronisasi SQLite laptop -> server DIMATIKAN supaya data laptop tidak masuk ke database produksi.
:: Jembatan ke Dashboard DA mengikuti da_bridge.env.

if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] Virtual env .venv belum ada. Jalankan dulu:
    echo   python -m venv .venv
    echo   .venv\Scripts\python -m pip install -r open_orgatex\backend\requirements.txt
    pause
    exit /b 1
)

if exist "%~dp0da_bridge.env" (
    for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%~dp0da_bridge.env") do set "%%a=%%b"
)

set "OFFLINE_MODE=false"
set "DATABASE_URL="
set "DB_SYNC_ENABLED=false"
set "PYTHONPATH=%~dp0"

echo ======================================================================
echo   OpenOrgaTEX - Laptop + Server Asli
echo   Buka di browser : http://localhost:8743
echo   Database        : PostgreSQL asli 192.168.100.30:5433 (sinkron laptop OFF)
echo   Jembatan DA     : %DA_BRIDGE_ENABLED% (%DA_BASE_URL%)
echo   Status jembatan : http://localhost:8743/api/da-bridge/status
echo   PERHATIAN: perubahan planning/program di sini langsung masuk database asli.
echo   Tekan Ctrl+C untuk berhenti.
echo ======================================================================
start "" http://localhost:8743

".venv\Scripts\python.exe" -m uvicorn open_orgatex.backend.app:app --host 127.0.0.1 --port 8743
pause
