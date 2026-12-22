@echo off
setlocal
cd /d "%~dp0"
where dsh >nul 2>nul
if errorlevel 1 (
 echo DSH CLI not found. See README.md.
 pause
 exit /b 1
)
call dsh plugin --profile desktop add "%CD%"
if errorlevel 1 (
 echo Plugin installation failed. See README.md.
 pause
 exit /b 1
)
echo Keep this folder and restart DSH. Open DChat Lite in the sidebar.
pause
