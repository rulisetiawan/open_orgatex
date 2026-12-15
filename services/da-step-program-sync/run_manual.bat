@echo off
cd /d "%~dp0"
echo Menjalankan DA-Step-Program-Sync (Ctrl+C untuk berhenti)...
python sync_service.py %*
pause
