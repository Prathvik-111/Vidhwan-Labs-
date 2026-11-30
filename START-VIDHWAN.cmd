@echo off
rem Vidhwan Labs: starts the website, learning app, API, database and email. Double-click, or run from cmd.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\start.ps1"
pause
