@echo off
setlocal
set "FASTLDA_PROJECT_DIR=%~dp0项目"
cd /d "%~dp0apps\desktop"
set ELECTRON_RUN_AS_NODE=
"%~dp0node_modules\electron\dist\electron.exe" --no-sandbox .
if errorlevel 1 pause
