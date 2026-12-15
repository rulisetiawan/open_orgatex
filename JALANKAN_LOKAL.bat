@echo off
chcp 65001 >nul
title OpenOrgaTEX - Mode Lokal (Laptop Development)
cd /d "%~dp0"

:: Orgatex dengan PostgreSQL LOKAL (localhost:5434). SQLite sudah dihapus dari Orgatex sejak versi Des 2026.
:: Server asli tidak disentuh: database lokal, MQTT diputus, jembatan DA mati.

set "PGBIN=C:\Program Files\PostgreSQL\18\bin"
set "LOCALDB=%LOCALAPPDATA%\OrgatexDA-LocalDB"
if not exist "%LOCALDB%\pgdata\PG_VERSION" (
    echo [ERROR] Database lokal belum dibuat di %LOCALDB%.
    pause
    exit /b 1
)
set /p PGPW=<"%LOCALDB%\postgres_password.txt"

"%PGBIN%\pg_ctl.exe" -D "%LOCALDB%\pgdata" status >nul 2>&1
if errorlevel 1 (
    echo Menyalakan PostgreSQL lokal di port 5434...
    start "PostgreSQL lokal 5434" /min "%PGBIN%\pg_ctl.exe" -D "%LOCALDB%\pgdata" -l "%LOCALDB%\postgres.log" start
    timeout /t 5 /nobreak >nul
)

set "DATABASE_URL=postgresql+psycopg2://postgres:%PGPW%@localhost:5434/pt_smm_jetflow"
set "SCADA_DATABASE_URL="
set "EMQX_HOST=127.0.0.1"
set "EMQX_PORT=1"
set "ENABLE_EMBEDDED_WORKER=false"
set "DA_BRIDGE_ENABLED=false"
set "PYTHONPATH=%~dp0"

echo ======================================================================
echo   OpenOrgaTEX - Mode Lokal
echo   Buka di browser : http://localhost:8743
echo   Login           : admin, password di %LOCALDB%\da_admin_password.txt
echo   Database        : PostgreSQL lokal localhost:5434
echo   Tekan Ctrl+C untuk berhenti.
echo ======================================================================
start "" http://localhost:8743

".venv\Scripts\python.exe" -m uvicorn open_orgatex.backend.app:app --host 127.0.0.1 --port 8743
pause
