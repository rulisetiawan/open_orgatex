@echo off
chcp 65001 >nul
:: Mematikan PostgreSQL lokal uji integrasi (port 5434). Data tetap tersimpan.
"C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe" -D "%LOCALAPPDATA%\OrgatexDA-LocalDB\pgdata" stop -m fast
pause
