@echo off
rem Stops the API, email service and database (your data is kept).
cd /d "%~dp0backend"
set DB_PORT=5433
docker compose down
echo Stopped. Your data is kept; run START-VIDHWAN.cmd to start again.
pause
