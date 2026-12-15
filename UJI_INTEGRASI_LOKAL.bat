@echo off
chcp 65001 >nul
title OpenOrgaTEX - Uji Integrasi Lokal
cd /d "%~dp0"

:: Lingkungan uji yang sepenuhnya lokal, terpisah dari server asli:
::   PostgreSQL lokal  : localhost:5434 (pt_smm_jetflow + pt_smm_scada), data di %LOCALAPPDATA%\OrgatexDA-LocalDB
::   Dashboard DA      : http://localhost:8789  (database lokal pt_smm_scada)
::   Orgatex           : http://localhost:8743  (database lokal pt_smm_jetflow)
::   Jembatan          : Orgatex -> DA lokal setiap 15 detik

set "PGBIN=C:\Program Files\PostgreSQL\18\bin"
set "LOCALDB=%LOCALAPPDATA%\OrgatexDA-LocalDB"
set "DA_DIR=%~dp0..\Digital Automation Dashboard"

if not exist "%LOCALDB%\pgdata\PG_VERSION" (
    echo [ERROR] Database lokal belum dibuat di %LOCALDB%.
    pause
    exit /b 1
)
set /p PGPW=<"%LOCALDB%\postgres_password.txt"

:: 1. PostgreSQL lokal
"%PGBIN%\pg_ctl.exe" -D "%LOCALDB%\pgdata" status >nul 2>&1
if errorlevel 1 (
    echo Menyalakan PostgreSQL lokal di port 5434...
    start "PostgreSQL lokal 5434" /min "%PGBIN%\pg_ctl.exe" -D "%LOCALDB%\pgdata" -l "%LOCALDB%\postgres.log" start
    timeout /t 5 /nobreak >nul
) else (
    echo PostgreSQL lokal sudah berjalan.
)

:: 2. Dashboard DA lokal (jendela terpisah). Variabel ini hanya berlaku di jendela tersebut.
netstat -ano | findstr /r /c:":8789 .*LISTENING" >nul
if errorlevel 1 (
    echo Menyalakan Dashboard DA lokal di port 8789...
    start "Dashboard DA lokal 8789" cmd /k "cd /d "%DA_DIR%" && set PORT=8789&& set OFFLINE_PREVIEW=false&& set DB_HOST=localhost&& set DB_PORT=5434&& set DB_NAME=pt_smm_scada&& set DB_USER=postgres&& set DB_PASSWORD=%PGPW%&& set DATABASE_SSL=false&& set INGEST_API_KEY=uji-lokal&& set BATCH_API_KEY=uji-lokal&& node dist-backend\server\nest\main.js"
    timeout /t 8 /nobreak >nul
) else (
    echo.
    echo [PERHATIAN] Dashboard DA lokal SUDAH berjalan di port 8789 dari sebelumnya dan TIDAK dinyalakan ulang.
    echo             Perubahan kode DA atau data_source asset baru terbaca setelah DA di-restart:
    echo             tutup jendela "Dashboard DA lokal 8789", lalu jalankan file ini lagi.
    echo.
)

:: 3. Orgatex dengan database lokal dan jembatan ke DA lokal
netstat -ano | findstr /r /c:":8743 .*LISTENING" >nul
if not errorlevel 1 (
    echo [ERROR] Port 8743 masih dipakai Orgatex lain. Tutup jendela Orgatex yang sedang terbuka lalu jalankan ulang.
    pause
    exit /b 1
)

:: 4. Simulator mesin uji 2A, 3A, 4A (jendela terpisah, hanya menulis ke database lokal)
start "Simulasi mesin uji" cmd /k ""%~dp0.venv\Scripts\python.exe" "%~dp0uji_lokal\simulasi_mesin_uji.py""

set "OFFLINE_MODE=false"
set "DATABASE_URL=postgresql+psycopg2://postgres:%PGPW%@localhost:5434/pt_smm_jetflow"
:: Putuskan MQTT: tanpa ini Orgatex mengirim status mesin ke broker EMQX server asli.
set "EMQX_HOST=127.0.0.1"
set "EMQX_PORT=1"
set "SCADA_DATABASE_URL="
set "ENABLE_EMBEDDED_WORKER=false"
set "DA_BRIDGE_ENABLED=true"
set "DA_BASE_URL=http://localhost:8789"
set "DA_INGEST_API_KEY=uji-lokal"
set "DA_BRIDGE_INTERVAL_SEC=15"
set "PYTHONPATH=%~dp0"

echo ======================================================================
echo   UJI INTEGRASI LOKAL (tidak menyentuh server asli)
echo   Orgatex          : http://localhost:8743
echo   Dashboard DA     : http://localhost:8789   (login: admin, password di
echo                      %LOCALDB%\da_admin_password.txt)
echo   Status jembatan  : http://localhost:8743/api/da-bridge/status
echo   Simulator        : mesin uji 2A, 3A, 4A (JF-LA-02..04) di jendela terpisah
echo   Catatan: membuka halaman mesin di Orgatex membaca controller asli
echo            (hanya baca) dan menyimpannya ke database lokal.
echo ======================================================================
start "" http://localhost:8743

".venv\Scripts\python.exe" -m uvicorn open_orgatex.backend.app:app --host 127.0.0.1 --port 8743
pause
