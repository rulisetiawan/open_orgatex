@echo off
chcp 65001 >nul
title Dashboard DA Lokal (port 8789)
cd /d "%~dp0"

:: Menyalakan Dashboard DA di laptop dengan database lokal (localhost:5434).
:: Datanya diisi oleh jembatan Orgatex yang sedang berjalan (lihat da_bridge.env).
:: Server DA asli tidak disentuh.

set "PGBIN=C:\Program Files\PostgreSQL\18\bin"
set "LOCALDB=%LOCALAPPDATA%\OrgatexDA-LocalDB"
set "DA_DIR=%~dp0..\Digital Automation Dashboard"
set /p PGPW=<"%LOCALDB%\postgres_password.txt"

"%PGBIN%\pg_ctl.exe" -D "%LOCALDB%\pgdata" status >nul 2>&1
if errorlevel 1 (
    echo Menyalakan PostgreSQL lokal di port 5434...
    start "PostgreSQL lokal 5434" /min "%PGBIN%\pg_ctl.exe" -D "%LOCALDB%\pgdata" -l "%LOCALDB%\postgres.log" start
    timeout /t 5 /nobreak >nul
)

netstat -ano | findstr /r /c:":8789 .*LISTENING" >nul
if not errorlevel 1 (
    echo Dashboard DA lokal sudah berjalan di http://localhost:8789
    start "" http://localhost:8789
    pause
    exit /b 0
)

echo ======================================================================
echo   Dashboard DA lokal : http://localhost:8789
echo   Login              : admin, password di %LOCALDB%\da_admin_password.txt
echo   Tutup jendela ini untuk mematikan Dashboard DA lokal.
echo ======================================================================
start "" http://localhost:8789
cd /d "%DA_DIR%"
set "PORT=8789"
set "OFFLINE_PREVIEW=false"
set "DB_HOST=localhost"
set "DB_PORT=5434"
set "DB_NAME=pt_smm_scada"
set "DB_USER=postgres"
set "DB_PASSWORD=%PGPW%"
set "DATABASE_SSL=false"
set "INGEST_API_KEY=uji-lokal"
set "BATCH_API_KEY=uji-lokal"
node dist-backend\server\nest\main.js
pause
