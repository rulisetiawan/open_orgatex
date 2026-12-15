@echo off
chcp 65001 >nul
title Uji: Data Orgatex Server -^> Dashboard DA Lokal
cd /d "%~dp0"

:: Membaca database Orgatex di SERVER ASLI (hanya baca, ditolak PostgreSQL bila ada perintah tulis)
:: lalu mengirimnya ke Dashboard DA LOKAL di http://localhost:8789. Server DA asli tidak disentuh.

set "PGBIN=C:\Program Files\PostgreSQL\18\bin"
set "LOCALDB=%LOCALAPPDATA%\OrgatexDA-LocalDB"
set "DA_DIR=%~dp0..\Digital Automation Dashboard"
set /p PGPW=<"%LOCALDB%\postgres_password.txt"

:: 1. Jangan campur dengan simulator / Orgatex uji
netstat -ano | findstr /r /c:":8743 .*LISTENING" >nul
if not errorlevel 1 (
    echo [STOP] Orgatex uji masih berjalan di port 8743, begitu juga kemungkinan simulatornya.
    echo        Tutup jendela Orgatex dari UJI_INTEGRASI_LOKAL.bat dan jendela "Simulasi mesin uji",
    echo        lalu jalankan file ini lagi.
    pause
    exit /b 1
)
powershell -NoProfile -Command "if (Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -match 'simulasi_mesin_uji' }) { exit 1 }"
if errorlevel 1 (
    echo [STOP] Jendela "Simulasi mesin uji" masih terbuka. Tutup dulu, lalu jalankan file ini lagi.
    pause
    exit /b 1
)

:: 2. PostgreSQL lokal
"%PGBIN%\pg_ctl.exe" -D "%LOCALDB%\pgdata" status >nul 2>&1
if errorlevel 1 (
    echo Menyalakan PostgreSQL lokal di port 5434...
    start "PostgreSQL lokal 5434" /min "%PGBIN%\pg_ctl.exe" -D "%LOCALDB%\pgdata" -l "%LOCALDB%\postgres.log" start
    timeout /t 5 /nobreak >nul
)

:: 3. Bersihkan data simulator di DA lokal, tandai Jetflow LIVE
".venv\Scripts\python.exe" "uji_lokal\siapkan_da_lokal.py"
if errorlevel 1 ( pause & exit /b 1 )

:: 4. Dashboard DA lokal (harus start SETELAH langkah 3 agar tanda LIVE terbaca)
netstat -ano | findstr /r /c:":8789 .*LISTENING" >nul
if errorlevel 1 (
    echo Menyalakan Dashboard DA lokal di port 8789...
    start "Dashboard DA lokal 8789" cmd /k "cd /d "%DA_DIR%" && set PORT=8789&& set OFFLINE_PREVIEW=false&& set DB_HOST=localhost&& set DB_PORT=5434&& set DB_NAME=pt_smm_scada&& set DB_USER=postgres&& set DB_PASSWORD=%PGPW%&& set DATABASE_SSL=false&& set INGEST_API_KEY=uji-lokal&& set BATCH_API_KEY=uji-lokal&& node dist-backend\server\nest\main.js"
    timeout /t 8 /nobreak >nul
) else (
    echo.
    echo [PERHATIAN] Dashboard DA lokal sudah berjalan dari sebelumnya. Tanda LIVE untuk semua mesin Jetflow
    echo             baru terbaca setelah DA di-restart: tutup jendela "Dashboard DA lokal 8789" lalu jalankan
    echo             file ini lagi. Pengiriman tetap dimulai sekarang.
    echo.
)

:: 5. Jembatan server (read-only) -> DA lokal
echo ======================================================================
echo   Dashboard DA lokal : http://localhost:8789  (login admin, password di
echo                        %LOCALDB%\da_admin_password.txt)
echo ======================================================================
set "DA_BASE_URL=http://127.0.0.1:8789"
set "DA_INGEST_API_KEY=uji-lokal"
".venv\Scripts\python.exe" "uji_lokal\jembatan_server_ke_da_lokal.py"
pause
